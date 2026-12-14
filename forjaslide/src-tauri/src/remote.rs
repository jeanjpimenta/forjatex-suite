use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Emitter;

const REMOTE_HTML: &str = include_str!("remote_ui.html");

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub running: bool,
    pub port: u16,
    pub lan_ip: String,
    pub url: String,
    pub pin: String,
    pub clients: usize,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommandPayload {
    pub action: String,
    pub page: Option<usize>,
    pub x: Option<f64>,
    pub y: Option<f64>,
}

struct RemoteShared {
    version: u64,
    image_version: u64,
    state_json: String,
    current_jpeg: Vec<u8>,
    next_jpeg: Vec<u8>,
    pin: String,
    clients: Arc<AtomicUsize>,
}

struct RemoteServerRuntime {
    running: bool,
    port: u16,
    lan_ip: String,
    stop_flag: Arc<AtomicBool>,
    shared: Arc<Mutex<RemoteShared>>,
}

static SERVER_STATE: OnceLock<Mutex<RemoteServerRuntime>> = OnceLock::new();

fn runtime_lock() -> &'static Mutex<RemoteServerRuntime> {
    SERVER_STATE.get_or_init(|| {
        Mutex::new(RemoteServerRuntime {
            running: false,
            port: 0,
            lan_ip: "127.0.0.1".to_string(),
            stop_flag: Arc::new(AtomicBool::new(false)),
            shared: Arc::new(Mutex::new(RemoteShared {
                version: 0,
                image_version: 0,
                state_json: "{}".to_string(),
                current_jpeg: Vec::new(),
                next_jpeg: Vec::new(),
                pin: String::new(),
                clients: Arc::new(AtomicUsize::new(0)),
            })),
        })
    })
}

fn detect_lan_ip() -> String {
    for target in ["8.8.8.8:80", "192.168.1.1:80", "10.0.0.1:80", "172.16.0.1:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(target).is_ok() {
                if let Ok(addr) = sock.local_addr() {
                    let ip = addr.ip().to_string();
                    if !ip.starts_with("127.") && ip != "0.0.0.0" {
                        return ip;
                    }
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

fn generate_pin() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(123456);
    let pid = std::process::id() as u128;
    let code = ((nanos ^ (pid.wrapping_mul(2654435761))) % 900_000) + 100_000;
    format!("{:06}", code)
}

fn decode_base64(input: &str) -> Vec<u8> {
    let raw = input
        .split_once("base64,")
        .map(|(_, b)| b)
        .unwrap_or(input);
    let mut out = Vec::with_capacity(raw.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in raw.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\r' | b'\n' | b'\t' => continue,
            _ => continue,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    out
}

fn build_status(rt: &RemoteServerRuntime) -> RemoteStatus {
    let (pin, clients) = if let Ok(s) = rt.shared.lock() {
        (s.pin.clone(), s.clients.load(Ordering::Relaxed))
    } else {
        (String::new(), 0)
    };
    let url = if rt.running && rt.port > 0 {
        format!("http://{}:{}/?pin={}", rt.lan_ip, rt.port, pin)
    } else {
        String::new()
    };
    RemoteStatus {
        running: rt.running,
        port: rt.port,
        lan_ip: rt.lan_ip.clone(),
        url,
        pin,
        clients,
    }
}

fn extract_query_param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v);
            }
        }
    }
    None
}

fn send_http(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

struct ClientGuard {
    clients: Arc<AtomicUsize>,
    app: tauri::AppHandle,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        let count = self.clients.fetch_sub(1, Ordering::Relaxed).saturating_sub(1);
        let _ = self.app.emit("remote-clients-changed", count);
    }
}

fn handle_connection(
    mut stream: TcpStream,
    shared: Arc<Mutex<RemoteShared>>,
    stop_flag: Arc<AtomicBool>,
    app: tauri::AppHandle,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    });

    let mut req_line = String::new();
    if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
        return;
    }
    let mut parts = req_line.trim().split_whitespace();
    let method = parts.next().unwrap_or("");
    let full_target = parts.next().unwrap_or("/");
    let (path, query) = full_target.split_once('?').unwrap_or((full_target, ""));

    let mut content_length: usize = 0;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0).min(65536);
            }
        }
    }

    if path == "/" || path == "/index.html" {
        send_http(&mut stream, "200 OK", "text/html; charset=utf-8", REMOTE_HTML.as_bytes());
        return;
    }

    let provided_pin = extract_query_param(query, "pin").unwrap_or("");
    let expected_pin = shared
        .lock()
        .map(|s| s.pin.clone())
        .unwrap_or_default();
    if expected_pin.is_empty() || provided_pin != expected_pin {
        send_http(
            &mut stream,
            "401 Unauthorized",
            "application/json",
            b"{\"error\":\"PIN invalido\"}",
        );
        return;
    }

    match (method, path) {
        ("GET", "/api/state") => {
            let json = shared
                .lock()
                .map(|s| s.state_json.clone())
                .unwrap_or_else(|_| "{}".to_string());
            send_http(&mut stream, "200 OK", "application/json; charset=utf-8", json.as_bytes());
        }
        ("GET", "/api/slide/current.jpg") => {
            let bytes = shared
                .lock()
                .map(|s| s.current_jpeg.clone())
                .unwrap_or_default();
            if bytes.is_empty() {
                send_http(&mut stream, "404 Not Found", "text/plain", b"No preview");
            } else {
                send_http(&mut stream, "200 OK", "image/jpeg", &bytes);
            }
        }
        ("GET", "/api/slide/next.jpg") => {
            let bytes = shared
                .lock()
                .map(|s| s.next_jpeg.clone())
                .unwrap_or_default();
            if bytes.is_empty() {
                send_http(&mut stream, "404 Not Found", "text/plain", b"No next preview");
            } else {
                send_http(&mut stream, "200 OK", "image/jpeg", &bytes);
            }
        }
        ("POST", "/api/cmd") => {
            let mut body = vec![0u8; content_length];
            if content_length > 0 && reader.read_exact(&mut body).is_err() {
                send_http(&mut stream, "400 Bad Request", "application/json", b"{\"ok\":false}");
                return;
            }
            if let Ok(cmd) = serde_json::from_slice::<RemoteCommandPayload>(&body) {
                let _ = app.emit("remote-command", cmd);
                send_http(&mut stream, "200 OK", "application/json", b"{\"ok\":true}");
            } else {
                send_http(&mut stream, "400 Bad Request", "application/json", b"{\"ok\":false}");
            }
        }
        ("GET", "/api/events") => {
            let clients_arc = match shared.lock() {
                Ok(s) => s.clients.clone(),
                Err(_) => return,
            };
            let count = clients_arc.fetch_add(1, Ordering::Relaxed) + 1;
            let _ = app.emit("remote-clients-changed", count);
            let _guard = ClientGuard {
                clients: clients_arc,
                app: app.clone(),
            };

            let hdr = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\nAccess-Control-Allow-Origin: *\r\n\r\n";
            if stream.write_all(hdr.as_bytes()).is_err() {
                return;
            }
            let _ = stream.flush();

            let mut last_sent_version: u64 = u64::MAX;
            let mut ticks: u32 = 0;
            while !stop_flag.load(Ordering::Relaxed) {
                let payload_opt = if let Ok(s) = shared.lock() {
                    if s.version != last_sent_version {
                        Some((s.version, s.state_json.clone()))
                    } else {
                        None
                    }
                } else {
                    None
                };

                if let Some((ver, json)) = payload_opt {
                    let msg = format!("data: {}\n\n", json);
                    if stream.write_all(msg.as_bytes()).is_err() || stream.flush().is_err() {
                        break;
                    }
                    last_sent_version = ver;
                    ticks = 0;
                } else if ticks >= 100 {
                    if stream.write_all(b": ping\n\n").is_err() || stream.flush().is_err() {
                        break;
                    }
                    ticks = 0;
                }

                ticks += 1;
                std::thread::sleep(Duration::from_millis(80));
            }
        }
        _ => {
            send_http(&mut stream, "404 Not Found", "text/plain", b"Not Found");
        }
    }
}

#[tauri::command]
pub fn start_remote_server(app: tauri::AppHandle) -> Result<RemoteStatus, String> {
    let lock = runtime_lock();
    let mut rt = lock.lock().map_err(|_| "Falha ao travar estado remoto".to_string())?;
    if rt.running {
        return Ok(build_status(&rt));
    }

    let mut listener_opt = None;
    let mut chosen_port = 0u16;
    for port in 19780..=19790 {
        if let Ok(l) = TcpListener::bind(("0.0.0.0", port)) {
            chosen_port = port;
            listener_opt = Some(l);
            break;
        }
    }
    let listener = match listener_opt {
        Some(l) => l,
        None => {
            let l = TcpListener::bind(("0.0.0.0", 0))
                .map_err(|e| format!("Falha ao abrir porta do controle remoto: {}", e))?;
            chosen_port = l.local_addr().map(|a| a.port()).unwrap_or(0);
            l
        }
    };

    let lan_ip = detect_lan_ip();
    let pin = generate_pin();
    let stop_flag = Arc::new(AtomicBool::new(false));

    if let Ok(mut s) = rt.shared.lock() {
        s.pin = pin;
        s.clients.store(0, Ordering::Relaxed);
    }

    rt.running = true;
    rt.port = chosen_port;
    rt.lan_ip = lan_ip;
    rt.stop_flag = stop_flag.clone();

    let shared = rt.shared.clone();
    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }
            if let Ok(stream) = incoming {
                if stop_flag.load(Ordering::Relaxed) {
                    break;
                }
                let s = shared.clone();
                let sf = stop_flag.clone();
                let a = app.clone();
                std::thread::spawn(move || handle_connection(stream, s, sf, a));
            }
        }
    });

    Ok(build_status(&rt))
}

#[tauri::command]
pub fn stop_remote_server() -> Result<RemoteStatus, String> {
    let lock = runtime_lock();
    let mut rt = lock.lock().map_err(|_| "Falha ao travar estado remoto".to_string())?;
    if rt.running {
        rt.stop_flag.store(true, Ordering::Relaxed);
        let port = rt.port;
        rt.running = false;
        rt.port = 0;
        if port > 0 {
            let _ = TcpStream::connect(("127.0.0.1", port));
        }
    }
    Ok(build_status(&rt))
}

#[tauri::command]
pub fn get_remote_status() -> RemoteStatus {
    let lock = runtime_lock();
    match lock.lock() {
        Ok(rt) => build_status(&rt),
        Err(_) => RemoteStatus {
            running: false,
            port: 0,
            lan_ip: "127.0.0.1".to_string(),
            url: String::new(),
            pin: String::new(),
            clients: 0,
        },
    }
}

#[tauri::command]
pub fn update_remote_state(
    state_json: String,
    current_jpeg_b64: Option<String>,
    next_jpeg_b64: Option<String>,
) {
    let lock = runtime_lock();
    if let Ok(rt) = lock.lock() {
        if !rt.running {
            return;
        }
        if let Ok(mut s) = rt.shared.lock() {
            s.state_json = state_json;
            if let Some(b64) = current_jpeg_b64 {
                s.current_jpeg = decode_base64(&b64);
                s.image_version = s.image_version.wrapping_add(1);
            }
            if let Some(b64) = next_jpeg_b64 {
                s.next_jpeg = if b64.is_empty() {
                    Vec::new()
                } else {
                    decode_base64(&b64)
                };
            }
            s.version = s.version.wrapping_add(1);
        }
    }
}

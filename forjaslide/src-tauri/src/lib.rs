mod remote;
mod self_update;

use std::fs;
use std::path::Path;
use std::sync::Mutex;
use tauri::Emitter;
#[cfg(not(target_os = "android"))]
use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    os: String,
    is_mobile: bool,
}

#[tauri::command]
fn get_platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS.to_string(),
        is_mobile: cfg!(target_os = "android") || cfg!(target_os = "ios"),
    }
}

static LATEST_SLIDE_STATE: Mutex<Option<String>> = Mutex::new(None);

#[derive(serde::Serialize)]
struct MonitorInfo {
    index: usize,
    name: String,
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    is_presenter: bool,
    is_primary: bool,
}

#[cfg(not(target_os = "android"))]
fn same_monitor(a: &tauri::Monitor, b: &tauri::Monitor) -> bool {
    a.position().x == b.position().x
        && a.position().y == b.position().y
        && a.size().width == b.size().width
        && a.size().height == b.size().height
}

#[tauri::command]
fn list_monitors(app: tauri::AppHandle) -> Result<Vec<MonitorInfo>, String> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        return Ok(Vec::new());
    }
    #[cfg(not(target_os = "android"))]
    {
        let monitors = app.available_monitors().map_err(|e| e.to_string())?;
        let main_mon = app
            .get_webview_window("main")
            .and_then(|w| w.current_monitor().ok().flatten());
        let primary_mon = app.primary_monitor().ok().flatten();

        Ok(monitors
            .into_iter()
            .enumerate()
            .map(|(index, m)| {
                let size = m.size();
                let pos = m.position();
                let raw_name = m
                    .name()
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| format!("Monitor {}", index + 1));
                let is_presenter = main_mon.as_ref().is_some_and(|mm| same_monitor(&m, mm));
                let is_primary = primary_mon.as_ref().is_some_and(|pm| same_monitor(&m, pm));
                MonitorInfo {
                    index,
                    name: format!("{} ({}×{})", raw_name, size.width, size.height),
                    width: size.width,
                    height: size.height,
                    x: pos.x,
                    y: pos.y,
                    is_presenter,
                    is_primary,
                }
            })
            .collect())
    }
}

#[tauri::command]
async fn enable_extend_display_mode(app: tauri::AppHandle) -> Result<Vec<MonitorInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("DisplaySwitch.exe")
            .arg("/extend")
            .spawn();
        std::thread::sleep(std::time::Duration::from_millis(1400));
    }
    list_monitors(app)
}

#[tauri::command]
async fn open_audience_window(app: tauri::AppHandle, monitor_index: usize) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let _ = (app, monitor_index);
        return Err("Segunda tela nativa em Android requer modo tela única ou Controle Remoto".to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let monitors = app.available_monitors().map_err(|e| e.to_string())?;
        let target_mon = monitors.get(monitor_index).or_else(|| monitors.first());
        let main_mon = app
            .get_webview_window("main")
            .and_then(|w| w.current_monitor().ok().flatten());
        let same_as_main = match (target_mon, main_mon.as_ref()) {
            (Some(t), Some(mm)) => same_monitor(t, mm),
            _ => monitors.len() <= 1,
        };

        if let Some(existing) = app.get_webview_window("audience") {
            if let Some(m) = target_mon {
                let _ = existing.set_position(PhysicalPosition::new(m.position().x, m.position().y));
                let _ = existing.set_size(PhysicalSize::new(m.size().width, m.size().height));
            }
            let _ = existing.set_fullscreen(true);
            let _ = existing.show();
            if same_as_main {
                let _ = existing.set_focus();
            } else if let Some(main_win) = app.get_webview_window("main") {
                let _ = main_win.set_focus();
            }
            return Ok(());
        }

        let mut builder = WebviewWindowBuilder::new(
            &app,
            "audience",
            WebviewUrl::App("index.html".into()),
        )
        .title("ForjaSlide — Público")
        .decorations(false)
        .always_on_top(false)
        .initialization_script("window.__FORJASLIDE_IS_AUDIENCE__ = true;")
        .background_color(tauri::window::Color(0, 0, 0, 255));

        if let Some(m) = target_mon {
            let scale = m.scale_factor().max(1.0);
            builder = builder
                .position(m.position().x as f64 / scale, m.position().y as f64 / scale)
                .inner_size(m.size().width as f64 / scale, m.size().height as f64 / scale);
        }

        let win = builder.build().map_err(|e| format!("Falha ao abrir janela do público: {}", e))?;
        if let Some(m) = target_mon {
            let _ = win.set_position(PhysicalPosition::new(m.position().x, m.position().y));
            let _ = win.set_size(PhysicalSize::new(m.size().width, m.size().height));
        }
        let _ = win.set_fullscreen(true);
        if same_as_main {
            let _ = win.set_focus();
        } else if let Some(main_win) = app.get_webview_window("main") {
            let _ = main_win.set_focus();
        }
        Ok(())
    }
}

#[tauri::command]
async fn close_audience_window(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    if let Some(win) = app.get_webview_window("audience") {
        let _ = win.close();
    }
    let _ = app.emit("audience-closed", ());
    Ok(())
}

#[tauri::command]
fn sync_slide_state(app: tauri::AppHandle, state_json: String) -> Result<(), String> {
    if let Ok(mut guard) = LATEST_SLIDE_STATE.lock() {
        *guard = Some(state_json.clone());
    }
    app.emit("slide-sync", state_json).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_latest_slide_state() -> Option<String> {
    LATEST_SLIDE_STATE.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
fn read_pdf_bytes(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("Falha ao ler PDF: {}", e))
}

#[tauri::command]
fn save_text_file(path: String, content: String) -> Result<(), String> {
    fs::write(&path, content).map_err(|e| format!("Falha ao salvar arquivo: {}", e))
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Falha ao ler arquivo: {}", e))
}

fn decode_text_bytes(bytes: &[u8]) -> String {
    if let Some(b) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(b).into_owned();
    }
    if let Some(b) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = b
            .chunks_exact(2)
            .map(|p| u16::from_le_bytes([p[0], p[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(b) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = b
            .chunks_exact(2)
            .map(|p| u16::from_be_bytes([p[0], p[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

#[tauri::command]
fn load_sidecar_notes(pdf_path: String) -> Result<Option<String>, String> {
    let p = Path::new(&pdf_path);
    let note_md = p.with_extension("note.md");
    let notes_md = p.with_extension("notes.md");
    let target = if note_md.exists() {
        note_md
    } else if notes_md.exists() {
        notes_md
    } else {
        return Ok(None);
    };
    let bytes = fs::read(&target).map_err(|e| format!("Falha ao ler notas: {}", e))?;
    Ok(Some(decode_text_bytes(&bytes)))
}

#[tauri::command]
fn save_sidecar_notes(pdf_path: String, content: String) -> Result<String, String> {
    let p = Path::new(&pdf_path);
    let note_md = p.with_extension("note.md");
    fs::write(&note_md, content).map_err(|e| format!("Falha ao salvar .note.md: {}", e))?;
    Ok(note_md.to_string_lossy().into_owned())
}

#[derive(serde::Serialize)]
struct BeamerNavInfo {
    frames: Vec<(usize, usize)>,
    appendix_start: Option<usize>,
}

fn extract_brace_arg(s: &str) -> Option<(usize, &str)> {
    let trimmed = s.trim_start();
    let after_open = trimmed.strip_prefix('{')?;
    let close_idx = after_open.find('}')?;
    let num = after_open[..close_idx].trim().parse::<usize>().ok()?;
    Some((num, &after_open[close_idx + 1..]))
}

#[tauri::command]
fn read_beamer_nav(pdf_path: String) -> Result<Option<BeamerNavInfo>, String> {
    let nav_path = Path::new(&pdf_path).with_extension("nav");
    if !nav_path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&nav_path).map_err(|e| format!("Falha ao ler .nav: {}", e))?;
    let text = decode_text_bytes(&bytes);
    let mut frames: Vec<(usize, usize)> = Vec::new();
    let mut appendix_start: Option<usize> = None;

    for line in text.lines() {
        if let Some(pos) = line.find(r"\beamer@framepages") {
            let rest = &line[pos + r"\beamer@framepages".len()..];
            if let Some((a, rest2)) = extract_brace_arg(rest) {
                if let Some((b, _)) = extract_brace_arg(rest2) {
                    if a > 0 && b >= a {
                        frames.push((a, b));
                    }
                }
            }
        }
        if let Some(pos) = line.find(r"\beamer@appendixpages") {
            let rest = &line[pos + r"\beamer@appendixpages".len()..];
            if let Some((p, _)) = extract_brace_arg(rest) {
                if p > 0 {
                    appendix_start = Some(match appendix_start {
                        Some(cur) => cur.min(p),
                        None => p,
                    });
                }
            }
        }
    }

    Ok(Some(BeamerNavInfo {
        frames,
        appendix_start,
    }))
}

#[derive(serde::Serialize)]
struct NotesWithSource {
    source: String,
    content: String,
}

#[tauri::command]
fn load_notes_with_priority(pdf_path: String) -> Result<Option<NotesWithSource>, String> {
    let p = Path::new(&pdf_path);
    let note_md = if p.with_extension("note.md").exists() {
        Some(p.with_extension("note.md"))
    } else if p.with_extension("notes.md").exists() {
        Some(p.with_extension("notes.md"))
    } else {
        None
    };
    let pdfpc = if p.with_extension("pdfpc").exists() {
        Some(p.with_extension("pdfpc"))
    } else {
        None
    };

    let mtime = |path: &Path| -> Option<std::time::SystemTime> {
        fs::metadata(path).ok().and_then(|m| m.modified().ok())
    };

    match (note_md, pdfpc) {
        (Some(md_p), Some(pc_p)) => {
            let md_t = mtime(&md_p);
            let pc_t = mtime(&pc_p);
            if matches!((md_t, pc_t), (Some(mt), Some(pt)) if pt > mt) {
                let bytes = fs::read(&pc_p).map_err(|e| e.to_string())?;
                Ok(Some(NotesWithSource {
                    source: "pdfpc".to_string(),
                    content: decode_text_bytes(&bytes),
                }))
            } else {
                let bytes = fs::read(&md_p).map_err(|e| e.to_string())?;
                Ok(Some(NotesWithSource {
                    source: "note_md".to_string(),
                    content: decode_text_bytes(&bytes),
                }))
            }
        }
        (Some(md_p), None) => {
            let bytes = fs::read(&md_p).map_err(|e| e.to_string())?;
            Ok(Some(NotesWithSource {
                source: "note_md".to_string(),
                content: decode_text_bytes(&bytes),
            }))
        }
        (None, Some(pc_p)) => {
            let bytes = fs::read(&pc_p).map_err(|e| e.to_string())?;
            Ok(Some(NotesWithSource {
                source: "pdfpc".to_string(),
                content: decode_text_bytes(&bytes),
            }))
        }
        (None, None) => Ok(None),
    }
}

fn find_balanced_brace(s: &str, open_pos: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.get(open_pos).copied() != Some(b'{') {
        return None;
    }
    let mut depth = 0usize;
    let mut i = open_pos;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i += 2;
            continue;
        }
        if bytes[i] == b'{' {
            depth += 1;
        } else if bytes[i] == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn replace_latex_cmd_to_md(input: &str, cmd: &str, wrap_open: &str, wrap_close: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let needle = format!("\\{}{}", cmd, "{");
    while i < input.len() {
        if let Some(rel) = input[i..].find(&needle) {
            let hit = i + rel;
            out.push_str(&input[i..hit]);
            let brace_open = hit + needle.len() - 1;
            if let Some(brace_close) = find_balanced_brace(input, brace_open) {
                let inner = &input[brace_open + 1..brace_close];
                out.push_str(wrap_open);
                out.push_str(inner);
                out.push_str(wrap_close);
                i = brace_close + 1;
            } else {
                out.push_str(&input[hit..hit + needle.len()]);
                i = hit + needle.len();
            }
        } else {
            out.push_str(&input[i..]);
            break;
        }
    }
    out
}

fn latex_note_to_md(raw: &str) -> String {
    let mut s = raw.replace("\r\n", "\n");
    s = replace_latex_cmd_to_md(&s, "textbf", "**", "**");
    s = replace_latex_cmd_to_md(&s, "emph", "*", "*");
    s = replace_latex_cmd_to_md(&s, "textit", "*", "*");
    s = replace_latex_cmd_to_md(&s, "texttt", "`", "`");
    s = s.replace(r"\begin{itemize}", "");
    s = s.replace(r"\end{itemize}", "");
    s = s.replace(r"\\", "\n");
    let mut lines: Vec<String> = Vec::new();
    for line in s.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix(r"\item") {
            lines.push(format!("- {}", rest.trim_start()));
        } else if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
    }
    lines.join("\n").trim().to_string()
}

fn md_inline_to_latex(line: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if i + 1 < chars.len() && chars[i] == '*' && chars[i + 1] == '*' {
            if let Some(end) = chars[i + 2..].windows(2).position(|w| w == ['*', '*']) {
                let inner: String = chars[i + 2..i + 2 + end].iter().collect();
                out.push_str(&format!(r"\textbf{{{}}}", inner));
                i = i + 2 + end + 2;
                continue;
            }
        }
        if chars[i] == '*' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '*') {
                let inner: String = chars[i + 1..i + 1 + end].iter().collect();
                out.push_str(&format!(r"\emph{{{}}}", inner));
                i = i + 1 + end + 1;
                continue;
            }
        }
        if chars[i] == '`' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '`') {
                let inner: String = chars[i + 1..i + 1 + end].iter().collect();
                out.push_str(&format!(r"\texttt{{{}}}", inner));
                i = i + 1 + end + 1;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn md_note_to_latex(md: &str, indent: &str) -> String {
    let raw_lines: Vec<&str> = md
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    if raw_lines.is_empty() {
        return String::new();
    }
    let has_bullets = raw_lines
        .iter()
        .any(|l| l.starts_with("- ") || l.starts_with("* "));
    if has_bullets {
        let mut out = String::from("\\begin{itemize}\n");
        for l in raw_lines {
            let item_txt = l
                .strip_prefix("- ")
                .or_else(|| l.strip_prefix("* "))
                .unwrap_or(l);
            out.push_str(&format!("{}    \\item {}\n", indent, md_inline_to_latex(item_txt)));
        }
        out.push_str(&format!("{}  \\end{{itemize}}", indent));
        out
    } else {
        raw_lines
            .iter()
            .map(|l| md_inline_to_latex(l))
            .collect::<Vec<_>>()
            .join(" \\\\\n")
    }
}

struct TexFrameSpan {
    end_tag_start: usize,
    note_range: Option<(usize, usize)>, // entire `\note{...}` range
    note_inner: Option<String>,
    indent: String,
}

fn parse_tex_frames(src: &str) -> (Vec<TexFrameSpan>, Vec<(usize, usize)>) {
    // Returns (unique frame spans, occurrence -> span_idx resolving \againframe{label})
    let mut frames: Vec<TexFrameSpan> = Vec::new();
    let mut occurrences: Vec<(usize, usize)> = Vec::new(); // (1-based occ, frame_idx)
    let mut label_to_frame: std::collections::HashMap<String, usize> = std::collections::HashMap::new();

    let mut pos = 0usize;
    let mut occ_idx = 0usize;
    while pos < src.len() {
        let next_begin = src[pos..].find(r"\begin{frame}");
        let next_again = src[pos..].find(r"\againframe");
        let (is_again, hit) = match (next_begin, next_again) {
            (Some(b), Some(a)) => {
                if a < b {
                    (true, pos + a)
                } else {
                    (false, pos + b)
                }
            }
            (Some(b), None) => (false, pos + b),
            (None, Some(a)) => (true, pos + a),
            (None, None) => break,
        };

        // Skip if commented out on this line
        let line_start = src[..hit].rfind('\n').map(|i| i + 1).unwrap_or(0);
        if src[line_start..hit].contains('%') {
            pos = hit + 1;
            continue;
        }

        if is_again {
            let after = &src[hit + r"\againframe".len()..];
            if let Some(brace_rel) = after.find('{') {
                if brace_rel < 40 {
                    let open_abs = hit + r"\againframe".len() + brace_rel;
                    if let Some(close_abs) = find_balanced_brace(src, open_abs) {
                        let lbl = src[open_abs + 1..close_abs].trim().to_string();
                        if let Some(&target_idx) = label_to_frame.get(&lbl) {
                            occ_idx += 1;
                            occurrences.push((occ_idx, target_idx));
                        }
                        pos = close_abs + 1;
                        continue;
                    }
                }
            }
            pos = hit + r"\againframe".len();
            continue;
        }

        let body_start = hit + r"\begin{frame}".len();
        if let Some(end_rel) = src[body_start..].find(r"\end{frame}") {
            let end_tag_start = body_start + end_rel;
            let body = &src[body_start..end_tag_start];

            let indent: String = src[line_start..hit]
                .chars()
                .take_while(|c| *c == ' ' || *c == '\t')
                .collect();

            let mut label: Option<String> = None;
            if let Some(lpos) = body.find(r"\label{") {
                let open_abs = body_start + lpos + r"\label".len();
                if let Some(close_abs) = find_balanced_brace(src, open_abs) {
                    label = Some(src[open_abs + 1..close_abs].trim().to_string());
                }
            } else if let Some(lpos) = body.find("label=") {
                let rest = &body[lpos + 6..];
                let lbl: String = rest
                    .chars()
                    .take_while(|c| !matches!(c, ',' | ']' | '}' | ' ' | '\n' | '\r'))
                    .collect();
                if !lbl.is_empty() {
                    label = Some(lbl);
                }
            }

            let mut note_range: Option<(usize, usize)> = None;
            let mut note_inner: Option<String> = None;
            if let Some(npos) = body.find(r"\note{") {
                let abs_note = body_start + npos;
                let line_st = src[..abs_note].rfind('\n').map(|i| i + 1).unwrap_or(0);
                if !src[line_st..abs_note].contains('%') {
                    let open_abs = abs_note + r"\note".len();
                    if let Some(close_abs) = find_balanced_brace(src, open_abs) {
                        note_range = Some((abs_note, close_abs + 1));
                        note_inner = Some(src[open_abs + 1..close_abs].to_string());
                    }
                }
            }

            let frame_idx = frames.len();
            if let Some(ref lbl) = label {
                label_to_frame.insert(lbl.clone(), frame_idx);
            }
            frames.push(TexFrameSpan {
                end_tag_start,
                note_range,
                note_inner,
                indent,
            });
            occ_idx += 1;
            occurrences.push((occ_idx, frame_idx));
            pos = end_tag_start + r"\end{frame}".len();
        } else {
            break;
        }
    }

    (frames, occurrences)
}

#[derive(serde::Serialize)]
struct TexNotesPayload {
    tex_path: String,
    notes: std::collections::HashMap<usize, String>,
}

#[tauri::command]
fn load_tex_notes(pdf_path: String) -> Result<Option<TexNotesPayload>, String> {
    let tex_path = Path::new(&pdf_path).with_extension("tex");
    if !tex_path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&tex_path).map_err(|e| format!("Falha ao ler .tex: {}", e))?;
    let src = decode_text_bytes(&bytes);
    let (frames, occurrences) = parse_tex_frames(&src);
    let mut notes = std::collections::HashMap::new();
    for (occ_num, frame_idx) in occurrences {
        if let Some(ref raw_note) = frames[frame_idx].note_inner {
            let md = latex_note_to_md(raw_note);
            if !md.is_empty() {
                notes.insert(occ_num, md);
            }
        }
    }
    Ok(Some(TexNotesPayload {
        tex_path: tex_path.to_string_lossy().into_owned(),
        notes,
    }))
}

#[tauri::command]
fn save_tex_notes(
    pdf_path: String,
    notes: std::collections::HashMap<usize, String>,
) -> Result<String, String> {
    let tex_path = Path::new(&pdf_path).with_extension("tex");
    if !tex_path.exists() {
        return Err("NO_TEX_FILE".to_string());
    }
    let bytes = fs::read(&tex_path).map_err(|e| format!("Falha ao ler .tex: {}", e))?;
    let mut src = decode_text_bytes(&bytes);
    let (frames, occurrences) = parse_tex_frames(&src);

    // Map each frame_idx -> latest non-empty note string from occurrences
    let mut frame_updates: std::collections::HashMap<usize, String> = std::collections::HashMap::new();
    for (occ_num, frame_idx) in occurrences {
        if let Some(md) = notes.get(&occ_num) {
            frame_updates.insert(frame_idx, md.clone());
        }
    }

    // Apply edits from end to start so byte offsets remain valid
    let mut sorted_indices: Vec<usize> = frame_updates.keys().copied().collect();
    sorted_indices.sort_by(|a, b| frames[*b].end_tag_start.cmp(&frames[*a].end_tag_start));

    for idx in sorted_indices {
        let span = &frames[idx];
        let md = frame_updates.get(&idx).map(|s| s.as_str()).unwrap_or("").trim();
        let latex_inner = md_note_to_latex(md, &span.indent);

        if let Some((n_start, n_end)) = span.note_range {
            if latex_inner.is_empty() {
                src.replace_range(n_start..n_end, "");
            } else {
                src.replace_range(n_start..n_end, &format!("\\note{{{}}}", latex_inner));
            }
        } else if !latex_inner.is_empty() {
            let insert_txt = format!("{}  \\note{{{}}}\n", span.indent, latex_inner);
            src.insert_str(span.end_tag_start, &insert_txt);
        }
    }

    fs::write(&tex_path, src).map_err(|e| format!("Falha ao gravar .tex: {}", e))?;
    Ok(tex_path.to_string_lossy().into_owned())
}

#[tauri::command]
fn load_pdfpc_notes(pdf_path: String) -> Result<Option<String>, String> {
    let pdfpc = Path::new(&pdf_path).with_extension("pdfpc");
    if !pdfpc.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&pdfpc).map_err(|e| format!("Falha ao ler .pdfpc: {}", e))?;
    Ok(Some(decode_text_bytes(&bytes)))
}

#[tauri::command]
fn load_session_analytics(pdf_path: String) -> Result<Option<String>, String> {
    let sess = Path::new(&pdf_path).with_extension("session.json");
    if !sess.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&sess).map_err(|e| format!("Falha ao ler sessão: {}", e))?;
    Ok(Some(text))
}

#[tauri::command]
fn save_session_analytics(pdf_path: String, json: String) -> Result<(), String> {
    let sess = Path::new(&pdf_path).with_extension("session.json");
    fs::write(&sess, json).map_err(|e| format!("Falha ao salvar sessão: {}", e))
}

#[tauri::command]
fn get_initial_pdf_arg() -> Option<String> {
    std::env::args().skip(1).find(|a| {
        let low = a.to_lowercase();
        (low.ends_with(".pdf") || low.ends_with(".tex")) && Path::new(a).exists()
    })
}

fn silent_tex_cmd(program: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.stdin(std::process::Stdio::null());
    cmd
}

#[derive(serde::Serialize)]
struct TexDiagnostic {
    severity: String,
    file: String,
    line: Option<u32>,
    message: String,
}

#[derive(serde::Serialize)]
struct CompileTexResult {
    success: bool,
    pdf_path: String,
    tex_root: String,
    engine: String,
    diagnostics: Vec<TexDiagnostic>,
    log: String,
}

#[derive(serde::Serialize)]
struct SyncTexTarget {
    file: String,
    line: u32,
}

fn resolve_tex_root(initial: &Path) -> std::path::PathBuf {
    let mut current = initial.to_path_buf();
    for _ in 0..3 {
        let Ok(bytes) = fs::read(&current) else {
            break;
        };
        let text = decode_text_bytes(&bytes);
        let mut found_root: Option<std::path::PathBuf> = None;
        for line in text.lines().take(25) {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("% !TEX root") {
                if let Some(rhs) = rest.split('=').nth(1) {
                    let rel = rhs.trim();
                    if !rel.is_empty() {
                        if let Some(parent) = current.parent() {
                            let cand = parent.join(rel);
                            if cand.exists() {
                                found_root = Some(cand);
                            }
                        }
                    }
                }
            }
        }
        if let Some(next) = found_root {
            if next != current {
                current = next;
                continue;
            }
        }
        break;
    }
    current
}

fn detect_tex_engine(tex_path: &Path) -> String {
    let Ok(bytes) = fs::read(tex_path) else {
        return "pdflatex".to_string();
    };
    let text = decode_text_bytes(&bytes);
    for line in text.lines().take(30) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("% !TEX program") {
            if let Some(rhs) = rest.split('=').nth(1) {
                let prog = rhs.trim().to_lowercase();
                if matches!(prog.as_str(), "pdflatex" | "xelatex" | "lualatex" | "latexmk") {
                    return prog;
                }
            }
        }
    }
    if text.contains("fontspec") || text.contains("polyglossia") {
        return "xelatex".to_string();
    }
    if text.contains("luacode") || text.contains("luatextra") {
        return "lualatex".to_string();
    }
    "pdflatex".to_string()
}

fn parse_tex_log_diagnostics(log_text: &str, default_file: &str) -> Vec<TexDiagnostic> {
    let mut out = Vec::new();
    let lines: Vec<&str> = log_text.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with('!') {
            let mut line_num = None;
            for look in lines.iter().skip(idx + 1).take(4) {
                if let Some(rest) = look.trim().strip_prefix("l.") {
                    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                    if let Ok(n) = digits.parse::<u32>() {
                        line_num = Some(n);
                        break;
                    }
                }
            }
            out.push(TexDiagnostic {
                severity: "error".to_string(),
                file: default_file.to_string(),
                line: line_num,
                message: trimmed.to_string(),
            });
        } else if let Some(pos) = trimmed.find(".tex:") {
            let file_part = trimmed[..pos + 4].trim();
            let after = &trimmed[pos + 5..];
            let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(n) = digits.parse::<u32>() {
                let msg = after[digits.len()..].trim_start_matches(':').trim();
                out.push(TexDiagnostic {
                    severity: "error".to_string(),
                    file: file_part.to_string(),
                    line: Some(n),
                    message: msg.to_string(),
                });
            }
        } else if trimmed.contains("Warning:") {
            out.push(TexDiagnostic {
                severity: "warning".to_string(),
                file: default_file.to_string(),
                line: None,
                message: trimmed.to_string(),
            });
        }
        if out.len() >= 80 {
            break;
        }
    }
    out
}

fn log_needs_rerun(log_text: &str) -> bool {
    let low = log_text.to_lowercase();
    low.contains("rerun to get")
        || low.contains("label(s) may have changed")
        || low.contains("please (re)run")
        || low.contains("please rerun")
        || low.contains("table widths have changed")
}

#[tauri::command]
async fn compile_tex_deck(tex_path: String) -> Result<CompileTexResult, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<CompileTexResult, String> {
        let initial = Path::new(&tex_path);
        if !initial.exists() {
            return Err(format!("Arquivo .tex não encontrado: {}", tex_path));
        }
        let root_tex = resolve_tex_root(initial);
        let work_dir = root_tex.parent().unwrap_or_else(|| Path::new("."));
        let tex_name = root_tex
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Nome de arquivo .tex inválido")?
            .to_string();
        let stem = root_tex
            .file_stem()
            .and_then(|n| n.to_str())
            .ok_or("Stem inválido")?
            .to_string();
        let engine = detect_tex_engine(&root_tex);

        let run_pass = |eng: &str| -> Result<std::process::Output, String> {
            let mut cmd = silent_tex_cmd(eng);
            cmd.current_dir(work_dir);
            if eng == "latexmk" {
                cmd.args([
                    "-pdf",
                    "-interaction=nonstopmode",
                    "-file-line-error",
                    "-synctex=1",
                    &tex_name,
                ]);
            } else {
                cmd.args([
                    "-interaction=nonstopmode",
                    "-file-line-error",
                    "-synctex=1",
                    &tex_name,
                ]);
            }
            cmd.output()
                .map_err(|e| format!("Falha ao executar '{}': {}", eng, e))
        };

        let mut last_out = run_pass(&engine)?;

        if engine != "latexmk" {
            let bcf = work_dir.join(format!("{}.bcf", stem));
            let aux = work_dir.join(format!("{}.aux", stem));
            let aux_txt = fs::read_to_string(&aux).unwrap_or_default();
            if bcf.exists() {
                let _ = silent_tex_cmd("biber")
                    .current_dir(work_dir)
                    .arg(format!("{}.bcf", stem))
                    .output();
                last_out = run_pass(&engine)?;
            } else if aux_txt.contains(r"\bibdata") {
                let _ = silent_tex_cmd("bibtex")
                    .current_dir(work_dir)
                    .arg(format!("{}.aux", stem))
                    .output();
                last_out = run_pass(&engine)?;
            }

            for _ in 0..3 {
                let log_p = work_dir.join(format!("{}.log", stem));
                let log_txt = fs::read_to_string(&log_p).unwrap_or_default();
                if !log_needs_rerun(&log_txt) {
                    break;
                }
                last_out = run_pass(&engine)?;
            }
        }

        let log_path = work_dir.join(format!("{}.log", stem));
        let log_text = fs::read_to_string(&log_path).unwrap_or_else(|_| {
            format!(
                "{}\n{}",
                String::from_utf8_lossy(&last_out.stdout),
                String::from_utf8_lossy(&last_out.stderr)
            )
        });
        let pdf_path = work_dir.join(format!("{}.pdf", stem));
        let diagnostics = parse_tex_log_diagnostics(&log_text, &tex_name);
        let success = last_out.status.success() && pdf_path.exists();

        Ok(CompileTexResult {
            success,
            pdf_path: pdf_path.to_string_lossy().into_owned(),
            tex_root: root_tex.to_string_lossy().into_owned(),
            engine,
            diagnostics,
            log: log_text,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_file_mtime(path: String) -> Result<u64, String> {
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    let modified = meta.modified().map_err(|e| e.to_string())?;
    let dur = modified
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    Ok(dur.as_millis() as u64)
}

#[tauri::command]
fn synctex_inverse(
    pdf_path: String,
    page: u32,
    x: f64,
    y: f64,
) -> Result<Option<SyncTexTarget>, String> {
    let arg = format!("{}:{:.2}:{:.2}:{}", page, x, y, pdf_path);
    let out = silent_tex_cmd("synctex")
        .args(["edit", "-o", &arg])
        .output()
        .map_err(|e| format!("synctex indisponível: {}", e))?;

    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut file: Option<String> = None;
    let mut line: Option<u32> = None;
    for l in stdout.lines() {
        if let Some(f) = l.strip_prefix("Input:") {
            file = Some(f.trim().to_string());
        } else if let Some(n) = l.strip_prefix("Line:") {
            if let Ok(parsed) = n.trim().parse::<u32>() {
                line = Some(parsed);
            }
        }
        if file.is_some() && line.is_some() {
            break;
        }
    }

    Ok(match (file, line) {
        (Some(f), Some(ln)) => Some(SyncTexTarget { file: f, line: ln }),
        _ => None,
    })
}

#[derive(serde::Serialize)]
struct PdfAccessibilityRawAudit {
    has_struct_tree: bool,
    is_marked: bool,
    has_lang: bool,
    has_title: bool,
    figures_total: usize,
    figures_missing_alt: usize,
    has_to_unicode: bool,
    blocks_screen_readers: bool,
}

#[derive(serde::Serialize)]
struct AccessibilityIssueRaw {
    id: String,
    principle: String,
    severity: String,
    source: String,
    page: Option<usize>,
    message: String,
}

#[tauri::command]
fn audit_pdf_accessibility(pdf_path: String) -> Result<PdfAccessibilityRawAudit, String> {
    let bytes = fs::read(&pdf_path).map_err(|e| format!("Falha ao ler PDF: {}", e))?;
    let text = String::from_utf8_lossy(&bytes);

    let has_struct_tree = text.contains("/StructTreeRoot");
    let is_marked = text.contains("/Marked true") || text.contains("/Marked\ntrue");
    let has_lang = text.contains("/Lang(") || text.contains("/Lang (") || text.contains("/Lang<");
    let has_title = text.contains("/Title(") || text.contains("/Title (") || text.contains("/Title<");
    let has_to_unicode = text.contains("/ToUnicode");

    let mut figures_total = 0usize;
    let mut figures_missing_alt = 0usize;
    for marker in ["/S /Figure", "/S/Figure"] {
        let mut pos = 0usize;
        while let Some(rel) = text[pos..].find(marker) {
            let hit = pos + rel;
            figures_total += 1;
            let end = (hit + 320).min(text.len());
            let slice = &text[hit..end];
            if !slice.contains("/Alt") {
                figures_missing_alt += 1;
            }
            pos = hit + marker.len();
        }
    }

    let blocks_screen_readers = text.contains("/Encrypt") && !text.contains("/P -");

    Ok(PdfAccessibilityRawAudit {
        has_struct_tree,
        is_marked,
        has_lang,
        has_title,
        figures_total,
        figures_missing_alt,
        has_to_unicode,
        blocks_screen_readers,
    })
}

fn parse_rgb_color(token: &str, named: &std::collections::HashMap<String, [f64; 3]>) -> Option<[f64; 3]> {
    let t = token.trim().trim_matches('{').trim_matches('}');
    if let Some(rgb) = named.get(&t.to_lowercase()) {
        return Some(*rgb);
    }
    if let Some(hex) = t.strip_prefix('#') {
        if hex.len() == 6 {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()? as f64 / 255.0;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()? as f64 / 255.0;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()? as f64 / 255.0;
            return Some([r, g, b]);
        }
    }
    None
}

fn rel_luminance(rgb: [f64; 3]) -> f64 {
    let lin = |c: f64| {
        if c <= 0.03928 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
}

fn wcag_contrast(a: [f64; 3], b: [f64; 3]) -> f64 {
    let la = rel_luminance(a);
    let lb = rel_luminance(b);
    let (hi, lo) = if la > lb { (la, lb) } else { (lb, la) };
    (hi + 0.05) / (lo + 0.05)
}

#[tauri::command]
fn audit_tex_accessibility(
    pdf_path: String,
    tex_path: Option<String>,
) -> Result<Vec<AccessibilityIssueRaw>, String> {
    let resolved_tex = tex_path
        .map(std::path::PathBuf::from)
        .filter(|p| p.exists())
        .unwrap_or_else(|| Path::new(&pdf_path).with_extension("tex"));

    if !resolved_tex.exists() {
        return Ok(Vec::new());
    }

    let bytes = fs::read(&resolved_tex).map_err(|e| e.to_string())?;
    let src = decode_text_bytes(&bytes);
    let mut issues: Vec<AccessibilityIssueRaw> = Vec::new();

    let mut named: std::collections::HashMap<String, [f64; 3]> = std::collections::HashMap::new();
    named.insert("white".into(), [1.0, 1.0, 1.0]);
    named.insert("black".into(), [0.0, 0.0, 0.0]);
    named.insert("red".into(), [1.0, 0.0, 0.0]);
    named.insert("green".into(), [0.0, 0.5, 0.0]);
    named.insert("blue".into(), [0.0, 0.0, 1.0]);
    named.insert("yellow".into(), [1.0, 1.0, 0.0]);
    named.insert("cyan".into(), [0.0, 1.0, 1.0]);
    named.insert("magenta".into(), [1.0, 0.0, 1.0]);
    named.insert("gray".into(), [0.5, 0.5, 0.5]);

    let mut current_frame = 0usize;
    let mut in_frame = false;
    let mut frame_has_title = false;
    let mut in_tabular = false;
    let mut tabular_has_header = false;
    let mut tabular_frame = 1usize;

    for (line_idx, raw_line) in src.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('%') {
            continue;
        }

        // Track frames
        if line.contains(r"\begin{frame}") {
            current_frame += 1;
            in_frame = true;
            frame_has_title = line.contains(r"\frametitle") || {
                // \begin{frame}{Title}
                let after = line.split(r"\begin{frame}").nth(1).unwrap_or("");
                after.trim_start().starts_with('{')
            };
        }
        if in_frame && line.contains(r"\frametitle") {
            frame_has_title = true;
        }
        if in_frame && line.contains(r"\end{frame}") {
            if !frame_has_title {
                issues.push(AccessibilityIssueRaw {
                    id: format!("tex_frametitle_{}", line_idx),
                    principle: "Operável".into(),
                    severity: "warning".into(),
                    source: "TeX".into(),
                    page: Some(current_frame.max(1)),
                    message: format!(
                        "Frame {} (linha {}) sem \\frametitle.",
                        current_frame,
                        line_idx + 1
                    ),
                });
            }
            in_frame = false;
        }

        // \includegraphics without alt= or decorative
        if line.contains(r"\includegraphics") && !line.contains("alt=") && !line.contains("decorative") {
            issues.push(AccessibilityIssueRaw {
                id: format!("tex_img_{}", line_idx),
                principle: "Perceptível".into(),
                severity: "error".into(),
                source: "TeX".into(),
                page: Some(current_frame.max(1)),
                message: format!(
                    "Linha {}: \\includegraphics sem texto alternativo (alt= ou decorative).",
                    line_idx + 1
                ),
            });
        }

        // Vague links or raw URLs
        let low = line.to_lowercase();
        if low.contains(r"\url{http")
            || (low.contains(r"\href{")
                && (low.contains("{clique aqui}")
                    || low.contains("{click here}")
                    || low.contains("{aqui}")
                    || low.contains("{here}")))
        {
            issues.push(AccessibilityIssueRaw {
                id: format!("tex_link_{}", line_idx),
                principle: "Operável".into(),
                severity: "warning".into(),
                source: "TeX".into(),
                page: Some(current_frame.max(1)),
                message: format!(
                    "Linha {}: Link vago ou URL crua (prefira texto descritivo em \\href).",
                    line_idx + 1
                ),
            });
        }

        // Tables without header
        if line.contains(r"\begin{tabular}") {
            in_tabular = true;
            tabular_has_header = false;
            tabular_frame = current_frame.max(1);
        }
        if in_tabular
            && (line.contains(r"\toprule")
                || line.contains(r"\hline")
                || line.contains(r"\textbf")
                || line.contains(r"\thead"))
        {
            tabular_has_header = true;
        }
        if in_tabular && line.contains(r"\end{tabular}") {
            if !tabular_has_header {
                issues.push(AccessibilityIssueRaw {
                    id: format!("tex_tbl_{}", line_idx),
                    principle: "Robusto".into(),
                    severity: "warning".into(),
                    source: "TeX".into(),
                    page: Some(tabular_frame),
                    message: format!(
                        "Tabela próxima à linha {} sem cabeçalho explícito (\\toprule / \\textbf).",
                        line_idx + 1
                    ),
                });
            }
            in_tabular = false;
        }

        // \definecolor{name}{HTML}{RRGGBB} or {RGB}{r,g,b}
        if let Some(pos) = line.find(r"\definecolor{") {
            let rest = &line[pos + r"\definecolor{".len()..];
            let parts: Vec<&str> = rest.split('}').collect();
            if parts.len() >= 3 {
                let cname = parts[0].trim().to_lowercase();
                let model = parts[1].trim_start_matches('{').trim();
                let val = parts[2].trim_start_matches('{').trim();
                if model.eq_ignore_ascii_case("HTML") && val.len() == 6 {
                    if let (Ok(r), Ok(g), Ok(b)) = (
                        u8::from_str_radix(&val[0..2], 16),
                        u8::from_str_radix(&val[2..4], 16),
                        u8::from_str_radix(&val[4..6], 16),
                    ) {
                        named.insert(cname, [r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0]);
                    }
                } else if model.eq_ignore_ascii_case("RGB") {
                    let nums: Vec<f64> = val
                        .split(',')
                        .filter_map(|n| n.trim().parse::<f64>().ok())
                        .collect();
                    if nums.len() == 3 {
                        named.insert(cname, [nums[0] / 255.0, nums[1] / 255.0, nums[2] / 255.0]);
                    }
                }
            }
        }

        // \setbeamercolor{...}{fg=...,bg=...}
        if let Some(pos) = line.find(r"\setbeamercolor{") {
            if let Some(open2) = line[pos..].find("}{") {
                let spec = &line[pos + open2 + 2..];
                let end2 = spec.find('}').unwrap_or(spec.len());
                let body = &spec[..end2];
                let mut fg: Option<[f64; 3]> = None;
                let mut bg: Option<[f64; 3]> = None;
                for kv in body.split(',') {
                    if let Some(v) = kv.trim().strip_prefix("fg=") {
                        fg = parse_rgb_color(v, &named);
                    } else if let Some(v) = kv.trim().strip_prefix("bg=") {
                        bg = parse_rgb_color(v, &named);
                    }
                }
                if let (Some(f_rgb), Some(b_rgb)) = (fg, bg) {
                    let ratio = wcag_contrast(f_rgb, b_rgb);
                    if ratio < 4.5 {
                        issues.push(AccessibilityIssueRaw {
                            id: format!("tex_contrast_{}", line_idx),
                            principle: "Perceptível".into(),
                            severity: "error".into(),
                            source: "TeX".into(),
                            page: Some(current_frame.max(1)),
                            message: format!(
                                "Linha {}: Contraste WCAG 2.2 insuficiente ({:.2}:1 < 4.5:1) em \\setbeamercolor.",
                                line_idx + 1,
                                ratio
                            ),
                        });
                    }
                }
            }
        }
    }

    Ok(issues)
}

#[tauri::command]
fn resolve_media_path(pdf_path: String, raw_uri: String) -> Result<String, String> {
    let mut cleaned = raw_uri.trim().to_string();
    if let Some(rest) = cleaned.strip_prefix("forjaslide-video:") {
        cleaned = rest.to_string();
    } else if let Some(rest) = cleaned.strip_prefix("file:///") {
        cleaned = rest.to_string();
    } else if let Some(rest) = cleaned.strip_prefix("file://") {
        cleaned = rest.to_string();
    }

    let pdf_p = Path::new(&pdf_path);
    let project_dir = pdf_p
        .parent()
        .ok_or("Diretório do projeto inválido")?;
    let canonical_project = fs::canonicalize(project_dir)
        .map_err(|e| format!("Falha ao resolver diretório do projeto: {}", e))?;

    let candidate = if Path::new(&cleaned).is_absolute() {
        Path::new(&cleaned).to_path_buf()
    } else {
        project_dir.join(&cleaned)
    };

    let canonical_target = fs::canonicalize(&candidate)
        .map_err(|e| format!("Arquivo de mídia não encontrado: {}", e))?;

    if !canonical_target.starts_with(&canonical_project) {
        return Err("Acesso negado: mídia fora da pasta do projeto.".to_string());
    }

    Ok(canonical_target.to_string_lossy().into_owned())
}

#[tauri::command]
fn open_tex_at_line(file: String, line: u32) -> Result<(), String> {
    let code_arg = format!("{}:{}", file, line);
    if silent_tex_cmd("code").args(["-g", &code_arg]).spawn().is_ok() {
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&file).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&file).spawn();
    }
    Ok(())
}

#[tauri::command]
fn open_manual_pdf(file_name: String, bytes: Vec<u8>) -> Result<(), String> {
    let dir = std::env::temp_dir().join("forjatex-manuals");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe_name = Path::new(&file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("manual.pdf");
    let dest = dir.join(safe_name);
    fs::write(&dest, bytes).map_err(|e| format!("Falha ao salvar manual: {}", e))?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dest)
            .spawn()
            .map_err(|e| format!("Falha ao abrir PDF: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&dest)
            .spawn()
            .map_err(|e| format!("Falha ao abrir PDF: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dest)
            .spawn()
            .map_err(|e| format!("Falha ao abrir PDF: {}", e))?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init());

    #[cfg(not(target_os = "android"))]
    let builder = builder.on_window_event(|window, event| {
        if window.label() == "main" {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let app = window.app_handle().clone();
                std::thread::spawn(move || {
                    if let Some(aud) = app.get_webview_window("audience") {
                        let _ = aud.close();
                    }
                    std::thread::sleep(std::time::Duration::from_millis(80));
                    std::process::exit(0);
                });
            }
        }
    });

    builder
        .invoke_handler(tauri::generate_handler![
            get_platform_info,
            list_monitors,
            enable_extend_display_mode,
            open_audience_window,
            close_audience_window,
            sync_slide_state,
            get_latest_slide_state,
            read_pdf_bytes,
            save_text_file,
            read_text_file,
            load_sidecar_notes,
            save_sidecar_notes,
            load_notes_with_priority,
            load_tex_notes,
            save_tex_notes,
            load_pdfpc_notes,
            read_beamer_nav,
            load_session_analytics,
            save_session_analytics,
            get_initial_pdf_arg,
            compile_tex_deck,
            get_file_mtime,
            synctex_inverse,
            open_tex_at_line,
            resolve_media_path,
            audit_pdf_accessibility,
            audit_tex_accessibility,
            open_manual_pdf,
            remote::start_remote_server,
            remote::stop_remote_server,
            remote::get_remote_status,
            remote::update_remote_state,
            self_update::check_suite_manifest,
            self_update::trigger_self_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running ForjaSlide");
}


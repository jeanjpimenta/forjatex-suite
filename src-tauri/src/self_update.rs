use std::path::PathBuf;
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const MANIFEST_URL: &str =
    "https://github.com/jeanjpimenta/forjatex-suite/releases/latest/download/suite-manifest.json";

fn silent_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd.stdin(Stdio::null());
    cmd
}

#[tauri::command]
pub async fn check_suite_manifest() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| -> Result<String, String> {
        let out = silent_cmd("curl")
            .args(["-fsSL", "--max-time", "6", MANIFEST_URL])
            .output()
            .map_err(|e| format!("Falha ao consultar manifesto: {}", e))?;
        if !out.status.success() {
            return Err("Manifesto indisponível no momento.".to_string());
        }
        String::from_utf8(out.stdout).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn find_suite_exe() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            candidates.push(PathBuf::from(&local).join("ForjaTeX App Suite").join("forjatex-suite.exe"));
            candidates.push(PathBuf::from(&local).join("Programs").join("ForjaTeX App Suite").join("forjatex-suite.exe"));
        }
        if let Ok(pf) = std::env::var("ProgramFiles") {
            candidates.push(PathBuf::from(&pf).join("ForjaTeX App Suite").join("forjatex-suite.exe"));
        }
        candidates.into_iter().find(|p| p.exists())
    }
    #[cfg(not(target_os = "windows"))]
    {
        [
            "/usr/bin/forjatex-suite",
            "/usr/local/bin/forjatex-suite",
        ]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.exists())
    }
}

#[tauri::command]
pub async fn trigger_self_update(
    app: tauri::AppHandle,
    app_id: String,
    installer_url: String,
    file_name: String,
) -> Result<(), String> {
    if let Some(suite_exe) = find_suite_exe() {
        Command::new(&suite_exe)
            .args(["--update", &app_id])
            .spawn()
            .map_err(|e| format!("Falha ao abrir ForjaTeX App Suite: {}", e))?;
        app.exit(0);
        return Ok(());
    }

    let safe_name = std::path::Path::new(&file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("forjatex-update.msi")
        .to_string();

    let dest = std::env::temp_dir().join("forjatex-updates").join(&safe_name);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let url_clone = installer_url.clone();
    let dest_clone = dest.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let out = silent_cmd("curl")
            .args(["-fSL", "--max-time", "180", "-o"])
            .arg(&dest_clone)
            .arg(&url_clone)
            .output()
            .map_err(|e| format!("Falha ao baixar instalador: {}", e))?;
        if !out.status.success() {
            return Err("Falha ao baixar o instalador do GitHub Releases.".to_string());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    #[cfg(target_os = "windows")]
    {
        let dest_str = dest.to_string_lossy().to_string();
        if safe_name.to_lowercase().ends_with(".msi") {
            Command::new("msiexec")
                .args(["/i", &dest_str, "/passive"])
                .spawn()
                .map_err(|e| format!("Falha ao iniciar instalador MSI: {}", e))?;
        } else {
            Command::new(&dest)
                .spawn()
                .map_err(|e| format!("Falha ao iniciar instalador: {}", e))?;
        }
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&dest)
            .spawn()
            .map_err(|e| format!("Falha ao abrir instalador: {}", e))?;
    }

    app.exit(0);
    Ok(())
}

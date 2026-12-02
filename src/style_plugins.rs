// 音乐墙样式插件：只读取 manifest.json + theme.css，不执行任何脚本。
// 安装目录优先 <exe>/style-plugins/themes，不可写时回退到 app_data/style-plugins/themes。

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

const SCHEMA_VERSION: u64 = 1;
const API_VERSION: u64 = 1;
const MAX_THEME_CSS: usize = 256 * 1024;
const MAX_MANIFEST: u64 = 32 * 1024;

#[derive(Serialize, Clone)]
pub struct WallThemeInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub layout: String,
    pub entry: String,
    pub path: String,
    pub builtin: bool,
    pub css: String,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct WallThemeScan {
    pub root: String,
    pub themes: Vec<WallThemeInfo>,
}

#[tauri::command]
pub fn style_wall_themes_scan(app: AppHandle) -> Result<WallThemeScan, String> {
    let root = style_root(&app);
    let themes_dir = root.join("themes");
    fs::create_dir_all(&themes_dir).map_err(|e| format!("创建样式插件目录失败：{e}"))?;
    let _ = fs::create_dir_all(root.join("visuals"));

    let mut themes = Vec::new();
    if let Ok(read) = fs::read_dir(&themes_dir) {
        for item in read.flatten() {
            let dir = item.path();
            if !dir.is_dir() {
                continue;
            }
            let dir_name = item.file_name().to_string_lossy().to_string();
            if dir_name.starts_with('.') {
                continue;
            }
            themes.push(read_theme(&dir, &dir_name));
        }
    }
    themes.sort_by(|a, b| a.id.to_lowercase().cmp(&b.id.to_lowercase()));

    Ok(WallThemeScan {
        root: root.to_string_lossy().to_string(),
        themes,
    })
}

#[tauri::command]
pub fn style_wall_themes_dir(app: AppHandle) -> Result<String, String> {
    Ok(style_root(&app).to_string_lossy().to_string())
}

#[tauri::command]
pub fn style_wall_themes_open_dir(app: AppHandle) -> Result<String, String> {
    let dir = style_root(&app);
    fs::create_dir_all(&dir).map_err(|e| format!("创建样式插件目录失败：{e}"))?;
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("打开样式插件目录失败：{e}"))?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("打开样式插件目录失败：{e}"))?;
    #[cfg(all(unix, not(target_os = "macos")))]
    std::process::Command::new("xdg-open")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("打开样式插件目录失败：{e}"))?;
    Ok(dir.to_string_lossy().to_string())
}

fn read_theme(dir: &Path, dir_name: &str) -> WallThemeInfo {
    let mut info = WallThemeInfo {
        id: dir_name.to_string(),
        name: dir_name.to_string(),
        version: String::new(),
        description: String::new(),
        layout: "mosaic".into(),
        entry: "theme.css".into(),
        path: dir.to_string_lossy().to_string(),
        builtin: false,
        css: String::new(),
        error: None,
    };

    let manifest_path = dir.join("manifest.json");
    if let Ok(meta) = fs::metadata(&manifest_path) {
        if meta.len() > MAX_MANIFEST {
            info.error = Some("manifest.json 超过 32 KB 限制".into());
            return info;
        }
    }
    let manifest = match fs::read_to_string(&manifest_path) {
        Ok(text) => match serde_json::from_str::<Value>(&text) {
            Ok(value) => value,
            Err(e) => {
                info.error = Some(format!("manifest.json 解析失败：{e}"));
                return info;
            }
        },
        Err(e) => {
            info.error = Some(format!("读取 manifest.json 失败：{e}"));
            return info;
        }
    };

    let schema = manifest
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .unwrap_or(SCHEMA_VERSION);
    if schema != SCHEMA_VERSION {
        info.error = Some(format!(
            "不支持的 schemaVersion：{schema}，当前只支持 {SCHEMA_VERSION}"
        ));
        return info;
    }

    let kind = manifest
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("wall-theme");
    if kind != "wall-theme" {
        info.error = Some(format!("kind 必须是 wall-theme，当前是 {kind}"));
        return info;
    }

    let id = manifest
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or(dir_name)
        .to_string();
    if !is_safe_id(&id) {
        info.error = Some(format!("插件 id 不合法：{id}"));
        return info;
    }
    if id != dir_name {
        info.error = Some(format!("manifest id（{id}）必须与文件夹名（{dir_name}）一致"));
        return info;
    }
    info.id = id;

    let api = manifest
        .get("apiVersion")
        .and_then(Value::as_u64)
        .unwrap_or(API_VERSION);
    if api > API_VERSION {
        info.error = Some(format!(
            "插件 API 版本 {api} 高于当前支持的 {API_VERSION}"
        ));
        return info;
    }

    info.name = manifest
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(dir_name)
        .to_string();
    info.version = manifest
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    info.description = manifest
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let layout = manifest
        .get("layout")
        .and_then(Value::as_str)
        .unwrap_or("mosaic");
    if !matches!(layout, "mosaic" | "poster" | "film" | "constellation" | "shelf") {
        info.error = Some(format!(
            "layout 只能是 mosaic / poster / film / constellation / shelf，当前是 {layout}"
        ));
        return info;
    }
    info.layout = layout.to_string();

    let entry = manifest
        .get("entry")
        .and_then(Value::as_str)
        .unwrap_or("theme.css");
    if entry.to_ascii_lowercase() != "theme.css" {
        info.error = Some("entry 必须是 theme.css".into());
        return info;
    }
    info.entry = entry.to_string();

    let css_path = match safe_join(dir, entry) {
        Ok(path) => path,
        Err(e) => {
            info.error = Some(e);
            return info;
        }
    };
    let meta = match fs::metadata(&css_path) {
        Ok(meta) => meta,
        Err(e) => {
            info.error = Some(format!("读取 {entry} 失败：{e}"));
            return info;
        }
    };
    if !meta.is_file() {
        info.error = Some(format!("{entry} 不是文件"));
        return info;
    }
    if meta.len() as usize > MAX_THEME_CSS {
        info.error = Some(format!(
            "{entry} 超过 {} KB 限制",
            MAX_THEME_CSS / 1024
        ));
        return info;
    }
    match fs::read_to_string(&css_path) {
        Ok(text) => info.css = text,
        Err(e) => info.error = Some(format!("读取 {entry} 失败：{e}")),
    }
    info
}

fn safe_join(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("entry 不允许包含路径分隔符或 ..".into());
    }
    let path = dir.join(name);
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("解析 {name} 路径失败：{e}"))?;
    let base = dir
        .canonicalize()
        .map_err(|e| format!("解析插件目录失败：{e}"))?;
    if !canonical.starts_with(&base) {
        return Err("entry 指向插件目录之外".into());
    }
    Ok(canonical)
}

fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && !id.starts_with('.')
}

fn style_root(app: &AppHandle) -> PathBuf {
    let fallback = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    if let Some(install) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()))
    {
        let root = install.join("style-plugins");
        if fs::create_dir_all(&root).is_ok() && is_writable(&root) {
            return root;
        }
    }
    let root = fallback.join("style-plugins");
    let _ = fs::create_dir_all(&root);
    root
}

fn is_writable(dir: &Path) -> bool {
    let probe = dir.join(".write-probe");
    match fs::write(&probe, b"1") {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

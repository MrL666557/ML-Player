//! 桌面悬浮歌词窗口：创建/关闭、几何持久化、锁定穿透、壁纸底层模式

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

pub const FLOAT_LABEL: &str = "float-lyric";
pub const PV_WALL_LABEL: &str = "pv-wall";
const DEFAULT_W: f64 = 920.0;
const DEFAULT_H: f64 = 150.0;

static FLOAT_LOCKED: AtomicBool = AtomicBool::new(false);

#[derive(serde::Serialize, serde::Deserialize)]
pub struct FloatGeometry {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

fn geo_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("float-lyric.json"))
}

fn load_geometry(app: &AppHandle) -> Option<FloatGeometry> {
    let text = std::fs::read_to_string(geo_path(app)?).ok()?;
    serde_json::from_str(&text).ok()
}

/// 在全局 on_window_event 里对 Moved/Resized 调用
pub fn save_geometry(app: &AppHandle, win: &tauri::Window) {
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        return;
    };
    let Some(path) = geo_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let geo = FloatGeometry {
        x: pos.x,
        y: pos.y,
        w: size.width,
        h: size.height,
    };
    if let Ok(text) = serde_json::to_string(&geo) {
        let _ = std::fs::write(path, text);
    }
}

/// 创建（或显示）悬浮歌词窗
#[tauri::command]
pub fn float_lyric_show(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(FLOAT_LABEL) {
        let _ = win.show();
        return Ok(());
    }
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        FLOAT_LABEL,
        tauri::WebviewUrl::App("index.html?float=1".into()),
    )
    .title("ML Player 歌词")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .shadow(false)
    .minimizable(false)
    .maximizable(false)
    .inner_size(DEFAULT_W, DEFAULT_H);

    if let Some(g) = load_geometry(&app) {
        builder = builder
            .position(g.x as f64, g.y as f64)
            .inner_size(g.w as f64, g.h as f64);
    } else if let Ok(Some(m)) = app.primary_monitor() {
        // 默认贴在主屏底部居中
        let ms = m.size();
        let x = ((ms.width as f64 - DEFAULT_W) / 2.0).max(0.0);
        let y = (ms.height as f64 - DEFAULT_H - 120.0).max(0.0);
        builder = builder.position(x, y);
    }

    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn float_lyric_hide(app: AppHandle) -> Result<(), String> {
    FLOAT_LOCKED.store(false, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window(FLOAT_LABEL) {
        win.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn float_lyric_is_open(app: AppHandle) -> bool {
    app.get_webview_window(FLOAT_LABEL).is_some()
}

/// 锁定：完全点击穿透（桌面歌词常见形态）；解锁后恢复交互
#[tauri::command]
pub fn float_lyric_set_locked(app: AppHandle, locked: bool) -> Result<(), String> {
    FLOAT_LOCKED.store(locked, Ordering::Relaxed);
    let Some(win) = app.get_webview_window(FLOAT_LABEL) else {
        return Ok(());
    };
    win.set_ignore_cursor_events(locked)
        .map_err(|e| e.to_string())
}

/// 桌面 PV 壁纸：全屏透明窗口，只渲染 PV 动效，点击穿透
/// 注意：不能用 always_on_bottom（Windows 上会被压到桌面窗口之下而完全不可见），
/// 这里用普通窗口层级：点击别的窗口后它自然沉到下面
#[tauri::command]
pub async fn pv_wall_show(app: AppHandle) -> Result<(), String> {
    let win = if let Some(win) = app.get_webview_window(PV_WALL_LABEL) {
        win
    } else {
        tauri::WebviewWindowBuilder::new(
            &app,
            PV_WALL_LABEL,
            tauri::WebviewUrl::App("index.html?pvwall=1".into()),
        )
        .title("ML Player PV")
        .transparent(true)
        .decorations(false)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .focused(false)
        .minimizable(false)
        .maximizable(false)
        .build()
        .map_err(|e| e.to_string())?
    };
    win.set_ignore_cursor_events(true)
        .map_err(|e| e.to_string())?;
    win.set_fullscreen(true).map_err(|e| e.to_string())?;
    win.show().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn pv_wall_hide(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(PV_WALL_LABEL) {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
pub fn pv_wall_is_open(app: AppHandle) -> bool {
    app.get_webview_window(PV_WALL_LABEL).is_some()
}

/// 壁纸模式：沉到所有窗口之下（桌面底层）
#[tauri::command]
pub fn float_lyric_set_wallpaper(app: AppHandle, on: bool) -> Result<(), String> {
    let Some(win) = app.get_webview_window(FLOAT_LABEL) else {
        return Ok(());
    };
    win.set_always_on_bottom(on).map_err(|e| e.to_string())?;
    win.set_always_on_top(!on).map_err(|e| e.to_string())?;
    Ok(())
}

/// 悬停穿透：光标在歌词空白区时穿透过去，回到热区（拖拽条）自动恢复交互。
/// 前端 mousemove 命中可交互区时发 ignore=false，落在空白区发 ignore=true + hot 矩形
/// （窗口内 CSS 逻辑像素坐标）；穿透期间 webview 收不到事件，由这里轮询光标位置，
/// 只在光标进入热区时恢复，避免"穿透→立即恢复→再穿透"的闪烁循环。
#[tauri::command]
pub fn float_lyric_set_click_through(
    app: AppHandle,
    ignore: bool,
    hot: Option<Vec<f64>>,
) -> Result<(), String> {
    if FLOAT_LOCKED.load(Ordering::Relaxed) {
        return Ok(()); // 锁定态优先级最高，穿透保持开启
    }
    let Some(win) = app.get_webview_window(FLOAT_LABEL) else {
        return Ok(());
    };
    if !ignore {
        return win
            .set_ignore_cursor_events(false)
            .map_err(|e| e.to_string());
    }
    win.set_ignore_cursor_events(true)
        .map_err(|e| e.to_string())?;
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(60));
        let Some(win) = app.get_webview_window(FLOAT_LABEL) else {
            break;
        };
        if FLOAT_LOCKED.load(Ordering::Relaxed) {
            break; // 进入锁定态，恢复交给解锁命令
        }
        let (Ok(pos), Ok(scale)) = (win.outer_position(), win.scale_factor()) else {
            break;
        };
        let Ok(cursor) = win.cursor_position() else {
            continue;
        };
        // hot = [x, y, w, h]（逻辑像素，相对窗口客户区左上角）
        let restore = match &hot {
            Some(h) if h.len() == 4 => {
                let x1 = pos.x as f64 + h[0] * scale;
                let y1 = pos.y as f64 + h[1] * scale;
                let x2 = pos.x as f64 + (h[0] + h[2]) * scale;
                let y2 = pos.y as f64 + (h[1] + h[3]) * scale;
                cursor.x >= x1 && cursor.x < x2 && cursor.y >= y1 && cursor.y < y2
            }
            _ => match win.outer_size() {
                // 没给热区则退化为整个窗口区域
                Ok(size) => {
                    let x1 = pos.x as f64;
                    let y1 = pos.y as f64;
                    cursor.x >= x1
                        && cursor.x < x1 + size.width as f64
                        && cursor.y >= y1
                        && cursor.y < y1 + size.height as f64
                }
                Err(_) => break,
            },
        };
        if restore {
            let _ = win.set_ignore_cursor_events(false);
            break;
        }
    });
    Ok(())
}

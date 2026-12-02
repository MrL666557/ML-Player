// Tauri 命令：全部插件操作，重活都丢到 blocking 线程池，避免卡住界面

use std::sync::Arc;

use serde_json::Value;
use tauri::State;

use crate::plugin::manager::{PluginInfo, PluginManager, ProviderInfo};

type Mgr<'a> = State<'a, Arc<PluginManager>>;

async fn blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("插件任务执行失败: {e}"))
}

#[tauri::command]
pub async fn plugin_scan(mgr: Mgr<'_>) -> Result<Vec<PluginInfo>, String> {
    let mgr = mgr.inner().clone();
    blocking(move || {
        mgr.reconcile();
        mgr.list()
    })
    .await
}

#[tauri::command]
pub async fn plugin_install_local(mgr: Mgr<'_>) -> Result<String, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("选择插件包")
        .add_filter("ML 插件包", &["zip", "mlplugin"])
        .pick_file()
        .await;
    let Some(file) = picked else {
        return Ok(String::new());
    };
    let bytes = tokio::fs::read(file.path())
        .await
        .map_err(|e| format!("读取插件包失败: {e}"))?;
    let mgr = mgr.inner().clone();
    blocking(move || mgr.install_zip(&bytes)).await?
}

#[tauri::command]
pub async fn plugin_install_url(mgr: Mgr<'_>, url: String) -> Result<String, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("仅支持 http(s) 插件包地址".into());
    }
    let response = reqwest::Client::new()
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载失败: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("下载失败：HTTP {}", response.status()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("下载失败: {e}"))?;
    let mgr = mgr.inner().clone();
    blocking(move || mgr.install_zip(&bytes)).await?
}

#[tauri::command]
pub async fn plugin_set_enabled(mgr: Mgr<'_>, id: String, enabled: bool) -> Result<(), String> {
    let mgr = mgr.inner().clone();
    blocking(move || mgr.set_enabled(&id, enabled)).await?
}

#[tauri::command]
pub async fn plugin_reload(mgr: Mgr<'_>, id: String) -> Result<(), String> {
    let mgr = mgr.inner().clone();
    blocking(move || mgr.reload(&id)).await?
}

#[tauri::command]
pub async fn plugin_uninstall(mgr: Mgr<'_>, id: String) -> Result<(), String> {
    let mgr = mgr.inner().clone();
    blocking(move || mgr.uninstall(&id)).await?
}

#[tauri::command]
pub async fn plugin_get_settings(mgr: Mgr<'_>, id: String) -> Result<Value, String> {
    mgr.settings_value(&id)
}

#[tauri::command]
pub async fn plugin_set_settings(mgr: Mgr<'_>, id: String, values: Value) -> Result<(), String> {
    let mgr = mgr.inner().clone();
    blocking(move || mgr.set_settings(&id, values)).await?
}

#[tauri::command]
pub async fn plugin_get_ui_state(mgr: Mgr<'_>, id: String) -> Result<Value, String> {
    mgr.ui_state(&id)
}

/// 前端把播放器等事件统一上报，由事件总线分发给订阅了该主题的插件
#[tauri::command]
pub async fn plugin_emit_event(mgr: Mgr<'_>, topic: String, data: Value) -> Result<(), String> {
    mgr.emit_event(&topic, data);
    Ok(())
}

/// 已启用的音乐源插件列表，前端用它渲染搜索源选择
#[tauri::command]
pub async fn plugin_music_providers(mgr: Mgr<'_>) -> Result<Vec<ProviderInfo>, String> {
    Ok(mgr.providers())
}

/// 音乐源统一调用入口，payload 为 JSON 值，原样转成字符串交给插件
#[tauri::command]
pub async fn plugin_music_call(
    mgr: Mgr<'_>,
    plugin_id: String,
    op: String,
    payload: Value,
) -> Result<String, String> {
    let mgr = mgr.inner().clone();
    let payload = payload.to_string();
    blocking(move || mgr.provider_call(&plugin_id, &op, &payload)).await?
}

#[tauri::command]
pub async fn plugin_get_logs(
    mgr: Mgr<'_>,
    id: Option<String>,
    limit: Option<usize>,
) -> Result<String, String> {
    Ok(mgr.read_logs(id.as_deref(), limit.unwrap_or(200).clamp(1, 2000)))
}

#[tauri::command]
pub async fn plugin_clear_logs(mgr: Mgr<'_>, id: Option<String>) -> Result<(), String> {
    mgr.clear_logs(id.as_deref());
    Ok(())
}

#[tauri::command]
pub async fn plugin_dir(mgr: Mgr<'_>) -> Result<String, String> {
    Ok(mgr.root().to_string_lossy().to_string())
}

#[tauri::command]
pub async fn plugin_open_dir(mgr: Mgr<'_>) -> Result<String, String> {
    let dir = mgr.root().to_path_buf();
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("打开插件目录失败：{e}"))?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("打开插件目录失败：{e}"))?;
    #[cfg(all(unix, not(target_os = "macos")))]
    std::process::Command::new("xdg-open")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("打开插件目录失败：{e}"))?;
    Ok(dir.to_string_lossy().to_string())
}

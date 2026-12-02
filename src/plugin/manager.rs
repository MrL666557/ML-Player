// 插件管理：扫描、安装、启停、重载、卸载、事件分发、开发热重载

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use notify::Watcher;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager as _};

use crate::plugin::bindings::ml::plugin::types::LogLevel;
use crate::plugin::bus::{envelope, Bus};
use crate::plugin::host::HostCtx;
use crate::plugin::log::PluginLog;
use crate::plugin::manifest::{is_safe_dir_name, Manifest, Permissions, ProviderMeta};
use crate::plugin::runtime::{self, PluginRuntime};
use crate::plugin::settings::SettingsStore;
use crate::plugin::ui_state::UiState;
use crate::plugin::zip::{extract_zip, find_plugin_root, MAX_ARCHIVE_SIZE};

/// 运行期无法删除（文件被占用）时留下的待删标记
const DELETE_MARKER: &str = ".mlbox_delete";
/// CLI `dev` 写完插件后写这个文件触发热重载
const DEV_TRIGGER: &str = ".dev-trigger";
const MAX_SETTINGS_JSON: usize = 64 * 1024;

pub struct PluginEntry {
    pub id: String,
    pub dir_name: String,
    pub dir: PathBuf,
    /// None 表示目录里的 manifest 无效；dev 热重载与 reconcile 时会刷新
    pub manifest: Mutex<Option<Manifest>>,
    pub enabled: AtomicBool,
    pub error: Mutex<String>,
    pub runtime: Mutex<Option<PluginRuntime>>,
}

#[derive(Serialize)]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub authors: Vec<String>,
    pub description: String,
    pub enabled: bool,
    pub running: bool,
    pub error: String,
    pub path: String,
    pub permissions: Permissions,
    pub has_ui: bool,
    pub provider: Option<ProviderMeta>,
}

/// 前端搜索源选择用的精简信息
#[derive(Serialize, Clone)]
pub struct ProviderInfo {
    pub plugin_id: String,
    pub plugin_name: String,
    pub id: String,
    pub name: String,
}

pub struct PluginManager {
    app: AppHandle,
    root: PathBuf,
    state_path: PathBuf,
    logs: Arc<PluginLog>,
    settings: Arc<SettingsStore>,
    ui: Arc<UiState>,
    bus: Arc<Bus>,
    entries: Mutex<HashMap<String, Arc<PluginEntry>>>,
}

pub fn init(app: &AppHandle) -> Arc<PluginManager> {
    let manager = Arc::new(PluginManager::new(app));
    manager.reconcile();
    manager.start_dev_watch();
    manager
}

impl PluginManager {
    fn new(app: &AppHandle) -> Self {
        let (app_root, root) = resolve_roots(app);
        let _ = fs::create_dir_all(&root);
        cleanup_pending_deletes(&root);
        Self {
            app: app.clone(),
            root,
            state_path: app_root.join("plugin_state.json"),
            logs: Arc::new(PluginLog::new(app_root.join("plugin-logs"))),
            settings: Arc::new(SettingsStore::load(app_root.join("plugin_settings.json"))),
            ui: Arc::new(UiState::default()),
            bus: Arc::new(Bus::default()),
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    // ================= 列表 =================

    pub fn list(&self) -> Vec<PluginInfo> {
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut list: Vec<PluginInfo> = entries.values().map(|entry| self.info(entry)).collect();
        list.sort_by_key(|p| p.name.to_lowercase());
        list
    }

    fn info(&self, entry: &Arc<PluginEntry>) -> PluginInfo {
        let running = entry
            .runtime
            .lock()
            .map(|r| r.is_some())
            .unwrap_or(false);
        let error = entry
            .error
            .lock()
            .map(|e| e.clone())
            .unwrap_or_default();
        let manifest = entry
            .manifest
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        match &manifest {
            Some(manifest) => PluginInfo {
                id: entry.id.clone(),
                name: manifest.package.name.clone(),
                version: manifest.package.version.clone(),
                authors: manifest.package.authors.clone(),
                description: manifest.package.description.clone(),
                enabled: entry.enabled.load(Ordering::Relaxed),
                running,
                error,
                path: entry.dir.to_string_lossy().to_string(),
                permissions: manifest.permissions.clone(),
                has_ui: self.ui.has_ui(&entry.id),
                provider: manifest.provider.clone(),
            },
            None => PluginInfo {
                id: entry.id.clone(),
                name: entry.dir_name.clone(),
                version: String::new(),
                authors: Vec::new(),
                description: String::new(),
                enabled: false,
                running: false,
                error,
                path: entry.dir.to_string_lossy().to_string(),
                permissions: Permissions::default(),
                has_ui: false,
                provider: None,
            },
        }
    }

    /// 已启用的音乐源插件，供搜索页做源选择
    pub fn providers(&self) -> Vec<ProviderInfo> {
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut list: Vec<ProviderInfo> = entries
            .values()
            .filter(|entry| entry.enabled.load(Ordering::Relaxed))
            .filter_map(|entry| {
                let manifest = entry
                    .manifest
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone()?;
                if !manifest.permissions.music_provider {
                    return None;
                }
                let meta = manifest.provider.clone()?;
                let running = entry.runtime.lock().map(|r| r.is_some()).unwrap_or(false);
                if !running {
                    return None;
                }
                Some(ProviderInfo {
                    plugin_id: entry.id.clone(),
                    plugin_name: manifest.package.name.clone(),
                    id: meta.id,
                    name: meta.name,
                })
            })
            .collect();
        list.sort_by_key(|p| p.name.to_lowercase());
        list
    }

    /// 转发前端的音乐源调用
    pub fn provider_call(&self, key: &str, op: &str, payload: &str) -> Result<String, String> {
        let entry = self.entry(key).ok_or("插件不存在")?;
        let manifest = entry_manifest(&entry).ok_or("插件无效")?;
        if !manifest.permissions.music_provider {
            return Err("插件没有声明音乐源权限".into());
        }
        if !entry.enabled.load(Ordering::Relaxed) {
            return Err("插件未启用".into());
        }
        let runtime = entry
            .runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let runtime = runtime.as_ref().ok_or("插件未运行")?;
        runtime.provider_call(op, payload)
    }

    fn entry(&self, key: &str) -> Option<Arc<PluginEntry>> {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        entries.get(key).cloned().or_else(|| {
            entries
                .values()
                .find(|entry| entry.dir_name == key)
                .cloned()
        })
    }

    // ================= 扫描与运行状态同步 =================

    pub fn reconcile(&self) {
        let state = self.read_state();
        let mut stale: Vec<Arc<PluginEntry>> = self
            .entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
            .map(|(_, entry)| entry)
            .collect();
        let mut next: HashMap<String, Arc<PluginEntry>> = HashMap::new();

        if let Ok(read) = fs::read_dir(&self.root) {
            for item in read.flatten() {
                let dir = item.path();
                if !dir.is_dir() {
                    continue;
                }
                let dir_name = item.file_name().to_string_lossy().to_string();
                if dir_name.starts_with('.') {
                    continue;
                }
                if dir.join(DELETE_MARKER).exists() {
                    let _ = fs::remove_dir_all(&dir);
                    continue;
                }
                let (id, manifest, mut error) = match Manifest::load(&dir) {
                    Ok(manifest) => (manifest.package.id.clone(), Some(manifest), String::new()),
                    Err(e) => {
                        let hint = if e.contains("缺少 manifest.toml") {
                            format!("{e}（旧格式插件不兼容，可在此删除）")
                        } else {
                            e
                        };
                        (dir_name.clone(), None, hint)
                    }
                };
                let enabled = manifest.is_some() && *state.get(&id).unwrap_or(&true);
                let reused = stale
                    .iter()
                    .position(|entry| entry.dir == dir)
                    .map(|index| stale.remove(index));
                let entry = match reused {
                    Some(entry) => {
                        entry.enabled.store(enabled, Ordering::Relaxed);
                        let message = if manifest.is_some() {
                            String::new()
                        } else {
                            error.clone()
                        };
                        *entry.manifest.lock().unwrap_or_else(|e| e.into_inner()) = manifest;
                        *entry.error.lock().unwrap_or_else(|e| e.into_inner()) = message;
                        entry
                    }
                    None => {
                        if manifest.is_some() {
                            error.clear();
                        }
                        Arc::new(PluginEntry {
                            id: id.clone(),
                            dir_name,
                            dir,
                            manifest: Mutex::new(manifest),
                            enabled: AtomicBool::new(enabled),
                            error: Mutex::new(error),
                            runtime: Mutex::new(None),
                        })
                    }
                };
                next.insert(id, entry);
            }
        }

        for entry in stale {
            self.stop_runtime(&entry);
        }

        for entry in next.values() {
            let valid = entry
                .manifest
                .lock()
                .map(|m| m.is_some())
                .unwrap_or(false);
            let want = entry.enabled.load(Ordering::Relaxed);
            let running = entry.runtime.lock().map(|r| r.is_some()).unwrap_or(false);
            if valid && want && !running {
                self.start_runtime(entry);
            } else if (!valid || !want) && running {
                self.stop_runtime(entry);
            }
        }

        *self.entries.lock().unwrap_or_else(|e| e.into_inner()) = next;
    }

    fn start_runtime(&self, entry: &Arc<PluginEntry>) {
        if entry.runtime.lock().map(|r| r.is_some()).unwrap_or(false) {
            return;
        }
        let Some(manifest) = entry
            .manifest
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        else {
            return;
        };
        let manifest = Arc::new(manifest);
        let ctx = Arc::new(HostCtx {
            app: self.app.clone(),
            plugin_id: entry.id.clone(),
            manifest: manifest.clone(),
            settings: self.settings.clone(),
            ui: self.ui.clone(),
            bus: self.bus.clone(),
            logs: self.logs.clone(),
        });
        let wasm_path = entry.dir.join(&manifest.module.path);
        let weak = Arc::downgrade(entry);
        let logs = self.logs.clone();
        let plugin_id = entry.id.clone();
        let on_error: Arc<dyn Fn(String) + Send + Sync> = Arc::new(move |message: String| {
            logs.write(&plugin_id, LogLevel::Error, &message);
            if let Some(entry) = weak.upgrade() {
                *entry.error.lock().unwrap_or_else(|e| e.into_inner()) = message;
            }
        });
        match PluginRuntime::start(ctx, wasm_path, manifest.module.keep_alive, on_error) {
            Ok(runtime) => {
                *entry.runtime.lock().unwrap_or_else(|e| e.into_inner()) = Some(runtime);
                *entry.error.lock().unwrap_or_else(|e| e.into_inner()) = String::new();
                self.logs.write(&entry.id, LogLevel::Info, "插件已启动");
            }
            Err(e) => {
                let message = format!("启动失败: {e}");
                *entry.error.lock().unwrap_or_else(|e| e.into_inner()) = message.clone();
                self.logs.write(&entry.id, LogLevel::Error, &message);
            }
        }
        let _ = self.app.emit("plugin:changed", json!({ "id": entry.id }));
    }

    fn stop_runtime(&self, entry: &Arc<PluginEntry>) {
        let runtime = entry
            .runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(runtime) = runtime {
            runtime.stop();
            self.logs.write(&entry.id, LogLevel::Info, "插件已停止");
        }
        self.bus.clear_plugin(&entry.id);
        self.ui.clear_plugin(&entry.id);
        let _ = self
            .app
            .emit("plugin:ui-changed", json!({ "id": entry.id }));
        let _ = self.app.emit("plugin:changed", json!({ "id": entry.id }));
    }

    // ================= 启用 / 重载 / 卸载 / 安装 =================

    pub fn set_enabled(&self, key: &str, enabled: bool) -> Result<(), String> {
        let entry = self.entry(key).ok_or("插件不存在")?;
        if entry_manifest(&entry).is_none() {
            return Err("插件无效，无法启用".into());
        }
        entry.enabled.store(enabled, Ordering::Relaxed);
        let mut state = self.read_state();
        state.insert(entry.id.clone(), enabled);
        self.write_state(&state)?;
        if enabled {
            self.start_runtime(&entry);
        } else {
            self.stop_runtime(&entry);
        }
        Ok(())
    }

    pub fn reload(&self, key: &str) -> Result<(), String> {
        let entry = self.entry(key).ok_or("插件不存在")?;
        // 重载前重读 manifest，保证 dev 构建改了版本号/权限后立即生效
        match Manifest::load(&entry.dir) {
            Ok(manifest) => {
                *entry.manifest.lock().unwrap_or_else(|e| e.into_inner()) = Some(manifest);
                *entry.error.lock().unwrap_or_else(|e| e.into_inner()) = String::new();
            }
            Err(e) => {
                *entry
                    .error
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = e.clone();
                return Err(e);
            }
        }
        if !entry.enabled.load(Ordering::Relaxed) {
            return Err("插件未启用".into());
        }
        self.stop_runtime(&entry);
        self.start_runtime(&entry);
        let error = entry
            .error
            .lock()
            .map(|e| e.clone())
            .unwrap_or_default();
        if error.is_empty() {
            Ok(())
        } else {
            Err(error)
        }
    }

    pub fn uninstall(&self, key: &str) -> Result<(), String> {
        let entry = self.entry(key).ok_or("插件不存在")?;
        if !is_safe_dir_name(&entry.dir_name) {
            return Err("插件目录名非法".into());
        }
        self.stop_runtime(&entry);
        {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            entries.remove(&entry.id);
            entries.remove(&entry.dir_name);
        }
        self.settings.remove(&entry.id);
        self.logs.clear(&entry.id);
        let mut state = self.read_state();
        state.remove(&entry.id);
        let _ = self.write_state(&state);
        if fs::remove_dir_all(&entry.dir).is_err() {
            let _ = fs::write(entry.dir.join(DELETE_MARKER), b"");
        }
        let _ = self
            .app
            .emit("plugin:ui-changed", json!({ "id": entry.id }));
        Ok(())
    }

    /// 安装 zip 插件包：解压 → 校验 manifest → 预编译 WASM → 落在插件目录 → 立即启用
    pub fn install_zip(&self, bytes: &[u8]) -> Result<String, String> {
        if bytes.len() > MAX_ARCHIVE_SIZE {
            return Err("插件包超过 32MB".into());
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let tmp = self.root.join(format!(".tmp_{stamp}"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
        if let Err(e) = extract_zip(bytes, &tmp) {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
        let plugin_dir = match find_plugin_root(&tmp) {
            Some(dir) => dir,
            None => {
                let _ = fs::remove_dir_all(&tmp);
                return Err("插件包缺少 manifest.toml".into());
            }
        };
        let manifest = match Manifest::load(&plugin_dir) {
            Ok(manifest) => manifest,
            Err(e) => {
                let _ = fs::remove_dir_all(&tmp);
                return Err(e);
            }
        };
        if let Err(e) = runtime::validate_wasm(&plugin_dir.join(&manifest.module.path)) {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
        let id = manifest.package.id.clone();
        if let Some(old) = self.entry(&id) {
            self.stop_runtime(&old);
        }
        let dest = self.root.join(&id);
        if dest.exists() {
            fs::remove_dir_all(&dest).map_err(|e| format!("覆盖旧插件失败: {e}"))?;
        }
        if fs::rename(&plugin_dir, &dest).is_err() {
            copy_dir(&plugin_dir, &dest)?;
        }
        let _ = fs::remove_dir_all(&tmp);

        let mut state = self.read_state();
        state.insert(id.clone(), true);
        self.write_state(&state)?;
        self.reconcile();
        Ok(id)
    }

    // ================= 设置 / UI / 事件 / 日志 =================

    pub fn settings_value(&self, key: &str) -> Result<Value, String> {
        let entry = self.entry(key).ok_or("插件不存在")?;
        Ok(self.settings.get(&entry.id))
    }

    pub fn set_settings(&self, key: &str, values: Value) -> Result<(), String> {
        let entry = self.entry(key).ok_or("插件不存在")?;
        if entry_manifest(&entry).is_none() {
            return Err("插件无效".into());
        }
        if !values.is_object() {
            return Err("插件设置必须是 JSON 对象".into());
        }
        if values.to_string().len() > MAX_SETTINGS_JSON {
            return Err("插件设置超过 64KB".into());
        }
        self.settings.set(&entry.id, values.clone())?;
        let runtime = entry
            .runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(runtime) = runtime.as_ref() {
            if let Err(e) = runtime.form_change("main", &values.to_string()) {
                self.logs.write(
                    &entry.id,
                    LogLevel::Warn,
                    &format!("设置已保存，但插件处理失败: {e}"),
                );
            }
        }
        Ok(())
    }

    pub fn ui_state(&self, key: &str) -> Result<Value, String> {
        let entry = self.entry(key).ok_or("插件不存在")?;
        Ok(json!({
            "id": entry.id,
            "name": entry_manifest(&entry)
                .map(|m| m.package.name)
                .unwrap_or_else(|| entry.dir_name.clone()),
            "theme": self.ui.theme(&entry.id),
            "forms": self.ui.forms(&entry.id),
        }))
    }

    pub fn emit_event(&self, topic: &str, data: Value) {
        if topic.is_empty() || topic.len() > 64 {
            return;
        }
        let payload = envelope(topic, data);
        for id in self.bus.subscribers(topic) {
            let Some(entry) = self.entry(&id) else {
                continue;
            };
            let runtime = entry
                .runtime
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(runtime) = runtime.as_ref() {
                runtime.send_event(topic, &payload);
            }
        }
    }

    pub fn read_logs(&self, key: Option<&str>, limit: usize) -> String {
        match key {
            Some(key) => {
                let id = self
                    .entry(key)
                    .map(|entry| entry.id.clone())
                    .unwrap_or_else(|| key.to_string());
                self.logs.tail(&id, limit)
            }
            None => {
                let entries = self
                    .entries
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let mut parts = Vec::new();
                for entry in entries.values() {
                    let tail = self.logs.tail(&entry.id, limit.min(60));
                    if !tail.trim().is_empty() && tail != "暂无插件日志" {
                        parts.push(format!("===== {} =====\n{tail}", entry.id));
                    }
                }
                if parts.is_empty() {
                    "暂无插件日志".into()
                } else {
                    parts.join("\n\n")
                }
            }
        }
    }

    pub fn clear_logs(&self, key: Option<&str>) {
        match key {
            Some(key) => {
                let id = self
                    .entry(key)
                    .map(|entry| entry.id.clone())
                    .unwrap_or_else(|| key.to_string());
                self.logs.clear(&id);
            }
            None => {
                let entries = self
                    .entries
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                for entry in entries.values() {
                    self.logs.clear(&entry.id);
                }
            }
        }
    }

    // ================= 状态持久化 =================

    fn read_state(&self) -> HashMap<String, bool> {
        fs::read_to_string(&self.state_path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    fn write_state(&self, state: &HashMap<String, bool>) -> Result<(), String> {
        let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
        fs::write(&self.state_path, text).map_err(|e| format!("写入插件状态失败: {e}"))
    }

    // ================= 开发热重载 =================

    fn start_dev_watch(self: &Arc<Self>) {
        let root = self.root.clone();
        let weak = Arc::downgrade(self);
        let _ = std::thread::Builder::new()
            .name("ml-plugin-devwatch".into())
            .spawn(move || {
                let (tx, rx) = std::sync::mpsc::channel();
                let mut watcher = match notify::recommended_watcher(move |event| {
                    let _ = tx.send(event);
                }) {
                    Ok(watcher) => watcher,
                    Err(_) => return,
                };
                if watcher
                    .watch(&root, notify::RecursiveMode::Recursive)
                    .is_err()
                {
                    return;
                }
                let mut last = Instant::now() - Duration::from_secs(1);
                loop {
                    let Ok(Ok(event)) = rx.recv() else {
                        break;
                    };
                    let triggers: Vec<PathBuf> = event
                        .paths
                        .into_iter()
                        .filter(|path| {
                            path.file_name()
                                .map(|n| n == DEV_TRIGGER)
                                .unwrap_or(false)
                        })
                        .collect();
                    if triggers.is_empty() || last.elapsed() < Duration::from_millis(300) {
                        continue;
                    }
                    last = Instant::now();
                    let Some(manager) = weak.upgrade() else {
                        break;
                    };
                    // CLI dev 可能新装了插件目录，先扫描再重载
                    manager.reconcile();
                    for trigger in triggers {
                        let Some(dir_name) = trigger
                            .parent()
                            .and_then(|p| p.file_name())
                            .map(|n| n.to_string_lossy().to_string())
                        else {
                            continue;
                        };
                        match manager.reload(&dir_name) {
                            Ok(()) => manager.logs.write(
                                &dir_name,
                                LogLevel::Info,
                                "开发模式热重载完成",
                            ),
                            Err(e) => manager.logs.write(
                                &dir_name,
                                LogLevel::Warn,
                                &format!("开发模式热重载失败: {e}"),
                            ),
                        }
                    }
                }
            });
    }
}

fn entry_manifest(entry: &PluginEntry) -> Option<Manifest> {
    entry
        .manifest
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

fn cleanup_pending_deletes(root: &Path) {
    let Ok(read) = fs::read_dir(root) else {
        return;
    };
    for item in read.flatten() {
        let path = item.path();
        if path.is_dir() && path.join(DELETE_MARKER).exists() {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn copy_dir(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for item in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let from = item.path();
        let to = dst.join(item.file_name());
        if from.is_dir() {
            copy_dir(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// 插件与插件数据优先放在程序安装目录，避免占用 C 盘用户目录；
/// 安装目录不可写（如 Program Files）时回退到系统用户目录。
fn resolve_roots(app: &AppHandle) -> (PathBuf, PathBuf) {
    let fallback = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    if let Some(install) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()))
    {
        let root = install.join("plugins");
        if fs::create_dir_all(&root).is_ok() && is_writable(&root) {
            migrate_from(&fallback, &install);
            return (install, root);
        }
    }
    let root = fallback.join("plugins");
    let _ = fs::create_dir_all(&root);
    (fallback, root)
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

/// 把旧版本放在用户目录里的插件和数据搬到安装目录（只补缺失，不覆盖）
fn migrate_from(old_root: &Path, new_root: &Path) {
    if old_root == new_root {
        return;
    }
    let old_plugins = old_root.join("plugins");
    if old_plugins.is_dir() {
        if let Ok(read) = fs::read_dir(&old_plugins) {
            let dst_root = new_root.join("plugins");
            for item in read.flatten() {
                let from = item.path();
                let to = dst_root.join(item.file_name());
                if to.exists() {
                    continue;
                }
                if from.is_dir() {
                    let _ = copy_dir(&from, &to);
                } else {
                    let _ = fs::copy(&from, &to);
                }
            }
        }
    }
    for name in ["plugin_state.json", "plugin_settings.json"] {
        let from = old_root.join(name);
        let to = new_root.join(name);
        if from.is_file() && !to.exists() {
            let _ = fs::copy(&from, &to);
        }
    }
}


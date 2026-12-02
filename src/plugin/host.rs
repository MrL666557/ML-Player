// 权限校验与宿主能力实现的唯一落点

use std::collections::HashMap;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use wasmtime::StoreLimits;

use crate::plugin::bindings;
use crate::plugin::bindings::ml::plugin::host_api::Host as HostApi;
use crate::plugin::bindings::ml::plugin::types::{LogLevel, PluginError};
use crate::plugin::bus::Bus;
use crate::plugin::log::PluginLog;
use crate::plugin::manifest::Manifest;
use crate::plugin::settings::SettingsStore;
use crate::plugin::ui_state::{self, UiState};

/// 插件实例可以访问的全部宿主服务
pub struct HostCtx {
    pub app: AppHandle,
    pub plugin_id: String,
    pub manifest: Arc<Manifest>,
    pub settings: Arc<SettingsStore>,
    pub ui: Arc<UiState>,
    pub bus: Arc<Bus>,
    pub logs: Arc<PluginLog>,
}

impl HostCtx {
    fn deny(&self, what: &str) -> PluginError {
        PluginError {
            code: "permission-denied".into(),
            message: format!("插件 {} 未获得 {what} 权限", self.plugin_id),
        }
    }

    fn invalid(msg: String) -> PluginError {
        PluginError {
            code: "invalid-argument".into(),
            message: msg,
        }
    }

    fn notify_ui(&self) {
        let _ = self.app.emit(
            "plugin:ui-changed",
            serde_json::json!({ "id": self.plugin_id }),
        );
    }
}

/// wasmtime Store 的宿主数据，一个插件实例一份
pub struct PluginState {
    pub ctx: Arc<HostCtx>,
    /// 插件可见的设置快照，set-settings 时同步更新
    pub settings: Value,
    pub limits: StoreLimits,
    pub table: wasmtime::component::ResourceTable,
    pub wasi: wasmtime_wasi::WasiCtx,
}

impl PluginState {
    pub fn new(ctx: Arc<HostCtx>) -> Self {
        let settings = ctx.settings.get(&ctx.plugin_id);
        Self {
            ctx,
            settings,
            limits: wasmtime::StoreLimitsBuilder::new()
                .memory_size(64 * 1024 * 1024)
                .table_elements(10_000)
                .instances(8)
                .build(),
            table: wasmtime::component::ResourceTable::new(),
            wasi: wasmtime_wasi::WasiCtxBuilder::new().build(),
        }
    }
}

impl wasmtime_wasi::WasiView for PluginState {
    fn ctx(&mut self) -> wasmtime_wasi::WasiCtxView<'_> {
        wasmtime_wasi::WasiCtxView {
            ctx: &mut self.wasi,
            table: &mut self.table,
        }
    }
}

impl bindings::ml::plugin::types::Host for PluginState {}

impl HostApi for PluginState {
    fn log(&mut self, level: LogLevel, message: String) {
        // 基础能力：日志不需要权限
        self.ctx
            .logs
            .write(&self.ctx.plugin_id, level, &message);
    }

    fn get_settings(&mut self) -> String {
        self.settings.to_string()
    }

    fn set_settings(&mut self, json: String) -> Result<(), PluginError> {
        if json.len() > 64 * 1024 {
            return Err(HostCtx::invalid("设置数据超过 64KB".into()));
        }
        let value: Value = serde_json::from_str(&json)
            .map_err(|e| HostCtx::invalid(format!("设置 JSON 解析失败: {e}")))?;
        if !value.is_object() {
            return Err(HostCtx::invalid("设置必须是 JSON 对象".into()));
        }
        self.ctx
            .settings
            .set(&self.ctx.plugin_id, value.clone())
            .map_err(HostCtx::invalid)?;
        self.settings = value;
        Ok(())
    }

    fn subscribe(&mut self, topic: String) -> Result<(), PluginError> {
        if !self.ctx.manifest.permissions.event_topics.iter().any(|t| t == &topic) {
            return Err(self.ctx.deny(&format!("事件 {topic} 订阅")));
        }
        self.ctx.bus.subscribe(&self.ctx.plugin_id, &topic);
        Ok(())
    }

    fn unsubscribe(&mut self, topic: String) -> Result<(), PluginError> {
        self.ctx.bus.unsubscribe(&self.ctx.plugin_id, &topic);
        Ok(())
    }

    fn set_theme(&mut self, json: String) -> Result<(), PluginError> {
        if !self.ctx.manifest.permissions.theme {
            return Err(self.ctx.deny("主题"));
        }
        let theme = ui_state::parse_theme(&json).map_err(HostCtx::invalid)?;
        self.ctx.ui.set_theme(&self.ctx.plugin_id, theme);
        self.ctx.notify_ui();
        Ok(())
    }

    fn clear_theme(&mut self) -> Result<(), PluginError> {
        if !self.ctx.manifest.permissions.theme {
            return Err(self.ctx.deny("主题"));
        }
        self.ctx.ui.clear_theme(&self.ctx.plugin_id);
        self.ctx.notify_ui();
        Ok(())
    }

    fn set_declarative_form(&mut self, form_id: String, json: String) -> Result<(), PluginError> {
        if !self.ctx.manifest.permissions.ui_panel {
            return Err(self.ctx.deny("声明式界面"));
        }
        if form_id.is_empty() || form_id.len() > 64 {
            return Err(HostCtx::invalid("form-id 非法".into()));
        }
        let schema = ui_state::parse_form(&json).map_err(HostCtx::invalid)?;
        self.ctx.ui.set_form(&self.ctx.plugin_id, &form_id, schema);
        self.ctx.notify_ui();
        Ok(())
    }

    fn http_fetch(&mut self, request_json: String) -> Result<String, PluginError> {
        let request: FetchRequest = serde_json::from_str(&request_json)
            .map_err(|e| HostCtx::invalid(format!("请求 JSON 解析失败: {e}")))?;
        let Some(host) = url_host(&request.url) else {
            return Err(HostCtx::invalid("URL 非法".into()));
        };
        if !host_allowed(&host, &self.ctx.manifest.permissions.network) {
            return Err(self.ctx.deny(&format!("访问 {host}")));
        }
        fetch_blocking(request).map_err(|e| PluginError {
            code: "network-error".into(),
            message: e,
        })
    }
}

#[derive(Debug, Deserialize)]
struct FetchRequest {
    url: String,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    body: Option<String>,
}

fn fetch_blocking(request: FetchRequest) -> Result<String, String> {
    let method = request
        .method
        .unwrap_or_else(|| "GET".into())
        .to_ascii_uppercase();
    if method != "GET" && method != "POST" {
        return Err("仅支持 GET / POST".into());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let url = request.url.clone();
    let body = request.body.clone();
    let headers = request.headers.clone();
    tauri::async_runtime::block_on(async move {
        let mut builder = if method == "POST" {
            client.post(url)
        } else {
            client.get(url)
        };
        for (k, v) in headers {
            builder = builder.header(k, v);
        }
        if let Some(body) = body {
            builder = builder.body(body);
        }
        let response = builder.send().await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status()));
        }
        let bytes = response.bytes().await.map_err(|e| e.to_string())?;
        if bytes.len() > 1024 * 1024 {
            return Err("响应超过 1MB".into());
        }
        Ok(String::from_utf8_lossy(&bytes).to_string())
    })
}

fn url_host(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .split('@')
        .next_back()
        .unwrap_or_default();
    let host = host.split(':').next().unwrap_or_default();
    if host.is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

fn host_allowed(host: &str, whitelist: &[String]) -> bool {
    whitelist.iter().any(|entry| {
        let entry = entry.trim().to_ascii_lowercase();
        if let Some(suffix) = entry.strip_prefix("*.") {
            host == suffix || host.ends_with(&format!(".{suffix}"))
        } else {
            host == entry
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_whitelist() {
        let list = vec!["api.example.com".to_string(), "*.music.test".to_string()];
        assert!(host_allowed("api.example.com", &list));
        assert!(!host_allowed("evil.example.com", &list));
        assert!(host_allowed("a.music.test", &list));
        assert!(host_allowed("music.test", &list));
        assert!(!host_allowed("music.test.evil.com", &list));
    }

    #[test]
    fn parse_host() {
        assert_eq!(
            url_host("https://api.example.com/v1/x?y=1").as_deref(),
            Some("api.example.com")
        );
        assert_eq!(
            url_host("http://127.0.0.1:8080/x").as_deref(),
            Some("127.0.0.1")
        );
        assert!(url_host("ftp://x").is_none());
    }
}

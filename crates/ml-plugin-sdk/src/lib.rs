//! ML-Player WASM 插件 Rust SDK
//!
//! 提供 wit-bindgen 再导出与事件信封解析工具。仓库内的插件工程可以把
//! `ml-plugin-sdk` 作为 path 依赖，然后用 `ml_plugin_sdk::generate!` 生成绑定；
//! 仓库外的独立工程直接依赖 `wit-bindgen` 即可。

pub use wit_bindgen::generate;

use serde::de::DeserializeOwned;
use serde_json::Value;

/// 宿主发来事件的统一信封
#[derive(Debug, Clone, serde::Deserialize)]
pub struct EventEnvelope {
    pub v: u32,
    pub topic: String,
    pub ts: u64,
    pub data: Value,
}

/// 解析 on-event 收到的 payload
pub fn parse_event(payload_json: &str) -> Result<EventEnvelope, String> {
    serde_json::from_str(payload_json).map_err(|e| format!("事件 JSON 解析失败: {e}"))
}

/// 从事件里取出强类型数据
pub fn event_data<T: DeserializeOwned>(payload_json: &str) -> Result<T, String> {
    let envelope = parse_event(payload_json)?;
    serde_json::from_value(envelope.data).map_err(|e| format!("事件数据解析失败: {e}"))
}

/// 读取宿主设置里的某个字段
pub fn setting<T: DeserializeOwned>(settings_json: &str, key: &str) -> Option<T> {
    let value: Value = serde_json::from_str(settings_json).ok()?;
    serde_json::from_value(value.get(key)?.clone()).ok()
}

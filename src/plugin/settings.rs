// 插件设置持久化：plugin_settings.json，直接写穿，避免退出时丢数据

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{Map, Value};

pub struct SettingsStore {
    path: PathBuf,
    map: Mutex<Map<String, Value>>,
}

impl SettingsStore {
    pub fn load(path: PathBuf) -> Self {
        let map = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        Self {
            path,
            map: Mutex::new(map),
        }
    }

    pub fn get(&self, id: &str) -> Value {
        self.map
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()))
    }

    /// 设置值必须是 JSON 对象，写入后立即落盘
    pub fn set(&self, id: &str, value: Value) -> Result<(), String> {
        if !value.is_object() {
            return Err("插件设置必须是 JSON 对象".into());
        }
        let text = {
            let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(id.to_string(), value);
            serde_json::to_string_pretty(&Value::Object(map.clone())).map_err(|e| e.to_string())?
        };
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(&self.path, text).map_err(|e| format!("写入插件设置失败: {e}"))
    }

    pub fn remove(&self, id: &str) {
        let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        if map.remove(id).is_some() {
            if let Ok(text) = serde_json::to_string_pretty(&Value::Object(map.clone())) {
                let _ = fs::write(&self.path, text);
            }
        }
    }
}

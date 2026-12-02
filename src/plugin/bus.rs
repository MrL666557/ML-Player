// 事件总线：订阅表 + 统一事件信封

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

#[derive(Default)]
pub struct Bus {
    topics: Mutex<HashMap<String, HashSet<String>>>,
}

impl Bus {
    pub fn subscribe(&self, plugin_id: &str, topic: &str) -> bool {
        let mut topics = self.topics.lock().unwrap_or_else(|e| e.into_inner());
        topics
            .entry(topic.to_string())
            .or_default()
            .insert(plugin_id.to_string())
    }

    pub fn unsubscribe(&self, plugin_id: &str, topic: &str) -> bool {
        let mut topics = self.topics.lock().unwrap_or_else(|e| e.into_inner());
        let Some(set) = topics.get_mut(topic) else {
            return false;
        };
        let removed = set.remove(plugin_id);
        if set.is_empty() {
            topics.remove(topic);
        }
        removed
    }

    /// 插件停止、卸载时清掉它所有订阅
    pub fn clear_plugin(&self, plugin_id: &str) {
        let mut topics = self.topics.lock().unwrap_or_else(|e| e.into_inner());
        topics.retain(|_, set| {
            set.remove(plugin_id);
            !set.is_empty()
        });
    }

    pub fn subscribers(&self, topic: &str) -> Vec<String> {
        self.topics
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(topic)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default()
    }
}

/// 统一事件信封：{"v":1,"topic":"track","ts":1700000000,"data":{...}}
pub fn envelope(topic: &str, data: Value) -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    json!({ "v": 1, "topic": topic, "ts": ts, "data": data }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscribe_and_clear() {
        let bus = Bus::default();
        assert!(bus.subscribe("a", "track"));
        assert!(!bus.subscribe("a", "track"));
        assert_eq!(bus.subscribers("track"), vec!["a".to_string()]);
        bus.clear_plugin("a");
        assert!(bus.subscribers("track").is_empty());
    }

    #[test]
    fn envelope_shape() {
        let text = envelope("track", serde_json::json!({"name": "x"}));
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["v"], 1);
        assert_eq!(v["topic"], "track");
        assert_eq!(v["data"]["name"], "x");
    }
}

// 插件日志：每个插件一个文件，256KB 轮转，支持读取尾部

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::plugin::bindings::ml::plugin::types::LogLevel;

const MAX_LOG_SIZE: u64 = 256 * 1024;

pub struct PluginLog {
    dir: PathBuf,
    lock: Mutex<()>,
}

impl PluginLog {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            dir,
            lock: Mutex::new(()),
        }
    }

    pub fn path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{}.log", sanitize(id)))
    }

    pub fn write(&self, id: &str, level: LogLevel, message: &str) {
        let path = self.path(id);
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > MAX_LOG_SIZE {
            let _ = fs::write(&path, "");
        }
        let line = format!("[{}] [{}] {}\n", timestamp(), level_name(level), message);
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = file.write_all(line.as_bytes());
        }
        print!("[plugin:{id}] {line}");
    }

    /// 读取尾部最多 limit 行
    pub fn tail(&self, id: &str, limit: usize) -> String {
        let path = self.path(id);
        let text = fs::read_to_string(&path).unwrap_or_default();
        if text.trim().is_empty() {
            return "暂无插件日志".into();
        }
        let lines: Vec<&str> = text.lines().collect();
        let start = lines.len().saturating_sub(limit.max(1));
        lines[start..].join("\n")
    }

    pub fn clear(&self, id: &str) {
        let _ = fs::remove_file(self.path(id));
    }
}

fn sanitize(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn level_name(level: LogLevel) -> &'static str {
    match level {
        LogLevel::Trace => "TRACE",
        LogLevel::Debug => "DEBUG",
        LogLevel::Info => "INFO",
        LogLevel::Warn => "WARN",
        LogLevel::Error => "ERROR",
    }
}

fn timestamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| format!("{}.{:03}", d.as_secs(), d.subsec_millis()))
        .unwrap_or_else(|_| "0.000".into())
}

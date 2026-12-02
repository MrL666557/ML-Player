use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// 音频缓存（内存版，LRU）
///
/// 与之前磁盘版的区别：
/// - 数据只保存在进程内存里，**不写磁盘、不占 C 盘**
/// - 应用退出后缓存失效（下次启动听过的歌要重新下载）
/// - 超过上限时按「最近最少使用」淘汰最老的条目
pub struct MemoryAudioCache {
    inner: Mutex<Inner>,
}

struct Inner {
    map: HashMap<String, Entry>,
    total: u64,
    seq: u64,
    max_size: u64, // 字节
}

struct Entry {
    data: Arc<Vec<u8>>,
    used_at: u64,
}

impl MemoryAudioCache {
    pub fn new(max_size_mb: u64) -> Self {
        Self {
            inner: Mutex::new(Inner {
                map: HashMap::new(),
                total: 0,
                seq: 0,
                max_size: max_size_mb * 1024 * 1024,
            }),
        }
    }

    pub fn set_max_size(&self, max_size_mb: u64) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.max_size = max_size_mb * 1024 * 1024;
            evict(&mut inner);
        }
    }

    /// 缓存里是否已有该 key
    pub fn contains(&self, key: &str) -> bool {
        self.inner
            .lock()
            .map(|i| i.map.contains_key(key))
            .unwrap_or(false)
    }

    /// 命中则返回数据（同时更新 LRU 使用时间）
    pub fn get(&self, key: &str) -> Option<Arc<Vec<u8>>> {
        let mut inner = self.inner.lock().ok()?;
        inner.seq += 1;
        let seq = inner.seq;
        let entry = inner.map.get_mut(key)?;
        entry.used_at = seq;
        Some(entry.data.clone())
    }

    /// 写入缓存，超出上限时按 LRU 淘汰
    pub fn put(&self, key: &str, data: &[u8]) {
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        let arc = Arc::new(data.to_vec());
        let size = arc.len() as u64;
        inner.seq += 1;
        let seq = inner.seq;
        if let Some(old) = inner.map.insert(
            key.to_string(),
            Entry {
                data: arc,
                used_at: seq,
            },
        ) {
            inner.total = inner.total.saturating_sub(old.data.len() as u64);
        }
        inner.total += size;
        evict(&mut inner);
    }

    /// 当前缓存总大小（字节）
    pub fn total_size(&self) -> u64 {
        self.inner.lock().map(|i| i.total).unwrap_or(0)
    }

    /// 当前缓存条目数
    pub fn file_count(&self) -> usize {
        self.inner.lock().map(|i| i.map.len()).unwrap_or(0)
    }

    /// 清空全部缓存
    pub fn clear_all(&self) -> Result<(), String> {
        if let Ok(mut inner) = self.inner.lock() {
            inner.map.clear();
            inner.total = 0;
        }
        Ok(())
    }
}

/// 淘汰最久未使用的条目，直到总大小不超过上限
/// 至少保留 1 个条目：避免单首歌就超过上限时把正在播放的那首也淘汰掉
fn evict(inner: &mut Inner) {
    while inner.total > inner.max_size && inner.map.len() > 1 {
        let oldest = inner
            .map
            .iter()
            .min_by_key(|(_, e)| e.used_at)
            .map(|(k, _)| k.clone());
        match oldest {
            Some(key) => {
                if let Some(removed) = inner.map.remove(&key) {
                    inner.total = inner.total.saturating_sub(removed.data.len() as u64);
                }
            }
            None => break,
        }
    }
}

//! 在线音源共用的 HTTP / 缓存工具。
//!
//! 只服务汽水音乐（`qishui.rs`）与 B 站（`bilibili.rs`）两个新增音源；
//! 网易云（`netease.rs`）保留自己的请求封装，避免动到已经跑通的链路。

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

pub const UA_PC: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
pub const UA_QISHUI: &str = "LunaOpenSDK/1.0.10";

/// 某个音源的缓存目录，统一放在 `cache/<source>/` 下（与网易云缓存同级）。
pub fn cache_dir(source: &str) -> PathBuf {
    crate::data::state_path()
        .parent()
        .map(|parent| parent.join("cache").join(source))
        .unwrap_or_else(std::env::temp_dir)
}

fn agent(ua: &str) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .user_agent(ua)
        .build()
}

/// 下媒体文件用：不设整体超时，只限制连接和单次读取的等待，
/// 否则几十兆的 mp4 会被 15 秒的整体超时直接掐断。
fn download_agent(ua: &str) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .user_agent(ua)
        .build()
}

fn with_headers(
    mut request: ureq::Request,
    headers: &[(&str, &str)],
) -> ureq::Request {
    for (name, value) in headers {
        request = request.set(name, value);
    }
    request
}

/// GET 并读成字符串。`query` 会做 URL 编码，避免手拼特殊字符。
pub fn get_text(
    url: &str,
    query: &[(String, String)],
    ua: &str,
    headers: &[(&str, &str)],
) -> Result<String, String> {
    let mut request = agent(ua).get(url);
    for (key, value) in query {
        request = request.query(key, value);
    }
    let response = with_headers(request, headers)
        .call()
        .map_err(|error| format!("请求失败：{error}"))?;
    response
        .into_string()
        .map_err(|error| format!("读取响应失败：{error}"))
}

pub fn get_json(
    url: &str,
    query: &[(String, String)],
    ua: &str,
    headers: &[(&str, &str)],
) -> Result<Value, String> {
    let text = get_text(url, query, ua, headers)?;
    serde_json::from_str(&text).map_err(|_| "接口返回的不是有效 JSON".to_string())
}

pub fn post_json(
    url: &str,
    query: &[(String, String)],
    body: &Value,
    ua: &str,
    headers: &[(&str, &str)],
) -> Result<Value, String> {
    let mut request = agent(ua).post(url);
    for (key, value) in query {
        request = request.query(key, value);
    }
    let response = with_headers(request, headers)
        .send_string(&body.to_string())
        .map_err(|error| format!("请求失败：{error}"))?;
    let text = response
        .into_string()
        .map_err(|error| format!("读取响应失败：{error}"))?;
    serde_json::from_str(&text).map_err(|_| "接口返回的不是有效 JSON".to_string())
}

/// 下载到本地缓存；目标已存在时直接复用。
pub fn download(
    url: &str,
    target: &Path,
    ua: &str,
    headers: &[(&str, &str)],
) -> Result<(), String> {
    if target.exists() {
        return Ok(());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建缓存目录失败：{error}"))?;
    }
    let response = with_headers(download_agent(ua).get(url), headers)
        .call()
        .map_err(|error| format!("下载失败：{error}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .read_to_end(&mut bytes)
        .map_err(|error| format!("读取下载数据失败：{error}"))?;
    if bytes.is_empty() {
        return Err("下载到的内容为空".to_string());
    }
    fs::write(target, bytes).map_err(|error| format!("写入缓存失败：{error}"))
}

/// 从地址推断音频扩展名，推断不出时用 `fallback`。
pub fn audio_ext(url: &str, fallback: &'static str) -> &'static str {
    let path = url.split('?').next().unwrap_or("");
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp3" => "mp3",
        "m4a" => "m4a",
        "mp4" => "mp4",
        "aac" => "aac",
        "flac" => "flac",
        "ogg" => "ogg",
        "opus" => "opus",
        "m4s" => "m4s",
        _ => fallback,
    }
}

/// 用 rodio 试解码，判断缓存文件是否真的能播。
/// B 站 DASH 音频是 fMP4 分片，个别视频解不出来，需要回退到渐进式 mp4。
pub fn playable(path: &Path) -> bool {
    use rodio::Source;

    match crate::audio::open_decoder(path) {
        Ok(decoder) => decoder.channels() > 0,
        Err(_) => false,
    }
}

/// 把网络封面缓存到本地，返回本地路径。失败时返回 None，不影响播放。
pub fn cache_cover(
    url: &str,
    source: &str,
    stem: &str,
    ua: &str,
    headers: &[(&str, &str)],
) -> Option<PathBuf> {
    if url.trim().is_empty() {
        return None;
    }
    let ext = {
        let path = url.split('?').next().unwrap_or("");
        match path
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "png" => "png",
            "webp" => "webp",
            "bmp" => "bmp",
            _ => "jpg",
        }
    };
    let target = cache_dir(source).join(format!("{stem}.{ext}"));
    download(url, &target, ua, headers).ok().map(|_| target)
}

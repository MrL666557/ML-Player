//! B 站在线音源：搜索、取视频信息、解析音频地址。
//!
//! 音频优先走 DASH（`fnval=16`，体积最小），缓存下来若 rodio 解不出来
//! （fMP4 分片解码不稳）再回退到 html5 渐进式 mp4。

use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::Value;

use crate::net;

const REFERER: &str = "https://www.bilibili.com/";
const API: &str = "https://api.bilibili.com";

#[derive(Clone, Debug)]
pub struct Video {
    pub bvid: String,
    pub title: String,
    pub author: String,
    pub duration: f64,
    pub pic: String,
}

pub struct Resolved {
    pub audio: PathBuf,
    pub cover: Option<PathBuf>,
    pub duration: Option<f64>,
}

/// 访客标识 buvid3，拿到后整个进程复用；B 站接口没有它会被风控拦。
fn buvid3() -> Result<String, String> {
    static CACHE: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    if let Some(value) = cache.lock().map_err(|_| "访客标识缓存失效")?.clone() {
        return Ok(value);
    }
    let data = net::get_json(
        &format!("{API}/x/frontend/finger/spi"),
        &[],
        net::UA_PC,
        &[("Referer", REFERER)],
    )?;
    let value = data["data"]["b_3"].as_str().unwrap_or("").to_string();
    if value.is_empty() {
        return Err("B 站未返回访客标识".to_string());
    }
    *cache.lock().map_err(|_| "访客标识缓存失效")? = Some(value.clone());
    Ok(value)
}

fn bili_get(path_and_query: &str) -> Result<Value, String> {
    let cookie = format!("buvid3={}", buvid3()?);
    let data = net::get_json(
        &format!("{API}{path_and_query}"),
        &[],
        net::UA_PC,
        &[
            ("Referer", REFERER),
            ("Cookie", cookie.as_str()),
            ("Accept", "application/json"),
        ],
    )?;
    let code = data["code"].as_i64().unwrap_or(-1);
    if code != 0 {
        let message = data["message"].as_str().unwrap_or("未知原因");
        return Err(format!("B 站接口报错：{message}"));
    }
    Ok(data["data"].clone())
}

/// 搜索结果标题带 `<em class="keyword">` 这类高亮标签，去掉标签并还原实体。
fn strip_html(raw: &str) -> String {
    let mut text = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => text.push(ch),
            _ => {}
        }
    }
    text.replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

/// `"mm:ss"` / `"h:mm:ss"` → 秒。
fn parse_duration(raw: &str) -> f64 {
    let mut seconds = 0.0;
    for part in raw.split(':') {
        let Ok(value) = part.trim().parse::<f64>() else {
            return 0.0;
        };
        seconds = seconds * 60.0 + value;
    }
    seconds
}

fn abs_url(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix("//") {
        format!("https://{rest}")
    } else if let Some(rest) = raw.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        raw.to_string()
    }
}

pub fn search(keyword: &str, limit: usize) -> Result<Vec<Video>, String> {
    let encoded = utf8_percent_encode(keyword, NON_ALPHANUMERIC).to_string();
    let data = bili_get(&format!(
        "/x/web-interface/search/type?search_type=video&keyword={encoded}&page=1"
    ))?;
    let mut videos = Vec::new();
    for item in data["result"].as_array().into_iter().flatten() {
        let bvid = item["bvid"].as_str().unwrap_or("");
        if bvid.is_empty() {
            continue;
        }
        videos.push(Video {
            bvid: bvid.to_string(),
            title: strip_html(item["title"].as_str().unwrap_or("")),
            author: item["author"].as_str().unwrap_or("").to_string(),
            duration: parse_duration(item["duration"].as_str().unwrap_or("")),
            pic: abs_url(item["pic"].as_str().unwrap_or("")),
        });
    }
    videos.truncate(limit.max(1));
    Ok(videos)
}

fn view(bvid: &str) -> Result<Value, String> {
    bili_get(&format!("/x/web-interface/view?bvid={bvid}"))
}

/// DASH 音频轨，挑带宽最大的一条。
fn dash_audio(bvid: &str, cid: i64) -> Option<String> {
    let data = bili_get(&format!(
        "/x/player/playurl?bvid={bvid}&cid={cid}&fnval=16&fnver=0&fourk=0&qn=64"
    ))
    .ok()?;
    let mut best: Option<(String, i64)> = None;
    for item in data["dash"]["audio"].as_array().into_iter().flatten() {
        let Some(url) = item["baseUrl"]
            .as_str()
            .or_else(|| item["base_url"].as_str())
        else {
            continue;
        };
        let bandwidth = item["bandwidth"].as_i64().unwrap_or(0);
        if best
            .as_ref()
            .map(|current| bandwidth > current.1)
            .unwrap_or(true)
        {
            best = Some((url.to_string(), bandwidth));
        }
    }
    best.map(|item| item.0)
}

/// html5 接口给的是音视频合一的渐进式 mp4，rodio 和 Media Foundation 都能直接解。
///
/// `qn=80` 是未登录状态下能拿到的最高档（720P）；DASH 虽然更清晰，但音视频分轨，
/// 系统里没有 ffmpeg 合不起来，所以视频页统一用这条链路。
fn progressive_mp4(bvid: &str, cid: i64) -> Result<Vec<String>, String> {
    let data = bili_get(&format!(
        "/x/player/playurl?bvid={bvid}&cid={cid}&fnval=0&fnver=0&fourk=0&platform=pc&qn=80"
    ))?;
    let mut urls = Vec::new();
    if let Some(url) = data["durl"][0]["url"].as_str() {
        urls.push(url.to_string());
    }
    // 备用线路：主线路的 CDN 偶尔连不上
    for item in data["durl"][0]["backup_url"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if let Some(url) = item.as_str() {
            urls.push(url.to_string());
        }
    }
    if urls.is_empty() {
        return Err("B 站没有返回可播放地址".to_string());
    }
    Ok(urls)
}

/// 依次尝试主线路和备用线路，全部失败才报错。
fn fetch_progressive(bvid: &str, cid: i64, target: &std::path::Path) -> Result<(), String> {
    let urls = progressive_mp4(bvid, cid)?;
    let mut last = String::new();
    for url in urls {
        match net::download(&url, target, net::UA_PC, &[("Referer", REFERER)]) {
            Ok(()) => return Ok(()),
            Err(error) => last = error,
        }
    }
    let _ = std::fs::remove_file(target);
    Err(last)
}

/// 视频页要的完整 mp4，和「只听音频」共用同一份缓存。
pub struct VideoFile {
    pub path: PathBuf,
    pub duration: f64,
}

pub fn resolve_video(bvid: &str) -> Result<VideoFile, String> {
    let detail = view(bvid)?;
    let cid = detail["cid"]
        .as_i64()
        .ok_or_else(|| "B 站视频缺少 cid".to_string())?;
    let duration = detail["duration"].as_f64().unwrap_or(0.0);
    let dir = net::cache_dir("bilibili");
    let target = dir.join(format!("bili-{bvid}-720p.mp4"));
    let cached = std::fs::metadata(&target)
        .map(|meta| meta.len() > 0)
        .unwrap_or(false);
    if !cached {
        fetch_progressive(bvid, cid, &target)?;
    }
    Ok(VideoFile {
        path: target,
        duration,
    })
}

pub fn resolve(bvid: &str, pic: &str) -> Result<Resolved, String> {
    let detail = view(bvid)?;
    let cid = detail["cid"]
        .as_i64()
        .ok_or_else(|| "B 站视频缺少 cid".to_string())?;
    let duration = detail["duration"].as_f64();
    let dir = net::cache_dir("bilibili");
    let headers = [("Referer", REFERER)];

    if let Some(url) = dash_audio(bvid, cid) {
        let ext = net::audio_ext(&url, "m4s");
        let target = dir.join(format!("bili-{bvid}.{ext}"));
        if net::download(&url, &target, net::UA_PC, &headers).is_ok() && net::playable(&target) {
            let cover = net::cache_cover(pic, "bilibili", &format!("bili-{bvid}"), net::UA_PC, &[]);
            return Ok(Resolved {
                audio: target,
                cover,
                duration,
            });
        }
        // 解不出来就清掉，免得下次直接命中坏缓存
        let _ = std::fs::remove_file(&target);
    }

    let target = dir.join(format!("bili-{bvid}-720p.mp4"));
    if !target.exists() {
        fetch_progressive(bvid, cid, &target)?;
    }
    let cover = net::cache_cover(pic, "bilibili", &format!("bili-{bvid}"), net::UA_PC, &[]);
    Ok(Resolved {
        audio: target,
        cover,
        duration,
    })
}

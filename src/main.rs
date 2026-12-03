#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{command, Window, Manager, Emitter, State};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use id3::TagLike;

mod audio_engine;
mod audio_cache;
mod float_lyric_window;
mod local_ai;
mod plugin;
mod style_plugins;
use audio_engine::{AudioEngine, EffectParams, ProgressiveReader, ProgressiveState};
use audio_cache::MemoryAudioCache;
use tauri_plugin_media::MediaExt;

/// 单个下载任务的进度
struct DownloadTask {
    downloaded: u64,
    total: Option<u64>,
}

/// 下载任务管理（聚合多任务进度，驱动任务栏图标进度条）
#[derive(Default)]
struct DownloadManager(Mutex<std::collections::HashMap<u32, DownloadTask>>);

static DOWNLOAD_TASK_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);

/// 聚合当前所有下载任务，刷新 Windows 任务栏图标进度（ITaskbarList3）
fn update_taskbar_progress(app: &tauri::AppHandle) {
    use tauri::window::{ProgressBarState, ProgressBarStatus};
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let manager = app.state::<DownloadManager>();
    let map = manager.0.lock().unwrap();
    if map.is_empty() {
        // 无任务时清除任务栏进度
        // 注意：status/progress 为 Option，None 表示"不修改"（patch 语义），
        // 必须显式传 Some(ProgressBarStatus::None) 才会调用 SetProgressState(TBPF_NOPROGRESS)
        let _ = win.set_progress_bar(ProgressBarState {
            status: Some(ProgressBarStatus::None),
            progress: Some(0),
        });
        return;
    }
    let mut downloaded: u64 = 0;
    let mut total: u64 = 0;
    let mut has_unknown = false;
    for task in map.values() {
        downloaded += task.downloaded;
        match task.total {
            Some(v) => total += v,
            None => has_unknown = true,
        }
    }
    // 任一任务总大小未知时用滚动条模式，否则显示真实百分比
    let (status, progress) = if has_unknown {
        (Some(ProgressBarStatus::Indeterminate), None)
    } else if total > 0 {
        let pct = (downloaded.min(total) * 100 / total) as u64;
        (Some(ProgressBarStatus::Normal), Some(pct))
    } else {
        (Some(ProgressBarStatus::Indeterminate), None)
    };
    let _ = win.set_progress_bar(ProgressBarState { status, progress });
}

/// 更新单个任务的已下载字节数并刷新任务栏
fn set_task_progress(app: &tauri::AppHandle, task_id: u32, downloaded: u64) {
    let manager = app.state::<DownloadManager>();
    if let Some(task) = manager.0.lock().unwrap().get_mut(&task_id) {
        task.downloaded = downloaded;
    }
    update_taskbar_progress(app);
}

/// 移除任务并刷新任务栏
fn remove_download_task(app: &tauri::AppHandle, task_id: u32) {
    let manager = app.state::<DownloadManager>();
    let _ = manager.0.lock().unwrap().remove(&task_id);
    update_taskbar_progress(app);
}

#[command]
async fn http_get_text(url: String) -> Result<String, String> {
    let parsed_url = reqwest::Url::parse(&url).map_err(|_| "URL 格式不正确".to_string())?;
    match parsed_url.scheme() {
        "http" | "https" => {}
        _ => return Err("只允许请求 http 或 https 地址".to_string()),
    }

    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|err| format!("创建请求客户端失败：{err}"))?;

    let response = client
        .get(parsed_url)
        .header("Accept", "application/json, text/plain, */*")
        .send()
        .await
        .map_err(|err| format!("请求失败：{err}"))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("接口返回状态码：{status}"));
    }

    let text = response
        .text()
        .await
        .map_err(|err| format!("读取响应失败：{err}"))?;

    // 检查返回内容是否疑似 HTML
    let trimmed = text.trim_start();
    if trimmed.starts_with('<') || trimmed.starts_with("<!") {
        return Err("接口返回了 HTML 页面而非 JSON，可能是免费主机的防盗链或广告页面".to_string());
    }

    Ok(text)
}

/// AI 对话代理：兼容 OpenAI Chat Completions 协议
/// 由前端传入 baseUrl / key / model，后端只负责发请求与取 content，
/// 方便以后随意切换免费服务商或本地模型
#[command]
async fn ai_chat(
    base_url: String,
    api_key: String,
    model: String,
    messages: Vec<serde_json::Value>,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
) -> Result<String, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("请先填写 API 地址".to_string());
    }
    if model.trim().is_empty() {
        return Err("请先填写模型名称".to_string());
    }

    let parsed = reqwest::Url::parse(base).map_err(|_| "API 地址格式不正确".to_string())?;
    let host = parsed.host_str().unwrap_or("").to_string();
    let is_local = matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1");
    match parsed.scheme() {
        "https" => {}
        // 本地模型（Ollama / LM Studio）允许 http，远程地址强制 https
        "http" if is_local => {}
        "http" => return Err("远程 API 必须使用 https 地址".to_string()),
        _ => return Err("只支持 http/https 地址".to_string()),
    }

    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };

    let mut body = serde_json::json!({
        "model": model.trim(),
        "messages": messages,
        "stream": false,
    });
    if let Some(t) = temperature {
        body["temperature"] = serde_json::json!(t);
    }
    if let Some(m) = max_tokens {
        body["max_tokens"] = serde_json::json!(m);
    }
    // 智谱 GLM-5 系列按官方示例开启深度思考
    if model.trim().starts_with("glm-5") {
        body["thinking"] = serde_json::json!({ "type": "enabled" });
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let mut req = client
        .post(&endpoint)
        .header("Content-Type", "application/json")
        .body(body.to_string());
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }

    let response = req.send().await.map_err(|e| format!("AI 请求失败：{e}"))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| format!("读取 AI 响应失败：{e}"))?;

    if !status.is_success() {
        let snippet: String = text.chars().take(300).collect();
        return Err(format!("AI 接口返回 {status}：{snippet}"));
    }

    let value: serde_json::Value = serde_json::from_str(&text).map_err(|_| {
        let snippet: String = text.chars().take(200).collect();
        format!("AI 返回内容不是 JSON：{snippet}")
    })?;

    if let Some(content) = value["choices"][0]["message"]["content"].as_str() {
        return Ok(content.to_string());
    }
    if let Some(msg) = value["error"]["message"].as_str() {
        return Err(format!("AI 接口错误：{msg}"));
    }
    Err("AI 返回格式异常，未找到 choices[0].message.content".to_string())
}

/// 下载音乐文件，让用户选择保存位置
/// 下载完成后将封面图写入 MP3 ID3 标签，可选保存歌词为独立 .lrc 文件
/// 下载过程中聚合多任务进度显示在 Windows 任务栏图标上
#[command]
async fn download_music(
    app: tauri::AppHandle,
    url: String,
    filename: String,
    song_name: String,
    artist: String,
    cover_url: Option<String>,
    lrc_url: Option<String>,
    save_lrc: Option<bool>,
) -> Result<String, String> {
    let parsed_url = reqwest::Url::parse(&url).map_err(|_| "URL 格式不正确".to_string())?;
    match parsed_url.scheme() {
        "http" | "https" => {}
        _ => return Err("只允许下载 http 或 https 资源".to_string()),
    }

    // 安全的文件名
    let safe_name = filename
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect::<String>();

    // 弹出保存文件对话框，让用户选择保存位置
    let save_result = rfd::AsyncFileDialog::new()
        .set_file_name(&safe_name)
        .add_filter("MP3 音频", &["mp3"])
        .set_title("选择保存位置")
        .save_file()
        .await;

    let file_path = match save_result {
        Some(f) => PathBuf::from(f.path()),
        None => return Ok(String::new()), // 用户取消
    };

    let is_qishui =
        url.contains("qishui") || url.contains("douyin") || url.contains("bytedance")
        || url.contains("byte") || url.contains("365yg") || url.contains("snssdk")
        || url.contains("volc") || url.contains("pstatp");
    let ua = if is_qishui {
        "LunaOpenSDK/1.0.10"
    } else {
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    };
    let client = reqwest::Client::builder()
        .user_agent(ua)
        .build()
        .map_err(|err| format!("创建下载客户端失败：{err}"))?;

    // 下载音频
    let response = client
        .get(parsed_url)
        .send()
        .await
        .map_err(|err| format!("下载请求失败：{err}"))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("下载失败，状态码：{status}"));
    }

    // 注册下载任务（此时开始计入任务栏聚合进度）
    let task_id = DOWNLOAD_TASK_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    {
        let manager = app.state::<DownloadManager>();
        manager
            .0
            .lock()
            .unwrap()
            .insert(task_id, DownloadTask { downloaded: 0, total: None });
    }
    update_taskbar_progress(&app);

    let total_size = response.content_length();
    if let Some(task) = app
        .state::<DownloadManager>()
        .0
        .lock()
        .unwrap()
        .get_mut(&task_id)
    {
        task.total = total_size;
    }
    update_taskbar_progress(&app);

    // 流式写入文件，边下边更新任务栏进度
    use futures_util::StreamExt;
    let mut stream = response.bytes_stream();
    let mut file = match tokio::fs::File::create(&file_path).await {
        Ok(f) => f,
        Err(e) => {
            remove_download_task(&app, task_id);
            return Err(format!("创建文件失败：{e}"));
        }
    };

    let mut downloaded: u64 = 0;
    let mut last_ui = std::time::Instant::now();
    let mut download_result: Result<(), String> = Ok(());

    while let Some(chunk_result) = stream.next().await {
        match chunk_result {
            Ok(chunk) => {
                if let Err(e) =
                    tokio::io::AsyncWriteExt::write_all(&mut file, &chunk).await
                {
                    download_result = Err(format!("写入文件失败：{e}"));
                    break;
                }
                downloaded += chunk.len() as u64;
                // 限频 100ms 刷新一次任务栏，避免高频锁竞争
                if last_ui.elapsed() >= std::time::Duration::from_millis(100) {
                    last_ui = std::time::Instant::now();
                    set_task_progress(&app, task_id, downloaded);
                    let _ = app.emit(
                        "download-progress",
                        serde_json::json!({
                            "id": task_id,
                            "downloaded": downloaded,
                            "total": total_size
                        }),
                    );
                }
            }
            Err(e) => {
                download_result = Err(format!("读取下载数据失败：{e}"));
                break;
            }
        }
    }
    drop(file);

    if let Err(e) = download_result {
        let _ = app.emit(
            "download-progress",
            serde_json::json!({
                "id": task_id,
                "downloaded": downloaded,
                "total": total_size,
                "done": true,
                "error": e
            }),
        );
        remove_download_task(&app, task_id);
        return Err(e);
    }
    set_task_progress(&app, task_id, downloaded);

    // 下载封面
    let cover_bytes = async {
        if let Some(ref cover_url) = cover_url {
            if !cover_url.is_empty() {
                if let Ok(u) = reqwest::Url::parse(cover_url) {
                    if matches!(u.scheme(), "http" | "https") {
                        match client
                            .get(u)
                            .header("Referer", "https://music.163.com")
                            .send()
                            .await
                        {
                            Ok(resp) if resp.status().is_success() => {
                                if let Ok(b) = resp.bytes().await {
                                    return Some(b);
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        None
    }
    .await;

    // 封面下载失败时，从网易云 API 重新获取
    let cover_bytes = if cover_bytes.is_none() {
        async {
            let lrc_url = lrc_url.as_ref()?;
            let ne_id = lrc_url.strip_prefix("netease-lrc:")?;
            let txt = ne_song(ne_id).await.ok()?;
            let arr: Vec<serde_json::Value> = serde_json::from_str(&txt).ok()?;
            let pic_url = arr.first()?["pic"].as_str()?.to_string();
            if pic_url.is_empty() { return None; }
            let u = reqwest::Url::parse(&pic_url).ok()?;
            if !matches!(u.scheme(), "http" | "https") { return None; }
            let resp = client.get(u).header("Referer", "https://music.163.com").send().await.ok()?;
            if !resp.status().is_success() { return None; }
            resp.bytes().await.ok()
        }
        .await
    } else {
        cover_bytes
    };

    // 将封面写入 ID3 标签
    if file_path.extension().map(|e| e == "mp3").unwrap_or(false) {
        if let Err(e) = write_id3_tags(&file_path, &song_name, &artist, cover_bytes.as_deref()) {
            eprintln!("[download] ID3写入失败: {e}");
        }
    }

    // 下载并保存歌词为独立 .lrc 文件
    let should_save_lrc = save_lrc.unwrap_or(true);
    if should_save_lrc {
        if let Some(ref lrc_url) = lrc_url {
            let lrc_text: Option<String> = if let Some(lrc_id) = lrc_url.strip_prefix("netease-lrc:") {
                ne_get_lrc(lrc_id).await.ok()
            } else if let Ok(u) = reqwest::Url::parse(lrc_url) {
                if matches!(u.scheme(), "http" | "https") {
                    match client.get(u).send().await {
                        Ok(resp) if resp.status().is_success() => resp.text().await.ok(),
                        _ => None,
                    }
                } else {
                    None
                }
            } else {
                None
            };

            if let Some(text) = lrc_text {
                if !text.is_empty() {
                    let lrc_path = file_path.with_extension("lrc");
                    let _ = tokio::fs::write(&lrc_path, &text).await;
                }
            }
        }
    }

    // 下载完成，移除任务并刷新任务栏
    let _ = app.emit(
        "download-progress",
        serde_json::json!({
            "id": task_id,
            "downloaded": downloaded,
            "total": total_size.unwrap_or(downloaded).max(downloaded),
            "done": true
        }),
    );
    remove_download_task(&app, task_id);

    // 打开文件所在目录
    if let Some(parent) = file_path.parent() {
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer")
                .arg(parent)
                .spawn()
                .ok();
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(parent).spawn().ok();
        }
        #[cfg(target_os = "linux")]
        {
            std::process::Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .ok();
        }
    }

    Ok(file_path.to_string_lossy().to_string())
}

/// 将封面写入 MP3 的 ID3v2 标签，返回诊断信息
fn write_id3_tags(
    file_path: &PathBuf,
    title: &str,
    artist: &str,
    cover_bytes: Option<&[u8]>,
) -> Result<String, String> {
    use id3::frame::{Picture, PictureType};
    use id3::{Tag, TagLike, Version};

    let mut tag = Tag::new();
    tag.set_title(title);
    tag.set_artist(artist);

    let mut cover_info = "无封面".to_string();

    // 写入封面 (APIC)
    if let Some(cover) = cover_bytes {
        if cover.is_empty() {
            cover_info = "封面数据为空".to_string();
        } else {
            // 判断图片格式
            let mime_type = if cover.len() >= 3 && cover[0] == 0xFF && cover[1] == 0xD8 {
                "image/jpeg"
            } else if cover.len() >= 4 && cover[0..4] == [0x89, 0x50, 0x4E, 0x47] {
                "image/png"
            } else {
                "image/jpeg"
            };

            let picture = Picture {
                mime_type: mime_type.to_string(),
                picture_type: PictureType::CoverFront,
                description: String::new(),
                data: cover.to_vec(),
            };
            tag.add_frame(picture);
            cover_info = format!("{} 封面 {} 字节", mime_type, cover.len());
        }
    }

    // 写入 ID3 标签
    tag.write_to_path(file_path, Version::Id3v24)
        .map_err(|e| format!("ID3写入错误: {e}"))?;

    Ok(format!("标题={title} 歌手={artist} {cover_info}"))
}

/// 读取本地文件内容（文本，用于字幕）
#[command]
async fn read_local_file(path: String) -> Result<String, String> {
    let file_path = PathBuf::from(&path);
    if !file_path.exists() {
        return Err("文件不存在".to_string());
    }
    tokio::fs::read_to_string(&file_path)
        .await
        .map_err(|err| format!("读取文件失败：{err}"))
}

/// 打开本地音频文件对话框，返回音频路径 + 自动查找的同名 lrc 歌词内容
/// 返回 JSON: { audio_path, lrc_text }
#[command]
async fn open_local_audio_dialog() -> Result<String, String> {
    // 使用 rfd（原生文件对话框）来选择音频文件
    let file_result = rfd::AsyncFileDialog::new()
        .add_filter("音频文件", &["mp3", "flac", "wav", "ogg", "m4a", "aac"])
        .set_title("选择本地音频文件")
        .pick_file()
        .await;

    let file_path = match file_result {
        Some(f) => PathBuf::from(f.path()),
        None => return Ok("{}".to_string()), // 用户取消
    };

    let audio_path = file_path.to_string_lossy().to_string();

    // 查找同目录下同名的多格式歌词文件
    let stem = file_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let parent = file_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."));

    let mut lrc_text = String::new();
    for ext in &["lrc", "ttml", "vtt", "qrc", "yrc", "krc", "srt", "ass", "txt"] {
        let lrc_path = parent.join(format!("{}.{}", stem, ext));
        if lrc_path.exists() && lrc_path.is_file() {
            lrc_text = tokio::fs::read_to_string(&lrc_path)
                .await
                .unwrap_or_default();
            break;
        }
    }

    let result = serde_json::json!({
        "audio_path": audio_path,
        "lrc_text": lrc_text
    });
    Ok(result.to_string())
}

/// 读取非 MP3 音频标签（FLAC / OGG / M4A / WAV 等）。
/// 返回 (标题, 歌手, 专辑, 年份, 音轨号, 内嵌封面数据)
fn read_rich_audio_tag(
    path: &std::path::Path,
) -> Option<(Option<String>, Option<String>, Option<String>, Option<u32>, Option<u32>, Option<Vec<u8>>)> {
    use lofty::Accessor;
    use lofty::TaggedFileExt;

    let tagged = lofty::read_from_path(path).ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let title = tag.title().map(|s| s.to_string()).filter(|s| !s.trim().is_empty());
    let artist = tag.artist().map(|s| s.to_string()).filter(|s| !s.trim().is_empty());
    let album = tag.album().map(|s| s.to_string()).filter(|s| !s.trim().is_empty());
    let year = tag.year();
    let track = tag.track();
    let cover = tag.pictures().first().map(|p| p.data().to_vec());
    Some((title, artist, album, year, track, cover))
}

fn write_embedded_cover(audio_path: &std::path::Path, data: &[u8]) -> Option<String> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    audio_path.hash(&mut hasher);
    let temp_name = format!("{:x}", hasher.finish());
    let img_ext = if data.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        "png"
    } else if data.starts_with(&[0x52, 0x49, 0x46, 0x46]) {
        "webp"
    } else {
        "jpg"
    };
    let temp_dir = std::env::temp_dir().join("ml_player_covers");
    let _ = std::fs::create_dir_all(&temp_dir);
    let temp_path = temp_dir.join(format!("{}.{}", temp_name, img_ext));
    std::fs::write(&temp_path, data)
        .ok()
        .map(|_| temp_path.to_string_lossy().to_string())
}

/// 处理单个音频文件，提取歌名、歌手、封面、歌词
fn process_audio_file(audio_path: &std::path::Path, folder_cover: &str) -> Option<serde_json::Value> {
    let stem = audio_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未知歌曲")
        .to_string();

    let parent = audio_path.parent().unwrap_or(std::path::Path::new("."));

    let ext = audio_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let id3_tag = if ext == "mp3" {
        id3::Tag::read_from_path(audio_path).ok()
    } else {
        None
    };
    let rich_tag = if ext == "mp3" { None } else { read_rich_audio_tag(audio_path) };
    let rich = rich_tag.as_ref();

    let song_name = rich
        .and_then(|t| t.0.clone())
        .or_else(|| {
            id3_tag
                .as_ref()
                .and_then(|t| t.title().filter(|s| !s.is_empty()).map(|s| s.to_string()))
        })
        .unwrap_or_else(|| stem.clone());
    let song_artist = rich
        .and_then(|t| t.1.clone())
        .or_else(|| {
            id3_tag
                .as_ref()
                .and_then(|t| t.artist().filter(|s| !s.is_empty()).map(|s| s.to_string()))
        })
        .unwrap_or_else(|| "本地音乐".to_string());
    let song_album = rich
        .and_then(|t| t.2.clone())
        .or_else(|| id3_tag.as_ref().and_then(|t| t.album()).map(|s| s.to_string()))
        .unwrap_or_default();
    let song_year = rich
        .and_then(|t| t.3)
        .or_else(|| id3_tag.as_ref().and_then(|t| t.year()).map(|y| y.max(0) as u32))
        .unwrap_or(0);
    let song_track = rich
        .and_then(|t| t.4)
        .or_else(|| id3_tag.as_ref().and_then(|t| t.track()))
        .unwrap_or(0);


    // 查找同名封面
    let mut cover_path = String::new();
    for img_ext in &["jpg", "jpeg", "png", "webp", "bmp"] {
        let p = parent.join(format!("{}.{}", stem, img_ext));
        if p.exists() && p.is_file() {
            cover_path = p.to_string_lossy().to_string();
            break;
        }
    }
    // 回退到文件夹级别封面
    if cover_path.is_empty() && !folder_cover.is_empty() {
        cover_path = folder_cover.to_string();
    }
    // 回退到内嵌封面（非 MP3 走 lofty，MP3 走 id3）
    if cover_path.is_empty() {
        if let Some(data) = rich.and_then(|t| t.5.as_ref()) {
            if let Some(path) = write_embedded_cover(audio_path, data) {
                cover_path = path;
            }
        }
        if cover_path.is_empty() {
            if let Some(ref tag) = id3_tag {
                if let Some(picture) = tag.pictures().next() {
                    if let Some(path) = write_embedded_cover(audio_path, &picture.data) {
                        cover_path = path;
                    }
                }
            }
        }
    }

    // 查找同名歌词：增强格式优先于普通文本格式
    let mut lrc_text = String::new();
    let mut lyric_format = String::new();
    let lyric_exts = ["lrc", "ttml", "vtt", "qrc", "yrc", "krc", "srt", "ass", "txt"];
    for lrc_ext in &lyric_exts {
        let candidates = [
            parent.join(format!("{}.{}", stem, lrc_ext)),
            parent.join(format!("{}.{}.{}", stem, "mp3", lrc_ext)),
        ];
        for p in candidates {
            if p.exists() && p.is_file() {
                if let Ok(text) = std::fs::read_to_string(&p) {
                    if !text.trim().is_empty() {
                        lrc_text = text;
                        lyric_format = (*lrc_ext).to_string();
                        break;
                    }
                }
            }
        }
        if !lrc_text.is_empty() {
            break;
        }
    }

    // MP3 内嵌 USLT 歌词优先级低于同目录歌词文件
    if lrc_text.is_empty() {
        if let Some(ref tag) = id3_tag {
            if let Some(lyrics) = tag.lyrics().next() {
                if !lyrics.text.trim().is_empty() {
                    lrc_text = lyrics.text.clone();
                    lyric_format = "lrc".to_string();
                }
            }
            if lrc_text.is_empty() {
                if let Some(sync) = tag.synchronised_lyrics().next() {
                    let mut lines = Vec::new();
                    for (ms, text) in &sync.content {
                        let ms = *ms;
                        let minutes = ms / 60000;
                        let seconds = (ms % 60000) / 1000;
                        let millis = ms % 1000;
                        lines.push(format!(
                            "[{:02}:{:02}.{:03}]{}",
                            minutes,
                            seconds,
                            millis,
                            text.trim()
                        ));
                    }
                    lrc_text = lines.join("\n");
                    lyric_format = "lrc".to_string();
                }
            }
        }
    }

    let metadata = std::fs::metadata(audio_path).ok();
    let size = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
    let mtime_ms = metadata
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);

    Some(serde_json::json!({
        "name": song_name,
        "artist": song_artist,
        "album": song_album,
        "year": song_year,
        "track": song_track,
        "url": audio_path.to_string_lossy().to_string(),
        "pic": cover_path,
        "lrc_text": lrc_text,
        "lyric_format": lyric_format,
        "size": size,
        "mtime_ms": mtime_ms
    }))
}

/// 扫描本地音乐文件夹，返回所有音频文件及其关联的封面和歌词
/// 返回 JSON 数组: [{ name, url, pic, lrc_text }]
#[command]
async fn scan_local_music_folder(folder: Option<String>) -> Result<String, String> {
    let folder_path = match &folder {
        Some(p) if !p.is_empty() => PathBuf::from(p),
        _ => {
            let folder_result = rfd::AsyncFileDialog::new()
                .set_title("选择音乐文件夹")
                .pick_folder()
                .await;
            match folder_result {
                Some(f) => PathBuf::from(f.path()),
                None => return Ok(r#"{"folder":"","songs":[]}"#.to_string()),
            }
        }
    };

    let audio_exts = ["mp3", "flac", "wav", "ogg", "opus", "m4a", "aac", "wma", "alac", "ape", "wv", "tta", "aiff", "aif", "dsf", "dff"];
    let mut audio_files: Vec<PathBuf> = Vec::new();
    let mut ignore_rules: Vec<String> = Vec::new();
    // 优先 .mlboxignore；兼容历史命名 .foliaignore，避免老用户的忽略规则突然失效
    let ignore_path = if folder_path.join(".mlboxignore").exists() {
        folder_path.join(".mlboxignore")
    } else {
        folder_path.join(".foliaignore")
    };
    if let Ok(text) = std::fs::read_to_string(ignore_path) {
        ignore_rules = text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .map(|line| line.trim_start_matches('/').trim_end_matches('/').replace('\\', "/").to_lowercase())
            .collect();
    }

    fn walk_dir(
        dir: &Path,
        root: &Path,
        ignore_rules: &[String],
        audio_exts: &[&str],
        out: &mut Vec<PathBuf>,
    ) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/").to_lowercase();
            let ignored = ignore_rules.iter().any(|rule| {
                if rule.starts_with('!') {
                    return false;
                }
                relative == *rule
                    || relative.starts_with(&format!("{rule}/"))
                    || relative.ends_with(&format!("/{rule}"))
                    || (!rule.contains('*') && relative.contains(&format!("{rule}/")))
            });
            if ignored {
                continue;
            }
            if path.is_dir() {
                walk_dir(&path, root, ignore_rules, audio_exts, out);
            } else if path.is_file() {
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                if audio_exts.contains(&ext.as_str()) {
                    out.push(path);
                }
            }
        }
    }
    walk_dir(&folder_path, &folder_path, &ignore_rules, &audio_exts, &mut audio_files);

    // 按文件名排序
    audio_files.sort_by(|a, b| {
        a.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase()
            .cmp(&b.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase())
    });

    let mut songs = Vec::new();

    for audio_path in audio_files {
        let parent = audio_path.parent().unwrap_or(Path::new("."));
        let mut folder_cover = String::new();
        if let Ok(entries) = std::fs::read_dir(parent) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
                let stem = name.split('.').next().unwrap_or("");
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                if matches!(ext.as_str(), "jpg"|"jpeg"|"png"|"webp"|"bmp")
                    && matches!(stem, "cover"|"folder"|"album"|"front"|"default")
                {
                    folder_cover = path.to_string_lossy().to_string();
                    break;
                }
            }
        }
        if let Some(song) = process_audio_file(&audio_path, &folder_cover) {
            songs.push(song);
        }
    }

    let result = serde_json::json!({
        "folder": folder_path.to_string_lossy().to_string(),
        "songs": songs
    });
    Ok(serde_json::to_string(&result).unwrap_or_else(|_| r#"{"folder":"","songs":[]}"#.to_string()))
}

// ===== 结构化资料库：安装目录文件 + MD5 校验/派生流混淆 =====
const STRUCTURED_DB_MAGIC: &[u8; 4] = b"MLDB";
const STRUCTURED_DB_SEED: &[u8] = b"ML-Player-structured-db-v1";
static STRUCTURED_DB_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn structured_db_md5(data: &[u8]) -> [u8; 16] {
    use md5::{Digest, Md5};
    let mut hasher = Md5::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut out = [0u8; 16];
    out.copy_from_slice(&digest[..]);
    out
}

fn structured_db_mask(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    for (block, chunk) in data.chunks(16).enumerate() {
        let mut seed = Vec::with_capacity(STRUCTURED_DB_SEED.len() + 8);
        seed.extend_from_slice(STRUCTURED_DB_SEED);
        seed.extend_from_slice(&(block as u64).to_le_bytes());
        let key = structured_db_md5(&seed);
        for (i, byte) in chunk.iter().enumerate() {
            out.push(*byte ^ key[i]);
        }
    }
    out
}

fn structured_db_encode(plain: &[u8]) -> Vec<u8> {
    let checksum = structured_db_md5(plain);
    let masked = structured_db_mask(plain);
    let mut out = Vec::with_capacity(STRUCTURED_DB_MAGIC.len() + 16 + masked.len());
    out.extend_from_slice(STRUCTURED_DB_MAGIC);
    out.extend_from_slice(&checksum);
    out.extend_from_slice(&masked);
    out
}

fn structured_db_decode(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() < STRUCTURED_DB_MAGIC.len() + 16 || !data.starts_with(STRUCTURED_DB_MAGIC.as_slice()) {
        return Err("结构化资料库文件头无效".to_string());
    }
    let checksum = &data[4..20];
    let plain = structured_db_mask(&data[20..]);
    if structured_db_md5(&plain)[..] != checksum[..] {
        return Err("结构化资料库 MD5 校验失败".to_string());
    }
    Ok(plain)
}

fn structured_db_file_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("读取安装目录失败：{e}"))?;
    let install_dir = exe
        .parent()
        .ok_or_else(|| "找不到安装目录".to_string())?;
    let data_dir = install_dir.join("mlplayer-data");
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("创建资料库目录失败：{e}"))?;
    Ok(data_dir.join("structured.db"))
}

#[command]
fn structured_db_path() -> Result<String, String> {
    Ok(structured_db_file_path()?.to_string_lossy().to_string())
}

#[command]
fn structured_db_load() -> Result<String, String> {
    let _guard = STRUCTURED_DB_LOCK.lock().map_err(|e| e.to_string())?;
    let path = structured_db_file_path()?;
    let tmp = path.with_extension("db.tmp");
    let source = if path.exists() {
        path
    } else if tmp.exists() {
        tmp
    } else {
        return Ok(String::new());
    };
    let bytes = std::fs::read(&source).map_err(|e| format!("读取结构化资料库失败：{e}"))?;
    if bytes.is_empty() {
        return Ok(String::new());
    }
    if bytes.first() == Some(&b'{') {
        return String::from_utf8(bytes).map_err(|e| format!("资料库文本无效：{e}"));
    }
    let plain = structured_db_decode(&bytes)?;
    String::from_utf8(plain).map_err(|e| format!("资料库文本无效：{e}"))
}

#[command]
fn structured_db_save(data: String) -> Result<(), String> {
    let _guard = STRUCTURED_DB_LOCK.lock().map_err(|e| e.to_string())?;
    let path = structured_db_file_path()?;
    let tmp = path.with_extension("db.tmp");
    let bytes = structured_db_encode(data.as_bytes());
    std::fs::write(&tmp, bytes).map_err(|e| format!("写入结构化资料库失败：{e}"))?;
    if let Err(first_err) = std::fs::rename(&tmp, &path) {
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| format!("替换结构化资料库失败：{e}"))?;
            std::fs::rename(&tmp, &path).map_err(|e| format!("替换结构化资料库失败：{e}"))?;
        } else {
            return Err(format!("替换结构化资料库失败：{first_err}"));
        }
    }
    Ok(())
}

/// 处理拖拽进来的文件，返回识别到的音乐列表
#[command]
fn process_dropped_files(paths: Vec<String>) -> Result<String, String> {
    let audio_exts = ["mp3", "flac", "wav", "ogg", "opus", "m4a", "aac", "wma", "alac", "ape", "wv", "tta", "aiff", "aif", "dsf", "dff"];
    let mut songs = Vec::new();

    for path_str in &paths {
        let path = PathBuf::from(path_str);
        if !path.exists() {
            continue;
        }

        if path.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase())
                .unwrap_or_default();
            if audio_exts.contains(&ext.as_str()) {
                if let Some(song) = process_audio_file(&path, "") {
                    songs.push(song);
                }
            }
        } else if path.is_dir() {
            fn collect_recursive(dir: &Path, audio_exts: &[&str], out: &mut Vec<PathBuf>) {
                let Ok(entries) = std::fs::read_dir(dir) else { return };
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        collect_recursive(&p, audio_exts, out);
                    } else if p.is_file() {
                        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                        if audio_exts.contains(&ext.as_str()) {
                            out.push(p);
                        }
                    }
                }
            }
            let mut audio_files = Vec::new();
            collect_recursive(&path, &audio_exts, &mut audio_files);
            audio_files.sort_by(|a, b| a.to_string_lossy().to_lowercase().cmp(&b.to_string_lossy().to_lowercase()));
            for af in audio_files {
                let parent = af.parent().unwrap_or(Path::new("."));
                let folder_cover = std::fs::read_dir(parent)
                    .ok()
                    .and_then(|entries| {
                        entries.flatten()
                            .map(|e| e.path())
                            .find(|p| {
                                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
                                let stem = name.split('.').next().unwrap_or("");
                                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                                matches!(ext.as_str(), "jpg"|"jpeg"|"png"|"webp"|"bmp")
                                    && matches!(stem, "cover"|"folder"|"album"|"front"|"default")
                            })
                            .and_then(|p| Some(p.to_string_lossy().to_string()))
                    })
                    .unwrap_or_default();
                if let Some(song) = process_audio_file(&af, &folder_cover) {
                    songs.push(song);
                }
            }
        }
    }

    let result = serde_json::json!({ "songs": songs });
    Ok(serde_json::to_string(&result).unwrap_or_else(|_| r#"{"songs":[]}"#.to_string()))
}

/// 将本地文件路径转换为可在前端 audio 标签使用的 URL
/// 使用 Tauri 的 convertFileSrc 机制 (asset:// 协议)
#[command]
fn convert_file_src(path: String, _window: Window) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        // Windows: 转换为 asset://localhost/路径 格式
        let normalized = path.replace('\\', "/");
        Ok(format!("asset://localhost/{}", normalized))
    }
    #[cfg(target_os = "macos")]
    {
        let normalized = path.replace('\\', "/");
        Ok(format!("asset://localhost/{}", normalized))
    }
    #[cfg(target_os = "linux")]
    {
        Ok(format!("asset://{}", path))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        Ok(format!("file://{}", path))
    }
}

#[command]
fn minimize(window: Window) {
    let _ = window.minimize();
}

#[command]
fn toggle_maximize(window: Window) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[command]
fn close_window(window: Window) {
    let _ = window.close();
}

#[command]
fn is_maximized(window: Window) -> bool {
    window.is_maximized().unwrap_or(false)
}

// ==================== 音频代理（解决 Web Audio CORS） ====================

#[command]
async fn fetch_audio_data(url: String, _cache_key: Option<String>, _cache: State<'_, MemoryAudioCache>) -> Result<Vec<u8>, String> {
    // 缓存功能暂未启用
    let is_qishui =
        url.contains("qishui") || url.contains("douyin") || url.contains("bytedance")
        || url.contains("byte") || url.contains("365yg") || url.contains("snssdk")
        || url.contains("volc") || url.contains("pstatp");
    let ua = if is_qishui {
        "LunaOpenSDK/1.0.10"
    } else {
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    };
    let client = reqwest::Client::builder()
        .user_agent(ua)
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let referer = if is_qishui {
        "https://music.douyin.com/"
    } else {
        "https://music.163.com/"
    };
    let mut request = client.get(&url).header("Referer", referer);
    if is_qishui {
        request = request
            .header("Accept", "audio/mp4,audio/mpeg,audio/*,*/*")
            .header("Range", "bytes=0-");
    }
    let resp = request
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取数据失败：{e}"))?;

    Ok(bytes.to_vec())
}

// ==================== 网易云 API 本地实现 ====================
// 直接在 Rust 后端实现网易云加密和请求，无需外部 API 服务

const NE_MODULUS: &str = "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7";
const NE_PUBKEY: u32 = 0x10001;
const NE_NONCE: &str = "0CoJUm6Qyw8W8jud";
const NE_VI: &str = "0102030405060708";

/// AES-128-CBC 加密，返回 base64
fn ne_aes_encrypt(plaintext: &str, key: &str) -> String {
    use aes::Aes128;
    use base64::{engine::general_purpose, Engine as _};
    use cbc::Encryptor;
    use cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};

    let cipher = Encryptor::<Aes128>::new_from_slices(key.as_bytes(), NE_VI.as_bytes())
        .expect("AES key/IV length error");
    let ciphertext = cipher.encrypt_padded_vec_mut::<Pkcs7>(plaintext.as_bytes());
    general_purpose::STANDARD.encode(&ciphertext)
}

/// 生成随机 hex 字符串
fn ne_random_hex(len: usize) -> String {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| format!("{:x}", rng.gen_range(0..16u8)))
        .collect()
}

/// 网易云加密：两次 AES + RSA，返回 (params, encSecKey)
fn ne_encrypt(body: &str) -> (String, String) {
    use num_bigint::BigUint;
    use num_traits::Num;

    let skey = ne_random_hex(16);

    // 两次 AES 加密
    let params = ne_aes_encrypt(body, NE_NONCE);
    let params = ne_aes_encrypt(&params, &skey);

    // RSA 加密 skey
    let reversed_skey: String = skey.chars().rev().collect();
    let skey_hex: String = reversed_skey
        .bytes()
        .map(|b| format!("{:02x}", b))
        .collect();

    let skey_dec = BigUint::from_str_radix(&skey_hex, 16).unwrap_or_else(|_| BigUint::from(0u32));
    let modulus = BigUint::from_str_radix(NE_MODULUS, 16).unwrap_or_else(|_| BigUint::from(0u32));
    let pubkey = BigUint::from(NE_PUBKEY);

    let mut enc_sec_key = skey_dec.modpow(&pubkey, &modulus).to_str_radix(16);
    while enc_sec_key.len() < 256 {
        enc_sec_key.insert(0, '0');
    }

    (params, enc_sec_key)
}

/// 发送网易云 weapi 请求
async fn ne_request(url: &str, body: serde_json::Value) -> Result<String, String> {
    let body_str = serde_json::to_string(&body).map_err(|e| format!("JSON序列化失败：{e}"))?;
    let (params, enc_sec_key) = ne_encrypt(&body_str);

    let weapi_url = url.replace("http://", "https://").replace("/api/", "/weapi/");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 CloudMusic/0.1.1 NeteaseMusic/8.2.30")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let response = client
        .post(&weapi_url)
        .header("Referer", "https://music.163.com/")
        .header(
            "Cookie",
            "appver=8.2.30; os=iPhone OS; osver=15.0; EVNSM=1.0.0; buildver=2206; channel=distribution; machineid=iPhone13.3",
        )
        .header("X-Real-IP", "118.88.88.88")
        .form(&[
            ("params", params.as_str()),
            ("encSecKey", enc_sec_key.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("网易云请求失败：{e}"))?;

    response
        .text()
        .await
        .map_err(|e| format!("读取响应失败：{e}"))
}

/// 发送网易云普通 GET 请求（不需要 weapi 加密的接口）
async fn ne_get_plain(url: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 CloudMusic/0.1.1 NeteaseMusic/8.2.30")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let response = client
        .get(url)
        .header("Referer", "https://music.163.com/")
        .header(
            "Cookie",
            "appver=8.2.30; os=iPhone OS; osver=15.0; EVNSM=1.0.0; buildver=2206; channel=distribution; machineid=iPhone13.3",
        )
        .send()
        .await
        .map_err(|e| format!("网易云请求失败：{e}"))?;

    response
        .text()
        .await
        .map_err(|e| format!("读取响应失败：{e}"))
}

/// MV 接口对移动端 UA 经常返回空地址，这里固定用桌面 UA
const MV_DESKTOP_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/// 发送网易云普通 GET 请求（可自定义 UA / Cookie，供 MV 等对 UA 敏感的接口使用）
async fn ne_get_plain_ua(
    url: &str,
    cookie: Option<&str>,
    ua: &str,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent(ua)
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let cookie = cookie
        .filter(|c| !c.is_empty())
        .unwrap_or("appver=8.2.30; os=iPhone OS; osver=15.0; EVNSM=1.0.0; buildver=2206; channel=distribution; machineid=iPhone13.3");

    let response = client
        .get(url)
        .header("Referer", "https://music.163.com/")
        .header("Cookie", cookie)
        .send()
        .await
        .map_err(|e| format!("网易云请求失败：{e}"))?;

    response
        .text()
        .await
        .map_err(|e| format!("读取响应失败：{e}"))
}

/// 把字符串数组字段转成 Vec<String>
fn ne_string_list(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

/// 格式化歌曲详情（保留歌手、专辑、发行时间、时长、MV 等完整信息）
fn ne_format_song_detail(song: &serde_json::Value) -> serde_json::Value {
    // 详情接口有 ar/al/dt 与 artists/album/duration 两套字段名，这里都兼容
    let artists_src = if song["ar"].is_array() {
        &song["ar"]
    } else {
        &song["artists"]
    };
    let artists: Vec<serde_json::Value> = artists_src
        .as_array()
        .unwrap_or(&Vec::new())
        .iter()
        .map(|a| {
            serde_json::json!({
                "id": a["id"].as_i64().unwrap_or(0),
                "name": a["name"].as_str().unwrap_or(""),
                "pic": a["picUrl"].as_str().unwrap_or("").replace("http://", "https://"),
                "alias": ne_string_list(&a["alias"]),
            })
        })
        .collect();

    let album = if song["al"].is_object() {
        &song["al"]
    } else {
        &song["album"]
    };

    let alias = if song["alia"].is_array() {
        ne_string_list(&song["alia"])
    } else {
        ne_string_list(&song["alias"])
    };

    let duration = song["dt"]
        .as_u64()
        .or_else(|| song["duration"].as_u64())
        .unwrap_or(0);
    let popularity = song["pop"]
        .as_f64()
        .or_else(|| song["popularity"].as_f64())
        .or_else(|| song["popularity"].as_i64().map(|v| v as f64))
        .unwrap_or(0.0);
    let mv_id = song["mv"]
        .as_i64()
        .or_else(|| song["mvid"].as_i64())
        .unwrap_or(0);
    let publish_time = song["publishTime"]
        .as_i64()
        .or_else(|| album["publishTime"].as_i64())
        .unwrap_or(0);

    serde_json::json!({
        "id": song["id"].as_i64().unwrap_or(0),
        "name": song["name"].as_str().unwrap_or(""),
        "alias": alias,
        "artists": artists,
        "album": {
            "id": album["id"].as_i64().unwrap_or(0),
            "name": album["name"].as_str().unwrap_or(""),
            "pic": album["picUrl"].as_str().unwrap_or("").replace("http://", "https://"),
            "publishTime": album["publishTime"].as_i64().unwrap_or(0),
            "company": album["company"].as_str().unwrap_or(""),
            "description": album["description"].as_str().unwrap_or(""),
            "type": album["type"].as_str().unwrap_or(""),
            "size": album["size"].as_i64().unwrap_or(0),
        },
        "duration": duration,
        "publishTime": publish_time,
        "popularity": popularity,
        "playedNum": song["playedNum"].as_i64().unwrap_or(0),
        "mvId": mv_id,
        "fee": song["fee"].as_i64().unwrap_or(0),
    })
}

/// 格式化网易云歌曲信息（兼容 ar/al 与 artists/album 两套字段）
fn ne_format_song(song: &serde_json::Value) -> serde_json::Value {
    let name = song["name"].as_str().unwrap_or("未知歌曲");
    let artists_src = if song["ar"].is_array() {
        &song["ar"]
    } else {
        &song["artists"]
    };
    let artists: Vec<String> = artists_src
        .as_array()
        .unwrap_or(&Vec::new())
        .iter()
        .filter_map(|ar| ar["name"].as_str().map(|s| s.to_string()))
        .collect();
    let artist = artists.join("/");

    let song_id = song["id"].as_i64().unwrap_or(0);

    let album = if song["al"].is_object() {
        &song["al"]
    } else {
        &song["album"]
    };

    // 封面：直接用网易云原始 URL
    let pic_url = album["picUrl"]
        .as_str()
        .or_else(|| song["picUrl"].as_str())
        .unwrap_or("")
        .replace("http://", "https://");

    let dt = song["dt"]
        .as_u64()
        .or_else(|| song["duration"].as_u64())
        .unwrap_or(0);

    serde_json::json!({
        "name": name,
        "artist": artist,
        "album": album["name"].as_str().unwrap_or(""),
        "url": format!("netease-url:{}", song_id),
        "pic": pic_url,
        "lrc": format!("netease-lrc:{}", song_id),
        "dt": dt,
        "duration": dt as f64 / 1000.0
    })
}

/// 获取歌单
async fn ne_playlist(id: &str) -> Result<String, String> {
    // 与登录态一致：优先 GET，失败再回退 weapi
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let get_url = format!(
        "https://music.163.com/api/v6/playlist/detail?id={}&n=1000&s=5&t={}",
        id, timestamp
    );
    let raw = match ne_get_plain(&get_url).await {
        Ok(text) if text.contains("\"tracks\"") => text,
        _ => {
            let body = serde_json::json!({
                "s": "0",
                "id": id,
                "n": "1000",
                "t": "0"
            });
            ne_request("http://music.163.com/api/v6/playlist/detail", body).await?
        }
    };
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析歌单JSON失败：{e}"))?;

    let tracks = data["playlist"]["tracks"]
        .as_array()
        .ok_or("无法获取歌单曲目")?;

    // 歌单详情接口的 tracks 最多只回 10 首，需要用 trackIds 批量补全
    let track_ids = data["playlist"]["trackIds"].as_array();
    let total = track_ids.map(|v| v.len()).unwrap_or(0);
    if tracks.len() < total {
        if let Some(ids_arr) = track_ids {
            let ids: Vec<i64> = ids_arr
                .iter()
                .take(200)
                .filter_map(|t| t["id"].as_i64())
                .collect();
            if !ids.is_empty() {
                let c = format!(
                    "[{}]",
                    ids.iter()
                        .map(|id| format!("{{\"id\":{},\"v\":0}}", id))
                        .collect::<Vec<_>>()
                        .join(",")
                );
                let body = serde_json::json!({ "c": c });
                let raw2 = ne_request("http://music.163.com/api/v3/song/detail/", body).await?;
                if let Ok(data2) = serde_json::from_str::<serde_json::Value>(&raw2) {
                    if let Some(songs) = data2["songs"].as_array() {
                        if !songs.is_empty() {
                            let playlist: Vec<serde_json::Value> =
                                songs.iter().map(ne_format_song).collect();
                            return serde_json::to_string(&playlist)
                                .map_err(|e| format!("序列化失败：{e}"));
                        }
                    }
                }
            }
        }
    }

    if tracks.is_empty() {
        return Err("歌单为空或不存在".to_string());
    }

    let playlist: Vec<serde_json::Value> = tracks.iter().map(ne_format_song).collect();

    serde_json::to_string(&playlist).map_err(|e| format!("序列化失败：{e}"))
}

/// 带 Cookie 获取歌单（用户私有歌单需要 cookie）
async fn ne_playlist_with_cookie(id: &str, cookie: &str) -> Result<String, String> {
    // 优先走免加密 GET：网易云近期对 weapi 版歌单详情偶发“请求参数错误”，
    // GET 接口仍稳定返回 playlist.tracks，失败再回退旧方案。
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let get_url = format!(
        "https://music.163.com/api/v6/playlist/detail?id={}&n=1000&s=5&t={}",
        id, timestamp
    );
    let cookie = cookie.trim().trim_end_matches(';');
    let cookie_header = format!("{}; os=pc; appver=2.9.7", cookie);
    let raw = match ne_get_plain_ua(&get_url, Some(cookie_header.as_str()), MV_DESKTOP_UA).await {
        Ok(text) if text.contains("\"tracks\"") => text,
        _ => {
            let body = serde_json::json!({
                "id": id,
                "t": timestamp,
                "n": 1000,
                "s": 5,
                "shareUserId": 0
            });
            ne_request_with_cookie("http://music.163.com/api/v6/playlist/detail", body, cookie)
                .await?
        }
    };

    let data: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("解析歌单JSON失败：{e}（响应：{}）", &raw[..raw.len().min(500)]))?;

    // 检查 code 字段
    if let Some(code) = data["code"].as_i64() {
        if code != 200 {
            return Err(format!("网易云返回错误码：{}，可能需要重新登录", code));
        }
    }

    let tracks = data["playlist"]["tracks"]
        .as_array()
        .ok_or_else(|| format!("无法获取歌单曲目（响应：{}）", &raw[..raw.len().min(500)]))?;

    if tracks.is_empty() {
        // 尝试从 trackIds 获取
        let track_ids = data["playlist"]["trackIds"]
            .as_array()
            .ok_or("歌单为空或不存在")?;
        if track_ids.is_empty() {
            return Err("歌单为空或不存在".to_string());
        }

        // 逐批获取歌曲详情
        let ids: Vec<i64> = track_ids.iter()
            .take(200) // 限制最多200首
            .filter_map(|t| t["id"].as_i64())
            .collect();

        if ids.is_empty() {
            return Err("歌单为空或不存在".to_string());
        }

        let c = format!("[{}]", ids.iter().map(|id| format!("{{\"id\":{},\"v\":0}}", id)).collect::<Vec<_>>().join(","));
        let body = serde_json::json!({ "c": c });
        let raw2 = ne_request_with_cookie("http://music.163.com/api/v3/song/detail", body, cookie).await?;
        let data2: serde_json::Value = serde_json::from_str(&raw2)
            .map_err(|e| format!("解析歌曲详情失败：{e}"))?;

        let songs = data2["songs"]
            .as_array()
            .ok_or("无法获取歌曲详情")?;

        let playlist: Vec<serde_json::Value> = songs.iter().map(ne_format_song).collect();
        return serde_json::to_string(&playlist).map_err(|e| format!("序列化失败：{e}"));
    }

    let playlist: Vec<serde_json::Value> = tracks.iter().map(ne_format_song).collect();
    serde_json::to_string(&playlist).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取单曲信息
async fn ne_song(id: &str) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌曲ID无效".to_string())?;
    let body = serde_json::json!({
        "c": format!("[{{\"id\":{},\"v\":0}}]", id_num)
    });

    let raw = ne_request("http://music.163.com/api/v3/song/detail/", body).await?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析歌曲JSON失败：{e}"))?;

    let songs = data["songs"].as_array().ok_or("无法获取歌曲信息")?;

    if songs.is_empty() {
        return Err("歌曲不存在".to_string());
    }

    let song = ne_format_song(&songs[0]);
    serde_json::to_string(&vec![song]).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取播放链接
async fn ne_get_url(id: &str) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌曲ID无效".to_string())?;
    let body = serde_json::json!({
        "ids": [id_num],
        "br": 320000
    });

    let raw = ne_request("http://music.163.com/api/song/enhance/player/url", body).await?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析URL JSON失败：{e}"))?;

    let url = data["data"][0]["uf"]["url"]
        .as_str()
        .or_else(|| data["data"][0]["url"].as_str())
        .unwrap_or("");

    if url.is_empty() {
        return Err("无法获取播放链接，可能是 VIP 歌曲或无版权".to_string());
    }

    let url = if url.starts_with("http://") {
        url.replace("http://", "https://")
    } else {
        url.to_string()
    };

    Ok(url)
}

/// 获取歌词（合并翻译）
async fn ne_get_lrc(id: &str) -> Result<String, String> {
    let detail = ne_get_lrc_detail(id).await?;
    Ok(detail["lrc"].as_str().unwrap_or("").to_string())
}

/// 获取完整歌词详情（lrc + klyric 卡拉OK逐字 + tlyric 翻译）
async fn ne_get_lrc_detail(id: &str) -> Result<serde_json::Value, String> {
    let body = serde_json::json!({
        "id": id,
        "os": "linux",
        "lv": -1,
        "kv": -1,
        "tv": -1,
        "rv": -1
    });

    let (raw, yrc) = tokio::join!(
        ne_request("http://music.163.com/api/song/lyric", body),
        ne_get_yrc(id)
    );
    let raw = raw?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析歌词JSON失败：{e}"))?;

    let lyric = data["lrc"]["lyric"].as_str().unwrap_or("").to_string();
    let tlyric = data["tlyric"]["lyric"].as_str().unwrap_or("").to_string();
    let romalrc = data["romalrc"]["lyric"].as_str().unwrap_or("").to_string();
    let klyric = data["klyric"]["lyric"].as_str().unwrap_or("").to_string();

    // 合并翻译逻辑保留但不使用（前端自行渲染翻译为独立副行）
    let _merged_lrc = if lyric.is_empty() {
        "[00:00.00]这似乎是一首纯音乐呢，请尽情欣赏它吧！".to_string()
    } else if tlyric.is_empty() {
        lyric.clone()
    } else {
        use std::collections::HashMap;
        let mut lrc_map: HashMap<&str, &str> = HashMap::new();
        for line in tlyric.lines() {
            if line.is_empty() { continue; }
            if let Some(pos) = line.find(']') {
                let key = &line[..=pos];
                let text = line[pos + 1..].trim();
                lrc_map.insert(key, text);
            }
        }
        let mut result_lines: Vec<String> = Vec::new();
        for line in lyric.lines() {
            if line.is_empty() { continue; }
            if let Some(pos) = line.find(']') {
                let key = &line[..=pos];
                if let Some(trans) = lrc_map.get(key) {
                    if !trans.is_empty() && *trans != "//" {
                        result_lines.push(format!("{} ({})", line, trans));
                    } else {
                        result_lines.push(line.to_string());
                    }
                } else {
                    result_lines.push(line.to_string());
                }
            } else {
                result_lines.push(line.to_string());
            }
        }
        result_lines.join("\n")
    };

    Ok(serde_json::json!({
        "lrc": lyric,
        "klyric": klyric,
        "tlyric": tlyric,
        "romalrc": romalrc,
        "yrc": yrc
    }))
}

/// 逐字歌词（yrc）：必须走 weapi 的 /api/song/lyric/v1
/// 普通 GET 只返回 lrc/klyric，klyric 常年为空，只有加密接口才带 yrc
/// 格式：[行开始,行时长](词开始,词时长,0)词...
async fn ne_get_yrc(id: &str) -> String {
    let body = serde_json::json!({
        "id": id,
        "cp": false,
        "lv": 0,
        "kv": 0,
        "tv": 0,
        "rv": 0,
        "yv": 0,
        "ytv": 0,
        "yrv": 0
    });
    // ne_request 会把 /api/ 重写成 /weapi/ 并做加密
    let raw = match ne_request("https://music.163.com/api/song/lyric/v1", body).await {
        Ok(r) => r,
        Err(_) => return String::new(),
    };
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|v| v["yrc"]["lyric"].as_str().map(|s| s.to_string()))
        .unwrap_or_default()
}

/// 搜索歌曲
/// 返回 JSON 数组: [{ name, artist, url, pic, lrc }]
async fn ne_search(keyword: &str, limit: u32, offset: u32) -> Result<String, String> {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};

    let url = format!(
        "https://music.163.com/api/search/get/web?csrf_token=&hlpretag=&hlposttag=&s={}&type=1&offset={}&total=true&limit={}",
        utf8_percent_encode(keyword, NON_ALPHANUMERIC),
        offset,
        limit
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let response = client
        .get(&url)
        .header("Referer", "https://music.163.com/")
        .header("Cookie", "appver=8.2.30; os=pc;")
        .send()
        .await
        .map_err(|e| format!("搜索请求失败：{e}"))?;

    let raw = response
        .text()
        .await
        .map_err(|e| format!("读取搜索响应失败：{e}"))?;

    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析搜索JSON失败：{e}"))?;

    let songs = data["result"]["songs"].as_array().ok_or("搜索结果为空")?;

    if songs.is_empty() {
        return Err("没有找到相关歌曲".to_string());
    }

    let result: Vec<serde_json::Value> = songs
        .iter()
        .map(|song| {
            let name = song["name"].as_str().unwrap_or("未知歌曲");
            let artists: Vec<String> = song["artists"]
                .as_array()
                .unwrap_or(&Vec::new())
                .iter()
                .filter_map(|ar| ar["name"].as_str().map(|s| s.to_string()))
                .collect();
            let artist = artists.join("/");
            let song_id = song["id"].as_i64().unwrap_or(0);
            let pic_url = song["album"]["picUrl"]
                .as_str()
                .unwrap_or("")
                .replace("http://", "https://");

            serde_json::json!({
                "name": name,
                "artist": artist,
                "url": format!("netease-url:{}", song_id),
                "pic": pic_url,
                "lrc": format!("netease-lrc:{}", song_id)
            })
        })
        .collect();

    serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"))
}

/// 网易云通用搜索（cloudsearch）：kind 1=单曲 1000=歌单 1004=MV
/// 该接口是普通表单 POST，不需要加密，也不需要登录 Cookie
async fn ne_cloud_search(
    keyword: &str,
    kind: u32,
    limit: u32,
    offset: u32,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let response = client
        .post("https://music.163.com/api/cloudsearch/pc")
        .header("Referer", "https://music.163.com/")
        .header("Cookie", "appver=8.2.30; os=pc;")
        .form(&[
            ("s", keyword.to_string()),
            ("type", kind.to_string()),
            ("limit", limit.to_string()),
            ("offset", offset.to_string()),
        ])
        .send()
        .await
        .map_err(|e| format!("搜索请求失败：{e}"))?;

    let raw = response
        .text()
        .await
        .map_err(|e| format!("读取搜索响应失败：{e}"))?;

    serde_json::from_str(&raw).map_err(|e| format!("解析搜索JSON失败：{e}"))
}

// ==================== Tauri 命令：网易云 API ====================

/// 生成随机 hex 字符串（用于 _ntes_nuid 等）
fn random_hex(len: usize) -> String {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| format!("{:x}", rng.gen_range(0..16)))
        .collect()
}

/// 构建登录请求用的 Cookie（模拟浏览器首次访问）
fn build_login_cookie() -> String {
    let nuid = random_hex(32);
    let nnid = format!("{},{}", nuid, chrono_timestamp());
    let wnmcid = format!("{}.{:0>13}.01.0", random_hex(6), chrono_timestamp());
    format!(
        "__remember_me=true; ntes_kaola_ad=1; _ntes_nuid={}; _ntes_nnid={}; WNMCID={}; WEVNSM=1.0.0; os=pc; appver=3.1.17.204416; osver=Microsoft-Windows-10-Professional-build-19045-64bit; channel=netease",
        nuid, nnid, wnmcid
    )
}

/// 获取当前 Unix 时间戳（毫秒）
fn chrono_timestamp() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

/// 获取二维码登录 key（返回 unikey + SVG 二维码）
#[command]
async fn ne_qrkey() -> Result<String, String> {
    let body_str = serde_json::to_string(&serde_json::json!({"type": 3}))
        .map_err(|e| format!("JSON序列化失败：{e}"))?;
    let (params, enc_sec_key) = ne_encrypt(&body_str);

    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let response = client
        .post("https://music.163.com/weapi/login/qrcode/unikey")
        .header("Referer", "https://music.163.com/")
        .header("Cookie", build_login_cookie())
        .form(&[
            ("params", params.as_str()),
            ("encSecKey", enc_sec_key.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("请求QR key失败：{e}"))?;

    let raw = response.text().await.map_err(|e| format!("读取响应失败：{e}"))?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析QR key失败：{e}（响应：{raw}）"))?;

    let unikey = data["unikey"]
        .as_str()
        .ok_or("无法获取二维码 key")?;

    let qr_url = format!("https://music.163.com/login?codekey={}", unikey);

    let code = qrcode::QrCode::new(&qr_url)
        .map_err(|e| format!("生成二维码失败：{e}"))?;
    let svg = code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(200, 200)
        .max_dimensions(200, 200)
        .build();

    let result = serde_json::json!({
        "unikey": unikey,
        "qr_svg": svg
    });
    Ok(result.to_string())
}

/// 检查二维码登录状态
/// 返回 JSON：{ code, message, cookie }
/// code: 801=等待扫描, 802=已扫描待确认, 803=已确认登录成功, 800=已过期
#[command]
async fn ne_qrlogin(unikey: String) -> Result<String, String> {
    let body_str = serde_json::to_string(&serde_json::json!({"key": unikey, "type": 3}))
        .map_err(|e| format!("JSON序列化失败：{e}"))?;
    let (params, enc_sec_key) = ne_encrypt(&body_str);

    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let response = client
        .post("https://music.163.com/weapi/login/qrcode/client/login")
        .header("Referer", "https://music.163.com/")
        .header("Cookie", build_login_cookie())
        .form(&[
            ("params", params.as_str()),
            ("encSecKey", enc_sec_key.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;

    // 从 Set-Cookie 响应头提取 Cookie
    let cookies: Vec<String> = response
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| {
            s.split(';').next().unwrap_or("").trim().to_string()
        })
        .collect();

    let raw = response.text().await.map_err(|e| format!("读取响应失败：{e}"))?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析登录状态失败：{e}（响应：{raw}）"))?;

    let code = data["code"].as_i64().unwrap_or(0);
    let message = match code {
        801 => "等待扫描二维码".to_string(),
        802 => "已扫描，请在手机上确认登录".to_string(),
        803 => "登录成功".to_string(),
        800 => "二维码已过期".to_string(),
        _ => format!("未知状态：{}", code),
    };

    let cookie = if code == 803 {
        cookies.join("; ")
    } else {
        String::new()
    };

    let result = serde_json::json!({
        "code": code,
        "message": message,
        "cookie": cookie
    });
    Ok(result.to_string())
}

/// 带 Cookie 发送网易云 weapi 请求
async fn ne_request_with_cookie(url: &str, body: serde_json::Value, cookie: &str) -> Result<String, String> {
    // 从 cookie 中提取 csrf_token
    let csrf_token = cookie
        .split(';')
        .filter_map(|s| {
            let s = s.trim();
            if s.starts_with("__csrf=") {
                Some(s["__csrf=".len()..].to_string())
            } else {
                None
            }
        })
        .next()
        .unwrap_or_default();

    // 注入 csrf_token 到 body
    let mut body = body;
    if let Some(obj) = body.as_object_mut() {
        obj.insert("csrf_token".to_string(), serde_json::Value::String(csrf_token.clone()));
    }

    let body_str = serde_json::to_string(&body).map_err(|e| format!("JSON序列化失败：{e}"))?;
    let (params, enc_sec_key) = ne_encrypt(&body_str);

    let weapi_url = url.replace("http://", "https://").replace("/api/", "/weapi/");

    // 合并用户 cookie 和补充字段（参考 chen310/plugin.audio.music163 的 custom_cookies）
    let full_cookie = if cookie.is_empty() {
        String::new()
    } else {
        // 检查用户 cookie 中是否已有补充字段，没有则添加
        let has_remember = cookie.contains("__remember_me");
        let has_os = cookie.contains("os=");
        let has_appver = cookie.contains("appver=");

        let mut parts: Vec<&str> = vec![cookie];
        if !has_remember { parts.push("__remember_me=true"); }
        if !has_os { parts.push("os=android"); }
        if !has_appver { parts.push("appver=9.2.70"); }
        parts.join("; ")
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_12_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/59.0.3071.115 Safari/537.36")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let mut req = client
        .post(&weapi_url)
        .header("Referer", "https://music.163.com/")
        .header("Host", "music.163.com")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("X-Real-IP", "118.88.88.88");

    if !full_cookie.is_empty() {
        req = req.header("Cookie", &full_cookie);
    }

    let response = req
        .form(&[
            ("params", params.as_str()),
            ("encSecKey", enc_sec_key.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("网易云请求失败：{e}"))?;

    let text = response.text().await.map_err(|e| format!("读取响应失败：{e}"))?;

    Ok(text)
}

/// 获取用户网易云歌单列表
#[command]
async fn netease_user_playlists(cookie: String) -> Result<String, String> {
    // 1. 获取用户 UID
    let account_body = serde_json::json!({});
    let account_raw = ne_request_with_cookie(
        "http://music.163.com/api/nuser/account/get",
        account_body,
        &cookie,
    )
    .await?;

    let account_data: serde_json::Value =
        serde_json::from_str(&account_raw).map_err(|e| format!("解析用户信息失败：{e}"))?;

    let uid = account_data["account"]["id"]
        .as_i64()
        .or_else(|| account_data["profile"]["userId"].as_i64())
        .ok_or("无法获取用户ID，请重新登录")?;

    // 2. 获取用户歌单
    let playlist_body = serde_json::json!({
        "uid": uid,
        "limit": 100,
        "offset": 0,
        "includeVideo": true,
    });
    let playlist_raw = ne_request_with_cookie(
        "http://music.163.com/api/user/playlist",
        playlist_body,
        &cookie,
    )
    .await?;

    let playlist_data: serde_json::Value =
        serde_json::from_str(&playlist_raw).map_err(|e| format!("解析歌单列表失败：{e}"))?;

    let list = playlist_data["playlist"]
        .as_array()
        .ok_or("无法获取歌单列表")?;

    let playlists: Vec<serde_json::Value> = list
        .iter()
        .map(|p| {
            let cover = p["coverImgUrl"]
                .as_str()
                .unwrap_or("")
                .replace("http://", "https://");
            serde_json::json!({
                "id": p["id"].as_i64().map(|i| i.to_string()).unwrap_or_default(),
                "name": p["name"].as_str().unwrap_or(""),
                "cover": cover,
                "trackCount": p["trackCount"].as_i64().unwrap_or(0),
                "playCount": p["playCount"].as_i64().unwrap_or(0),
                "creator": p["creator"]["nickname"].as_str().unwrap_or(""),
                "userId": p["creator"]["userId"].as_i64().unwrap_or(0),
            })
        })
        .collect();

    serde_json::to_string(&playlists).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取网易云登录用户详情（头像、昵称、等级、VIP 信息等）
#[command]
async fn netease_user_detail(cookie: String) -> Result<String, String> {
    // 1. 获取账号信息（包含 profile）
    let account_body = serde_json::json!({});
    let account_raw = ne_request_with_cookie(
        "http://music.163.com/api/nuser/account/get",
        account_body,
        &cookie,
    )
    .await?;

    let account_data: serde_json::Value =
        serde_json::from_str(&account_raw).map_err(|e| format!("解析用户信息失败：{e}"))?;

    let profile = &account_data["profile"];
    let account = &account_data["account"];

    // 如果 profile 为空，可能登录失效，返回错误
    if profile.is_null() || profile["nickname"].is_null() {
        return Err("用户信息为空，请重新登录".to_string());
    }

    let uid = profile["userId"]
        .as_i64()
        .or_else(|| account["id"].as_i64())
        .unwrap_or(0);

    let nickname = profile["nickname"].as_str().unwrap_or("").to_string();
    let avatar_url = profile["avatarUrl"]
        .as_str()
        .unwrap_or("")
        .replace("http://", "https://")
        .to_string();
    let vip_type = profile["vipType"]
        .as_i64()
        .or_else(|| account["vipType"].as_i64())
        .or_else(|| account_data["vipType"].as_i64())
        .unwrap_or(0);
    let user_type = profile["userType"]
        .as_i64()
        .or_else(|| account["userType"].as_i64())
        .unwrap_or(0);
    let signature = profile["signature"].as_str().unwrap_or("").to_string();
    let follows = profile["follows"].as_i64().unwrap_or(0);
    let followeds = profile["followeds"].as_i64().unwrap_or(0);
    let event_count = profile["eventCount"].as_i64().unwrap_or(0);
    let playlist_count = profile["playlistCount"].as_i64().unwrap_or(0);

    // 2. 获取用户等级信息
    let level_body = serde_json::json!({});
    let level_raw = ne_request_with_cookie(
        "http://music.163.com/api/user/level",
        level_body,
        &cookie,
    )
    .await
    .unwrap_or_default();

    let mut level = 0i64;
    let mut listen_songs = 0i64;
    let mut next_play_count = 0i64;
    let mut now_play_count = 0i64;
    let mut next_login_count = 0i64;
    let mut now_login_count = 0i64;

    if let Ok(level_data) = serde_json::from_str::<serde_json::Value>(&level_raw) {
        level = level_data["data"]["level"].as_i64().unwrap_or(0);
        listen_songs = level_data["data"]["listenSongs"].as_i64().unwrap_or(0);
        next_play_count = level_data["data"]["nextPlayCount"].as_i64().unwrap_or(0);
        now_play_count = level_data["data"]["nowPlayCount"].as_i64().unwrap_or(0);
        next_login_count = level_data["data"]["nextLoginCount"].as_i64().unwrap_or(0);
        now_login_count = level_data["data"]["nowLoginCount"].as_i64().unwrap_or(0);
    }

    // 3. 获取 VIP 信息（front 接口，需传 userId）
    let vip_body = serde_json::json!({ "userId": uid });
    let vip_raw = ne_request_with_cookie(
        "http://music.163.com/api/music-vip-membership/front/vip/info",
        vip_body,
        &cookie,
    )
    .await
    .unwrap_or_default();

    let mut vip_growth_point = 0i64;
    let mut vip_growth_level = 0i64;
    let mut vip_growth_next_level = 0i64;
    let mut vip_pay_type = 0i64;
    let mut vip_expire_time = 0i64;

    if let Ok(vip_data) = serde_json::from_str::<serde_json::Value>(&vip_raw) {
        let data = &vip_data["data"];
        vip_growth_point = data["growthPoint"].as_i64().unwrap_or(0);
        vip_growth_level = data["growthLevel"].as_i64().unwrap_or(0);
        vip_growth_next_level = data["growthNextLevel"].as_i64().unwrap_or(0);
        vip_pay_type = data["vipPayType"].as_i64().unwrap_or(0);
        vip_expire_time = data["expireTime"].as_i64().unwrap_or(0);
    }

    // 优先从 profile 的 vipType 判断，VIP 接口数据作为补充
    // vipType 常见值：0=普通 10=音乐包 11=黑胶VIP 12=黑胶年费 211=黑胶SVIP
    let mut vip_label = match vip_type {
        10 => "音乐包".to_string(),
        11 | 12 => "黑胶VIP".to_string(),
        211 => "黑胶SVIP".to_string(),
        0 => "普通用户".to_string(),
        _ => "VIP会员".to_string(),
    };

    // 如果 VIP 接口返回了更精确的 vipPayType，用它修正
    // vipPayType: 9/10=黑胶VIP, 11/13=黑胶SVIP
    if vip_pay_type == 11 || vip_pay_type == 13 {
        vip_label = "黑胶SVIP".to_string();
    } else if vip_pay_type == 9 || vip_pay_type == 10 {
        if vip_label == "普通用户" || vip_label == "VIP会员" {
            vip_label = "黑胶VIP".to_string();
        }
    }

    let result = serde_json::json!({
        "userId": uid,
        "nickname": nickname,
        "avatarUrl": avatar_url,
        "vipType": vip_type,
        "vipLabel": vip_label,
        "userType": user_type,
        "signature": signature,
        "follows": follows,
        "followeds": followeds,
        "eventCount": event_count,
        "playlistCount": playlist_count,
        "level": level,
        "listenSongs": listen_songs,
        "nextPlayCount": next_play_count,
        "nowPlayCount": now_play_count,
        "nextLoginCount": next_login_count,
        "nowLoginCount": now_login_count,
        "vipGrowthPoint": vip_growth_point,
        "vipGrowthLevel": vip_growth_level,
        "vipGrowthNextLevel": vip_growth_next_level,
        "vipPayType": vip_pay_type,
        "vipExpireTime": vip_expire_time,
    });

    serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"))
}

/// 带 Cookie 获取歌曲播放链接
#[command]
async fn netease_url_with_cookie(id: String, cookie: String) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌曲ID无效".to_string())?;
    let body = serde_json::json!({
        "ids": [id_num],
        "br": 320000
    });

    let body_str = serde_json::to_string(&body).map_err(|e| format!("JSON序列化失败：{e}"))?;
    let (params, enc_sec_key) = ne_encrypt(&body_str);
    let weapi_url = "https://music.163.com/weapi/song/enhance/player/url";

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 CloudMusic/0.1.1 NeteaseMusic/8.2.30")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let mut req = client
        .post(weapi_url)
        .header("Referer", "https://music.163.com/")
        .header("X-Real-IP", "118.88.88.88");

    // 带上用户 Cookie
    if !cookie.is_empty() {
        req = req.header("Cookie", &cookie);
    }

    let response = req
        .form(&[
            ("params", params.as_str()),
            ("encSecKey", enc_sec_key.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;

    let raw = response.text().await.map_err(|e| format!("读取响应失败：{e}"))?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析URL JSON失败：{e}"))?;

    let url = data["data"][0]["uf"]["url"]
        .as_str()
        .or_else(|| data["data"][0]["url"].as_str())
        .unwrap_or("");

    if url.is_empty() {
        // Cookie 失效 / 该接口对当前账号没返回地址时，回退到无 Cookie 接口
        return ne_get_url(&id).await;
    }

    let url = if url.starts_with("http://") {
        url.replace("http://", "https://")
    } else {
        url.to_string()
    };

    Ok(url)
}

/// 获取歌单或单曲信息
/// 返回 JSON 数组，格式与 meting-api 兼容
#[command]
async fn netease_api(r#type: String, id: String, cookie: Option<String>) -> Result<String, String> {
    let cookie = cookie.unwrap_or_default();
    match r#type.as_str() {
        "playlist" => {
            if cookie.is_empty() {
                ne_playlist(&id).await
            } else {
                ne_playlist_with_cookie(&id, &cookie).await
            }
        },
        "song" => ne_song(&id).await,
        _ => Err(format!("不支持的类型：{}", r#type)),
    }
}

/// 获取歌曲详情（歌手、专辑、发行时间、时长、MV 等）
#[command]
async fn netease_song_detail(id: String) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌曲ID无效".to_string())?;
    let body = serde_json::json!({
        "c": format!("[{{\"id\":{},\"v\":0}}]", id_num)
    });

    let raw = ne_request("http://music.163.com/api/v3/song/detail/", body).await?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析歌曲详情失败：{e}"))?;

    let songs = data["songs"].as_array().ok_or("无法获取歌曲详情")?;
    let song = songs.first().ok_or("歌曲不存在")?;

    serde_json::to_string(&ne_format_song_detail(song)).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取歌手详情（头像、简介、热门歌曲、专辑）
#[command]
async fn netease_artist_detail(id: String) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌手ID无效".to_string())?;

    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/v1/artist/{}",
        id_num
    ))
    .await?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析歌手详情失败：{e}"))?;

    let artist = &data["artist"];
    if !artist.is_object() {
        return Err("无法获取歌手信息".to_string());
    }

    let hot_songs: Vec<serde_json::Value> = data["hotSongs"]
        .as_array()
        .unwrap_or(&Vec::new())
        .iter()
        .take(10)
        .map(ne_format_song)
        .collect();

    // 专辑列表单独获取，失败不影响歌手主体信息
    let mut albums: Vec<serde_json::Value> = Vec::new();
    if let Ok(album_raw) = ne_get_plain(&format!(
        "https://music.163.com/api/artist/albums/{}?limit=6",
        id_num
    ))
    .await
    {
        if let Ok(album_data) = serde_json::from_str::<serde_json::Value>(&album_raw) {
            if let Some(list) = album_data["hotAlbums"].as_array() {
                albums = list
                    .iter()
                    .take(6)
                    .map(|a| {
                        serde_json::json!({
                            "id": a["id"].as_i64().unwrap_or(0),
                            "name": a["name"].as_str().unwrap_or(""),
                            "pic": a["picUrl"].as_str().unwrap_or("").replace("http://", "https://"),
                            "publishTime": a["publishTime"].as_i64().unwrap_or(0),
                            "size": a["size"].as_i64().unwrap_or(0),
                        })
                    })
                    .collect();
            }
        }
    }

    let detail = serde_json::json!({
        "id": artist["id"].as_i64().unwrap_or(id_num),
        "name": artist["name"].as_str().unwrap_or(""),
        "avatar": artist["picUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "alias": ne_string_list(&artist["alias"]),
        "briefDesc": artist["briefDesc"].as_str().unwrap_or(""),
        "albumSize": artist["albumSize"].as_i64().unwrap_or(0),
        "musicSize": artist["musicSize"].as_i64().unwrap_or(0),
        "hotSongs": hot_songs,
        "albums": albums,
    });

    serde_json::to_string(&detail).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取播放链接（返回真实音频 URL）
#[command]
async fn netease_url(id: String) -> Result<String, String> {
    ne_get_url(&id).await
}

/// 获取歌词文本（合并翻译）
#[command]
async fn netease_lrc(id: String) -> Result<String, String> {
    ne_get_lrc(&id).await
}

/// 获取完整歌词详情 JSON: { lrc, klyric, tlyric }
#[command]
async fn netease_lrc_detail(id: String) -> Result<String, String> {
    let detail = ne_get_lrc_detail(&id).await?;
    serde_json::to_string(&detail).map_err(|e| format!("序列化失败：{e}"))
}

/// 网易云每日推荐（需要登录 Cookie）
#[command]
async fn netease_daily_recommend(cookie: String) -> Result<String, String> {
    if cookie.is_empty() {
        return Err("请先登录网易云账号".to_string());
    }
    let mut list: Vec<serde_json::Value> = Vec::new();
    // v3 与 v1 两个版本都尝试，兼容不同账号返回结构
    let daily_cookie = format!("{cookie}; os=ios");
    for url in [
        "http://music.163.com/api/v3/discovery/recommend/songs",
        "http://music.163.com/api/v1/discovery/recommend/songs",
    ] {
        let raw = match ne_request_with_cookie(
            url,
            serde_json::json!({}),
            &daily_cookie,
        )
        .await
        {
            Ok(raw) => raw,
            Err(_) => continue,
        };
        let data: serde_json::Value = match serde_json::from_str(&raw) {
            Ok(data) => data,
            Err(_) => continue,
        };
        if let Some(arr) = data["data"]["dailySongs"]
            .as_array()
            .or_else(|| data["recommend"].as_array())
            .or_else(|| data["data"].as_array())
        {
            list = arr.clone();
            if !list.is_empty() {
                break;
            }
        }
    }
    if list.is_empty() {
        return Err("无法获取每日推荐".to_string());
    }
    let songs: Vec<serde_json::Value> = list.iter().map(ne_format_song).collect();
    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 网易云私人 FM（需要登录 Cookie）
#[command]
async fn netease_personal_fm(cookie: String) -> Result<String, String> {
    if cookie.is_empty() {
        return Err("请先登录网易云账号".to_string());
    }
    let candidates = [
        (
            "http://music.163.com/api/personal_fm",
            serde_json::json!({
                "mode": "AUTO",
                "cursor": "",
                "sortType": "",
                "musicId": ""
            }),
        ),
        (
            "http://music.163.com/api/v1/radio/get",
            serde_json::json!({ "mode": "AUTO" }),
        ),
    ];
    let mut list: Vec<serde_json::Value> = Vec::new();
    for (url, body) in candidates {
        let raw = match ne_request_with_cookie(url, body, &cookie).await {
            Ok(raw) => raw,
            Err(_) => continue,
        };
        let data: serde_json::Value = match serde_json::from_str(&raw) {
            Ok(data) => data,
            Err(_) => continue,
        };
        if let Some(arr) = data["data"]
            .as_array()
            .or_else(|| data["data"]["data"].as_array())
            .or_else(|| data["recommend"].as_array())
        {
            list = arr.clone();
            if !list.is_empty() {
                break;
            }
        }
    }
    if list.is_empty() {
        return Err("无法获取私人 FM".to_string());
    }
    let songs: Vec<serde_json::Value> = list.iter().map(ne_format_song).collect();
    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 红心：喜欢 / 取消喜欢一首网易云歌曲
#[command]
async fn netease_like_song(id: String, like: bool, cookie: String) -> Result<String, String> {
    if cookie.is_empty() {
        return Err("请先登录网易云账号".to_string());
    }
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/radio/like",
        serde_json::json!({
            "trackId": id,
            "like": like,
            "time": "3",
            "alg": "itembased"
        }),
        &format!("{cookie}; os=pc; appver=2.9.7"),
    )
    .await?;
    let data: serde_json::Value = serde_json::from_str(&raw).unwrap_or(serde_json::Value::Null);
    if data["code"].as_i64().unwrap_or(0) != 200 {
        return Err(data["message"]
            .as_str()
            .unwrap_or("红心同步失败")
            .to_string());
    }
    serde_json::to_string(&serde_json::json!({ "liked": like }))
        .map_err(|e| format!("序列化失败：{e}"))
}

/// 云端「我喜欢的音乐」完整列表（用于红心同步）
#[command]
async fn netease_liked_songs(cookie: String) -> Result<String, String> {
    if cookie.is_empty() {
        return Err("请先登录网易云账号".to_string());
    }
    let account_raw = ne_request_with_cookie(
        "http://music.163.com/api/nuser/account/get",
        serde_json::json!({}),
        &cookie,
    )
    .await?;
    let account: serde_json::Value =
        serde_json::from_str(&account_raw).map_err(|e| format!("解析账号信息失败：{e}"))?;
    let uid = account["account"]["id"]
        .as_i64()
        .or_else(|| account["profile"]["userId"].as_i64())
        .unwrap_or(0);
    if uid == 0 {
        return Err("无法获取网易云账号信息".to_string());
    }

    let list_raw = ne_request_with_cookie(
        "http://music.163.com/api/song/like/get",
        serde_json::json!({ "uid": uid }),
        &cookie,
    )
    .await?;
    let list_data: serde_json::Value =
        serde_json::from_str(&list_raw).map_err(|e| format!("解析红心列表失败：{e}"))?;
    let mut ids: Vec<i64> = list_data["ids"]
        .as_array()
        .map(|arr| arr.iter().filter_map(|v| v.as_i64()).collect())
        .unwrap_or_default();
    if ids.len() > 500 {
        // 红心可能上千首，只同步最近 500 首，避免启动时请求过多
        ids = ids.split_off(ids.len() - 500);
    }
    if ids.is_empty() {
        return Ok("[]".to_string());
    }

    let mut songs: Vec<serde_json::Value> = Vec::new();
    for chunk in ids.chunks(200) {
        let payload: Vec<serde_json::Value> =
            chunk.iter().map(|id| serde_json::json!({ "id": id })).collect();
        let body = serde_json::json!({
            "c": serde_json::to_string(&payload).map_err(|e| format!("序列化失败：{e}"))?
        });
        let raw = ne_request_with_cookie(
            "http://music.163.com/api/v3/song/detail",
            body,
            &cookie,
        )
        .await?;
        let detail: serde_json::Value =
            serde_json::from_str(&raw).map_err(|e| format!("解析歌曲详情失败：{e}"))?;
        if let Some(arr) = detail["songs"].as_array() {
            songs.extend(arr.iter().map(ne_format_song));
        }
    }

    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 播放上报（网易云听歌记录）
#[command]
async fn netease_report_play(id: String, time: u64, cookie: String) -> Result<String, String> {
    if cookie.is_empty() {
        return Ok(String::new());
    }
    let id_num: i64 = id.parse().map_err(|_| "歌曲ID无效".to_string())?;
    let log = serde_json::json!([{
        "action": "play",
        "json": {
            "download": 0,
            "end": "playend",
            "id": id_num,
            "sourceId": id_num,
            "time": time.max(1),
            "type": "song",
            "wifi": 0,
            "source": "list"
        }
    }]);
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/feedback/weblog",
        serde_json::json!({ "logs": log.to_string() }),
        &cookie,
    )
    .await?;
    let resp: serde_json::Value = serde_json::from_str(&raw).unwrap_or(serde_json::Value::Null);
    if resp["code"].as_i64().unwrap_or(0) != 200 {
        return Err(resp["message"]
            .as_str()
            .unwrap_or("播放上报失败")
            .to_string());
    }
    Ok(String::new())
}

/// 解析接口返回的 JSON
fn ne_parse_json(raw: &str, what: &str) -> Result<serde_json::Value, String> {
    serde_json::from_str(raw).map_err(|e| format!("解析{what}失败：{e}"))
}

/// 统一挑出一条评论（兼容热评与普通评论）
fn ne_pick_comment(item: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "commentId": item["commentId"].as_i64().unwrap_or(0),
        "userId": item["user"]["userId"].as_i64().unwrap_or(0),
        "user": item["user"]["nickname"].as_str().unwrap_or("网易云用户"),
        "avatar": item["user"]["avatarUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "content": item["content"].as_str().unwrap_or(""),
        "likedCount": item["likedCount"].as_i64().unwrap_or(0),
        "liked": item["liked"].as_bool().unwrap_or(false),
        "replyCount": item["replyCount"].as_i64().unwrap_or(0),
        "time": item["time"].as_i64().unwrap_or(0),
    })
}

/// 写接口需要登录
fn ne_ensure_cookie(cookie: &str) -> Result<(), String> {
    if cookie.trim().is_empty() {
        Err("请先登录网易云账号".to_string())
    } else {
        Ok(())
    }
}

/// 检查 code 字段，非 200 时返回服务端 message
fn ne_check_code(data: &serde_json::Value, fallback: &str) -> Result<(), String> {
    let code = data["code"].as_i64().unwrap_or(200);
    if code == 200 {
        Ok(())
    } else {
        Err(data["message"].as_str().unwrap_or(fallback).to_string())
    }
}

/// 精简歌手信息
fn ne_format_artist_brief(a: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "id": a["id"].as_i64().or_else(|| a["userId"].as_i64()).unwrap_or(0),
        "name": a["name"].as_str().or_else(|| a["nickname"].as_str()).unwrap_or(""),
        "pic": a["picUrl"].as_str()
            .or_else(|| a["img1v1Url"].as_str())
            .or_else(|| a["avatarUrl"].as_str())
            .unwrap_or("").replace("http://", "https://"),
        "alias": ne_string_list(&a["alias"]),
        "fansCount": a["fansCount"].as_i64().unwrap_or(0),
        "musicSize": a["musicSize"].as_i64().unwrap_or(0),
        "albumSize": a["albumSize"].as_i64().unwrap_or(0),
    })
}

/// 精简专辑信息
fn ne_format_album_brief(a: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "id": a["id"].as_i64().unwrap_or(0),
        "name": a["name"].as_str().unwrap_or(""),
        "pic": a["picUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "publishTime": a["publishTime"].as_i64().unwrap_or(0),
        "size": a["size"].as_i64().unwrap_or(0),
        "artist": {
            "id": a["artist"]["id"].as_i64().unwrap_or(0),
            "name": a["artist"]["name"].as_str().unwrap_or(""),
        },
    })
}

/// 精简歌单信息
fn ne_format_playlist_brief(p: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "id": p["id"].as_i64().unwrap_or(0),
        "name": p["name"].as_str().unwrap_or(""),
        "pic": p["coverImgUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "playCount": p["playCount"].as_i64().unwrap_or(0),
        "trackCount": p["trackCount"].as_i64().unwrap_or(0),
        "creator": {
            "id": p["creator"]["userId"].as_i64().unwrap_or(0),
            "name": p["creator"]["nickname"].as_str().unwrap_or(""),
        },
    })
}

/// 网易云评论（支持任意 threadId，可翻页）
#[command]
async fn netease_comments(
    id: String,
    limit: Option<u32>,
    offset: Option<u32>,
    thread_id: Option<String>,
) -> Result<String, String> {
    let limit = limit.unwrap_or(20).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let thread = thread_id
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| format!("R_SO_4_{}", id));
    let url = format!(
        "https://music.163.com/api/v1/resource/comments/{}?limit={}&offset={}",
        thread, limit, offset
    );
    let raw = ne_get_plain(&url).await?;
    let data = ne_parse_json(&raw, "评论")?;

    let mut comments: Vec<serde_json::Value> = Vec::new();
    // 热评只取第一页，避免翻页时重复
    if offset == 0 {
        if let Some(hot) = data["hotComments"].as_array() {
            comments.extend(hot.iter().map(ne_pick_comment));
        }
    }
    let mut regular_count = 0usize;
    if let Some(list) = data["comments"].as_array() {
        regular_count = list.len();
        comments.extend(list.iter().map(ne_pick_comment));
    }

    serde_json::to_string(&serde_json::json!({
        "total": data["total"].as_i64().unwrap_or(0),
        "more": data["more"].as_bool().unwrap_or(false),
        "threadId": thread,
        // 下一页按普通评论数量推进，热评不计入 offset
        "nextOffset": offset + regular_count as u32,
        "comments": comments
    }))
    .map_err(|e| format!("序列化失败：{e}"))
}

// ================= 扩展接口：歌曲 / 专辑 / 歌手 =================

/// 相似歌曲
#[command]
async fn netease_similar_songs(id: String) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌曲ID无效".to_string())?;
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/v1/discovery/simiSong?songid={}&limit=50&offset=0",
        id_num
    ))
    .await?;
    let data = ne_parse_json(&raw, "相似歌曲")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list = data["songs"].as_array().unwrap_or(&empty);
    let songs: Vec<serde_json::Value> = list.iter().map(ne_format_song).collect();
    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 专辑详情（含全部曲目）
#[command]
async fn netease_album_detail(id: String) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "专辑ID无效".to_string())?;
    let raw = ne_get_plain(&format!("https://music.163.com/api/v1/album/{}", id_num)).await?;
    let data = ne_parse_json(&raw, "专辑详情")?;
    let album = &data["album"];
    if !album.is_object() {
        return Err("无法获取专辑信息".to_string());
    }
    let empty: Vec<serde_json::Value> = Vec::new();
    let songs: Vec<serde_json::Value> = data["songs"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_song)
        .collect();
    let detail = serde_json::json!({
        "id": album["id"].as_i64().unwrap_or(id_num),
        "name": album["name"].as_str().unwrap_or(""),
        "pic": album["picUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "description": album["description"].as_str().unwrap_or(""),
        "company": album["company"].as_str().unwrap_or(""),
        "type": album["type"].as_str().unwrap_or(""),
        "size": album["size"].as_i64().unwrap_or(0),
        "publishTime": album["publishTime"].as_i64().unwrap_or(0),
        "subscribed": album["subscribed"].as_bool().unwrap_or(false),
        "artist": {
            "id": album["artist"]["id"].as_i64().unwrap_or(0),
            "name": album["artist"]["name"].as_str().unwrap_or(""),
        },
        "songs": songs,
    });
    serde_json::to_string(&detail).map_err(|e| format!("序列化失败：{e}"))
}

/// 歌手全部歌曲（热门排序，可翻页）
#[command]
async fn netease_artist_songs(
    id: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌手ID无效".to_string())?;
    let limit = limit.unwrap_or(50).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let raw = ne_request(
        "http://music.163.com/api/v1/artist/songs",
        serde_json::json!({
            "id": id_num,
            "private_cloud": "true",
            "work_type": 1,
            "is_top": "false",
            "order": "hot",
            "limit": limit,
            "offset": offset,
        }),
    )
    .await?;
    let data = ne_parse_json(&raw, "歌手歌曲")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let songs: Vec<serde_json::Value> = data["songs"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_song)
        .collect();
    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 歌手全部专辑
#[command]
async fn netease_artist_albums(
    id: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌手ID无效".to_string())?;
    let limit = limit.unwrap_or(30).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/artist/albums/{}?limit={}&offset={}",
        id_num, limit, offset
    ))
    .await?;
    let data = ne_parse_json(&raw, "歌手专辑")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let albums: Vec<serde_json::Value> = data["hotAlbums"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_album_brief)
        .collect();
    serde_json::to_string(&albums).map_err(|e| format!("序列化失败：{e}"))
}

/// 相似歌手
#[command]
async fn netease_similar_artists(id: String) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌手ID无效".to_string())?;
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/discovery/simiArtist?artistid={}",
        id_num
    ))
    .await?;
    let data = ne_parse_json(&raw, "相似歌手")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let artists: Vec<serde_json::Value> = data["artists"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_artist_brief)
        .collect();
    serde_json::to_string(&artists).map_err(|e| format!("序列化失败：{e}"))
}

/// 歌手简介（分段文本）
#[command]
async fn netease_artist_desc(id: String) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌手ID无效".to_string())?;
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/artist/introduction?id={}",
        id_num
    ))
    .await?;
    let data = ne_parse_json(&raw, "歌手简介")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let introduction: Vec<serde_json::Value> = data["introduction"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|item| {
            serde_json::json!({
                "title": item["ti"].as_str().unwrap_or(""),
                "text": item["tx"].as_str().unwrap_or(""),
            })
        })
        .collect();
    serde_json::to_string(&serde_json::json!({
        "briefDesc": data["briefDesc"].as_str().unwrap_or(""),
        "introduction": introduction
    }))
    .map_err(|e| format!("序列化失败：{e}"))
}

/// 收藏/取消收藏歌手
#[command]
async fn netease_artist_subscribe(id: String, t: bool, cookie: String) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    id.parse::<i64>().map_err(|_| "歌手ID无效".to_string())?;
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/artist/sub",
        serde_json::json!({
            // 订阅类接口对字符串 id 兼容性最好
            "artistId": id,
            "artistIds": format!("[{}]", id),
            "t": if t { 1 } else { 2 },
        }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "歌手收藏")?;
    ne_check_code(&data, if t { "收藏歌手失败" } else { "取消收藏失败" })?;
    Ok(raw)
}

/// 收藏/取消收藏专辑
#[command]
async fn netease_album_subscribe(id: String, t: bool, cookie: String) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    id.parse::<i64>().map_err(|_| "专辑ID无效".to_string())?;
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/album/sub",
        serde_json::json!({ "id": id, "t": if t { 1 } else { 2 } }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "专辑收藏")?;
    ne_check_code(&data, if t { "收藏专辑失败" } else { "取消收藏失败" })?;
    Ok(raw)
}

/// 收藏/取消收藏 MV
#[command]
async fn netease_mv_subscribe(id: String, t: bool, cookie: String) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    id.parse::<i64>().map_err(|_| "MV ID无效".to_string())?;
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/mv/sub",
        serde_json::json!({ "id": id, "t": if t { 1 } else { 2 } }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "MV 收藏")?;
    ne_check_code(&data, if t { "收藏 MV 失败" } else { "取消收藏失败" })?;
    Ok(raw)
}

// ================= 扩展接口：歌单 =================

/// 歌单完整信息（不含曲目，曲目仍走 netease_api）
/// 传入 cookie 时走登录态，才能拿到准确的 subscribed 字段
#[command]
async fn netease_playlist_detail(
    id: String,
    cookie: Option<String>,
) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌单ID无效".to_string())?;
    let cookie = cookie.unwrap_or_default();
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    // 同一套 GET 方案：带 Cookie 时能拿到 subscribed，登录态失效再退回匿名
    let get_url = format!(
        "https://music.163.com/api/v6/playlist/detail?id={}&n=0&s=5&t={}",
        id_num, timestamp
    );
    let raw = if cookie.trim().is_empty() {
        ne_get_plain(&get_url).await?
    } else {
        let cookie_header = format!(
            "{}; os=pc; appver=2.9.7",
            cookie.trim().trim_end_matches(';')
        );
        ne_get_plain_ua(&get_url, Some(cookie_header.as_str()), MV_DESKTOP_UA).await?
    };
    let mut data = ne_parse_json(&raw, "歌单详情")?;
    if !data["playlist"].is_object() && !cookie.trim().is_empty() {
        let fallback = ne_get_plain(&get_url).await?;
        data = ne_parse_json(&fallback, "歌单详情")?;
    }
    let p = &data["playlist"];
    if !p.is_object() {
        return Err("无法获取歌单信息".to_string());
    }
    let detail = serde_json::json!({
        "id": p["id"].as_i64().unwrap_or(id_num),
        "name": p["name"].as_str().unwrap_or(""),
        "pic": p["coverImgUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "description": p["description"].as_str().unwrap_or(""),
        "tags": ne_string_list(&p["tags"]),
        "playCount": p["playCount"].as_i64().unwrap_or(0),
        "subscribedCount": p["subscribedCount"].as_i64().unwrap_or(0),
        "shareCount": p["shareCount"].as_i64().unwrap_or(0),
        "commentCount": p["commentCount"].as_i64().unwrap_or(0),
        "trackCount": p["trackCount"].as_i64().unwrap_or(0),
        "subscribed": p["subscribed"].as_bool().unwrap_or(false),
        "createTime": p["createTime"].as_i64().unwrap_or(0),
        "updateTime": p["updateTime"].as_i64().unwrap_or(0),
        "creator": {
            "id": p["creator"]["userId"].as_i64().unwrap_or(0),
            "name": p["creator"]["nickname"].as_str().unwrap_or(""),
            "pic": p["creator"]["avatarUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        },
    });
    serde_json::to_string(&detail).map_err(|e| format!("序列化失败：{e}"))
}

/// 收藏/取消收藏歌单
#[command]
async fn netease_playlist_subscribe(
    id: String,
    t: bool,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    id.parse::<i64>().map_err(|_| "歌单ID无效".to_string())?;
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/playlist/subscribe",
        // t: 1 收藏 / 2 取消（与网易云客户端一致）
        serde_json::json!({ "id": id, "t": if t { 1 } else { 2 } }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "歌单收藏")?;
    ne_check_code(&data, if t { "收藏歌单失败" } else { "取消收藏失败" })?;
    Ok(raw)
}

/// 歌单收藏者
#[command]
async fn netease_playlist_subscribers(
    id: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    let id_num: i64 = id.parse().map_err(|_| "歌单ID无效".to_string())?;
    let limit = limit.unwrap_or(40).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/playlist/subscribers?id={}&limit={}&offset={}",
        id_num, limit, offset
    ))
    .await?;
    let data = ne_parse_json(&raw, "歌单收藏者")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let users: Vec<serde_json::Value> = data["subscribers"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|u| {
            serde_json::json!({
                "id": u["userId"].as_i64().unwrap_or(0),
                "name": u["nickname"].as_str().unwrap_or(""),
                "pic": u["avatarUrl"].as_str().unwrap_or("").replace("http://", "https://"),
                "signature": u["signature"].as_str().unwrap_or(""),
            })
        })
        .collect();
    serde_json::to_string(&users).map_err(|e| format!("序列化失败：{e}"))
}

/// 歌单分类（全部语种/风格/场景/情感）
#[command]
async fn netease_playlist_catalogue() -> Result<String, String> {
    let raw = ne_get_plain("https://music.163.com/api/playlist/catalogue").await?;
    let data = ne_parse_json(&raw, "歌单分类")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let sub: Vec<serde_json::Value> = data["sub"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|item| {
            serde_json::json!({
                "name": item["name"].as_str().unwrap_or(""),
                "categories": ne_string_list(&item["categories"]),
            })
        })
        .collect();
    serde_json::to_string(&sub).map_err(|e| format!("序列化失败：{e}"))
}

/// 精品歌单
#[command]
async fn netease_playlist_highquality(
    cat: Option<String>,
    limit: Option<u32>,
    lasttime: Option<i64>,
) -> Result<String, String> {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    let cat = cat.unwrap_or_default();
    let limit = limit.unwrap_or(30).clamp(1, 100);
    let lasttime = lasttime.unwrap_or(0);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/playlist/highquality/list?cat={}&limit={}&lasttime={}",
        utf8_percent_encode(&cat, NON_ALPHANUMERIC),
        limit,
        lasttime
    ))
    .await?;
    let data = ne_parse_json(&raw, "精品歌单")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let playlists: Vec<serde_json::Value> = data["playlists"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_playlist_brief)
        .collect();
    serde_json::to_string(&serde_json::json!({
        "playlists": playlists,
        "more": data["more"].as_bool().unwrap_or(false),
        "lasttime": data["lasttime"].as_i64().unwrap_or(0),
    }))
    .map_err(|e| format!("序列化失败：{e}"))
}

/// 创建歌单
#[command]
async fn netease_playlist_create(
    name: String,
    privacy: Option<bool>,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let name = name.trim();
    if name.is_empty() {
        return Err("歌单名称不能为空".to_string());
    }
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/playlist/create",
        serde_json::json!({
            "name": name,
            "privacy": if privacy.unwrap_or(false) { 10 } else { 0 },
            "type": "NORMAL",
        }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "创建歌单")?;
    ne_check_code(&data, "创建歌单失败")?;
    let p = &data["playlist"];
    serde_json::to_string(&serde_json::json!({
        "id": p["id"].as_i64().unwrap_or(0),
        "name": p["name"].as_str().unwrap_or(name),
    }))
    .map_err(|e| format!("序列化失败：{e}"))
}

/// 更新歌单信息
#[command]
async fn netease_playlist_update(
    id: String,
    name: Option<String>,
    desc: Option<String>,
    tags: Option<String>,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let id_num: i64 = id.parse().map_err(|_| "歌单ID无效".to_string())?;
    let name = name.unwrap_or_default();
    if name.trim().is_empty() {
        return Err("歌单名称不能为空".to_string());
    }
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/playlist/update",
        serde_json::json!({
            "id": id_num,
            "name": name.trim(),
            "desc": desc.unwrap_or_default(),
            "tags": tags.unwrap_or_default(),
        }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "更新歌单")?;
    ne_check_code(&data, "更新歌单失败")?;
    Ok(raw)
}

/// 删除歌单
#[command]
async fn netease_playlist_delete(id: String, cookie: String) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let id_num: i64 = id.parse().map_err(|_| "歌单ID无效".to_string())?;
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/playlist/delete",
        serde_json::json!({ "pid": id_num }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "删除歌单")?;
    ne_check_code(&data, "删除歌单失败")?;
    Ok(raw)
}

/// 歌单曲目增删
#[command]
async fn netease_playlist_tracks(
    id: String,
    op: String,
    track_ids: Vec<i64>,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    if op != "add" && op != "del" {
        return Err("op 只能是 add 或 del".to_string());
    }
    if track_ids.is_empty() {
        return Err("请选择歌曲".to_string());
    }
    let id_num: i64 = id.parse().map_err(|_| "歌单ID无效".to_string())?;
    let track_ids_json =
        serde_json::to_string(&track_ids).map_err(|e| format!("序列化失败：{e}"))?;
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/playlist/manipulate/tracks",
        serde_json::json!({
            "op": op,
            "pid": id_num,
            "trackIds": track_ids_json,
            "imme": "true",
        }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "歌单曲目操作")?;
    ne_check_code(&data, "歌单曲目操作失败")?;
    Ok(raw)
}

/// 发布评论
#[command]
async fn netease_comment_post(
    thread_id: String,
    content: String,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let content = content.trim();
    if content.is_empty() {
        return Err("评论内容不能为空".to_string());
    }
    if thread_id.trim().is_empty() {
        return Err("缺少评论目标".to_string());
    }
    let raw = ne_request_with_cookie(
        &format!(
            "http://music.163.com/api/v1/resource/comments/{}",
            thread_id.trim()
        ),
        serde_json::json!({ "content": content, "threadId": thread_id.trim() }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "发布评论")?;
    ne_check_code(&data, "发布评论失败")?;
    Ok(raw)
}

/// 点赞/取消点赞评论
#[command]
async fn netease_comment_like(
    thread_id: String,
    comment_id: String,
    like: bool,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let action = if like { "like" } else { "unlike" };
    let raw = ne_request_with_cookie(
        &format!("http://music.163.com/api/v1/comment/{}", action),
        serde_json::json!({ "threadId": thread_id, "commentId": comment_id }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "评论点赞")?;
    ne_check_code(&data, if like { "点赞失败" } else { "取消点赞失败" })?;
    Ok(raw)
}

// ================= 扩展接口：用户 =================

/// 用户听歌排行（kind: 0 全部 / 1 最近一周）
#[command]
async fn netease_play_record(
    uid: String,
    kind: Option<u32>,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let uid_num: i64 = uid.parse().map_err(|_| "用户ID无效".to_string())?;
    let kind = kind.unwrap_or(1);
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/v1/play/record",
        serde_json::json!({ "uid": uid_num, "type": if kind == 0 { 0 } else { 1 } }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "听歌排行")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list = if kind == 0 {
        data["allData"].as_array().unwrap_or(&empty)
    } else {
        data["weekData"].as_array().unwrap_or(&empty)
    };
    let songs: Vec<serde_json::Value> = list
        .iter()
        .map(|item| {
            let mut song = ne_format_song(&item["song"]);
            if let Some(obj) = song.as_object_mut() {
                obj.insert(
                    "playCount".to_string(),
                    serde_json::json!(item["playCount"].as_i64().unwrap_or(0)),
                );
                obj.insert(
                    "score".to_string(),
                    serde_json::json!(item["score"].as_i64().unwrap_or(0)),
                );
            }
            song
        })
        .collect();
    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 音乐云盘歌曲
#[command]
async fn netease_cloud_songs(
    limit: Option<u32>,
    offset: Option<u32>,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let limit = limit.unwrap_or(50).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/v1/cloud/get",
        serde_json::json!({ "limit": limit, "offset": offset }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "云盘歌曲")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list = data["data"].as_array().unwrap_or(&empty);
    let songs: Vec<serde_json::Value> = list
        .iter()
        .map(|item| {
            if item["simpleSong"].is_object() {
                ne_format_song(&item["simpleSong"])
            } else {
                let song_id = item["songId"].as_i64().unwrap_or(0);
                serde_json::json!({
                    "name": item["songName"].as_str().unwrap_or(""),
                    "artist": item["artist"].as_str().unwrap_or(""),
                    "album": item["album"].as_str().unwrap_or(""),
                    "url": format!("netease-url:{}", song_id),
                    "pic": "",
                    "lrc": format!("netease-lrc:{}", song_id),
                    "dt": 0,
                    "duration": 0.0,
                })
            }
        })
        .collect();
    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 用户基本信息
#[command]
async fn netease_user_info(uid: String, cookie: Option<String>) -> Result<String, String> {
    let uid_num: i64 = uid.parse().map_err(|_| "用户ID无效".to_string())?;
    let cookie = cookie.unwrap_or_default();
    let cookie_arg = if cookie.is_empty() {
        None
    } else {
        Some(cookie.as_str())
    };
    let raw = ne_get_plain_ua(
        &format!("https://music.163.com/api/v1/user/detail/{}", uid_num),
        cookie_arg,
        MV_DESKTOP_UA,
    )
    .await?;
    let data = ne_parse_json(&raw, "用户信息")?;
    let p = if data["profile"].is_object() {
        &data["profile"]
    } else {
        &data
    };
    serde_json::to_string(&serde_json::json!({
        "id": p["userId"].as_i64().unwrap_or(uid_num),
        "name": p["nickname"].as_str().unwrap_or(""),
        "pic": p["avatarUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "background": p["backgroundUrl"].as_str().unwrap_or("").replace("http://", "https://"),
        "signature": p["signature"].as_str().unwrap_or(""),
        "follows": p["follows"].as_i64().unwrap_or(0),
        "followeds": p["followeds"].as_i64().unwrap_or(0),
        "playlistCount": p["playlistCount"].as_i64().unwrap_or(0),
        "listenSongs": p["listenSongs"].as_i64().unwrap_or(0),
        "createTime": p["createTime"].as_i64().unwrap_or(0),
        "city": p["city"].as_i64().unwrap_or(0),
        "vipType": p["vipType"].as_i64().unwrap_or(0),
    }))
    .map_err(|e| format!("序列化失败：{e}"))
}

/// 任意用户的歌单
#[command]
async fn netease_user_playlists_of(
    uid: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    let uid_num: i64 = uid.parse().map_err(|_| "用户ID无效".to_string())?;
    let limit = limit.unwrap_or(50).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/user/playlist?uid={}&limit={}&offset={}",
        uid_num, limit, offset
    ))
    .await?;
    let data = ne_parse_json(&raw, "用户歌单")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let playlists: Vec<serde_json::Value> = data["playlist"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_playlist_brief)
        .collect();
    serde_json::to_string(&playlists).map_err(|e| format!("序列化失败：{e}"))
}

/// 用户关注列表
#[command]
async fn netease_user_follows(
    uid: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    let uid_num: i64 = uid.parse().map_err(|_| "用户ID无效".to_string())?;
    let limit = limit.unwrap_or(50).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/user/getfollows/{}?limit={}&offset={}&order=true",
        uid_num, limit, offset
    ))
    .await?;
    let data = ne_parse_json(&raw, "关注列表")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list = if let Some(arr) = data["follow"].as_array() {
        arr
    } else if let Some(arr) = data["data"].as_array() {
        arr
    } else {
        &empty
    };
    let users: Vec<serde_json::Value> = list.iter().map(ne_format_artist_brief).collect();
    serde_json::to_string(&users).map_err(|e| format!("序列化失败：{e}"))
}

/// 用户粉丝列表（需要登录 Cookie）
#[command]
async fn netease_user_followeds(
    uid: String,
    limit: Option<u32>,
    offset: Option<u32>,
    cookie: String,
) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let uid_num: i64 = uid.parse().map_err(|_| "用户ID无效".to_string())?;
    let limit = limit.unwrap_or(50).clamp(1, 100);
    let offset = offset.unwrap_or(0);
    let raw = ne_get_plain_ua(
        &format!(
            "https://music.163.com/api/user/getfolloweds?userId={}&limit={}&offset={}",
            uid_num, limit, offset
        ),
        Some(cookie.as_str()),
        MV_DESKTOP_UA,
    )
    .await?;
    let data = ne_parse_json(&raw, "粉丝列表")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list = if let Some(arr) = data["followeds"].as_array() {
        arr
    } else if let Some(arr) = data["data"].as_array() {
        arr
    } else {
        &empty
    };
    let users: Vec<serde_json::Value> = list.iter().map(ne_format_artist_brief).collect();
    serde_json::to_string(&users).map_err(|e| format!("序列化失败：{e}"))
}

/// 关注/取消关注用户
#[command]
async fn netease_user_follow(uid: String, t: bool, cookie: String) -> Result<String, String> {
    ne_ensure_cookie(&cookie)?;
    let uid_num: i64 = uid.parse().map_err(|_| "用户ID无效".to_string())?;
    let raw = ne_request_with_cookie(
        "http://music.163.com/api/user/follow",
        serde_json::json!({ "id": uid_num, "t": if t { 1 } else { 0 } }),
        &cookie,
    )
    .await?;
    let data = ne_parse_json(&raw, "关注用户")?;
    ne_check_code(&data, if t { "关注失败" } else { "取消关注失败" })?;
    Ok(raw)
}

// ================= 扩展接口：搜索 / 发现 =================

/// 热搜榜
#[command]
async fn netease_search_hot() -> Result<String, String> {
    let raw = ne_get_plain("https://music.163.com/api/hotsearchlist/get").await?;
    let data = ne_parse_json(&raw, "热搜榜")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list = if let Some(arr) = data["data"].as_array() {
        arr
    } else if let Some(arr) = data["result"]["hots"].as_array() {
        arr
    } else {
        &empty
    };
    let words: Vec<serde_json::Value> = list
        .iter()
        .map(|item| {
            serde_json::json!({
                "word": item["searchWord"].as_str()
                    .or_else(|| item["first"].as_str())
                    .unwrap_or(""),
                "score": item["score"].as_i64().unwrap_or(0),
                "content": item["content"].as_str().unwrap_or(""),
            })
        })
        .collect();
    serde_json::to_string(&words).map_err(|e| format!("序列化失败：{e}"))
}

/// 搜索联想
#[command]
async fn netease_search_suggest(keyword: String) -> Result<String, String> {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    let keyword = keyword.trim();
    if keyword.is_empty() {
        return Ok("{}".to_string());
    }
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/search/suggest/web?csrf_token=&s={}",
        utf8_percent_encode(keyword, NON_ALPHANUMERIC)
    ))
    .await?;
    let data = ne_parse_json(&raw, "搜索联想")?;
    let result = &data["result"];
    let empty: Vec<serde_json::Value> = Vec::new();

    let songs: Vec<serde_json::Value> = result["songs"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|s| {
            let artists: Vec<String> = s["artists"]
                .as_array()
                .unwrap_or(&empty)
                .iter()
                .filter_map(|a| a["name"].as_str().map(|v| v.to_string()))
                .collect();
            serde_json::json!({
                "id": s["id"].as_i64().unwrap_or(0),
                "name": s["name"].as_str().unwrap_or(""),
                "artist": artists.join("/"),
                "album": s["album"]["name"].as_str().unwrap_or(""),
            })
        })
        .collect();
    let artists: Vec<serde_json::Value> = result["artists"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_artist_brief)
        .collect();
    let albums: Vec<serde_json::Value> = result["albums"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_album_brief)
        .collect();
    let playlists: Vec<serde_json::Value> = result["playlists"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(ne_format_playlist_brief)
        .collect();

    serde_json::to_string(&serde_json::json!({
        "songs": songs,
        "artists": artists,
        "albums": albums,
        "playlists": playlists
    }))
    .map_err(|e| format!("序列化失败：{e}"))
}

/// 新歌速递
#[command]
async fn netease_new_songs(limit: Option<u32>) -> Result<String, String> {
    let limit = limit.unwrap_or(20).clamp(1, 50);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/personalized/newsong?limit={}",
        limit
    ))
    .await?;
    let data = ne_parse_json(&raw, "新歌速递")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let songs: Vec<serde_json::Value> = data["result"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|item| {
            if item["song"].is_object() {
                ne_format_song(&item["song"])
            } else {
                ne_format_song(item)
            }
        })
        .collect();
    serde_json::to_string(&songs).map_err(|e| format!("序列化失败：{e}"))
}

/// 推荐 MV
#[command]
async fn netease_personalized_mv(limit: Option<u32>) -> Result<String, String> {
    let limit = limit.unwrap_or(20).clamp(1, 50);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/personalized/mv?limit={}",
        limit
    ))
    .await?;
    let data = ne_parse_json(&raw, "推荐 MV")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list: Vec<serde_json::Value> = data["result"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|m| {
            serde_json::json!({
                "id": m["id"].as_i64().unwrap_or(0),
                "name": m["name"].as_str().unwrap_or(""),
                "pic": m["cover"].as_str()
                    .or_else(|| m["picUrl"].as_str())
                    .unwrap_or("").replace("http://", "https://"),
                "artistId": m["artistId"].as_i64().unwrap_or(0),
                "artist": m["artistName"].as_str().unwrap_or(""),
                "playCount": m["playCount"].as_i64().unwrap_or(0),
                "duration": m["duration"].as_i64().unwrap_or(0),
                "subed": m["subed"].as_bool().unwrap_or(false),
            })
        })
        .collect();
    serde_json::to_string(&list).map_err(|e| format!("序列化失败：{e}"))
}

/// 独家放送
#[command]
async fn netease_private_content(limit: Option<u32>) -> Result<String, String> {
    let limit = limit.unwrap_or(12).clamp(1, 50);
    let raw = ne_get_plain(&format!(
        "https://music.163.com/api/personalized/privatecontent/list?limit={}",
        limit
    ))
    .await?;
    let data = ne_parse_json(&raw, "独家放送")?;
    let empty: Vec<serde_json::Value> = Vec::new();
    let list: Vec<serde_json::Value> = data["result"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|item| {
            serde_json::json!({
                "id": item["id"].as_i64().unwrap_or(0),
                "name": item["name"].as_str().unwrap_or(""),
                "pic": item["picUrl"].as_str().unwrap_or("").replace("http://", "https://"),
                "artist": item["artistName"].as_str().unwrap_or(""),
                "duration": item["duration"].as_i64().unwrap_or(0),
                "url": item["url"].as_str().unwrap_or(""),
            })
        })
        .collect();
    serde_json::to_string(&list).map_err(|e| format!("序列化失败：{e}"))
}

fn qishui_device_id() -> &'static str {
    use rand::Rng;
    static DEVICE_ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    DEVICE_ID.get_or_init(|| {
        let mut rng = rand::thread_rng();
        let value = 1_000_000_000_000_000_000_u64
            + rng.gen_range(0..8_999_999_999_999_999_999_u64);
        value.to_string()
    })
}

fn qishui_common_params() -> Vec<(String, String)> {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    vec![
        ("aid".into(), "765213".into()),
        ("app_id".into(), "765213".into()),
        ("app_name".into(), "byte_autoservice_lite".into()),
        ("version_code".into(), "100010".into()),
        ("version_name".into(), "1.0.10".into()),
        ("channel".into(), "bydSong".into()),
        ("device_id".into(), qishui_device_id().to_string()),
        ("did".into(), qishui_device_id().to_string()),
        ("iid".into(), qishui_device_id().to_string()),
        ("vehicle_id".into(), format!("qishui-{}", qishui_device_id())),
        ("device_platform".into(), "android".into()),
        ("device_brand".into(), "BYD".into()),
        ("device_type".into(), "BYD".into()),
        ("vehicle_type".into(), "BYD".into()),
        ("resolution".into(), "1920x1080".into()),
        ("os_version".into(), "13".into()),
        ("ac".into(), "wifi".into()),
        ("caller_name".into(), "luna_open_sdk".into()),
        ("sdk_version_code".into(), "100000100".into()),
        ("sdk_version_name".into(), "0.0.1".into()),
        ("_timestamp".into(), std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs().to_string()).unwrap_or_default()),
        ("_nonce".into(), rng.gen::<u16>().to_string()),
    ]
}

async fn qishui_client_token(client: &reqwest::Client) -> Result<String, String> {
    let url = reqwest::Url::parse_with_params(
        "https://open.qishui.com/api/luna/v1/platform/client/token/get/",
        qishui_common_params().into_iter().map(|(k, v)| (k, v)),
    ).map_err(|e| format!("汽水参数错误：{e}"))?;
    let response = client.get(url)
        .header("user-agent", "LunaOpenSDK/1.0.10")
        .send().await.map_err(|e| format!("汽水令牌请求失败：{e}"))?;
    let data: serde_json::Value = response.json().await.map_err(|e| format!("汽水令牌解析失败：{e}"))?;
    data["client_token"].as_str().filter(|v| !v.is_empty())
        .or_else(|| data["data"]["client_token"].as_str().filter(|v| !v.is_empty()))
        .map(|v| v.to_string())
        .ok_or_else(|| "汽水令牌为空".to_string())
}

async fn qishui_platform_post(
    client: &reqwest::Client,
    path: &str,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let token = qishui_client_token(client).await?;
    let url = reqwest::Url::parse_with_params(
        &format!("https://open.douyin.com/api/luna/v1/platform{}", path),
        qishui_common_params().into_iter().map(|(k, v)| (k, v)),
    ).map_err(|e| format!("汽水参数错误：{e}"))?;
    let mut payload = body;
    payload["common_params"] = serde_json::json!({});
    let response = client.post(url)
        .header("user-agent", "LunaOpenSDK/1.0.10")
        .header("access-token", token)
        .header("content-type", "application/json")
        .json(&payload)
        .send().await.map_err(|e| format!("汽水请求失败：{e}"))?;
    if !response.status().is_success() {
        return Err(format!("汽水请求失败：HTTP {}", response.status()));
    }
    let data: serde_json::Value = response.json().await.map_err(|e| format!("汽水响应解析失败：{e}"))?;
    let error_code = data["err_no"].as_i64()
        .or_else(|| data["error_code"].as_i64())
        .or_else(|| data["data"]["error_code"].as_i64())
        .unwrap_or(0);
    if error_code != 0 {
        return Err(format!("汽水拒绝请求：{}", error_code));
    }
    data["data"].as_object()
        .map(|_| data["data"].clone())
        .or_else(|| data.as_object().map(|_| data.clone()))
        .ok_or_else(|| "汽水响应数据为空".to_string())
}

fn qishui_track(raw: &serde_json::Value) -> Option<serde_json::Value> {
    let track = raw["track_entity"].as_object().map(|_| &raw["track_entity"])
        .or_else(|| raw["entity"]["media"]["track_entity"].as_object().map(|_| &raw["entity"]["media"]["track_entity"]))
        .or_else(|| raw["entity"]["track"].as_object().map(|_| &raw["entity"]["track"]))
        .or_else(|| raw["track"].as_object().map(|_| &raw["track"]))
        .unwrap_or(raw);
    let base = &track["base_info"];
    let id = base["id"].as_str()
        .map(|v| v.to_string())
        .or_else(|| base["id"].as_u64().map(|v| v.to_string()))
        .or_else(|| track["id"].as_str().map(|v| v.to_string()))
        .or_else(|| track["id"].as_u64().map(|v| v.to_string()))
        .unwrap_or_default();
    if id.is_empty() {
        return None;
    }
    let name = base["name"].as_str().unwrap_or("未知歌曲");
    let duration_ms = base["duration_ms"].as_i64().unwrap_or(0);
    let artist = track["related_info"]["artist_links"].as_array()
        .map(|items| items.iter().filter_map(|a| a["name"].as_str()).collect::<Vec<_>>().join("/"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "汽水音乐".to_string());
    let pic = qishui_cover(track);
    Some(serde_json::json!({
        "id": id,
        "name": name,
        "artist": artist,
        "duration": (duration_ms as f64 / 1000.0).round() as i64,
        "pic": pic,
        "url": format!("qishui-url:{id}"),
        "lrc": format!("qishui-lrc:{id}")
    }))
}

fn qishui_cover(track: &serde_json::Value) -> String {
    let raw = &track["display_info"]["cover_url"];
    if let Some(url) = raw.as_str() {
        return url.replace("http://", "https://");
    }
    let urls = raw["urls"].as_array();
    let url = urls
        .and_then(|items| items.iter().filter_map(|v| v.as_str()).find(|v| v.starts_with("https://")))
        .unwrap_or("");
    let uri = raw["uri"].as_str().unwrap_or("");
    let template_prefix = raw["template_prefix"].as_str().unwrap_or("");
    if !url.is_empty() && !uri.is_empty() && url.ends_with('/') {
        let suffix = if template_prefix.is_empty() {
            uri.to_string()
        } else {
            format!("{uri}~{template_prefix}-image.image")
        };
        return format!("{url}{suffix}");
    }
    if !url.is_empty() {
        url.replace("http://", "https://")
    } else {
        "".to_string()
    }
}

#[command]
async fn qishui_proxy_image(url: String) -> Result<String, String> {
    if url.is_empty() {
        return Ok(String::new());
    }
    let parsed = reqwest::Url::parse(&url).map_err(|_| "汽水封面地址无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("汽水封面必须使用 HTTPS".to_string());
    }
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    let allowed = [
        "byteimg.com", "douyincdn.com", "douyinpic.com", "douyinstatic.com", "pstatp.com",
        "bytedance.com", "zijieapi.com", "bytefcdn.com", "bytecdn.cn", "byteicdn.com",
        "ibytedtos.com", "volcvideo.com", "volccdn.com", "volces.com", "volcengineapi.com",
    ];
    if !allowed.iter().any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}"))) {
        return Err("汽水封面域名不受信任".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("LunaOpenSDK/1.0.10")
        .build()
        .map_err(|e| format!("创建汽水封面客户端失败：{e}"))?;
    let mut response = client
        .get(&url)
        .header("Referer", "https://music.douyin.com/")
        .send()
        .await
        .map_err(|e| format!("汽水封面请求失败：{e}"))?;
    if !response.status().is_success() {
        response = client
            .get(&url)
            .header("Referer", "https://www.douyin.com/")
            .send()
            .await
            .map_err(|e| format!("汽水封面重试失败：{e}"))?;
    }
    if !response.status().is_success() {
        return Err(format!("汽水封面请求失败：HTTP {}", response.status()));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .split(';')
        .next()
        .unwrap_or("image/jpeg")
        .to_string();
    let bytes = response.bytes().await.map_err(|e| format!("读取汽水封面失败：{e}"))?;
    use base64::{engine::general_purpose, Engine as _};
    Ok(format!("data:{content_type};base64,{}", general_purpose::STANDARD.encode(bytes)))
}

#[command]
async fn qishui_search(keyword: String, limit: Option<u32>, offset: Option<u32>) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| format!("创建汽水客户端失败：{e}"))?;
    let cursor = offset.unwrap_or(0);
    let search_id = format!("{:032x}", rand::random::<u128>());
    let data = qishui_platform_post(&client, "/search/", serde_json::json!({
        "q": keyword,
        "cursor": cursor.to_string(),
        "search_id": search_id,
        "from_search_id": search_id,
        "search_method": "input",
        "search_type": "track",
        "search_scene": "normal",
        "scene_name": "search",
        "ab_param": "",
        "last_viewed_media": {}
    })).await?;
    let mut songs = Vec::new();
    if let Some(groups) = data["result_groups"].as_array() {
        for group in groups {
            if let Some(items) = group["data"].as_array() {
                for item in items {
                    let candidate = item["entity"]["track"].clone();
                    let candidate = if candidate.is_null() { item["track_entity"].clone() } else { candidate };
                    let candidate = if candidate.is_null() { item["track"].clone() } else { candidate };
                    let candidate = if candidate.is_null() { item.clone() } else { candidate };
                    if let Some(song) = qishui_track(&candidate) {
                        songs.push(song);
                    }
                }
            }
        }
    }
    songs.truncate(limit.unwrap_or(20) as usize);
    serde_json::to_string(&songs).map_err(|e| format!("序列化汽水搜索失败：{e}"))
}

async fn qishui_track_detail_raw(id: &str) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| format!("创建汽水客户端失败：{e}"))?;
    let data = qishui_platform_post(&client, "/media/mget/", serde_json::json!({
        "media_list": [{"id": id, "type": "track"}],
        "card_context": {}
    })).await?;
    for media in data["media_list"].as_array().unwrap_or(&Vec::new()) {
        let track = media["track_entity"].as_object()
            .map(|_| &media["track_entity"])
            .or_else(|| media["media"]["track_entity"].as_object().map(|_| &media["media"]["track_entity"]));
        if let Some(track) = track {
            return Ok(track.clone());
        }
    }
    Err("汽水音乐未找到该歌曲".to_string())
}

#[command]
async fn qishui_song_detail(id: String) -> Result<String, String> {
    let track = qishui_track_detail_raw(&id).await?;
    let song = qishui_track(&track).ok_or_else(|| "汽水歌曲详情解析失败".to_string())?;
    serde_json::to_string(&song).map_err(|e| format!("序列化汽水歌曲失败：{e}"))
}

#[command]
async fn qishui_lrc_detail(id: String) -> Result<String, String> {
    let track = qishui_track_detail_raw(&id).await?;
    let info = &track["display_info"]["lyric_info"];
    let entity = &info["lyric_entity"];
    let content = entity["content"].as_str().unwrap_or("").replace('\0', "");
    let lyric_type = entity["type"].as_str().unwrap_or("lrc");
    let mut translations = serde_json::Value::Null;
    if let Some(lang) = info["lang_translations"].as_object() {
        translations = lang.get("zh-CN")
            .or_else(|| lang.get("ZH-HANS-CN"))
            .or_else(|| lang.values().next())
            .cloned()
            .unwrap_or(serde_json::Value::Null);
    }
    let translation = translations["content"].as_str().unwrap_or("");
    serde_json::to_string(&serde_json::json!({
        "lrc": content,
        "klyric": if lyric_type == "krc" { content.clone() } else { String::new() },
        "tlyric": translation,
        "pure": content.trim().is_empty()
    })).map_err(|e| format!("序列化汽水歌词失败：{e}"))
}

fn qishui_trusted_media_url(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw).ok()?;
    if url.scheme() != "https" || url.username() != "" || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?.to_lowercase();
    let allowed = [
        "365yg.com", "douyinvod.com", "douyinscdn.com", "bytefcdn.com", "bytecdn.cn", "byteicdn.com",
        "ibytedtos.com", "pstatp.com", "snssdk.com", "bytedance.com", "bytetos.com", "volcvideo.com",
        "volccdn.com", "volces.com", "volcengineapi.com", "douyin.com", "qishui.com", "zijieapi.com", "zjcdn.com",
    ];
    if allowed.iter().any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}"))) {
        Some(url.to_string())
    } else {
        None
    }
}

/// 汽水播放信息里是否处于加密状态。
/// 注意：PlayAuth 经常是空字符串，不能只判断字段是否为字符串。
fn qishui_item_encrypted(item: &serde_json::Value) -> bool {
    let flag = item["Encrypt"].as_i64().map(|v| v != 0).unwrap_or(false)
        || item["encrypt_info"]["encrypt"].as_bool().unwrap_or(false)
        || item["encrypt_info"]["encrypt"]
            .as_str()
            .map(|v| v == "true" || v == "1")
            .unwrap_or(false);
    let play_auth = item["PlayAuth"].as_str().unwrap_or("");
    flag || !play_auth.is_empty()
}

#[command]
async fn qishui_audio_url(id: String) -> Result<String, String> {
    let track = qishui_track_detail_raw(&id).await?;
    let player = &track["player_info"];
    let full = &player["full"]["video_model_info"];
    let preview = &player["preview"]["video_model_info"];
    // 可靠回退：优先从 url_player_info 的 PlayInfoList 取得明文 MainPlayUrl。
    for info in [full, preview] {
        if let Some(play_info_url) = info["url_player_info"].as_str().and_then(qishui_trusted_media_url) {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .user_agent("LunaOpenSDK/1.0.10")
                .build()
                .map_err(|e| format!("创建汽水播放信息客户端失败：{e}"))?;
            if let Ok(response) = client
                .get(&play_info_url)
                .header("Referer", "https://music.douyin.com/")
                .header("Accept", "application/json")
                .send()
                .await
            {
                if let Ok(data) = response.json::<serde_json::Value>().await {
                    let list = data["Result"]["Data"]["PlayInfoList"].as_array()
                        .or_else(|| data["data"]["PlayInfoList"].as_array())
                        .or_else(|| data["PlayInfoList"].as_array());
                    if let Some(list) = list {
                        let mut fallback: Vec<(String, i64)> = Vec::new();
                        for item in list {
                            if qishui_item_encrypted(item) {
                                continue;
                            }
                            if let Some(url) = item["MainPlayUrl"].as_str().and_then(qishui_trusted_media_url) {
                                fallback.push((
                                    url,
                                    item["Bitrate"].as_i64().unwrap_or(0),
                                ));
                            }
                        }
                        fallback.sort_by(|a, b| b.1.cmp(&a.1));
                        if let Some((url, _)) = fallback.first() {
                            return serde_json::to_string(&serde_json::json!({
                                "url": url,
                                "preview": false
                            }))
                            .map_err(|e| format!("序列化汽水播放地址失败：{e}"));
                        }
                    }
                }
            }
        }
    }
    let mut candidates: Vec<(String, i32, i64)> = Vec::new();
    for info in [full, preview] {
        let model_value = &info["video_model"];
        let model = if let Some(raw) = model_value.as_str() {
            serde_json::from_str::<serde_json::Value>(raw).ok()
        } else {
            model_value.as_object().map(|_| model_value.clone())
        };
        if let Some(model) = model {
            if let Some(list) = model["video_list"].as_array() {
                for item in list {
                    if qishui_item_encrypted(item) {
                        continue;
                    }
                    let raw_url = item["main_url"].as_str()
                        .or_else(|| item["MainPlayUrl"].as_str())
                        .or_else(|| item["url_player_info"].as_str());
                    if let Some(url) = raw_url.and_then(qishui_trusted_media_url) {
                        let quality = item["video_meta"]["quality"].as_str()
                            .or_else(|| item["Quality"].as_str())
                            .unwrap_or("standard");
                        let rank = match quality {
                            "hi_res" | "highest" => 3,
                            "lossless" => 2,
                            "higher" => 1,
                            _ => 0,
                        };
                        let bitrate = item["video_meta"]["bitrate"].as_i64()
                            .or_else(|| item["Bitrate"].as_i64())
                            .unwrap_or(0);
                        candidates.push((url, rank, bitrate));
                    }
                }
            }
        }
    }

    // 兼容分支：部分汽水资源只通过 url_player_info 返回 PlayInfoList
    for info in [full, preview] {
        if let Some(play_info_url) = info["url_player_info"].as_str().and_then(qishui_trusted_media_url) {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .user_agent("LunaOpenSDK/1.0.10")
                .build()
                .map_err(|e| format!("创建汽水播放信息客户端失败：{e}"))?;
            if let Ok(response) = client.get(&play_info_url)
                .header("Referer", "https://music.douyin.com/")
                .send().await
            {
                if let Ok(data) = response.json::<serde_json::Value>().await {
                    let list = data["Result"]["Data"]["PlayInfoList"].as_array()
                        .or_else(|| data["data"]["PlayInfoList"].as_array())
                        .or_else(|| data["PlayInfoList"].as_array());
                    if let Some(list) = list {
                        for item in list {
                            if qishui_item_encrypted(item) {
                                continue;
                            }
                            if let Some(url) = item["MainPlayUrl"].as_str().and_then(qishui_trusted_media_url) {
                                candidates.push((url, 1, item["Bitrate"].as_i64().unwrap_or(0)));
                            }
                        }
                    }
                }
            }
        }
    }
    candidates.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)));
    let url = candidates.first().map(|item| item.0.clone())
        .ok_or_else(|| "汽水音乐未提供可播放的明文音频".to_string())?;
    serde_json::to_string(&serde_json::json!({ "url": url, "preview": false }))
        .map_err(|e| format!("序列化汽水播放地址失败：{e}"))
}

/// 搜索歌曲
#[command]
async fn netease_search(
    keyword: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    ne_search(&keyword, limit.unwrap_or(20), offset.unwrap_or(0)).await
}

/// 推荐歌单
async fn ne_recommend_playlists(cookie: &str) -> Result<String, String> {
    let body = serde_json::json!({
        "limit": 30,
        "total": true,
        "n": 1000
    });

    let url = "http://music.163.com/api/personalized/playlist";
    let raw = if cookie.is_empty() {
        ne_request(url, body).await?
    } else {
        // 带 Cookie 的请求
        let body_str = serde_json::to_string(&body).map_err(|e| format!("JSON序列化失败：{e}"))?;
        let (params, enc_sec_key) = ne_encrypt(&body_str);
        let weapi_url = url.replace("http://", "https://").replace("/api/", "/weapi/");
        let client = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 CloudMusic/0.1.1 NeteaseMusic/8.2.30")
            .build()
            .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;
        let response = client
            .post(&weapi_url)
            .header("Referer", "https://music.163.com/")
            .header("Cookie", cookie)
            .form(&[
                ("params", params.as_str()),
                ("encSecKey", enc_sec_key.as_str()),
            ])
            .send()
            .await
            .map_err(|e| format!("网易云请求失败：{e}"))?;
        response.text().await.map_err(|e| format!("读取响应失败：{e}"))?
    };

    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析推荐歌单JSON失败：{e}"))?;

    let result = data["result"]
        .as_array()
        .ok_or("无法获取推荐歌单")?;

    let playlists: Vec<serde_json::Value> = result
        .iter()
        .map(|p| {
            let pic = p["picUrl"].as_str().unwrap_or("").replace("http://", "https://");
            let cover_img_id = p["coverImgId"].as_i64().unwrap_or(0);
            let pic_final = if pic.is_empty() && cover_img_id > 0 {
                format!("https://p3.music.126.net/0000000000000000.1099511636740126.jpg?param=200y200")
            } else {
                pic
            };
            serde_json::json!({
                "id": p["id"].as_i64().unwrap_or(0),
                "name": p["name"].as_str().unwrap_or(""),
                "cover": pic_final,
                "playCount": p["playCount"].as_i64().unwrap_or(0),
                "trackCount": p["trackCount"].as_i64().unwrap_or(0),
                "copywriter": p["copywriter"].as_str().unwrap_or(""),
                "type": p["type"].as_i64().unwrap_or(0)
            })
        })
        .collect();

    serde_json::to_string(&playlists).map_err(|e| format!("序列化失败：{e}"))
}

/// 所有榜单
async fn ne_toplist() -> Result<String, String> {
    let body = serde_json::json!({
        "showDetail": true
    });

    let raw = ne_request("http://music.163.com/api/toplist", body).await?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析榜单JSON失败：{e}"))?;

    let list = data["list"]
        .as_array()
        .ok_or("无法获取榜单列表")?;

    let playlists: Vec<serde_json::Value> = list
        .iter()
        .map(|p| {
            let pic = p["coverImgUrl"].as_str().unwrap_or("").replace("http://", "https://");
            // 前三首歌曲名
            let tracks: Vec<String> = p["tracks"]
                .as_array()
                .unwrap_or(&Vec::new())
                .iter()
                .map(|t| {
                    let name = t["first"].as_str().unwrap_or("");
                    let artist = t["second"].as_str().unwrap_or("");
                    if artist.is_empty() { name.to_string() } else { format!("{} - {}", name, artist) }
                })
                .collect();
            serde_json::json!({
                "id": p["id"].as_i64().unwrap_or(0),
                "name": p["name"].as_str().unwrap_or(""),
                "cover": pic,
                "playCount": p["playCount"].as_i64().unwrap_or(0),
                "trackCount": p["trackCount"].as_i64().unwrap_or(0),
                "updateFrequency": p["updateFrequency"].as_str().unwrap_or(""),
                "description": p["description"].as_str().unwrap_or(""),
                "topTracks": tracks
            })
        })
        .collect();

    serde_json::to_string(&playlists).map_err(|e| format!("序列化失败：{e}"))
}

/// 推荐歌单（登录后）
#[command]
async fn netease_recommend(cookie: Option<String>) -> Result<String, String> {
    ne_recommend_playlists(cookie.unwrap_or_default().as_str()).await
}

/// 榜单歌单
#[command]
async fn netease_toplist() -> Result<String, String> {
    ne_toplist().await
}

/// 搜索歌单：一次搜索同时返回歌单结果（供搜索页「歌单」标签使用）
#[command]
async fn netease_search_playlists(
    keyword: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    let data = ne_cloud_search(
        &keyword,
        1000,
        limit.unwrap_or(24).clamp(1, 50),
        offset.unwrap_or(0),
    )
    .await?;

    let list = data["result"]["playlists"]
        .as_array()
        .cloned()
        .unwrap_or_default();

    let result: Vec<serde_json::Value> = list
        .iter()
        .map(|p| {
            serde_json::json!({
                "id": p["id"].as_i64().unwrap_or(0),
                "name": p["name"].as_str().unwrap_or(""),
                "cover": p["coverImgUrl"].as_str().unwrap_or("").replace("http://", "https://"),
                "trackCount": p["trackCount"].as_i64().unwrap_or(0),
                "playCount": p["playCount"].as_i64().unwrap_or(0),
                "creator": p["creator"]["nickname"].as_str().unwrap_or("")
            })
        })
        .collect();

    serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"))
}

/// 搜索 MV：视频页暂未实现，这里只返回卡片展示需要的信息
#[command]
async fn netease_search_mvs(
    keyword: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<String, String> {
    let data = ne_cloud_search(
        &keyword,
        1004,
        limit.unwrap_or(24).clamp(1, 50),
        offset.unwrap_or(0),
    )
    .await?;

    let list = data["result"]["mvs"]
        .as_array()
        .cloned()
        .unwrap_or_default();

    let result: Vec<serde_json::Value> = list
        .iter()
        .map(|m| {
            serde_json::json!({
                "id": m["id"].as_i64().unwrap_or(0),
                "name": m["name"].as_str().unwrap_or(""),
                "cover": m["cover"].as_str().unwrap_or("").replace("http://", "https://"),
                "artist": m["artistName"].as_str().unwrap_or(""),
                "duration": m["duration"].as_i64().unwrap_or(0),
                "playCount": m["playCount"].as_i64().unwrap_or(0)
            })
        })
        .collect();

    serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取 MV 详情（标题、封面、歌手、时长、简介等）
#[command]
async fn netease_mv_detail(id: String) -> Result<String, String> {
    let url = format!("https://music.163.com/api/mv/detail?id={}", id);
    let raw = ne_get_plain_ua(&url, None, MV_DESKTOP_UA).await?;
    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析 MV 详情失败：{e}"))?;

    if data["code"].as_i64().unwrap_or(0) != 200 {
        return Err(format!(
            "获取 MV 详情失败：{}",
            data["message"].as_str().unwrap_or("未知错误")
        ));
    }

    let mv = &data["data"];
    let artist = mv["artists"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|a| a["name"].as_str())
                .collect::<Vec<_>>()
                .join(" / ")
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| mv["artistName"].as_str().unwrap_or("").to_string());

    let result = serde_json::json!({
        "id": mv["id"].as_i64().unwrap_or(0),
        "name": mv["name"].as_str().unwrap_or(""),
        "cover": mv["cover"].as_str().unwrap_or("").replace("http://", "https://"),
        "artist": artist,
        "duration": mv["duration"].as_i64().unwrap_or(0),
        "desc": mv["desc"].as_str().unwrap_or(""),
        "publishTime": mv["publishTime"].as_str().unwrap_or(""),
        "playCount": mv["playCount"].as_i64().unwrap_or(0),
    });

    serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取 MV 播放地址：`api/mv/url` 已下线，改从 `api/mv/detail` 的 brs 里按清晰度取
#[command]
async fn netease_mv_url(
    id: String,
    cookie: Option<String>,
    r: Option<u32>,
) -> Result<String, String> {
    let url = format!("https://music.163.com/api/mv/detail?id={}", id);
    let cookie = cookie.unwrap_or_default();
    let mut brs: Option<serde_json::Value> = None;
    let mut last_err = String::new();

    // 第一轮不带 Cookie，第二轮带 Cookie（VIP / 登录内容需要）
    for pass in 0..2 {
        let cookie_arg = if pass == 1 && !cookie.is_empty() {
            Some(cookie.as_str())
        } else {
            None
        };
        let raw = match ne_get_plain_ua(&url, cookie_arg, MV_DESKTOP_UA).await {
            Ok(v) => v,
            Err(e) => {
                last_err = e;
                continue;
            }
        };
        let data: serde_json::Value = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(e) => {
                last_err = format!("解析 MV 详情失败：{e}");
                continue;
            }
        };
        if data["code"].as_i64().unwrap_or(0) != 200 {
            last_err = format!(
                "获取 MV 信息失败：{}",
                data["message"].as_str().unwrap_or("未知错误")
            );
            continue;
        }
        if data["data"]["brs"].is_object() {
            brs = Some(data["data"]["brs"].clone());
            break;
        }
        if cookie.is_empty() {
            break;
        }
    }

    let brs = match brs {
        Some(v) => v,
        None => {
            if last_err.is_empty() {
                last_err =
                    "该 MV 无可用播放地址（可能为 VIP / 无版权 / 地区限制）".to_string();
            }
            return Err(last_err);
        }
    };

    // 优先用户选择的清晰度，其余按 1080/720/480/240 依次兜底
    let mut resolutions: Vec<u32> = Vec::new();
    if let Some(pref) = r {
        resolutions.push(pref);
    }
    for res in [1080u32, 720, 480, 240] {
        if !resolutions.contains(&res) {
            resolutions.push(res);
        }
    }

    for res in resolutions {
        let key = res.to_string();
        if let Some(u) = brs.get(key.as_str()).and_then(|v| v.as_str()) {
            if u.is_empty() {
                continue;
            }
            let play_url = if u.starts_with("http://") {
                u.replacen("http://", "https://", 1)
            } else {
                u.to_string()
            };
            let result = serde_json::json!({ "url": play_url, "br": res });
            return serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"));
        }
    }

    Err("该 MV 无可用播放地址（可能为 VIP / 无版权 / 地区限制）".to_string())
}

// ================= Bilibili 视频源 =================
const BILI_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
static BILI_BUVID: std::sync::OnceLock<Mutex<Option<String>>> = std::sync::OnceLock::new();

fn bili_buvid_slot() -> &'static Mutex<Option<String>> {
    BILI_BUVID.get_or_init(|| Mutex::new(None))
}

/// 获取并缓存 B 站匿名访客标识 buvid3（搜索接口需要它规避风控）
async fn bili_buvid() -> Result<String, String> {
    if let Ok(guard) = bili_buvid_slot().lock() {
        if let Some(v) = guard.as_ref() {
            if !v.is_empty() {
                return Ok(v.clone());
            }
        }
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent(BILI_UA)
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;
    let text = client
        .get("https://api.bilibili.com/x/frontend/finger/spi")
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await
        .map_err(|e| format!("获取B站访客标识失败：{e}"))?
        .text()
        .await
        .map_err(|e| format!("读取B站访客标识失败：{e}"))?;
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("解析B站访客标识失败：{e}"))?;
    let b3 = v["data"]["b_3"].as_str().unwrap_or("").to_string();
    if b3.is_empty() {
        return Err("获取B站访客标识失败".to_string());
    }
    if let Ok(mut guard) = bili_buvid_slot().lock() {
        *guard = Some(b3.clone());
    }
    Ok(b3)
}

/// 带 Referer / 访客 Cookie 的 B 站 GET，统一解析 code
async fn bili_get(url: &str) -> Result<serde_json::Value, String> {
    let buvid = bili_buvid().await?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent(BILI_UA)
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;
    let text = client
        .get(url)
        .header("Referer", "https://www.bilibili.com/")
        .header("Cookie", format!("buvid3={buvid}"))
        .send()
        .await
        .map_err(|e| format!("B站请求失败：{e}"))?
        .text()
        .await
        .map_err(|e| format!("读取B站响应失败：{e}"))?;
    let v: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "B站返回数据异常（可能触发风控，请稍后重试）".to_string())?;
    let code = v["code"].as_i64().unwrap_or(-1);
    if code != 0 {
        let msg = v["message"].as_str().unwrap_or("未知错误");
        return Err(format!("B站接口错误：{msg}（code={code}）"));
    }
    Ok(v)
}

/// 去掉搜索标题里的高亮标签并还原常见 HTML 实体
fn bili_strip_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

/// 把 "mm:ss" / "h:mm:ss" 转成秒
fn bili_parse_duration(s: &str) -> i64 {
    s.split(':')
        .filter_map(|part| part.trim().parse::<i64>().ok())
        .fold(0, |acc, n| acc * 60 + n)
}

fn bili_abs_url(u: &str) -> String {
    if u.starts_with("//") {
        format!("https:{u}")
    } else if u.starts_with("http://") {
        u.replacen("http://", "https://", 1)
    } else {
        u.to_string()
    }
}

/// 搜索 B 站视频
#[command]
async fn bilibili_search(keyword: String, page: Option<u32>) -> Result<String, String> {
    let page = page.unwrap_or(1).max(1);
    let page_str = page.to_string();
    let url = reqwest::Url::parse_with_params(
        "https://api.bilibili.com/x/web-interface/search/type",
        &[
            ("search_type", "video"),
            ("keyword", keyword.as_str()),
            ("page", page_str.as_str()),
        ],
    )
    .map_err(|e| format!("构造搜索地址失败：{e}"))?;
    let v = bili_get(url.as_str()).await?;

    let mut items = Vec::new();
    if let Some(arr) = v["data"]["result"].as_array() {
        for it in arr {
            let bvid = it["bvid"].as_str().unwrap_or("");
            if bvid.is_empty() {
                continue;
            }
            items.push(serde_json::json!({
                "id": bvid,
                "bvid": bvid,
                "name": bili_strip_html(it["title"].as_str().unwrap_or("")),
                "artist": it["author"].as_str().unwrap_or(""),
                "cover": bili_abs_url(it["pic"].as_str().unwrap_or("")),
                "duration": bili_parse_duration(it["duration"].as_str().unwrap_or("")),
                "playCount": it["play"].as_i64().unwrap_or(0),
                "desc": it["description"].as_str().unwrap_or(""),
                "source": "bili",
            }));
        }
    }
    serde_json::to_string(&items).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取 B 站视频详情（含 cid）
#[command]
async fn bilibili_video_detail(bvid: String) -> Result<String, String> {
    let url = reqwest::Url::parse_with_params(
        "https://api.bilibili.com/x/web-interface/view",
        &[("bvid", bvid.as_str())],
    )
    .map_err(|e| format!("构造详情地址失败：{e}"))?;
    let v = bili_get(url.as_str()).await?;
    let d = &v["data"];
    let result = serde_json::json!({
        "id": bvid,
        "aid": d["aid"].as_i64().unwrap_or(0),
        "cid": d["cid"].as_i64().unwrap_or(0),
        "name": d["title"].as_str().unwrap_or(""),
        "cover": bili_abs_url(d["pic"].as_str().unwrap_or("")),
        "artist": d["owner"]["name"].as_str().unwrap_or(""),
        "duration": d["duration"].as_i64().unwrap_or(0),
        "desc": d["desc"].as_str().unwrap_or(""),
        "pubdate": d["pubdate"].as_i64().unwrap_or(0),
        "playCount": d["stat"]["view"].as_i64().unwrap_or(0),
    });
    serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"))
}

/// 获取 B 站播放地址：mode=video 返回音视频合一的 mp4，mode=audio 返回 DASH 音频流
#[command]
async fn bilibili_play_url(
    bvid: String,
    cid: Option<i64>,
    mode: Option<String>,
    qn: Option<u32>,
) -> Result<String, String> {
    let mut cid = cid.unwrap_or(0);
    if cid <= 0 {
        let view = reqwest::Url::parse_with_params(
            "https://api.bilibili.com/x/web-interface/view",
            &[("bvid", bvid.as_str())],
        )
        .map_err(|e| format!("构造详情地址失败：{e}"))?;
        let v = bili_get(view.as_str()).await?;
        cid = v["data"]["cid"].as_i64().unwrap_or(0);
        if cid <= 0 {
            return Err("无法获取该视频的分P信息".to_string());
        }
    }

    let qn = qn.unwrap_or(64);
    let audio_only = mode.as_deref() == Some("audio");
    let url = if audio_only {
        format!(
            "https://api.bilibili.com/x/player/playurl?bvid={}&cid={}&fnval=16&fnver=0&fourk=0&qn={}",
            bvid, cid, qn
        )
    } else {
        format!(
            "https://api.bilibili.com/x/player/playurl?bvid={}&cid={}&fnval=0&fnver=0&fourk=0&platform=html5&qn={}",
            bvid, cid, qn
        )
    };
    let v = bili_get(&url).await?;
    let d = &v["data"];

    if audio_only {
        let mut best: Option<&serde_json::Value> = None;
        let mut best_bw = 0i64;
        if let Some(arr) = d["dash"]["audio"].as_array() {
            for a in arr {
                let bw = a["bandwidth"].as_i64().unwrap_or(0);
                if bw >= best_bw {
                    best_bw = bw;
                    best = Some(a);
                }
            }
        }
        let Some(a) = best else {
            return Err("该视频没有可用音频流（可能为付费 / 地区限制）".to_string());
        };
        let raw = a["baseUrl"]
            .as_str()
            .or_else(|| a["base_url"].as_str())
            .unwrap_or("");
        if raw.is_empty() {
            return Err("该视频没有可用音频流".to_string());
        }
        let result = serde_json::json!({
            "url": bili_abs_url(raw),
            "quality": a["id"].as_i64().unwrap_or(0),
            "duration": d["dash"]["duration"].as_f64().unwrap_or(0.0),
        });
        return serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"));
    }

    let raw = d["durl"][0]["url"].as_str().unwrap_or("");
    if raw.is_empty() {
        return Err("该视频没有可用播放地址（可能为付费 / 地区限制）".to_string());
    }
    let result = serde_json::json!({
        "url": bili_abs_url(raw),
        "quality": d["quality"].as_i64().unwrap_or(0),
        "acceptQuality": d["accept_quality"].clone(),
        "acceptDescription": d["accept_description"].clone(),
    });
    serde_json::to_string(&result).map_err(|e| format!("序列化失败：{e}"))
}

/// 导入自定义字体：选择一个字体文件并复制到应用数据目录，返回保存后的路径
#[command]
async fn import_custom_font(app: tauri::AppHandle) -> Result<String, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("选择字体文件")
        .add_filter("字体文件", &["ttf", "otf", "woff", "woff2", "ttc"])
        .pick_file()
        .await;

    let Some(file) = picked else {
        return Ok(String::new());
    };
    let src = file.path().to_path_buf();
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| "ttf".to_string());
    let orig_name = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "自定义字体".to_string());
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("fonts");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // 文件名带时间戳：换字体时 URL 会变化，避免 WebView 命中旧字体缓存
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dest = dir.join(format!("custom_font_{}.{}", stamp, ext));
    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
    // 清理旧字体文件，避免目录里堆文件
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().map(|n| n.to_string_lossy().to_string());
            if let Some(name) = name {
                if name.starts_with("custom_font_") && path != dest {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
    Ok(serde_json::json!({
        "path": dest.to_string_lossy().to_string(),
        "name": orig_name,
    })
    .to_string())
}

/// 导入自定义歌词页背景图：复制到应用数据目录，返回保存路径和原文件名
#[command]
async fn import_custom_background(app: tauri::AppHandle) -> Result<String, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("选择背景图片")
        .add_filter("图片", &["png", "jpg", "jpeg", "webp", "bmp", "gif"])
        .pick_file()
        .await;

    let Some(file) = picked else {
        return Ok(String::new());
    };
    let src = file.path().to_path_buf();
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| "png".to_string());
    let orig_name = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "背景图".to_string());
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("backgrounds");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dest = dir.join(format!("lyric_bg_{}.{}", stamp, ext));
    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
    // 清理旧的背景图文件
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().map(|n| n.to_string_lossy().to_string());
            if let Some(name) = name {
                if name.starts_with("lyric_bg_") && path != dest {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
    Ok(serde_json::json!({
        "path": dest.to_string_lossy().to_string(),
        "name": orig_name,
    })
    .to_string())
}

/// 移除已导入的歌词页背景图
#[command]
fn remove_custom_background(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("backgrounds");
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().map(|n| n.to_string_lossy().to_string());
            if let Some(name) = name {
                if name.starts_with("lyric_bg_") {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
    Ok(())
}

/// 移除已导入的自定义字体文件
#[command]
fn remove_custom_font(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("fonts");
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().map(|n| n.to_string_lossy().to_string());
            if let Some(name) = name {
                if name.starts_with("custom_font") {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
    Ok(())
}

/// 选择文件夹
#[command]
async fn pick_folder() -> Result<String, String> {
    let result = rfd::AsyncFileDialog::new()
        .set_title("选择文件夹")
        .pick_folder()
        .await;

    match result {
        Some(f) => Ok(f.path().to_string_lossy().to_string()),
        None => Ok(String::new()),
    }
}

// ==================== 在线更新 ====================
const UPDATE_API: &str = "https://gitee.com/api/v5/repos/mrl567/ml-player/releases/latest?access_token=2237a10282f52e50eb35afbb20008498";

/// 返回应用版本号（来自 Cargo.toml）
#[command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// 检查更新：从 Gitee API 获取最新 release 信息
#[command]
async fn check_update(current_version: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .build()
        .map_err(|e| format!("创建HTTP客户端失败：{e}"))?;

    let resp = client
        .get(UPDATE_API)
        .send()
        .await
        .map_err(|e| format!("请求更新信息失败：{e}"))?;

    if !resp.status().is_success() {
        return Err(format!("获取更新信息失败，状态码：{}", resp.status()));
    }

    let raw = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败：{e}"))?;

    let data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析更新JSON失败：{e}"))?;

    let latest_version = data["tag_name"]
        .as_str()
        .unwrap_or("")
        .trim_start_matches('v')
        .to_string();

    if latest_version.is_empty() {
        return Err("无法获取版本号".to_string());
    }

    // 比较版本号
    let has_update = compare_versions(&current_version, &latest_version);

    // 获取下载链接（Windows x64 setup.exe）
    let mut download_url = String::new();
    if let Some(assets) = data["assets"].as_array() {
        for asset in assets {
            if let Some(name) = asset["name"].as_str() {
                if name.ends_with("-setup.exe") || name.contains("setup") {
                    download_url = asset["browser_download_url"]
                        .as_str()
                        .unwrap_or("")
                        .to_string();
                    break;
                }
            }
        }
    }

    // 获取更新说明
    let notes = data["body"]
        .as_str()
        .unwrap_or("暂无更新说明")
        .to_string();

    // 发布时间
    let pub_date = data["created_at"]
        .as_str()
        .unwrap_or("")
        .to_string();

    let result = serde_json::json!({
        "has_update": has_update,
        "latest_version": latest_version,
        "current_version": current_version,
        "download_url": download_url,
        "notes": notes,
        "pub_date": pub_date
    });

    Ok(result.to_string())
}

/// 简单的版本号比较：返回 true 表示 latest > current
fn compare_versions(current: &str, latest: &str) -> bool {
    let parse = |v: &str| -> Vec<u32> {
        v.split('.')
            .filter_map(|p| p.split('-').next().and_then(|n| n.parse().ok()))
            .collect()
    };
    let c = parse(current);
    let l = parse(latest);
    for i in 0..c.len().max(l.len()) {
        let cv = c.get(i).copied().unwrap_or(0);
        let lv = l.get(i).copied().unwrap_or(0);
        if lv > cv {
            return true;
        }
        if lv < cv {
            return false;
        }
    }
    false
}

/// 下载并安装更新：下载安装包到临时目录，然后运行
#[command]
async fn download_and_install_update(url: String, app_handle: tauri::AppHandle) -> Result<String, String> {
    use tauri::Emitter;

    if url.is_empty() {
        return Err("下载链接为空".to_string());
    }

    let parsed_url = reqwest::Url::parse(&url).map_err(|_| "URL格式不正确".to_string())?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err("只允许下载 http 或 https 资源".to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .build()
        .map_err(|e| format!("创建下载客户端失败：{e}"))?;

    let resp = client
        .get(parsed_url)
        .send()
        .await
        .map_err(|e| format!("下载请求失败：{e}"))?;

    if !resp.status().is_success() {
        return Err(format!("下载失败，状态码：{}", resp.status()));
    }

    let total_size = resp.content_length().unwrap_or(0);
    let mut stream = resp.bytes_stream();
    use futures_util::StreamExt;

    // 获取临时目录
    let temp_dir = std::env::temp_dir();
    let setup_path = temp_dir.join("mrl-music-box-update-setup.exe");

    let mut file = tokio::fs::File::create(&setup_path)
        .await
        .map_err(|e| format!("创建临时文件失败：{e}"))?;

    let mut downloaded: u64 = 0;
    let mut last_emit: u64 = 0;

    while let Some(chunk_result) = stream.next().await {
        let chunk = chunk_result.map_err(|e| format!("读取下载数据失败：{e}"))?;
        let chunk_len = chunk.len() as u64;
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|e| format!("写入文件失败：{e}"))?;
        downloaded += chunk_len;

        // 每 100KB 发送一次进度
        if downloaded - last_emit >= 102400 || (total_size > 0 && downloaded == total_size) {
            last_emit = downloaded;
            let pct = if total_size > 0 {
                (downloaded * 100 / total_size) as u8
            } else {
                0
            };
            let downloaded_mb = (downloaded as f64 / 1048576.0 * 10.0).round() / 10.0;
            let total_mb = (total_size as f64 / 1048576.0 * 10.0).round() / 10.0;
            let _ = app_handle.emit("update-progress", serde_json::json!({
                "progress": pct,
                "downloaded": downloaded_mb,
                "total": total_mb
            }));
        }
    }

    drop(file);

    // 运行安装程序（使用 ShellExecute 以正确触发 UAC 提权）
    #[cfg(target_os = "windows")]
    {
        let path_str = setup_path
            .to_str()
            .ok_or("安装包路径无效")?
            .to_string();

        // 用 cmd /c start 来启动，等价于 ShellExecute，能正确触发 UAC
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path_str])
            .spawn()
            .map_err(|e| format!("启动安装程序失败：{e}"))?;
    }

    // 退出当前应用
    app_handle.exit(0);

    Ok("更新下载完成，正在启动安装程序".to_string())
}

// ==================== 原生音频引擎命令 ====================

/// 播放请求控制
/// - play_seq：每次「播放请求」递增，保证最新一次切歌胜出（旧请求的下载结果会被丢弃）
/// - stop_seq：每次 audio_stop 递增，让「本次停止之前发起的」在途请求失效
#[derive(Default)]
struct PlayControl {
    play_seq: std::sync::atomic::AtomicU64,
    stop_seq: std::sync::atomic::AtomicU64,
}

impl PlayControl {
    fn begin_play(&self) -> (u64, u64) {
        use std::sync::atomic::Ordering;
        let play = self.play_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let stop = self.stop_seq.load(Ordering::SeqCst);
        (play, stop)
    }

    fn note_stop(&self) {
        self.stop_seq.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }

    /// 该请求是否仍是最新、且未被之后的 stop 作废
    fn is_current(&self, play: u64, stop: u64) -> bool {
        use std::sync::atomic::Ordering;
        self.play_seq.load(Ordering::SeqCst) == play && self.stop_seq.load(Ordering::SeqCst) == stop
    }
}

/// 在持有引擎锁的前提下按序号判定再播放，避免过期请求覆盖当前歌曲
fn play_if_current(app: &tauri::AppHandle, play: u64, stop: u64, data: Vec<u8>) -> Result<(), String> {
    let ctrl = app.state::<PlayControl>();
    let engine = app.state::<Mutex<AudioEngine>>();
    let mut eng = engine.lock().map_err(|e| e.to_string())?;
    if !ctrl.is_current(play, stop) {
        return Ok(());
    }
    let result = eng.play_bytes(data);
    if result.is_ok() {
        let _ = app.emit("player://state", serde_json::json!({ "playing": true }));
    }
    result
}

// 播放 URL：渐进式起播
// 先在后台流式下载，攒够 512KB（或下载完成）就开始解码播放，剩余数据边播边下。
#[command]
async fn audio_play_url(url: String, cache_key: Option<String>, app: tauri::AppHandle) -> Result<(), String> {
    let (play, stop) = app.state::<PlayControl>().begin_play();
    let cache_key = cache_key.filter(|k| !k.is_empty());

    // 1) 命中内存缓存：直接交给引擎解码播放
    if let Some(key) = cache_key.as_deref() {
        let cache = app.state::<MemoryAudioCache>();
        if let Some(data) = cache.get(key) {
            return play_if_current(&app, play, stop, data.as_ref().clone());
        }
    }

    // 2) 后台流式下载，数据同时写入渐进缓冲与内存缓存
    let state = Arc::new(ProgressiveState::new());
    let app_task = app.clone();
    let url_task = url.clone();
    let key_task = cache_key.clone();
    let state_task = state.clone();
    tauri::async_runtime::spawn(async move {
        match stream_audio(&url_task, &state_task).await {
            Ok(()) => {
                // 只有完整下载完才写入缓存，避免留下残缺文件
                if state_task.is_done() {
                    if let Some(key) = key_task {
                        let bytes = state_task.snapshot();
                        app_task.state::<MemoryAudioCache>().put(&key, &bytes);
                    }
                }
            }
            Err(err) => state_task.fail(err),
        }
    });

    // 3) 等首段数据：慢网络时继续等，保证「下载完成后能自动播放」
    let started = std::time::Instant::now();
    while state.available() < 512 * 1024
        && !state.is_done()
        && state.error().is_none()
        && !state.is_closed()
        && started.elapsed().as_secs() < 60
    {
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    if state.is_closed() {
        return Ok(());
    }
    if let Some(err) = state.error() {
        return Err(err);
    }
    if state.available() == 0 {
        // 一个字节都没到：继续等出数据/下载结束（最多再等 3 分钟）
        let waited = std::time::Instant::now();
        while state.available() == 0
            && !state.is_done()
            && state.error().is_none()
            && !state.is_closed()
            && waited.elapsed().as_secs() < 180
        {
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        }
        if state.is_closed() {
            return Ok(());
        }
        if let Some(err) = state.error() {
            return Err(err);
        }
        if state.available() == 0 {
            return Err("音频下载超时".to_string());
        }
    }

    // 4) 先尝试渐进播放；格式/结构不支持时退回「等全量下载」
    let play_result = {
        let ctrl = app.state::<PlayControl>();
        if !ctrl.is_current(play, stop) {
            return Ok(());
        }
        let engine = app.state::<Mutex<AudioEngine>>();
        let mut eng = engine.lock().map_err(|e| e.to_string())?;
        eng.play_progressive(ProgressiveReader::new(state.clone()), state.clone())
    };

    if let Err(progress_err) = play_result {
        // 渐进解码失败（如 moov 在文件尾）：等全量下载完成后再整体播放。
        // 不加固定超时，下载完成即自动起播；切歌/停止会 close 缓冲直接放弃
        while !state.is_done() && state.error().is_none() && !state.is_closed() {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        if state.is_closed() {
            return Ok(());
        }
        if let Some(err) = state.error() {
            return Err(err);
        }
        if !state.is_done() {
            return Err(format!("{progress_err}（音频仍未下载完成）"));
        }
        let data = state.snapshot();
        if let Some(key) = cache_key.as_deref() {
            app.state::<MemoryAudioCache>().put(key, &data);
        }
        let ctrl = app.state::<PlayControl>();
        if !ctrl.is_current(play, stop) {
            return Ok(());
        }
        let engine = app.state::<Mutex<AudioEngine>>();
        let mut eng = engine.lock().map_err(|e| e.to_string())?;
        eng.play_bytes(data)?;
    }

    let _ = app.emit("player://state", serde_json::json!({ "playing": true }));
    Ok(())
}

/// 流式读取音频并持续写入渐进缓冲（完成后由调用方写入内存缓存）
async fn stream_audio(url: &str, state: &Arc<ProgressiveState>) -> Result<(), String> {
    use futures_util::StreamExt;
    // 不同音源对 Referer / UA 的校验不同：网易云与 B 站分别使用各自的来源
    let is_bili =
        url.contains("bilivideo.com") || url.contains("hdslb.com") || url.contains("bilibili.com");
    let is_qishui =
        url.contains("qishui") || url.contains("douyin") || url.contains("bytedance")
        || url.contains("byte") || url.contains("365yg") || url.contains("snssdk")
        || url.contains("volc") || url.contains("pstatp");
    let referer = if is_bili {
        "https://www.bilibili.com/"
    } else if is_qishui {
        "https://music.douyin.com/"
    } else {
        "https://music.163.com/"
    };
    let ua = if is_bili {
        BILI_UA
    } else if is_qishui {
        "LunaOpenSDK/1.0.10"
    } else {
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    };
    let client = reqwest::Client::builder()
        .user_agent(ua)
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let mut request = client.get(url).header("Referer", referer);
    if is_qishui {
        request = request
            .header("Accept", "audio/mp4,audio/mpeg,audio/*,*/*")
            .header("Range", "bytes=0-");
    }
    let resp = request
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("请求失败，状态码：{}", resp.status()));
    }
    state.set_total(resp.content_length());
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        // 播放已停止/切歌：放弃这次下载，省流量
        if state.is_closed() {
            return Ok(());
        }
        match chunk {
            Ok(bytes) => state.push(&bytes),
            Err(e) => {
                let msg = format!("读取数据失败：{e}");
                // 播放已被主动停止时不需要把错误抛给 UI
                if !state.is_closed() {
                    state.fail(msg.clone());
                }
                return Err(msg);
            }
        }
    }
    state.finish();
    Ok(())
}

/// 预取下一首到内存缓存：立即返回，后台下载，切歌时即可命中缓存
#[command]
fn audio_prefetch(url: String, cache_key: Option<String>, app: tauri::AppHandle) -> Result<(), String> {
    let Some(key) = cache_key.filter(|k| !k.is_empty()) else {
        return Ok(()); // 没有缓存键，无法预取
    };
    // 已在内存缓存则无需重复下载
    if app.state::<MemoryAudioCache>().contains(&key) {
        return Ok(());
    }
    tauri::async_runtime::spawn(async move {
        if let Ok(data) = AudioEngine::fetch_bytes(&url).await {
            app.state::<MemoryAudioCache>().put(&key, &data);
        }
    });
    Ok(())
}

#[command]
fn audio_play_file(path: String, app: tauri::AppHandle, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let mut eng = engine.lock().map_err(|e| e.to_string())?;
    let result = eng.play_file(&path);
    if result.is_ok() {
        let _ = app.emit("player://state", serde_json::json!({ "playing": true }));
    }
    result
}

#[command]
fn audio_play_bytes(data: Vec<u8>, app: tauri::AppHandle, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let mut eng = engine.lock().map_err(|e| e.to_string())?;
    let result = eng.play_bytes(data);
    if result.is_ok() {
        let _ = app.emit("player://state", serde_json::json!({ "playing": true }));
    }
    result
}

#[command]
fn audio_pause(app: tauri::AppHandle, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    eng.pause();
    let _ = app.emit("player://state", serde_json::json!({ "playing": false }));
    Ok(())
}

#[command]
fn audio_resume(app: tauri::AppHandle, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    eng.resume();
    let _ = app.emit("player://state", serde_json::json!({ "playing": true }));
    Ok(())
}

#[command]
fn audio_stop(app: tauri::AppHandle) -> Result<(), String> {
    // 让「本次 stop 之前发起的」在途播放请求失效
    app.state::<PlayControl>().note_stop();
    let engine = app.state::<Mutex<AudioEngine>>();
    let mut eng = engine.lock().map_err(|e| e.to_string())?;
    eng.stop();
    let _ = app.emit("player://state", serde_json::json!({ "playing": false }));
    Ok(())
}

#[command]

fn audio_set_volume(volume: f32, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let mut eng = engine.lock().map_err(|e| e.to_string())?;
    eng.set_volume(volume);
    Ok(())
}

#[command]
fn audio_set_speed(speed: f32, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let mut eng = engine.lock().map_err(|e| e.to_string())?;
    eng.set_speed(speed);
    Ok(())
}

#[command]
async fn audio_cache_wait(
    key: String,
    timeout_ms: u64,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
    loop {
        if app.state::<MemoryAudioCache>().get(&key).is_some() {
            return Ok(true);
        }
        if std::time::Instant::now() >= deadline {
            return Ok(false);
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

#[derive(serde::Serialize)]
struct AudioOutputSnapshot {
    default_name: String,
    devices: Vec<String>,
}

#[command]
fn audio_default_output_device() -> String {
    AudioEngine::default_output_name()
}

#[command]
fn audio_output_snapshot() -> Result<AudioOutputSnapshot, String> {
    let (default, devices) = AudioEngine::output_snapshot()?;
    Ok(AudioOutputSnapshot {
        default_name: default,
        devices,
    })
}

#[command]
fn audio_list_output_devices() -> Result<Vec<String>, String> {
    AudioEngine::list_output_devices()
}

#[command]
fn audio_set_output_device(name: String, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let mut eng = engine.lock().map_err(|e| e.to_string())?;
    eng.set_output_device(&name)
}

#[command]
fn audio_set_eq(enabled: bool, gains: Vec<f32>, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    eng.set_eq_enabled(enabled);
    let mut g = [0.0f32; 10];
    for (i, &v) in gains.iter().enumerate().take(10) {
        g[i] = v;
    }
    eng.set_eq_gains(g);
    Ok(())
}

#[command]
fn audio_set_quality(low: f32, mid: f32, high: f32, engine: State<'_, Mutex<AudioEngine>>) -> Result<(), String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    eng.set_quality(low, mid, high);
    Ok(())
}

#[command]
fn audio_set_effect_chain(
    enabled: bool,
    highpass: f32,
    lowpass: f32,
    drive: f32,
    crush: f32,
    width: f32,
    space: f32,
    punch: f32,
    engine: State<'_, Mutex<AudioEngine>>,
) -> Result<(), String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    eng.set_effect_chain(EffectParams {
        enabled,
        highpass,
        lowpass,
        drive,
        crush,
        width,
        space,
        punch,
        preamp: 0.0,
    });
    Ok(())
}

#[command]
fn audio_get_position(engine: State<'_, Mutex<AudioEngine>>) -> Result<f64, String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    Ok(eng.get_position())
}

#[command]
fn audio_is_paused(engine: State<'_, Mutex<AudioEngine>>) -> Result<bool, String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    Ok(eng.is_paused())
}

#[command]
fn audio_is_empty(engine: State<'_, Mutex<AudioEngine>>) -> Result<bool, String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    Ok(eng.is_empty())
}

#[command]
fn audio_get_duration(engine: State<'_, Mutex<AudioEngine>>) -> Result<Option<f64>, String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    Ok(eng.get_duration())
}

/// 进度轮询用的合并状态：一次 IPC 拿齐位置/暂停/空/时长，省掉每 100ms 的三次往返
#[derive(Serialize)]
struct AudioPlaybackState {
    position: f64,
    paused: bool,
    empty: bool,
    duration: Option<f64>,
}

#[command]
fn audio_get_state(engine: State<'_, Mutex<AudioEngine>>) -> Result<AudioPlaybackState, String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    Ok(AudioPlaybackState {
        position: eng.get_position(),
        paused: eng.is_paused(),
        empty: eng.is_empty(),
        duration: eng.get_duration(),
    })
}

#[command]
async fn audio_seek(app: tauri::AppHandle, position: f64) -> Result<(), String> {
    println!("[SEEK] command called with position: {}", position);
    let (first_err, progressive) = {
        let engine = app.state::<Mutex<AudioEngine>>();
        let eng = engine.lock().map_err(|e| e.to_string())?;
        let prog = eng.progressive_state();
        match eng.seek(position) {
            Ok(()) => (None, prog),
            Err(err) => (Some(err), prog),
        }
    };
    if let Some(err) = first_err {
        let Some(state) = progressive else {
            return Err(err);
        };
        // 目标超出已缓冲范围：等后台下载完成后再在完整数据上跳转（最多 45 秒）
        let started = std::time::Instant::now();
        while !state.is_done() && started.elapsed().as_secs() < 45 {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        if !state.is_done() {
            return Err("音频尚未缓冲完成，请稍后再试".to_string());
        }
        if let Some(err) = state.error() {
            return Err(err);
        }
        let engine = app.state::<Mutex<AudioEngine>>();
        let eng = engine.lock().map_err(|e| e.to_string())?;
        eng.seek(position)?;
    }
    // 暂停中 seek 时进度循环不广播，这里补发一次
    let engine = app.state::<Mutex<AudioEngine>>();
    let eng = engine.lock().map_err(|e| e.to_string())?;
    let _ = app.emit("player://progress", serde_json::json!({
        "position": eng.get_position(),
        "duration": eng.get_duration(),
    }));
    Ok(())
}

#[command]
fn audio_set_duration(engine: State<'_, Mutex<AudioEngine>>, duration: f64) -> Result<(), String> {
    let eng = engine.lock().map_err(|e| e.to_string())?;
    eng.set_duration(duration);
    Ok(())
}

// ==================== 音频缓存命令 ====================

use serde::Serialize;

#[derive(Serialize)]
struct CacheInfo {
    total_size: u64,
    file_count: usize,
    cache_dir: String,
}

#[command]
fn cache_get_info(cache: State<'_, MemoryAudioCache>) -> Result<CacheInfo, String> {
    Ok(CacheInfo {
        total_size: cache.total_size(),
        file_count: cache.file_count(),
        cache_dir: "内存缓存（不写磁盘，应用退出后失效）".to_string(),
    })
}

#[command]
fn cache_clear(cache: State<'_, MemoryAudioCache>) -> Result<(), String> {
    cache.clear_all()
}

#[command]
fn cache_set_max_size(cache: State<'_, MemoryAudioCache>, max_size_mb: u64) -> Result<(), String> {
    cache.set_max_size(max_size_mb);
    Ok(())
}

/// 测试缓存写入是否正常（返回测试结果）
#[command]
fn cache_test(cache: State<'_, MemoryAudioCache>) -> Result<String, String> {
    cache.put("__test__", b"test cache data");
    match cache.get("__test__") {
        Some(_) => Ok(format!(
            "✓ 内存缓存正常\n当前占用: {} 字节\n条目数: {}",
            cache.total_size(),
            cache.file_count()
        )),
        None => Err("写入内存缓存后读不到".to_string()),
    }
}

// ================= 全局热键 =================
use std::collections::HashMap;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

struct HotkeyMap(Mutex<HashMap<String, Shortcut>>);

#[command]
fn register_shortcut(app: tauri::AppHandle, state: State<'_, HotkeyMap>, id: String, shortcut: String) -> Result<(), String> {
    let shortcut_obj: Shortcut = shortcut.parse().map_err(|e| format!("热键格式错误: {:?}", e))?;

    // 先注销同名 ID 的旧热键
    if let Ok(mut map) = state.0.lock() {
        if let Some(old) = map.remove(&id) {
            let _ = app.global_shortcut().unregister(old);
        }
    }

    let id_clone = id.clone();
    app.global_shortcut().on_shortcut(shortcut_obj.clone(), move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            let _ = _app.emit("global-shortcut", id_clone.clone());
        }
    }).map_err(|e| format!("注册热键失败: {}", e))?;

    if let Ok(mut map) = state.0.lock() {
        map.insert(id, shortcut_obj);
    }
    Ok(())
}

#[command]
fn unregister_shortcut(app: tauri::AppHandle, state: State<'_, HotkeyMap>, id: String) -> Result<(), String> {
    if let Ok(mut map) = state.0.lock() {
        if let Some(shortcut) = map.remove(&id) {
            app.global_shortcut().unregister(shortcut).map_err(|e| format!("注销热键失败: {}", e))?;
        }
    }
    Ok(())
}

#[command]
fn unregister_all_shortcuts(app: tauri::AppHandle, state: State<'_, HotkeyMap>) -> Result<(), String> {
    if let Ok(mut map) = state.0.lock() {
        map.clear();
    }
    app.global_shortcut().unregister_all().map_err(|e| format!("注销全部热键失败: {}", e))
}

// 电平/频谱推送订阅表：按窗口 label 记录是否需要 30Hz 数据。
// 还没有任何窗口上报时保持旧行为（照常推送），避免影响壁纸窗/悬浮窗。
static LEVELS_STREAMS: std::sync::Mutex<Option<std::collections::HashMap<String, bool>>> =
    std::sync::Mutex::new(None);

fn levels_stream_needed() -> bool {
    let guard = LEVELS_STREAMS.lock().unwrap();
    match guard.as_ref() {
        None => true,
        Some(map) if map.is_empty() => true,
        Some(map) => map.values().any(|v| *v),
    }
}

#[tauri::command]
fn set_levels_stream_enabled(window: tauri::WebviewWindow, enabled: bool) {
    let mut guard = LEVELS_STREAMS.lock().unwrap();
    let map = guard.get_or_insert_with(std::collections::HashMap::new);
    map.insert(window.label().to_string(), enabled);
}

/// 关闭 transparent 后，用 Win11 的 DWM 原生圆角保持窗口外观。
/// 不支持的系统（Win10）调用会失败并自动保持直角，无需特殊处理。
#[cfg(target_os = "windows")]
fn apply_native_rounded_corners(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            value: *const c_void,
            size: u32,
        ) -> i32;
    }

    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_ROUND: i32 = 2;

    if let Ok(hwnd) = window.hwnd() {
        let preference: i32 = DWMWCP_ROUND;
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0 as *mut c_void,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &preference as *const i32 as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_snap_layout::init()
                .button_id("max-btn")
                .build()
        )
        .plugin(tauri_plugin_media::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // 第二个实例启动时，将文件参数发送到前端并显示窗口
            if args.len() > 1 {
                let file_path = args[1].clone();
                let _ = app.emit("open-file", file_path);
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
                let _ = win.unminimize();
            }
        }))
        .invoke_handler(tauri::generate_handler![
            http_get_text,
            ai_chat,
            download_music,
            read_local_file,
            open_local_audio_dialog,
            scan_local_music_folder,
            structured_db_path,
            structured_db_load,
            structured_db_save,
            process_dropped_files,
            convert_file_src,
            minimize,
            toggle_maximize,
            close_window,
            is_maximized,
            netease_api,
            netease_song_detail,
            netease_artist_detail,
            netease_url,
            netease_lrc,
            netease_lrc_detail,
            netease_daily_recommend,
            netease_personal_fm,
            netease_like_song,
            netease_liked_songs,
            netease_report_play,
            netease_comments,
            netease_similar_songs,
            netease_album_detail,
            netease_artist_songs,
            netease_artist_albums,
            netease_similar_artists,
            netease_artist_desc,
            netease_artist_subscribe,
            netease_album_subscribe,
            netease_mv_subscribe,
            netease_playlist_detail,
            netease_playlist_subscribe,
            netease_playlist_subscribers,
            netease_playlist_catalogue,
            netease_playlist_highquality,
            netease_playlist_create,
            netease_playlist_update,
            netease_playlist_delete,
            netease_playlist_tracks,
            netease_comment_post,
            netease_comment_like,
            netease_play_record,
            netease_cloud_songs,
            netease_user_info,
            netease_user_playlists_of,
            netease_user_follows,
            netease_user_followeds,
            netease_user_follow,
            netease_search_hot,
            netease_search_suggest,
            netease_new_songs,
            netease_personalized_mv,
            netease_private_content,
            netease_search,
            qishui_search,
            qishui_song_detail,
            qishui_lrc_detail,
            qishui_audio_url,
            qishui_proxy_image,
            netease_search_playlists,
            netease_search_mvs,
            netease_mv_detail,
            netease_mv_url,
            bilibili_search,
            bilibili_video_detail,
            bilibili_play_url,
            netease_recommend,
            netease_toplist,
            pick_folder,
            import_custom_font,
            remove_custom_font,
            import_custom_background,
            remove_custom_background,
            get_app_version,
            check_update,
            download_and_install_update,
            fetch_audio_data,
            ne_qrkey,
            ne_qrlogin,
            netease_url_with_cookie,
            netease_user_playlists,
            netease_user_detail,
            audio_play_url,
            audio_prefetch,
            audio_play_file,
            audio_play_bytes,
            audio_pause,
            audio_resume,
            audio_stop,
            audio_set_volume,
            audio_set_speed,
            audio_list_output_devices,
            audio_default_output_device,
            audio_output_snapshot,
            audio_cache_wait,
            audio_set_output_device,
            audio_set_eq,
            audio_set_quality,
            audio_set_effect_chain,
            audio_get_position,
            audio_is_paused,
            audio_is_empty,
            audio_get_duration,
            audio_get_state,
            audio_seek,
            audio_set_duration,
            cache_get_info,
            cache_clear,
            cache_set_max_size,
            cache_test,
            local_ai::local_ai_status,
            local_ai::local_ai_download_embedding,
            local_ai::local_ai_download_yamnet,
            local_ai::local_ai_download_state,
            local_ai::local_ai_pick_model_root,
            local_ai::local_ai_semantic_search,
            local_ai::local_ai_analyze_mood,
            local_ai::local_ai_align_lyrics,
            register_shortcut,
            unregister_shortcut,
            unregister_all_shortcuts,
            float_lyric_window::float_lyric_show,
            float_lyric_window::float_lyric_hide,
            float_lyric_window::float_lyric_is_open,
            float_lyric_window::float_lyric_set_locked,
            float_lyric_window::float_lyric_set_wallpaper,
            float_lyric_window::float_lyric_set_click_through,
            float_lyric_window::pv_wall_show,
            float_lyric_window::pv_wall_hide,
            float_lyric_window::pv_wall_is_open,
            plugin::commands::plugin_scan,
            plugin::commands::plugin_set_enabled,
            plugin::commands::plugin_uninstall,
            plugin::commands::plugin_dir,
            plugin::commands::plugin_emit_event,
            plugin::commands::plugin_reload,
            plugin::commands::plugin_install_local,
            plugin::commands::plugin_install_url,
            plugin::commands::plugin_get_ui_state,
            plugin::commands::plugin_get_settings,
            plugin::commands::plugin_set_settings,
            // 设置面板改为声明式表单，不再读取插件内资源文件
            plugin::commands::plugin_get_logs,
            plugin::commands::plugin_clear_logs,
            plugin::commands::plugin_open_dir,
            plugin::commands::plugin_music_providers,
            plugin::commands::plugin_music_call,
            style_plugins::style_wall_themes_scan,
            set_levels_stream_enabled,
            style_plugins::style_wall_themes_dir,
            style_plugins::style_wall_themes_open_dir,
        ])
        .manage(Mutex::new(AudioEngine::new()))
        .manage(HotkeyMap(Mutex::new(HashMap::new())))
        .manage(DownloadManager::default())
        .manage(PlayControl::default())
        .setup(|app| {
            // WASM 插件宿主：扫描 plugins/ 并加载已启用的插件
            app.manage(plugin::init(app.handle()));

            // 窗口已改为不透明（省掉 DWM 逐像素透明合成），圆角交给 Win11 原生 DWM 圆角
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                apply_native_rounded_corners(&window);
            }
            // 初始化音频缓存（内存版：不写磁盘、不占 C 盘，默认上限 64MB ≈ 6~8 首歌）
            app.manage(MemoryAudioCache::new(64));
            // 系统托盘菜单
            let show_item = MenuItemBuilder::with_id("show", "打开 ML Player").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "退出").build(app)?;
            let menu = MenuBuilder::new(app)
                .items(&[&show_item, &quit_item])
                .build()?;

            let _tray = TrayIconBuilder::with_id("main-tray")
                .tooltip("ML Player")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = win.unminimize();
                        }
                    }
                    "quit" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.close();
                        }
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(200));
                            app_handle.exit(0);
                        });
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    // 左键点击托盘图标打开窗口
                    if let tauri::tray::TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, .. } = event {
                        if let Some(win) = tray.app_handle().get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = win.unminimize();
                        }
                    }
                })
                .build(app)?;

            // 检查启动参数（文件关联打开）
            let args: Vec<String> = std::env::args().collect();
            if args.len() > 1 {
                let file_path = args[1].clone();
                if std::path::Path::new(&file_path).exists() {
                    let app_handle = app.handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(2000));
                        let _ = app_handle.emit("open-file", file_path);
                    });
                }
            }

            // SMTC 系统媒体控制事件转发给前端
            let app_handle = app.handle().clone();
            app.media().set_event_handler(move |event| {
                let _ = app_handle.emit("media://event", event);
            });

            // 30Hz 音频电平 + 频谱/波形广播，10Hz 播放进度：歌词页 PV 与动效订阅
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut tick: u32 = 0;
                let mut silent_tick: u32 = 0;
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(33));
                    tick = tick.wrapping_add(1);
                    // 没有窗口需要电平/频谱时直接休眠，避免 30Hz 空推给前端主线程
                    if !levels_stream_needed() {
                        continue;
                    }
                    let engine = app_handle.state::<Mutex<AudioEngine>>();
                    let Ok(eng) = engine.lock() else { continue };
                    if eng.is_empty() || eng.is_paused() {
                        // 暂停/停止时电平归零，避免歌词页动效停在最后一次的亮度
                        // 只在刚暂停的头几帧广播，避免长期空转占带宽
                        silent_tick = silent_tick.saturating_add(1);
                        if silent_tick <= 5 {
                            let _ = app_handle.emit("player://levels", serde_json::json!({
                                "level": 0.0, "bass": 0.0, "treble": 0.0,
                                "left": 0.0, "right": 0.0, "pan": 0.0,
                                "spectrum": [], "wave": [],
                            }));
                        }
                        continue;
                    }
                    silent_tick = 0;
                    if tick % 3 == 0 {
                        let _ = app_handle.emit("player://progress", serde_json::json!({
                            "position": eng.get_position(),
                            "duration": eng.get_duration(),
                        }));
                    }
                    let levels = eng.levels();
                    let _ = app_handle.emit("player://levels", serde_json::json!({
                        "level": levels.level,
                        "bass": levels.bass,
                        "treble": levels.treble,
                        "left": levels.left,
                        "right": levels.right,
                        "pan": levels.pan,
                        "spectrum": levels.spectrum,
                        "wave": levels.wave,
                    }));
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭按钮最小化到托盘而不是退出
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            // 悬浮歌词窗几何持久化
            if window.label() == float_lyric_window::FLOAT_LABEL {
                if matches!(
                    event,
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)
                ) {
                    float_lyric_window::save_geometry(
                        &window.app_handle(),
                        window,
                    );
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("ML Player 启动失败");
}


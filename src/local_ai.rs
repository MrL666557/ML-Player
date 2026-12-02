// 本地 AI 能力（P2/P3/P1.5）
//
// - P2 语义找歌：bge-small-zh-v1.5（ONNX，int8 量化）文本嵌入 + 余弦相似度
// - P3 情绪分析：先做本地 DSP（能量/频谱/节拍/调式），再用 YAMNet（ONNX）音频事件
//   模型识别 Happy/Sad/Tender/Exciting/Angry/Scary 等情绪类，与 DSP 结果融合，
//   得到更准确的效价/唤醒度，并产出音乐风格标签
// - P1.5 词级对齐：用音频能量包络给 LRC 行内每个词分配时间戳
//
// 除首次下载模型外不联网；推理全部在本机完成。

use std::cmp::Ordering;
use std::collections::HashMap;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use rodio::Source;
use tauri::{Emitter, Manager};

use crate::audio_cache::MemoryAudioCache;

const MODEL_SUBDIR: &str = "bge-small-zh";
/// 默认模型目录名，放在程序安装目录下
const MODEL_DIR_NAME: &str = "ml-model";
const ONNX_FILE: &str = "model.onnx";
const VOCAB_FILE: &str = "vocab.txt";
const MAX_SEQ_LEN: usize = 96;

/// Xenova 的 Transformers.js 模型仓库：优先国内镜像，再回退 Hugging Face 官方。
/// ModelScope 没有对应的 Xenova 仓库，不能使用同名路径拼接。
const MIRRORS: [&str; 2] = [
    "https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main",
    "https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main",
];

// ---- YAMNet 情绪模型 ----
const YAMNET_SUBDIR: &str = "yamnet";
const YAMNET_ONNX: &str = "yamnet.onnx";
const YAMNET_LABELS: &str = "yamnet_class_map.csv";
/// 采样率：YAMNet 训练于 16kHz
const YAMNET_SR: usize = 16000;
/// 一帧 0.975s = 15600 样本
const YAMNET_FRAME: usize = 15600;
/// 用于情绪推理的音频时长（秒），过长会拖慢分析
const YAMNET_SECS: usize = 12;
/// YAMNet 输出类别数
const YAMNET_CLASSES: usize = 521;

/// YAMNet 下载源：modelscope 未镜像该仓库，用 hf-mirror 为主
const YAMNET_MIRRORS: [&str; 2] = [
    "https://hf-mirror.com/jafet21/yamnetonnx/resolve/main",
    "https://huggingface.co/jafet21/yamnetonnx/resolve/main",
];

// ===================== 目录与状态 =====================

/// 模型存储配置：仅记录模型根目录（路径字符串很小）
const STORAGE_CFG: &str = "local_ai_storage.json";

fn storage_cfg_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(STORAGE_CFG))
}

fn read_root_override(app: &tauri::AppHandle) -> Option<PathBuf> {
    let path = storage_cfg_path(app).ok()?;
    let txt = std::fs::read_to_string(path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&txt).ok()?;
    let s = v.get("modelRoot")?.as_str()?.trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(PathBuf::from(s))
    }
}

fn write_root_override(app: &tauri::AppHandle, root: &std::path::Path) -> Result<(), String> {
    let path = storage_cfg_path(app)?;
    let txt = serde_json::json!({ "modelRoot": root.to_string_lossy() }).to_string();
    std::fs::write(path, txt).map_err(|e| format!("保存模型位置失败：{e}"))
}

fn is_c_drive(path: &std::path::Path) -> bool {
    let s = path.to_string_lossy().to_ascii_uppercase();
    s.starts_with("C:")
}

fn is_writable_dir(dir: &std::path::Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write_probe");
    let ok = std::fs::write(&probe, b"ok").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

fn install_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(std::env::temp_dir)
}

/// 安装目录不可写时的退路：非 C 盘可写目录
fn fallback_root() -> Option<PathBuf> {
    for letter in b'D'..=b'Z' {
        let dir = PathBuf::from(format!("{}:\\", letter as char))
            .join("MLPlayerData")
            .join("local_ai");
        if is_writable_dir(&dir) {
            return Some(dir);
        }
    }
    None
}

/// 递归移动目录（跨盘时 rename 会失败，退化为复制后删除）
fn move_tree(src: &std::path::Path, dst: &std::path::Path) {
    if !src.exists() {
        return;
    }
    if std::fs::create_dir_all(dst).is_err() {
        return;
    }
    if let Ok(entries) = std::fs::read_dir(src) {
        for entry in entries.flatten() {
            let from = entry.path();
            let to = dst.join(entry.file_name());
            if to.exists() {
                continue;
            }
            if std::fs::rename(&from, &to).is_ok() {
                continue;
            }
            if from.is_dir() {
                move_tree(&from, &to);
            } else if std::fs::copy(&from, &to).is_ok() {
                let _ = std::fs::remove_file(&from);
            }
        }
    }
    let _ = std::fs::remove_dir(src);
}

/// 把旧位置（C 盘应用数据 / 旧版自动选盘目录）里的模型搬到新目录
fn migrate_legacy(app: &tauri::AppHandle, target: &std::path::Path) {
    let mut olds: Vec<PathBuf> = Vec::new();
    if let Ok(p) = app.path().app_data_dir() {
        olds.push(p.join("local_ai"));
    }
    for letter in b'D'..=b'Z' {
        olds.push(
            PathBuf::from(format!("{}:\\", letter as char))
                .join("MLPlayerData")
                .join("local_ai"),
        );
    }
    for old in olds {
        if old == target || !old.exists() {
            continue;
        }
        for sub in [MODEL_SUBDIR, YAMNET_SUBDIR] {
            let src = old.join(sub);
            if src.exists() {
                move_tree(&src, &target.join(sub));
            }
        }
        // 手动散放在根目录的模型文件也一并搬过来
        if let Ok(entries) = std::fs::read_dir(&old) {
            for entry in entries.flatten() {
                let from = entry.path();
                if !from.is_file() {
                    continue;
                }
                let to = target.join(entry.file_name());
                if to.exists() {
                    continue;
                }
                if std::fs::rename(&from, &to).is_err() && std::fs::copy(&from, &to).is_ok() {
                    let _ = std::fs::remove_file(&from);
                }
            }
        }
        let _ = std::fs::remove_dir(&old);
    }
}

static ROOT: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn root_cell() -> &'static Mutex<Option<PathBuf>> {
    ROOT.get_or_init(|| Mutex::new(None))
}

fn resolve_root(app: &tauri::AppHandle) -> PathBuf {
    if let Some(p) = read_root_override(app) {
        if is_writable_dir(&p) {
            return p;
        }
    }
    // 默认：安装目录下的 ml-model
    let install = install_dir().join(MODEL_DIR_NAME);
    if is_writable_dir(&install) {
        return install;
    }
    if let Some(p) = fallback_root() {
        return p;
    }
    app.path()
        .app_data_dir()
        .ok()
        .map(|p| p.join(MODEL_DIR_NAME))
        .unwrap_or_else(|| std::env::temp_dir().join(MODEL_DIR_NAME))
}

/// 模型根目录：进程内只解析一次，保证下载与校验用的是同一路径
fn local_ai_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let cell = root_cell();
    let mut guard = cell.lock().map_err(|_| "模型目录锁异常".to_string())?;
    if guard.is_none() {
        let root = resolve_root(app);
        std::fs::create_dir_all(&root)
            .map_err(|e| format!("无法创建模型目录 {}：{e}", root.display()))?;
        migrate_legacy(app, &root);
        *guard = Some(root);
    }
    guard
        .clone()
        .ok_or_else(|| "模型目录未初始化".to_string())
}

fn model_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = local_ai_root(app)?.join(MODEL_SUBDIR);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn yamnet_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = local_ai_root(app)?.join(YAMNET_SUBDIR);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// 自动识别到的模型文件（用户手动放进 ml-model 目录也能直接生效）
#[derive(Default, Clone)]
struct FoundModels {
    embed_onnx: Option<PathBuf>,
    embed_vocab: Option<PathBuf>,
    yamnet_onnx: Option<PathBuf>,
    yamnet_labels: Option<PathBuf>,
}

fn size_of(p: &Option<PathBuf>) -> u64 {
    p.as_ref()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len())
        .unwrap_or(0)
}

fn collect_files(dir: &std::path::Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 3 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_files(&p, depth + 1, out);
        } else if p.is_file() {
            out.push(p);
        }
    }
}

fn parent_name(p: &std::path::Path) -> String {
    p.parent()
        .and_then(|d| d.file_name())
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

/// 在模型目录里递归找 .onnx / .csv / vocab.txt，按文件名和所在子目录归类
fn locate_models(root: &std::path::Path) -> FoundModels {
    let mut files: Vec<PathBuf> = Vec::new();
    collect_files(root, 0, &mut files);
    let mut found = FoundModels::default();
    for p in files {
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let dir = parent_name(&p);
        if name.ends_with(".onnx") {
            let is_yamnet = name.contains("yamnet") || dir.contains("yamnet");
            if is_yamnet {
                if size_of(&found.yamnet_onnx) < std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0) {
                    found.yamnet_onnx = Some(p);
                }
            } else if name.contains("bge")
                || name.contains("quantized")
                || name.contains("int8")
                || name == ONNX_FILE
            {
                if size_of(&found.embed_onnx) < std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0) {
                    found.embed_onnx = Some(p);
                }
            }
        } else if name.ends_with(".csv") && (name.contains("class_map") || name.contains("yamnet")) {
            found.yamnet_labels = Some(p);
        } else if name == VOCAB_FILE {
            found.embed_vocab = Some(p);
        }
    }
    found
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiStatus {
    pub embed_ready: bool,
    pub embed_bytes: u64,
    pub mood_onxx_ready: bool,
    pub mood_onxx_bytes: u64,
    pub model_dir: String,
    pub root_dir: String,
}

fn status_of(app: &tauri::AppHandle) -> Result<LocalAiStatus, String> {
    let root = local_ai_root(app)?;
    let found = locate_models(&root);
    let embed_bytes = size_of(&found.embed_onnx);
    let yamnet_bytes = size_of(&found.yamnet_onnx);
    Ok(LocalAiStatus {
        embed_ready: embed_bytes > 1_000_000
            && found.embed_vocab.is_some()
            && size_of(&found.embed_vocab) > 10_000,
        embed_bytes,
        mood_onxx_ready: yamnet_bytes > 1_000_000
            && found.yamnet_labels.is_some()
            && size_of(&found.yamnet_labels) > 1_000,
        mood_onxx_bytes: yamnet_bytes,
        model_dir: root.to_string_lossy().to_string(),
        root_dir: root.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn local_ai_status(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    status_of(&app)
}

/// 手动指定模型存储目录（拒绝 C 盘），并把已下载的模型搬迁过去
#[tauri::command]
pub async fn local_ai_pick_model_root(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("选择模型存储文件夹")
        .pick_folder()
        .await;
    let Some(folder) = picked else {
        return status_of(&app);
    };
    let target = PathBuf::from(folder.path());
    if is_c_drive(&target) {
        return Err("请不要选择 C 盘目录".to_string());
    }
    let old = local_ai_root(&app)?;
    std::fs::create_dir_all(&target)
        .map_err(|e| format!("无法创建目录（可能没有写入权限）：{e}"))?;
    if old != target {
        for sub in [MODEL_SUBDIR, YAMNET_SUBDIR] {
            let src = old.join(sub);
            if src.exists() {
                move_tree(&src, &target.join(sub));
            }
        }
    }
    write_root_override(&app, &target)?;
    // 切换目录后让已加载的模型失效，下次按新路径重新加载
    if let Ok(mut g) = root_cell().lock() {
        *g = Some(target);
    }
    if let Some(cell) = EMBED.get() {
        if let Ok(mut g) = cell.lock() {
            *g = None;
        }
    }
    if let Some(cell) = YAMNET.get() {
        if let Ok(mut g) = cell.lock() {
            *g = None;
        }
    }
    status_of(&app)
}

// ===================== 模型下载 =====================

async fn download_to(
    app: &tauri::AppHandle,
    url: &str,
    dest: &PathBuf,
    kind: &str,
) -> Result<u64, String> {
    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;

    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 ML-Player")
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);

    let tmp = dest.with_extension("part");
    let mut file = tokio::fs::File::create(&tmp)
        .await
        .map_err(|e| format!("创建文件失败：{e}"))?;
    let mut stream = resp.bytes_stream();
    let mut done: u64 = 0;
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            format!("下载中断：{e}")
        })?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("写入失败：{e}"))?;
        done += chunk.len() as u64;
        if last_emit.elapsed().as_millis() > 160 {
            last_emit = std::time::Instant::now();
            dl_set(kind, done, total, false, None);
            let _ = app.emit(
                "local_ai://progress",
                serde_json::json!({ "kind": kind, "downloaded": done, "total": total }),
            );
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);

    if done < 1024 {
        let _ = std::fs::remove_file(&tmp);
        return Err("下载内容为空".to_string());
    }
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&tmp, dest).map_err(|e| format!("保存失败：{e}"))?;
    dl_set(kind, done, done, true, None);
    let _ = app.emit(
        "local_ai://progress",
        serde_json::json!({ "kind": kind, "downloaded": done, "total": done, "done": true }),
    );
    Ok(done)
}

// ===================== 后台下载进度 =====================

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DlState {
    pub kind: String,
    pub label: String,
    pub downloaded: u64,
    pub total: u64,
    pub done: bool,
    pub error: Option<String>,
}

static DL: OnceLock<Mutex<HashMap<String, DlState>>> = OnceLock::new();

fn dl_cell() -> &'static Mutex<HashMap<String, DlState>> {
    DL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn dl_label(kind: &str) -> &'static str {
    match kind {
        "embed-model" => "语义模型",
        "embed-vocab" => "语义词表",
        "yamnet-model" => "情绪模型",
        "yamnet-labels" => "情绪标签表",
        _ => "模型",
    }
}

fn dl_set(kind: &str, downloaded: u64, total: u64, done: bool, error: Option<String>) {
    if let Ok(mut m) = dl_cell().lock() {
        m.insert(
            kind.to_string(),
            DlState {
                kind: kind.to_string(),
                label: dl_label(kind).to_string(),
                downloaded,
                total,
                done,
                error,
            },
        );
    }
}

fn dl_running(prefix: &str) -> bool {
    dl_cell()
        .lock()
        .map(|m| m.values().any(|s| s.kind.starts_with(prefix) && !s.done))
        .unwrap_or(false)
}

/// 查询当前下载进度（关闭设置面板后仍能读取）
#[tauri::command]
pub fn local_ai_download_state() -> Vec<DlState> {
    dl_cell()
        .lock()
        .map(|m| m.values().cloned().collect())
        .unwrap_or_default()
}

async fn download_embedding_impl(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = model_dir(app)?;
    // onnx 在仓库的 onnx/ 子目录下，本地统一存为 model.onnx
    for (remote, name, kind) in [
        ("onnx/model_quantized.onnx", ONNX_FILE, "embed-model"),
        ("vocab.txt", VOCAB_FILE, "embed-vocab"),
    ] {
        let dest = dir.join(name);
        let min_size = if name == ONNX_FILE { 1_000_000 } else { 10_000 };
        let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
        if size > min_size {
            dl_set(kind, size, size, true, None);
            continue;
        }
        let mut last_err = String::new();
        let mut ok = false;
        for base in MIRRORS {
            let url = format!("{base}/{remote}");
            match download_to(app, &url, &dest, kind).await {
                Ok(_) => {
                    ok = true;
                    break;
                }
                Err(e) => last_err = format!("{url}：{e}"),
            }
        }
        if !ok {
            dl_set(kind, 0, 0, true, Some(last_err.clone()));
            let _ = app.emit(
                "local_ai://progress",
                serde_json::json!({ "kind": kind, "error": last_err }),
            );
            return Err(format!("模型下载失败：{last_err}"));
        }
    }
    let st = status_of(app)?;
    if !st.embed_ready {
        return Err("模型文件校验失败，请确认 ml-model 目录可写".to_string());
    }
    Ok(())
}

/// 后台下载语义模型：立即返回，进度通过事件/`local_ai_download_state` 获取
#[tauri::command]
pub fn local_ai_download_embedding(app: tauri::AppHandle) -> Result<(), String> {
    if dl_running("embed") {
        return Ok(());
    }
    for kind in ["embed-model", "embed-vocab"] {
        dl_set(kind, 0, 0, false, None);
    }
    tauri::async_runtime::spawn(async move {
        let err = download_embedding_impl(&app).await.err();
        let _ = app.emit(
            "local_ai://done",
            serde_json::json!({ "group": "embed", "error": err }),
        );
    });
    Ok(())
}

async fn download_yamnet_impl(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = yamnet_dir(app)?;
    for (remote, name, kind, min_size) in [
        ("yamnet.onnx", YAMNET_ONNX, "yamnet-model", 1_000_000u64),
        ("yamnet_class_map.csv", YAMNET_LABELS, "yamnet-labels", 10_000u64),
    ] {
        let dest = dir.join(name);
        let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
        if size > min_size {
            dl_set(kind, size, size, true, None);
            continue;
        }
        let mut last_err = String::new();
        let mut ok = false;
        for base in YAMNET_MIRRORS {
            let url = format!("{base}/{remote}");
            match download_to(app, &url, &dest, kind).await {
                Ok(_) => {
                    ok = true;
                    break;
                }
                Err(e) => last_err = format!("{url}：{e}"),
            }
        }
        if !ok {
            dl_set(kind, 0, 0, true, Some(last_err.clone()));
            let _ = app.emit(
                "local_ai://progress",
                serde_json::json!({ "kind": kind, "error": last_err }),
            );
            return Err(format!("模型下载失败：{last_err}"));
        }
    }
    let st = status_of(app)?;
    if !st.mood_onxx_ready {
        return Err("模型文件校验失败，请确认 ml-model 目录可写".to_string());
    }
    Ok(())
}

/// 后台下载情绪模型：立即返回，关闭设置面板也不会中断
#[tauri::command]
pub fn local_ai_download_yamnet(app: tauri::AppHandle) -> Result<(), String> {
    if dl_running("yamnet") {
        return Ok(());
    }
    for kind in ["yamnet-model", "yamnet-labels"] {
        dl_set(kind, 0, 0, false, None);
    }
    tauri::async_runtime::spawn(async move {
        let err = download_yamnet_impl(&app).await.err();
        let _ = app.emit(
            "local_ai://done",
            serde_json::json!({ "group": "yamnet", "error": err }),
        );
    });
    Ok(())
}

// ===================== BERT WordPiece 分词 =====================

struct BertTokenizer {
    vocab: HashMap<String, i64>,
    cls: i64,
    sep: i64,
    unk: i64,
}

fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF | 0x3040..=0x30FF)
}

fn is_punct(c: char) -> bool {
    c.is_ascii_punctuation()
        || matches!(
            c,
            '，' | '。' | '！' | '？' | '；' | '：' | '、' | '“' | '”' | '‘' | '’' | '（' | '）'
                | '《' | '》' | '…' | '—' | '·' | '「' | '」' | '【' | '】' | '～'
        )
}

impl BertTokenizer {
    fn load(path: &std::path::Path) -> Result<Self, String> {
        let txt = std::fs::read_to_string(path).map_err(|e| format!("读取词表失败：{e}"))?;
        let mut vocab = HashMap::new();
        for (i, line) in txt.lines().enumerate() {
            vocab.insert(line.trim_end_matches('\r').to_string(), i as i64);
        }
        if vocab.len() < 1000 {
            return Err("词表文件不完整".to_string());
        }
        let cls = *vocab.get("[CLS]").unwrap_or(&101);
        let sep = *vocab.get("[SEP]").unwrap_or(&102);
        let unk = *vocab.get("[UNK]").unwrap_or(&100);
        Ok(Self { vocab, cls, sep, unk })
    }

    fn wordpiece(&self, word: &str) -> Vec<i64> {
        let chars: Vec<char> = word.chars().collect();
        if chars.is_empty() {
            return Vec::new();
        }
        if chars.len() > 100 {
            return vec![self.unk];
        }
        let mut out = Vec::new();
        let mut start = 0usize;
        while start < chars.len() {
            let mut end = chars.len();
            let mut found: Option<(i64, usize)> = None;
            while start < end {
                let mut sub: String = chars[start..end].iter().collect();
                if start > 0 {
                    sub = format!("##{sub}");
                }
                if let Some(&id) = self.vocab.get(&sub) {
                    found = Some((id, end));
                    break;
                }
                end -= 1;
            }
            match found {
                Some((id, next)) => {
                    out.push(id);
                    start = next;
                }
                None => {
                    out.push(self.unk);
                    start += 1;
                }
            }
        }
        out
    }

    fn push_latin(&self, latin: &mut String, ids: &mut Vec<i64>) {
        if latin.is_empty() {
            return;
        }
        let w = latin.to_lowercase();
        ids.extend(self.wordpiece(&w));
        latin.clear();
    }

    /// 返回未补齐的 (input_ids, attention_mask)
    fn encode(&self, text: &str, max_len: usize) -> (Vec<i64>, Vec<i64>) {
        let mut ids: Vec<i64> = Vec::with_capacity(max_len);
        ids.push(self.cls);
        let mut latin = String::new();
        for c in text.chars() {
            if c.is_whitespace() {
                self.push_latin(&mut latin, &mut ids);
            } else if is_cjk(c) || is_punct(c) {
                self.push_latin(&mut latin, &mut ids);
                ids.extend(self.wordpiece(&c.to_string()));
            } else {
                latin.push(c);
            }
            if ids.len() >= max_len - 1 {
                break;
            }
        }
        self.push_latin(&mut latin, &mut ids);
        if ids.len() > max_len - 1 {
            ids.truncate(max_len - 1);
        }
        ids.push(self.sep);
        let mask = vec![1i64; ids.len()];
        (ids, mask)
    }
}

// ===================== ONNX 会话 =====================

struct EmbedModel {
    session: ort::session::Session,
    tokenizer: BertTokenizer,
    has_token_type: bool,
    out_index: usize,
}

fn ort_env() -> Result<&'static ort::environment::Environment, String> {
    static ENV: OnceLock<ort::environment::Environment> = OnceLock::new();
    if let Some(env) = ENV.get() {
        return Ok(env);
    }
    let env = ort::init()
        .build()
        .map_err(|e| format!("ONNX Runtime 初始化失败：{e}"))?;
    let _ = ENV.set(env);
    ENV.get().ok_or("ONNX Runtime 初始化失败".to_string())
}

fn load_embed_model(app: &tauri::AppHandle) -> Result<EmbedModel, String> {
    let root = local_ai_root(app)?;
    let found = locate_models(&root);
    match (found.embed_onnx, found.embed_vocab) {
        (Some(onnx), Some(vocab)) => build_embed_model(&onnx, &vocab),
        _ => Err("本地语义模型未下载".to_string()),
    }
}

fn build_embed_model(onnx: &std::path::Path, vocab: &std::path::Path) -> Result<EmbedModel, String> {
    let env = ort_env()?;
    let session = ort::session::Session::builder(env)
        .map_err(|e| format!("创建会话失败：{e}"))?
        .with_intra_threads(4)
        .map_err(|e| format!("设置线程数失败：{e}"))?
        .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level3)
        .map_err(|e| format!("设置优化级别失败：{e}"))?
        .commit_from_file(onnx)
        .map_err(|e| format!("加载模型失败：{e}"))?;

    let input_names: Vec<String> = session
        .inputs()
        .iter()
        .map(|i| i.name().to_string())
        .collect();
    if !input_names.iter().any(|n| n.contains("input_ids"))
        || !input_names.iter().any(|n| n.contains("attention_mask"))
    {
        return Err(format!("模型输入不符合预期：{input_names:?}"));
    }
    let has_token_type = input_names.iter().any(|n| n.contains("token_type_ids"));

    let mut out_index = 0usize;
    for (i, o) in session.outputs().iter().enumerate() {
        let n = o.name().to_ascii_lowercase();
        if n.contains("last_hidden") || n.contains("token_embeddings") {
            out_index = i;
            break;
        }
    }

    Ok(EmbedModel {
        session,
        tokenizer: BertTokenizer::load(vocab)?,
        has_token_type,
        out_index,
    })
}

fn l2_normalize(v: &mut [f32]) {
    let mut sum = 0.0f32;
    for x in v.iter() {
        sum += x * x;
    }
    let norm = sum.sqrt();
    if norm > 1e-6 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

impl EmbedModel {
    fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let mut out = Vec::with_capacity(texts.len());
        for chunk in texts.chunks(8) {
            let batch: Vec<(Vec<i64>, Vec<i64>)> = chunk
                .iter()
                .map(|t| self.tokenizer.encode(t, MAX_SEQ_LEN))
                .collect();
            let seq_len = batch
                .iter()
                .map(|(ids, _)| ids.len())
                .max()
                .unwrap_or(8)
                .max(8);
            let b = batch.len();
            let mut ids = Vec::with_capacity(b * seq_len);
            let mut mask = Vec::with_capacity(b * seq_len);
            for (mut id, mut mk) in batch {
                id.resize(seq_len, 0);
                mk.resize(seq_len, 0);
                ids.extend(id);
                mask.extend(mk);
            }
            let shape = vec![b as i64, seq_len as i64];
            let ids_t = ort::value::Tensor::from_array((shape.clone(), ids))
                .map_err(|e| format!("构造张量失败：{e}"))?;
            let mask_t = ort::value::Tensor::from_array((shape.clone(), mask.clone()))
                .map_err(|e| format!("构造张量失败：{e}"))?;
            let zeros = vec![0i64; b * seq_len];
            let type_t = ort::value::Tensor::from_array((shape.clone(), zeros))
                .map_err(|e| format!("构造张量失败：{e}"))?;

            let outputs = if self.has_token_type {
                self.session
                    .run(ort::inputs![
                        "input_ids" => &ids_t,
                        "attention_mask" => &mask_t,
                        "token_type_ids" => &type_t
                    ])
                    .map_err(|e| format!("推理失败：{e}"))?
            } else {
                self.session
                    .run(ort::inputs![
                        "input_ids" => &ids_t,
                        "attention_mask" => &mask_t
                    ])
                    .map_err(|e| format!("推理失败：{e}"))?
            };
            let value = &outputs[self.out_index];
            let arr = value
                .try_extract_array::<f32>()
                .map_err(|e| format!("读取输出失败：{e}"))?;
            let shp = arr.shape().to_vec();
            let data = arr
                .as_slice()
                .ok_or_else(|| "模型输出不是连续内存".to_string())?;

            if shp.len() == 2 {
                let dim = *shp.get(1).unwrap_or(&0);
                for i in 0..b {
                    let mut v = data[i * dim..(i + 1) * dim].to_vec();
                    l2_normalize(&mut v);
                    out.push(v);
                }
            } else if shp.len() == 3 {
                let seq = *shp.get(1).unwrap_or(&0);
                let dim = *shp.get(2).unwrap_or(&0);
                // BGE 系列以 [CLS] 位置（第一个 token）的隐状态作为句向量
                for i in 0..b {
                    let base = i * seq * dim;
                    if base + dim > data.len() {
                        return Err("模型输出尺寸异常".to_string());
                    }
                    let mut v = data[base..base + dim].to_vec();
                    l2_normalize(&mut v);
                    out.push(v);
                }
            } else {
                return Err(format!("模型输出维度异常：{shp:?}"));
            }
        }
        Ok(out)
    }
}

// 全局会话（首次使用时加载）
static EMBED: OnceLock<Mutex<Option<EmbedModel>>> = OnceLock::new();

fn with_embed<T>(
    app: &tauri::AppHandle,
    f: impl FnOnce(&mut EmbedModel) -> Result<T, String>,
) -> Result<T, String> {
    let cell = EMBED.get_or_init(|| Mutex::new(None));
    let mut guard = cell.lock().map_err(|_| "模型锁异常".to_string())?;
    if guard.is_none() {
        *guard = Some(load_embed_model(app)?);
    }
    let model = guard.as_mut().ok_or("模型未就绪")?;
    f(model)
}

fn cache_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(local_ai_root(app)?.join("embed_cache.json"))
}

fn load_embed_cache(app: &tauri::AppHandle) -> HashMap<String, Vec<f32>> {
    let Ok(path) = cache_path(app) else {
        return HashMap::new();
    };
    let Ok(txt) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str(&txt).unwrap_or_default()
}

fn save_embed_cache(app: &tauri::AppHandle, map: &HashMap<String, Vec<f32>>) {
    let Ok(path) = cache_path(app) else { return };
    if let Ok(txt) = serde_json::to_string(map) {
        let _ = std::fs::write(path, txt);
    }
}

#[derive(serde::Serialize, Clone)]
pub struct SemanticHit {
    pub i: usize,
    pub score: f32,
}

/// 本地语义搜索：对 query 与候选文本做嵌入，返回余弦相似度最高的下标
#[tauri::command]
pub async fn local_ai_semantic_search(
    app: tauri::AppHandle,
    query: String,
    items: Vec<String>,
    top_k: Option<usize>,
) -> Result<Vec<SemanticHit>, String> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let top_k = top_k.unwrap_or(20).clamp(1, 100);
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        with_embed(&app, |model| {
            let mut cache = load_embed_cache(&app);
            let missing: Vec<String> = items
                .iter()
                .filter(|t| !cache.contains_key(*t))
                .cloned()
                .collect();
            if !missing.is_empty() {
                let vectors = model.embed(&missing)?;
                for (t, v) in missing.iter().zip(vectors.into_iter()) {
                    cache.insert(t.clone(), v);
                }
                // 缓存上限，避免无限增长
                if cache.len() > 6000 {
                    let extra = cache.len() - 6000;
                    let keys: Vec<String> = cache.keys().take(extra).cloned().collect();
                    for k in keys {
                        cache.remove(&k);
                    }
                }
                save_embed_cache(&app, &cache);
            }
            let query_vec = model.embed(std::slice::from_ref(&q))?.remove(0);

            let mut hits: Vec<SemanticHit> = Vec::with_capacity(items.len());
            for (i, t) in items.iter().enumerate() {
                let Some(v) = cache.get(t) else { continue };
                if v.len() != query_vec.len() {
                    continue;
                }
                let mut dot = 0.0f32;
                for k in 0..v.len() {
                    dot += v[k] * query_vec[k];
                }
                hits.push(SemanticHit { i, score: dot });
            }
            hits.sort_by(|a, b| {
                b.score
                    .partial_cmp(&a.score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            hits.truncate(top_k);
            Ok(hits)
        })
    })
    .await
    .map_err(|e| format!("搜索任务失败：{e}"))?
}

// ===================== YAMNet 情绪模型 =====================

/// 情绪类 display_name → (效价, 唤醒度, 中文标签)
/// 锚点参考 Russell 效价-唤醒度平面与音乐情绪标注惯例
const MOOD_NAME_ANCHORS: &[(&str, f32, f32, &str)] = &[
    ("Happy music", 0.85, 0.62, "欢快"),
    ("Sad music", 0.20, 0.30, "忧伤"),
    ("Tender music", 0.72, 0.25, "柔情"),
    ("Exciting music", 0.80, 0.90, "激昂"),
    ("Angry music", 0.25, 0.92, "愤怒"),
    ("Scary music", 0.30, 0.80, "惊悚"),
];

/// 风格类 display_name → 中文短标签（用于补充标签）
const GENRE_NAME_TAGS: &[(&str, &str)] = &[
    ("Pop music", "流行"),
    ("Hip hop music", "嘻哈"),
    ("Rock music", "摇滚"),
    ("Soul music", "灵魂"),
    ("Folk music", "民谣"),
    ("Classical music", "古典"),
    ("Electronic music", "电子"),
    ("Ambient music", "氛围"),
    ("New-age music", "新世纪"),
    ("Dance music", "舞曲"),
    ("Jazz", "爵士"),
    ("Country", "乡村"),
];

struct YamnetModel {
    session: ort::session::Session,
    #[allow(dead_code)]
    labels: Vec<Option<String>>,
    /// (类别索引, 效价, 唤醒度, 中文标签)
    mood_specs: Vec<(usize, f32, f32, String)>,
    /// (类别索引, 中文标签)
    genre_specs: Vec<(usize, String)>,
}

/// 解析一行 yamnet_class_map.csv：index,mid,display_name（name 可含逗号/引号）
fn parse_label_line(line: &str) -> Option<(usize, String)> {
    let mut it = line.splitn(3, ',');
    let idx: usize = it.next()?.trim().parse().ok()?;
    let _mid = it.next()?;
    let name = it.next()?.trim().trim_matches('"').to_string();
    if name.is_empty() {
        return None;
    }
    Some((idx, name))
}

fn find_label_idx(labels: &[Option<String>], name: &str) -> Option<usize> {
    labels
        .iter()
        .position(|l| l.as_ref().map(|s| s.eq_ignore_ascii_case(name)).unwrap_or(false))
}

impl YamnetModel {
    /// 输入 16kHz 单声道波形，返回 521 类平均概率
    fn classify(&mut self, waveform: &[f32]) -> Result<[f32; YAMNET_CLASSES], String> {
        if waveform.len() < YAMNET_FRAME {
            return Err("音频太短".to_string());
        }
        let shape: Vec<i64> = vec![waveform.len() as i64];
        let tensor = ort::value::Tensor::from_array((shape, waveform.to_vec()))
            .map_err(|e| format!("构造输入失败：{e}"))?;
        let outputs = self
            .session
            .run(ort::inputs!["waveform" => &tensor])
            .map_err(|e| format!("YAMNet 推理失败：{e}"))?;
        let arr = outputs[0]
            .try_extract_array::<f32>()
            .map_err(|e| format!("读取输出失败：{e}"))?;
        let shp = arr.shape();
        if shp.len() != 2 || shp[1] != YAMNET_CLASSES {
            return Err(format!("YAMNet 输出形状异常：{shp:?}"));
        }
        let n = shp[0];
        let data = arr.as_slice().ok_or("输出非连续内存")?;
        let mut avg = [0.0f32; YAMNET_CLASSES];
        // 逐帧 softmax 再跨帧平均，避免长音频中某帧数值过大主导
        for frame in 0..n {
            let base = frame * YAMNET_CLASSES;
            let mut max_v = f32::NEG_INFINITY;
            for k in 0..YAMNET_CLASSES {
                if data[base + k] > max_v {
                    max_v = data[base + k];
                }
            }
            let mut sum = 0.0f32;
            for k in 0..YAMNET_CLASSES {
                let e = (data[base + k] - max_v).exp();
                avg[k] += e;
                sum += e;
            }
            if sum > 1e-9 {
                for k in 0..YAMNET_CLASSES {
                    avg[k] /= sum;
                }
            }
        }
        if n > 0 {
            for v in avg.iter_mut() {
                *v /= n as f32;
            }
        }
        Ok(avg)
    }

    /// 从类别概率归纳出 ONNX 情绪：(效价, 唤醒度, 置信度, 标签)
    fn summarize(&mut self, waveform: &[f32]) -> Result<(f32, f32, f32, Vec<String>), String> {
        let probs = self.classify(waveform)?;
        let mut mass = 0.0f32;
        let mut vw = 0.0f32;
        let mut aw = 0.0f32;
        for (idx, v, a, _tag) in &self.mood_specs {
            let p = probs[*idx];
            mass += p;
            vw += p * v;
            aw += p * a;
        }
        let (valence, arousal) = if mass > 1e-6 {
            (vw / mass, aw / mass)
        } else {
            (0.5, 0.5)
        };

        let mut cand: Vec<(f32, String)> = Vec::new();
        for (idx, _v, _a, tag) in &self.mood_specs {
            cand.push((probs[*idx], tag.clone()));
        }
        for (idx, tag) in &self.genre_specs {
            cand.push((probs[*idx], tag.clone()));
        }
        cand.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));
        let tags: Vec<String> = cand
            .into_iter()
            .filter(|(p, _)| *p > 0.01)
            .take(4)
            .map(|(_, t)| t)
            .collect();

        Ok((valence.clamp(0.0, 1.0), arousal.clamp(0.0, 1.0), mass, tags))
    }
}

static YAMNET: OnceLock<Mutex<Option<YamnetModel>>> = OnceLock::new();

fn build_yamnet(onnx: &std::path::Path, csv: &std::path::Path) -> Result<YamnetModel, String> {
    let env = ort_env()?;
    let session = ort::session::Session::builder(env)
        .map_err(|e| format!("创建会话失败：{e}"))?
        .with_intra_threads(4)
        .map_err(|e| format!("设置线程数失败：{e}"))?
        .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level3)
        .map_err(|e| format!("设置优化级别失败：{e}"))?
        .commit_from_file(onnx)
        .map_err(|e| format!("加载模型失败：{e}"))?;

    let in_names: Vec<String> = session
        .inputs()
        .iter()
        .map(|i| i.name().to_string())
        .collect();
    if !in_names.iter().any(|n| n == "waveform") {
        return Err(format!("YAMNet 输入不符合预期：{in_names:?}"));
    }
    let out0 = session.outputs().first().map(|o| o.name().to_string());
    if out0.as_deref() != Some("output_0") {
        return Err(format!("YAMNet 输出不符合预期：{out0:?}"));
    }

    // 解析标签表，按名称定位情绪/风格类（不硬编码索引，兼容不同导出）
    let txt = std::fs::read_to_string(csv).map_err(|e| format!("读取标签表失败：{e}"))?;
    let mut labels: Vec<Option<String>> = Vec::new();
    for line in txt.lines() {
        if let Some((idx, name)) = parse_label_line(line) {
            if idx >= labels.len() {
                labels.resize(idx + 1, None);
            }
            labels[idx] = Some(name);
        }
    }
    if labels.len() < YAMNET_CLASSES {
        return Err("标签表不完整".to_string());
    }

    let mut mood_specs = Vec::new();
    for (name, v, a, tag) in MOOD_NAME_ANCHORS {
        if let Some(idx) = find_label_idx(&labels, name) {
            mood_specs.push((idx, *v, *a, (*tag).to_string()));
        }
    }
    if mood_specs.is_empty() {
        return Err("标签表中未找到情绪类别".to_string());
    }
    let mut genre_specs = Vec::new();
    for (name, tag) in GENRE_NAME_TAGS {
        if let Some(idx) = find_label_idx(&labels, name) {
            genre_specs.push((idx, (*tag).to_string()));
        }
    }

    Ok(YamnetModel {
        session,
        labels,
        mood_specs,
        genre_specs,
    })
}

fn load_yamnet_model(app: &tauri::AppHandle) -> Result<YamnetModel, String> {
    let root = local_ai_root(app)?;
    let found = locate_models(&root);
    match (found.yamnet_onnx, found.yamnet_labels) {
        (Some(onnx), Some(csv)) => build_yamnet(&onnx, &csv),
        _ => Err("YAMNet 模型未下载".to_string()),
    }
}

fn with_yamnet<T>(
    app: &tauri::AppHandle,
    f: impl FnOnce(&mut YamnetModel) -> Result<T, String>,
) -> Result<T, String> {
    let cell = YAMNET.get_or_init(|| Mutex::new(None));
    let mut guard = cell.lock().map_err(|_| "模型锁异常".to_string())?;
    if guard.is_none() {
        *guard = Some(load_yamnet_model(app)?);
    }
    let model = guard.as_mut().ok_or("模型未就绪")?;
    f(model)
}

/// 线性重采样：YAMNet 只需 16kHz，线性插值对分类足够且零额外依赖
fn resample_linear(input: &[f32], in_sr: usize, out_sr: usize) -> Vec<f32> {
    if input.is_empty() || in_sr == out_sr {
        return input.to_vec();
    }
    let ratio = in_sr as f64 / out_sr as f64;
    let out_len = (input.len() as f64 / ratio).round() as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let src = i as f64 * ratio;
        let i0 = src.floor() as usize;
        let frac = (src - i0 as f64) as f32;
        let a = input.get(i0).copied().unwrap_or(0.0);
        let b = input.get(i0 + 1).copied().unwrap_or(a);
        out.push(a + (b - a) * frac);
    }
    out
}

/// 解码音频为 16kHz 单声道波形（最多 max_secs 秒），供 YAMNet 推理
fn decode_mono_16k(bytes: &[u8], max_secs: usize) -> Result<Vec<f32>, String> {
    let decoder = rodio::Decoder::new(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("解码失败：{e}"))?;
    let sr = decoder.sample_rate().max(8000) as usize;
    let ch = decoder.channels().max(1) as usize;
    let max_samples = (sr * max_secs).min(8_000_000);
    let mut mono: Vec<f32> = Vec::with_capacity(max_samples.min(sr * max_secs));
    let mut acc = 0.0f32;
    let mut ci = 0usize;
    for s in decoder.convert_samples::<f32>() {
        acc += s;
        ci += 1;
        if ci >= ch {
            mono.push(acc / ch as f32);
            acc = 0.0;
            ci = 0;
            if mono.len() >= max_samples {
                break;
            }
        }
    }
    if mono.is_empty() {
        return Err("无音频样本".to_string());
    }
    if sr == YAMNET_SR {
        Ok(mono)
    } else {
        Ok(resample_linear(&mono, sr, YAMNET_SR))
    }
}

/// 把 ONNX 情绪结果与 DSP 基线融合：置信度越高越信任 ONNX
fn fuse_mood(mood: &mut MoodInfo, onnx_v: f32, onnx_a: f32, conf: f32, onnx_tags: Vec<String>) {
    let w = ((conf - 0.05) / 0.30).clamp(0.0, 1.0) * 0.6;
    mood.onnx_confidence = conf;
    if w > 0.0 {
        mood.valence = mood.valence * (1.0 - w) + onnx_v * w;
        mood.arousal = mood.arousal * (1.0 - w) + onnx_a * w;
        mood.source = "local-onnx+dsp".to_string();
    }
    let mut merged = onnx_tags;
    for t in mood.tags.drain(..) {
        if !merged.iter().any(|x| x == &t) {
            merged.push(t);
        }
    }
    merged.truncate(6);
    mood.tags = merged;
}

// ===================== 音频解码与特征 =====================

const ANALYSIS_SECS: usize = 150;
const SPEC_SIZE: usize = 2048;

struct AudioMetrics {
    frame_ms: f64,
    env: Vec<f32>,
    flux: Vec<f32>,
    mean_rms: f32,
    centroid_hz: f32,
    zcr: f32,
    onsets_per_sec: f32,
    bpm: f32,
    chroma: [f32; 12],
}

fn fft_radix2(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * std::f32::consts::PI / len as f32;
        let (wr, wi) = (ang.cos(), ang.sin());
        let half = len / 2;
        let mut start = 0;
        while start < n {
            let mut cur_r = 1.0f32;
            let mut cur_i = 0.0f32;
            for k in 0..half {
                let a = start + k;
                let b = a + half;
                let vr = re[b] * cur_r - im[b] * cur_i;
                let vi = re[b] * cur_i + im[b] * cur_r;
                re[b] = re[a] - vr;
                im[b] = im[a] - vi;
                re[a] += vr;
                im[a] += vi;
                let nr = cur_r * wr - cur_i * wi;
                cur_i = cur_r * wi + cur_i * wr;
                cur_r = nr;
            }
            start += len;
        }
        len <<= 1;
    }
}

/// 对一个时域窗做 FFT，累计频谱质心与 12 维色度
fn spectral_frame(
    buf: &[f32],
    sr: u32,
    re: &mut [f32],
    im: &mut [f32],
    centroid_sum: &mut f64,
    centroid_weight: &mut f64,
    chroma: &mut [f32; 12],
) {
    let n = SPEC_SIZE;
    for v in re.iter_mut() {
        *v = 0.0;
    }
    for v in im.iter_mut() {
        *v = 0.0;
    }
    let take = buf.len().min(n);
    let start = buf.len() - take;
    for i in 0..take {
        let phase = 2.0 * std::f32::consts::PI * i as f32 / take as f32;
        re[i] = buf[start + i] * (0.5 - 0.5 * phase.cos());
    }
    fft_radix2(re, im);

    let hz_per_bin = sr as f32 / n as f32;
    let mut max_mag = 1e-9f32;
    for k in 1..n / 2 {
        let mag = (re[k] * re[k] + im[k] * im[k]).sqrt();
        let f = k as f32 * hz_per_bin;
        if (55.0..=2000.0).contains(&f) && mag > max_mag {
            max_mag = mag;
        }
    }
    for k in 1..n / 2 {
        let mag = (re[k] * re[k] + im[k] * im[k]).sqrt();
        let f = k as f32 * hz_per_bin;
        if (40.0..=8000.0).contains(&f) {
            *centroid_sum += f as f64 * mag as f64;
            *centroid_weight += mag as f64;
        }
        if (55.0..=2000.0).contains(&f) && mag > max_mag * 0.08 {
            let midi = 69.0 + 12.0 * (f / 440.0).log2();
            let pc = (midi.round() as i32).rem_euclid(12) as usize;
            chroma[pc] += mag;
        }
    }
}

fn analyze_bytes(bytes: Vec<u8>) -> Result<AudioMetrics, String> {
    let decoder =
        rodio::Decoder::new(Cursor::new(bytes)).map_err(|e| format!("解码音频失败：{e}"))?;
    let sr = decoder.sample_rate().max(8000);
    let channels = decoder.channels().max(1) as usize;
    let hop = (sr as usize / 50).max(1); // 20ms 一帧
    let max_frames = (sr as usize / hop) * ANALYSIS_SECS;

    let mut env: Vec<f32> = Vec::with_capacity(max_frames.min(20000));
    let mut frame_sq = 0.0f64;
    let mut frame_count = 0usize;
    let mut acc = 0.0f32;
    let mut ch_idx = 0usize;
    let mut prev_mono = 0.0f32;
    let mut zc = 0u64;
    let mut total = 0u64;
    let mut total_sq = 0.0f64;

    let mut spec_buf: Vec<f32> = Vec::with_capacity(SPEC_SIZE);
    let mut re = vec![0.0f32; SPEC_SIZE];
    let mut im = vec![0.0f32; SPEC_SIZE];
    let mut centroid_sum = 0.0f64;
    let mut centroid_weight = 0.0f64;
    let mut chroma = [0.0f32; 12];
    let mut spec_block = 0usize;

    for sample in decoder.convert_samples::<f32>() {
        acc += sample;
        ch_idx += 1;
        if ch_idx < channels {
            continue;
        }
        let mono = acc / channels as f32;
        acc = 0.0;
        ch_idx = 0;

        if (mono >= 0.0) != (prev_mono >= 0.0) {
            zc += 1;
        }
        prev_mono = mono;
        total += 1;
        total_sq += (mono as f64) * (mono as f64);

        frame_sq += (mono as f64) * (mono as f64);
        frame_count += 1;
        if frame_count >= hop {
            env.push((frame_sq / frame_count as f64).sqrt() as f32);
            frame_sq = 0.0;
            frame_count = 0;
            if env.len() >= max_frames {
                break;
            }
        }

        if spec_buf.len() < SPEC_SIZE {
            spec_buf.push(mono);
        }
        if spec_buf.len() == SPEC_SIZE {
            // 每 4 个窗分析一次（约 190ms），控制耗时
            if spec_block % 4 == 0 {
                spectral_frame(
                    &spec_buf,
                    sr,
                    &mut re,
                    &mut im,
                    &mut centroid_sum,
                    &mut centroid_weight,
                    &mut chroma,
                );
            }
            spec_block += 1;
            spec_buf.clear();
        }
    }
    if frame_count > 0 {
        env.push((frame_sq / frame_count as f64).sqrt() as f32);
    }
    if env.len() < 8 {
        return Err("音频太短，无法分析".to_string());
    }

    let mean_rms = if total > 0 {
        (total_sq / total as f64).sqrt() as f32
    } else {
        0.0
    };
    let zcr = if total > 1 {
        zc as f32 / total as f32
    } else {
        0.0
    };
    let centroid_hz = if centroid_weight > 1e-6 {
        (centroid_sum / centroid_weight) as f32
    } else {
        800.0
    };

    // 包络归一化
    let peak = env.iter().cloned().fold(0.0f32, f32::max).max(1e-5);
    let env_n: Vec<f32> = env.iter().map(|v| (v / peak).min(1.0)).collect();

    // 能量上升沿 → 起音点
    let mut flux: Vec<f32> = Vec::with_capacity(env_n.len());
    let mut prev = 0.0f32;
    for v in env_n.iter() {
        flux.push((v - prev).max(0.0));
        prev = *v;
    }
    let mean_flux = flux.iter().sum::<f32>() / flux.len() as f32;
    let var_flux = flux
        .iter()
        .map(|v| (v - mean_flux) * (v - mean_flux))
        .sum::<f32>()
        / flux.len() as f32;
    let thresh = (mean_flux + var_flux.sqrt() * 1.15).max(0.012);
    let mut onsets = 0usize;
    let mut last_onset: isize = -100;
    for i in 1..flux.len().saturating_sub(1) {
        if flux[i] > thresh
            && flux[i] >= flux[i - 1]
            && flux[i] > flux[i + 1]
            && (i as isize - last_onset) >= 4
        {
            onsets += 1;
            last_onset = i as isize;
        }
    }
    let dur = env_n.len() as f64 * 0.02;
    let onsets_per_sec = if dur > 0.5 {
        (onsets as f32 / dur as f32).min(8.0)
    } else {
        0.0
    };

    // 节拍：对 flux 做自相关，取 40~150 BPM
    let mut best_lag = 0usize;
    let mut best_score = 0.0f32;
    let min_lag = 20usize;
    let max_lag = 75usize.min(flux.len().saturating_sub(2));
    if max_lag > min_lag {
        for lag in min_lag..=max_lag {
            let mut s = 0.0f32;
            for i in lag..flux.len() {
                s += flux[i] * flux[i - lag];
            }
            s /= (flux.len() - lag) as f32;
            if s > best_score {
                best_score = s;
                best_lag = lag;
            }
        }
    }
    let bpm = if best_lag > 0 && best_score > 0.0005 {
        (60.0 * 50.0 / best_lag as f32).clamp(40.0, 200.0)
    } else {
        0.0
    };

    Ok(AudioMetrics {
        frame_ms: 20.0,
        env: env_n,
        flux,
        mean_rms,
        centroid_hz,
        zcr,
        onsets_per_sec,
        bpm,
        chroma,
    })
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MoodInfo {
    pub valence: f32,
    pub arousal: f32,
    pub energy: f32,
    pub tempo: f32,
    pub brightness: f32,
    pub tags: Vec<String>,
    pub source: String,
    /// YAMNet 情绪分类的置信度（0~1；未使用 ONNX 时为 0）
    pub onnx_confidence: f32,
}

fn metrics_to_mood(m: &AudioMetrics) -> MoodInfo {
    let energy_db = 20.0 * (m.mean_rms + 1e-6).log10();
    let energy = ((energy_db + 42.0) / 32.0).clamp(0.0, 1.0);
    let brightness = (((m.centroid_hz.max(200.0) / 200.0).ln()) / (6000.0f32 / 200.0).ln())
        .clamp(0.0, 1.0);
    let onset_n = (m.onsets_per_sec / 4.0).clamp(0.0, 1.0);
    let zcr_n = (m.zcr / 0.18).clamp(0.0, 1.0);

    let arousal =
        (0.40 * energy + 0.35 * onset_n + 0.15 * brightness + 0.10 * zcr_n).clamp(0.0, 1.0);

    // Krumhansl 调性模板：大调更“明亮”，小调更“忧郁”
    const MAJOR: [f32; 12] = [
        6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
    ];
    const MINOR: [f32; 12] = [
        6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
    ];
    let chroma_sum: f32 = m.chroma.iter().sum::<f32>().max(1e-5);
    let chroma_n: Vec<f32> = m.chroma.iter().map(|v| v / chroma_sum).collect();
    let corr = |tpl: &[f32; 12]| -> f32 {
        let mean_t = tpl.iter().sum::<f32>() / 12.0;
        let mean_c = chroma_n.iter().sum::<f32>() / 12.0;
        let mut num = 0.0f32;
        let mut dc = 0.0f32;
        let mut dt = 0.0f32;
        for i in 0..12 {
            let c = chroma_n[i] - mean_c;
            let t = tpl[i] - mean_t;
            num += c * t;
            dc += c * c;
            dt += t * t;
        }
        if dc <= 1e-9 || dt <= 1e-9 {
            0.0
        } else {
            num / (dc.sqrt() * dt.sqrt())
        }
    };
    let mut best_major = f32::MIN;
    let mut best_minor = f32::MIN;
    for rot in 0..12 {
        let mut major = [0.0f32; 12];
        let mut minor = [0.0f32; 12];
        for i in 0..12 {
            major[i] = MAJOR[(i + 12 - rot) % 12];
            minor[i] = MINOR[(i + 12 - rot) % 12];
        }
        best_major = best_major.max(corr(&major));
        best_minor = best_minor.max(corr(&minor));
    }
    let tonal = (best_major - best_minor).clamp(-1.0, 1.0);
    let valence =
        (0.5 + 0.30 * tonal + 0.20 * (brightness - 0.5) - 0.10 * (energy - 0.5)).clamp(0.0, 1.0);

    let mut tags = Vec::new();
    if arousal > 0.66 {
        tags.push("热烈".to_string());
    } else if arousal < 0.33 {
        tags.push("安静".to_string());
    } else {
        tags.push("舒展".to_string());
    }
    if valence > 0.62 {
        tags.push("明亮".to_string());
    } else if valence < 0.38 {
        tags.push("忧郁".to_string());
    } else {
        tags.push("中性".to_string());
    }
    if energy > 0.7 {
        tags.push("高能".to_string());
    } else if energy < 0.3 {
        tags.push("低能".to_string());
    }

    MoodInfo {
        valence,
        arousal,
        energy,
        tempo: m.bpm,
        brightness,
        tags,
        source: "local-dsp".to_string(),
        onnx_confidence: 0.0,
    }
}

fn resolve_audio_bytes(
    path: &Option<String>,
    cache_key: &Option<String>,
    cache: &MemoryAudioCache,
) -> Result<Vec<u8>, String> {
    if let Some(key) = cache_key.as_deref() {
        if !key.is_empty() {
            if let Some(data) = cache.get(key) {
                return Ok((*data).clone());
            }
        }
    }
    if let Some(p) = path.as_deref() {
        if !p.is_empty() {
            return std::fs::read(p).map_err(|e| format!("读取音频失败：{e}"));
        }
    }
    Err("当前歌曲音频尚未缓存".to_string())
}

/// 分析一首歌的情绪（效价/唤醒度/能量）：先算本地 DSP 特征，
/// 若已下载 YAMNet 模型则用 ONNX 情绪分类结果融合，未下载则纯 DSP
#[tauri::command]
pub async fn local_ai_analyze_mood(
    app: tauri::AppHandle,
    cache: tauri::State<'_, MemoryAudioCache>,
    path: Option<String>,
    cache_key: Option<String>,
    disable_onnx: Option<bool>,
) -> Result<MoodInfo, String> {
    let bytes = resolve_audio_bytes(&path, &cache_key, &cache)?;
    let use_onnx = !disable_onnx.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        // 先解码 16kHz 波形供 YAMNet（失败不阻断 DSP）
        let waveform = if use_onnx {
            decode_mono_16k(&bytes, YAMNET_SECS).ok()
        } else {
            None
        };
        let metrics = analyze_bytes(bytes)?;
        let mut mood = metrics_to_mood(&metrics);
        if let Some(wf) = waveform {
            if wf.len() >= YAMNET_FRAME {
                if let Ok((v, a, conf, tags)) = with_yamnet(&app, |ym| ym.summarize(&wf)) {
                    fuse_mood(&mut mood, v, a, conf, tags);
                }
            }
        }
        Ok::<MoodInfo, String>(mood)
    })
    .await
    .map_err(|e| format!("情绪分析任务失败：{e}"))?
}

// ===================== 词级对齐 =====================

#[derive(serde::Deserialize)]
pub struct AlignLineIn {
    pub time: f64,
    pub end: Option<f64>,
    pub text: String,
}

#[derive(serde::Serialize)]
pub struct AlignWord {
    pub t: f64,
    pub text: String,
}

#[derive(serde::Serialize)]
pub struct AlignLineOut {
    pub time: f64,
    pub words: Vec<AlignWord>,
}

fn tokenize_karaoke(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut latin = String::new();
    for c in text.chars() {
        if c.is_whitespace() {
            if !latin.is_empty() {
                out.push(std::mem::take(&mut latin));
            }
        } else if is_cjk(c) || is_punct(c) {
            if !latin.is_empty() {
                out.push(std::mem::take(&mut latin));
            }
            if is_punct(c) {
                // 标点并入前一个词，避免出现单个标点动画
                if let Some(last) = out.last_mut() {
                    last.push(c);
                    continue;
                }
            }
            out.push(c.to_string());
        } else {
            latin.push(c);
        }
    }
    if !latin.is_empty() {
        out.push(latin);
    }
    out
}

fn weight_of(token: &str) -> f64 {
    let mut w: f64 = 0.0;
    for c in token.chars() {
        w += if is_cjk(c) { 1.0 } else { 0.45 };
    }
    w.max(1.0)
}

/// 词级对齐参数（全部为毫秒 / 相对值，前端「词级时间配置」弹窗可调）
#[derive(serde::Deserialize, Clone)]
#[serde(default)]
pub struct AlignOptions {
    /// 能量上升点判定阈值（相对行内最大 flux 的比例）
    pub sensitivity: f64,
    /// 能量峰与均分位置允许的最大偏差
    pub snap: f64,
    /// 相邻两个字的最短间隔
    pub min_gap: f64,
    /// 单行对齐的最长时长
    pub max_span: f64,
    /// 提前量，正值让字更早亮起
    pub lead: f64,
}

impl Default for AlignOptions {
    fn default() -> Self {
        Self {
            sensitivity: 0.28,
            snap: 320.0,
            min_gap: 60.0,
            max_span: 12000.0,
            lead: 0.0,
        }
    }
}

fn align_lines(
    metrics: &AudioMetrics,
    lines: &[AlignLineIn],
    opts: &AlignOptions,
) -> Vec<AlignLineOut> {
    let frame_ms = metrics.frame_ms;
    let sensitivity = opts.sensitivity.clamp(0.05, 0.9);
    let snap = opts.snap.clamp(40.0, 1200.0);
    let min_gap = opts.min_gap.clamp(20.0, 400.0);
    let max_span = opts.max_span.clamp(2000.0, 30000.0);
    let lead = opts.lead.clamp(-600.0, 600.0);
    let max_frame = metrics.env.len().saturating_sub(1);
    let mut out = Vec::with_capacity(lines.len());

    for (idx, line) in lines.iter().enumerate() {
        let tokens = tokenize_karaoke(&line.text);
        if tokens.is_empty() {
            out.push(AlignLineOut {
                time: line.time,
                words: Vec::new(),
            });
            continue;
        }
        let start = line.time.max(0.0);
        let mut end = line.end.unwrap_or_else(|| {
            lines
                .get(idx + 1)
                .map(|l| l.time)
                .unwrap_or(start + 6000.0)
        });
        if !end.is_finite() || end <= start + 200.0 {
            end = start + 6000.0;
        }
        // 行间留白过大时收窄到合理演唱时长
        end = end.min(start + max_span);

        let weights: Vec<f64> = tokens.iter().map(|t| weight_of(t)).collect();
        let total: f64 = weights.iter().sum();

        // 行内能量上升点作为候选锚点
        let f0 = ((start / frame_ms) as usize).min(max_frame);
        let f1 = ((end / frame_ms) as usize).min(max_frame);
        let mut anchors: Vec<usize> = Vec::new();
        if f1 > f0 + 2 {
            let max_flux = metrics.flux[f0..=f1]
                .iter()
                .cloned()
                .fold(0.0f32, f32::max)
                .max(1e-4);
            for f in (f0 + 1)..f1 {
                let v = metrics.flux[f] as f64;
                if v > sensitivity * max_flux as f64
                    && v >= metrics.flux[f - 1] as f64
                    && v > metrics.flux[f + 1] as f64
                    && v > 0.02
                {
                    anchors.push(f);
                }
            }
        }

        let mut boundaries: Vec<f64> = Vec::with_capacity(tokens.len() + 1);
        boundaries.push(start);
        let mut acc = 0.0f64;
        for (i, w) in weights.iter().enumerate() {
            if i + 1 == weights.len() {
                break;
            }
            acc += w;
            let base = start + (end - start) * (acc / total);
            let mut chosen = base;
            if !anchors.is_empty() {
                let mut best_f = anchors[0];
                let mut best_d = f64::INFINITY;
                for f in anchors.iter() {
                    let t = *f as f64 * frame_ms;
                    let d = (t - base).abs();
                    if d < best_d {
                        best_d = d;
                        best_f = *f;
                    }
                }
                if best_d <= snap {
                    chosen = 0.55 * base + 0.45 * (best_f as f64 * frame_ms);
                }
            }
            let prev = *boundaries.last().unwrap_or(&start);
            boundaries.push(chosen.max(prev + min_gap).min(end - 40.0));
        }
        boundaries.push(end);

        let mut words = Vec::with_capacity(tokens.len());
        for (i, t) in tokens.into_iter().enumerate() {
            words.push(AlignWord {
                t: (boundaries[i] + lead / 1000.0).max(0.0),
                text: t,
            });
        }
        out.push(AlignLineOut {
            time: line.time,
            words,
        });
    }
    out
}

/// 用音频能量包络把 LRC 行内文本拆成词级时间戳
#[tauri::command]
pub async fn local_ai_align_lyrics(
    cache: tauri::State<'_, MemoryAudioCache>,
    path: Option<String>,
    cache_key: Option<String>,
    lines: Vec<AlignLineIn>,
    opts: Option<AlignOptions>,
) -> Result<Vec<AlignLineOut>, String> {
    if lines.is_empty() {
        return Ok(Vec::new());
    }
    let opts = opts.unwrap_or_default();
    let bytes = resolve_audio_bytes(&path, &cache_key, &cache)?;
    tauri::async_runtime::spawn_blocking(move || {
        let metrics = analyze_bytes(bytes)?;
        Ok::<Vec<AlignLineOut>, String>(align_lines(&metrics, &lines, &opts))
    })
    .await
    .map_err(|e| format!("对齐任务失败：{e}"))?
}


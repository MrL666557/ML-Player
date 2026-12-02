//! 酷狗音乐音源插件
//!
//! 通过宿主的 network 权限访问酷狗公开接口，提供：
//! - 歌曲搜索
//! - 播放地址
//! - KRC 逐字歌词（解码后转成 klyric）
//! - 多分辨率封面（返回带 {size} 占位符的地址）
//! - 扫码登录 / 登录状态

wit_bindgen::generate!({ path: "wit", world: "music-plugin" });

use std::collections::BTreeMap;
use std::io::Read;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde_json::{json, Map, Value};

use exports::ml::plugin::music_provider::Guest as ProviderGuest;
use exports::ml::plugin::plugin_api::Guest as PluginGuest;
use ml::plugin::host_api::{get_settings, http_fetch, log, set_settings, LogLevel};

const UA_MOBILE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const UA_WEB: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const WEB_SALT: &str = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";
const ANDROID_SALT: &str = "OIlwieks28dk2k092lksi2UIkp";
const UA_ANDROID: &str = "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi";
// 正式版参数：appid / clientver
const STD_APPID: &str = "1005";
const STD_CLIENTVER: &str = "11083";
// 概念版（lite）参数：appid / clientver / 签名盐、tracker key 盐
const LITE_APPID: &str = "3116";
const LITE_CLIENTVER: &str = "11440";
const LITE_SALT: &str = "LnT6xpN3khm36zse0QzvmgTZ3waWdRSA";
const TRACKER_KEY_SALT: &str = "185672dd44712f60bb1736df5a377e82";
// 正式版 tracker key 盐（概念版用的是上面那个）
const STD_TRACKER_KEY_SALT: &str = "57ae12eb6890223e355ccfcb74edf70d";
const KRC_KEY: [u8; 16] = [
    64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105,
];

struct Kugou;

impl PluginGuest for Kugou {
    fn init() -> Result<(), String> {
        let mut settings = load_settings();
        let dfid_ok = settings
            .get("dfid")
            .and_then(Value::as_str)
            .map(|v| v.len() >= 16)
            .unwrap_or(false);
        if !dfid_ok {
            settings.insert("dfid".into(), Value::String(random_dfid()));
            save_settings(&settings)?;
        }
        // 设备 mid 固定下来，保证二维码生成与轮询使用同一设备标识
        device_mid();
        ensure_dev(&load_settings());
        log(LogLevel::Info, "酷狗音乐插件已启动");
        Ok(())
    }

    fn on_event(_topic: String, _payload: String) -> Result<(), String> {
        Ok(())
    }

    fn on_form_change(_form_id: String, _values: String) -> Result<(), String> {
        Ok(())
    }
}

impl ProviderGuest for Kugou {
    fn call(op: String, payload_json: String) -> Result<String, String> {
        let payload: Value = if payload_json.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&payload_json)
                .map_err(|e| format!("payload 不是合法 JSON: {e}"))?
        };
        match op.as_str() {
            "search" => search(&payload),
            "audio-url" => audio_url(&payload),
            "lyric" => lyric(&payload),
            "login.qr.key" => login_qr_key(&payload),
            "login.qr.check" => login_qr_check(&payload),
            "login.info" => Ok(login_info()),
            "login.logout" => login_logout(),
            other => Err(format!("不支持的音乐源操作: {other}")),
        }
    }
}

export!(Kugou);

// ---------------------------------------------------------------- 搜索

fn search(payload: &Value) -> Result<String, String> {
    let keyword = payload
        .get("keyword")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if keyword.is_empty() {
        return Err("搜索关键词为空".into());
    }
    let page = payload.get("page").and_then(Value::as_u64).unwrap_or(1);
    let pagesize = payload
        .get("pagesize")
        .and_then(Value::as_u64)
        .unwrap_or(30)
        .clamp(1, 60);
    let url = format!(
        "http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword={}&page={}&pagesize={}&showtype=1",
        urlencode(&keyword),
        page,
        pagesize
    );
    let body = http_get(&url, &[("User-Agent", UA_MOBILE)])?;
    let json: Value = parse_json(&body)?;
    let items = json
        .pointer("/data/info")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut songs = Vec::with_capacity(items.len());
    for item in items {
        let hash = field_str(&item, "hash").to_ascii_lowercase();
        let name = field_str(&item, "songname");
        if hash.is_empty() || name.is_empty() {
            continue;
        }
        let artist = field_str(&item, "singername");
        let album = field_str(&item, "album_name");
        let mut cover = item
            .pointer("/trans_param/union_cover")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if cover.is_empty() {
            cover = field_str(&item, "imgurl");
        }
        // 统一升级为 https：图片站支持 CORS，WebView 里取色/加载更稳定
        if cover.starts_with("http://") {
            cover = cover.replacen("http://", "https://", 1);
        }
        let duration = field_u64(&item, "duration");
        songs.push(json!({
            "name": name,
            "artist": artist,
            "album": album,
            "duration": duration,
            "pic": cover,
            "url": format!("kugou-url:{hash}"),
            "lrc": format!("kugou-lrc:{hash}"),
            "source": "kg",
            "songId": hash,
            "albumId": field_u64(&item, "album_id"),
            "albumAudioId": field_u64(&item, "album_audio_id"),
            "payType": field_u64(&item, "pay_type"),
        }));
    }
    Ok(Value::Array(songs).to_string())
}

// ---------------------------------------------------------------- 播放地址

fn audio_url(payload: &Value) -> Result<String, String> {
    let hash = payload
        .get("hash")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if hash.is_empty() {
        return Err("缺少歌曲 hash".into());
    }
    let album_id = payload
        .get("albumId")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let album_audio_id = payload
        .get("albumAudioId")
        .map(|value| match value {
            Value::String(text) => text.trim().to_string(),
            Value::Number(number) => number.to_string(),
            _ => String::new(),
        })
        .unwrap_or_default();
    let settings = load_settings();
    let cookie = cookie_header(&settings);
    let mut url = format!("http://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash={hash}");
    if album_id > 0 {
        url.push_str(&format!("&album_id={album_id}"));
    }
    let body = http_get(
        &url,
        &[
            ("User-Agent", UA_MOBILE),
            ("Referer", "https://www.kugou.com/"),
            ("Cookie", cookie.as_str()),
        ],
    )?;
    let json = parse_json(&body)?;
    let play_url = json
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let pay_type = field_u64(&json, "pay_type");
    if play_url.is_empty() {
        // 免费接口不返回会员/付费歌曲，依次尝试正式版、概念版会员链路
        let mut reasons: Vec<String> = Vec::new();
        if !album_audio_id.is_empty() {
            if !setting_str(&settings, "token").is_empty() {
                // 正式版官方客户端取流接口（gateway /v5/url）
                match tracker_audio_url(&settings, &hash, album_id, &album_audio_id, false) {
                    Ok(result) => return Ok(result),
                    Err(e) => {
                        log(LogLevel::Info, &format!("正式版 tracker 取流失败: {e}"));
                        reasons.push(format!("正式版 tracker: {e}"));
                    }
                }
                match std_audio_url(&settings, &hash, &album_audio_id) {
                    Ok(result) => return Ok(result),
                    Err(e) => {
                        let note = format!(
                            "vip={}, vip_token={}",
                            if setting_str(&settings, "vip_isvip") == "1" {
                                "是"
                            } else {
                                "否"
                            },
                            if setting_str(&settings, "vip_token").is_empty() {
                                "缺失"
                            } else {
                                "有"
                            }
                        );
                        log(LogLevel::Info, &format!("正式版取流失败（{note}）: {e}"));
                        reasons.push(format!("正式版（{note}）: {e}"));
                    }
                }
                // 兜底：网页版播放接口直接用正式版 token 鉴权
                match web_audio_url(&settings, &hash, album_id) {
                    Ok(result) => return Ok(result),
                    Err(e) => {
                        log(LogLevel::Info, &format!("正式版网页取流失败: {e}"));
                        reasons.push(format!("正式版网页: {e}"));
                    }
                }
            }
            if !setting_str(&settings, "lite_token").is_empty() {
                // 概念版同样优先走官方 /v5/url
                match tracker_audio_url(&settings, &hash, album_id, &album_audio_id, true) {
                    Ok(result) => return Ok(result),
                    Err(e) => {
                        log(LogLevel::Info, &format!("概念版 tracker 取流失败: {e}"));
                        reasons.push(format!("概念版 tracker: {e}"));
                    }
                }
                match lite_audio_url(&settings, &hash, &album_audio_id) {
                    Ok(result) => return Ok(result),
                    Err(e) => {
                        let note = format!(
                            "vip={}, vip_token={}",
                            if setting_str(&settings, "lite_vip_isvip") == "1" {
                                "是"
                            } else {
                                "否"
                            },
                            if setting_str(&settings, "lite_vip_token").is_empty() {
                                "缺失"
                            } else {
                                "有"
                            }
                        );
                        log(LogLevel::Info, &format!("概念版取流失败（{note}）: {e}"));
                        reasons.push(format!("概念版（{note}）: {e}"));
                    }
                }
            }
        }
        let message = if pay_type == 3 {
            if reasons.is_empty() {
                "该歌曲需要酷狗会员，请重新扫码登录后再试".to_string()
            } else {
                format!("未获取到会员播放地址（{}）", reasons.join("；"))
            }
        } else {
            format!("未获取到播放地址(pay_type={pay_type})")
        };
        return Err(message);
    }
    let backup = json
        .get("backup_url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok(json!({
        "url": play_url,
        "backup": backup,
        "quality": json.get("extName").and_then(Value::as_str).unwrap_or(""),
        "payType": pay_type,
    })
    .to_string())
}

// ---------------------------------------------------------------- 概念版播放

/// 概念版（lite）播放链路
fn lite_audio_url(
    settings: &Map<String, Value>,
    hash: &str,
    album_audio_id: &str,
) -> Result<String, String> {
    let token = setting_str(settings, "lite_token");
    if token.is_empty() {
        return Err("未获取概念版授权".into());
    }
    let userid = {
        let value = setting_str(settings, "lite_userid");
        if value.is_empty() {
            setting_str(settings, "userid")
        } else {
            value
        }
    };
    priv_audio_url(
        settings,
        hash,
        album_audio_id,
        LITE_APPID,
        LITE_CLIENTVER,
        LITE_SALT,
        &token,
        &userid,
        setting_str(settings, "lite_vip_type")
            .parse::<i64>()
            .unwrap_or(0),
        &setting_str(settings, "lite_vip_token"),
    )
}

/// 正式版会员播放链路：appid=1005 + 正式版签名，只用正式版登录的凭据
fn std_audio_url(
    settings: &Map<String, Value>,
    hash: &str,
    album_audio_id: &str,
) -> Result<String, String> {
    let token = setting_str(settings, "token");
    if token.is_empty() {
        return Err("未获取正式版授权".into());
    }
    priv_audio_url(
        settings,
        hash,
        album_audio_id,
        STD_APPID,
        STD_CLIENTVER,
        ANDROID_SALT,
        &token,
        &setting_str(settings, "userid"),
        setting_str(settings, "vip_type").parse::<i64>().unwrap_or(0),
        &setting_str(settings, "vip_token"),
    )
}

/// 官方客户端取流接口（gateway /v5/url + x-router: trackercdn），只认 token/userid，不需要 vip_token
fn tracker_audio_url(
    settings: &Map<String, Value>,
    hash: &str,
    album_id: u64,
    album_audio_id: &str,
    lite: bool,
) -> Result<String, String> {
    let (token, userid) = if lite {
        (
            setting_str(settings, "lite_token"),
            setting_str(settings, "lite_userid"),
        )
    } else {
        (
            setting_str(settings, "token"),
            setting_str(settings, "userid"),
        )
    };
    if token.is_empty() {
        return Err(if lite {
            "未获取概念版授权"
        } else {
            "未获取正式版授权"
        }
        .into());
    }
    let appid = if lite { LITE_APPID } else { STD_APPID };
    let key_salt = if lite {
        TRACKER_KEY_SALT
    } else {
        STD_TRACKER_KEY_SALT
    };
    let (page_id, ppage_id, pid) = if lite {
        ("967177915", "356753938,823673182,967485191", "411")
    } else {
        ("151369488", "463467626,350369493,788954147", "2")
    };
    let key_userid = if userid.is_empty() {
        "0".to_string()
    } else {
        userid.clone()
    };
    let mut mid = device_mid();
    if mid.is_empty() {
        mid = "-".into();
    }
    let mut dfid = setting_str(settings, "dfid");
    if dfid.is_empty() {
        dfid = "-".into();
    }
    let hash_param = hash.to_ascii_lowercase();
    // 官方实现里 key 用的就是小写 hash（params.hash 在 song_url 中已被转小写）
    let key = format!(
        "{:x}",
        md5::compute(format!(
            "{hash_param}{key_salt}{appid}{mid}{key_userid}"
        ))
    );
    let mut last_err = String::new();
    // 优先 320 试听：rodio 的 FLAC 解码器不支持 seek，和网易云（320k mp3）保持一致可拖动进度
    for quality in ["320", "128", "flac"] {
        let clienttime = now_secs();
        let mut params = BTreeMap::new();
        params.insert("album_id".into(), album_id.to_string());
        params.insert("album_audio_id".into(), album_audio_id.to_string());
        params.insert("appid".into(), appid.into());
        params.insert("area_code".into(), "1".into());
        params.insert("behavior".into(), "play".into());
        params.insert("cdnBackup".into(), "1".into());
        params.insert("clienttime".into(), clienttime.to_string());
        params.insert("clientver".into(), "11430".into());
        params.insert("cmd".into(), "26".into());
        params.insert("dfid".into(), dfid.clone());
        params.insert("hash".into(), hash_param.clone());
        params.insert("IsFreePart".into(), "0".into());
        params.insert("key".into(), key.clone());
        params.insert("mid".into(), mid.clone());
        params.insert("module".into(), String::new());
        params.insert("page_id".into(), page_id.into());
        params.insert("pid".into(), pid.into());
        params.insert("pidversion".into(), "3001".into());
        params.insert("ppage_id".into(), ppage_id.into());
        params.insert("quality".into(), quality.into());
        params.insert("ssa_flag".into(), "is_fromtrack".into());
        params.insert("token".into(), token.clone());
        params.insert("uuid".into(), "-".into());
        params.insert("version".into(), "11430".into());
        if !userid.is_empty() {
            params.insert("userid".into(), userid.clone());
        }
        // 网关接口必须带 android 签名，否则返回 err signature
        let signature = android_sign_with(
            if lite { LITE_SALT } else { ANDROID_SALT },
            &params,
            "",
        );
        params.insert("signature".into(), signature);
        let url = format!(
            "https://gateway.kugou.com/v5/url?{}",
            encode_params(&params)
        );
        let clienttime_text = clienttime.to_string();
        let body = http_get(
            &url,
            &[
                ("User-Agent", UA_ANDROID),
                ("dfid", dfid.as_str()),
                ("clienttime", clienttime_text.as_str()),
                ("mid", mid.as_str()),
                ("kg-rc", "1"),
                ("kg-thash", "5d816a0"),
                ("kg-rec", "1"),
                ("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F"),
                ("x-router", "trackercdn.kugou.com"),
            ],
        )?;
        let json = parse_json(&body)?;
        let urls = extract_play_urls(&json);
        if let Some(first) = urls.first() {
            return Ok(json!({
                "url": first,
                "backup": urls.get(1).cloned().unwrap_or_default(),
                "quality": quality,
                "payType": field_u64(&json, "pay_type"),
            })
            .to_string());
        }
        if quality == "flac" {
            log(
                LogLevel::Info,
                &format!(
                    "tracker 无地址（appid={appid}）: {}",
                    body.chars().take(300).collect::<String>()
                ),
            );
        }
        last_err = format!(
            "未返回播放地址（status={}）",
            field_i64(&json, "status").unwrap_or(-1)
        );
        if field_i64(&json, "status").unwrap_or(1) != 1 {
            break;
        }
    }
    Err(last_err)
}

fn extract_play_urls(json: &Value) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    for path in [
        "/url",
        "/backup_url",
        "/data/url",
        "/data/backup_url",
        "/data/0/url",
        "/data/0/backup_url",
        "/data/0/tracker_url",
        "/data/0/info/tracker_url",
        "/data/0/info/url",
        "/data/0/info/backup_url",
        "/data/0/cd_url",
        "/data/0/info/cd_url",
    ] {
        match json.pointer(path) {
            Some(Value::Array(list)) => urls.extend(
                list.iter()
                    .filter_map(Value::as_str)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string),
            ),
            Some(Value::String(text)) if !text.is_empty() => urls.push(text.clone()),
            _ => {}
        }
    }
    urls.dedup();
    urls
}

/// 网页版播放接口：用正式版 token 鉴权，会员歌曲可直接拿到播放地址
fn web_audio_url(
    settings: &Map<String, Value>,
    hash: &str,
    album_id: u64,
) -> Result<String, String> {
    let token = setting_str(settings, "token");
    if token.is_empty() {
        return Err("未获取正式版授权".into());
    }
    let userid = setting_str(settings, "userid");
    let mut mid = device_mid();
    if mid.is_empty() {
        mid = "-".into();
    }
    let mut dfid = setting_str(settings, "dfid");
    if dfid.is_empty() {
        dfid = "-".into();
    }
    let mut url = format!(
        "https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash={hash}&dfid={dfid}&mid={mid}&platid=4&appid=1014&clientver=20000&clienttime={}&token={token}&userid={userid}",
        now_secs()
    );
    if album_id > 0 {
        url.push_str(&format!("&album_id={album_id}"));
    }
    let cookie = format!(
        "kg_mid={mid}; kg_dfid={dfid}; kg_dfid_collect={dfid}; token={token}; userid={userid}; KuGoo=KugouTick"
    );
    let body = http_get(
        &url,
        &[
            ("User-Agent", UA_WEB),
            ("Referer", "https://www.kugou.com/"),
            ("Cookie", cookie.as_str()),
        ],
    )?;
    let json = parse_json(&body)?;
    let play_url = json
        .pointer("/data/play_url")
        .and_then(Value::as_str)
        .unwrap_or("");
    if play_url.is_empty() {
        return Err(format!(
            "网页接口未返回播放地址（status={}）",
            field_i64(&json, "status").unwrap_or(-1)
        ));
    }
    Ok(json!({
        "url": play_url,
        "backup": json.pointer("/data/backup_url").and_then(Value::as_str).unwrap_or(""),
        "quality": json.pointer("/data/bitrate").and_then(Value::as_u64).unwrap_or(0).to_string(),
        "payType": json.pointer("/data/pay_type").and_then(Value::as_u64).unwrap_or(0),
    })
    .to_string())
}

#[allow(clippy::too_many_arguments)]
fn priv_audio_url(
    settings: &Map<String, Value>,
    hash: &str,
    album_audio_id: &str,
    appid: &str,
    clientver: &str,
    salt: &str,
    token: &str,
    userid: &str,
    vip_type: i64,
    vip_token: &str,
) -> Result<String, String> {
    let mid = device_mid();
    let dfid = {
        let value = setting_str(settings, "dfid");
        if value.is_empty() {
            "-".to_string()
        } else {
            value
        }
    };
    let clienttime = now_secs();
    let mut params = BTreeMap::new();
    params.insert("appid".into(), appid.to_string());
    params.insert("clientver".into(), clientver.to_string());
    params.insert("clienttime".into(), clienttime.to_string());
    params.insert("dfid".into(), dfid.clone());
    params.insert("mid".into(), mid.clone());
    params.insert("token".into(), token.to_string());
    params.insert("userid".into(), userid.to_string());
    params.insert("uuid".into(), "-".into());

    let key = format!(
        "{:x}",
        md5::compute(format!(
            "{hash}{TRACKER_KEY_SALT}{appid}{mid}{userid}"
        ))
    );
    let body = json!({
        "area_code": "1",
        "behavior": "play",
        "qualities": ["128", "320", "flac", "high", "multitrack", "viper_atmos", "viper_tape", "viper_clear", "super"],
        "resource": {
            "album_audio_id": album_audio_id.to_string(),
            "collect_list_id": "3",
            "collect_time": now_millis(),
            "hash": hash,
            "id": 0,
            "page_id": 1,
            "type": "audio",
        },
        "token": token,
        "tracker_param": {
            "all_m": 1,
            "auth": "",
            "is_free_part": 0,
            "key": key,
            "module_id": 0,
            "need_climax": 1,
            "need_xcdn": 1,
            "open_time": "",
            "pid": "411",
            "pidversion": "3001",
            "priv_vip_type": "6",
            "viptoken": vip_token,
        },
        "userid": userid,
        "vip": vip_type,
    })
    .to_string();
    let signature = android_sign_with(salt, &params, &body);
    let url = format!(
        "https://gateway.kugou.com/v6/priv_url?{}&signature={signature}",
        encode_params(&params)
    );
    let response = http_post(
        &url,
        &[
            ("User-Agent", UA_ANDROID),
            ("dfid", dfid.as_str()),
            ("clienttime", clienttime.to_string().as_str()),
            ("mid", mid.as_str()),
            ("kg-rc", "1"),
            ("kg-thash", "5d816a0"),
            ("kg-rec", "1"),
            ("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F"),
            ("x-router", "tracker.kugou.com"),
            ("Content-Type", "application/json"),
        ],
        &body,
    )?;
    let json = parse_json(&response)?;
    let row = json
        .pointer("/data/0")
        .ok_or_else(|| format!("取流接口返回异常: {}", response.chars().take(160).collect::<String>()))?;
    // 不同接口版本把地址放在 tracker_url / url / info.url 等不同位置，统一提取
    let urls = extract_play_urls(&json);
    let first = urls.first().cloned().ok_or_else(|| {
        log(
            LogLevel::Info,
            &format!(
                "取流接口无地址（appid={appid}）：info={}",
                row.pointer("/info")
                    .map(|info| info.to_string())
                    .unwrap_or_default()
                    .chars()
                    .take(400)
                    .collect::<String>()
            ),
        );
        format!(
            "未返回可用播放地址（status={}）",
            field_i64(row, "status").unwrap_or(-1)
        )
    })?;
    let backup = urls.iter().skip(1).cloned().next().unwrap_or_default();
    Ok(json!({
        "url": first,
        "backup": backup,
        "quality": field_str(row, "quality"),
        "payType": field_u64(row, "pay_type"),
    })
    .to_string())
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0)
}

fn http_post(url: &str, headers: &[(&str, &str)], body: &str) -> Result<String, String> {
    let mut map = Map::new();
    for (key, value) in headers {
        map.insert(key.to_string(), Value::String(value.to_string()));
    }
    let request = json!({ "url": url, "method": "POST", "headers": map, "body": body });
    http_fetch(&request.to_string()).map_err(|e| format!("网络请求失败 {}: {}", e.code, e.message))
}

// ---------------------------------------------------------------- 歌词

fn lyric(payload: &Value) -> Result<String, String> {
    let hash = payload
        .get("hash")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let artist = payload
        .get("artist")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let duration = payload
        .get("duration")
        .and_then(Value::as_u64)
        .unwrap_or(0);

    let keyword = format!("{name} {artist}").trim().to_string();
    let mut query = format!("duration={duration}&hash={hash}");
    if !keyword.is_empty() {
        query = format!("keyword={}&{query}", urlencode(&keyword));
    }
    let search_url = format!("https://lyrics.kugou.com/search?ver=1&man=no&client=pc&{query}");
    let search_json = get_json(&search_url)?;
    let candidates = search_json
        .get("candidates")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let candidate = candidates.first().ok_or("未找到歌词")?;
    let id = field_str(candidate, "id");
    let accesskey = field_str(candidate, "accesskey");
    if id.is_empty() || accesskey.is_empty() {
        return Err("歌词候选缺少下载凭证".into());
    }

    let download_url = format!(
        "https://lyrics.kugou.com/download?ver=1&client=pc&id={id}&accesskey={}&fmt=krc&charset=utf8",
        urlencode(&accesskey)
    );
    let download_json = get_json(&download_url)?;
    let content = download_json
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("");
    if content.is_empty() {
        return Err("歌词内容为空".into());
    }
    let krc = decode_krc(content)?;
    let (lrc, klyric) = convert_krc(&krc);
    if lrc.trim().is_empty() {
        return Err("歌词解析结果为空".into());
    }
    Ok(json!({ "lrc": lrc, "klyric": klyric, "tlyric": "" }).to_string())
}

fn decode_krc(content: &str) -> Result<String, String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(content.trim())
        .map_err(|e| format!("歌词 base64 解码失败: {e}"))?;
    if raw.len() <= 4 {
        return Err("歌词内容过短".into());
    }
    let mut data = raw[4..].to_vec();
    for (i, byte) in data.iter_mut().enumerate() {
        *byte ^= KRC_KEY[i % KRC_KEY.len()];
    }
    let inflated = {
        let mut decoder = flate2::read::ZlibDecoder::new(&data[..]);
        let mut text = String::new();
        decoder.read_to_string(&mut text).map(|_| text)
    };
    match inflated {
        Ok(text) if !text.is_empty() => Ok(text),
        _ => String::from_utf8(data).map_err(|e| format!("歌词解压失败: {e}")),
    }
}

/// KRC 原始行：`[起始毫秒,时长]<字偏移,时长,0>字...`
/// 转成播放器需要的普通 LRC 与逐字 klyric：`[mm:ss.xxx]<mm:ss.xxx>字...`
fn convert_krc(text: &str) -> (String, String) {
    let mut lrc = String::new();
    let mut klyric = String::new();
    for raw in text.lines() {
        let line = raw.trim();
        if !line.starts_with('[') {
            continue;
        }
        let Some(end) = line.find(']') else { continue };
        let head = &line[1..end];
        let Some((start_text, _duration_text)) = head.split_once(',') else {
            continue;
        };
        let Ok(start) = start_text.trim().parse::<u64>() else {
            continue;
        };
        let rest = &line[end + 1..];
        let mut plain = String::new();
        let mut words = String::new();
        for segment in rest.split('<').skip(1) {
            let Some((attrs, word)) = segment.split_once('>') else {
                continue;
            };
            let mut it = attrs.split(',');
            let offset = it
                .next()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(0);
            plain.push_str(word);
            words.push_str(&format!("<{}>{}", fmt_ms(start + offset), word));
        }
        if plain.is_empty() && !rest.is_empty() {
            plain = rest.trim().to_string();
        }
        if plain.trim().is_empty() {
            continue;
        }
        lrc.push_str(&format!("[{}]{}\n", fmt_ms(start), plain));
        if !words.is_empty() {
            klyric.push_str(&format!("[{}]{}\n", fmt_ms(start), words));
        }
    }
    (lrc, klyric)
}

fn fmt_ms(ms: u64) -> String {
    let minutes = ms / 60_000;
    let seconds = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{minutes:02}:{seconds:02}.{millis:03}")
}

// ---------------------------------------------------------------- 登录

fn login_qr_key(payload: &Value) -> Result<String, String> {
    // mode=std 用正式版授权（appid=1005），mode=concept 用概念版授权（appid=3116）
    let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("std");
    let qr_appid = if mode == "concept" { LITE_APPID } else { STD_APPID };
    let mut params = base_params();
    params.insert("appid".into(), "1014".into());
    params.insert("type".into(), "1".into());
    params.insert("plat".into(), "4".into());
    params.insert(
        "qrcode_txt".into(),
        format!("https://h5.kugou.com/apps/loginQRCode/html/index.html?appid={qr_appid}&"),
    );
    params.insert("srcappid".into(), "2919".into());

    let url = format!(
        "https://login-user.kugou.com/v2/qrcode?{}&signature={}",
        encode_params(&params),
        web_sign(&params)
    );
    let json = get_json_with(&url, &[("dfid", "-")])?;
    let status = json.get("status").and_then(Value::as_i64).unwrap_or(-1);
    if status != 1 {
        return Err(format!(
            "获取二维码失败：{}",
            json.get("error")
                .and_then(Value::as_str)
                .unwrap_or("未知错误")
        ));
    }
    let data = json.get("data").cloned().unwrap_or_else(|| json!({}));
    Ok(json!({
        "qrcode": data.get("qrcode").and_then(Value::as_str).unwrap_or(""),
        "image": data.get("qrcode_img").and_then(Value::as_str).unwrap_or(""),
        "expires": data.get("expires_in").and_then(Value::as_u64).unwrap_or(0),
    })
    .to_string())
}

struct QrLogin {
    status: i64,
    token: String,
    userid: String,
    nickname: String,
    avatar: String,
    vip_type: i64,
    vip_token: String,
}

fn parse_qr_login(json: &Value) -> QrLogin {
    let data = json.get("data").cloned().unwrap_or_else(|| json!({}));
    let top = field_i64(json, "status").unwrap_or(-1);
    // 顶层 status 只表示请求是否成功，扫码进度在 data.status
    let status = field_i64(&data, "status").unwrap_or(top);
    let token = data
        .get("token")
        .and_then(Value::as_str)
        .or_else(|| json.get("token").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    let mut userid = field_str(&data, "userid");
    if userid.is_empty() {
        userid = field_str(json, "userid");
    }
    QrLogin {
        status,
        token,
        userid,
        nickname: data
            .get("nickname")
            .and_then(Value::as_str)
            .or_else(|| json.get("nickname").and_then(Value::as_str))
            .unwrap_or("")
            .to_string(),
        avatar: data
            .get("pic")
            .and_then(Value::as_str)
            .or_else(|| json.get("pic").and_then(Value::as_str))
            .unwrap_or("")
            .to_string(),
        vip_type: field_i64(&data, "vip_type").unwrap_or(0),
        vip_token: field_str(&data, "vip_token"),
    }
}

fn login_qr_check(payload: &Value) -> Result<String, String> {
    let qrcode = payload
        .get("qrcode")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if qrcode.is_empty() {
        return Err("缺少二维码 key".into());
    }
    // 以用户选择的版本为主授权，另一个版本只做附带尝试
    let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("std");
    let std_mode = mode != "concept";
    let primary_appid = if std_mode { STD_APPID } else { LITE_APPID };
    let secondary_appid = if std_mode { LITE_APPID } else { STD_APPID };
    let settings = load_settings();
    let dev = ensure_dev(&settings);

    let primary = parse_qr_login(&qr_check(primary_appid, &qrcode, &dev)?);
    // 同一张二维码在另一个版本也检查一次：扫码用的 App 与所选版本不一致时也能登录
    let secondary = qr_check(secondary_appid, &qrcode, &dev)
        .ok()
        .map(|value| parse_qr_login(&value));

    let complete = |info: &QrLogin| {
        info.status == 4 && !info.token.is_empty() && !info.userid.is_empty()
    };
    let primary_ok = complete(&primary);
    let secondary_ok = secondary.as_ref().map(complete).unwrap_or(false);
    if !primary_ok && !secondary_ok {
        if primary.status == 4
            || secondary
                .as_ref()
                .map(|info| info.status == 4)
                .unwrap_or(false)
        {
            return Err(format!(
                "登录成功但未返回 token / userid（appid={primary_appid}）"
            ));
        }
        let scanned = primary.status == 2
            || secondary
                .as_ref()
                .map(|info| info.status == 2)
                .unwrap_or(false);
        let status = if scanned {
            2
        } else if primary.status == 1 {
            1
        } else {
            primary.status
        };
        if status != 1 {
            log(
                LogLevel::Info,
                &format!("酷狗扫码状态: {}（appid={primary_appid}）", status),
            );
        }
        return Ok(json!({ "status": status, "loggedIn": false }).to_string());
    }
    // 按用户选择的版本决定主授权，另一个版本拿到授权也一并保存
    let (std_login, lite_login) = if std_mode {
        (
            primary_ok.then_some(&primary),
            secondary.as_ref().filter(|info| complete(info)),
        )
    } else {
        (
            if secondary_ok {
                secondary.as_ref()
            } else {
                None
            },
            primary_ok.then_some(&primary),
        )
    };

    let mut settings = load_settings();
    match std_login.filter(|info| !info.token.is_empty() && !info.userid.is_empty()) {
        Some(info) => {
            settings.insert("token".into(), Value::String(info.token.clone()));
            settings.insert("userid".into(), Value::String(info.userid.clone()));
            settings.insert("vip_type".into(), json!(info.vip_type));
            settings.insert(
                "vip_token".into(),
                Value::String(info.vip_token.clone()),
            );
        }
        None => {
            // 两套凭据严格隔离：正式版字段只放正式版授权
            settings.remove("token");
            settings.remove("userid");
            settings.remove("vip_type");
            settings.remove("vip_token");
            settings.remove("vip_isvip");
            settings.remove("vip_label");
            settings.remove("vip_end_time");
        }
    }
    match lite_login.filter(|info| !info.token.is_empty() && !info.userid.is_empty()) {
        Some(info) => {
            settings.insert("lite_token".into(), Value::String(info.token.clone()));
            settings.insert(
                "lite_userid".into(),
                Value::String(info.userid.clone()),
            );
            settings.insert("lite_vip_type".into(), json!(info.vip_type));
            settings.insert(
                "lite_vip_token".into(),
                Value::String(info.vip_token.clone()),
            );
        }
        None => {
            settings.remove("lite_token");
            settings.remove("lite_userid");
            settings.remove("lite_vip_type");
            settings.remove("lite_vip_token");
            settings.remove("lite_vip_isvip");
            settings.remove("lite_vip_label");
            settings.remove("lite_vip_end_time");
        }
    }
    let display_nickname = if primary.nickname.is_empty() {
        secondary
            .as_ref()
            .map(|info| info.nickname.clone())
            .unwrap_or_default()
    } else {
        primary.nickname.clone()
    };
    let display_avatar = if primary.avatar.is_empty() {
        secondary
            .as_ref()
            .map(|info| info.avatar.clone())
            .unwrap_or_default()
    } else {
        primary.avatar.clone()
    };
    settings.insert(
        "nickname".into(),
        Value::String(display_nickname.clone()),
    );
    settings.insert("avatar".into(), Value::String(display_avatar.clone()));
    settings.insert(
        "login_mode".into(),
        Value::String(if std_mode { "std" } else { "concept" }.to_string()),
    );
    refresh_vip(&mut settings);
    save_settings(&settings)?;
    let auth = match (
        !setting_str(&settings, "token").is_empty(),
        !setting_str(&settings, "lite_token").is_empty(),
    ) {
        (true, true) => "正式版+概念版授权",
        (true, false) => "仅正式版授权",
        (false, true) => "仅概念版授权",
        (false, false) => "未获取授权",
    };
    log(LogLevel::Info, &format!("酷狗扫码登录成功（{auth}）"));
    Ok(json!({
        "status": 4,
        "loggedIn": true,
        "user": { "id": primary.userid, "name": display_nickname, "avatar": display_avatar },
    })
    .to_string())
}

fn qr_check(appid: &str, qrcode: &str, dev: &str) -> Result<Value, String> {
    let mut params = base_params();
    params.insert("appid".into(), appid.into());
    params.insert("plat".into(), "4".into());
    params.insert("srcappid".into(), "2919".into());
    params.insert("qrcode".into(), qrcode.into());
    params.insert("dev".into(), dev.into());
    let url = format!(
        "https://login-user.kugou.com/v2/get_userinfo_qrcode?{}&signature={}",
        encode_params(&params),
        web_sign(&params)
    );
    get_json_with(&url, &[("dfid", "-")])
}

fn login_info() -> String {
    let mut settings = load_settings();
    // 兼容旧版本：曾把概念版 token 回填到正式版字段，串用的凭据会让正式版播放接口一直失败
    let std_token = setting_str(&settings, "token");
    if !std_token.is_empty() && std_token == setting_str(&settings, "lite_token") {
        settings.remove("token");
        settings.remove("userid");
        let _ = save_settings(&settings);
    }
    let userid = effective_userid(&settings);
    let logged_in = (!setting_str(&settings, "token").is_empty()
        || !setting_str(&settings, "lite_token").is_empty())
        && !userid.is_empty();
    if logged_in {
        refresh_vip(&mut settings);
        let _ = save_settings(&settings);
    }
    let vip = if logged_in {
        vip_view(&settings)
    } else {
        json!({ "known": false })
    };
    json!({
        "loggedIn": logged_in,
        "stdAuthorized": !setting_str(&settings, "token").is_empty(),
        "liteAuthorized": !setting_str(&settings, "lite_token").is_empty(),
        "loginMode": setting_str(&settings, "login_mode"),
        "user": {
            "id": userid,
            "name": setting_str(&settings, "nickname"),
            "avatar": setting_str(&settings, "avatar"),
        },
        "vip": vip,
    })
    .to_string()
}

fn effective_userid(settings: &Map<String, Value>) -> String {
    let std = setting_str(settings, "userid");
    if std.is_empty() {
        setting_str(settings, "lite_userid")
    } else {
        std
    }
}

#[derive(Clone)]
struct VipInfo {
    is_vip: bool,
    label: String,
    end_time: String,
    vip_type: i64,
    vip_token: String,
}

/// 同一个查询里可能同时命中多个会员条目，优先 SVIP，其次看有效期更晚的
fn pick_vip(best: Option<VipInfo>, candidate: VipInfo) -> Option<VipInfo> {
    match best {
        None => Some(candidate),
        Some(current) => {
            let rank = |info: &VipInfo| if info.label.ends_with("SVIP") { 2 } else { 1 };
            let better = rank(&candidate) > rank(&current)
                || (rank(&candidate) == rank(&current)
                    && candidate.end_time > current.end_time);
            if better {
                Some(candidate)
            } else {
                Some(current)
            }
        }
    }
}

/// 分别检测正式版 / 概念版会员，各自写回自己的凭据（严格隔离）：
/// - 正式版：appid=1005 + 正式版签名 → vip_*
/// - 概念版：appid=3116 + 概念版签名 → lite_vip_*
fn refresh_vip(settings: &mut Map<String, Value>) {
    let std_token = setting_str(settings, "token");
    let std_userid = setting_str(settings, "userid");
    if !std_token.is_empty() && !std_userid.is_empty() {
        if let Some(info) = query_vip(
            settings,
            &std_token,
            &std_userid,
            STD_APPID,
            "20489",
            ANDROID_SALT,
            Some("concept"),
            "正式版",
        ) {
            apply_vip(settings, "", &info);
        }
    }
    let lite_token = setting_str(settings, "lite_token");
    let lite_userid = {
        let value = setting_str(settings, "lite_userid");
        if value.is_empty() {
            std_userid
        } else {
            value
        }
    };
    if !lite_token.is_empty() && !lite_userid.is_empty() {
        if let Some(info) = query_vip(
            settings,
            &lite_token,
            &lite_userid,
            LITE_APPID,
            LITE_CLIENTVER,
            LITE_SALT,
            Some("concept"),
            "概念版",
        ) {
            apply_vip(settings, "lite_", &info);
        }
    }
}

fn apply_vip(settings: &mut Map<String, Value>, prefix: &str, info: &VipInfo) {
    settings.insert(
        format!("{prefix}vip_isvip"),
        Value::String(if info.is_vip { "1" } else { "0" }.into()),
    );
    settings.insert(
        format!("{prefix}vip_label"),
        Value::String(info.label.clone()),
    );
    settings.insert(format!("{prefix}vip_type"), json!(info.vip_type));
    settings.insert(
        format!("{prefix}vip_end_time"),
        Value::String(info.end_time.clone()),
    );
    if !info.vip_token.is_empty() {
        settings.insert(
            format!("{prefix}vip_token"),
            Value::String(info.vip_token.clone()),
        );
    }
}

/// 登录态展示：正式版、概念版分别判断，互不覆盖
fn vip_view(settings: &Map<String, Value>) -> Value {
    let std_vip = setting_str(settings, "vip_isvip") == "1";
    let lite_vip = setting_str(settings, "lite_vip_isvip") == "1";
    let std_known = !setting_str(settings, "vip_isvip").is_empty();
    let lite_known = !setting_str(settings, "lite_vip_isvip").is_empty();
    let mut labels: Vec<String> = Vec::new();
    let mut end_time = String::new();
    if std_vip {
        let label = setting_str(settings, "vip_label");
        labels.push(if label.is_empty() {
            "正式版VIP".to_string()
        } else {
            label
        });
        end_time = setting_str(settings, "vip_end_time");
    }
    if lite_vip {
        let label = setting_str(settings, "lite_vip_label");
        labels.push(if label.is_empty() {
            "概念版VIP".to_string()
        } else {
            label
        });
        let lite_end = setting_str(settings, "lite_vip_end_time");
        if lite_end > end_time {
            end_time = lite_end;
        }
    }
    json!({
        "known": std_known || lite_known,
        "isVip": std_vip || lite_vip,
        "label": labels.join(" + "),
        "endTime": end_time,
        "stdVip": std_vip,
        "liteVip": lite_vip,
    })
}

fn query_vip(
    settings: &Map<String, Value>,
    token: &str,
    userid: &str,
    appid: &str,
    clientver: &str,
    salt: &str,
    busi_type: Option<&str>,
    prefix: &str,
) -> Option<VipInfo> {
    let dfid = {
        let value = setting_str(settings, "dfid");
        if value.is_empty() {
            "-".to_string()
        } else {
            value
        }
    };
    let mut params = BTreeMap::new();
    params.insert("appid".into(), appid.into());
    if let Some(busi) = busi_type {
        params.insert("busi_type".into(), busi.into());
    }
    params.insert("clienttime".into(), now_secs().to_string());
    params.insert("clientver".into(), clientver.into());
    params.insert("dfid".into(), dfid.clone());
    params.insert("mid".into(), device_mid());
    params.insert("token".into(), token.into());
    params.insert("userid".into(), userid.into());
    params.insert("uuid".into(), "-".into());
    let signature = android_sign_with(salt, &params, "");
    let url = format!(
        "https://kugouvip.kugou.com/v1/get_union_vip?{}&signature={signature}",
        encode_params(&params)
    );
    let clienttime = params.get("clienttime").cloned().unwrap_or_default();
    let mid = params.get("mid").cloned().unwrap_or_default();
    let body = http_get(
        &url,
        &[
            ("User-Agent", UA_ANDROID),
            ("dfid", dfid.as_str()),
            ("clienttime", clienttime.as_str()),
            ("mid", mid.as_str()),
            ("kg-rc", "1"),
            ("kg-thash", "5d816a0"),
            ("kg-rec", "1"),
            ("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F"),
        ],
    )
    .ok()?;
    let json = parse_json(&body).ok()?;
    let data = json.get("data")?;

    // 酷狗会员统一登记在 concept 业务线（vip_type=6 即超级VIP），正式版/概念版都按该业务线查询
    let mut best: Option<VipInfo> = None;
    let mut entry_summary: Vec<String> = Vec::new();
    if let Some(list) = data.get("busi_vip").and_then(Value::as_array) {
        for item in list {
            let item_type = field_str(item, "busi_type");
            let is_vip = field_i64(item, "is_vip") == Some(1);
            entry_summary.push(format!(
                "{item_type}/{}={}",
                field_str(item, "product_type"),
                if is_vip { 1 } else { 0 }
            ));
            if !is_vip {
                continue;
            }
            if let Some(want) = busi_type {
                if item_type != want {
                    continue;
                }
            }
            let product = field_str(item, "product_type");
            let label = match product.as_str() {
                "svip" => "SVIP",
                "tvip" => "VIP",
                _ => "会员",
            };
            best = pick_vip(
                best,
                VipInfo {
                    is_vip: true,
                    label: format!("{prefix}{label}"),
                    end_time: field_str(item, "vip_end_time"),
                    vip_type: field_i64(item, "vip_type").unwrap_or(6),
                    vip_token: token_field(item),
                },
            );
        }
    }
    // 根节点的会员信息（vip_type=6 为超级VIP）
    let root_vip_type = field_i64(data, "vip_type").unwrap_or(0);
    let root_end_time = field_str(data, "vip_end_time");
    let root_token = token_field(data);
    if root_vip_type > 0 || !root_end_time.is_empty() {
        best = pick_vip(
            best,
            VipInfo {
                is_vip: true,
                label: format!(
                    "{prefix}{}",
                    if root_vip_type >= 2 { "SVIP" } else { "VIP" }
                ),
                end_time: root_end_time,
                vip_type: if root_vip_type > 0 { root_vip_type } else { 6 },
                vip_token: root_token.clone(),
            },
        );
    }
    log(
        LogLevel::Info,
        &format!(
            "会员查询（appid={appid}, busi={}）：根节点 vip_type={root_vip_type}，条目[{}]",
            busi_type.unwrap_or("-"),
            entry_summary.join(",")
        ),
    );
    let mut info = best.unwrap_or_else(|| VipInfo {
        is_vip: false,
        label: String::new(),
        end_time: String::new(),
        vip_type: 0,
        vip_token: String::new(),
    });
    // 条目里经常不带 vip_token，统一回落到根节点
    if info.vip_token.is_empty() {
        info.vip_token = root_token;
    }
    Some(info)
}

fn token_field(value: &Value) -> String {
    let text = field_str(value, "vip_token");
    if text.is_empty() {
        field_str(value, "viptoken")
    } else {
        text
    }
}

fn login_logout() -> Result<String, String> {
    let mut settings = load_settings();
    for key in [
        "token",
        "userid",
        "nickname",
        "avatar",
        "vip_type",
        "vip_token",
        "vip_isvip",
        "vip_label",
        "vip_end_time",
        "lite_token",
        "lite_userid",
        "lite_vip_type",
        "lite_vip_token",
        "lite_vip_isvip",
        "lite_vip_label",
        "lite_vip_end_time",
        "login_mode",
    ] {
        settings.remove(key);
    }
    save_settings(&settings)?;
    Ok(json!({ "loggedIn": false }).to_string())
}

// ---------------------------------------------------------------- 通用工具

fn load_settings() -> Map<String, Value> {
    let raw = get_settings();
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

fn save_settings(settings: &Map<String, Value>) -> Result<(), String> {
    set_settings(&Value::Object(settings.clone()).to_string()).map_err(|e| e.message)
}

fn setting_str(settings: &Map<String, Value>, key: &str) -> String {
    settings
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn cookie_header(settings: &Map<String, Value>) -> String {
    let mut parts = Vec::new();
    for key in ["token", "userid", "dfid"] {
        let value = setting_str(settings, key);
        if !value.is_empty() {
            parts.push(format!("{key}={value}"));
        }
    }
    parts.join("; ")
}

fn http_get(url: &str, headers: &[(&str, &str)]) -> Result<String, String> {
    let mut map = Map::new();
    for (key, value) in headers {
        map.insert(key.to_string(), Value::String(value.to_string()));
    }
    let request = json!({ "url": url, "method": "GET", "headers": map });
    http_fetch(&request.to_string()).map_err(|e| format!("网络请求失败 {}: {}", e.code, e.message))
}

fn get_json(url: &str) -> Result<Value, String> {
    get_json_with(url, &[])
}

fn get_json_with(url: &str, extra: &[(&str, &str)]) -> Result<Value, String> {
    let mut headers = vec![("User-Agent", UA_WEB)];
    headers.extend_from_slice(extra);
    let body = http_get(url, &headers)?;
    parse_json(&body)
}

fn parse_json(body: &str) -> Result<Value, String> {
    serde_json::from_str(body).map_err(|e| {
        let preview: String = body.chars().take(200).collect();
        format!("接口返回的不是 JSON（{e}）：{preview}")
    })
}

fn field_str(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

fn field_u64(value: &Value, key: &str) -> u64 {
    match value.get(key) {
        Some(Value::Number(number)) => number.as_u64().unwrap_or(0),
        Some(Value::String(text)) => text.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

fn field_i64(value: &Value, key: &str) -> Option<i64> {
    match value.get(key) {
        Some(Value::Number(number)) => number.as_i64(),
        Some(Value::String(text)) => text.trim().parse().ok(),
        _ => None,
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn random_dfid() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static SEQ: AtomicU32 = AtomicU32::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let digest = format!("{:x}", md5::compute(format!("{nanos}-{seq}")));
    digest.chars().take(24).collect::<String>().to_ascii_uppercase()
}

fn device_mid() -> String {
    let mut settings = load_settings();
    if let Some(mid) = settings.get("mid").and_then(Value::as_str) {
        if mid.len() >= 8 {
            return mid.to_string();
        }
    }
    let seed = setting_str(&settings, "dfid");
    let digest = format!("{:x}", md5::compute(seed));
    let mid = hex_to_decimal(&digest);
    settings.insert("mid".into(), Value::String(mid.clone()));
    let _ = save_settings(&settings);
    mid
}

fn hex_to_decimal(hex: &str) -> String {
    let mut digits: Vec<u8> = vec![0];
    for ch in hex.chars() {
        let Some(value) = ch.to_digit(16) else { continue };
        let mut carry = value;
        for digit in digits.iter_mut() {
            let current = (*digit as u32) * 16 + carry;
            *digit = (current % 10) as u8;
            carry = current / 10;
        }
        while carry > 0 {
            digits.push((carry % 10) as u8);
            carry /= 10;
        }
    }
    digits
        .iter()
        .rev()
        .map(|digit| char::from(b'0' + digit))
        .collect()
}

fn base_params() -> BTreeMap<String, String> {
    let mut params = BTreeMap::new();
    params.insert("dfid".into(), "-".into());
    params.insert("mid".into(), device_mid());
    params.insert("uuid".into(), "-".into());
    params.insert("appid".into(), "1005".into());
    params.insert("clientver".into(), "20489".into());
    params.insert("clienttime".into(), now_secs().to_string());
    params
}

/// 酷狗 Web 接口签名：md5(salt + 按 key 排序的 k=v 拼接 + salt)
fn web_sign(params: &BTreeMap<String, String>) -> String {
    let joined: String = params
        .iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect();
    format!("{:x}", md5::compute(format!("{WEB_SALT}{joined}{WEB_SALT}")))
}

/// 酷狗 Android 接口签名：md5(salt + 按 key 排序的 k=v 拼接 + 请求体 + salt)
fn android_sign_with(salt: &str, params: &BTreeMap<String, String>, data: &str) -> String {
    let joined: String = params
        .iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect();
    format!("{:x}", md5::compute(format!("{salt}{joined}{data}{salt}")))
}

/// 扫码接口需要的设备标识，固定下来避免每次登录设备变化
fn ensure_dev(settings: &Map<String, Value>) -> String {
    let existing = setting_str(settings, "dev");
    if existing.len() >= 10 {
        return existing;
    }
    let dev = random_dfid().chars().take(10).collect::<String>();
    let mut updated = settings.clone();
    updated.insert("dev".into(), Value::String(dev.clone()));
    let _ = save_settings(&updated);
    dev
}

fn encode_params(params: &BTreeMap<String, String>) -> String {
    params
        .iter()
        .map(|(key, value)| format!("{key}={}", urlencode(value)))
        .collect::<Vec<_>>()
        .join("&")
}

fn urlencode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

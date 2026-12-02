// manifest.toml：插件元信息、权限、模块路径与兼容性校验

use std::fs;
use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

/// 当前宿主支持的插件 API 版本
pub const API_VERSION: u32 = 1;
/// 单个 WASM 模块上限 32MB
pub const MAX_WASM_SIZE: u64 = 32 * 1024 * 1024;
const MAX_MANIFEST_SIZE: u64 = 256 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Manifest {
    pub package: Package,
    pub module: ModuleSection,
    #[serde(default)]
    pub permissions: Permissions,
    /// 本轮只解析记录，不加载
    #[serde(default)]
    pub dsp_modules: Vec<toml::Value>,
    /// 本轮只解析记录，不加载
    #[serde(default)]
    pub native_provider: Vec<toml::Value>,
    /// 音乐源元信息，声明后插件会出现在搜索源选择里
    #[serde(default)]
    pub provider: Option<ProviderMeta>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ProviderMeta {
    /// 简短源标识，例如 kg，用于卡片角标
    pub id: String,
    /// 显示名，例如 酷狗音乐
    pub name: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Package {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_api_version")]
    pub api_version: u32,
    /// 形如 ">=1.5.0"，留空表示不限制
    #[serde(default)]
    pub requires_player: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModuleSection {
    /// 相对插件目录的 wasm 路径
    pub path: String,
    /// 常驻内存，不被闲置回收
    #[serde(default)]
    pub keep_alive: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Permissions {
    #[serde(default)]
    pub theme: bool,
    #[serde(default)]
    pub ui_panel: bool,
    #[serde(default)]
    pub music_provider: bool,
    #[serde(default)]
    pub lyric_modify: bool,
    #[serde(default)]
    pub plugin_fs: bool,
    #[serde(default)]
    pub dsp_param: bool,
    /// HTTP 域名白名单，支持 *.example.com 形式
    #[serde(default)]
    pub network: Vec<String>,
    /// 允许订阅的事件主题
    #[serde(default)]
    pub event_topics: Vec<String>,
}

fn default_api_version() -> u32 {
    API_VERSION
}

impl Manifest {
    /// 从插件目录读取并校验 manifest.toml，同时确认 WASM 模块存在且未超限
    pub fn load(dir: &Path) -> Result<Manifest, String> {
        let path = dir.join("manifest.toml");
        let size = fs::metadata(&path)
            .map_err(|_| "缺少 manifest.toml".to_string())?
            .len();
        if size > MAX_MANIFEST_SIZE {
            return Err("manifest.toml 超过 256KB".into());
        }
        let raw = fs::read_to_string(&path).map_err(|e| format!("读取 manifest.toml 失败: {e}"))?;
        let manifest: Manifest =
            toml::from_str(&raw).map_err(|e| format!("manifest.toml 解析失败: {e}"))?;
        manifest.validate()?;

        let wasm = dir.join(&manifest.module.path);
        let meta = fs::metadata(&wasm)
            .map_err(|_| format!("缺少 WASM 模块 {}", manifest.module.path))?;
        if !meta.is_file() {
            return Err(format!("{} 不是文件", manifest.module.path));
        }
        if meta.len() > MAX_WASM_SIZE {
            return Err("WASM 模块超过 32MB".into());
        }
        Ok(manifest)
    }

    /// 纯字段校验，不访问文件系统
    pub fn validate(&self) -> Result<(), String> {
        if !is_valid_id(&self.package.id) {
            return Err("package.id 非法：需为 3~64 位小写字母/数字/. _ -".into());
        }
        if self.package.name.trim().is_empty() {
            return Err("package.name 不能为空".into());
        }
        semver::Version::parse(&self.package.version)
            .map_err(|_| format!("package.version 不是合法版本号：{}", self.package.version))?;
        if self.package.api_version != API_VERSION {
            return Err(format!(
                "需要插件 API v{API_VERSION}，当前 manifest 声明 v{}",
                self.package.api_version
            ));
        }
        if let Some(req) = self.package.requires_player.as_deref() {
            let req = req.trim();
            if !req.is_empty() {
                check_player_version(req)?;
            }
        }
        validate_module_path(&self.module.path)?;
        if self.permissions.network.len() > 32 {
            return Err("permissions.network 条目过多".into());
        }
        if self.permissions.event_topics.len() > 32 {
            return Err("permissions.event_topics 条目过多".into());
        }
        if let Some(provider) = &self.provider {
            if !self.permissions.music_provider {
                return Err("声明 [provider] 需要 permissions.music_provider = true".into());
            }
            let valid = provider.id.len() >= 2
                && provider.id.len() <= 16
                && provider
                    .id
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
            if !valid {
                return Err("provider.id 需为 2~16 位小写字母/数字/-".into());
            }
            if provider.name.trim().is_empty() || provider.name.chars().count() > 32 {
                return Err("provider.name 需为 1~32 个字符".into());
            }
        }
        Ok(())
    }
}

fn check_player_version(req: &str) -> Result<(), String> {
    let req = semver::VersionReq::parse(req)
        .map_err(|e| format!("requires_player 不是合法版本约束：{e}"))?;
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION"))
        .map_err(|e| format!("宿主版本号解析失败：{e}"))?;
    if !req.matches(&current) {
        return Err(format!(
            "需要播放器 {req}，当前版本 {current}"
        ));
    }
    Ok(())
}

/// 插件 id 规则：3~64 位，小写字母开头，只允许小写字母、数字、`.` `_` `-`
pub fn is_valid_id(id: &str) -> bool {
    if id.len() < 3 || id.len() > 64 {
        return false;
    }
    if id == "." || id == ".." || id.contains("..") {
        return false;
    }
    let mut chars = id.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return false;
    }
    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
}

/// 模块路径必须是以 .wasm 结尾的安全相对路径
pub fn validate_module_path(path: &str) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("module.path 不能为空".into());
    }
    if path.len() > 200 {
        return Err("module.path 过长".into());
    }
    if !path.ends_with(".wasm") {
        return Err("module.path 必须以 .wasm 结尾".into());
    }
    if path.contains('\\') || path.contains(':') || path.starts_with('/') {
        return Err("module.path 不能是绝对路径或包含反斜杠".into());
    }
    let candidate = Path::new(path);
    if candidate
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("module.path 不能包含 . 或 .. 等特殊片段".into());
    }
    Ok(())
}

/// 目录名是否可安全删除（用于清理旧格式插件）
pub fn is_safe_dir_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains(':')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(id: &str, version: &str) -> Manifest {
        Manifest {
            package: Package {
                id: id.into(),
                name: "Demo".into(),
                version: version.into(),
                authors: vec![],
                description: String::new(),
                api_version: API_VERSION,
                requires_player: None,
            },
            module: ModuleSection {
                path: "plugin.wasm".into(),
                keep_alive: false,
            },
            permissions: Permissions::default(),
            dsp_modules: vec![],
            native_provider: vec![],
            provider: None,
        }
    }

    #[test]
    fn id_rules() {
        assert!(is_valid_id("com.example.neon"));
        assert!(is_valid_id("demo1"));
        assert!(!is_valid_id("ab"));
        assert!(!is_valid_id("Demo"));
        assert!(!is_valid_id("a..b"));
        assert!(!is_valid_id("com/example"));
    }

    #[test]
    fn module_path_rules() {
        assert!(validate_module_path("plugin.wasm").is_ok());
        assert!(validate_module_path("bin/plugin.wasm").is_ok());
        assert!(validate_module_path("../plugin.wasm").is_err());
        assert!(validate_module_path("C:/plugin.wasm").is_err());
        assert!(validate_module_path("plugin.txt").is_err());
        assert!(validate_module_path("bin\\plugin.wasm").is_err());
    }

    #[test]
    fn validate_ok_and_bad_version() {
        assert!(manifest("com.example.demo", "1.0.0").validate().is_ok());
        assert!(manifest("com.example.demo", "1.0").validate().is_err());
        assert!(manifest("bad id", "1.0.0").validate().is_err());
    }

    #[test]
    fn player_requirement() {
        let mut m = manifest("com.example.demo", "1.0.0");
        m.package.requires_player = Some(">=999.0.0".into());
        assert!(m.validate().is_err());
        m.package.requires_player = Some(">=0.0.1".into());
        assert!(m.validate().is_ok());
    }

    #[test]
    fn parse_sample() {
        let text = r#"
[package]
id = "com.example.neon"
name = "Neon"
version = "0.1.0"
authors = ["a"]
description = "d"
api_version = 1
requires_player = ">=1.0.0"

[module]
path = "plugin.wasm"
keep_alive = true

[permissions]
theme = true
music_provider = true
network = ["api.example.com"]
event_topics = ["track", "playback"]

[provider]
id = "demo"
name = "演示音源"
"#;
        let m: Manifest = toml::from_str(text).unwrap();
        assert!(m.validate().is_ok());
        assert!(m.permissions.theme);
        assert_eq!(m.permissions.event_topics.len(), 2);
        assert!(m.module.keep_alive);
        assert_eq!(m.provider.as_ref().unwrap().id, "demo");
    }
}

// ml-plugin：ML-Player WASM 插件开发工具
//
//   ml-plugin new demo --lang js|ts|rust --id com.example.demo --name Demo
//   ml-plugin build
//   ml-plugin dev --install-dir <播放器插件目录>

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use clap::{Parser, Subcommand};
use notify::Watcher;

const WIT: &str = include_str!("../../../wit/plugin.wit");

#[derive(Parser)]
#[command(name = "ml-plugin", version, about = "ML-Player WASM 插件开发工具")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// 生成新插件工程
    New {
        /// 工程目录名
        dir: String,
        /// 语言：js / ts / rust
        #[arg(long, default_value = "js")]
        lang: String,
        /// 插件 id，默认由目录名推导
        #[arg(long)]
        id: Option<String>,
        /// 插件显示名，默认与目录名一致
        #[arg(long)]
        name: Option<String>,
    },
    /// 编译并把插件包打成 zip
    Build {
        /// 输出目录
        #[arg(long, default_value = "dist")]
        out: String,
    },
    /// 编译、安装到播放器插件目录并触发热重载
    Dev {
        /// 播放器插件目录，省略时读环境变量 ML_PLUGIN_DIR
        #[arg(long)]
        install_dir: Option<String>,
        /// 输出目录
        #[arg(long, default_value = "dist")]
        out: String,
    },
}

fn main() {
    if let Err(error) = run() {
        eprintln!("错误: {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    match Cli::parse().command {
        Commands::New {
            dir,
            lang,
            id,
            name,
        } => cmd_new(&dir, &lang, id, name),
        Commands::Build { out } => {
            let zip = build_zip(Path::new("."), &out)?;
            println!("已生成插件包: {}", zip.display());
            Ok(())
        }
        Commands::Dev { install_dir, out } => cmd_dev(install_dir, &out),
    }
}

// ================= 模板 =================

const JS_PACKAGE: &str = r#"{
  "name": "REPLACE_ID",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "jco componentize src/index.js --wit wit --world plugin -o plugin.wasm"
  },
  "devDependencies": {
    "@bytecodealliance/jco": "^1.11.0",
    "@bytecodealliance/componentize-js": "^0.16.0"
  }
}
"#;

const JS_INDEX: &str = r#"// ML-Player WASM 插件（JavaScript）
// 导出函数返回 { tag: "ok" } 表示成功，{ tag: "err", val: "原因" } 表示失败。
import { log, getSettings } from "ml:plugin/host-api";

export function init() {
  log("info", `插件已启动，当前设置：${getSettings()}`);
  return { tag: "ok" };
}

export function onEvent(topic, payloadJson) {
  const envelope = JSON.parse(payloadJson);
  log("info", `收到事件 ${topic}: ${JSON.stringify(envelope.data)}`);
  return { tag: "ok" };
}

export function onFormChange(formId, valuesJson) {
  log("info", `表单 ${formId} 更新: ${valuesJson}`);
  return { tag: "ok" };
}
"#;

const TS_PACKAGE: &str = r#"{
  "name": "REPLACE_ID",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc && jco componentize dist/index.js --wit wit --world plugin -o plugin.wasm"
  },
  "devDependencies": {
    "@bytecodealliance/jco": "^1.11.0",
    "@bytecodealliance/componentize-js": "^0.16.0",
    "typescript": "^5.6.0"
  }
}
"#;

const TS_CONFIG: &str = r#"{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "outDir": "dist",
    "strict": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
"#;

const TS_INDEX: &str = r#"// ML-Player WASM 插件（TypeScript）
import { log, getSettings } from "ml:plugin/host-api";

type PluginResult = { tag: "ok" } | { tag: "err"; val: string };

export function init(): PluginResult {
  log("info", `插件已启动，当前设置：${getSettings()}`);
  return { tag: "ok" };
}

export function onEvent(topic: string, payloadJson: string): PluginResult {
  const envelope = JSON.parse(payloadJson) as { data: unknown };
  log("info", `收到事件 ${topic}: ${JSON.stringify(envelope.data)}`);
  return { tag: "ok" };
}

export function onFormChange(formId: string, valuesJson: string): PluginResult {
  log("info", `表单 ${formId} 更新: ${valuesJson}`);
  return { tag: "ok" };
}
"#;

const TS_TYPES: &str = r#"// 宿主 ABI 声明，供 tsc 做类型检查；实际实现由 jco 在打包时注入
declare module "ml:plugin/host-api" {
  export type LogLevel = "trace" | "debug" | "info" | "warn" | "error";
  export function log(level: LogLevel, message: string): void;
  export function getSettings(): string;
  export function setSettings(json: string): void;
  export function subscribe(topic: string): void;
  export function unsubscribe(topic: string): void;
  export function setTheme(json: string): void;
  export function clearTheme(): void;
  export function setDeclarativeForm(formId: string, json: string): void;
  export function httpFetch(requestJson: string): string;
}
"#;

const RUST_LIB: &str = r#"// ML-Player WASM 插件（Rust）
wit_bindgen::generate!({ path: "wit", world: "plugin" });

use exports::ml::plugin::plugin_api::Guest;
use ml::plugin::host_api::{get_settings, log, LogLevel};

struct Plugin;

impl Guest for Plugin {
    fn init() -> Result<(), String> {
        log(LogLevel::Info, &format!("插件已启动，当前设置：{}", get_settings()));
        Ok(())
    }

    fn on_event(topic: String, payload_json: String) -> Result<(), String> {
        log(LogLevel::Info, &format!("收到事件 {topic}: {payload_json}"));
        Ok(())
    }

    fn on_form_change(form_id: String, values_json: String) -> Result<(), String> {
        log(LogLevel::Info, &format!("表单 {form_id} 更新: {values_json}"));
        Ok(())
    }
}

export!(Plugin);
"#;

const README: &str = r#"# 插件工程

由 `ml-plugin new` 生成。

## 目录

- `manifest.toml` 插件元信息与权限
- `wit/plugin.wit` 宿主 ABI，请勿修改
- `src/` 插件源码

## 常用命令

```bash
ml-plugin build                 # 编译并打包成 dist/*.zip
ml-plugin dev --install-dir "插件目录"   # 编译 + 安装 + 热重载
```

插件目录可在播放器「设置 → 插件 → 插件目录」处查看。

## 权限

只在 `manifest.toml` 的 `[permissions]` 里打开真正需要的能力，例如主题插件需要
`theme = true`，需要发网络请求时把域名写进 `network`。
"#;

fn manifest_toml(id: &str, name: &str) -> String {
    format!(
        r#"[package]
id = "{id}"
name = "{name}"
version = "0.1.0"
authors = ["你的名字"]
description = "{name} 插件"
api_version = 1
requires_player = ">=1.4.0"

[module]
path = "plugin.wasm"
keep_alive = false

[permissions]
theme = false
ui_panel = false
network = []
event_topics = ["track", "playback"]
"#
    )
}

fn cmd_new(dir: &str, lang: &str, id: Option<String>, name: Option<String>) -> Result<(), String> {
    let root = PathBuf::from(dir);
    if root.exists() {
        return Err(format!("目录已存在：{}", root.display()));
    }
    let slug = id.unwrap_or_else(|| sanitize_id(dir));
    let title = name.unwrap_or_else(|| dir.to_string());
    fs::create_dir_all(root.join("src")).map_err(|e| e.to_string())?;
    fs::create_dir_all(root.join("wit")).map_err(|e| e.to_string())?;
    fs::write(root.join("wit").join("plugin.wit"), WIT).map_err(|e| e.to_string())?;
    fs::write(root.join("README.md"), README).map_err(|e| e.to_string())?;

    match lang {
        "js" => {
            fs::write(
                root.join("manifest.toml"),
                manifest_toml(&slug, &title),
            )
            .map_err(|e| e.to_string())?;
            fs::write(
                root.join("package.json"),
                JS_PACKAGE.replace("REPLACE_ID", &slug),
            )
            .map_err(|e| e.to_string())?;
            fs::write(root.join("src").join("index.js"), JS_INDEX).map_err(|e| e.to_string())?;
        }
        "ts" => {
            fs::write(
                root.join("manifest.toml"),
                manifest_toml(&slug, &title),
            )
            .map_err(|e| e.to_string())?;
            fs::write(
                root.join("package.json"),
                TS_PACKAGE.replace("REPLACE_ID", &slug),
            )
            .map_err(|e| e.to_string())?;
            fs::write(root.join("tsconfig.json"), TS_CONFIG).map_err(|e| e.to_string())?;
            fs::write(root.join("src").join("ml-plugin.d.ts"), TS_TYPES)
                .map_err(|e| e.to_string())?;
            fs::write(root.join("src").join("index.ts"), TS_INDEX).map_err(|e| e.to_string())?;
        }
        "rust" => {
            let crate_name = slug.replace(['.', '-'], "_");
            fs::write(
                root.join("manifest.toml"),
                manifest_toml(&slug, &title),
            )
            .map_err(|e| e.to_string())?;
            fs::write(
                root.join("Cargo.toml"),
                format!(
                    r#"[package]
name = "{crate_name}"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]

[dependencies]
wit-bindgen = "0.57"
"#
                ),
            )
            .map_err(|e| e.to_string())?;
            fs::write(root.join("src").join("lib.rs"), RUST_LIB).map_err(|e| e.to_string())?;
        }
        other => return Err(format!("未知语言 {other}，可选 js / ts / rust")),
    }

    println!("已创建插件工程：{}", root.display());
    println!("下一步：");
    match lang {
        "rust" => {
            println!("  cd {dir}");
            println!("  rustup target add wasm32-wasip2");
            println!("  ml-plugin dev --install-dir <插件目录>");
        }
        _ => {
            println!("  cd {dir}");
            println!("  npm install");
            println!("  ml-plugin dev --install-dir <插件目录>");
        }
    }
    Ok(())
}

fn sanitize_id(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| {
            let c = c.to_ascii_lowercase();
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect();
    if out.len() < 3 {
        out = format!("demo-{out}");
    }
    out
}

// ================= 编译与打包 =================

#[derive(Clone, Copy, PartialEq)]
enum Lang {
    Node,
    Rust,
}

fn detect_lang(root: &Path) -> Result<Lang, String> {
    if root.join("Cargo.toml").is_file() {
        Ok(Lang::Rust)
    } else if root.join("package.json").is_file() {
        Ok(Lang::Node)
    } else {
        Err("当前目录既没有 Cargo.toml 也没有 package.json".into())
    }
}

fn compile(root: &Path, lang: Lang) -> Result<PathBuf, String> {
    let wasm = root.join("plugin.wasm");
    match lang {
        Lang::Node => {
            if !root.join("node_modules").exists() {
                run_cmd(root, npm(), &["install"])?;
            }
            run_cmd(root, npm(), &["run", "build"])?;
        }
        Lang::Rust => {
            run_cmd(
                root,
                "cargo",
                &["build", "--release", "--target", "wasm32-wasip2"],
            )?;
            let release = root.join("target").join("wasm32-wasip2").join("release");
            let mut found = None;
            if let Ok(read) = fs::read_dir(&release) {
                for item in read.flatten() {
                    let path = item.path();
                    if path.extension().and_then(|e| e.to_str()) == Some("wasm") {
                        found = Some(path);
                        break;
                    }
                }
            }
            let source = found.ok_or_else(|| {
                format!(
                    "找不到编译产物，请确认已安装 wasm32-wasip2 目标：rustup target add wasm32-wasip2"
                )
            })?;
            fs::copy(&source, &wasm).map_err(|e| format!("复制 WASM 失败: {e}"))?;
        }
    }
    if !wasm.is_file() {
        return Err("编译完成但找不到 plugin.wasm".into());
    }
    validate_wasm(root, &wasm);
    Ok(wasm)
}

fn validate_wasm(root: &Path, wasm: &Path) {
    let status = Command::new("wasm-tools")
        .arg("validate")
        .arg(wasm)
        .current_dir(root)
        .status();
    match status {
        Ok(status) if status.success() => println!("wasm-tools 校验通过"),
        _ => println!("提示：未检测到可用的 wasm-tools，跳过 WASM 校验"),
    }
}

fn npm() -> &'static str {
    if cfg!(windows) {
        "npm.cmd"
    } else {
        "npm"
    }
}

fn run_cmd(root: &Path, program: &str, args: &[&str]) -> Result<(), String> {
    let status = Command::new(program)
        .args(args)
        .current_dir(root)
        .status()
        .map_err(|e| format!("执行 {program} 失败: {e}"))?;
    if !status.success() {
        return Err(format!("{program} {} 执行失败", args.join(" ")));
    }
    Ok(())
}

fn read_field(manifest: &str, key: &str) -> Option<String> {
    manifest.lines().find_map(|line| {
        let line = line.trim();
        let rest = line.strip_prefix(&format!("{key} = "))?;
        Some(rest.trim().trim_matches('"').to_string())
    })
}

fn build_zip(root: &Path, out: &str) -> Result<PathBuf, String> {
    let manifest_path = root.join("manifest.toml");
    let manifest = fs::read_to_string(&manifest_path)
        .map_err(|_| "当前目录缺少 manifest.toml".to_string())?;
    let id = read_field(&manifest, "id").ok_or("manifest.toml 缺少 id")?;
    let version = read_field(&manifest, "version").unwrap_or_else(|| "0.0.0".into());

    let lang = detect_lang(root)?;
    compile(root, lang)?;

    let dist = root.join(out);
    fs::create_dir_all(&dist).map_err(|e| e.to_string())?;
    let zip_path = dist.join(format!("{id}-{version}.zip"));
    let file = fs::File::create(&zip_path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    add_file(&mut zip, options, &manifest_path, "manifest.toml")?;
    add_file(&mut zip, options, &root.join("plugin.wasm"), "plugin.wasm")?;
    let icon = root.join("icon.png");
    if icon.is_file() {
        add_file(&mut zip, options, &icon, "icon.png")?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(zip_path)
}

fn add_file(
    zip: &mut zip::ZipWriter<fs::File>,
    options: zip::write::SimpleFileOptions,
    path: &Path,
    name: &str,
) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    zip.start_file(name, options)
        .map_err(|e| e.to_string())?;
    zip.write_all(&bytes).map_err(|e| e.to_string())?;
    Ok(())
}

// ================= dev =================

fn install_dir(explicit: Option<String>) -> Result<PathBuf, String> {
    if let Some(dir) = explicit {
        return Ok(PathBuf::from(dir));
    }
    if let Ok(dir) = std::env::var("ML_PLUGIN_DIR") {
        return Ok(PathBuf::from(dir));
    }
    Err("缺少插件目录：请传 --install-dir，或设置环境变量 ML_PLUGIN_DIR".into())
}

fn install(root: &Path, target_root: &Path) -> Result<(), String> {
    let manifest = fs::read_to_string(root.join("manifest.toml")).map_err(|e| e.to_string())?;
    let id = read_field(&manifest, "id").ok_or("manifest.toml 缺少 id")?;
    let dest = target_root.join(&id);
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    fs::copy(root.join("manifest.toml"), dest.join("manifest.toml"))
        .map_err(|e| e.to_string())?;
    fs::copy(root.join("plugin.wasm"), dest.join("plugin.wasm")).map_err(|e| e.to_string())?;
    let icon = root.join("icon.png");
    if icon.is_file() {
        let _ = fs::copy(icon, dest.join("icon.png"));
    }
    // 写入触发文件，播放器监听到后立即热重载
    fs::write(dest.join(".dev-trigger"), timestamp_millis().to_string())
        .map_err(|e| e.to_string())?;
    println!("已安装到 {}", dest.display());
    Ok(())
}

fn cmd_dev(install_dir: Option<String>, out: &str) -> Result<(), String> {
    let root = PathBuf::from(".");
    let target_root = self::install_dir(install_dir)?;
    build_zip(&root, out)?;
    install(&root, &target_root)?;
    println!("监听源码变化中，Ctrl+C 退出");

    let (tx, rx) = std::sync::mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |event| {
        let _ = tx.send(event);
    })
    .map_err(|e| format!("启动文件监听失败: {e}"))?;
    for dir in ["src", "wit"] {
        let path = root.join(dir);
        if path.exists() {
            let _ = watcher.watch(&path, notify::RecursiveMode::Recursive);
        }
    }
    let _ = watcher.watch(&root.join("manifest.toml"), notify::RecursiveMode::NonRecursive);

    let mut last = Instant::now() - Duration::from_secs(1);
    loop {
        let Ok(Ok(_event)) = rx.recv() else {
            break;
        };
        if last.elapsed() < Duration::from_millis(300) {
            continue;
        }
        last = Instant::now();
        match build_zip(&root, out).and_then(|_| install(&root, &target_root)) {
            Ok(()) => println!("已热重载"),
            Err(e) => eprintln!("构建失败: {e}"),
        }
    }
    Ok(())
}

fn timestamp_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

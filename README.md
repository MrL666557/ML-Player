# ML Player

> 基于 Tauri 2.0 与 Rust 构建的轻量桌面音乐播放器 —— 更小、更快、全新界面。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Tauri](https://img.shields.io/badge/Tauri-2.0-%2324C8D8?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-1.80%2B-%23DEA584?logo=rust&logoColor=white)](https://www.rust-lang.org)

## 项目简介

ML Player 是一款使用 **Tauri 2.0 + 原生 HTML / CSS / JavaScript** 构建的桌面音乐播放器。前端无框架依赖，Rust 后端统一处理网络请求、文件操作、ID3 标签读写等原生能力，兼具轻量体积与流畅体验。

- 支持网易云在线音乐与本地音乐播放
- 三种音乐墙样式（马赛克封面墙 / 海报墙 / 胶片墙），大歌单也流畅
- 多种歌词可视化模式 + 流体背景动画（封面主色驱动）
- 内置 WASM 插件系统，支持第三方扩展

## 功能一览

### 在线音乐（网易云）
- 解析网易云单曲 / 歌单分享链接，自动识别并加载
- 关键词搜索歌曲、歌手、专辑
- 在线播放、歌词同步显示
- 下载音乐，封面写入 MP3 ID3 标签，可选保存同名 `.lrc` 歌词
- 歌单详情、歌手专辑、收藏状态同步

### 本地音乐
- 打开本地音乐文件夹，自动扫描全部音频文件
- 支持格式：MP3、FLAC、WAV、OGG、OPUS、M4A、AAC、WMA、ALAC、APE、WV、DSF 等
- 自动识别封面：同名图片 → 文件夹封面（`cover.jpg` / `folder.jpg` / `album.jpg`）→ MP3 内嵌 ID3 APIC
- 自动识别歌词：同名 `.lrc` 或 `.txt`
- 支持 `.mlboxignore` 忽略规则（兼容历史命名 `.foliaignore`）
- 从 MP3 ID3 标签读取歌名与歌手，无标签则回退文件名

### 音乐墙
- **马赛克封面墙**：球形封面云，鼠标拖动平移、滚轮缩放，点击放大查看详情
- **海报墙**：竖向海报卡片横向滚动，悬停展开信息
- **胶片墙**：胶片帧风格，滚动浏览
- 三种墙均支持：点击播放、切歌自动居中、大歌单（上千首）性能优化

### 歌词与可视化
- 逐行高亮同步歌词
- 多模式歌词可视化：经典、双行、粒子、墨迹、摇摆、瀑布等
- 封面主色提取，驱动流体背景动画

### 播放器
- 播放模式：列表循环 / 单曲循环 / 随机播放
- 播放速度调节、音量控制、进度拖拽
- 播放历史记录
- 迷你窗口（桌面歌词悬浮窗）

### 歌单管理
- 我喜欢的音乐（爱心收藏）
- 自建歌单（创建、添加歌曲、设置封面）
- 歌单本地缓存（localStorage）

### 界面
- 无边框窗口 + Windows 11 原生圆角（DWM API）
- 毛玻璃 / 透明效果
- 自定义背景图片
- 多主题切换（内置主题 + 外部 CSS 主题插件）

### 插件系统（WASM）
- 统一 zip 插件包：`manifest.toml` + `plugin.wasm`
- wasmtime 组件运行时，每个插件独立实例，崩溃 / 死循环 / 超内存只影响自身
- 权限白名单：主题、声明式界面、事件订阅、网络域名
- 安装 / 启用 / 禁用 / 重载 / 卸载即时生效，无需重启
- `ml-plugin` CLI 支持新建 / 构建 / 热重载
- 开发文档见 [docs/WASM插件开发指南.md](docs/WASM插件开发指南.md)

## 技术栈

| 层级 | 技术 |
|------|------|
| 前端 | HTML + CSS + Vanilla JS（无框架） |
| 后端 | Rust + Tauri 2.0 |
| 构建 | Vite（前端）+ Cargo（Rust） |
| 打包 | Tauri 2.0（NSIS 安装包） |
| 插件 | WebAssembly Component Model + wasmtime |

### 主要 Rust 依赖
- **tauri 2.0** — 桌面应用框架
- **reqwest** — HTTP 客户端（rustls-tls）
- **tokio** — 异步运行时
- **rfd** — 原生文件 / 文件夹选择对话框
- **id3** — MP3 ID3v2 标签读写
- **aes / cbc / md-5 / base64 / num-bigint** — 网易云 API 加密算法
- **wasmtime** — WASM 插件运行时
- **windows** — Windows DWM API（无边框窗口圆角）

## 项目结构

```
ML-Player/
├── src/                        # 前端 + Rust 后端源码
│   ├── index.html              # 主页面
│   ├── styles.css              # 全局样式
│   ├── renderer.js             # 前端主逻辑
│   ├── wall-themes.js          # 音乐墙主题系统
│   ├── flow-lyric.js           # 流光歌词渲染
│   ├── pv.js / pv-ai.js        # 歌词可视化
│   ├── vis-*.js                # 各种可视化模式
│   ├── main.rs                 # Rust 后端入口（命令 / API / 下载）
│   ├── audio_engine.rs         # 音频引擎
│   ├── plugin/                 # WASM 插件宿主
│   │   ├── manifest.rs         #   manifest 解析与校验
│   │   ├── runtime.rs          #   wasmtime 运行时
│   │   ├── host.rs             #   宿主能力与权限校验
│   │   ├── manager.rs          #   启停 / 重载 / 安装
│   │   └── ...
│   └── themes/builtin/         # 内置主题（film / poster）
├── public/                     # 前端静态资源（字体 / CSS / 解析器）
├── plugins/                    # 官方插件（如 kugou-music 酷狗音乐）
├── crates/
│   ├── ml-plugin-cli/          # ml-plugin 开发 CLI
│   └── ml-plugin-sdk/          # Rust 插件 SDK
├── wit/
│   └── plugin.wit              # 插件 ABI 定义
├── capabilities/               # Tauri 权限配置
├── gen/schemas/                # 生成的 JSON Schema
├── tests/                      # 测试数据
├── docs/
│   └── WASM插件开发指南.md     # 插件开发文档
├── icons/                      # 应用图标
├── Cargo.toml                  # Rust 依赖
├── Tauri.toml                  # Tauri 应用配置
├── build.rs                    # Tauri 构建脚本
├── vite.config.js              # Vite 配置
└── package.json                # npm 脚本
```

## 本地开发

### 环境要求
- Node.js ≥ 18
- Rust 工具链（[rustup](https://rustup.rs)）
- Tauri 2.0 前置依赖：Windows 上需安装 [Microsoft C++ 生成工具](https://visualstudio.microsoft.com/visual-cpp-build-tools/) 与 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

### 命令

```bash
# 安装前端依赖
npm install

# 启动开发模式（Vite + Tauri 热重载）
npm run dev

# 构建生产安装包
npm run build

# 仅构建前端
npm run vite:build
```

## 数据存储

应用数据存储在 WebView2 的 localStorage 中：

```
C:\Users\<用户名>\AppData\Local\com.mrl.mlplayer\EBWebView\Local Storage\leveldb\
```

存储内容包括：播放历史、喜欢的音乐、自建歌单、背景图片、字体设置、下载路径、音量、歌词下载开关等。

## 工程约定

- 外部脚本和资源本地化，不依赖 CDN
- 前端访问外部 API 通过 Rust 后端代理，规避 CSP 限制
- 本地文件路径使用 Tauri 内置 `convertFileSrc` 转为 asset URL
- 发布新版本时，`Cargo.toml` 与 `Tauri.toml` 的 `version` 字段需同步更新

## 致谢

- [Tauri](https://tauri.app) — 桌面应用框架
- [Vite](https://vitejs.dev) — 前端构建工具
- [Font Awesome](https://fontawesome.com) — 图标字体
- [lrc-file-parser](https://github.com/weirongxu/lrc-file-parser) — 歌词解析

## License

[MIT](LICENSE) © 2026 Mr_liu

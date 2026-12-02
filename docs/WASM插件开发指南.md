# ML-Player WASM 插件开发指南

> 适用版本：播放器 1.4.x，插件 ABI `ml:plugin@0.1.0`
>
> 本文档对应全新的 WASM 插件体系。

---

## 1. 这套插件系统是什么

每个插件都是一个标准 **WebAssembly 组件**（Component Model，WASI 0.2），由播放器内置的 wasmtime 运行时加载。宿主与插件之间通过一份固定的 WIT 接口通信，所有复杂数据（设置、主题、表单、事件）都用 JSON 字符串传递，因此新增字段不会破坏旧插件。

核心特性：

| 能力 | 说明 |
| --- | --- |
| 故障隔离 | 每个插件一个独立 WASM 实例，崩溃、死循环、超内存只销毁自己，不影响播放器 |
| 权限白名单 | 主题、界面、事件订阅、网络访问等能力都必须先在 manifest 声明 |
| 即时生效 | 安装、启用、禁用、重载、卸载全部即时完成，**无需重启播放器** |
| 热重载 | `ml-plugin dev` 改完源码自动编译、安装并触发热重载 |
| 声明式界面 | 插件不直接写 HTML，用 JSON 描述设置表单，由播放器原生渲染 |
| 主题注入 | 插件只能提交 CSS 变量与受限 CSS，不能加载外部资源 |
| 统一日志 | 每个插件一份日志文件，播放器内置日志面板 |

插件包就是一个 zip：

```
manifest.toml      # 元信息与权限（必需）
plugin.wasm        # WASM 组件（必需）
icon.png           # 图标（可选）
```

zip 里可以多包一层目录，安装时会自动找到含 `manifest.toml` 的那一层。

---

## 2. 五分钟上手

### 2.1 安装 CLI

从官方发布的 `ml-plugin` 工具链包中获取可执行文件，放到任意目录并加入系统 `PATH`，然后验证：

```bash
ml-plugin --version
```

能正常输出版本号即安装完成。工具链与播放器源码完全独立，开发插件不需要播放器源码。

### 2.2 生成工程

```bash
ml-plugin new hello --lang js --id com.example.hello --name "Hello 插件"
# 也支持 --lang ts / --lang rust
```

生成的目录结构：

```
hello/
├── manifest.toml      # 元信息与权限
├── wit/plugin.wit     # 宿主 ABI，不要修改
├── src/index.js       # 插件入口
├── package.json
└── README.md
```

### 2.3 安装工具链

- **JS / TS**：需要 Node.js 18+，首次 `dev`/`build` 会自动执行 `npm install`（会下载 jco 与 componentize-js）。
- **Rust**：需要 Rust 工具链，并安装 WASI 0.2 编译目标：

```bash
rustup target add wasm32-wasip2
```

### 2.4 构建与安装

```bash
cd hello

# 一次性构建可安装的 zip
ml-plugin build

# 或者进入开发模式：编译 → 安装到插件目录 → 监听源码变化自动热重载
ml-plugin dev --install-dir "<播放器插件目录>"
```

插件目录可以在播放器「设置 → 插件」页面看到，点「打开插件目录」即可定位并复制其路径。也可以设置环境变量 `ML_PLUGIN_DIR` 代替 `--install-dir`。

`dev` 模式的工作方式：编译完成后把 `manifest.toml`、`plugin.wasm` 复制进插件目录，并写一个 `.dev-trigger` 文件；播放器监听到该文件后 300ms 去抖并热重载插件。

### 2.5 在播放器里启用

打开「设置 → 插件」，新插件会出现在「已安装插件」列表里，状态为「运行中」。点击「日志」可以实时查看插件输出。

---

## 3. 工程结构与 manifest

### 3.1 manifest.toml 全字段

```toml
[package]
id = "com.example.hello"        # 必填，插件唯一标识
name = "Hello 插件"              # 必填，显示名
version = "0.1.0"               # 必填，合法 semver
authors = ["你的名字"]           # 可选
description = "示例插件"          # 可选，显示在插件列表
api_version = 1                 # 必填，当前只支持 1
requires_player = ">=1.4.0"     # 可选，semver 约束，不匹配则拒绝安装

[module]
path = "plugin.wasm"            # 必填，相对路径，必须以 .wasm 结尾
keep_alive = false              # 可选，true 表示常驻，不被闲置回收

[permissions]
theme = false                   # 允许 set-theme / clear-theme
ui_panel = false                # 允许 set-declarative-form
music_provider = false          # 允许导出 music-provider，成为可选音源
lyric_modify = false            # 预留，本轮仅记录
plugin_fs = false               # 预留，本轮仅记录
dsp_param = false               # 预留，本轮仅记录
network = []                    # HTTP 域名白名单
event_topics = []               # 允许订阅的事件主题

# 音源插件专属：声明 music_provider = true 后必填
[provider]
id = "kg"                       # 2~16 位小写字母 / 数字 / -
name = ""                       # 1~32 字符，显示在搜索页音源选择中
```                             

### 3.2 校验规则

| 字段 | 规则 |
| --- | --- |
| `package.id` | 3~64 位，首字符为小写字母或数字，只允许 `a-z 0-9 . _ -`，不能包含 `..` |
| `package.version` | 必须能被解析为 semver，例如 `1.0.0`（`1.0` 不合法） |
| `package.api_version` | 必须等于 `1` |
| `module.path` | 相对路径、以 `.wasm` 结尾、不能含 `..`、反斜杠或盘符，长度 ≤ 200 |
| `provider` | 仅当 `music_provider = true` 时允许；`id` 为 2~16 位小写字母/数字/`-`，`name` 为 1~32 字符 |
| WASM 大小 | ≤ 32MB |
| `manifest.toml` | ≤ 256KB |

任一条件不满足，插件会以「异常」状态显示，并在列表里给出原因。

> `id` 同时也是插件目录名、设置存储键与日志文件名。发布后不要修改 `id`，否则会被当成另一个插件。

### 3.3 权限说明

权限在 manifest 中声明后，**仍然需要在调用宿主函数时满足白名单**：

| 权限 | 控制的能力 | 不满足时 |
| --- | --- | --- |
| `theme` | `set-theme` / `clear-theme` | 返回 `permission-denied` |
| `ui_panel` | `set-declarative-form` | 返回 `permission-denied` |
| `music_provider` | 导出 `music-provider` 并出现在搜索页音源选择 | 插件不参与音源选择 |
| `network` | `http-fetch` 请求域名 | 返回 `permission-denied` |
| `event_topics` | `subscribe` 主题 | 返回 `permission-denied` |

`log`、`get-settings`、`set-settings`、`unsubscribe` 属于基础能力，无需开启权限。

`network` 支持精确域名与通配子域名：

```toml
network = ["api.example.com", "*.music.test"]
```

`*.music.test` 同时匹配 `music.test` 与任意 `x.music.test`，不匹配 `music.test.evil.com`。

---

## 4. 宿主 ABI

`wit/plugin.wit` 是宿主与插件之间唯一的契约，由 CLI 生成到工程里，**不要修改**：

```wit
package ml:plugin@0.1.0;

interface types {
    enum log-level { trace, debug, info, warn, error }
    record plugin-error { code: string, message: string }
}

interface host-api {
    use types.{log-level, plugin-error};

    log: func(level: log-level, message: string);
    get-settings: func() -> string;
    set-settings: func(json: string) -> result<_, plugin-error>;

    subscribe: func(topic: string) -> result<_, plugin-error>;
    unsubscribe: func(topic: string) -> result<_, plugin-error>;

    set-theme: func(json: string) -> result<_, plugin-error>;
    clear-theme: func() -> result<_, plugin-error>;

    set-declarative-form: func(form-id: string, json: string) -> result<_, plugin-error>;
    http-fetch: func(request-json: string) -> result<string, plugin-error>;
}

interface plugin-api {
    init: func() -> result<_, string>;
    on-event: func(topic: string, payload-json: string) -> result<_, string>;
    on-form-change: func(form-id: string, values-json: string) -> result<_, string>;
}

interface music-provider {
    call: func(op: string, payload-json: string) -> result<string, string>;
}

world plugin {
    import host-api;
    export plugin-api;
}

// 音源插件使用这个 world：多导出一个 music-provider
world music-plugin {
    import host-api;
    export plugin-api;
    export music-provider;
}
```

插件必须导出 `plugin-api` 的三个函数，三者都是同步函数：

| 导出 | 调用时机 | 说明 |
| --- | --- | --- |
| `init` | 实例创建后调用一次 | 初始化、订阅事件、应用主题、提交设置表单 |
| `on-event` | 收到订阅的事件时 | `topic` 为事件主题，`payload-json` 是事件信封 |
| `on-form-change` | 用户在设置面板保存后 | `values-json` 是**完整的**设置对象 JSON |

返回 `result` 的 `err` 会被写入插件日志，并标记为插件错误；`init` 失败会直接销毁实例。

### 4.1 音乐源接口（music-provider）

声明 `permissions.music_provider = true` 与 `[provider]` 后，插件可以额外导出 `music-provider`，宿主会在搜索页把它列为可选音源（与内置网易云并列）。所有数据都是 JSON 字符串，`call` 返回的 `err` 会直接提示给用户。

| `op` | payload | 返回 |
| --- | --- | --- |
| `search` | `{ keyword, page, pagesize }` | 歌曲数组，见下 |
| `audio-url` | `{ hash, albumId? }` | `{ url, backup, quality, payType }` |
| `lyric` | `{ hash, name, artist, duration }` | `{ lrc, klyric, tlyric }` |
| `login.qr.key` | `{}` | `{ qrcode, image(data URL), expires }` |
| `login.qr.check` | `{ qrcode }` | `{ status, loggedIn, user? }` |
| `login.info` | `{}` | `{ loggedIn, user }` |
| `login.logout` | `{}` | `{ loggedIn: false }` |

搜索返回的歌曲对象需要包含 `name`、`artist`、`album`、`duration`（秒）、`pic`、`url`、`lrc`、`source`：

- `url` / `lrc` 用自定义协议前缀（如 `kugou-url:<hash>`、`kugou-lrc:<hash>`），宿主播放与加载歌词时会带着这个前缀回调插件；
- `pic` 推荐返回带 `{size}` 占位符的地址（如 `.../stdmusic/{size}/xxx.jpg`），播放器会按 80 / 200 / 520 等尺寸替换，实现多分辨率封面；
- `source` 填 `[provider].id`，搜索结果卡片与音乐墙会据此显示音源角标；
- 逐字歌词用 `klyric`，格式为 `[mm:ss.mmm]<mm:ss.mmm>字...`，宿主会切换为逐字高亮模式。

`call` 默认有约 60 秒 CPU 时限，适合内部串行发起多次网络请求；普通插件的 `init` / `on-event` 仍为 2 秒。

---

## 5. 宿主能力详解

### 5.1 日志

```
log(level, message)
```

- 写入 `<应用数据目录>/plugin-logs/<id>.log`，单文件超过 256KB 自动清空。
- 同时输出到播放器进程控制台。
- 播放器「插件 → 日志」面板可查看每个插件最近 400 行。

### 5.2 设置

```
get-settings() -> string
set-settings(json) -> result
```

- 设置是任意 JSON 对象，上限 64KB。
- 存储在 `<应用数据目录>/plugin_settings.json`，与插件 id 绑定。
- `set-settings` 会立刻落盘，并更新插件自己的设置快照。
- 注意：插件主动 `set-settings` **不会**回调 `on-form-change`，只有用户在设置面板修改时才会收到。

### 5.3 事件

```json
{
  "v": 1,
  "topic": "track",
  "ts": 1730000000,
  "data": { "name": "歌名", "artist": "歌手", "album": "专辑" }
}
```

订阅流程：

1. 在 manifest 的 `permissions.event_topics` 里声明主题；
2. 在 `init` 中调用 `subscribe("track")`。

播放器当前会广播的事件：

| topic | data | 触发时机 |
| --- | --- | --- |
| `track` | `{ name, artist, album }` | 切歌 |
| `playback` | `{ state: "playing" }` / `{ state: "paused" }` | 播放 / 暂停 |

自定义事件也可以通过前端的 `plugin_emit_event` 命令注入，主题长度 ≤ 64。

事件队列每个插件 128 条，满了直接丢弃新事件，避免慢插件拖垮宿主。

### 5.4 主题

```
set-theme(json)      // 需要 permissions.theme
clear-theme()        // 需要 permissions.theme
```

主题 JSON：

```json
{
  "vars": {
    "--accent": "#ff5c8a",
    "--accent-soft": "rgba(255, 92, 138, 0.25)"
  },
  "css": ".player-bar { border-color: var(--accent) !important; }"
}
```

限制：

| 项 | 限制 |
| --- | --- |
| 整个 JSON | ≤ 96KB |
| `vars` 数量 | ≤ 128 |
| 变量名 | 必须 `--` 开头，只允许字母、数字、`-`、`_`，长度 3~64 |
| 变量值 | 字符串，≤ 512 字符 |
| `css` | ≤ 64KB |
| 禁止内容 | `@import`、`url(`、`expression(`、`javascript:`、`</style`、`behavior:` |

播放器把 `vars` 注入 `:root`，`css` 原样注入一个 `<style id="plugin-theme-<id>">`。插件停止、禁用、卸载时会自动清除主题。

多个插件可以同时设置主题，后注入的变量会覆盖先前的同名变量。

### 5.5 声明式设置表单

```
set-declarative-form(form-id, json)   // 需要 permissions.ui_panel
```

推荐在 `init` 里提交，`form-id` 使用 `main`：

```json
{
  "title": "外观设置",
  "fields": [
    { "key": "enabled", "type": "switch", "label": "启用特效", "default": true },
    { "key": "accent", "type": "color", "label": "主色调", "default": "#ff5c8a" },
    { "key": "intensity", "type": "range", "label": "强度", "min": 0, "max": 100, "step": 1, "default": 50 },
    { "key": "mode", "type": "select", "label": "模式", "options": [
        { "value": "soft", "label": "柔和" },
        { "value": "hard", "label": "强烈" }
      ], "default": "soft" },
    { "key": "token", "type": "password", "label": "Token", "description": "仅保存在本地" }
  ]
}
```

字段类型：

| type | 说明 | 额外字段 |
| --- | --- | --- |
| `text` | 单行文本 | — |
| `number` | 数字输入 | `min` / `max` / `step` |
| `range` | 滑杆 | `min` / `max` / `step` |
| `switch` | 开关 | — |
| `select` | 下拉框 | `options`（字符串数组或 `{value,label}` 数组） |
| `color` | 颜色选择 | — |
| `textarea` | 多行文本 | `rows` |
| `password` | 密码输入 | — |

通用字段：`key`（必填，≤ 64）、`label`、`description`、`default`。

限制：表单 JSON ≤ 32KB，字段 ≤ 40 个。

用户修改后前端会 300ms 防抖调用 `plugin_set_settings`，宿主保存设置并调用插件的 `on-form-change("main", valuesJson)`。插件也可以在这个回调里重新提交表单，实现联动（例如开关打开后追加字段）。

### 5.6 网络请求

```
http-fetch(request-json) -> result<string, plugin-error>   // 需要 permissions.network
```

请求 JSON：

```json
{
  "url": "https://api.example.com/v1/lyric?id=1",
  "method": "GET",
  "headers": { "Accept": "application/json" },
  "body": null
}
```

限制：

- 只允许 `http` / `https`，域名必须在 `permissions.network` 白名单内；
- 只支持 `GET` / `POST`；
- 超时 15 秒；
- 响应体 ≤ 1MB，按 UTF-8 读取（非法字节会被替换）；
- 非 2xx 直接返回错误。

需要解析二进制时，请让服务端提供 base64 或文本形式。

---

## 6. 运行时与资源限制

| 项目 | 限制 |
| --- | --- |
| 内存 | 每个实例 64MB |
| Table 元素 | 10,000 |
| 子实例 | 8 |
| 单次调用计算时间 | 约 2 秒（epoch 中断） |
| `init` 等待 | 10 秒 |
| 事件 / 表单回调等待 | 30 秒 |
| 事件队列 | 128 条 |
| 闲置回收 | `keep_alive = false` 时闲置 300 秒回收实例 |

任何超时、trap、panic 都会销毁该插件的实例并记录日志，插件下一事件到来时会重新实例化（再次调用 `init`）。因此 `init` 必须可重复执行且不依赖进程级状态。

`keep_alive = true` 适合需要长期保留内存状态的插件，代价是常驻内存。

---

## 7. 三语言模板

### 7.1 JavaScript

`src/index.js` 通过 `ml:plugin/host-api` 导入宿主能力，导出三个函数：

```js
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
```

返回约定：成功 `{ tag: "ok" }`，失败 `{ tag: "err", val: "原因" }`。

实现方案：jco + componentize-js，`npm run build` 会生成 `plugin.wasm`。

### 7.2 TypeScript

与 JS 相同，多了 `tsconfig.json` 和 `src/ml-plugin.d.ts`（宿主 ABI 类型声明）。构建脚本为 `tsc && jco componentize dist/index.js ...`。

### 7.3 Rust

`src/lib.rs`：

```rust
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
```

构建：`cargo build --release --target wasm32-wasip2`，CLI 会自动复制产物。

Rust 插件只依赖 `wit-bindgen` 和 CLI 生成的 `wit/plugin.wit`，不需要引入任何播放器仓库内的 crate。

---

## 8. 调试

### 8.1 日志

- 界面上：「设置 → 插件 → 日志」，可按插件过滤。
- 磁盘上：`<应用数据目录>/plugin-logs/<id>.log`。
- 开发时同时输出到播放器控制台（`npm run dev` 的终端）。

### 8.2 常见错误

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 列表显示「无效」 | 缺少 `manifest.toml` / 字段非法 | 看列表里的错误文本，按第 3 节修正 |
| 安装提示「WASM 组件无效」 | 产物不是 Component，或导出了错误的 world | JS/TS 确认 `--world plugin`；Rust 确认目标是 `wasm32-wasip2` |
| `插件缺少 ml:plugin/plugin-api@0.1.0 导出` | 没有导出 `plugin-api` | 确认 `export!(Plugin)` / 导出三个函数 |
| `permission-denied` | manifest 未开启对应权限 | 补 `[permissions]` 后重载 |
| 插件一闪就停 | `init` 返回 err 或 trap | 查看插件日志的 `init` 报错 |
| 回调收不到 | 没订阅或主题未声明 | 同时检查 `event_topics` 与 `subscribe()` |
| 主题不生效 | CSS 被安全规则拒绝或选择器优先级不足 | 日志里会有具体原因；必要时用 `!important` |
| 热重载没反应 | 播放器未运行 / 目录不对 | 确认 `--install-dir` 指向播放器插件目录 |

### 8.3 手工验证清单

1. 安装后状态为「运行中」；
2. 日志里能看到 `init` 输出；
3. 切歌后收到 `track` 事件；
4. 修改设置 1 秒内收到 `on-form-change`；
5. 主题即时生效，禁用后恢复；
6. 重载后插件重新执行 `init`；
7. 卸载后插件目录、设置、日志都被清除。

---

## 9. 打包与分发

`ml-plugin build` 生成的 zip 只包含：

```
manifest.toml
plugin.wasm
icon.png        # 存在时才会打包
```

安装端限制：

- zip ≤ 32MB，条目 ≤ 512，单文件 ≤ 32MB，解压总量 ≤ 128MB；
- 拒绝 `..`、绝对路径、盘符、符号链接；
- 同名 `id` 已安装时会覆盖旧版本（先停止旧实例）。

用户可以通过「选择插件包」安装本地 zip，或填写 URL 直接下载安装。

---

## 10. 从旧系统迁移

| 旧方式 | 现状 | 迁移建议 |
| --- | --- | --- |
| iframe JS 沙盒插件（`plugin.json` + `index.html`） | 已删除，不再识别 | 用 `ml-plugin new --lang js` 重写逻辑，界面改为声明式表单 + 主题 |
| Rust cdylib 插件（`.dll` + `libloading`） | 已删除 | 用 `ml-plugin new --lang rust`，编译到 `wasm32-wasip2` |
| 旧 `dsp_modules` / `native_provider` | 仅解析占位，不加载 | 本轮不支持，后续版本再开放 |

旧插件目录会被标记为「无效（旧格式插件不兼容）」，可以在插件列表里直接卸载。

---

## 11. 命令与文件索引

| 命令 | 作用 |
| --- | --- |
| `plugin_scan` | 重新扫描插件目录并返回列表 |
| `plugin_install_local` | 选择 zip 安装 |
| `plugin_install_url` | 从 URL 下载安装 |
| `plugin_set_enabled` | 启用 / 禁用 |
| `plugin_reload` | 重载（重读 manifest 并重建实例） |
| `plugin_uninstall` | 卸载并清理设置、日志 |
| `plugin_get_settings` / `plugin_set_settings` | 读写设置 |
| `plugin_get_ui_state` | 读取主题与表单 |
| `plugin_emit_event` | 前端向插件广播事件 |
| `plugin_get_logs` | 读取日志 |
| `plugin_dir` / `plugin_open_dir` | 查看 / 打开插件目录 |

插件目录位于播放器程序所在目录，一个子目录一个插件：

```
<播放器安装目录>/plugins/<插件id>/
├── manifest.toml
└── plugin.wasm
```

日志与设置在应用数据目录（Windows：`C:\Users\<用户名>\AppData\Roaming\com.mrl.mlplayer\`）：

```
plugin-logs/<id>.log     # 插件日志
plugin_settings.json     # 所有插件设置
plugin_state.json        # 启用状态
```

具体路径以「设置 → 插件 → 打开插件目录」为准；安装目录不可写时会自动回退到用户目录。

---

## 12. FAQ

**Q：插件能直接操作 DOM 或读取任意文件吗？**
不能。插件只能通过 `host-api` 与宿主交互，没有文件系统、没有 DOM。这是有意的安全边界。

**Q：能在插件里开线程 / 长时间后台运行吗？**
不能。所有导出函数都是同步的，单次调用约 2 秒上限；需要定时任务请对 `track` / `playback` 等事件做响应。

**Q：插件之间能通信吗？**
本轮不支持直接通信。可以各自订阅同一主题，或由前端通过 `plugin_emit_event` 广播。

**Q：为什么设置面板是 JSON 而不是 HTML？**
为了安全与一致性：插件无法注入任意脚本，且界面自动跟随播放器主题与尺寸。

**Q：JS 插件性能可以吗？**
componentize-js 会把 JS 编译成 WASM 组件，冷启动略慢于 Rust，事件回调足够轻量。重计算场景建议用 Rust。

**Q：如何只在特定播放器版本可用？**
在 manifest 写 `requires_player = ">=1.4.0"`，不满足时安装会被拒绝，列表会提示版本要求。



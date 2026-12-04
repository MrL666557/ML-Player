# ML Player · GPUI Lite

一个基于 **GPUI Kit 0.11** 的 ML Player 重写版。目标是在保留原版页面结构与视觉秩序的前提下，把原版（Tauri + Web 前端）的实用功能逐步迁移到纯 Rust / GPUI 实现。

## 技术选择

- UI：GPUI Kit 0.11（`gpui-kit = "0.11.0"`）
  - 0.12 的 `gpui-pre-macros` 在当前 Rust 1.98.1 下触发 `trim_prefix_suffix` 不稳定 API 编译错误，因此固定在 0.11。
- 音频：`rodio 0.20`，独立音频线程，支持暂停/继续/跳转/音量/倍速/淡入淡出/播完自动下一首。
- 元数据：`lofty 0.18`，读取标题、歌手、专辑、时长和内嵌封面。
- 扫描：`walkdir`，递归扫描本地文件夹，支持 `.mlboxignore` 忽略规则。
- 图片：`image 0.25`，负责背景图的高斯模糊 / 灰度预处理。
- 文件选择：`rfd`。
- 持久化：`%APPDATA%\MLPlayerGPUI\state.json`，保存曲库索引、喜欢、歌单、最近播放、搜索历史、播放进度、音量与全部设置。

## 页面与业务

| 页面 | 已实现 |
| --- | --- |
| 首页 | 问候、当前/最近播放、曲库统计、每日推荐、推荐歌单 |
| 音乐墙（播放列表） | 三种布局：马赛克封面墙 / 海报墙 / 胶片墙，点击播放、当前曲高亮、播放全部；队列为空时展示本地曲库，不至于只剩空状态 |
| 搜索 | 本地歌曲/歌单搜索、搜索历史；五个来源可切：关键词 / AI 语义 / 网易云 / 汽水音乐 / B 站，回车或点「搜索」都走同一条路径 |
| 我喜欢的音乐 | 收藏列表、播放全部、取消喜欢 |
| 本地音乐 | 选择文件夹、递归扫描、筛选、按标题/歌手/时长排序 |
| 歌单 | 新建、选择、播放、删除、移除歌曲、加入歌单 |
| 发现 | 按歌手/专辑自动聚合推荐、播放与一键收藏为歌单 |
| 正在播放 | 大封面、LRC/逐字歌词、进度跳转、上一首/下一首、队列面板 |
| 设置 | 外观 / 性能 / 播放 / 歌词 / 个性化 / 插件库 / AI 工具 / 快捷键 / 账户 / 关于 |

底部常驻播放器包含当前封面、标题/歌手、上一首/播放/下一首、进度显示、喜欢和队列入口。

## 本轮从原版迁移的功能

| 功能 | 实现方式 |
| --- | --- |
| 自定义背景图 | 选择本地图片后由后台线程做模糊 / 灰度预处理，缓存为 `background.png` 铺满窗口；遮罩参数实时叠加 |
| 背景模糊 / 遮罩 / 灰度 | 设置页三条滑条真实生效：遮罩与灰度拖动即时重绘，模糊在松手后重新生成缓存 |
| 音乐墙三样式 | 原版「马赛克 / 海报 / 胶片」布局在播放列表页复刻，设置页与页面头部都能切换 |
| 音乐墙独立背景 | 仅播放列表页生效，未设置时跟随全局背景 |
| 记忆播放 | 每 5 秒落一次盘，切歌与暂停时立即保存；再次播放同一首歌从上次位置继续（开头/结尾 5 秒内不记） |
| 歌曲淡入淡出 | 音频线程内指数逼近增益：切歌淡入约 250ms，暂停先淡出再真正暂停，避免爆音 |
| 桌面悬浮歌词 | 独立透明置顶窗口，显示当前行 + 下一行，可拖动；「锁定位置」后鼠标穿透，字号 16–80px |
| 系统级全局热键 | 独立线程 `RegisterHotKey`，后台也生效；设置页点击后直接按键改绑，Esc 取消 |
| 配置导入 / 导出 | 外观、歌词、播放、热键等设置导出为 JSON；导入时保留登录态、曲库目录与搜索历史 |
| 扫描忽略规则 | 读取曲库根目录的 `.mlboxignore` / `.foliaignore`，支持 `*` `?` 通配符与注释 |
| 播放快捷键 | 空格播放/暂停，Ctrl+←/→ 切歌，Esc 关闭浮层 |

默认全局热键（可在设置 → 快捷键改绑）：

```text
Ctrl+Alt+Space   播放 / 暂停
Ctrl+Alt+← / →   上一首 / 下一首
Ctrl+Alt+↑ / ↓   音量 + / -
Ctrl+Alt+M       静音切换
Ctrl+Alt+, / .   后退 / 前进 5 秒
Ctrl+Alt+L       悬浮歌词开关
```

## 曲库约定

支持的扩展名：

```text
mp3 flac wav ogg opus m4a aac alac aiff aif
```

同名歌词优先读取：

```text
.lrc .txt .srt .vtt
```

同名封面优先读取：

```text
.jpg .jpeg .png .webp .bmp
```

如果没有同名封面，会尝试读取音频内嵌封面并写入缓存。

`.mlboxignore` 放在曲库根目录，每行一条规则，`#` 开头为注释：

```text
# 忽略整张专辑目录
Live/
*Instrumental*
*.flac
```

## 目录结构

```text
mlplayer-gpui/
├─ assets/
│  └─ icon.png / icon.ico
├─ src/
│  ├─ main.rs         窗口、AssetSource、应用入口、悬浮歌词窗口初始化
│  ├─ app.rs          页面、状态、布局、交互
│  ├─ data.rs         曲库模型、扫描、忽略规则、背景预处理、JSON 持久化
│  ├─ audio.rs        rodio 音频线程、EQ、淡入淡出、播放状态
│  ├─ lyrics.rs       LRC / 逐字歌词解析与当前行定位
│  ├─ netease.rs      网易云接口（搜索、歌单、歌词、扫码登录等）
│  ├─ qishui.rs       汽水音乐（Luna Open SDK 搜索 + 分享页 SSR 取音频与歌词）
│  ├─ bilibili.rs     B 站（搜索、view、DASH / 渐进式播放地址）
│  ├─ net.rs          两个新音源共用的 HTTP 与缓存工具
│  ├─ mp4_audio.rs    symphonia 自解 mp4/m4s（rodio 的 mp4 路径会 panic）
│  ├─ video.rs        B 站视频页的 Media Foundation 解码线程
│  ├─ float_lyric.rs  桌面悬浮歌词独立窗口
│  ├─ hotkeys.rs      系统级全局热键
│  ├─ media.rs        Windows 媒体控制中心（SMTC）
│  ├─ tray.rs         系统托盘
│  └─ win_icon.rs     窗口图标
├─ Cargo.toml
└─ README.md
```

## 运行

```powershell
cd C:\Users\Administrator\Documents\GitHub\mlplayer-gpui
cargo run
```

首次启动没有曲库，进入「本地音乐」或「设置」选择音乐文件夹，扫描后即可播放。

## 在 VS Code 里调试

本项目是纯 Rust 二进制，没有前端工程，所以原版 Tauri 的 `npm run dev` 在这里不适用（连 `package.json` 都没有）。用仓库里已带好的 `.vscode` 配置即可：

1. 用 VS Code 打开本目录（不是原版 ML-Player 目录），扩展推荐里会自动提示装 CodeLLDB，也可以手动装 `vadimcn.vscode-lldb`。
2. 在 `src/` 里按 `F9` 下断点，按 `F5`，选择「调试 mlplayer-gpui（CodeLLDB）」。
3. 该配置会先 `cargo build` 再启动 `target/debug/mlplayer-gpui.exe`，并把 stderr（含 panic 与 `status` 日志）接到集成终端。
4. 断点命中时窗口会冻住，这是调试器挂起进程的常态；`F5` 继续，`Shift+F5` 结束。
5. 只想跑不想调：`Ctrl+Shift+B` 编译，或命令面板 → `Tasks: Run Task` → `cargo run`。
6. 首次调试 CodeLLDB 会联网下载 lldb 运行时（几十 MB），之后离线可用。

`target/debug` 里的程序未做优化但各 gpui 依赖已按 `Cargo.toml` 的 `profile.dev.package` 开了 `opt-level = 3`，界面不会因为 debug 构建而明显掉帧。

## 在线音源

搜索页顶部可在五个来源之间切换，其中三个走网络：

| 来源 | 搜索 | 播放 | 歌词 | 封面 |
| --- | --- | --- | --- | --- |
| 网易云 | `/search`（歌曲 / 歌单 / 歌手） | 取音频地址后缓存为 mp3 | LRC + YRC 逐字 | 接口封面 |
| 汽水音乐 | Luna Open SDK 协议，取 `client_token` 后 POST `/search/` | 歌单分享页 SSR 里的音频地址，缓存为 m4a | 分享页结构化逐句歌词转 LRC | 分享页封面 |
| B 站 | `buvid3` 访客标识 + `/x/web-interface/search/type` | `playurl` DASH 音轨优先，失败回退渐进式 mp4，缓存为 m4s | 无（B 站本身没有歌词） | 搜索结果封面 |

三条链路共同的约定：

- 音频与封面缓存在 `%APPDATA%\MLPlayerGPUI\cache\{netease,qishui,bilibili}\` 下，同一首歌第二次播放不再走网络。
- 汽水、B 站只产出单曲结果，所以停在这两个来源时「歌单 / MV」页签会提示只有单曲。
- 搜索失败时页面空态给出接口返回的原因，而不是笼统的「没有找到」。
- 播放中的总时长优先用搜索结果里的时长，避免解码器报不出时长时沿用上一首的数字。

## B 站视频页

在 B 站来源里点一条结果，直接进入全窗口视频播放页——B 站结果只提供看视频，不再提供「只听音频」，所以不会有二选一弹窗，也不会为只听声音单独下一份 mp4。

清晰度与取流：

- 优先 `playurl` 取 720P（`qn=80`）渐进式 mp4，缓存为 `cache\bilibili\bili-<bvid>-720p.mp4`，同一视频第二次进入不再下载。
- 720P 是当前上限：再高的档位需要登录态与 DASH 分段，本版不做。
- 下载走独立的 `download_agent`（连接 20s / 读取 60s，不设整体超时），单条线路失败会依次换 `backup_url`。

播放链路：

- 画面用 Windows Media Foundation 的 `IMFSourceReader` 解（`MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING`，输出 `MFVideoFormat_RGB32`），逐帧拷进 `RenderImage` 交给 gpui。
- 声音仍由 `AudioEngine` 播同一个 mp4 的音轨（`mp4_audio.rs`），**画面以音频时钟为准**：音频走到哪，画面 seek 到哪，不做自己的计时。
- 因此 seek 依赖 `Mp4Audio::try_seek`：它用 symphonia 的 `SeekMode::Accurate` 定位并 `decoder.reset()`，`AudioFile` 再把它转发出去。缺了这一环时 rodio 只返回 `NotSupported`，进度条会「点了没反应」。
- 解码线程每条循环都对照时钟：时钟跳变超过 0.75s 就重新 `SetCurrentPosition`；帧时间比时钟超前 1s、或等待途中时钟被拖回几百秒，都判定为失步并重新对齐，而不是原地空等。`SetCurrentPosition` 的返回值会一路 `Err` 上去，失败时页面显示「视频定位失败」而不是静默卡住。

控件（对齐系统播放器的基础操作）：

| 位置 | 操作 |
| --- | --- |
| 顶部 | 返回按钮 / `Esc` |
| 进度条 | 点击跳转、按住拖动预览、松手生效 |
| 按钮 | 播放暂停（`空格`）、−10s、+10s、静音、倍速、全屏 |
| 音量条 | 点击或拖动调音量，松手才写状态文件 |
| 键盘 | `←` / `→` 后退、前进 10 秒 |

浮层（播放列表、音质菜单、EQ、登录）都是根节点上的绝对层，播放列表额外垫了一层全窗口透明层：点面板以外任何位置即关闭，切页时也会自动收起。

两个实现上的坑，改动时别踩回去：

- 进度条与音量条是自绘的，指针事件走**窗口级** `window.on_mouse_event`，用 canvas 里 `insert_hitbox` 记下的范围自己判命中——压在视频画面上的元素级命中测试收不到事件。
- 每次换帧都要把上一张 `RenderImage` 交给 `window.drop_image()`。gpui 的 sprite atlas 不会自动回收，漏掉这一句就是每帧 3.5MB、每秒一百多 MB 的内存泄漏。
- 对准时钟的等待循环不能写成「帧没到就一直等」：往回拖进度条时时钟会瞬间退后几百秒，那种写法会一直等下去，表现就是声音正常、画面定死。等待要带上限，超限就重新 seek。

退出视频页不等于停止播放：

- 没有暂停时点返回，声音继续走，只是丢掉解码线程把内存还回去。
- 这时底部进度条右端会出现「视频」小图标，点它把画面接回当前进度（`video_resume`，不重开音频）；暂停状态接回也会先解一帧，不会停在「正在缓冲第一帧…」。
- 这个图标是绝对定位、压在进度条上的，必须带 `.occlude()`，否则点击会穿透到底下的进度条滑轨，一进视频页就跳到片尾。

## 仍是轻量版边界

以下能力依赖原版的 Web 前端或重型依赖，本版暂未迁移：

- WASM 插件系统与样式插件（`plugins/`、`themes/` 的 CSS 主题）。
- AI 语义找歌 / 情绪识别（ONNX + YAMNet 模型）。
- 中英文 i18n 词典切换（当前固定简体中文）。
- 频谱可视化、粒子 / 流体歌词动效（PV）、封面取色主题。
- 悬浮歌词「壁纸模式」与桌面可视化壁纸。
- 音频输出设备切换、音效链（高通 / 低通 / 驱动 / 降 bit / 空间）仍为界面占位。
- 播放队列拖拽排序。
- WMA / APE / WV / DSF 解码（rodio 不支持这些编码；扫描也不会收录）。
- B 站视频页只有基础播放：720P 上限，没有弹幕、字幕、画质与音轨切换、选集，也没有断点续播。
- 汽水音乐只用分享页拿播放地址：匿名设备调 `/media/mget/` 时 `player_info` 恒为空，官方 SDK 那条路走不通。
- mp4 / m4s 由 `mp4_audio.rs` 用 symphonia 自己解：rodio 的 `ReadSeekSource` 不提供文件长度，symphonia 定不到 moov 会直接 panic。

## 构建状态

```text
cargo check  通过
cargo build  通过（dev profile）
```

工程已在本机完成编译验证；实际启动和界面验收由你在自己的机器上进行。

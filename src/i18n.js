const LANG_KEY = "mlbox:lang";

const EN = {
  "外观": "Appearance",
  "播放": "Playback",
  "歌词": "Lyrics",
  "个性化": "Personal",
  "插件": "Plugins",
  "快捷键": "Hotkeys",
  "账户": "Account",
  "关于": "About",
  "设置": "Settings",
  "界面语言": "Language",
  "简体中文": "简体中文",
  "跟随系统": "Follow system",
  "背景图片": "Background image",
  "选择本地背景": "Choose image",
  "恢复默认背景": "Reset background",
  "背景预览": "Background preview",
  "音乐墙模式": "Music wall",
  "音乐墙样式": "Music wall style",
  "马赛克封面墙": "Mosaic cover wall",
  "海报墙": "Poster wall",
  "胶片墙": "Filmstrip wall",
  "马赛克封面墙、海报墙或胶片墙；切换时有过渡动画":
    "Mosaic cover wall, poster wall, or filmstrip wall; transitions on switch",
  "唱片贴图": "Vinyl stickers",
  "给黑胶唱片叠加图片或 GIF，跟着唱片一起旋转；支持多张":
    "Overlay images or GIFs on the vinyl and rotate with the record; multiple supported",
  "添加图片": "Add image",
  "清空": "Clear",
  "音乐墙背景": "Music wall background",
  "选择图片": "Choose image",
  "清除": "Clear",
  "音乐墙背景预览": "Wall background preview",
  "背景模糊": "Background blur",
  "音频输出设备": "Audio output",
  "系统默认设备（自动跟随）": "System default (auto)",
  "重新检测": "Detect again",
  "记忆播放": "Resume position",
  "歌曲淡入淡出": "Fade in / out",
  "下载设置": "Downloads",
  "选择位置": "Choose folder",
  "自动保存歌词": "Save lyrics with downloads",
  "音效链": "Audio FX chain",
  "开启音效链": "Enable FX chain",
  "预设": "Preset",
  "原声": "Flat",
  "磁带": "Lo-fi",
  "电台": "Radio",
  "大厅": "Hall",
  "人声": "Vocal",
  "低频": "Bass",
  "高通": "High-pass",
  "低通": "Low-pass",
  "驱动": "Drive",
  "降 bit": "Bit crush",
  "空间": "Space",
  "宽度": "Width",
  "压缩": "Punch",
  "重置音效": "Reset FX",
  "歌词样式": "Lyric style",
  "歌词时序": "Lyric timing",
  "歌词时间偏移": "Lyric offset",
  "歌词过滤": "Lyric filter",
  "过滤歌词信息行": "Hide credit lines",
  "过滤规则（正则）": "Filter rule (regex)",
  "开头署名处理": "Opening credits policy",
  "隐藏": "Hide",
  "保留": "Keep",
  "智能": "Smart",
  "最短停留": "Minimum dwell",
  "歌词来源": "Lyric source",
  "自动（本地优先）": "Auto (local first)",
  "AMLL TTML PB 优先": "Prefer AMLL TTML PB",
  "仅本地歌词": "Local lyrics only",
  "导入 TTML": "Import TTML",
  "逐字歌词": "Word timing",
  "新手引导": "Onboarding",
  "重新播放新手引导": "Replay onboarding",
  "首次启动自动显示": "Show on first launch",
  "结构化资料库": "Structured library",
  "重建索引": "Rebuild index",
  "清空数据库": "Clear database",
  "资料库索引": "Library index",
  "暂无播放": "Nothing playing",
  "粘贴链接解析后播放": "Paste a link to start",
  "上一首": "Previous",
  "下一首": "Next",
  "播放/暂停": "Play / pause",
  "添加到我喜欢的音乐": "Add to favorites",
  "收藏到歌单": "Add to playlist",
  "倍数播放": "Speed",
  "音质": "Quality",
  "均衡器": "Equalizer",
  "顺序播放": "Play in order",
  "列表循环": "List loop",
  "随机播放": "Shuffle",
  "单曲循环": "Repeat one",
  "静音": "Mute",
  "播放列表": "Queue",
  "接下来": "Up next",
  "暂无下一首": "No next track",
  "未知歌曲": "Unknown track",
  "首页": "Home",
  "发现": "Discover",
  "搜索": "Search",
  "本地音乐": "Local music",
  "我的收藏": "Favorites",
  "最近播放": "Recent",
  "推荐歌单": "Recommended",
  "加载中…": "Loading…",
  "本地暂无歌曲，点击「选择文件夹」开始扫描": "No local tracks yet. Choose a folder to scan.",
  "没有匹配的歌曲，换个关键词试试": "No matching tracks; try another keyword",
  "曲库已更新": "Library updated",
  "收起/展开侧栏": "Toggle sidebar",
  "关闭": "Close",
  "选择文件夹": "Choose folder",
  "刷新": "Refresh",
  "搜索中…": "Searching…",
  "没有找到结果": "No results",
  "搜索失败": "Search failed",
  "当前歌曲暂无歌词": "No lyrics for this track",
  "保存": "Save",
  "取消": "Cancel",
  "确定": "OK",
  "删除": "Delete",
  "全选": "Select all",
  "上一步": "Back",
  "下一步": "Next",
  "跳过": "Skip",
  "开始": "Start",
  "完成": "Done",
  "欢迎使用 ML Player": "Welcome to ML Player",
  "侧栏导航": "Sidebar",
  "播放栏": "Player bar",
  "这里是你的音乐空间": "Your music space",
  "这里是你的音乐空间。花 30 秒熟悉主要区域，随时可以跳过。": "This is your music space. Take 30 seconds to learn the main areas, or skip anytime.",
  "侧栏汇集了首页、发现、搜索与本地曲库": "The sidebar holds home, discover, search and your local library",
  "侧栏汇集了首页、发现、搜索与本地曲库。": "The sidebar holds home, discover, search and your local library.",
  "顶部搜索可以按关键词、歌词或 AI 语义找歌": "Search by keyword, lyric or AI meaning",
  "顶部搜索可以按关键词、歌词或 AI 语义找歌。": "Search by keyword, lyric or AI meaning.",
  "播放栏控制播放、音量与音效": "The player bar controls playback, volume and FX",
  "播放栏控制播放、音量与音效。": "The player bar controls playback, volume and FX.",
  "播放栏控制播放、音量与音效；点开均衡器可进入音效链。": "The player bar controls playback, volume and FX; open the equalizer for the FX chain.",
  "歌词页支持逐字时间与多种视觉样式": "Lyrics support word timing and visual styles",
  "歌词页支持逐字时间与多种视觉样式。": "Lyrics support word timing and visual styles.",
  "设置里可以调整外观、音效与资料库": "Settings cover appearance, audio and library",
  "设置里可以调整外观、音效与资料库。新手引导可以随时重播。": "Settings cover appearance, audio and library. You can replay this guide anytime.",
  "切换后立即生效，英文词典覆盖主要界面": "Applies immediately; English covers the main interface",
  "在 EQ 后串联高通、低通、驱动、降 bit、空间与压缩；用于磁带、电台等质感": "High-pass, low-pass, drive, bit crush, space and punch after EQ for tape or radio texture",
  "逐字歌词源": "Word-level lyric source",
  "AMLL TTML PB 支持词级 begin/end、翻译、罗马音与背景和声": "AMLL TTML PB supports word begin/end, translation, romanization and background vocals",
  "自动隐藏“作词/作曲/制作人”等非歌词行": "Hide non-lyric lines such as writer, composer and producer",
  "仅处理开头连续的 staff credits 块，不会误伤正文里的冒号": "Only the leading staff credit block is handled; colons in lyrics stay untouched",
  "智能策略下，前奏短于该时长时隐藏开头署名": "In Smart mode, hide opening credits when the intro is shorter than this",
  "留空使用默认规则,修改后立即生效": "Leave empty for the default rule; changes apply at once",
  "默认：作词|作曲|编曲…": "Default: writer|composer|arranger…",
  "本地曲目与歌词索引会存入安装目录下的结构化文件（MD5 校验 + 混淆）": "Local tracks and lyrics are stored in a structured file beside the app (MD5 verified + masked)",
  "保存位置：读取中…": "Path: loading…",
  "聚光灯式分步介绍主要区域，只在首次启动自动出现": "Spotlight tour of the main areas; only shown automatically on first launch",
  "检查更新": "Check for updates",
  "检查是否有新版本": "Check for a new version",
  "已是最新版本": "Up to date",
  "发现新版本": "New version available",
  "正在检查…": "Checking…",
  "立即更新": "Update now",
  "更新失败": "Update failed",
};

let currentLang = localStorage.getItem(LANG_KEY) === "en" ? "en" : "zh";
const ZH_BY_EN = new Map(Object.entries(EN).map(([zh, en]) => [en, zh]));

export function getLanguage() {
  return currentLang;
}

export function t(text) {
  const key = String(text || "").trim();
  if (currentLang !== "en") return ZH_BY_EN.get(key) || text;
  return EN[key] || text;
}

function translateNode(node) {
  const raw = node.nodeValue;
  if (!raw || !raw.trim()) return;
  if (!node.__mlZh) node.__mlZh = raw;
  const key = raw.trim();
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.match(/\s*$/)[0];
  if (currentLang === "en") {
    const value = EN[key];
    node.nodeValue = value ? lead + value + trail : raw;
    return;
  }
  const original = node.__mlZh;
  if (ZH_BY_EN.has(key)) {
    node.nodeValue = lead + ZH_BY_EN.get(key) + trail;
  } else if (original && key === EN[String(original).trim()]) {
    node.nodeValue = original;
  }
}

function translateAttrs(el) {
  for (const attr of ["title", "placeholder", "aria-label"]) {
    const value = el.getAttribute(attr);
    if (!value) continue;
    const dataKey = `data-i18n-${attr}-zh`;
    if (!el.hasAttribute(dataKey)) el.setAttribute(dataKey, value);
    const original = el.getAttribute(dataKey);
    el.setAttribute(attr, currentLang === "en" ? EN[original.trim()] || original : original);
  }
}

function shouldSkip(el) {
  if (!el || el.nodeType !== 1) return false;
  return !!el.closest("#lyric-lines, #local-list, #search-list, .no-i18n");
}

export function translateDom(root = document.body) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      if (node.parentElement && shouldSkip(node.parentElement)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(translateNode);
  const els = root.querySelectorAll ? root.querySelectorAll("[title], [placeholder], [aria-label]") : [];
  els.forEach(translateAttrs);
}

export function applyLanguage(lang, options = {}) {
  currentLang = lang === "en" ? "en" : "zh";
  localStorage.setItem(LANG_KEY, currentLang);
  document.documentElement.lang = currentLang === "en" ? "en" : "zh-CN";
  translateDom(document.body);
  if (!options.silent) window.dispatchEvent(new CustomEvent("mlbox:lang", { detail: { lang: currentLang } }));
}

export function initI18n() {
  applyLanguage(currentLang, { silent: true });
  let timer = 0;
  const observer = new MutationObserver((records) => {
    if (currentLang !== "en") return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType === 1 && !shouldSkip(node)) translateDom(node);
        else if (node.nodeType === 3 && node.parentElement && !shouldSkip(node.parentElement)) translateNode(node);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("mlbox:lang", () => {
    clearTimeout(timer);
    timer = setTimeout(() => translateDom(document.body), 50);
  });
}

window.mlI18n = { applyLanguage, getLanguage, t, translateDom };

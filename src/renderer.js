import {
    invoke,
  convertFileSrc as tauriConvertFileSrc,
  invoke as tauriInvokeFn,
} from "@tauri-apps/api/core";
import { listen, emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  mediaControls,
  MediaControlEventType,
  PlaybackStatus,
} from "tauri-plugin-media-api";
import { FlowLyric, parseTtml } from "./flow-lyric.js";
import { saveLibrary, logPlay, migrateLocalLibrary, getStats, clearAll, getDatabasePath } from "./library-db.js";
import { filterStaffFromLrc, getStaffDwellMs, getStaffPolicy, isStaffCreditLine } from "./lyric-policy.js";
import { applyLanguage, getLanguage, initI18n, t } from "./i18n.js";
import { getPonderAuto, ponderOnFirstRun, startPonder, setPonderAuto } from "./ponder.js";
import { ClassicVisualizer } from "./vis-classic.js";
import { RiserVisualizer } from "./vis-riser.js";
import { ScatterVisualizer } from "./vis-scatter.js";
import { WeaveVisualizer } from "./vis-weave.js";
import { ShuttleVisualizer } from "./vis-shuttle.js";
import { TiltVisualizer } from "./vis-tilt.js";
import { TypewriterVisualizer } from "./vis-typewriter.js";
import { TunnelVisualizer } from "./vis-tunnel.js";
import { AccentVisualizer } from "./vis-accent.js";
import { InkVisualizer } from "./vis-ink.js";
import { DuoVisualizer } from "./vis-duo.js";
import { CardVisualizer } from "./vis-card.js";
import { CladdaghVisualizer } from "./vis-claddagh.js";
import { PendoloVisualizer } from "./vis-pendolo.js";
import { PvEngine, PV_STYLES, PV_PARAM_SCHEMA } from "./pv.js";
import { AiPvLayer, normalizePvConfig, normalizeAiThemeAssets, composePvConfig, applyPvAiTextStyle, buildPvAiInput, buildAutoWordBlocks, PV_AI_SYSTEM_PROMPT } from "./pv-ai.js";
import { showAppModal, hideAppModal } from "./app-modal.js";
import { initEasterEggs } from "./easter-eggs.js";
import { PartitaVisualizer } from "./vis-partita.js";
import { createDecorLayer, DECOR_PARAM_SCHEMA } from "./decor-layer.js";
import { createListenStats } from "./listen-stats.js";
import {
  NebulaVisualizer,
  GlassVisualizer,
  AuroraVisualizer,
} from "./vis-webgl.js";
import { splitParens } from "./vis-core.js";
import {
  initPluginUI,
  refreshPluginList,
  startPlugins,
  broadcastPluginEvent,
} from "./plugins.js";
import { initCustomSelects } from "./custom-select.js";
import {
  initWallThemes,
  refreshWallThemes,
  applyWallTheme,
  getWallThemeLayout,
  normalizeWallThemeId,
} from "./wall-themes.js";
import {
  initNeteaseExtra,
  openAlbumDetail,
  openArtistDetail,
  openPlaylistDetail,
  openUserCenter,
  openSongExtras,
  openCommentsPanel,
  openDiscover,
  openHotSearch,
  attachSearchSuggest,
} from "./netease-extra.js";

// ===== 卡顿诊断探针（仅 console 输出，不影响任何业务逻辑）=====
// 区分三类开销：脚本执行 / 样式与布局 / 绘制与合成。
// long-animation-frame 能给出具体函数名、样式布局耗时、渲染耗时；
// 不支持的环境自动退回 longtask（只有总时长）。
if (typeof PerformanceObserver !== "undefined") {
  try {
    // 结果同时存进内存：开发模式下控制台常开会显著放大开销，
    // 建议关掉 DevTools 操作，结束后在控制台执行 copy(__jankLog.join("\n")) 取结果。
    window.__jankLog = window.__jankLog || [];
    const _jlog = (msg) => {
      window.__jankLog.push(msg);
      if (window.__jankLog.length > 400) window.__jankLog.shift();
    };
    const _ts = () => {
      const d = new Date();
      return (
        d.toLocaleTimeString("zh-CN", { hour12: false }) +
        "." +
        String(d.getMilliseconds()).padStart(3, "0")
      );
    };
    const _heapMB = () =>
      typeof performance.memory !== "undefined"
        ? Math.round(performance.memory.usedJSHeapSize / 1048576)
        : -1;
    const _activePage = () => {
      const p = document.querySelector(".page.active");
      return p ? p.id.replace(/^page-/, "") : "?";
    };
    const _report = (_e) => {
      if (_e.duration < 50) return;
      const page = _activePage();
      let styleLayout = -1;
      let render = -1;
      let scripts = "";
      if (_e.entryType === "long-animation-frame") {
        if (_e.styleAndLayoutStart && _e.renderStart) {
          styleLayout = Math.round(_e.renderStart - _e.styleAndLayoutStart);
        }
        if (_e.renderStart) {
          render = Math.round(_e.startTime + _e.duration - _e.renderStart);
        }
        const list = (_e.scripts || [])
          .slice()
          .sort((a, b) => b.duration - a.duration)
          .slice(0, 3)
          .map((s) => {
            const file = (s.sourceURL || "").split("/").pop() || "(内联)";
            return `${Math.round(s.duration)}ms ${s.sourceFunctionName || "(匿名)"}@${file}:${s.sourceCharPosition}`;
          });
        scripts = list.length ? list.join(" + ") : "无脚本归因";
      }
      const nodes = document.getElementsByTagName("*").length;
      const msg = `${_ts()} [卡顿探针] 阻塞${Math.round(_e.duration)}ms | 样式布局${styleLayout}ms | 渲染${render}ms | 脚本: ${scripts || "-"} | 页面:${page} | DOM:${nodes} | 堆:${_heapMB()}MB | 播放:${document.body.classList.contains("playing")} | 歌词:${document.body.classList.contains("lyric-mode")}`;
      _jlog(msg);
      console.warn(msg);
    };
    const _loaf = new PerformanceObserver((list) => {
      list.getEntries().forEach(_report);
    });
    _loaf.observe({ type: "long-animation-frame", buffered: true });
    const _lo = new PerformanceObserver((list) => {
      list.getEntries().forEach(_report);
    });
    _lo.observe({ entryTypes: ["longtask"] });

    // 堆内存采样：既记录 GC（大幅回落），也记录暴涨（大量分配）。
    // 暴涨时刻能直接对上用户正在做的操作，用来定位分配源。
    if (typeof performance.memory !== "undefined") {
      let _lastHeap = performance.memory.usedJSHeapSize;
      let _peakHeap = _lastHeap;
      setInterval(() => {
        const used = performance.memory.usedJSHeapSize;
        if (used > _peakHeap) _peakHeap = used;
        const delta = used - _lastHeap;
        _lastHeap = used;
        if (delta < -6 * 1048576) {
          const msg = `${_ts()} [内存] GC 释放${Math.round(-delta / 1048576)}MB 当前${Math.round(used / 1048576)}MB 峰值${Math.round(_peakHeap / 1048576)}MB`;
          _jlog(msg);
          console.log(msg);
          return;
        }
        if (delta > 8 * 1048576) {
          let flags = "";
          try {
            flags = `歌词页:${$lyricPage && $lyricPage.classList.contains("open") ? 1 : 0} | AI调音:${eqAuto ? 1 : 0} | 浏览器EQ:${audioCtx ? 1 : 0} | 可视化:${curVisMode || "-"} | 播放:${document.body.classList.contains("playing") ? 1 : 0}`;
          } catch (_) {}
          const msg = `${_ts()} [内存] 暴涨+${Math.round(delta / 1048576)}MB 当前${Math.round(used / 1048576)}MB | 页面:${_activePage()} | ${flags}`;
          _jlog(msg);
          console.log(msg);
        }
      }, 500);
    }
    console.log(
      "[卡顿探针] 已启动：结果同时保存在 __jankLog，关掉控制台操作后执行 copy(__jankLog.join(\"\\n\")) 取回",
    );
  } catch (_) {}
}

const listenStats = createListenStats({ storageKey: "mlbox:listen_stats" });

// 全局下拉菜单换成自绘组件（原生弹层无法跟随主题）
initCustomSelects();

// 桌面悬浮歌词窗加载同一入口，用 query 参数区分
const IS_FLOAT_WINDOW = new URLSearchParams(location.search).has("float");
// 桌面 PV 壁纸窗：复用主界面歌词页，只显示 PV + 歌词
const PV_WALL_QS = new URLSearchParams(location.search);
const IS_PV_WALL = PV_WALL_QS.has("pvwall");

// 壁纸窗把 JS 动画限制在 30fps：全屏透明窗口每帧都要与桌面合成，
// 新歌词样式（逐字动效 + PV + 频谱）同时跑时开销很大，30fps 观感稳定且明显更省资源。
// CSS 动画/过渡仍由合成器按屏幕刷新率播放，不受影响。
// 注意：同一帧内的所有回调要一起执行，否则多个 rAF 循环会互相"抢帧"导致动画抖动。
if (IS_PV_WALL) {
  const rafNative = window.requestAnimationFrame.bind(window);
  const minGap = 1000 / 30 - 1.5;
  const pending = new Map();
  let seq = 0;
  let waiting = false;
  let lastFrame = 0;
  const schedule = () => {
    if (waiting) return;
    waiting = true;
    rafNative(onFrame);
  };
  function onFrame(ts) {
    waiting = false;
    if (!pending.size) return;
    if (ts - lastFrame < minGap) {
      schedule();
      return;
    }
    lastFrame = ts;
    const batch = Array.from(pending);
    pending.clear();
    for (let i = 0; i < batch.length; i++) batch[i][1](ts);
  }
  window.requestAnimationFrame = (cb) => {
    const id = ++seq;
    pending.set(id, cb);
    schedule();
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    pending.delete(id);
  };
}

// 壁纸窗的播放位置每 100ms 才收到一次，直接使用会让逐字动效一顿一顿；
// 这里记住收到时刻并本地外推，rAF 里拿到的是连续时间轴。
let pvWallPosMs = 0;
let pvWallPosAt = 0;
let pvWallPlaying = false;
let pvWallSpeed = 1;

function svgIcon(name) {
  return `<svg class="icon"><use href="#ico-${name}"/></svg>`;
}

// ================= 窗口控制 =================
const maxBtn = document.getElementById("max-btn");

function tauriInvoke(cmd, args = {}) {
  return tauriInvokeFn(cmd, args);
}

function httpGetText(url) {
  return tauriInvoke("http_get_text", { url });
}

// ================= 音乐源插件（酷狗等） =================
let musicProviders = [];
let searchSource = localStorage.getItem("mlbox:search_source") || "wyy";
// 正在使用的酷狗 provider，避免每次搜索都重新查表
let activeMusicProvider = null;

async function musicProviderCall(provider, op, payload = {}) {
  if (!provider) throw new Error("音乐源插件未启用");
  return tauriInvoke("plugin_music_call", {
    pluginId: provider.plugin_id,
    op,
    payload,
  });
}

function musicProviderForSong(song) {
  if (!song) return null;
  if (song.provider) {
    const hit = musicProviders.find((p) => p.plugin_id === song.provider);
    if (hit) return hit;
  }
  if (song.source === "kg") return activeMusicProvider || musicProviders[0] || null;
  return null;
}

function currentSearchProvider() {
  if (searchSource === "wyy") return null;
  return musicProviders.find((p) => p.plugin_id === searchSource) || null;
}

async function refreshMusicProviders() {
  try {
    const list = await tauriInvoke("plugin_music_providers");
    musicProviders = Array.isArray(list) ? list : [];
  } catch {
    musicProviders = [];
  }
  activeMusicProvider = musicProviders.find((p) => p.id === "kg") || musicProviders[0] || null;
  if (
    searchSource !== "wyy" &&
    searchSource !== "bili" &&
    searchSource !== "qishui" &&
    !musicProviders.some((p) => p.plugin_id === searchSource)
  ) {
    searchSource = "wyy";
    localStorage.setItem("mlbox:search_source", searchSource);
  }
  renderSearchSources();
  updateKgLoginStatus();
  await purgeVanishedPluginSongs();
}

/**
 * 插件被禁用 / 卸载后，清掉各列表里来自该音源的歌曲和角标。
 * 以插件的启用状态判断，插件只是暂时没跑起来时不会误删。
 */
async function purgeVanishedPluginSongs() {
  let enabledSources;
  try {
    const plugins = await tauriInvoke("plugin_scan");
    enabledSources = new Set(
      (Array.isArray(plugins) ? plugins : [])
        .filter((p) => p.enabled && p.provider)
        .map((p) => p.provider.id),
    );
  } catch {
    return;
  }
  const keep = (song) => {
    const src = songSource(song);
    return !src || src === "wyy" || enabledSources.has(src);
  };
  const filterStoredList = (key) => {
    const list = readJSON(key, null);
    if (!Array.isArray(list)) return;
    const next = list.filter(keep);
    if (next.length !== list.length) writeJSON(key, next);
  };

  filterStoredList(LIKED_KEY);
  filterStoredList(RECENT_KEY);

  // 歌单
  const collections = getCollections();
  let collectionsChanged = false;
  const nextCollections = collections.map((item) => {
    if (!Array.isArray(item.songs)) return item;
    const songs = item.songs.filter(keep);
    if (songs.length === item.songs.length) return item;
    collectionsChanged = true;
    return { ...item, songs };
  });
  if (collectionsChanged) saveCollections(nextCollections);

  // 解析历史及其歌曲缓存
  const history = getHistory();
  const nextHistory = [];
  let historyChanged = false;
  for (const item of history) {
    const key = listKey(item.type, item.id);
    const songs = readJSON(key, null);
    if (!Array.isArray(songs)) {
      nextHistory.push(item);
      continue;
    }
    const left = songs.filter(keep);
    if (left.length === songs.length) {
      nextHistory.push(item);
      continue;
    }
    historyChanged = true;
    if (!left.length) {
      localStorage.removeItem(key);
      continue;
    }
    localStorage.setItem(key, JSON.stringify(left));
    nextHistory.push({ ...item, count: left.length });
  }
  if (historyChanged) {
    localStorage.setItem(HIST_KEY, JSON.stringify(nextHistory));
    renderHistory();
  }

  // 当前队列 / 搜索结果
  const curKey = state.playlist[state.index]
    ? songKey(state.playlist[state.index])
    : "";
  const queue = state.playlist.filter(keep);
  if (queue.length !== state.playlist.length) {
    state.playlist = queue;
    const idx = queue.findIndex((song) => songKey(song) === curKey);
    state.index = idx >= 0 ? idx : Math.min(state.index, queue.length - 1);
    renderList();
  }
  const results = searchResults.filter(keep);
  if (results.length !== searchResults.length) {
    searchResults = results;
    if (currentPageName === "search") renderSearchResults();
  }

  // 刷新当前可见页面
  if (currentPageName === "home") renderHome();
  else if (currentPageName === "liked") renderLiked();
  else if (currentPageName === "collections") renderCollections();
}

/**
 * 3×3 单应矩阵 → CSS matrix3d
 * h：行主序 9 元，语义为「标记图像素坐标 → 屏幕物理像素坐标」
 * opts.outW/outH：歌词容器自身的设计尺寸（CSS px）
 * opts.markerW/markerH：标记图原始像素尺寸，用于把容器铺满整张标记图
 */
function homographyToMatrix3d(h, opts) {
  if (!h || h.length !== 9) return "";
  const { outW, outH, markerW, markerH } = opts;
  const dpr = window.devicePixelRatio || 1;
  // A：容器本地坐标 → 标记图像素坐标
  const sx = (markerW || outW) / outW;
  const sy = (markerH || outH) / outH;
  // M = H · A
  const m0 = h[0] * sx;
  const m1 = h[1] * sy;
  const m2 = h[2];
  const m3 = h[3] * sx;
  const m4 = h[4] * sy;
  const m5 = h[5];
  const m6 = h[6] * sx;
  const m7 = h[7] * sy;
  const m8 = h[8];
  // 屏幕物理像素 → CSS px
  const k = 1 / dpr;
  let M = [m0 * k, m1 * k, m2 * k, m3 * k, m4 * k, m5 * k, m6, m7, m8];
  if (!isFinite(M[8]) || Math.abs(M[8]) < 1e-9) return "";
  const w = M[8];
  const a = M[0] / w;
  const b = M[1] / w;
  const c = M[2] / w;
  const d = M[3] / w;
  const e = M[4] / w;
  const f = M[5] / w;
  const g = M[6] / w;
  const hh = M[7] / w;
  if (![a, b, c, d, e, f, g, hh].every(isFinite)) return "";
  // CSS matrix3d 为列主序
  return `matrix3d(${a},${d},0,${g},${b},${e},0,${hh},0,0,1,0,${c},${f},0,1)`;
}

// ================= 网易云扫码登录 =================
const NE_COOKIE_KEY = "mlbox:ne_cookie";
const NE_USER_KEY = "mlbox:ne_user";
let neQrPolling = null;

function getNeCookie() {
  return localStorage.getItem(NE_COOKIE_KEY) || "";
}

function getNeUser() {
  const raw = localStorage.getItem(NE_USER_KEY);
  return raw ? JSON.parse(raw) : null;
}

function setNeUser(data) {
  localStorage.setItem(NE_USER_KEY, JSON.stringify(data));
}

function clearNeUser() {
  localStorage.removeItem(NE_USER_KEY);
}

function isLoggedInNe() {
  return !!getNeCookie();
}

function formatNumber(num) {
  if (num >= 10000) {
    return (num / 10000).toFixed(1) + "万";
  }
  return num.toString();
}

function renderNeUserInfo(user) {
  const $userBox = document.getElementById("ne-user-box");
  const $loginText = document.getElementById("ne-login-text");
  if (!$userBox || !$loginText) return;

  $userBox.style.display = "block";
  $loginText.style.display = "none";

  // 头像
  const $avatar = document.getElementById("ne-avatar");
  if ($avatar && user.avatarUrl) {
    $avatar.src = user.avatarUrl + "?param=96y96";
  }

  // 昵称
  const $nickname = document.getElementById("ne-nickname");
  if ($nickname) $nickname.textContent = user.nickname || "网易云用户";

  // VIP 标签
  const $vipBadge = document.getElementById("ne-vip-badge");
  if ($vipBadge) {
    if (user.vipType && user.vipType > 0) {
      $vipBadge.style.display = "inline-block";
      $vipBadge.textContent = user.vipLabel || "VIP";
    } else {
      $vipBadge.style.display = "none";
    }
  }

  // 等级
  const $levelBadge = document.getElementById("ne-level-badge");
  if ($levelBadge) $levelBadge.textContent = "Lv." + (user.level || 0);

  // 听过的歌数
  const $listenCount = document.getElementById("ne-listen-count");
  if ($listenCount)
    $listenCount.textContent = formatNumber(user.listenSongs || 0);

  // 关注
  const $follows = document.getElementById("ne-stat-follows");
  if ($follows) $follows.textContent = formatNumber(user.follows || 0);

  // 粉丝
  const $fans = document.getElementById("ne-stat-fans");
  if ($fans) $fans.textContent = formatNumber(user.followeds || 0);

  // 歌单
  const $playlists = document.getElementById("ne-stat-playlists");
  if ($playlists)
    $playlists.textContent = formatNumber(user.playlistCount || 0);
}

async function fetchNeUserDetail() {
  const cookie = getNeCookie();
  if (!cookie) return;

  try {
    const result = await tauriInvoke("netease_user_detail", { cookie });
    const user = JSON.parse(result);
    setNeUser(user);
    renderNeUserInfo(user);
  } catch (e) {
    console.warn("获取网易云用户信息失败:", e);
    // 获取失败时，确保至少显示已登录状态
    const $status = document.getElementById("ne-login-status");
    const $loginText = document.getElementById("ne-login-text");
    const $userBox = document.getElementById("ne-user-box");
    if ($status && $loginText && $userBox) {
      $userBox.style.display = "none";
      $loginText.style.display = "block";
      $status.textContent = "已登录";
      $status.style.color = "#9eccab";
    }
    // 如果有缓存的用户数据，仍然展示
    const cached = getNeUser();
    if (cached) renderNeUserInfo(cached);
  }
}

// ================= 音频缓存 =================
function formatCacheSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024)
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

function refreshCacheInfo() {
  tauriInvoke("cache_get_info")
    .then((info) => {
      const $count = document.getElementById("cache-count");
      const $size = document.getElementById("cache-size");
      const $dir = document.getElementById("cache-dir");
      if ($count) $count.textContent = info.file_count;
      if ($size) $size.textContent = formatCacheSize(info.total_size);
      if ($dir) $dir.textContent = "目录：" + info.cache_dir;
    })
    .catch((err) => {
      console.warn("获取缓存信息失败:", err);
    });
}

function setupCacheButtons() {
  const $refresh = document.getElementById("cache-refresh-btn");
  const $clear = document.getElementById("cache-clear-btn");
  const $test = document.getElementById("cache-test-btn");
  if ($refresh) {
    $refresh.addEventListener("click", refreshCacheInfo);
  }
  if ($test) {
    $test.addEventListener("click", () => {
      tauriInvoke("cache_test")
        .then((msg) => {
          alert(msg);
          refreshCacheInfo();
        })
        .catch((err) => alert("缓存测试失败:\n" + err));
    });
  }
  if ($clear) {
    $clear.addEventListener("click", () => {
      if (
        !confirm("确定要清除所有音频缓存吗？已缓存的歌曲下次播放需要重新下载。")
      )
        return;
      tauriInvoke("cache_clear")
        .then(() => {
          tip("缓存已清除", "ok");
          refreshCacheInfo();
        })
        .catch((err) => tip("清除失败：" + err, "err"));
    });
  }
}
setupCacheButtons();

function updateNeLoginStatus() {
  const $status = document.getElementById("ne-login-status");
  const $btn = document.getElementById("ne-login-btn");
  const $userBox = document.getElementById("ne-user-box");
  const $loginText = document.getElementById("ne-login-text");

  if (isLoggedInNe()) {
    if ($btn) $btn.textContent = "退出登录";
    // 已登录：尝试展示用户信息
    const cached = getNeUser();
    if (cached) {
      renderNeUserInfo(cached);
    } else {
      // 没有缓存，先显示已登录状态，异步拉取
      if ($status) {
        $status.textContent = "已登录";
        $status.style.color = "#9eccab";
      }
    }
    // 异步拉取最新信息
    fetchNeUserDetail();
    loadNeUserPlaylists();
    // 登录后合并一次云端红心，并刷新每日推荐
    if (!neLikesSyncedThisSession) {
      neLikesSyncedThisSession = true;
      syncNeteaseLikedSongs(false);
    }
    loadHomeDaily();
  } else {
    // 未登录：显示登录文本，隐藏用户信息
    if ($userBox) $userBox.style.display = "none";
    if ($loginText) $loginText.style.display = "block";
    if ($status) {
      $status.textContent = "未登录";
      $status.style.color = "";
    }
    if ($btn) $btn.textContent = "扫码登录";
    loadNeUserPlaylists();
  }
}

function startNeLogin() {
  const $overlay = document.getElementById("ne-login-overlay");
  const $container = document.getElementById("ne-qr-container");
  const $status = document.getElementById("ne-qr-status");
  const $refresh = document.getElementById("ne-refresh-qr");
  if (!$overlay) return;

  $overlay.style.display = "flex";
  $container.innerHTML = '<div class="ne-qr-placeholder">正在生成二维码…</div>';
  $status.textContent = "等待扫码";
  $status.className = "ne-qr-status";
  $refresh.style.display = "none";

  // 获取二维码 key
  tauriInvoke("ne_qrkey")
    .then((result) => {
      const data = JSON.parse(result);
      const unikey = data.unikey;
      const svg = data.qr_svg;

      // 显示二维码
      $container.innerHTML = svg;

      // 开始轮询
      startQrPolling(unikey);
    })
    .catch((err) => {
      $container.innerHTML = '<div class="ne-qr-placeholder">获取失败</div>';
      $status.textContent = "二维码获取失败：" + err;
      $status.className = "ne-qr-status expired";
      $refresh.style.display = "inline-block";
    });
}

function startQrPolling(unikey) {
  const $status = document.getElementById("ne-qr-status");
  const $refresh = document.getElementById("ne-refresh-qr");
  const $overlay = document.getElementById("ne-login-overlay");

  if (neQrPolling) clearInterval(neQrPolling);

  let expired = false;
  neQrPolling = setInterval(() => {
    if (expired || $overlay.style.display === "none") {
      clearInterval(neQrPolling);
      neQrPolling = null;
      return;
    }

    tauriInvoke("ne_qrlogin", { unikey })
      .then((result) => {
        const data = JSON.parse(result);
        $status.textContent = data.message;

        if (data.code === 802) {
          $status.className = "ne-qr-status";
        } else if (data.code === 803) {
          // 登录成功
          $status.className = "ne-qr-status success";
          if (data.cookie) {
            localStorage.setItem(NE_COOKIE_KEY, data.cookie);
          }
          clearInterval(neQrPolling);
          neQrPolling = null;
          updateNeLoginStatus();
          setTimeout(() => {
            $overlay.style.display = "none";
          }, 1500);
        } else if (data.code === 800) {
          // 过期
          $status.className = "ne-qr-status expired";
          $refresh.style.display = "inline-block";
          expired = true;
          clearInterval(neQrPolling);
          neQrPolling = null;
        }
      })
      .catch(() => {});
  }, 2000);
}

function closeNeLogin() {
  const $overlay = document.getElementById("ne-login-overlay");
  $overlay.style.display = "none";
  if (neQrPolling) {
    clearInterval(neQrPolling);
    neQrPolling = null;
  }
}

function neLoginOrLogout() {
  if (isLoggedInNe()) {
    localStorage.removeItem(NE_COOKIE_KEY);
    clearNeUser();
    updateNeLoginStatus();
    showToast("已退出登录");
  } else {
    startNeLogin();
  }
}

// 初始化登录按钮
document
  .getElementById("ne-login-btn")
  ?.addEventListener("click", neLoginOrLogout);
document
  .getElementById("ne-close-login")
  ?.addEventListener("click", closeNeLogin);
document
  .getElementById("ne-refresh-qr")
  ?.addEventListener("click", startNeLogin);
document.getElementById("ne-login-overlay")?.addEventListener("click", (e) => {
  if (e.target.id === "ne-login-overlay") closeNeLogin();
});

// ================= 酷狗扫码登录（音乐源插件） =================
let kgQrPolling = null;
let kgLoginState = { loggedIn: false, user: null };
let kgLoginMode = "std";

function setKgMode(mode) {
  kgLoginMode = mode === "concept" ? "concept" : "std";
  document.querySelectorAll("#kg-mode-switch .kg-mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === kgLoginMode);
  });
  const $tip = document.getElementById("kg-login-tip");
  if ($tip) {
    $tip.textContent =
      kgLoginMode === "concept"
        ? "请用酷狗音乐概念版 App 扫码，登录后按概念版权益播放"
        : "请用酷狗音乐正式版 App 扫码，登录后按正式版权益播放";
  }
}

async function updateKgLoginStatus() {
  const $card = document.getElementById("kg-login-card");
  const $status = document.getElementById("kg-login-status");
  const $btn = document.getElementById("kg-login-btn");
  const $userBox = document.getElementById("kg-user-box");
  const $loginText = document.getElementById("kg-login-text");
  const provider = activeMusicProvider;
  if (!$card) return;
  $card.style.display = provider ? "" : "none";
  if (!provider) return;
  try {
    const info = JSON.parse((await musicProviderCall(provider, "login.info")) || "{}");
    kgLoginState = info;
    if (info.loggedIn && info.user) {
      if ($status) {
        const authLabel =
          info.stdAuthorized && info.liteAuthorized
            ? "正式版 + 概念版"
            : info.stdAuthorized
              ? "正式版"
              : info.liteAuthorized
                ? "概念版"
                : "";
        $status.textContent = authLabel ? `已登录（${authLabel}）` : "已登录";
        $status.style.color = authLabel ? "#9eccab" : "#d8b56a";
      }
      if (info.loginMode) setKgMode(info.loginMode);
      if ($btn) $btn.textContent = "退出登录";
      const $reauth = document.getElementById("kg-reauth-btn");
      if ($reauth) $reauth.style.display = "inline-block";
      if ($userBox) $userBox.style.display = "block";
      if ($loginText) $loginText.style.display = "none";
      const $name = document.getElementById("kg-nickname");
      const $avatar = document.getElementById("kg-avatar");
      const $vipBadge = document.getElementById("kg-vip-badge");
      const $vipExpire = document.getElementById("kg-vip-expire");
      if ($name) $name.textContent = info.user.name || info.user.id || "--";
      if ($avatar) $avatar.src = info.user.avatar || "";
      const vip = info.vip || {};
      if ($vipBadge) {
        if (vip.isVip) {
          $vipBadge.style.display = "inline-block";
          $vipBadge.textContent = vip.label || "VIP";
        } else {
          $vipBadge.style.display = "none";
        }
      }
      if ($vipExpire) {
        if (vip.isVip && vip.endTime) {
          $vipExpire.style.display = "block";
          $vipExpire.textContent =
            (vip.label || "VIP") + " 有效期至 " + vip.endTime.slice(0, 10);
        } else {
          $vipExpire.style.display = "none";
        }
      }
    } else {
      if ($status) {
        $status.textContent = "未登录";
        $status.style.color = "";
      }
      if ($btn) $btn.textContent = "扫码登录";
      if ($userBox) $userBox.style.display = "none";
      if ($loginText) $loginText.style.display = "block";
      const $vipBadge = document.getElementById("kg-vip-badge");
      const $vipExpire = document.getElementById("kg-vip-expire");
      if ($vipBadge) $vipBadge.style.display = "none";
      if ($vipExpire) $vipExpire.style.display = "none";
      const $reauth = document.getElementById("kg-reauth-btn");
      if ($reauth) $reauth.style.display = "none";
    }
  } catch {
    if ($status) $status.textContent = "插件未就绪";
  }
}

async function startKgLogin() {
  const provider = activeMusicProvider;
  const $overlay = document.getElementById("kg-login-overlay");
  const $container = document.getElementById("kg-qr-container");
  const $status = document.getElementById("kg-qr-status");
  const $refresh = document.getElementById("kg-refresh-qr");
  if (!$overlay || !provider) {
    showToast("请先启用酷狗音乐插件");
    return;
  }
  setKgMode(kgLoginMode);
  $overlay.style.display = "flex";
  $container.innerHTML = '<div class="ne-qr-placeholder">正在生成二维码…</div>';
  $status.textContent = "等待扫码";
  $status.className = "ne-qr-status";
  $refresh.style.display = "none";
  try {
    const data = JSON.parse(
      (await musicProviderCall(provider, "login.qr.key", {
        mode: kgLoginMode,
      })) || "{}",
    );
    if (!data.image) throw new Error("二维码为空");
    $container.innerHTML = `<img src="${data.image}" alt="酷狗登录二维码">`;
    startKgQrPolling(provider, data.qrcode, kgLoginMode);
  } catch (err) {
    $container.innerHTML = '<div class="ne-qr-placeholder">获取失败</div>';
    $status.textContent = "二维码获取失败：" + err;
    $status.className = "ne-qr-status expired";
    $refresh.style.display = "inline-block";
  }
}

function startKgQrPolling(provider, qrcode, mode) {
  const $status = document.getElementById("kg-qr-status");
  const $refresh = document.getElementById("kg-refresh-qr");
  const $overlay = document.getElementById("kg-login-overlay");
  if (kgQrPolling) clearInterval(kgQrPolling);
  let done = false;
  let attempts = 0;
  kgQrPolling = setInterval(async () => {
    if (done || $overlay.style.display === "none") {
      clearInterval(kgQrPolling);
      kgQrPolling = null;
      return;
    }
    attempts += 1;
    if (attempts > 90) {
      done = true;
      $status.className = "ne-qr-status expired";
      $status.textContent = "二维码已过期";
      $refresh.style.display = "inline-block";
      clearInterval(kgQrPolling);
      kgQrPolling = null;
      return;
    }
    try {
      const data = JSON.parse(
        (await musicProviderCall(provider, "login.qr.check", {
          qrcode,
          mode,
        })) || "{}",
      );
      if (data.status === 4 && data.loggedIn) {
        done = true;
        $status.textContent = "登录成功";
        $status.className = "ne-qr-status success";
        clearInterval(kgQrPolling);
        kgQrPolling = null;
        await updateKgLoginStatus();
        setTimeout(() => {
          $overlay.style.display = "none";
        }, 1200);
      } else if (data.status === 2) {
        $status.className = "ne-qr-status";
        $status.textContent = "已扫码，请在手机上确认";
      } else if (data.status === 3 || data.status === 0) {
        done = true;
        $status.className = "ne-qr-status expired";
        $status.textContent = "二维码已过期";
        $refresh.style.display = "inline-block";
        clearInterval(kgQrPolling);
        kgQrPolling = null;
      } else {
        $status.className = "ne-qr-status";
        $status.textContent = "等待扫码";
      }
    } catch (err) {
      $status.textContent = "检查登录状态失败：" + err;
    }
  }, 2000);
}

function closeKgLogin() {
  const $overlay = document.getElementById("kg-login-overlay");
  if ($overlay) $overlay.style.display = "none";
  if (kgQrPolling) {
    clearInterval(kgQrPolling);
    kgQrPolling = null;
  }
}

async function kgLoginOrLogout() {
  if (kgLoginState.loggedIn) {
    try {
      await musicProviderCall(activeMusicProvider, "login.logout");
      showToast("已退出酷狗登录");
    } catch (err) {
      showToast("退出失败：" + err);
    }
    await updateKgLoginStatus();
  } else {
    startKgLogin();
  }
}

document
  .getElementById("kg-login-btn")
  ?.addEventListener("click", kgLoginOrLogout);
document
  .getElementById("kg-reauth-btn")
  ?.addEventListener("click", startKgLogin);
document
  .getElementById("kg-close-login")
  ?.addEventListener("click", closeKgLogin);
document
  .getElementById("kg-refresh-qr")
  ?.addEventListener("click", startKgLogin);
document.getElementById("kg-login-overlay")?.addEventListener("click", (e) => {
  if (e.target.id === "kg-login-overlay") closeKgLogin();
});
document.querySelectorAll("#kg-mode-switch .kg-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.mode === kgLoginMode) return;
    setKgMode(btn.dataset.mode);
    // 弹窗已打开时立即按新版本重新生成二维码
    const $overlay = document.getElementById("kg-login-overlay");
    if ($overlay && $overlay.style.display !== "none") startKgLogin();
  });
});

// ================= 下载 / 本地文件 =================
const DOWNLOADS_KEY = "mlbox:downloads";

// 下载功能开关：暂时关闭时隐藏所有下载入口，恢复时改回 true 即可
const DOWNLOAD_ENABLED = false;
const DOWNLOAD_DISABLED_TIP = "下载功能暂时关闭";

function getDownloads() {
  return readJSON(DOWNLOADS_KEY, []);
}

function downloadMusic(song) {
  if (!DOWNLOAD_ENABLED) {
    tip(DOWNLOAD_DISABLED_TIP);
    return;
  }
  if (!song.url) {
    tip("该歌曲没有可下载的音频链接", "err");
    return;
  }
  const filename = `${song.name || "未知歌曲"}-${song.artist || "未知歌手"}`;
  tip(`正在下载《${filename}》…`);

  // 如果是网易云歌曲，先获取真实 URL
  if (song.url.startsWith("netease-url:")) {
    const id = song.url.replace("netease-url:", "");
    const cookie = getNeCookie();
    const urlPromise = cookie
      ? tauriInvoke("netease_url_with_cookie", { id, cookie })
      : tauriInvoke("netease_url", { id });
    urlPromise
      .then((realUrl) => doDownload(realUrl, filename, song))
      .catch((err) => tip(`获取下载链接失败：${err}`, "err"));
  } else {
    doDownload(song.url, filename, song);
  }
}

function doDownload(url, filename, song) {
  const saveLrc = localStorage.getItem("mlbox:download_lrc") !== "false";
  tauriInvoke("download_music", {
    url,
    filename,
    songName: song.name || "未知歌曲",
    artist: song.artist || "未知歌手",
    coverUrl: song.pic || null,
    lrcUrl: song.lrc || null,
    saveLrc,
  })
    .then((path) => {
      if (!path) {
        tip("已取消下载", "");
        return;
      }
      const downloads = getDownloads();
      downloads.unshift({
        name: song.name,
        artist: song.artist,
        path,
        time: Date.now(),
      });
      writeJSON(DOWNLOADS_KEY, downloads.slice(0, 100));
      tip(`已下载并打开目录：${path}`, "ok");
    })
    .catch((err) => {
      tip(`下载失败：${err}`, "err");
    });
}

function convertFileSrc(path) {
  // 使用 Tauri 官方 API（内部调用 window.__TAURI_INTERNALS__.convertFileSrc）
  try {
    return tauriConvertFileSrc(path);
  } catch (e) {
    // 后备方案：手动构建 asset URL
    const normalized = path.replace(/\\/g, "/");
    if (navigator.userAgent.includes("Windows")) {
      return `http://asset.localhost/${encodeURIComponent(normalized)}`;
    }
    return `asset://localhost/${encodeURIComponent(normalized)}`;
  }
}

function openLocalAudio() {
  tauriInvoke("open_local_audio_dialog")
    .then(async (resultJson) => {
      const result = resultJson ? JSON.parse(resultJson) : {};
      if (!result.audio_path) return; // 用户取消
      const audioPath = result.audio_path;
      const fileName = audioPath.split(/[\\/]/).pop() || "本地音频";

      const song = {
        name: fileName.replace(/\.[^.]+$/, ""),
        artist: "本地文件",
        url: convertFileSrc(audioPath),
        pic: "",
        lrc: "",
        isLocal: true,
        localPath: audioPath,
        localLrcText: result.lrc_text || "",
      };
      playSongFromList([song], 0);
      if (result.lrc_text) {
        tip(`正在播放本地文件，已加载同名歌词`, "ok");
      } else {
        tip(`正在播放本地文件：${fileName}`, "ok");
      }
    })
    .catch((err) => {
      tip(`打开文件失败：${err}`, "err");
    });
}

function openLocalFolder() {
  tauriInvoke("scan_local_music_folder", { folder: null })
    .then((resultJson) => {
      const result = resultJson ? JSON.parse(resultJson) : {};
      const songs = result.songs || [];
      if (!songs.length) {
        tip("未找到音乐文件或已取消", "");
        return;
      }
      state.localFolderPath = result.folder || "";
      state.curType = "local";
      state.curId = null;
      writeLocalLibrary(result.folder || "", songs);
      const normalized = songs.map((s) => ({
        name: s.name,
        artist: s.artist || "本地音乐",
        url: convertFileSrc(s.url),
        pic: s.pic ? convertFileSrc(s.pic) : "",
        lrc: "",
        isLocal: true,
        localPath: s.url,
        localLrcText: s.lrc_text || "",
      }));
      applyPlaylist(normalized, `本地音乐 (${normalized.length} 首)`);
      const hasLrc = normalized.filter((s) => s.localLrcText).length;
      tip(
        `已加载 ${normalized.length} 首本地音乐${hasLrc ? `,${hasLrc} 首含歌词` : ""}`,
        "ok",
      );
    })
    .catch((err) => {
      tip(`扫描文件夹失败：${err}`, "err");
    });
}

function refreshLocalFolder() {
  if (!state.localFolderPath) {
    tip("没有可刷新的本地文件夹~", "err");
    return;
  }
  tip("正在重新扫描文件夹…");
  tauriInvoke("scan_local_music_folder", { folder: state.localFolderPath })
    .then((resultJson) => {
      const result = resultJson ? JSON.parse(resultJson) : {};
      const songs = result.songs || [];
      if (!songs.length) {
        tip("未找到音乐文件", "err");
        return;
      }
      const normalized = songs.map((s) => ({
        name: s.name,
        artist: s.artist || "本地音乐",
        url: convertFileSrc(s.url),
        pic: s.pic ? convertFileSrc(s.pic) : "",
        lrc: "",
        isLocal: true,
        localPath: s.url,
        localLrcText: s.lrc_text || "",
      }));
      const prevIndex = state.index;
      applyPlaylist(normalized, `本地音乐 (${normalized.length} 首)`);
      writeLocalLibrary(result.folder || state.localFolderPath, songs);
      tip(`已刷新，共 ${normalized.length} 首`, "ok");
    })
    .catch((err) => {
      tip(`刷新失败：${err}`, "err");
    });
}

// ================= E1 本地媒体库（持久化 + 搜索 / 排序） =================
const LOCAL_LIB_KEY = "mlbox:local_library";
let localLibCache = null;

const $localList = document.getElementById("local-list");
const $localEmpty = document.getElementById("local-empty");
const $localSubtitle = document.getElementById("local-subtitle");
const $localSearch = document.getElementById("local-search");
const $localSort = document.getElementById("local-sort");
const $localPickBtn = document.getElementById("local-pick-btn");
const $localRefreshBtn = document.getElementById("local-refresh-btn");

function readLocalLibrary() {
  if (localLibCache) return localLibCache;
  try {
    localLibCache = JSON.parse(localStorage.getItem(LOCAL_LIB_KEY)) || null;
  } catch (e) {
    localLibCache = null;
  }
  return localLibCache;
}

function writeLocalLibrary(folder, songs) {
  const data = {
    folder: folder || "",
    t: Date.now(),
    songs: (songs || []).map((s) => ({
      name: s.name || "",
      artist: s.artist || "",
      album: s.album || "",
      year: Number(s.year) || 0,
      track: Number(s.track) || 0,
      url: s.url || s.path || "",
      pic: s.pic || "",
      lrc_text: s.lrc_text || s.localLrcText || "",
      lyric_format: s.lyric_format || "lrc",
      size: Number(s.size) || 0,
      mtime_ms: Number(s.mtime_ms) || 0,
    })),
  };
  localLibCache = data;
  try {
    localStorage.setItem(LOCAL_LIB_KEY, JSON.stringify(data));
  } catch (e) {
    console.warn("[LOCAL_LIB] 保存曲库失败:", e);
  }
  saveLibrary(folder || "", data.songs);
}

function localLibToSongs(lib) {
  return (lib && lib.songs ? lib.songs : []).map((s) => ({
    name: s.name,
    artist: s.artist || "本地音乐",
    album: s.album || "",
    year: Number(s.year) || 0,
    track: Number(s.track) || 0,
    url: convertFileSrc(s.url),
    pic: s.pic ? convertFileSrc(s.pic) : "",
    lrc: "",
    isLocal: true,
    localPath: s.url,
    localLrcText: s.lrc_text || "",
    localLyricFormat: s.lyric_format || "",
    localFileSize: Number(s.size) || 0,
    localMtimeMs: Number(s.mtime_ms) || 0,
  }));
}

function renderLocalPage() {
  if (!$localList) return;
  const lib = readLocalLibrary();
  const all = localLibToSongs(lib);
  const keyword = ($localSearch?.value || "").trim().toLowerCase();
  let list = all;
  if (keyword) {
    list = all.filter((s) =>
      `${s.name} ${s.artist} ${s.album || ""}`.toLowerCase().includes(keyword),
    );
  }
  const sort = $localSort?.value || "default";
  if (sort === "name") {
    list = list.slice().sort((a, b) => a.name.localeCompare(b.name, "zh"));
  } else if (sort === "artist") {
    list = list
      .slice()
      .sort(
        (a, b) =>
          a.artist.localeCompare(b.artist, "zh") ||
          a.name.localeCompare(b.name, "zh"),
      );
  } else {
    list = list.slice();
  }

  if ($localSubtitle) {
    const folder = lib && lib.folder ? lib.folder : "";
    $localSubtitle.textContent = folder
      ? `${folder} · ${list.length} 首`
      : `共 ${list.length} 首`;
  }
  const has = list.length > 0;
  if ($localEmpty) {
    $localEmpty.style.display = has ? "none" : "flex";
    const p = $localEmpty.querySelector("p");
    if (p) {
      p.textContent = all.length
        ? "没有匹配的歌曲，换个关键词试试"
        : "本地暂无歌曲，点击「选择文件夹」开始扫描";
    }
  }
  if ($localList) {
    $localList.style.display = has ? "flex" : "none";
    destroySongView($localList);
    $localList.innerHTML = "";
    if (has) {
      renderSongRows($localList, list, {
        onPlay: (i) => playSongFromList(list, i),
      });
    }
  }
}

function scanLocalLibrary(folder) {
  tip(folder ? "正在重新扫描本地文件夹…" : "请选择本地音乐文件夹…");
  tauriInvoke("scan_local_music_folder", { folder: folder || null })
    .then((resultJson) => {
      const result = resultJson ? JSON.parse(resultJson) : {};
      const songs = result.songs || [];
      if (!songs.length) {
        tip("未找到音乐文件或已取消", "err");
        return;
      }
      const dir = result.folder || folder || "";
      state.localFolderPath = dir;
      writeLocalLibrary(dir, songs);
      renderLocalPage();
      tip(`曲库已更新，共 ${songs.length} 首`, "ok");
    })
    .catch((err) => tip(`扫描失败：${err}`, "err"));
}

$localPickBtn?.addEventListener("click", () => scanLocalLibrary(null));
$localRefreshBtn?.addEventListener("click", () => {
  const lib = readLocalLibrary();
  scanLocalLibrary(lib && lib.folder ? lib.folder : null);
});
// 本地搜索输入防抖：避免每键都全量 filter + 排序 + 重建列表 DOM
let localSearchTimer = 0;
$localSearch?.addEventListener("input", () => {
  clearTimeout(localSearchTimer);
  localSearchTimer = setTimeout(renderLocalPage, 200);
});
$localSort?.addEventListener("change", renderLocalPage);

const appWindow = getCurrentWindow();

document.getElementById("min-btn").addEventListener("click", () => {
  appWindow.minimize().catch((e) => console.error("[minimize]", e));
});

maxBtn.addEventListener("click", () => {
  appWindow.toggleMaximize().catch((e) => console.error("[toggleMaximize]", e));
});

document.getElementById("close-btn").addEventListener("click", () => {
  appWindow.close().catch((e) => console.error("[close]", e));
});

document.getElementById("top").addEventListener("dblclick", (e) => {
  if (e.target.closest(".win-controls")) return;
  appWindow
    .toggleMaximize()
    .catch((e) => console.error("[dblclick toggleMaximize]", e));
});

function setMaxUI(isMax) {
  maxBtn.classList.toggle("is-max", isMax);
  maxBtn.title = isMax ? "还原" : "最大化";
}

let lastMaxState = null;
let resizeMaxTimer = 0;

function applyMaxState(isMax) {
  if (isMax === lastMaxState) return;
  lastMaxState = isMax;
  setMaxUI(isMax);
}

appWindow
  .isMaximized()
  .then(applyMaxState)
  .catch((e) => console.error("[isMaximized]", e));
appWindow.onResized(() => {
  clearTimeout(resizeMaxTimer);
  resizeMaxTimer = setTimeout(() => {
    appWindow
      .isMaximized()
      .then(applyMaxState)
      .catch((e) => console.error("[onResized isMaximized]", e));
  }, 120);
});

// 窗口拖动优化已整套移除。
// 原实现：拖动时把全局 requestAnimationFrame 限流到 20fps、松手补跑排队回调，
// 并切换 body.is-window-moving 触发样式重算。实际效果是拖动开始/结束各一次
// 长任务 + 拖动中动画掉帧，正是"拖一下顿一下再跳到鼠标位置"的来源。
// 现在拖动窗口不执行任何额外 JS，rAF 始终使用原生实现。

// ================= 封面颜色提取 =================
function extractCoverColors(imgUrl) {
  return new Promise((resolve) => {
    if (!imgUrl) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      const size = 64;
      canvas.width = size;
      canvas.height = size;
      ctx.drawImage(img, 0, 0, size, size);

      const imageData = ctx.getImageData(0, 0, size, size).data;
      const colorBuckets = {};
      const bucketSize = 32;

      for (let i = 0; i < imageData.length; i += 4) {
        const r = imageData[i];
        const g = imageData[i + 1];
        const b = imageData[i + 2];
        const a = imageData[i + 3];
        if (a < 128) continue;
        // 跳过接近黑白灰的颜色
        const maxc = Math.max(r, g, b);
        const minc = Math.min(r, g, b);
        if (maxc - minc < 25) continue;
        if (maxc < 40) continue;
        if (minc > 215) continue;

        const br = Math.floor(r / bucketSize) * bucketSize;
        const bg = Math.floor(g / bucketSize) * bucketSize;
        const bb = Math.floor(b / bucketSize) * bucketSize;
        const key = `${br},${bg},${bb}`;
        if (!colorBuckets[key]) {
          colorBuckets[key] = { r: 0, g: 0, b: 0, count: 0 };
        }
        colorBuckets[key].r += r;
        colorBuckets[key].g += g;
        colorBuckets[key].b += b;
        colorBuckets[key].count++;
      }

      const sorted = Object.values(colorBuckets)
        .map((c) => ({
          r: Math.round(c.r / c.count),
          g: Math.round(c.g / c.count),
          b: Math.round(c.b / c.count),
          count: c.count,
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);

      if (sorted.length < 4) {
        // 颜色不够，补充默认色
        const defaults = [
          { r: 127, g: 92, b: 255 },
          { r: 78, g: 205, b: 196 },
          { r: 168, g: 85, b: 247 },
          { r: 245, g: 158, b: 11 },
        ];
        while (sorted.length < 4) {
          sorted.push(
            defaults[sorted.length - 1 + (4 - sorted.length)] || defaults[0],
          );
        }
      }

      resolve(sorted.slice(0, 4));
    };
    img.onerror = () => resolve(null);
    img.src = imgUrl;
  });
}

// 把封面提取色转换为鲜艳版本：保留色相，但强制饱和度 ≥0.8、亮度 0.55~0.65，
// 避免深色/暗色封面提取出的颜色和歌词页深色底混在一起导致流体色块"隐形"
function vividColor(c) {
  const r = c.r / 255,
    g = c.g / 255,
    b = c.b / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  const d = max - min;
  let h = 0,
    s = 0,
    l = (max + min) / 2;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  s = Math.max(s, 0.8);
  l = Math.min(Math.max(l, 0.55), 0.65);
  const C = (1 - Math.abs(2 * l - 1)) * s;
  const X = C * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - C / 2;
  let rr = 0,
    gg = 0,
    bb = 0;
  if (h < 60) {
    rr = C;
    gg = X;
  } else if (h < 120) {
    rr = X;
    gg = C;
  } else if (h < 180) {
    gg = C;
    bb = X;
  } else if (h < 240) {
    gg = X;
    bb = C;
  } else if (h < 300) {
    rr = X;
    bb = C;
  } else {
    rr = C;
    bb = X;
  }
  return `rgb(${Math.round((rr + m) * 255)}, ${Math.round((gg + m) * 255)}, ${Math.round((bb + m) * 255)})`;
}

// ================= 封面颜色主题（2~4 色动态渐变） =================
const THEME_ON_KEY = "mlbox:theme_on";
const THEME_AUTO_KEY = "mlbox:theme_auto";
const THEME_FLOW_KEY = "mlbox:theme_flow";
const THEME_PALETTE_KEY = "mlbox:theme_palette";
const THEME_PRESETS_KEY = "mlbox:theme_presets";

function themeOn() {
  return localStorage.getItem(THEME_ON_KEY) === "1";
}
// 默认跟随封面自动取色；写入 "0" 表示静态锁定
function themeAuto() {
  return localStorage.getItem(THEME_AUTO_KEY) !== "0";
}
function themeFlow() {
  return localStorage.getItem(THEME_FLOW_KEY) === "1";
}

function readThemeJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const val = JSON.parse(raw);
    return val == null ? fallback : val;
  } catch (e) {
    return fallback;
  }
}

function normalizeThemeColors(colors) {
  return (Array.isArray(colors) ? colors : [])
    .filter(
      (c) =>
        c &&
        isFinite(c.r) &&
        isFinite(c.g) &&
        isFinite(c.b),
    )
    .slice(0, 4)
    .map((c) => ({
      r: Math.round(c.r),
      g: Math.round(c.g),
      b: Math.round(c.b),
    }));
}

function getThemePalette() {
  const arr = normalizeThemeColors(readThemeJson(THEME_PALETTE_KEY, []));
  return arr.length >= 2 ? arr : null;
}

function setThemePalette(colors) {
  const arr = normalizeThemeColors(colors);
  if (arr.length < 2) return;
  localStorage.setItem(THEME_PALETTE_KEY, JSON.stringify(arr));
}

function themePaletteCss(colors) {
  if (!colors || !colors.length) return [];
  return colors.map(vividColor);
}

// 把 2~4 色展开成 4 个渐变节点，并写入 CSS 变量 + 预设预览
const DEFAULT_THEME_COLORS = [
  { r: 127, g: 92, b: 255 },
  { r: 236, g: 72, b: 153 },
  { r: 6, g: 182, b: 212 },
  { r: 245, g: 158, b: 11 },
];

// 主题渐变缓存签名：配色与开关都没变时无需重复写变量 / 重建 DOM
let themeGradientSig = "";

function applyThemeGradient(colors) {
  const root = document.documentElement;
  const fresh = normalizeThemeColors(colors);
  const saved = getThemePalette();
  // 静态锁定：始终使用已保存配色；自动模式：优先本次封面提取色
  let src = themeAuto() ? fresh : saved;
  if (src.length < 2) src = saved || fresh;
  if (src.length < 2) src = DEFAULT_THEME_COLORS;

  if (themeAuto() && fresh.length >= 2) setThemePalette(fresh);

  const vivid = themePaletteCss(src);
  const nodes = vivid.slice();
  let k = 0;
  while (nodes.length < 4 && vivid.length) {
    nodes.push(vivid[k % vivid.length]);
    k++;
  }

  const on = themeOn();
  const flowOn = themeFlow();
  const sig = `${nodes.join(",")}|${on ? 1 : 0}|${flowOn ? 1 : 0}|${themeAuto() ? 1 : 0}`;
  if (sig === themeGradientSig) return;
  themeGradientSig = sig;

  root.style.setProperty("--theme-c1", nodes[0]);
  root.style.setProperty("--theme-c2", nodes[1]);
  root.style.setProperty("--theme-c3", nodes[2]);
  root.style.setProperty("--theme-c4", nodes[3]);
  root.style.setProperty(
    "--lyric-gradient",
    `linear-gradient(90deg, ${nodes[0]} 0%, ${nodes[1]} 34%, ${nodes[2]} 67%, ${nodes[3]} 100%)`,
  );

  document.body.classList.toggle("lyric-theme-on", on);
  document.body.classList.toggle("lyric-theme-flow", on && flowOn);

  // 壁纸窗没有设置界面，跳过预览/预设的 DOM 重建（每 1.2s 同步一次会白耗性能）
  if (IS_PV_WALL) return;
  renderThemePreview(nodes);
  renderThemePresets();
}

// 重新取当前歌曲封面颜色（"重新取色"按钮）
function repickThemeFromCover() {
  const song = state.playlist[state.index];
  const pic = song && song.pic;
  if (!pic) {
    showToast("当前歌曲没有封面，无法取色");
    return;
  }
  extractCoverColors(pic).then((colors) => {
    if (!colors || colors.length < 2) {
      showToast("封面取色失败");
      return;
    }
    localStorage.setItem(THEME_AUTO_KEY, "0");
    setThemePalette(colors);
    applyThemeGradient(colors);
    syncThemeSettingsUI();
    showToast("已重新提取封面配色");
  });
}

// ================= 主题预览 / 预设 =================
function renderThemePreview(nodes) {
  const $bar = document.getElementById("theme-preview-bar");
  const $swatches = document.getElementById("theme-swatches");
  const palette = nodes && nodes.length ? nodes : themePaletteCss(getThemePalette() || []);
  if ($bar) {
    $bar.style.backgroundImage = palette.length
      ? `linear-gradient(90deg, ${palette.join(", ")})`
      : "";
  }
  if ($swatches) {
    $swatches.innerHTML = palette
      .map((c) => `<i class="theme-swatch" style="background:${c}"></i>`)
      .join("");
  }
}

function getThemePresets() {
  const arr = readThemeJson(THEME_PRESETS_KEY, []);
  return Array.isArray(arr) ? arr : [];
}

function saveThemeAsPreset() {
  const source = getThemePalette() || DEFAULT_THEME_COLORS;
  const colors = themePaletteCss(source);
  if (!colors.length) {
    showToast("当前没有可保存的配色");
    return;
  }
  const presets = getThemePresets();
  presets.push({
    name: `预设 ${presets.length + 1}`,
    colors: source,
  });
  localStorage.setItem(THEME_PRESETS_KEY, JSON.stringify(presets));
  renderThemePresets();
  showToast("已保存为样式预设");
}

function applyThemePreset(index) {
  const preset = getThemePresets()[index];
  if (!preset || !Array.isArray(preset.colors)) return;
  localStorage.setItem(THEME_ON_KEY, "1");
  localStorage.setItem(THEME_AUTO_KEY, "0");
  setThemePalette(preset.colors);
  applyThemeGradient(preset.colors);
  syncThemeSettingsUI();
  showToast("已应用预设：" + (preset.name || ""));
}

function deleteThemePreset(index) {
  const presets = getThemePresets();
  if (index < 0 || index >= presets.length) return;
  presets.splice(index, 1);
  localStorage.setItem(THEME_PRESETS_KEY, JSON.stringify(presets));
  renderThemePresets();
}

function renderThemePresets() {
  const $list = document.getElementById("theme-preset-list");
  if (!$list) return;
  const presets = getThemePresets();
  if (!presets.length) {
    $list.innerHTML = '<span class="theme-preset-empty">暂无预设</span>';
    return;
  }
  $list.innerHTML = presets
    .map((preset, i) => {
      const colors = themePaletteCss(
        normalizeThemeColors(preset.colors),
      );
      const swatches = colors
        .map((c) => `<i class="theme-swatch" style="background:${c}"></i>`)
        .join("");
      return `<div class="theme-preset-item">
        <span class="theme-preset-swatches">${swatches}</span>
        <span class="theme-preset-name">${escapeHtmlAttr(preset.name || "预设")}</span>
        <button class="ghost-btn" data-theme-apply="${i}">应用</button>
        <button class="ghost-btn" data-theme-del="${i}">删除</button>
      </div>`;
    })
    .join("");
}

function applyFluidColors(colors) {
  const root = document.documentElement;
  const hasColors = !!(colors && colors.length >= 4);
  // 歌词页：没有封面提取色时隐藏流体色块，只保留封面模糊层（CSS 负责过渡）
  document
    .getElementById("lyric-page")
    ?.classList.toggle("lyric-no-color", !hasColors);
  let lyricColor = "#7f5cff";
  if (!colors || colors.length < 4) {
    // 没有颜色就用默认紫粉色系
    root.style.setProperty("--blob-1", "#7f5cff");
    root.style.setProperty("--blob-2", "#ec4899");
    root.style.setProperty("--blob-3", "#06b6d4");
    root.style.setProperty("--blob-4", "#f59e0b");
    root.style.setProperty("--fluid-bg", "#0f0f1a");
  } else {
    root.style.setProperty("--blob-1", vividColor(colors[0]));
    root.style.setProperty("--blob-2", vividColor(colors[1]));
    root.style.setProperty("--blob-3", vividColor(colors[2]));
    root.style.setProperty("--blob-4", vividColor(colors[3]));
    // 背景取主色的深色版本
    const c = colors[0];
    const darkR = Math.max(8, Math.round(c.r * 0.15));
    const darkG = Math.max(8, Math.round(c.g * 0.15));
    const darkB = Math.max(12, Math.round(c.b * 0.18));
    root.style.setProperty("--fluid-bg", `rgb(${darkR}, ${darkG}, ${darkB})`);
    lyricColor = `rgb(${colors[0].r}, ${colors[0].g}, ${colors[0].b})`;
  }

  // 所有弹窗（模态框、浮层面板、右键菜单、登录框）统一跟随封面主色的深色版本
  const tint = colors && colors.length ? colors[0] : null;
  const tintR = tint ? Math.max(14, Math.round(tint.r * 0.22)) : 15;
  const tintG = tint ? Math.max(14, Math.round(tint.g * 0.22)) : 15;
  const tintB = tint ? Math.max(18, Math.round(tint.b * 0.24)) : 26;
  const popR = Math.min(255, Math.round(tintR * 1.5) + 6);
  const popG = Math.min(255, Math.round(tintG * 1.5) + 6);
  const popB = Math.min(255, Math.round(tintB * 1.5) + 8);
  root.style.setProperty("--modal-bg", `rgba(${tintR}, ${tintG}, ${tintB}, 0.94)`);
  root.style.setProperty("--popup-bg", `rgba(${popR}, ${popG}, ${popB}, 0.92)`);
  root.style.setProperty("--menu-bg", `rgba(${popR}, ${popG}, ${popB}, 0.96)`);

  // 音乐墙流体色与歌词页同源：直接用这组提取色写 --fluid-N，
  // 不再走 markActiveRow 的单主色提取，避免两套逻辑颜色不一致
  const bgf = document.getElementById("bg-fluid");
  if (bgf) {
    if (!colors || colors.length < 4) {
      ["--fluid-1", "--fluid-2", "--fluid-3", "--fluid-4", "--fluid-bg"].forEach(
        (k) => bgf.style.removeProperty(k),
      );
    } else {
      const c0 = colors[0];
      bgf.style.setProperty("--fluid-1", vividColor(colors[0]));
      bgf.style.setProperty("--fluid-2", vividColor(colors[1]));
      bgf.style.setProperty("--fluid-3", vividColor(colors[2]));
      bgf.style.setProperty("--fluid-4", vividColor(colors[3]));
      bgf.style.setProperty(
        "--fluid-bg",
        `rgb(${Math.max(8, Math.round(c0.r * 0.15))}, ${Math.max(8, Math.round(c0.g * 0.15))}, ${Math.max(12, Math.round(c0.b * 0.18))})`,
      );
    }
  }

  // 提亮后的颜色，供按钮和歌词使用
  const lightColor = lightenColor(lyricColor, 0.45);
  root.style.setProperty("--modal-border", rgbToRgba(lightColor, 0.18));

  // 扫过色改用深色饱和版，直接提亮会发白、在暗底上糊成一片看不清
  const flowColor = flowSweepColor(lyricColor);
  root.style.setProperty("--fl-lit", flowColor);
  root.style.setProperty("--fl-glow", rgbToRgba(flowColor, 0.5));
  root.style.setProperty("--fl-glow-soft", rgbToRgba(flowColor, 0.26));
  root.style.setProperty("--lyric-color", lightColor);
  root.style.setProperty("--lyric-glow", rgbToRgba(lyricColor, 0.55));

  // PV 可视化配色：主色取封面次色，高光取提亮后的主色
  // 同步写 localStorage，供桌面 PV 壁纸窗口共用配色
  const pvAccent =
    colors && colors.length > 1 ? vividColor(colors[1]) : lightColor;
  root.style.setProperty("--pv-accent", pvAccent);
  root.style.setProperty("--pv-accent-2", lightColor);
  localStorage.setItem("mlbox:pv_accent", pvAccent);
  localStorage.setItem("mlbox:pv_accent2", lightColor);

  // 封面颜色主题：把 2~4 个提取色喂给歌词渐变 / WebGL 管线
  applyThemeGradient(colors);

  // Weave 样式的淡色矩形也跟随封面提取色
  try {
    visWeave?.setPalette(colors);
  } catch (_) {}

  // 封面色变化后刷新 AI PV 的取色（延迟到模块初始化完成后，避免 TDZ）
  setTimeout(() => {
    if (!pvAiReady || !pvAiConfig) return;
    aiPvLayer?.setPalette(readAiPvPalette());
    syncAiPvTextMode();
  }, 0);
}

// ================= 常量 / 状态 =================
const API = "";
const HIST_KEY = "mlbox:history";
const LIKED_KEY = "mlbox:liked";
const COLLECTIONS_KEY = "mlbox:collections";
const BG_KEY = "mlbox:background";
const DOWNLOAD_PATH_KEY = "mlbox:download_path";
const listKey = (type, id) => `mlbox:list:${type}:${id}`;

const state = {
  playlist: [],
  index: -1,
  curType: null,
  curId: null,
  localFolderPath: "",
  selectedCollectionId: null,
  pendingCollectionCover: "",
  pendingCollectSong: null,
  lrcToken: 0,
  seeking: false,
  lastVolume: 1,
  mode: "order",
};

// DOM 引用
const audio = document.getElementById("music");
const $tip = document.getElementById("parse-tip");
const $list = document.getElementById("list");
const $empty = document.getElementById("empty-state");
// 音乐墙模式：在首次渲染前应用，保证初始 renderList 走马赛克分支
if (localStorage.getItem("mlbox:mosaic_mode") === "true") {
  document.body.classList.add("mosaic-mode");
}
const $count = document.getElementById("playlist-count");
const $title = document.getElementById("playlist-title");
const $cover = document.getElementById("cover");
const $name = document.getElementById("name");
const $artist = document.getElementById("artist");
const $play = document.getElementById("play");
const $playIcon = $play.querySelector("use");
const $seek = document.getElementById("seek");
const $cur = document.getElementById("cur-time");
const $dur = document.getElementById("dur-time");
const $volume = document.getElementById("volume");
const $audioOutputDevice = document.getElementById("audio-output-device");
const $muteIcon = document.querySelector("#mute use");
const $lyricToggle = document.getElementById("lyric-toggle");
const $lyricPage = document.getElementById("lyric-page");
const $mvPage = document.getElementById("mv-page");
const $mvVideo = document.getElementById("mv-video");
const $mvStatus = document.getElementById("mv-status");
const $mvTitle = document.getElementById("mv-title");
const $mvArtist = document.getElementById("mv-artist");
const $mvQuality = document.getElementById("mv-quality");
const $mvClose = document.getElementById("mv-close");
const $mvPlayer = document.getElementById("mv-player");
const $mvOverlayTop = document.getElementById("mv-overlay-top");
const $mvBigPlay = document.getElementById("mv-big-play");
const $mvProgress = document.getElementById("mv-progress");
const $mvBuffer = document.getElementById("mv-buffer");
const $mvPlayed = document.getElementById("mv-played");
const $mvThumb = document.getElementById("mv-thumb");
const $mvControls = document.getElementById("mv-controls");
const $mvTime = document.getElementById("mv-time");
const $mvPlay = document.getElementById("mv-play");
const $mvMute = document.getElementById("mv-mute");
const $mvVolume = document.getElementById("mv-volume");
const $mvSharpen = document.getElementById("mv-sharpen");
const $mvSharpSlider = document.getElementById("mv-sharp-slider");
const $mvSharpness = document.getElementById("mv-sharpness");
const $mvSpeed = document.getElementById("mv-speed");
const $mvWindow = document.getElementById("mv-window");
const $mvFullscreen = document.getElementById("mv-fullscreen");
const $mvDownload = document.getElementById("mv-download");
const $mvDetail = document.getElementById("mv-detail");
const $mvDetailTitle = document.getElementById("mv-detail-title");
const $mvDetailMeta = document.getElementById("mv-detail-meta");
const $mvDetailDesc = document.getElementById("mv-detail-desc");
const $mvSubscribeBtn = document.getElementById("mv-subscribe-btn");
const $lyricLines = document.getElementById("lyric-lines");
const $lyricScroll = document.getElementById("lyric-scroll");
const $lpCover = document.getElementById("lp-cover");
const $lpName = document.getElementById("lp-name");
const $lpArtist = document.getElementById("lp-artist");
const $historyBtn = document.getElementById("history-btn");
const $historyPanel = document.getElementById("history-panel");
const $historyList = document.getElementById("history-list");
const $historyEmpty = document.getElementById("history-empty");
const $modeBtn = document.getElementById("mode-btn");
const $modeIcon = $modeBtn?.querySelector("use");
const $spedBtn = document.getElementById("sped-btn");
const $playerLikeBtn = document.getElementById("player-like-btn");
const $playerLikeIcon = $playerLikeBtn?.querySelector("use");
const $playerCollectBtn = document.getElementById("player-collect-btn");
const $pages = document.querySelectorAll(".page");
const $sideButtons = document.querySelectorAll(".side-btn");
const $sidePlaylists = document.getElementById("side-playlists");
const $sideNePlaylists = document.getElementById("side-ne-playlists");
const $nePlaylistsSection = document.getElementById("ne-playlists-section");
const $settingsBtn = document.getElementById("settings-btn");

// ================= 歌单发现页 =================
const $discoverGrid = document.getElementById("discover-grid");
const $discoverLoading = document.getElementById("discover-loading");
const $discoverEmpty = document.getElementById("discover-empty");
const $discoverTitle = document.getElementById("discover-title");
const $discoverSubtitle = document.getElementById("discover-subtitle");
const $discoverRefreshBtn = document.getElementById("discover-refresh-btn");
let discoverTab = "recommend";
let discoverLastRefresh = 0;
const DISCOVER_REFRESH_COOLDOWN = 10000; // 10秒刷新限制
let discoverRecommendCache = null;
let discoverToplistCache = null;
const $likedList = document.getElementById("liked-list");
const $likedEmpty = document.getElementById("liked-empty");
const $likedPage = document.getElementById("page-liked");
const $likedCount = document.getElementById("liked-count");
const $collectionName = document.getElementById("collection-name");
const $collectionDesc = document.getElementById("collection-desc");
const $collectionCover = document.getElementById("collection-cover");
const $createCollectionBtn = document.getElementById("create-collection-btn");
const $collectionList = document.getElementById("collection-list");
const $collectionDetail = document.getElementById("collection-detail");
const $collectionDetailEmpty = document.getElementById(
  "collection-detail-empty",
);
const $collectionCoverPreview = document.getElementById(
  "collection-cover-preview",
);
const $collectionTitle = document.getElementById("collection-title");
const $collectionDescription = document.getElementById(
  "collection-description",
);
const $collectionCount = document.getElementById("collection-count");
const $collectionSongList = document.getElementById("collection-song-list");
const $collectionPlayAll = document.getElementById("collection-play-all");
const $backgroundFile = document.getElementById("background-file");
const $resetBackgroundBtn = document.getElementById("reset-background-btn");
const $bg = document.getElementById("bg");
const $openCreateModalBtn = document.getElementById("open-create-modal-btn");
const $modalCreateCollection = document.getElementById(
  "modal-create-collection",
);
const $closeCreateModal = document.getElementById("close-create-modal");
const $cancelCreateModal = document.getElementById("cancel-create-modal");
const $modalCollectSong = document.getElementById("modal-collect-song");
const $closeCollectModal = document.getElementById("close-collect-modal");
const $collectList = document.getElementById("collect-list");
const $collectEmpty = document.getElementById("collect-empty");
const $collectNewBtn = document.getElementById("collect-new-btn");
const $coverPreview = document.getElementById("cover-preview");
const $backgroundPreview = document.getElementById("background-preview");
const $modalDeleteConfirm = document.getElementById("modal-delete-confirm");
const $deleteConfirmText = document.getElementById("delete-confirm-text");
const $cancelDeleteBtn = document.getElementById("cancel-delete-btn");
const $confirmDeleteBtn = document.getElementById("confirm-delete-btn");
const $downloadPathPicker = document.getElementById("download-path-picker");
const $downloadPathName = document.getElementById("download-path-name");
const $downloadPathDisplay = document.getElementById("download-path-display");
const $contextMenu = document.getElementById("context-menu");

// ================= 音质优化 & 均衡器 =================
const $qualityBtn = document.getElementById("quality-btn");
const $eqBtn = document.getElementById("eq-btn");
const $qualityMenu = document.getElementById("quality-menu");
const $eqPanel = document.getElementById("eq-panel");
const $qualityList = document.getElementById("quality-list");
const $eqSliders = document.getElementById("eq-sliders");

const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  pop: [-1, 2, 4, 5, 3, 0, -1, -1, 2, 2],
  rock: [5, 4, 2, -1, -2, 0, 3, 4, 5, 5],
  jazz: [4, 3, 1, 2, -1, -1, 0, 2, 3, 4],
  bass: [7, 6, 4, 2, 0, 0, 0, -1, -1, -1],
  vocal: [-3, -2, 0, 3, 5, 5, 4, 2, 0, -1],
  electronic: [5, 4, 1, 0, -2, 1, 2, 4, 5, 4],
  classical: [4, 3, 1, 0, -1, 0, 1, 2, 3, 4],
  hiphop: [6, 5, 3, 1, -1, -1, 1, 2, 3, 2],
  acoustic: [2, 1, 0, 1, 2, 2, 2, 1, 1, 0],
  metal: [4, 3, 0, -3, -2, 1, 3, 5, 6, 6],
  night: [-2, -1, 0, 1, 2, 2, 1, 0, -2, -4],
};

// 把任意来源的增益数据规整为 10 段、保留一位小数并限制在 ±12dB
function normalizeEQGains(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return EQ_FREQS.map((_, i) => {
    const v = Number(list[i]);
    return Number.isFinite(v)
      ? Math.max(-12, Math.min(12, Math.round(v * 10) / 10))
      : 0;
  });
}

function formatEQGain(value) {
  const v = Number(value) || 0;
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

function updateEQValueLabels(gains = eqGains) {
  document.querySelectorAll(".eq-val").forEach((el, i) => {
    const v = Number(gains?.[i]) || 0;
    el.textContent = formatEQGain(v);
    el.classList.toggle("boost", v > 0);
    el.classList.toggle("cut", v < 0);
  });
}

function detectEQPreset(gains) {
  return (
    Object.keys(EQ_PRESETS).find((key) =>
      EQ_PRESETS[key].every(
        (v, i) => Math.abs(v - (Number(gains?.[i]) || 0)) < 0.05,
      ),
    ) || ""
  );
}
const QUALITY_MODES = {
  standard: { name: "标准", low: 0, mid: 0, high: 0, spatial: false },
  hd: { name: "高清", low: 2, mid: 1, high: 2, spatial: false },
  sq: { name: "超清", low: 3, mid: 1.5, high: 3, spatial: false },
  dolby: { name: "杜比", low: 2, mid: 1, high: 3, spatial: true },
  vocal: { name: "人声", low: -2, mid: 3, high: 0, spatial: false },
};

let audioCtx = null;
let mediaSource = null;
let eqFilters = [];
let lowShelf = null;
let midPeak = null;
let highShelf = null;
let dryGain = null;
let wetGain = null;
let spatialNode = null;
let spectrumAnalyser = null;
let eqEnabled = false;
let eqOn = true; // 每次打开软件自动启用 EQ
let nativePlaying = false; // Rust 原生引擎播放状态
let nativePaused = false;
// 输出设备热插拔：播放中重载时按这个位置恢复；暂停中切设备则标记为下次继续播放前重载
let pendingOutputResume = null;
let outputReloadPending = false;
let nativeLastPos = 0; // Rust 返回的最新位置（秒）
let nativeLastPosTime = 0; // 获取该位置时的 performance.now()
// 当前播放倍速：Rust 侧位置按倍速推进，前端本地外推也必须乘上，否则歌词会越拖越慢
let playerSpeed = 1;
// 当前这首是否真的播放出过声音：用于区分「正常播完」和「加载失败」，避免加载失败也自动跳下一首
let nativePlayedThisTrack = false;
// 起播宽限期：渐进缓冲刚启动时 sink 可能短暂为空，先等一会再判定失败
let nativeLoadStartedAt = 0;
// 网易云链接失效时用新链接重试
let nativeRetrySongIdx = -1;
let nativeRetryAttempts = 0;
let curQuality = localStorage.getItem("mlbox:quality") || "standard";
let curEQPreset = localStorage.getItem("mlbox:eq_preset") || "flat";
let eqGains = normalizeEQGains(
  JSON.parse(localStorage.getItem("mlbox:eq_gains") || "null") ||
    EQ_PRESETS[curEQPreset] ||
    EQ_PRESETS.flat,
);

const FX_PRESETS = {
  flat: { highpass: 20, lowpass: 20000, drive: 0, crush: 0, space: 0, width: 100, punch: 0 },
  lofi: { highpass: 90, lowpass: 9000, drive: 18, crush: 24, space: 8, width: 90, punch: 22 },
  radio: { highpass: 320, lowpass: 3600, drive: 28, crush: 6, space: 4, width: 82, punch: 35 },
  hall: { highpass: 40, lowpass: 14000, drive: 2, crush: 0, space: 68, width: 120, punch: 8 },
  vocal: { highpass: 120, lowpass: 12000, drive: 6, crush: 0, space: 12, width: 100, punch: 42 },
  bass: { highpass: 20, lowpass: 16000, drive: 12, crush: 0, space: 6, width: 110, punch: 62 },
};
let fxEnabled = localStorage.getItem("mlbox:fx_on") === "1";
let curFxPreset = localStorage.getItem("mlbox:fx_preset") || "flat";
let fxParams = {
  highpass: 20, lowpass: 20000, drive: 0, crush: 0,
  space: 0, width: 100, punch: 0,
};
try {
  const saved = JSON.parse(localStorage.getItem("mlbox:fx_params") || "null");
  if (saved) fxParams = { ...fxParams, ...saved };
} catch (e) {}

function initAudioGraph() {
  if (audioCtx) return;
  const song = state.playlist[state.index];
  if (!song) {
    showToast("请先播放音乐");
    return;
  }
  const curTime = audio.currentTime || 0;
  const playing = !audio.paused;

  showToast("正在加载音频到均衡器…");

  const setupWithBlob = (blob) => {
    if (audio.src.startsWith("blob:")) URL.revokeObjectURL(audio.src);
    audio.src = URL.createObjectURL(blob);
    audio.addEventListener(
      "loadedmetadata",
      () => {
        if (audio.duration > curTime) audio.currentTime = curTime;
        doInitAudioGraph();
        if (playing) audio.play().catch(() => {});
      },
      { once: true },
    );
  };

  if (song.url && song.url.startsWith("netease-url:")) {
    // 网易云：先获取真实 URL，再通过 Rust 代理获取音频数据
    const id = song.url.replace("netease-url:", "");
    const cookie = getNeCookie();
    const urlPromise = cookie
      ? tauriInvoke("netease_url_with_cookie", { id, cookie })
      : tauriInvoke("netease_url", { id });
    urlPromise
      .then((realUrl) => {
        tauriInvoke("fetch_audio_data", { url: realUrl, cache_key: `ne_${id}` })
          .then((audioData) => {
            const blob = new Blob([new Uint8Array(audioData)], {
              type: "audio/mpeg",
            });
            setupWithBlob(blob);
          })
          .catch(() => showToast("音频加载失败"));
      })
      .catch(() => showToast("获取播放链接失败"));
  } else if (song.isLocal && song.localPath) {
    // 本地文件：fetch 为 blob
    const url = song.url || "";
    fetch(url)
      .then((r) => r.blob())
      .then((blob) => {
        setupWithBlob(blob);
      })
      .catch(() => showToast("音频加载失败"));
  } else {
    // 其他 URL：直接尝试
    const url = song.url || "";
    fetch(url)
      .then((r) => r.blob())
      .then((blob) => {
        setupWithBlob(blob);
      })
      .catch(() => showToast("音频加载失败"));
  }
}

function doInitAudioGraph() {
  if (audioCtx) return;
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    mediaSource = audioCtx.createMediaElementSource(audio);

    eqFilters = EQ_FREQS.map((freq, i) => {
      const f = audioCtx.createBiquadFilter();
      f.type = "peaking";
      f.frequency.value = freq;
      f.Q.value = 1.4;
      f.gain.value = 0;
      return f;
    });

    lowShelf = audioCtx.createBiquadFilter();
    lowShelf.type = "lowshelf";
    lowShelf.frequency.value = 200;
    lowShelf.gain.value = 0;

    midPeak = audioCtx.createBiquadFilter();
    midPeak.type = "peaking";
    midPeak.frequency.value = 2500;
    midPeak.Q.value = 0.8;
    midPeak.gain.value = 0;

    highShelf = audioCtx.createBiquadFilter();
    highShelf.type = "highshelf";
    highShelf.frequency.value = 5000;
    highShelf.gain.value = 0;

    dryGain = audioCtx.createGain();
    dryGain.gain.value = 1;

    spatialNode = audioCtx.createConvolver();
    spatialNode.buffer = createSpatialIR(audioCtx);

    wetGain = audioCtx.createGain();
    wetGain.gain.value = 0;

    let prev = mediaSource;

    eqFilters.forEach((f) => {
      prev.connect(f);
      prev = f;
    });
    prev.connect(lowShelf);
    lowShelf.connect(midPeak);
    midPeak.connect(highShelf);
    highShelf.connect(dryGain);
    dryGain.connect(audioCtx.destination);
    highShelf.connect(spatialNode);
    spatialNode.connect(wetGain);
    wetGain.connect(audioCtx.destination);

    eqEnabled = true;
    applyQuality(curQuality);
    if (!eqOn) {
      // EQ 关闭时所有频段归零
      eqFilters.forEach((f) => {
        f.gain.value = 0;
      });
    } else if (eqGains) {
      eqGains.forEach((g, i) => {
        if (eqFilters[i]) eqFilters[i].gain.value = g;
      });
    } else {
      applyEQPreset(curEQPreset);
    }
    updateEQValueLabels(eqGains);
  } catch (e) {
    console.warn("AudioContext init failed:", e);
  }
}

function createSpatialIR(ctx) {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * 0.03);
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2) * 0.3;
    }
  }
  return buf;
}

function applyQuality(mode) {
  const m = QUALITY_MODES[mode] || QUALITY_MODES.standard;
  curQuality = mode;
  localStorage.setItem("mlbox:quality", mode);
  $qualityBtn.textContent = m.name;
  $qualityBtn.classList.toggle("active", mode !== "standard");
  // 同步到 Rust 原生引擎
  tauriInvoke("audio_set_quality", {
    low: m.low,
    mid: m.mid,
    high: m.high,
  }).catch(() => {});
  // 也同步到 WebAudio（万一回退到 WebView2 时还能用）
  if (audioCtx) {
    const t = audioCtx.currentTime;
    lowShelf?.gain.setTargetAtTime(m.low, t, 0.05);
    midPeak?.gain.setTargetAtTime(m.mid, t, 0.05);
    highShelf?.gain.setTargetAtTime(m.high, t, 0.05);
    if (m.spatial) {
      dryGain?.gain.setTargetAtTime(0.7, t, 0.05);
      wetGain?.gain.setTargetAtTime(0.3, t, 0.05);
    } else {
      dryGain?.gain.setTargetAtTime(1, t, 0.05);
      wetGain?.gain.setTargetAtTime(0, t, 0.05);
    }
  }
}

function applyFxPreset(name, persist = true) {
  const preset = FX_PRESETS[name] || FX_PRESETS.flat;
  fxParams = { ...preset };
  curFxPreset = FX_PRESETS[name] ? name : "flat";
  fxEnabled = name !== "flat";
  if (persist) {
    localStorage.setItem("mlbox:fx_preset", curFxPreset);
    localStorage.setItem("mlbox:fx_on", fxEnabled ? "1" : "0");
    localStorage.setItem("mlbox:fx_params", JSON.stringify(fxParams));
  }
  syncFxToRust();
  syncFxControls();
}

function syncFxToRust() {
  return tauriInvoke("audio_set_effect_chain", {
    enabled: !!fxEnabled,
    highpass: Number(fxParams.highpass) || 20,
    lowpass: Number(fxParams.lowpass) || 20000,
    drive: (Number(fxParams.drive) || 0) / 100,
    crush: (Number(fxParams.crush) || 0) / 100,
    width: (Number(fxParams.width) || 100) / 100,
    space: (Number(fxParams.space) || 0) / 100,
    punch: (Number(fxParams.punch) || 0) / 100,
  }).catch(() => {});
}

function syncFxControls() {
  const map = {
    "fx-highpass": ["highpass", "Hz"],
    "fx-lowpass": ["lowpass", "Hz"],
    "fx-drive": ["drive", "%"],
    "fx-crush": ["crush", "%"],
    "fx-space": ["space", "%"],
    "fx-width": ["width", "%"],
    "fx-punch": ["punch", "%"],
  };
  for (const [id, [key, unit]] of Object.entries(map)) {
    const el = document.getElementById(id);
    const label = document.getElementById(`${id}-value`);
    if (el) el.value = fxParams[key];
    if (label) {
      const value = Number(fxParams[key]);
      label.textContent = unit === "Hz" && key === "lowpass"
        ? (value >= 1000 ? `${Math.round(value / 100) / 10} kHz` : `${value} Hz`)
        : unit === "%"
          ? `${value}%`
          : `${value} ${unit}`;
    }
  }
  const presetEl = document.getElementById("fx-preset");
  if (presetEl) presetEl.value = curFxPreset;
  const toggle = document.getElementById("fx-enabled");
  if (toggle) toggle.checked = !!fxEnabled;
  const btn = document.getElementById("eq-btn");
  if (btn) btn.classList.toggle("active", !!fxEnabled || $eqPanel?.style.display !== "none");
}

function applyEQPreset(preset) {
  const gains = normalizeEQGains(EQ_PRESETS[preset] || EQ_PRESETS.flat);
  gains.forEach((g, i) => {
    if (eqFilters[i]) eqFilters[i].gain.value = g;
  });
  curEQPreset = preset;
  localStorage.setItem("mlbox:eq_preset", preset);
  eqGains = [...gains];
  localStorage.setItem("mlbox:eq_gains", JSON.stringify(gains));
  document.querySelectorAll(".eq-range").forEach((el, i) => {
    el.value = gains[i] || 0;
  });
  document.querySelectorAll(".eq-preset").forEach((el) => {
    el.classList.toggle("active", el.dataset.preset === preset);
  });
  updateEQValueLabels(gains);
}

// ===== AI 调音：先建立独立参考曲线，再根据实时频谱与情绪调整 =====
let eqAuto = false;
let eqAutoBase = null;
let eqAutoCur = null;
let eqAutoAt = 0;

function setEqAuto(on) {
  eqAuto = on;
  localStorage.setItem("mlbox:eq_auto", on ? "1" : "0");
  // AI 调音需要实时频谱：开关变化时同步推送需求
  syncLevelsStream();
  if (on) {
    // 不继承用户当前 EQ：AI 从自己的参考曲线开始，再做频谱与情绪修正。
    eqAutoBase = normalizeEQGains([2, 2.8, 1.4, -1.2, -1.5, 0.6, 1.4, 1.8, 2.2, 1.6]);
    eqAutoCur = [...eqAutoBase];
    eqAutoAt = 0;
    if (!eqOn) {
      eqOn = true;
      $eqToggle.checked = true;
      localStorage.setItem("mlbox:eq_on", "true");
      $eqBtn.classList.add("active");
    }
    applyEqLive(eqAutoCur);
  } else {
    eqAutoBase = null;
    eqAutoCur = null;
  }
  document.querySelectorAll(".eq-preset").forEach((el) => {
    el.classList.toggle("active", el.dataset.preset === "auto" && on);
  });
}

// 只作用于运行时，不写回 localStorage，避免覆盖用户保存的曲线
function applyEqLive(gains) {
  eqGains = gains.map((g) => Math.max(-12, Math.min(12, g)));
  eqGains.forEach((g, i) => {
    if (eqFilters[i]) eqFilters[i].gain.value = g;
  });
  document.querySelectorAll(".eq-range").forEach((el, i) => {
    el.value = eqGains[i] || 0;
  });
  updateEQValueLabels(eqGains);
  tauriInvoke("audio_set_eq", { enabled: eqOn, gains: eqGains }).catch(() => {});
}

function tickAutoEQ(p) {
  if (!eqAuto || !eqAutoBase) return;
  const now = performance.now();
  if (now - eqAutoAt < 600) return;
  eqAutoAt = now;
  const spec = p.spectrum || [];
  if (spec.length < 12) return;
  const avg = (from, to) => {
    const end = Math.min(to, spec.length);
    let s = 0;
    for (let i = from; i < end; i++) s += spec[i] || 0;
    return s / Math.max(1, end - from);
  };
  const low = avg(0, 4);
  const mid = avg(10, 20);
  const high = avg(spec.length - 6, spec.length);
  const sum = low + mid + high + 1e-4;
  // >0 表示低频偏多，<0 表示高频偏多
  const tilt = (low - high) / sum;
  const level = p.level || 0;
  const globalCut = level > 0.82 ? -0.9 : 0;
  const moodDelta =
    moodMode && currentMood ? moodDeltaGains(currentMood) : null;
  const target = eqAutoBase.map((g, i) => {
    let delta;
    if (i <= 1) delta = -2.2 * tilt;
    else if (i <= 3) delta = -1.4 * tilt;
    else if (i <= 6) delta = 0.3 * tilt;
    else delta = 1.4 * tilt;
    return g + delta + globalCut + (moodDelta ? moodDelta[i] || 0 : 0);
  });
  eqAutoCur = eqAutoCur.map((g, i) => g + (target[i] - g) * 0.35);
  applyEqLive(eqAutoCur);
}

// 音质菜单
$qualityBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  initAudioGraph();
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
  $eqPanel.style.display = "none";
  $eqBtn.classList.remove("active");
  const show = $qualityMenu.style.display === "none";
  $qualityMenu.style.display = show ? "block" : "none";
  $qualityBtn.classList.toggle("active", show || curQuality !== "standard");
});

$qualityList.addEventListener("click", (e) => {
  const item = e.target.closest(".pp-item");
  if (!item) return;
  document
    .querySelectorAll("#quality-list .pp-item")
    .forEach((el) => el.classList.remove("active"));
  item.classList.add("active");
  applyQuality(item.dataset.q);
  $qualityMenu.style.display = "none";
});

// EQ 面板
$eqBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  initAudioGraph();
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
  $qualityMenu.style.display = "none";
  const show = $eqPanel.style.display === "none";
  $eqPanel.style.display = show ? "block" : "none";
  $eqBtn.classList.toggle("active", show || eqOn);
});

// EQ 开关
const $eqToggle = document.getElementById("eq-toggle");
$eqToggle.checked = eqOn;
$eqToggle.addEventListener("change", () => {
  eqOn = $eqToggle.checked;
  localStorage.setItem("mlbox:eq_on", eqOn ? "true" : "false");

  // 同步 EQ 状态到 Rust 原生引擎
  const gains = eqGains || EQ_PRESETS[curEQPreset];
  const qm = QUALITY_MODES[curQuality] || QUALITY_MODES.standard;
  tauriInvoke("audio_set_eq", { enabled: eqOn, gains: gains }).catch(() => {});
  tauriInvoke("audio_set_quality", {
    low: qm.low,
    mid: qm.mid,
    high: qm.high,
  }).catch(() => {});

  if (eqOn) {
    // 开启 EQ：初始化 Web Audio
    initAudioGraph();
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
    // 恢复增益值
    if (eqGains && eqFilters.length) {
      eqGains.forEach((g, i) => {
        if (eqFilters[i]) eqFilters[i].gain.value = g;
      });
    }
  } else {
    // 关闭 EQ：所有频段归零，并退出自适应
    if (eqAuto) setEqAuto(false);
    eqFilters.forEach((f) => {
      f.gain.value = 0;
    });
    document
      .querySelectorAll(".eq-preset")
      .forEach((el) => el.classList.remove("active"));
  }

  $eqBtn.classList.toggle("active", $eqPanel.style.display !== "none" || eqOn);
});

document.querySelectorAll(".eq-preset").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.preset === "auto") {
      // 自适应模式：实时跟随频谱微调，不需要套用固定预设
      setEqAuto(true);
      return;
    }
    if (!eqOn) {
      eqOn = true;
      $eqToggle.checked = true;
      localStorage.setItem("mlbox:eq_on", "true");
      $eqBtn.classList.add("active");
    }
    if (eqAuto) setEqAuto(false);
    document
      .querySelectorAll(".eq-preset")
      .forEach((el) => el.classList.remove("active"));
    btn.classList.add("active");
    applyEQPreset(btn.dataset.preset);
    // 同步到 Rust 原生引擎
    tauriInvoke("audio_set_eq", { enabled: eqOn, gains: eqGains }).catch(
      () => {},
    );
  });
});

document.querySelectorAll(".eq-range").forEach((el) => {
  el.addEventListener("input", () => {
    // 手动拖动滑块即退出自适应
    if (eqAuto) setEqAuto(false);
    if (!eqOn) {
      eqOn = true;
      $eqToggle.checked = true;
      localStorage.setItem("mlbox:eq_on", "true");
      $eqBtn.classList.add("active");
      initAudioGraph();
      if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
    }
    const band = parseInt(el.dataset.band);
    const val = parseFloat(el.value);
    if (eqFilters[band]) eqFilters[band].gain.value = val;
    eqGains[band] = val;
    localStorage.setItem("mlbox:eq_gains", JSON.stringify(eqGains));
    updateEQValueLabels();
    document
      .querySelectorAll(".eq-preset")
      .forEach((el) => el.classList.remove("active"));
    // 同步到 Rust 原生引擎
    tauriInvoke("audio_set_eq", { enabled: eqOn, gains: eqGains }).catch(
      () => {},
    );
  });
});

// 初始化滑块位置、数值标签与预设高亮
const initialEQPreset = detectEQPreset(eqGains);
document.querySelectorAll(".eq-range").forEach((el, i) => {
  el.value = eqGains[i] ?? 0;
});
if (localStorage.getItem("mlbox:eq_auto") === "1") {
  // 上次退出时处于自适应模式
  setEqAuto(true);
} else {
  document.querySelectorAll(".eq-preset").forEach((el) => {
    el.classList.toggle("active", el.dataset.preset === initialEQPreset);
  });
}
updateEQValueLabels(eqGains);

// 点击外部关闭
document.addEventListener("click", (e) => {
  if (!$qualityMenu.contains(e.target) && e.target !== $qualityBtn) {
    $qualityMenu.style.display = "none";
    $qualityBtn.classList.toggle("active", curQuality !== "standard");
  }
  if (
    !$eqPanel.contains(e.target) &&
    e.target !== $eqBtn &&
    !$eqBtn.contains(e.target)
  ) {
    $eqPanel.style.display = "none";
    $eqBtn.classList.toggle("active", eqOn);
  }
  if (
    $playlistPanel &&
    !$playlistPanel.contains(e.target) &&
    !$playlistBtn.contains(e.target)
  ) {
    $playlistPanel.style.display = "none";
    $playlistBtn.classList.remove("active");
  }
});

// ================= 播放列表面板 =================
const $playlistBtn = document.getElementById("playlist-btn");
const $playlistPanel = document.getElementById("playlist-panel");
const $playlistList = document.getElementById("playlist-panel-list");
const $playlistCount = document.getElementById("playlist-panel-count");
const $playlistClearBtn = document.getElementById("playlist-clear-btn");

function renderPlaylistPanel() {
  if (!$playlistPanel || !$playlistList) return;
  $playlistCount.textContent = state.playlist.length;
  $playlistList.innerHTML = "";
  if (!state.playlist.length) {
    const empty = document.createElement("div");
    empty.className = "pl-empty";
    empty.textContent = "播放列表为空，去解析或搜索歌曲吧";
    $playlistList.appendChild(empty);
    return;
  }
  state.playlist.forEach((song, i) => {
    const row = document.createElement("div");
    row.className = "pl-row" + (i === state.index ? " active" : "");

    const idx = document.createElement("span");
    idx.className = "pl-idx";
    idx.innerHTML =
      i === state.index
        ? `<svg class="icon"><use href="#ico-music"/></svg>`
        : i + 1;

    const meta = document.createElement("div");
    meta.className = "pl-meta";
    const nm = document.createElement("div");
    nm.className = "pl-name";
    nm.textContent = song.name;
    nm.title = song.name;
    const ar = document.createElement("div");
    ar.className = "pl-artist";
    ar.textContent = song.artist || "";
    meta.append(nm, ar);

    const actions = document.createElement("div");
    actions.className = "pl-actions";

    if (i !== state.index) {
      const nextBtn = document.createElement("button");
      nextBtn.className = "pl-act";
      nextBtn.title = "下一首播放";
      nextBtn.innerHTML = svgIcon("forward-step");
      nextBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        playNextFrom(i);
      });
      actions.appendChild(nextBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.className = "pl-act";
    delBtn.title = "从列表移除";
    delBtn.innerHTML = svgIcon("xmark");
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeFromPlaylist(i);
    });
    actions.appendChild(delBtn);

    row.append(idx, meta, actions);
    row.addEventListener("click", () => playSong(i));
    $playlistList.appendChild(row);
  });
}

function playNextFrom(i) {
  if (i < 0 || i >= state.playlist.length || i === state.index) return;
  const song = state.playlist.splice(i, 1)[0];
  if (i < state.index) state.index--;
  state.playlist.splice(state.index + 1, 0, song);
  renderList();
  renderPlaylistPanel();
  markActiveRow();
  tip(`《${song.name}》将在下一首播放`, "ok");
}

// 把歌曲插入为下一首播放（已在队列则移动，不在则插入）
function addPlayNext(song) {
  const norm = normalizeSong(song);
  const existIdx = state.playlist.findIndex(
    (s) => s.url === norm.url && s.name === norm.name,
  );
  if (existIdx >= 0) {
    if (existIdx === state.index) {
      tip("这首正在播放", "err");
      return;
    }
    playNextFrom(existIdx);
    return;
  }
  if (state.index < 0) {
    state.playlist.unshift(norm);
    renderList();
    if ($playlistPanel && $playlistPanel.style.display !== "none")
      renderPlaylistPanel();
    playSong(0);
    return;
  }
  state.playlist.splice(state.index + 1, 0, norm);
  renderList();
  if ($playlistPanel && $playlistPanel.style.display !== "none")
    renderPlaylistPanel();
  markActiveRow();
  tip(`《${norm.name}》将在下一首播放`, "ok");
}

function removeFromPlaylist(i) {
  if (i < 0 || i >= state.playlist.length) return;
  state.playlist.splice(i, 1);
  if (i < state.index) {
    state.index--;
  } else if (i === state.index) {
    // 移除的是当前播放歌曲：继续播放，但让"下一首"指向顺延进来的歌曲
    state.index = i - 1;
  }
  if (!state.playlist.length) stopCurrentPlayback();
  renderList();
  renderPlaylistPanel();
  markActiveRow();
  updateNoSongClass();
}

function stopCurrentPlayback() {
  stopNativePolling();
  nativeSwitching = false;
  tauriInvoke("audio_stop").catch(() => {});
  audio.pause();
  audio.removeAttribute("src");
  $playIcon.setAttribute("href", "#ico-play");
  state.index = -1;
  state.seeking = false;
  nativeDuration = 0;
  nativeLastPos = 0;
  $name.textContent = "暂无播放";
  $artist.textContent = "";
  $cover.style.backgroundImage = "none";
  $lpCover.style.backgroundImage = "none";
  $lpName.textContent = "暂无播放";
  $lpArtist.textContent = "";
  $cur.textContent = "0:00";
  $dur.textContent = "0:00";
  $seek.value = 0;
  try {
    setLyricText("");
    if (typeof lrc.pause === "function") lrc.pause();
  } catch (e) {}
  updateNoSongClass();
}

$playlistBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  $qualityMenu.style.display = "none";
  $eqPanel.style.display = "none";
  const show = $playlistPanel.style.display === "none";
  $qualityBtn.classList.remove("active");
  $eqBtn.classList.toggle("active", eqOn);
  $playlistPanel.style.display = show ? "block" : "none";
  $playlistBtn.classList.toggle("active", show);
  if (show) renderPlaylistPanel();
});

$playlistClearBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  state.playlist = [];
  stopCurrentPlayback();
  renderList();
  renderPlaylistPanel();
  tip("播放列表已清空", "ok");
});

// 恢复音质选择状态
(() => {
  const savedItem = document.querySelector(
    `#quality-list .pp-item[data-q="${curQuality}"]`,
  );
  if (savedItem) {
    document
      .querySelectorAll("#quality-list .pp-item")
      .forEach((el) => el.classList.remove("active"));
    savedItem.classList.add("active");
  }
  $qualityBtn.textContent = (
    QUALITY_MODES[curQuality] || QUALITY_MODES.standard
  ).name;
  $qualityBtn.classList.toggle("active", curQuality !== "standard");
})();

// ================= 工具函数 =================
function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m + ":" + (s < 10 ? "0" + s : s);
}

// 将 rgb 或 hex 颜色提亮，amount 0~1（0 不变，1 变白）
function lightenColor(color, amount) {
  let r, g, b;
  const rgbMatch = color.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (rgbMatch) {
    r = parseInt(rgbMatch[1]);
    g = parseInt(rgbMatch[2]);
    b = parseInt(rgbMatch[3]);
  } else {
    // hex
    let hex = color.replace("#", "");
    if (hex.length === 3)
      hex = hex
        .split("")
        .map((c) => c + c)
        .join("");
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  }
  r = Math.round(r + (255 - r) * amount);
  g = Math.round(g + (255 - g) * amount);
  b = Math.round(b + (255 - b) * amount);
  return `rgb(${r}, ${g}, ${b})`;
}

function rgbToRgba(color, alpha) {
  const rgbMatch = color.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${alpha})`;
  }
  // hex fallback
  let hex = color.replace("#", "");
  if (hex.length === 3)
    hex = hex
      .split("")
      .map((c) => c + c)
      .join("");
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// 流光扫过色：保留提取色色相，压暗并拉高饱和度。
// 直接提亮会发白，和白色暗底糊在一起看不清；深色饱和版扫过时对比更明显
function flowSweepColor(color) {
  let r, g, b;
  const rgbMatch = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgbMatch) {
    r = parseInt(rgbMatch[1]);
    g = parseInt(rgbMatch[2]);
    b = parseInt(rgbMatch[3]);
  } else {
    let hex = String(color).replace("#", "");
    if (hex.length === 3)
      hex = hex
        .split("")
        .map((c) => c + c)
        .join("");
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  }
  const rr = r / 255,
    gg = g / 255,
    bb = b / 255;
  const max = Math.max(rr, gg, bb),
    min = Math.min(rr, gg, bb);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0,
    s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  // 深色 + 高饱和：亮度压到 0.42~0.55，避免亮到发白
  const s2 = Math.max(s, 0.85);
  const l2 = Math.min(Math.max(l, 0.42), 0.55);
  const C = (1 - Math.abs(2 * l2 - 1)) * s2;
  const X = C * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l2 - C / 2;
  let r2 = 0,
    g2 = 0,
    b2 = 0;
  if (h < 60) {
    r2 = C;
    g2 = X;
  } else if (h < 120) {
    r2 = X;
    g2 = C;
  } else if (h < 180) {
    g2 = C;
    b2 = X;
  } else if (h < 240) {
    g2 = X;
    b2 = C;
  } else if (h < 300) {
    r2 = X;
    b2 = C;
  } else {
    r2 = C;
    b2 = X;
  }
  return `rgb(${Math.round((r2 + m) * 255)}, ${Math.round((g2 + m) * 255)}, ${Math.round((b2 + m) * 255)})`;
}

function setRangeFill(el) {
  const pct = ((el.value - el.min) / (el.max - el.min)) * 100;
  const warm = document.body.classList.contains("film-theme");
  const poster = document.body.classList.contains("poster-theme");
  const fill = warm ? "#ffcf8b" : poster ? "#d9c7a4" : "#fff";
  el.style.background = `linear-gradient(to right, ${fill} ${pct}%, #2d2d2d50 ${pct}%)`;
}

function tip(msg, type) {
  $tip.textContent = msg || "";
  $tip.className = type || "";
}

// ===== Toast 自动消失弹窗 =====
const $toast = document.getElementById("toast");
let toastTimer = null;
let toastSticky = false;

function showToast(msg, type = "", duration = 3000) {
  if (!$toast) return;
  toastSticky = false;
  $toast.textContent = msg;
  $toast.className = "toast " + type;
  $toast.setAttribute("aria-hidden", "false");
  // 强制重排以触发动画
  void $toast.offsetWidth;
  $toast.classList.add("show");

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $toast.classList.remove("show");
    $toast.setAttribute("aria-hidden", "true");
  }, duration);
}

// 常驻小弹窗：用于「生成中」这类需要自己收尾的进度提示
function showToastSticky(msg, type = "") {
  if (!$toast) return;
  toastSticky = true;
  $toast.textContent = msg;
  $toast.className = "toast " + type;
  $toast.setAttribute("aria-hidden", "false");
  void $toast.offsetWidth;
  $toast.classList.add("show");
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

function hideToast() {
  toastSticky = false;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  $toast?.classList.remove("show");
  $toast?.setAttribute("aria-hidden", "true");
}

// 高频写（最近播放、播放统计等）先进内存，防抖落盘，避免同步 localStorage 写阻塞主线程。
// 缓存里存的是序列化后的字符串，读时仍然 JSON.parse，保证调用方每次拿到新对象。
const jsonWriteCache = new Map(); // key -> { text, dirty }
let jsonWriteTimer = 0;

function flushJSONWrites() {
  if (jsonWriteTimer) {
    clearTimeout(jsonWriteTimer);
    jsonWriteTimer = 0;
  }
  for (const [key, entry] of jsonWriteCache) {
    if (!entry.dirty) continue;
    try {
      localStorage.setItem(key, entry.text);
    } catch (e) {}
    jsonWriteCache.delete(key);
  }
}

function scheduleJSONFlush() {
  if (jsonWriteTimer) return;
  jsonWriteTimer = setTimeout(flushJSONWrites, 300);
}

window.addEventListener("pagehide", flushJSONWrites);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushJSONWrites();
});

function readJSON(key, fallback) {
  const pending = jsonWriteCache.get(key);
  if (pending && pending.dirty) {
    try {
      return JSON.parse(pending.text);
    } catch (e) {}
  }
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch (e) {
    localStorage.removeItem(key);
    jsonWriteCache.delete(key);
    return fallback;
  }
}

function writeJSON(key, value) {
  jsonWriteCache.set(key, { text: JSON.stringify(value), dirty: true });
  scheduleJSONFlush();
}

// 非首屏必需的初始化放到空闲时执行，缩短启动后的主线程占用
function runWhenIdle(fn, timeout = 1500) {
  if ("requestIdleCallback" in window) {
    requestIdleCallback(() => fn(), { timeout });
  } else {
    setTimeout(fn, 200);
  }
}

function songKey(song) {
  return [
    song?.name || "",
    song?.artist || "",
    song?.url || song?.lrc || song?.pic || "",
  ].join("|");
}

// 两份队列是否同一歌单（顺序和歌曲都一致）——用于判断「回到正在播放的歌单」
function isSameQueue(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (songKey(a[i]) !== songKey(b[i])) return false;
  }
  return true;
}

function normalizeSong(song) {
  return {
    name: song?.name || "未知歌曲",
    artist: song?.artist || "",
    album: song?.album || "",
    year: Number(song?.year) || 0,
    track: Number(song?.track) || 0,
    url: song?.url || "",
    pic: song?.pic || "",
    lrc: song?.lrc || "",
    duration: song?.duration || 0,
    source: song?.source || "",
    provider: song?.provider || "",
    isLocal: song?.isLocal || false,
    localPath: song?.localPath || "",
    localLrcText: song?.localLrcText || "",
  };
}

// 音源标识：wyy / kg，用于卡片角标
function songSource(song) {
  if (!song) return "";
  const url = song.url || "";
  const lrc = song.lrc || "";
  if (
    song.source === "qishui" ||
    url.startsWith("qishui-url:") ||
    lrc.startsWith("qishui-lrc:")
  ) {
    return "qishui";
  }
  if (
    song.source === "kg" ||
    url.startsWith("kugou-url:") ||
    lrc.startsWith("kugou-lrc:")
  ) {
    return "kg";
  }
  if (
    song.source === "wyy" ||
    url.startsWith("netease-url:") ||
    lrc.startsWith("netease-lrc:")
  ) {
    return "wyy";
  }
  return "";
}

// 只有插件音源（如 kg）才打角标；网易云是内置音源，不打标
function sourceBadge(source) {
  if (!source || source === "wyy") return null;
  const badge = document.createElement("span");
  badge.className = `src-badge src-${source}`;
  badge.textContent = source;
  return badge;
}

// 统一封面地址：酷狗用 {size} 占位，网易云用 ?param=
function coverUrl(url, size) {
  return mosaicPicUrl(url, size);
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// ================= 加载（含缓存） =================
function parseAndLoad(type, id, force, useCookie, autoPlay) {
  state.curType = type;
  state.curId = id;

  if (type === "song") {
    fetchSongs(
      "song",
      id,
      (songs) => {
        applyPlaylist(songs, songs[0] ? songs[0].name : "单曲", autoPlay);
        tip(`解析成功：${songs[0] ? songs[0].name : ""}`, "ok");
      },
      useCookie,
    );
    return;
  }

  if (!force) {
    const cached = readJSON(listKey(type, id), null);
    if (cached && cached.length) {
      applyPlaylist(cached, makeTitle(cached), autoPlay);
      addHistory(type, id, cached);
      tip(`已从本地缓存加载 ${cached.length} 首（未请求接口）`, "ok");
      return;
    }
  }

  fetchSongs(
    type,
    id,
    (songs) => {
      localStorage.setItem(listKey(type, id), JSON.stringify(songs));
      addHistory(type, id, songs);
      applyPlaylist(songs, makeTitle(songs), autoPlay);
      tip(`解析成功，共 ${songs.length} 首，已缓存到本地`, "ok");
    },
    useCookie,
  );
}

function fetchSongs(type, id, onOk, useCookie) {
  const params = { type, id: String(id) };
  if (useCookie) {
    params.cookie = getNeCookie();
  }
  tauriInvoke("netease_api", params)
    .then((txt) => {
      let data;
      try {
        data = JSON.parse(txt);
      } catch (e) {
        tip("解析失败：返回数据格式异常", "err");
        return;
      }
      if (!Array.isArray(data) || !data.length) {
        tip("接口没返回歌曲，可能链接失效或无版权", "err");
        return;
      }
      const songs = data.map((s) => ({
        name: s.name,
        artist: s.artist,
        url: s.url,
        pic: s.pic,
        lrc: s.lrc,
        dt: s.dt,
      }));
      onOk(songs);
    })
    .catch((err) => {
      tip(`解析失败：${err}`, "err");
    });
}

function makeTitle(songs) {
  if (!songs.length) return "歌单";
  return songs.length > 1
    ? `${songs[0].name} 等 ${songs.length} 首`
    : songs[0].name;
}

// ================= 列表渲染 =================
function updateNoSongClass() {
  if (state.index >= 0 && state.playlist[state.index]) {
    document.body.classList.remove("no-song");
  } else {
    document.body.classList.add("no-song");
  }
}

function applyPlaylist(songs, title, autoPlay) {
  // 回到正在播放的这个歌单（如历史记录/首页再次点开）：保留当前歌曲与进度，
  // 只刷新列表，不从第一首重新播放
  const sameQueue =
    autoPlay !== false &&
    state.index >= 0 &&
    !!state.playlist[state.index] &&
    isSameQueue(songs, state.playlist);
  state.playlist = songs;
  if (!sameQueue) {
    state.index = -1;
    updateNoSongClass();
  }
  $title.textContent = title || "播放列表";
  $count.textContent = `${songs.length} 首`;
  renderList();
  if (sameQueue) return;
  if (songs.length && autoPlay !== false) playSong(0);
}

function renderList() {
  cancelWallCenter($list.querySelector(".poster-wall"));
  cancelWallCenter($list.querySelector(".film-wall"));
  $list.querySelector(".poster-wall")?._coverObserver?.disconnect();
  $list.querySelector(".film-wall")?._coverObserver?.disconnect();
  $list.querySelector(".film-wall")?._releaseObserver?.disconnect();
  $list.querySelector(".constellation-wall")?._coverObserver?.disconnect();
  destroySongView($list);
  $list.innerHTML = "";
  if (!state.playlist.length) {
    $list.style.display = "none";
    $empty.style.display = "flex";
    return;
  }
  $empty.style.display = "none";
  if (document.body.classList.contains("mosaic-mode")) {
    $list.style.display = "block";
    // 页面隐藏时布局尺寸为 0，先不排布，进入播放页时会补渲染
    if (!$list.closest(".page.active")) return;
    const wallStyle = getWallStyle();
    const layout = getWallThemeLayout(wallStyle);
    if (layout === "poster") renderPosterWall();
    else if (layout === "film") renderFilmWall();
    else if (layout === "constellation") renderConstellationWall();
    else if (layout === "shelf") renderShelfWall();
    else renderMosaicWall();
  } else {
    $list.style.display = "flex";
    renderSongRows($list, state.playlist, {
      onPlay: (i) => playSong(i),
      markIndex: true,
    });
  }
  if ($playlistPanel && $playlistPanel.style.display !== "none") {
    renderPlaylistPanel();
  }
}

function renderSearchResults() {
  if (!searchResults.length) {
    destroySongView($searchList);
    $searchList.innerHTML = "";
    refreshSearchView();
    return;
  }
  renderSongRows($searchList, searchResults, {
    onPlay: (i) => playSongFromList(searchResults, i),
  });
  refreshSearchView();
}

// 搜索页标签内容互斥展示，计数/空状态按当前标签计算
function refreshSearchView() {
  const showSongs = searchKind === "song";
  const showPlaylists = searchKind === "playlist";
  const showMvs = searchKind === "mv";
  const showBilis = searchKind === "bili";

  $searchList.style.display = showSongs && searchResults.length ? "flex" : "none";
  $searchPlaylistList.style.display =
    showPlaylists && searchPlaylists.length ? "grid" : "none";
  $searchMvList.style.display = showMvs && searchMvs.length ? "grid" : "none";
  if ($searchBiliList) {
    $searchBiliList.style.display =
      showBilis && searchBilis.length ? "grid" : "none";
  }

  const counts = {
    song: searchResults.length,
    playlist: searchPlaylists.length,
    mv: searchMvs.length,
    bili: searchBilis.length,
  };
  const loadingMap = {
    song: searchLoading,
    playlist: searchPlaylistLoading,
    mv: searchMvLoading,
    bili: searchBiliLoading,
  };

  $searchCount.textContent =
    searchKind === "song"
      ? `${counts.song} 首`
      : searchKind === "playlist"
        ? `${counts.playlist} 个歌单`
        : searchKind === "mv"
          ? `${counts.mv} 个 MV`
          : `${counts.bili} 个视频`;

  if (counts[searchKind] > 0) {
    $searchEmpty.style.display = "none";
    return;
  }

  $searchEmpty.style.display = "flex";
  const emptyText = $searchEmpty.querySelector("p");
  if (!searchKeyword) {
    emptyText.textContent = "输入关键词搜索歌曲";
  } else if (searchErr[searchKind]) {
    emptyText.textContent = searchErr[searchKind];
  } else if (loadingMap[searchKind]) {
    emptyText.textContent = "搜索中...";
  } else if (searchKind === "song") {
    emptyText.textContent = "没有找到相关歌曲";
  } else if (searchKind === "playlist") {
    emptyText.textContent = "没有找到相关歌单";
  } else if (searchKind === "mv") {
    emptyText.textContent = "没有找到相关 MV";
  } else {
    emptyText.textContent = "没有找到相关视频";
  }
}

// MV 时长：接口给的是毫秒，兜底兼容秒
function fmtMvDuration(duration) {
  const d = Number(duration) || 0;
  return fmtTime(d > 1000 ? Math.round(d / 1000) : d);
}

function renderSearchPlaylists() {
  $searchPlaylistList.innerHTML = "";
  searchPlaylists.forEach((item) => {
    const card = document.createElement("div");
    card.className = "search-card";
    card.title = item.name;

    const cover = document.createElement("div");
    cover.className = "search-card-cover";
    const pic = mosaicPicUrl(item.cover, 240);
    if (pic) cover.style.backgroundImage = `url('${pic}')`;

    const info = document.createElement("div");
    info.className = "search-card-info";
    const name = document.createElement("div");
    name.className = "search-card-name";
    name.textContent = item.name;
    const sub = document.createElement("div");
    sub.className = "search-card-sub";
    sub.textContent = `${item.trackCount || 0} 首${
      item.creator ? ` · ${item.creator}` : ""
    }`;
    info.append(name, sub);
    card.append(cover, info);

    card.addEventListener("click", () => {
      showPage("wall");
      parseAndLoad("playlist", String(item.id), false);
    });
    $searchPlaylistList.appendChild(card);
  });
}

function renderSearchMvs() {
  $searchMvList.innerHTML = "";
  searchMvs.forEach((item) => {
    const card = document.createElement("div");
    card.className = "search-card mv";
    card.title = item.name;

    const cover = document.createElement("div");
    cover.className = "search-card-cover";
    const pic = mosaicPicUrl(item.cover, 320);
    if (pic) cover.style.backgroundImage = `url('${pic}')`;

    if (item.duration) {
      const badge = document.createElement("span");
      badge.className = "search-card-badge";
      badge.textContent = fmtMvDuration(item.duration);
      cover.appendChild(badge);
    }

    const info = document.createElement("div");
    info.className = "search-card-info";
    const name = document.createElement("div");
    name.className = "search-card-name";
    name.textContent = item.name;
    const sub = document.createElement("div");
    sub.className = "search-card-sub";
    sub.textContent = item.artist || "未知歌手";
    info.append(name, sub);
    card.append(cover, info);

    card.addEventListener("click", () => {
      openMvPage({
        id: item.id,
        name: item.name,
        artist: item.artist,
        cover: item.cover,
      });
    });
    $searchMvList.appendChild(card);
  });
}

function destroySongView(container) {
  if (container && container._songView) {
    container._songView.destroy();
    container._songView = null;
  }
}

function createSongRow(song, i, songs, container, options, isBatchMode, activeIndex) {
  const row = document.createElement("div");
  row.className = "song";
  row.dataset.i = i;
  row.dataset.key = songKey(song);
  row.style.position = "absolute";
  row.style.left = "0";
  row.style.right = "0";
  if (i === activeIndex) row.classList.add("active");
  if (isBatchMode && batchState.selectedIndices.has(i)) {
    row.classList.add("selected");
  }

  const check = document.createElement("span");
  check.className = "song-check";
  check.innerHTML = `<svg class="icon"><use href="${isBatchMode && batchState.selectedIndices.has(i) ? "#ico-square-check" : "#ico-square"}"/></svg>`;
  check.addEventListener("click", (e) => {
    e.stopPropagation();
    if (isBatchMode) {
      toggleSongSelect(i);
    }
  });

  const idx = document.createElement("span");
  idx.className = "idx";
  idx.textContent = i + 1;

  const cover = document.createElement("span");
  cover.className = "s-cover";
  const coverSrc = mosaicPicUrl(song.pic, 80);
  const coverImg = document.createElement("img");
  coverImg.loading = "lazy";
  coverImg.decoding = "async";
  coverImg.alt = "";
  if (coverSrc) coverImg.src = coverSrc;
  cover.appendChild(coverImg);
  const badge = sourceBadge(songSource(song));
  if (badge) cover.appendChild(badge);

  const nm = document.createElement("span");
  nm.className = "s-name";
  nm.textContent = song.name;

  const ar = document.createElement("span");
  ar.className = "s-artist";
  ar.textContent = song.artist;
  const metaBits = [song.artist, song.album, song.year].filter(Boolean);
  if (metaBits.length > 1) ar.title = metaBits.join(" · ");

  const actions = document.createElement("span");
  actions.className = "s-actions";

  const pl = document.createElement("button");
  pl.className = "song-action";
  pl.title = "播放";
  pl.innerHTML = svgIcon("play");

  if (!song.isLocal) {
    const likeBtn = document.createElement("button");
    likeBtn.className = `song-action like ${isLiked(song) ? "active" : ""}`;
    likeBtn.title = isLiked(song) ? "取消喜欢" : "添加到我喜欢的音乐";
    likeBtn.innerHTML = svgIcon("heart");
    likeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLike(song);
    });

    const collectBtn = document.createElement("button");
    collectBtn.className = "song-action collect";
    collectBtn.title = "加入当前收藏歌单";
    collectBtn.innerHTML = svgIcon("folder-plus");
    collectBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      addSongToSelectedCollection(song);
    });

    const dlBtn = document.createElement("button");
    dlBtn.className = "song-action download";
    dlBtn.title = "下载";
    dlBtn.innerHTML = svgIcon("download");
    dlBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      downloadMusic(song);
    });

    actions.append(likeBtn, collectBtn);
    if (DOWNLOAD_ENABLED) actions.append(dlBtn);
    actions.append(pl);
  } else {
    actions.append(pl);
  }

  row.append(check, idx, cover, nm, ar, actions);
  row.addEventListener("click", () => {
    if (isBatchMode) {
      toggleSongSelect(i);
      return;
    }
    if (options.onPlay) options.onPlay(i);
    else playSongFromList(songs, i);
  });
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(e.clientX, e.clientY, song, i, songs, options, container);
  });
  return row;
}

function renderSongRows(container, songs, options = {}) {
  destroySongView(container);
  container.innerHTML = "";
  if (!songs.length) return;

  const isBatchMode = container.classList.contains("batch-mode");
  const activeIndex = options.markIndex ? state.index : -1;
  const layer = document.createElement("div");
  layer.className = "song-list-layer";
  layer.style.position = "relative";
  layer.style.width = "100%";
  layer.style.flex = "0 0 auto";
  container.appendChild(layer);

  const rows = new Map();
  let rowHeight = 58;
  let gap = 0;
  let step = 61;
  let active = activeIndex;
  let frame = 0;
  let observer = null;
  let destroyed = false;
  let lastWidth = 0;
  let lastHeight = 0;
  const overscan = 8;

  const readGap = () => {
    const style = getComputedStyle(container);
    return parseFloat(style.rowGap) || parseFloat(style.gap) || 0;
  };

  const measure = () => {
    if (destroyed) return;
    let sample = rows.values().next().value;
    const temporary = !sample;
    if (!sample) {
      sample = createSongRow(
        normalizeSong(songs[0]),
        0,
        songs,
        container,
        options,
        isBatchMode,
        active,
      );
      layer.appendChild(sample);
    }
    rowHeight = sample.offsetHeight || 58;
    gap = readGap();
    step = Math.max(1, rowHeight + gap);
    if (temporary) sample.remove();
    layer.style.height = `${Math.max(0, songs.length * step - gap)}px`;
    for (const [i, row] of rows) {
      row.style.top = `${i * step}px`;
    }
  };

  const renderWindow = () => {
    if (destroyed) return;
    const viewport = container.clientHeight || 420;
    const top = container.scrollTop;
    const start = Math.max(0, Math.floor(top / step) - overscan);
    const end = Math.min(
      songs.length,
      Math.ceil((top + viewport) / step) + overscan,
    );

    for (const [i, row] of rows) {
      if (i < start || i >= end) {
        row.remove();
        rows.delete(i);
      }
    }

    for (let i = start; i < end; i++) {
      let row = rows.get(i);
      if (!row) {
        row = createSongRow(
          normalizeSong(songs[i]),
          i,
          songs,
          container,
          options,
          isBatchMode,
          active,
        );
        row.style.top = `${i * step}px`;
        rows.set(i, row);
        layer.appendChild(row);
      }
    }
  };

  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderWindow();
    });
  };

  const onScroll = () => {
    schedule();
  };

  const reveal = (index) => {
    if (index < 0 || destroyed || !container.clientHeight) return;
    const top = index * step;
    const bottom = top + rowHeight;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    if (top < viewTop) {
      container.scrollTop = top;
    } else if (bottom > viewBottom) {
      container.scrollTop = bottom - container.clientHeight;
    }
  };

  const view = {
    setActive(index) {
      active = index;
      for (const [i, row] of rows) {
        row.classList.toggle("active", i === active);
      }
    },
    reveal,
    destroy() {
      destroyed = true;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      container.removeEventListener("scroll", onScroll);
      if (layer.parentNode) layer.remove();
      rows.clear();
      if (container._songView === view) container._songView = null;
    },
  };

  container.addEventListener("scroll", onScroll, { passive: true });
  container._songView = view;

  measure();
  lastWidth = container.clientWidth;
  lastHeight = container.clientHeight;
  renderWindow();

  observer = new ResizeObserver(() => {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    measure();
    renderWindow();
  });
  observer.observe(container);
}

// ================= 音乐墙（块模板墙） =================
// 卡片对应的歌是否就是当前播放的（按歌曲标识比对，兼容多面墙/不同列表）
function isCurrentTile(tile) {
  if (!tile || state.index < 0) return false;
  const cur = state.playlist[state.index];
  return !!cur && tile.dataset.key === songKey(cur);
}

// 同步放大卡片上播放/暂停按钮的图标
function syncMtPlayIcon(tile) {
  const use = tile.querySelector(".mt-play use");
  if (!use) return;
  use.setAttribute(
    "href",
    isCurrentTile(tile) && isPlaybackPlaying() ? "#ico-pause" : "#ico-play",
  );
}

// 同步音乐墙卡片（放大卡片）的播放状态
function syncMosaicPlayIcon() {
  // 优先用当前记录的放大卡片：querySelector 可能命中隐藏墙里的旧卡片
  const tile =
    mosaicExpandedTile && mosaicExpandedTile.isConnected
      ? mosaicExpandedTile
      : document.querySelector(".mosaic-tile.expanded");
  if (tile) syncMtPlayIcon(tile);
}

function mosaicSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000000) / 1000000;
}

// ================= 音乐墙布局：球形歌曲云 =================
const MOSAIC_CELL = 90;
const MOSAIC_GAP = 0;
const MOSAIC_EXPAND = 340;
// 大歌单分批渲染：每帧最多创建多少张墙卡片，避免一次性上千个 DOM 节点卡住主线程
const WALL_RENDER_CHUNK = 80;
const WALL_STYLE_KEY = "mlbox:wall_style";

function getWallStyle() {
  const value = localStorage.getItem(WALL_STYLE_KEY);
  if (value === "lattice") {
    localStorage.setItem(WALL_STYLE_KEY, "film");
    return "film";
  }
  return value || "mosaic";
}

function refreshRangeFills() {
  if ($seek) setRangeFill($seek);
  if ($volume) setRangeFill($volume);
}

// 网易云封面支持 ?param=WyH 按尺寸取图
function mosaicPicUrl(url, size) {
  if (!url) return "";
  // 酷狗封面：imge.kugou.com/stdmusic/{size}/xxx.jpg
  if (url.includes("{size}")) {
    return url.replace(/\{size\}/g, String(size));
  }
  if (!/music\.126\.net/i.test(url)) return url;
  const token = `param=${size}y${size}`;
  if (/[?&]param=[^&]*/i.test(url)) {
    return url.replace(/([?&])param=[^&]*/i, `$1${token}`);
  }
  return `${url}${url.includes("?") ? "&" : "?"}${token}`;
}

// 当前视口在墙上的位置（负值平移量）与目标位置（鼠标驱动）
// 墙面之间各自独立保存位置，切换页面互不影响
let mosaicParallaxLocked = false; // 放大某张卡片时暂停视差，再次点击收起后恢复

// 当前可见页面中的那面墙（首页歌单 / 我喜欢的音乐各有一面）
function getActiveWall() {
  return document.querySelector(".page.active .mosaic-wall");
}

function wallView(wall) {
  return wall._view || (wall._view = { x: 0, y: 0 });
}

function wallTarget(wall) {
  return wall._target || (wall._target = { x: 0, y: 0 });
}

// 墙体尺寸在构建时已按窗口宽度生成，相机缩放保持 1:1
function mosaicWallScale() {
  return 1;
}

// 初始把墙居中显示（鼠标位置不一定在窗口中心）
function mosaicCenterView(wall) {
  if (!wall) return;
  const view = wallView(wall);
  const target = wallTarget(wall);
  const maxX = Math.max(0, wall.offsetWidth - window.innerWidth);
  const maxY = Math.max(0, wall.offsetHeight - window.innerHeight);
  view.x = target.x = -maxX / 2;
  view.y = target.y = -maxY / 2;
  wall.style.transform = `translate3d(${view.x.toFixed(1)}px, ${view.y.toFixed(1)}px, 0)`;
}

// ================= 封面后台预载 =================
// 关键：先用 Image 在后台把图片解码好，加载完成后再设置 backgroundImage + 触发淡入，
// 避免鼠标平移时同步触发解码/重绘造成掉帧
const MOSAIC_PRELOAD_MARGIN = 320; // 视口外预载范围
const MOSAIC_RELEASE_MARGIN = 2200; // 离开多远才释放
const MOSAIC_MAX_PARALLEL = 6; // 同时预载数量

let mosaicLoadQueue = [];
let mosaicLoadingCount = 0;
let mosaicPumpScheduled = false;
let mosaicRevealSeq = 0;

function enqueueMosaicTile(tile) {
  if (!tile.dataset.pic) {
    // 没有封面：直接显示冷色占位
    tile.dataset.state = "done";
    tile.classList.add("is-loaded");
    return;
  }
  tile.dataset.state = "queued";
  mosaicLoadQueue.push(tile);
}

function loadMosaicTile(tile) {
  const url = tile.dataset.pic;
  const img = new Image();
  img.decoding = "async";
  const finish = (ok) => {
    mosaicLoadingCount--;
    if (tile.isConnected && tile.dataset.state === "queued") {
      const src =
        ok && tile.classList.contains("expanded") && tile.dataset.picHd
          ? tile.dataset.picHd
          : url;
      if (ok) tile.style.backgroundImage = `url("${src}")`;
      tile.dataset.state = "done";
      // 入场波浪延迟：从左上角按对角线距离错开；无则退化为逐张错开淡入
      const enter = tile.dataset.enter;
      tile.style.setProperty(
        "--d",
        enter !== undefined
          ? `${enter}ms`
          : `${Math.min((mosaicRevealSeq++ % 10) * 24, 240)}ms`,
      );
      // 加载失败也要显示占位底色，否则卡片会一直透明“消失”
      tile.classList.add("is-loaded");
    }
    pumpMosaicQueue();
  };
  img.onload = () => finish(true);
  img.onerror = () => finish(false);
  img.src = url;
}

function pumpMosaicQueue() {
  if (mosaicPumpScheduled) return;
  mosaicPumpScheduled = true;
  setTimeout(() => {
    mosaicPumpScheduled = false;
    while (mosaicLoadingCount < MOSAIC_MAX_PARALLEL && mosaicLoadQueue.length) {
      const tile = mosaicLoadQueue.shift();
      if (!tile.isConnected || tile.dataset.state !== "queued") continue;
      mosaicLoadingCount++;
      loadMosaicTile(tile);
    }
  }, 16);
}

// 视口附近的卡片才排队预载；远离的释放背景，避免内存与解码压力
// 相机变换为 screen = world * scale + view，剔除时用世界坐标（视口反推）
function updateMosaicVisible() {
  const wall = getActiveWall();
  if (!wall) return;
  const tiles = wall._tiles;
  if (!tiles || !tiles.length) return;
  const view = wallView(wall);
  const vx = -view.x - MOSAIC_PRELOAD_MARGIN;
  const vy = -view.y - MOSAIC_PRELOAD_MARGIN;
  const vr = -view.x + window.innerWidth + MOSAIC_PRELOAD_MARGIN;
  const vb = -view.y + window.innerHeight + MOSAIC_PRELOAD_MARGIN;
  // 几何信息在构建时缓存在 wall._tiles，避免每帧 querySelectorAll + dataset 解析
  for (let i = 0; i < tiles.length; i++) {
    const it = tiles[i];
    const tile = it.el;
    const visible = it.x + it.w > vx && it.x < vr && it.y + it.h > vy && it.y < vb;
    if (visible) {
      if (!tile.dataset.state) enqueueMosaicTile(tile);
    } else if (
      tile.dataset.state === "done" &&
      !tile.classList.contains("expanded") &&
      (it.x + it.w < vx - MOSAIC_RELEASE_MARGIN ||
        it.x > vr + MOSAIC_RELEASE_MARGIN ||
        it.y + it.h < vy - MOSAIC_RELEASE_MARGIN ||
        it.y > vb + MOSAIC_RELEASE_MARGIN)
    ) {
      delete tile.dataset.state;
      tile.classList.remove("is-loaded");
      tile.style.backgroundImage = "";
    }
  }
  pumpMosaicQueue();
}

// 放大态共享控制面板：全场只创建一次，展开时挂到对应卡片上。
// 避免为每首歌创建按钮/音量滑杆（几百个表单控件会拖慢首次渲染与布局）
let mosaicPanel = null;
let mosaicExpandedTile = null;
let mosaicRestoreLock = false; // 自动恢复期间避免与手动点击互相触发
let mosaicWordRafId = null; // 音乐墙迷你歌词逐字高亮 rAF
let currentKlyricLines = null; // 网易云卡拉 OK 词级时间戳：[{time, words:[{t, text}]}]
// 官方逐字歌词的备份：切到「自己生成」后被生成结果替换，生成失败时回退用
let officialKlyricLines = null;
let currentTranslationMap = new Map(); // 翻译歌词 time -> text
let currentBackgroundMap = new Map(); // 背景和声 time -> text
let currentRomanMap = new Map(); // 罗马音 time -> text
let currentTtmlText = ""; // 原始 TTML 文本（用于导出）

function getMosaicPanel() {
  if (mosaicPanel) return mosaicPanel;
  const info = document.createElement("div");
  info.className = "mt-info";

  // 歌词滚动区（绝对定位在卡片上半部分，与底部 name/artist/ctrl 互不干扰）
  const lyrics = document.createElement("div");
  lyrics.className = "mt-lyrics";
  const lyricsTrack = document.createElement("div");
  lyricsTrack.className = "mt-lyrics-track";
  lyrics.appendChild(lyricsTrack);

  const name = document.createElement("div");
  name.className = "mt-name";
  const artist = document.createElement("div");
  artist.className = "mt-artist";
  const ctrl = document.createElement("div");
  ctrl.className = "mt-ctrl";

  const prevBtn = document.createElement("button");
  prevBtn.title = "上一首";
  prevBtn.innerHTML = svgIcon("backward-step");
  prevBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("prev").click();
  });

  const playBtn = document.createElement("button");
  playBtn.className = "mt-play";
  playBtn.title = "播放/暂停";
  playBtn.innerHTML = svgIcon("play");
  playBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const tile = info.closest(".mosaic-tile");
    if (!tile) return;
    const idx = Number(tile.dataset.i);
    const wall = tile.closest(".mosaic-wall");
    if (isCurrentTile(tile)) $play.click();
    else if (wall && wall._play) wall._play(idx);
    else playSong(idx);
  });

  const nextBtn = document.createElement("button");
  nextBtn.title = "下一首";
  nextBtn.innerHTML = svgIcon("forward-step");
  nextBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("next").click();
  });

  const lyricBtn = document.createElement("button");
  lyricBtn.className = "mt-lyric";
  lyricBtn.title = "歌词页";
  lyricBtn.textContent = "词";
  lyricBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    $lyricToggle.click();
  });

  const likeBtn = document.createElement("button");
  likeBtn.className = "mt-like";
  likeBtn.innerHTML = svgIcon("heart-regular");
  likeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const tile = info.closest(".mosaic-tile");
    if (!tile) return;
    const song = tile._song || state.playlist[Number(tile.dataset.i)];
    if (!song) return;
    toggleLike(song);
    updateMosaicLikeBtn(likeBtn, song);
  });

  const volWrap = document.createElement("div");
  volWrap.className = "m-vol";
  const volInput = document.createElement("input");
  volInput.type = "range";
  volInput.min = "0";
  volInput.max = "100";
  volInput.title = "音量";
  volInput.addEventListener("input", () => {
    $volume.value = volInput.value;
    $volume.dispatchEvent(new Event("input")); // 复用主音量逻辑（含原生引擎同步）
  });
  volInput.addEventListener("click", (e) => e.stopPropagation());
  volWrap.appendChild(volInput);

  ctrl.append(prevBtn, playBtn, nextBtn, lyricBtn, likeBtn, volWrap);
  info.append(lyrics, name, artist, ctrl);
  info._name = name;
  info._artist = artist;
  info._vol = volInput;
  info._like = likeBtn;
  info._lyricsTrack = lyricsTrack;
  mosaicPanel = info;
  return info;
}

// 同步放大卡片上"喜欢"按钮的图标与状态
function updateMosaicLikeBtn(btn, song) {
  if (!btn || !song) return;
  const liked = isLiked(song);
  const use = btn.querySelector("use");
  if (use)
    use.setAttribute("href", liked ? "#ico-heart" : "#ico-heart-regular");
  btn.classList.toggle("active", liked);
  btn.title = liked ? "取消喜欢" : "添加到我喜欢的音乐";
}

// 放大卡片内的迷你歌词：渲染 line 上下各 BUFFER 行的窗口，
// active 行在窗口内的位置随播放变化 → translateY 变化 → 平滑滚动。
// 用 absolute 定位 + translateY 手动对齐到容器视觉中心，配合 transition 平滑滚动。
function updateMosaicLyric(line) {
  if (!mosaicPanel || !mosaicPanel._lyricsTrack) return;
  const track = mosaicPanel._lyricsTrack;
  const container = track.parentNode;
  if (
    !document.body.classList.contains("mosaic-mode") ||
    !mosaicExpandedTile
  ) {
    track.innerHTML = "";
    track.style.transform = "";
    track.style.transition = "";
    container.classList.add("empty");
    return;
  }
  if (!allLyricLines.length || line < 0 || line >= allLyricLines.length) {
    track.innerHTML = "";
    track.style.transform = "";
    track.style.transition = "";
    container.classList.add("empty");
    return;
  }
  container.classList.remove("empty");

  // 用较大的窗口（上下各 BUFFER 行），active 行在窗口内的位置会随播放变化，
  // 这样 translateY 才会变化 → 产生滚动效果。接近边界时才重建。
  const BUFFER = 12;
  const EDGE = 4; // 距边界多少行时重建窗口
  const total = allLyricLines.length;

  const curRows = Array.from(track.children);
  let needRebuild = curRows.length === 0;
  if (!needRebuild && curRows.length) {
    const firstIdx = Number(curRows[0].dataset.i);
    const lastIdx = Number(curRows[curRows.length - 1].dataset.i);
    if (line - firstIdx < EDGE && firstIdx > 0) needRebuild = true;
    if (lastIdx - line < EDGE && lastIdx < total - 1) needRebuild = true;
  }

  // 把一行歌词渲染成 mt-ly DOM（处理双语 + extendedLyrics + 逐字高亮双层）
  // 结构：.mt-ly > (.mt-ly-dim > .marquee-content > .mt-ly-main) + (.mt-ly-lit > ...) + .mt-ly-sub + .mt-ly-ext
  // 中文字幕/附译放在 dim/lit 层外，避免被 opacity:0.55 和 overflow mask 影响
  const buildMtLy = (r, center) => {
    const row = document.createElement("div");
    row.className = "mt-ly" + (center ? " active" : "");
    row.dataset.i = r.idx;
    row.dataset.center = center ? "1" : "0";
    const raw = r.text;
    const cnMatch = raw.match(/^(.+?)\s*[（(]([^）)]*)[）)]\s*$/);
    // dim/lit 两层只放英文主歌词，中文字幕单独放外层
    const buildWrap = () => {
      const wrap = document.createElement("span");
      wrap.className = "marquee-content";
      const main = document.createElement("span");
      main.className = "mt-ly-main";
      main.textContent = cnMatch ? cnMatch[1].trim() : raw;
      wrap.appendChild(main);
      return wrap;
    };
    const dim = document.createElement("div");
    dim.className = "mt-ly-dim";
    dim.appendChild(buildWrap());
    const lit = document.createElement("div");
    lit.className = "mt-ly-lit";
    lit.appendChild(buildWrap());
    row.append(dim, lit);
    // 中文字幕：放在 dim/lit 外层，居中、不透明、不参与高亮裁剪
    if (cnMatch) {
      const cn = document.createElement("div");
      cn.className = "mt-ly-sub";
      cn.textContent = cnMatch[2].trim();
      row.appendChild(cn);
    }
    // 附译歌词
    if (r.extendedLyrics.length) {
      const ext = document.createElement("div");
      ext.className = "mt-ly-ext";
      ext.textContent = r.extendedLyrics.join(" · ");
      row.appendChild(ext);
    }
    return row;
  };

  if (needRebuild) {
    const start = Math.max(0, line - BUFFER);
    const end = Math.min(total - 1, line + BUFFER);
    const frag = document.createDocumentFragment();
    for (let i = start; i <= end; i++) {
      const l = allLyricLines[i];
      frag.appendChild(
        buildMtLy(
          { idx: i, text: l.text || "\u00a0", extendedLyrics: l.extendedLyrics || [] },
          i === line,
        ),
      );
    }
    track.style.transition = "none";
    track.innerHTML = "";
    track.appendChild(frag);
    // 重建后立即居中（无动画），避免跳动
    requestAnimationFrame(() => {
      applyMosaicLyricCenter(track, line, true);
    });
    return;
  }

  // 复用 DOM：只切换 active 标记 + 重新居中（带动画滚动）
  curRows.forEach((el) => {
    const isActive = Number(el.dataset.i) === line;
    el.classList.toggle("active", isActive);
    el.dataset.center = isActive ? "1" : "0";
  });
  applyMosaicLyricCenter(track, line, false);
}

// 让 track 中第 line 行对齐到容器视觉中心；
// instant=true 时无动画（窗口重建后避免跳动），false 时平滑滚动；
// 末尾检测 active 行是否超长，超长时自动加 marquee 跑马灯
function applyMosaicLyricCenter(track, line, instant) {
  if (!track.children.length) return;
  const rowEls = Array.from(track.children);
  // 按 dataset.i 找到 active 行
  const centerRow = rowEls.find((el) => Number(el.dataset.i) === line);
  if (!centerRow) return;

  // track 已经 top:50%（在 CSS 里），centerRow 的中心在 track top + totalCenter
  // 我们要它对齐到 track top（= container 中心），所以 translateY = -totalCenter
  let totalCenter = 0;
  for (let i = 0; i < rowEls.length; i++) {
    if (rowEls[i] === centerRow) break;
    totalCenter += rowEls[i].offsetHeight;
    totalCenter += 14; // flex gap，和 styles.css 保持一致
  }
  totalCenter += centerRow.offsetHeight / 2;
  track.style.transition = instant
    ? "none"
    : "transform 0.35s cubic-bezier(.22,1,.36,1)";
  track.style.transform = `translateY(${-totalCenter}px)`;

  // —— 超长行检测：加 overflowing 类，由 CSS 做"左侧… + 右侧未唱文字"的填充揭示 ——
  rowEls.forEach((el) => {
    el.classList.remove("overflowing", "marquee");
    el.style.removeProperty("--overflow-w");
  });
  if (!centerRow.classList.contains("active")) return;
  // 先加 overflowing 类，让 .marquee-content 变成 inline-block + .mt-ly-main 解除 max-width，
  // 这样 getBoundingClientRect 才能量到真实的文字总宽度（否则 inline span 量不准）。
  centerRow.classList.add("overflowing");
  const wrap = centerRow.querySelector(".marquee-content");
  const wrapW = wrap ? Math.ceil(wrap.getBoundingClientRect().width) : 0;
  const overflow = wrapW > centerRow.clientWidth + 2;
  if (overflow) {
    // 溢出宽度（px），CSS 用它让文字随高亮左移
    const overflowW = wrapW - centerRow.clientWidth;
    centerRow.style.setProperty("--overflow-w", Math.max(0, overflowW) + "px");
  } else {
    centerRow.classList.remove("overflowing");
  }
}

// —— klyric 解析：网易云卡拉 OK 逐字格式
//    行格式：[mm:ss.mmm]<mm:ss.mmm>词1<mm:ss.mmm>词2...
//    有些行没有 <time> 标记，整行文字作为一个词处理
//    返回 [{ time: 行时间(ms), words: [{ t: 词开始时间(ms), text }] }]

function parseLrcTimeFromStr(s) {
  // 兼容 "<mm:ss.mmm>" 或 "<msmsms>"
  const m1 = s.match(/^(\d{1,2}):(\d{1,2})(?:[:.](\d{1,3}))?$/);
  if (m1) {
    const m = parseInt(m1[1], 10) || 0;
    const sec = parseInt(m1[2], 10) || 0;
    let msRaw = m1[3] || "0";
    msRaw = msRaw.padEnd(3, "0").slice(0, 3);
    return m * 60 * 1000 + sec * 1000 + parseInt(msRaw, 10);
  }
  const m2 = s.match(/^(\d+)$/);
  if (m2) return parseInt(m2[1], 10); // 已经是毫秒
  return null;
}

function parseKlyric(text) {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const result = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const lineMatch = line.match(/^\[(\d{1,2}):(\d{1,2})(?:[:.](\d{1,3}))?\]/);
    if (!lineMatch) continue;
    const mm = parseInt(lineMatch[1], 10) || 0;
    const ss = parseInt(lineMatch[2], 10) || 0;
    let msRaw = lineMatch[3] || "0";
    msRaw = msRaw.padEnd(3, "0").slice(0, 3);
    const lineTime = mm * 60 * 1000 + ss * 1000 + parseInt(msRaw, 10);

    const rest = line.slice(lineMatch[0].length);
    const words = [];
    const wordRe = /<([^>]+)>([^<]*)/g;
    let m;
    while ((m = wordRe.exec(rest)) !== null) {
      const tText = m[1].trim();
      const wText = m[2].trim();
      if (!wText) continue;
      let t = parseLrcTimeFromStr(tText);
      if (t === null) t = lineTime;
      words.push({ t, text: wText });
    }
    if (words.length === 0 && rest.trim()) {
      words.push({ t: lineTime, text: rest.trim() });
    }
    result.push({ time: lineTime, words });
  }
  return result.length ? result : null;
}

// —— yrc 解析：新版网易云逐字格式
//    行格式：[行开始ms,行时长ms](词开始ms,词时长ms,0)词1(词开始,词时长,0)词2...
//    会混入 {"t":0,"c":[...]} 元数据行，直接跳过
//    返回 [{ time: 行时间(ms), words: [{ t, end, text }] }]
function parseYrc(text) {
  if (!text) return null;
  const result = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const lm = line.match(/^\[(\d+),(\d+)\]/);
    if (!lm) continue;
    const lineTime = parseInt(lm[1], 10) || 0;
    const rest = line.slice(lm[0].length);
    const words = [];
    const wordRe = /\((\d+),(\d+),\d+\)([^()]*)/g;
    let m;
    while ((m = wordRe.exec(rest)) !== null) {
      const t = parseInt(m[1], 10);
      const dur = parseInt(m[2], 10) || 0;
      const wText = m[3];
      if (!wText.trim()) continue;
      words.push({ t: Number.isFinite(t) ? t : lineTime, end: (t || lineTime) + dur, text: wText });
    }
    if (words.length) result.push({ time: lineTime, words });
  }
  return result.length ? result : null;
}

// 毫秒转 LRC 时间标签 [mm:ss.xx]
function formatLrcTime(ms) {
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const cs = Math.floor((ms % 1000) / 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

// 汽水音乐 / 酷狗采用 KRC 格式：
// [行开始ms,行时长ms]<词相对偏移ms,词时长ms,0>词文本
function parseQishuiKrc(text) {
  if (!text) return null;
  const lines = [];
  const lrcLines = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const lm = line.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!lm) continue;
    const lineStart = parseInt(lm[1], 10) || 0;
    const rest = lm[3] || "";
    const words = [];
    let fullText = "";
    const wordRe = /<(\d+),(\d+)(?:,\d+)?>([^<]*)/g;
    let match;
    while ((match = wordRe.exec(rest)) !== null) {
      const wordStart = lineStart + (parseInt(match[1], 10) || 0);
      const wordDuration = parseInt(match[2], 10) || 0;
      const wordText = match[3] || "";
      if (!wordText) continue;
      fullText += wordText;
      words.push({
        t: wordStart,
        end: wordStart + wordDuration,
        text: wordText,
      });
    }
    if (!fullText) {
      fullText = rest.replace(/<[^>]*>/g, "").trim();
      if (fullText) {
        words.push({ t: lineStart, end: lineStart + (parseInt(lm[2], 10) || 6000), text: fullText });
      }
    }
    if (!fullText) continue;
    lines.push({ time: lineStart, words });
    lrcLines.push(`[${formatLrcTime(lineStart)}]${fullText}`);
  }
  if (!lines.length) return null;
  return { lines, lrcText: lrcLines.join("\n") };
}

// 按行时间戳（ms）找 klyric 里最匹配的那一行
function findKlyricWordsForLine(klyric, lineTime) {
  if (!klyric || !klyric.length) return null;
  let best = null;
  let bestDiff = Infinity;
  for (const k of klyric) {
    const diff = Math.abs(k.time - lineTime);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = k;
    }
  }
  // 行差超过 1 秒认为不匹配
  return bestDiff < 1000 ? best.words : null;
}

// —— 逐字高亮 rAF：在音乐墙展开 + 当前行歌词有时间戳时，
//    每帧根据 audio.currentTime 计算当前行进度比 ratio (0~1)，
//    然后把 active 行的 .mt-ly-lit 层用 clip-path 从右侧裁掉 (1-ratio)*100%，
//    实现"从左到右逐字填充"。lit 层常驻 width:100% 保证与 dim 层文字对齐。
//    有 klyric 词级时间戳时是真逐字，否则降级为行级比例。

function stopMosaicWordRaf() {
  if (mosaicWordRafId) {
    cancelAnimationFrame(mosaicWordRafId);
    mosaicWordRafId = null;
  }
}

function startMosaicWordRaf(lineIndex) {
  stopMosaicWordRaf();
  if (document.hidden) return;
  if (!allLyricLines.length) return;
  const isPlaying = !audio.paused || nativePlaying;
  if (
    !document.body.classList.contains("mosaic-mode") ||
    !mosaicExpandedTile ||
    !isPlaying
  )
    return;

  const cur = allLyricLines[lineIndex];
  if (!cur || typeof cur.time !== "number") return;
  const curT = cur.time;
  // 逐字填充 ~30fps 即可：60fps 每帧重写 clip-path / mask / transform 会持续加重重绘
  let lastPaintAt = 0;
  let lastRatioStep = -1;

  // 优先尝试词级时间戳（网易云 klyric）；找不到就降级到行级比例
  const words = currentKlyricLines
    ? findKlyricWordsForLine(currentKlyricLines, curT)
    : null;

  // 获取当前播放时间（毫秒）—— 兼容原生播放与 HTML5 audio
  const getNowMs = () => {
    if (nativePlaying) {
      const elapsed = nativeLastPosTime
        ? (performance.now() - nativeLastPosTime) / 1000
        : 0;
      return (nativeLastPos + (nativePaused ? 0 : elapsed)) * 1000;
    }
    return (audio.currentTime || 0) * 1000;
  };

  const tick = () => {
    if (document.hidden) {
      stopMosaicWordRaf();
      return;
    }
    const activeLine = curLine;
    if (activeLine !== lineIndex) {
      stopMosaicWordRaf();
      return;
    }
    const stillPlaying = !audio.paused || nativePlaying;
    if (!stillPlaying) {
      stopMosaicWordRaf();
      return;
    }
    const paintAt = performance.now();
    if (paintAt - lastPaintAt < 32) {
      mosaicWordRafId = requestAnimationFrame(tick);
      return;
    }
    const nowMs = getNowMs();
    let ratio;

    if (words && words.length > 1) {
      // 真正的词级卡拉 OK：找到当前时间已唱完的最后一个词，计算"已唱字数 / 总行数"比例
      let totalChars = 0;
      for (const w of words) totalChars += w.text.length;
      if (!totalChars) {
        ratio = 0;
      } else {
        let sungChars = 0;
        let i = 0;
        for (; i < words.length; i++) {
          if (nowMs >= words[i].t) sungChars += words[i].text.length;
          else break;
        }
        // 正在唱的词（words[i] 若存在）也要算上"在它内部的进度"——粗糙处理：加半个词长度
        if (i < words.length) {
          sungChars += 0.5; // 正在唱的词给一半，视觉上更自然
        }
        ratio = Math.max(0, Math.min(1, sungChars / totalChars));
      }
    } else {
      // 降级：行级比例
      const nxt = allLyricLines[lineIndex + 1];
      const nxtT = nxt ? nxt.time : curT + 5000;
      const dur = Math.max(100, nxtT - curT);
      ratio = Math.max(0, Math.min(1, (nowMs - curT) / dur));
    }

    // 量化到 0.5% 步进：比例没变化就不写样式，避免无效重绘
    const step = Math.round(ratio * 200) / 200;
    if (step === lastRatioStep) {
      mosaicWordRafId = requestAnimationFrame(tick);
      return;
    }
    lastRatioStep = step;
    lastPaintAt = paintAt;

    const track = mosaicPanel?._lyricsTrack;
    if (!track) {
      stopMosaicWordRaf();
      return;
    }
    const activeRow = track.querySelector(".mt-ly.active");
    if (!activeRow) {
      mosaicWordRafId = requestAnimationFrame(tick);
      return;
    }
    const lit = activeRow.querySelector(".mt-ly-lit");
    if (lit) {
      // 用 clip-path 从右侧裁剪：reveal ratio*100% 从左侧开始
      // lit 层常驻 width:100%，文字与 dim 层居中对齐，裁剪才不会错位
      lit.style.clipPath = `inset(0 ${((1 - step) * 100).toFixed(2)}% 0 0)`;
    }
    // --sung-ratio 只有超长行（.overflowing）的 mask / clip / transform 用到；
    // 普通行不写这个自定义属性，避免每帧让整行样式失效
    if (activeRow.classList.contains("overflowing")) {
      activeRow.style.setProperty("--sung-ratio", step.toFixed(4));
    }

    mosaicWordRafId = requestAnimationFrame(tick);
  };
  mosaicWordRafId = requestAnimationFrame(tick);
}

function collapseMosaicTile() {
  if (!mosaicExpandedTile) return;
  stopMosaicWordRaf();
  const tile = mosaicExpandedTile;
  tile.style.left = tile.dataset.ex + "px";
  tile.style.top = tile.dataset.ey + "px";
  tile.classList.remove("expanded");
  // 收起重置回小图（避免一直占用大图解码内存）
  if (tile.classList.contains("is-loaded")) {
    tile.style.backgroundImage = tile.dataset.pic
      ? `url("${tile.dataset.pic}")`
      : "";
  }
  if (mosaicPanel && mosaicPanel.parentNode === tile) {
    tile.removeChild(mosaicPanel);
  }
  mosaicExpandedTile = null;
  mosaicParallaxLocked = false; // 再次点击后才恢复视差
}

// 把放大后的卡片居中（垂直方向略偏上 40px），靠墙体平移实现
function centerMosaicOnTile(tile) {
  const wall = tile.closest(".mosaic-wall") || getActiveWall();
  if (!wall || !wall.offsetWidth) return;
  const target = wallTarget(wall);
  const cx = parseFloat(tile.style.left) + MOSAIC_EXPAND / 2;
  const cy = parseFloat(tile.style.top) + MOSAIC_EXPAND / 2;
  const maxX = Math.max(0, wall.offsetWidth - window.innerWidth);
  const maxY = Math.max(0, wall.offsetHeight - window.innerHeight);
  target.x = Math.min(0, Math.max(-maxX, window.innerWidth / 2 - cx));
  target.y = Math.min(0, Math.max(-maxY, window.innerHeight / 2 - 40 - cy));
  startMosaicRaf();
}

function toggleMosaicExpand(tile, wall) {
  const wasExpanded = tile.classList.contains("expanded");
  if (wasExpanded) {
    collapseMosaicTile();
    return;
  }
  mosaicRestoreLock = true;
  try {
    expandMosaicTile(tile, wall, true);
  } finally {
    mosaicRestoreLock = false;
  }
}

// autoPlay=false 时不触发播放（用于重建墙面/切回歌单后恢复当前播放卡片）
function expandMosaicTile(tile, wall, autoPlay) {
  // 页面不可见（布局尺寸为 0）时先不展开，切回歌单页会再次恢复，避免算出负坐标
  if (!wall.offsetWidth || !wall.offsetHeight) return;
  // 点击卡片直接播放（已是当前歌且暂停时则继续播放）
  const idx = Number(tile.dataset.i);
  if (autoPlay) {
    if (isCurrentTile(tile)) {
      if (!isPlaybackPlaying()) $play.click();
    } else if (wall._play) {
      wall._play(idx);
    } else {
      playSong(idx);
    }
  }

  collapseMosaicTile();

  const cxT = parseFloat(tile.dataset.ox) + parseFloat(tile.dataset.ow) / 2;
  const cyT = parseFloat(tile.dataset.oy) + parseFloat(tile.dataset.oh) / 2;
  tile.dataset.ex = parseFloat(tile.style.left);
  tile.dataset.ey = parseFloat(tile.style.top);
  tile.style.left =
    Math.min(
      Math.max(8, cxT - MOSAIC_EXPAND / 2),
      wall.offsetWidth - MOSAIC_EXPAND - 8,
    ) + "px";
  tile.style.top =
    Math.min(
      Math.max(8, cyT - MOSAIC_EXPAND / 2),
      wall.offsetHeight - MOSAIC_EXPAND - 8,
    ) + "px";

  const panel = getMosaicPanel();
  panel._name.textContent = tile.dataset.name;
  panel._artist.textContent = tile.dataset.artist;
  panel._vol.value = $volume.value;
  updateMosaicLikeBtn(panel._like, tile._song);
  tile.appendChild(panel);
  tile.classList.add("expanded");
  mosaicExpandedTile = tile;
  syncMtPlayIcon(tile);

  // 展开时确保封面提取色已应用到 tile（歌词高亮/中文字幕色依赖 --tile-accent）
  if (tile.dataset.pic && !tile.style.getPropertyValue("--tile-accent")) {
    getCoverColor(tile.dataset.pic).then((color) => {
      if (color && tile.classList.contains("expanded")) {
        tile.style.setProperty("--tile-accent", color);
      }
    });
  }

  // 展开时同步一次迷你歌词（如果已有歌词数据）
  updateMosaicLyric(curLine);
  // 展开时立即启动逐字高亮 rAF（不等下一行切换）
  if (curLine >= 0) startMosaicWordRaf(curLine);

  // 选中期间暂停视差，并把卡片居中偏上
  mosaicParallaxLocked = true;
  centerMosaicOnTile(tile);

  // 放大后用高分辨率封面（后台加载完再替换，避免闪白）
  const hd = tile.dataset.picHd;
  if (hd && hd !== tile.dataset.pic) {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (mosaicExpandedTile === tile)
        tile.style.backgroundImage = `url("${hd}")`;
    };
    img.src = hd;
  }
}

// 重建墙面 / 切换页面回来后，把正在播放的卡片重新展开并居中（不重新触发播放）
function restoreMosaicSelection() {
  if (mosaicRestoreLock) return;
  if (!document.body.classList.contains("mosaic-mode")) return;
  if (state.index < 0 || state.index >= state.playlist.length) return;
  const wall = getActiveWall();
  if (!wall) return;
  const key = songKey(state.playlist[state.index]);
  // key 索引直接定位（重复歌曲取最后一张，与原先遍历覆盖的结果一致）
  const matches = wall._tileByKey && wall._tileByKey.get(key);
  const tile = matches && matches.length ? matches[matches.length - 1] : null;
  if (!tile) return;
  if (mosaicExpandedTile === tile) {
    centerMosaicOnTile(tile); // 卡片还在，只需重新居中
    return;
  }
  mosaicRestoreLock = true;
  try {
    expandMosaicTile(tile, wall, false);
  } finally {
    mosaicRestoreLock = false;
  }
}

function bindWallPan(wall, axis = "x") {
  const horizontal = axis === "x" || axis === "both";
  const vertical = axis === "y" || axis === "both";
  let drag = null;

  wall.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    cancelWallCenter(wall);
    wall._dragMoved = false;
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      left: wall.scrollLeft,
      top: wall.scrollTop,
      moved: false,
      captured: false,
    };
  });

  wall.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 8) {
      drag.moved = true;
      wall.classList.add("is-dragging");
    }
    if (!drag.moved) return;
    if (!drag.captured) {
      drag.captured = true;
      try {
        wall.setPointerCapture(e.pointerId);
      } catch (err) {}
    }
    if (horizontal) wall.scrollLeft = drag.left - dx;
    if (vertical) wall.scrollTop = drag.top - dy;
    e.preventDefault();
  });

  const endDrag = () => {
    if (!drag) return;
    if (drag.moved) wall._dragMoved = true;
    drag = null;
    wall.classList.remove("is-dragging");
  };

  wall.addEventListener("pointerup", endDrag);
  wall.addEventListener("pointercancel", endDrag);
  wall.addEventListener("pointerleave", (e) => {
    if (drag && !drag.captured && e.pointerType === "mouse") endDrag();
  });

  // 滚轮增量先累计，同一帧只写一次 scrollLeft/scrollTop：
  // 高频 wheel 事件不再逐个触发同步布局，滚动更跟手
  let wheelPendingX = 0;
  let wheelPendingY = 0;
  let wheelRaf = 0;
  wall.addEventListener(
    "wheel",
    (e) => {
      const dx = e.deltaX;
      const dy = e.deltaY;
      const dominant = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (!dominant) return;
      cancelWallCenter(wall);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 320 : 1;
      if (horizontal) {
        wheelPendingX += dominant * unit;
        e.preventDefault();
      }
      if (vertical) {
        wheelPendingY += dominant * unit;
        e.preventDefault();
      }
      if (!wheelRaf) {
        wheelRaf = requestAnimationFrame(() => {
          wheelRaf = 0;
          if (wheelPendingX) {
            wall.scrollLeft += wheelPendingX;
            wheelPendingX = 0;
          }
          if (wheelPendingY) {
            wall.scrollTop += wheelPendingY;
            wheelPendingY = 0;
          }
        });
      }
    },
    { passive: false },
  );
}

function bindWallCardClick(wall) {
  wall.addEventListener("click", (e) => {
    if (wall._dragMoved) return;
    const card = e.target.closest(".poster-card");
    if (!card) return;
    const index = Number(card.dataset.i);
    if (!Number.isFinite(index)) return;
    const current = state.playlist[state.index];
    if (current && songKey(current) === card.dataset.key) {
      $play?.click();
      return;
    }
    wall._play(index);
  });
}

function isWallPlaying() {
  return !!nativePlaying || !audio.paused;
}

function syncWallPlayIcons() {
  const playing = isWallPlaying();
  document
    .querySelectorAll(".poster-wall, .film-wall, .constellation-wall")
    .forEach((wall) => {
      // 只更新当前高亮的少量卡片，避免每次播放状态变化都遍历上千张卡片
      const cards =
        wall._activeCards && wall._activeCards.length
          ? wall._activeCards
          : wall.querySelectorAll(".constellation-node.active");
      for (const card of cards) {
        card.classList.toggle("is-playing", playing);
        const isConstellation = card.classList.contains("constellation-node");
        const use =
          card._playIcon ||
          card.querySelector(".poster-play use, .cn-play use, .mt-play use");
        // 星图节点的播放/暂停图标由 body.playing + .active 的 CSS 状态切换，
        // 不再改 use href，避免异步播放状态和图标状态互相覆盖。
        if (use && !isConstellation) {
          use.setAttribute("href", playing ? "#ico-pause" : "#ico-play");
        }
        const cnPlay = card.querySelector(".cn-play");
        if (cnPlay) {
          cnPlay.classList.toggle("is-playing", playing);
          cnPlay.setAttribute("aria-label", playing ? "暂停" : "播放");
        }
      }
    });
  document.querySelectorAll(".shelf-wall").forEach((wall) => {
    const feature = wall._feature;
    if (!feature) return;
    feature.classList.toggle("is-playing", playing);
    feature._playUse?.setAttribute("href", playing ? "#ico-pause" : "#ico-play");
    for (const card of wall._activeCards || []) card.classList.toggle("is-playing", playing);
  });
}

function cancelWallCenter(wall) {
  if (!wall?._centerTimer) return;
  clearTimeout(wall._centerTimer);
  wall._centerTimer = 0;
}

// 卡片建好后登记 key 索引：切歌时按 key 直接取卡片，不再遍历整面墙
function registerWallCard(wall, key, card) {
  if (!wall._cardByKey) return;
  const list = wall._cardByKey.get(key);
  if (list) list.push(card);
  else wall._cardByKey.set(key, [card]);
}

// 从索引里摘掉被移除的卡片，避免残留引用（喜欢列表取消喜欢时会移除单张卡片）
function unregisterWallCard(wall, card) {
  const key = card.dataset.key;
  const list = wall._cardByKey && wall._cardByKey.get(key);
  if (list) {
    const i = list.indexOf(card);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) wall._cardByKey.delete(key);
  }
  const active = wall._activeCards;
  if (active) {
    const i = active.indexOf(card);
    if (i >= 0) active.splice(i, 1);
  }
}

// 切换高亮卡片：只处理上一次命中的和这一次命中的卡片
function setWallActiveCards(wall, key) {
  const prev = wall._activeCards || [];
  const next = (key && wall._cardByKey && wall._cardByKey.get(key)) || [];
  for (const card of prev) {
    if (!next.includes(card)) {
      card.classList.remove("active");
      card.classList.remove("is-playing");
    }
  }
  for (const card of next) card.classList.add("active");
  wall._activeCards = next;
  return next;
}

// center=false：分批渲染期间只同步高亮，不做居中（此时墙宽还不完整）
function syncTrackWallActive(wall, instant = false, center = true) {
  if (!wall) return;
  const song = state.playlist[state.index];
  const key = song ? songKey(song) : "";
  const active = setWallActiveCards(wall, key)[0] || null;
  if (active && active.dataset.pic && !wall.classList.contains("film-wall")) {
    getCoverColor(active.dataset.pic).then((color) => {
      if (!color || !active.classList.contains("active")) return;
      active.style.setProperty("--tile-accent", color);
    });
  }
  if (!center || !active) {
    syncWallPlayIcons();
    return;
  }
  if (!wall.clientWidth) {
    syncWallPlayIcons();
    return;
  }
  if (wall._centeredKey === key) {
    syncWallPlayIcons();
    return;
  }
  wall._centeredKey = key;
  cancelWallCenter(wall);
  const centerOnActive = () => {
    if (!active.classList.contains("active")) return;
    const max = Math.max(0, wall.scrollWidth - wall.clientWidth);
    const wallRect = wall.getBoundingClientRect();
    const cardRect = active.getBoundingClientRect();
    const left = Math.min(
      max,
      Math.max(
        0,
        wall.scrollLeft +
          (cardRect.left - wallRect.left) -
          (wall.clientWidth - cardRect.width) / 2,
      ),
    );
    if (instant === true) {
      wall.scrollLeft = left;
    } else {
      wall.scrollTo({ left, behavior: "smooth" });
    }
  };
  if (instant === true) {
    centerOnActive();
  } else {
    wall._centerTimer = setTimeout(() => {
      wall._centerTimer = 0;
      centerOnActive();
    }, 520);
  }
  syncWallPlayIcons();
}

function renderFilmWall(container = $list, songs = state.playlist, options = {}) {
  if (mosaicPanel?.parentNode) mosaicPanel.parentNode.removeChild(mosaicPanel);
  mosaicPanel = null;
  mosaicExpandedTile = null;
  mosaicParallaxLocked = false;
  mosaicLoadQueue = [];
  if (mosaicWordRafId) {
    cancelAnimationFrame(mosaicWordRafId);
    mosaicWordRafId = null;
  }

  const wall = document.createElement("div");
  wall.className = "film-wall";
  wall._play = options.play || ((i) => playSong(i));
  wall._centeredKey = "";

  const top = document.createElement("div");
  top.className = "film-wall-top";
  top.innerHTML = `<span>胶片墙 · 曲库</span><span>${songs.length} 首 · 滚轮 / 拖拽浏览</span>`;

  const track = document.createElement("div");
  track.className = "film-track";
  const ambient = document.createElement("div");
  ambient.className = "film-ambient";
  ambient.setAttribute("aria-hidden", "true");
  ambient.innerHTML = `
    <span class="film-ambient-strip film-ambient-a"></span>
    <span class="film-ambient-strip film-ambient-b"></span>
    <span class="film-ambient-strip film-ambient-c"></span>
  `;
  track.appendChild(ambient);
  wall._cardByKey = new Map();
  wall._activeCards = [];

  wall.append(top, track);
  container.appendChild(wall);

  // 先建封面观察器，再分批创建卡片：上千首歌时不会一次性阻塞主线程
  let coverObserver = null;
  if (typeof IntersectionObserver !== "undefined") {
    coverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target;
          card._loadCover?.();
          coverObserver.unobserve(card);
        }
      },
      { root: wall, rootMargin: "0px 700px" },
    );
    wall._coverObserver = coverObserver;
  }

  // 离屏释放：滚出可视区较远的卡片清空封面背景，回来时重新加载，
  // 避免整库的封面解码图长期常驻内存（库越大越容易卡顿/吃显存）
  let releaseObserver = null;
  if (typeof IntersectionObserver !== "undefined") {
    releaseObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const card = entry.target;
          if (entry.isIntersecting) {
            // 只有加载过一次的卡片才在回到附近时重载，新卡片仍按 700px 懒加载
            if (card._coverEverLoaded) card._loadCover?.();
          } else {
            card._releaseCover?.();
          }
        }
      },
      { root: wall, rootMargin: "0px 2000px" },
    );
    wall._releaseObserver = releaseObserver;
  }

  bindWallCardClick(wall);
  bindWallPan(wall, "x");

  // 分批渲染：每帧最多创建 WALL_RENDER_CHUNK 张卡片
  let cursor = 0;
  const buildBatch = () => {
    if (!wall.isConnected) return; // 墙已被下一次渲染替换，停止追加
    const end = Math.min(songs.length, cursor + WALL_RENDER_CHUNK);
    for (; cursor < end; cursor++) {
      const song = songs[cursor];
      const card = document.createElement("button");
      card.type = "button";
      card.className = "poster-card film-card";
      card.dataset.i = cursor;
      card.dataset.key = songKey(song);
      card.dataset.pic = song.pic || "";
      card._song = song;

      const cover = document.createElement("div");
      cover.className = "poster-cover film-cover";
      card._coverEverLoaded = false;
      card._loadCover = () => {
        if (!song.pic || cover.dataset.loaded) return;
        cover.dataset.loaded = "1";
        card._coverEverLoaded = true;
        cover.style.backgroundImage = `url("${coverUrl(song.pic, 500)}")`;
      };
      card._releaseCover = () => {
        if (!cover.dataset.loaded) return;
        delete cover.dataset.loaded;
        cover.style.backgroundImage = "";
      };

      const play = document.createElement("span");
      play.className = "poster-play film-play";
      play.innerHTML = svgIcon("play");
      card._playIcon = play.querySelector("use");

      const meta = document.createElement("span");
      meta.className = "poster-meta film-meta";
      const name = document.createElement("span");
      name.className = "poster-name film-name";
      name.textContent = song.name || "未知歌曲";
      const artist = document.createElement("span");
      artist.className = "poster-artist film-artist";
      artist.textContent = song.artist || "";
      meta.append(name, artist);

      const frame = document.createElement("span");
      frame.className = "film-frame-no";
      frame.textContent = String(cursor + 1).padStart(2, "0");

      card.append(cover, play, meta, frame);
      track.appendChild(card);
      registerWallCard(wall, card.dataset.key, card);
      if (coverObserver) coverObserver.observe(card);
      else card._loadCover?.();
      if (releaseObserver) releaseObserver.observe(card);
    }
    if (cursor < songs.length) {
      // 墙宽还不完整，先只同步高亮/播放图标
      syncTrackWallActive(wall, true, false);
      requestAnimationFrame(buildBatch);
      return;
    }
    // 全部卡片就绪后，按完整宽度居中到当前播放卡片
    wall._centeredKey = "";
    syncTrackWallActive(wall, true);
  };
  buildBatch();
}

// 星图墙：把歌曲分布成一条黄金角螺旋星轨，节点是圆形封面星；
// 当前歌曲的节点居中并放大，背景由外部主题的刻晴立绘与星座线接管。
function ensureWallMascot() {
  if (document.getElementById("wall-mascot")) return;
  const mascot = document.createElement("button");
  mascot.id = "wall-mascot";
  mascot.className = "wall-mascot";
  mascot.type = "button";
  mascot.title = "刻晴音乐玩偶：点一下会回应";
  mascot.setAttribute("aria-label", "刻晴音乐玩偶，点击互动");
  const bubble = document.createElement("span");
  bubble.className = "wm-bubble";
  bubble.setAttribute("aria-hidden", "true");
  mascot.appendChild(bubble);
  const lines = [
    "认真听歌中……",
    "别戳啦，会放电的。",
    "这一首不错。",
    "霆霓快雨，起！",
    "刻晴在听，你呢？",
  ];
  let timer = 0;
  let bubbleTimer = 0;
  mascot.addEventListener("click", () => {
    bubble.textContent = lines[Math.floor(Math.random() * lines.length)];
    mascot.classList.remove("is-reacting");
    void mascot.offsetWidth;
    mascot.classList.add("is-reacting");
    clearTimeout(timer);
    timer = setTimeout(() => mascot.classList.remove("is-reacting"), 1100);
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      bubble.textContent = "";
    }, 3200);
  });
  mascot.addEventListener("dblclick", (e) => {
    e.preventDefault();
    $play?.click();
    bubble.textContent = isWallPlaying() ? "继续听。" : "先歇一会儿。";
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      bubble.textContent = "";
    }, 2600);
  });
  document.body.appendChild(mascot);
}

function renderConstellationWall(
  container = $list,
  songs = state.playlist,
  options = {},
) {
  if (mosaicPanel?.parentNode) mosaicPanel.parentNode.removeChild(mosaicPanel);
  mosaicPanel = null;
  mosaicExpandedTile = null;
  mosaicParallaxLocked = false;
  mosaicLoadQueue = [];
  if (mosaicWordRafId) {
    cancelAnimationFrame(mosaicWordRafId);
    mosaicWordRafId = null;
  }

  const n = Math.max(songs.length, 1);
  const GAP = 104;
  const maxR = Math.max(320, GAP * Math.sqrt(n + 2) * 1.55);
  const wallW = Math.round(Math.max(window.innerWidth * 1.6, maxR * 2 + 560));
  const wallH = Math.round(Math.max(window.innerHeight * 1.4, maxR * 1.55 + 560));
  const cx = wallW / 2;
  const cy = wallH / 2;

  const wall = document.createElement("div");
  wall.className = "constellation-wall";
  wall._play = options.play || ((i) => playSong(i));
  wall._cardByKey = new Map();
  wall._activeCards = [];
  wall._centeredKey = "";
  wall._nodeByIndex = new Map();
  wall._points = [];
  wall._sizes = [];

  const canvas = document.createElement("div");
  canvas.className = "constellation-canvas";
  canvas.style.width = wallW + "px";
  canvas.style.height = wallH + "px";

  const axis = document.createElement("div");
  axis.className = "constellation-axis";
  canvas.appendChild(axis);

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.classList.add("constellation-lines");
  svg.setAttribute("viewBox", `0 0 ${wallW} ${wallH}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svgNS, "polyline");
  svg.appendChild(path);
  canvas.appendChild(svg);

  const normSongs = songs.map((s) => normalizeSong(s));
  const points = [];
  const sizes = [];
  for (let i = 0; i < n; i++) {
    const song = normSongs[i];
    const key = songKey(song);
    const seed = mosaicSeed(key + "|" + i + "|constellation");
    const angle = i * 2.399963229728653 + 0.35;
    const radius = GAP * Math.sqrt(i + 0.45);
    const size = 72 + Math.floor(seed * 46);
    let x = cx + Math.cos(angle) * radius * 1.08 + (seed - 0.5) * 18;
    let y = cy + Math.sin(angle) * radius * 0.8 + Math.sin(i * 0.11) * 22;
    x = Math.min(wallW - 54 - size / 2, Math.max(54 + size / 2, x));
    y = Math.min(wallH - 54 - size / 2, Math.max(54 + size / 2, y));
    points.push({ x, y });
    sizes.push(size);
  }
  wall._points = points;
  wall._sizes = sizes;
  const lineStep = Math.max(1, Math.ceil(n / 1200));
  const linePoints = [];
  for (let i = 0; i < n; i += lineStep) linePoints.push(points[i]);
  if (n > 0 && linePoints[linePoints.length - 1] !== points[n - 1]) {
    linePoints.push(points[n - 1]);
  }
  path.setAttribute(
    "points",
    linePoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
  );

  wall.appendChild(canvas);
  container.appendChild(wall);
  ensureWallMascot();

  let coverObserver = null;
  if (typeof IntersectionObserver !== "undefined") {
    coverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const node = entry.target;
          node._loadCover?.();
          coverObserver.unobserve(node);
        }
      },
      { root: wall, rootMargin: "220px" },
    );
    wall._coverObserver = coverObserver;
  }

  const createNode = (i) => {
    if (wall._nodeByIndex.has(i)) return wall._nodeByIndex.get(i);
    if (!wall.isConnected) return null;
    const song = normSongs[i];
    const point = points[i];
    const size = sizes[i];
    const seed = mosaicSeed(songKey(song) + "|" + i + "|constellation");
    const node = document.createElement("button");
    node.type = "button";
    node.className = "constellation-node";
    node.dataset.i = i;
    node.dataset.key = songKey(song);
    node.dataset.pic = song.pic || "";
    node.dataset.name = song.name || "未知歌曲";
    node.dataset.artist = song.artist || "";
    node._song = song;
    node.style.left = point.x + "px";
    node.style.top = point.y + "px";
    node.style.width = size + "px";
    node.style.height = size + "px";
    node.style.setProperty("--cn-tilt", `${(seed * 10 - 5).toFixed(1)}deg`);

    const cover = document.createElement("span");
    cover.className = "cn-cover";
    node._loadCover = () => {
      if (!song.pic || cover.dataset.loaded) return;
      cover.dataset.loaded = "1";
      cover.style.backgroundImage = `url("${coverUrl(song.pic, 320)}")`;
    };

    const play = document.createElement("span");
    play.className = "cn-play";
    play.innerHTML = `${svgIcon("play")}${svgIcon("pause")}`;

    const meta = document.createElement("span");
    meta.className = "cn-meta";
    const name = document.createElement("b");
    name.className = "cn-name";
    name.textContent = song.name || "未知歌曲";
    const artist = document.createElement("i");
    artist.className = "cn-artist";
    artist.textContent = song.artist || "";
    meta.append(name, artist);

    const index = document.createElement("span");
    index.className = "cn-index";
    index.textContent = String(i + 1).padStart(2, "0");

    const wallSource = songSource(song);
    if (wallSource && wallSource !== "wyy") {
      const badge = document.createElement("span");
      badge.className = `cn-src src-${wallSource}`;
      badge.textContent = wallSource;
      node.appendChild(badge);
    }

    node.append(cover, play, meta, index);
    canvas.appendChild(node);
    wall._nodeByIndex.set(i, node);
    registerWallCard(wall, node.dataset.key, node);
    if (coverObserver) coverObserver.observe(node);
    else node._loadCover?.();
    if (i === state.index) node._loadCover?.();
    return node;
  };
  wall._ensureNode = createNode;

  const updateWindow = () => {
    wall._windowRaf = 0;
    if (!wall.isConnected || !wall.clientWidth) return;
    const margin = Math.max(420, wall.clientWidth * 0.35);
    const keepMargin = margin + 340;
    const left = wall.scrollLeft;
    const top = wall.scrollTop;
    const right = left + wall.clientWidth;
    const bottom = top + wall.clientHeight;
    const visible = new Set();
    const keep = new Set();
    if (state.index >= 0 && state.index < n) {
      visible.add(state.index);
      keep.add(state.index);
    }
    for (let i = 0; i < n; i++) {
      const p = points[i];
      const inKeep =
        p.x >= left - keepMargin &&
        p.x <= right + keepMargin &&
        p.y >= top - keepMargin &&
        p.y <= bottom + keepMargin;
      if (!inKeep) continue;
      keep.add(i);
      if (
        p.x >= left - margin &&
        p.x <= right + margin &&
        p.y >= top - margin &&
        p.y <= bottom + margin
      ) {
        visible.add(i);
      }
    }
    for (const [i, node] of Array.from(wall._nodeByIndex)) {
      if (keep.has(i)) continue;
      if (coverObserver) coverObserver.unobserve(node);
      unregisterWallCard(wall, node);
      node.remove();
      wall._nodeByIndex.delete(i);
      if (wall._activeCards && wall._activeCards.includes(node)) {
        wall._activeCards = wall._activeCards.filter((card) => card !== node);
      }
    }
    for (const i of visible) createNode(i);
    const active = wall._nodeByIndex.get(state.index);
    if (active) {
      active.classList.add("active");
      wall._activeCards = [active];
      active._loadCover?.();
    }
  };
  wall._updateWindow = updateWindow;

  const scheduleWindow = () => {
    if (wall._windowRaf) return;
    wall._windowRaf = requestAnimationFrame(updateWindow);
  };
  wall.addEventListener("scroll", scheduleWindow, { passive: true });

  wall.addEventListener("click", (e) => {
    if (wall._dragMoved) return;
    const node = e.target.closest(".constellation-node");
    if (!node || node.parentElement !== canvas) return;
    const index = Number(node.dataset.i);
    if (!Number.isFinite(index)) return;
    const current = state.playlist[state.index];
    if (current && songKey(current) === node.dataset.key) {
      $play?.click();
      return;
    }
    wall._play(index);
  });

  wall.addEventListener("contextmenu", (e) => {
    const node = e.target.closest(".constellation-node");
    if (!node || node.parentElement !== canvas) return;
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(
      e.clientX,
      e.clientY,
      node._song,
      Number(node.dataset.i),
      songs,
      { onPlay: wall._play },
      container,
    );
  });

  bindWallPan(wall, "both");

  let initTries = 0;
  const initWall = () => {
    if (!wall.isConnected) return;
    if (!wall.clientWidth || !wall.clientHeight) {
      if (initTries++ < 10) requestAnimationFrame(initWall);
      return;
    }
    if (state.index >= 0 && points[state.index]) {
      const p = points[state.index];
      wall.scrollLeft = Math.max(
        0,
        Math.min(wall.scrollWidth - wall.clientWidth, p.x - wall.clientWidth / 2),
      );
      wall.scrollTop = Math.max(
        0,
        Math.min(wall.scrollHeight - wall.clientHeight, p.y - wall.clientHeight / 2),
      );
    } else {
      wall.scrollLeft = Math.max(0, (wallW - wall.clientWidth) / 2);
      wall.scrollTop = Math.max(0, (wallH - wall.clientHeight) / 2);
    }
    updateWindow();
    if (state.index >= 0) syncConstellationActive(wall, true);
    syncWallPlayIcons();
  };
  requestAnimationFrame(initWall);
}

function syncConstellationActive(wall, instant = false) {
  if (!wall) return;
  applyCurrentCoverThemeColor();
  const song = state.playlist[state.index];
  const key = song ? songKey(song) : "";
  const point = wall._points && wall._points[state.index];
  if (!point) {
    wall._updateWindow?.();
    syncWallPlayIcons();
    return;
  }
  const active =
    wall._nodeByIndex?.get(state.index) || wall._ensureNode?.(state.index);
  if (!active) {
    wall._updateWindow?.();
    syncWallPlayIcons();
    return;
  }
  for (const card of wall._activeCards || []) {
    if (card !== active) {
      card.classList.remove("active");
      card.classList.remove("is-playing");
    }
  }
  active.classList.add("active");
  wall._activeCards = [active];
  active._loadCover?.();
  if (active.dataset.pic) {
    getCoverColor(active.dataset.pic).then((color) => {
      if (!color || !active.classList.contains("active")) return;
      active.style.setProperty("--node-accent", color);
    });
  }
  wall._updateWindow?.();
  if (wall._centeredKey === key) {
    syncWallPlayIcons();
    return;
  }
  wall._centeredKey = key;
  if (!wall.clientWidth || !wall.clientHeight) {
    syncWallPlayIcons();
    return;
  }
  const maxLeft = Math.max(0, wall.scrollWidth - wall.clientWidth);
  const maxTop = Math.max(0, wall.scrollHeight - wall.clientHeight);
  const left = Math.min(maxLeft, Math.max(0, point.x - wall.clientWidth / 2));
  const top = Math.min(maxTop, Math.max(0, point.y - wall.clientHeight / 2));
  if (instant === true) {
    wall.scrollLeft = left;
    wall.scrollTop = top;
    wall._updateWindow?.();
  } else {
    wall.scrollTo({ left, top, behavior: "smooth" });
    wall._updateWindow?.();
  }
  syncWallPlayIcons();
}


function renderShelfWall(container = $list, songs = state.playlist, options = {}) {
  if (mosaicPanel?.parentNode) mosaicPanel.parentNode.removeChild(mosaicPanel);
  mosaicPanel = null;
  mosaicExpandedTile = null;
  mosaicParallaxLocked = false;
  mosaicLoadQueue = [];
  if (mosaicWordRafId) {
    cancelAnimationFrame(mosaicWordRafId);
    mosaicWordRafId = null;
  }

  ensureWallMascot();

  const wall = document.createElement("div");
  wall.className = "shelf-wall";
  wall._play = options.play || ((i) => playSong(i));
  wall._songs = songs;
  wall._centeredKey = "";
  wall._nodeByIndex = new Map();
  wall._cardByKey = new Map();
  wall._activeCards = [];
  wall._keyToIndex = new Map();
  for (let i = 0; i < songs.length; i++) {
    const key = songKey(songs[i]);
    if (!wall._keyToIndex.has(key)) wall._keyToIndex.set(key, i);
  }

  const head = document.createElement("div");
  head.className = "shelf-head";
  head.innerHTML = `<span>霆霓唱片架 · 私人曲库</span><span>${songs.length} 张 · 滚轮浏览</span>`;

  const feature = document.createElement("button");
  feature.type = "button";
  feature.className = "shelf-feature";
  feature.innerHTML = `
    <span class="shelf-feature-cover"></span>
    <span class="shelf-feature-copy">
      <span class="shelf-feature-kicker">NOW PLAYING</span>
      <strong class="shelf-feature-name"></strong>
      <span class="shelf-feature-artist"></span>
      <span class="shelf-feature-no"></span>
    </span>
    <span class="shelf-feature-play">${svgIcon("play")}</span>
  `;
  feature._cover = feature.querySelector(".shelf-feature-cover");
  feature._kicker = feature.querySelector(".shelf-feature-kicker");
  feature._name = feature.querySelector(".shelf-feature-name");
  feature._artist = feature.querySelector(".shelf-feature-artist");
  feature._no = feature.querySelector(".shelf-feature-no");
  feature._playUse = feature.querySelector(".shelf-feature-play use");
  feature.dataset.key = "";
  feature.addEventListener("click", () => {
    const current = state.playlist[state.index];
    if (current) {
      $play?.click();
      return;
    }
    if (wall._songs[0]) wall._play(0);
  });

  const scroll = document.createElement("div");
  scroll.className = "shelf-scroll";
  const stage = document.createElement("div");
  stage.className = "shelf-stage";
  scroll.appendChild(stage);
  wall._feature = feature;
  wall._featureHub = head.lastElementChild;
  wall._scroll = scroll;
  wall.append(head, feature, scroll);
  container.appendChild(wall);

  const cardH = 92;
  const rowGap = 14;
  const rowH = cardH + rowGap;
  const padX = 24;
  const padTop = 88;
  const padBottom = 100;
  let cols = 1;
  let cardW = 0;
  let rows = 0;

  const measure = () => {
    const w = scroll.clientWidth;
    cols = w >= 620 ? 2 : 1;
    cardW = Math.max(180, Math.floor((w - padX * 2 - 16 * (cols - 1)) / cols));
    rows = Math.ceil(songs.length / cols);
    stage.style.height = `${Math.max(padTop + padBottom, padTop + rows * rowH - rowGap + padBottom)}px`;
    wall._cols = cols;
    wall._cardW = cardW;
    wall._cardH = cardH;
    wall._rowH = rowH;
    wall._padTop = padTop;
    wall._padX = padX;
    wall._padBottom = padBottom;
    for (const [i, node] of wall._nodeByIndex) {
      node.style.left = `${padX + (i % cols) * (cardW + 16)}px`;
      node.style.top = `${padTop + Math.floor(i / cols) * rowH}px`;
      node.style.width = `${cardW}px`;
      node.style.height = `${cardH}px`;
    }
  };

  if (typeof ResizeObserver !== "undefined") {
    let resizeRaf = 0;
    const ro = new ResizeObserver(() => {
      if (!wall.isConnected) {
        ro.disconnect();
        return;
      }
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        measure();
        update();
        wall._centeredKey = "";
        syncShelfActive(wall, true);
      });
    });
    ro.observe(scroll);
    wall._resizeObserver = ro;
  }

  let coverObserver = null;
  if (typeof IntersectionObserver !== "undefined") {
    coverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target;
          card._loadCover?.();
          coverObserver.unobserve(card);
        }
      },
      { root: scroll, rootMargin: "0px 0px 220px 0px" },
    );
    wall._coverObserver = coverObserver;
  }

  const createCard = (i) => {
    const song = songs[i];
    const card = document.createElement("button");
    card.type = "button";
    card.className = "shelf-card";
    card.dataset.i = i;
    card.dataset.key = songKey(song);
    card.dataset.pic = song.pic || "";
    card._song = song;
    card.style.left = `${padX + (i % cols) * (cardW + 16)}px`;
    card.style.top = `${padTop + Math.floor(i / cols) * rowH}px`;
    card.style.width = `${cardW}px`;
    card.style.height = `${cardH}px`;

    const cover = document.createElement("span");
    cover.className = "shelf-cover";
    card._loadCover = () => {
      if (!song.pic || cover.dataset.loaded) return;
      cover.dataset.loaded = "1";
      cover.style.backgroundImage = `url("${coverUrl(song.pic, 360)}")`;
    };

    const info = document.createElement("span");
    info.className = "shelf-info";
    const no = document.createElement("span");
    no.className = "shelf-no";
    no.textContent = String(i + 1).padStart(3, "0");
    const name = document.createElement("strong");
    name.className = "shelf-name";
    name.textContent = song.name || "未知歌曲";
    const artist = document.createElement("span");
    artist.className = "shelf-artist";
    artist.textContent = song.artist || "";
    info.append(no, name, artist);

    const play = document.createElement("span");
    play.className = "shelf-play";
    play.innerHTML = svgIcon("play");
    card._playIcon = play.querySelector("use");

    card.append(cover, info, play);
    card.setAttribute("aria-label", `${song.name || "未知歌曲"} ${song.artist || ""}`.trim());
    stage.appendChild(card);
    wall._nodeByIndex.set(i, card);
    registerWallCard(wall, card.dataset.key, card);
    if (coverObserver) coverObserver.observe(card);
    else card._loadCover?.();
  };

  const update = () => {
    if (!wall.isConnected) return;
    const top = scroll.scrollTop;
    const first = Math.max(0, Math.floor((top - padTop) / rowH) - 2);
    const last = Math.min(rows - 1, Math.floor((top + scroll.clientHeight - padTop) / rowH) + 2);
    const keep = new Set();
    if (last >= first) {
      for (let r = first; r <= last; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          if (i < songs.length) keep.add(i);
        }
      }
    }
    for (const [i, node] of Array.from(wall._nodeByIndex)) {
      if (keep.has(i)) continue;
      coverObserver?.unobserve(node);
      unregisterWallCard(wall, node);
      node.remove();
      wall._nodeByIndex.delete(i);
    }
    for (const i of keep) {
      if (!wall._nodeByIndex.has(i)) createCard(i);
    }
    const active = wall._activeIndex >= 0 ? wall._nodeByIndex.get(wall._activeIndex) : null;
    if (active) active.classList.add("active");
  };
  wall._updateWindow = update;

  let scrollRaf = 0;
  scroll.addEventListener(
    "scroll",
    () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        update();
      });
    },
    { passive: true },
  );

  wall.addEventListener("click", (e) => {
    const card = e.target.closest(".shelf-card");
    if (!card) return;
    const index = Number(card.dataset.i);
    if (!Number.isFinite(index)) return;
    const current = state.playlist[state.index];
    if (current && songKey(current) === card.dataset.key) {
      $play?.click();
      return;
    }
    wall._play(index);
  });

  wall.addEventListener("contextmenu", (e) => {
    const card = e.target.closest(".shelf-card");
    if (!card) return;
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(
      e.clientX,
      e.clientY,
      card._song,
      Number(card.dataset.i),
      songs,
      { onPlay: wall._play },
      container,
    );
  });

  let initTries = 0;
  const initWall = () => {
    if (!wall.isConnected) return;
    if (!scroll.clientWidth || !scroll.clientHeight) {
      if (initTries++ < 12) requestAnimationFrame(initWall);
      return;
    }
    measure();
    update();
    syncShelfActive(wall, true);
  };
  requestAnimationFrame(initWall);
}

function syncShelfActive(wall, instant = false) {
  if (!wall) return;
  wall._updateWindow?.();
  if (!document.body.classList.contains("shelf-theme")) applyCurrentCoverThemeColor();
  const current = state.playlist[state.index];
  const key = current ? songKey(current) : "";
  const activeIndex = key ? wall._keyToIndex.get(key) ?? -1 : -1;
  wall._activeIndex = activeIndex;
  const card = activeIndex >= 0 ? wall._nodeByIndex.get(activeIndex) : null;
  const previous = wall._activeCards || [];
  for (const old of previous) {
    if (old !== card) old.classList.remove("active");
  }
  if (card) card.classList.add("active");
  wall._activeCards = card ? [card] : [];

  const feature = wall._feature;
  const featureHub = wall._featureHub;
  const shown = current || wall._songs[0] || null;
  const shownKey = shown ? songKey(shown) : "";
  if (feature && featureHub) {
    if (shownKey !== feature.dataset.key) {
      feature.dataset.key = shownKey;
      feature._cover.style.backgroundImage = shown?.pic ? `url("${coverUrl(shown.pic, 720)}")` : "";
      feature._name.textContent = shown?.name || "还没有正在播放的歌";
      feature._artist.textContent = shown?.artist || "";
      feature._kicker.textContent = current ? "NOW PLAYING" : shown ? "LIBRARY" : "";
      feature._no.textContent = activeIndex >= 0 ? `NO. ${String(activeIndex + 1).padStart(3, "0")}` : "";
      feature._song = shown;
    }
    const playing = isWallPlaying();
    feature.classList.toggle("is-playing", playing);
    feature._playUse?.setAttribute("href", playing ? "#ico-pause" : "#ico-play");
    featureHub.textContent = `${wall._songs.length} 张 · 滚轮浏览`;
  }

  if (activeIndex >= 0 && key && wall._centeredKey !== key) {
    const row = Math.floor(activeIndex / (wall._cols || 1));
    const target = wall._padTop + row * wall._rowH - Math.max(0, (wall._scroll.clientHeight - wall._cardH) / 2);
    wall._centeredKey = key;
    wall._scroll.scrollTo({ top: Math.max(0, target), behavior: instant ? "auto" : "smooth" });
  }
  syncWallPlayIcons();
}

function renderPosterWall(container = $list, songs = state.playlist, options = {}) {
  if (mosaicPanel?.parentNode) mosaicPanel.parentNode.removeChild(mosaicPanel);
  mosaicPanel = null;
  mosaicExpandedTile = null;
  mosaicParallaxLocked = false;
  mosaicLoadQueue = [];
  if (mosaicWordRafId) {
    cancelAnimationFrame(mosaicWordRafId);
    mosaicWordRafId = null;
  }

  const wall = document.createElement("div");
  wall.className = "poster-wall";
  wall._play = options.play || ((i) => playSong(i));
  wall._centeredKey = "";

  const top = document.createElement("div");
  top.className = "poster-wall-top";
  top.innerHTML = "<span>音乐墙 · 海报</span><span>滚轮 / 拖拽浏览</span>";

  const track = document.createElement("div");
  track.className = "poster-track";
  wall._cardByKey = new Map();
  wall._activeCards = [];

  wall.append(top, track);
  container.appendChild(wall);

  // 先建封面观察器，再分批创建卡片：上千首歌时不会一次性阻塞主线程
  let coverObserver = null;
  if (typeof IntersectionObserver !== "undefined") {
    coverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target;
          card._loadCover?.();
          coverObserver.unobserve(card);
        }
      },
      { root: wall, rootMargin: "0px 700px 0px 700px" },
    );
    wall._coverObserver = coverObserver;
  }

  bindWallCardClick(wall);
  bindWallPan(wall, "x");

  // 分批渲染：每帧最多创建 WALL_RENDER_CHUNK 张卡片
  let cursor = 0;
  const buildBatch = () => {
    if (!wall.isConnected) return; // 墙已被下一次渲染替换，停止追加
    const end = Math.min(songs.length, cursor + WALL_RENDER_CHUNK);
    for (; cursor < end; cursor++) {
      const song = songs[cursor];
      const card = document.createElement("button");
      card.type = "button";
      card.className = "poster-card";
      card.dataset.i = cursor;
      card.dataset.key = songKey(song);
      card.dataset.pic = song.pic || "";
      card._song = song;

      const cover = document.createElement("div");
      cover.className = "poster-cover";
      card._loadCover = () => {
        if (!song.pic || cover.dataset.loaded) return;
        cover.dataset.loaded = "1";
        cover.style.backgroundImage = `url("${coverUrl(song.pic, 520)}")`;
      };

      const play = document.createElement("span");
      play.className = "poster-play";
      play.innerHTML = svgIcon("play");
      card._playIcon = play.querySelector("use");

      const meta = document.createElement("span");
      meta.className = "poster-meta";
      const name = document.createElement("span");
      name.className = "poster-name";
      name.textContent = song.name || "未知歌曲";
      const artist = document.createElement("span");
      artist.className = "poster-artist";
      artist.textContent = song.artist || "";
      meta.append(name, artist);

      card.append(cover, play, meta);
      track.appendChild(card);
      registerWallCard(wall, card.dataset.key, card);
      if (coverObserver) coverObserver.observe(card);
      else card._loadCover?.();
    }
    if (cursor < songs.length) {
      // 墙宽还不完整，先只同步高亮/播放图标
      syncTrackWallActive(wall, true, false);
      requestAnimationFrame(buildBatch);
      return;
    }
    // 全部卡片就绪后，按完整宽度居中到当前播放卡片
    wall._centeredKey = "";
    syncTrackWallActive(wall, true);
  };
  buildBatch();
}

function renderMosaicWall(
  container = $list,
  songs = state.playlist,
  options = {},
) {
  // 球形排布：在大网格内用圆形轮廓，贪心把形状池塞进球里
  const n = songs.length;
  const AVG_CELLS = 2.875;
  let R = MOSAIC_CELL * Math.sqrt((Math.max(n, 1) * AVG_CELLS * 1.3) / Math.PI);
  R = Math.max(R, MOSAIC_CELL * 3);
  const wallW = Math.round(Math.max(window.innerWidth * 1.65, R * 2.6 + MOSAIC_CELL * 4));
  const wallH = Math.round(Math.max(window.innerHeight * 1.35, R * 2.6 + MOSAIC_CELL * 4));

  const wall = document.createElement("div");
  wall.className = "mosaic-wall";
  wall.style.width = wallW + "px";
  wall.style.height = wallH + "px";
  wall._play = options.play || ((i) => playSong(i));

  const cols = Math.ceil(wallW / MOSAIC_CELL);
  const rows = Math.ceil(wallH / MOSAIC_CELL);
  const ccx = (cols - 1) / 2;
  const ccy = (rows - 1) / 2;

  const SHAPE_POOL = [
    { w: 1, h: 1 },
    { w: 1, h: 1 },
    { w: 1, h: 1 },
    { w: 2, h: 1 },
    { w: 1, h: 2 },
    { w: 2, h: 2 },
    { w: 3, h: 2 },
    { w: 2, h: 3 },
  ];

  // 规范化一次即可：多次重试布局时复用，避免重复处理几百首歌
  const normSongs = songs.map((s) => normalizeSong(s));

  const tryLayout = (radius) => {
    const occ = new Uint8Array(cols * rows);
    const inDisc = new Uint8Array(cols * rows); // 1 = 位于圆形轮廓内
    const maxSize = new Uint8Array(cols * rows); // 该格允许的最大形状边长
    const cellR = radius / MOSAIC_CELL;
    const cellR2 = cellR * cellR;
    const discCells = [];
    for (let r = 0; r < rows; r++) {
      const dy = r - ccy;
      for (let c = 0; c < cols; c++) {
        const dx = c - ccx;
        const dist2 = dx * dx + dy * dy;
        if (dist2 > cellR2) continue;
        const idx = r * cols + c;
        inDisc[idx] = 1;
        // 预计算每个格子允许的最大尺寸，避免每次尝试都开方
        const ratio = Math.sqrt(dist2) / cellR;
        maxSize[idx] = ratio < 0.35 ? 3 : ratio < 0.7 ? 2 : 1;
        discCells.push([c, r]);
      }
    }
    for (let i = discCells.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [discCells[i], discCells[j]] = [discCells[j], discCells[i]];
    }

    const fits = (c0, r0, w, h) => {
      if (c0 < 0 || r0 < 0 || c0 + w > cols || r0 + h > rows) return false;
      for (let r = r0; r < r0 + h; r++) {
        const base = r * cols;
        for (let c = c0; c < c0 + w; c++) {
          const idx = base + c;
          if (occ[idx] || !inDisc[idx]) return false;
        }
      }
      return true;
    };
    const occupy = (c0, r0, w, h) => {
      for (let r = r0; r < r0 + h; r++) {
        for (let c = c0; c < c0 + w; c++) occ[r * cols + c] = 1;
      }
    };

    const placed = [];
    let cursor = 0;
    normSongs.forEach((song, i) => {
      const seed = mosaicSeed((song.name || "") + "|" + (song.artist || "") + "|" + i);
      const shape = SHAPE_POOL[Math.floor(seed * SHAPE_POOL.length) % SHAPE_POOL.length];
      for (let k = 0; k < discCells.length; k++) {
        const attempt = (cursor + k) % discCells.length;
        const [c0, r0] = discCells[attempt];
        // 越靠圆心允许的形状越大；直接用预计算结果，不再逐次求距离
        const limit = maxSize[r0 * cols + c0];
        let dw = Math.min(shape.w, limit);
        let dh = Math.min(shape.h, limit);
        let ok = false;
        while (dw >= 1 && dh >= 1) {
          if (fits(c0, r0, dw, dh)) {
            occupy(c0, r0, dw, dh);
            placed.push({ c: c0, r: r0, w: dw, h: dh, song, i });
            cursor = attempt;
            ok = true;
            break;
          }
          if (dw > 1 && dw >= dh) dw--;
          else if (dh > 1) dh--;
          else break;
        }
        if (ok) break;
      }
    });
    return placed;
  };

  let placed = tryLayout(R);
  for (let tries = 0; tries < 3 && placed.length < n; tries++) {
    R = Math.min(Math.min(wallW, wallH) / 2 - 12, R * 1.12);
    placed = tryLayout(R);
  }

  if (mosaicPanel && mosaicPanel.parentNode) {
    mosaicPanel.parentNode.removeChild(mosaicPanel);
  }
  mosaicExpandedTile = null;
  mosaicParallaxLocked = false;
  mosaicLoadQueue = [];

  const frag = document.createDocumentFragment();
  const tileGeom = [];
  wall._tileByKey = new Map();
  wall._activeTiles = [];

  placed.forEach((p) => {
    const tile = document.createElement("div");
    tile.className = "mosaic-tile";
    const w = p.w * MOSAIC_CELL - MOSAIC_GAP;
    const h = p.h * MOSAIC_CELL - MOSAIC_GAP;
    const x = p.c * MOSAIC_CELL + MOSAIC_GAP / 2;
    const y = p.r * MOSAIC_CELL + MOSAIC_GAP / 2;
    const key = songKey(p.song);
    tile.dataset.i = p.i;
    tile.dataset.key = key;
    tile._song = p.song;
    tile.dataset.pic = mosaicPicUrl(p.song.pic, 200);
    tile.dataset.picHd = mosaicPicUrl(p.song.pic, 520);
    tile.dataset.name = p.song.name || "未知歌曲";
    tile.dataset.artist = p.song.artist || "";
    tile.dataset.ox = x;
    tile.dataset.oy = y;
    tile.dataset.ow = w;
    tile.dataset.oh = h;
    tile.style.left = x + "px";
    tile.style.top = y + "px";
    tile.style.width = w + "px";
    tile.style.height = h + "px";

    // key 索引：切歌/恢复选中时直接取卡片，避免遍历上千张
    const sameKey = wall._tileByKey.get(key);
    if (sameKey) sameKey.push(tile);
    else wall._tileByKey.set(key, [tile]);

    const wallSource = songSource(p.song);
    if (wallSource && wallSource !== "wyy") {
      const wallBadge = document.createElement("span");
      wallBadge.className = `mosaic-src-badge src-${wallSource}`;
      wallBadge.textContent = wallSource;
      tile.appendChild(wallBadge);
    }

    // 卡片几何缓存在墙面对象上，视口剔除时直接遍历，无需 querySelectorAll
    tileGeom.push({ el: tile, x, y, w, h });
    frag.appendChild(tile);
  });
  wall._tiles = tileGeom;

  // 事件委托：几百张卡片共用一个 click/contextmenu 监听，避免逐个绑定闭包
  wall.addEventListener("click", (e) => {
    const tile = e.target.closest(".mosaic-tile");
    if (!tile || tile.parentElement !== wall) return;
    toggleMosaicExpand(tile, wall);
  });
  wall.addEventListener("contextmenu", (e) => {
    const tile = e.target.closest(".mosaic-tile");
    if (!tile || tile.parentElement !== wall) return;
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(
      e.clientX,
      e.clientY,
      tile._song,
      Number(tile.dataset.i),
      songs,
      { onPlay: wall._play },
      container,
    );
  });

  wall.appendChild(frag);
  container.appendChild(wall);
  mosaicCenterView(wall);
  updateMosaicVisible();
  restoreMosaicSelection();
}

// 从墙面索引/几何缓存里摘掉被移除的卡片
function unregisterMosaicTile(wall, tile) {
  const key = tile.dataset.key;
  const list = wall._tileByKey && wall._tileByKey.get(key);
  if (list) {
    const i = list.indexOf(tile);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) wall._tileByKey.delete(key);
  }
  if (wall._activeTiles) {
    const i = wall._activeTiles.indexOf(tile);
    if (i >= 0) wall._activeTiles.splice(i, 1);
  }
  if (wall._tiles) {
    const i = wall._tiles.findIndex((it) => it.el === tile);
    if (i >= 0) wall._tiles.splice(i, 1);
  }
}

// ================= 封面主色提取（当前播放卡片边框用） =================
const coverColorCache = new Map(); // url -> "rgb(...)"
const coverColorPending = new Map(); // url -> Promise

function getCoverColor(url) {
  if (!url) return Promise.resolve("");
  if (coverColorCache.has(url))
    return Promise.resolve(coverColorCache.get(url));
  if (coverColorPending.has(url)) return coverColorPending.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous"; // 网易云 CDN 允许跨域；失败则回退主题色
    img.onload = () => {
      try {
        const size = 16;
        const cv = document.createElement("canvas");
        cv.width = size;
        cv.height = size;
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        // 颜色量化投票，忽略过暗/过亮的像素
        const buckets = new Map();
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum < 26 || lum > 238) continue;
          const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          const item = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
          item.n++;
          item.r += r;
          item.g += g;
          item.b += b;
          buckets.set(key, item);
        }
        let best = null;
        buckets.forEach((item) => {
          if (!best || item.n > best.n) best = item;
        });
        if (!best) return resolve("");
        const r = best.r / best.n;
        const g = best.g / best.n;
        const b = best.b / best.n;
        // 稍微提亮，保证在深色背景上有对比
        const k = Math.min(1.5, 215 / Math.max(r, g, b, 1));
        resolve(
          `rgb(${Math.round(Math.min(255, r * k))}, ${Math.round(
            Math.min(255, g * k),
          )}, ${Math.round(Math.min(255, b * k))})`,
        );
      } catch (_) {
        resolve(""); // canvas 被污染（跨域限制）时回退主题色
      }
    };
    img.onerror = () => resolve("");
    img.src = url;
  }).then((c) => {
    coverColorCache.set(url, c);
    coverColorPending.delete(url);
    return c;
  });
  coverColorPending.set(url, p);
  return p;
}

function applyCoverThemeColor(color) {
  const m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(color || "");
  if (!m) return;
  const cover = [Number(m[1]), Number(m[2]), Number(m[3])];
  const violet = [141, 107, 255];
  const mix = cover.map((v, i) => Math.round(v * 0.35 + violet[i] * 0.65));
  const base = mix.map((v, i) => Math.round(v * 0.24 + [6, 7, 22][i] * 0.76));
  const style = document.body.style;
  style.setProperty("--kn-cover", color);
  style.setProperty("--kn-cover-mix", `rgb(${mix.join(", ")})`);
  style.setProperty("--kn-cover-base", `rgb(${base.join(", ")})`);
  style.setProperty("--kn-cover-glow", `rgba(${mix.join(", ")}, 0.40)`);
  style.setProperty("--kn-cover-glow-soft", `rgba(${mix.join(", ")}, 0.16)`);
}

function applyCurrentCoverThemeColor() {
  const song = state.playlist[state.index];
  if (!song?.pic) return;
  const pic = song.pic;
  getCoverColor(pic).then((color) => {
    if (!color) return;
    const current = state.playlist[state.index];
    if (!current || current.pic !== pic) return;
    applyCoverThemeColor(color);
  });
}

function markActiveRow() {
  const view = $list._songView;
  if (view) {
    view.setActive(state.index);
    view.reveal(state.index);
    $list._activeRow = null;
  } else {
    if ($list._activeRow) $list._activeRow.classList.remove("active");
    let activeRow = null;
    if (state.index >= 0) {
      activeRow = $list.querySelector(`.song[data-i="${state.index}"]`);
      if (activeRow) {
        activeRow.classList.add("active");
        activeRow.scrollIntoView({ block: "nearest" });
      }
    }
    $list._activeRow = activeRow;
  }
  // 音乐墙：同步高亮当前播放的封面，用封面提取色做卡片边框
  // （流体背景色统一由 applyFluidColors 同源写入，这里不再单独设置）
  const curKey =
    state.index >= 0 && state.playlist[state.index]
      ? songKey(state.playlist[state.index])
      : "";
  // 通过 key 索引只取命中的卡片，不再遍历上千张 tile
  document.querySelectorAll(".mosaic-wall").forEach((wall) => {
    const prev = wall._activeTiles || [];
    const next =
      (curKey && wall._tileByKey && wall._tileByKey.get(curKey)) || [];
    for (const tile of prev) {
      if (!next.includes(tile)) tile.classList.remove("active");
    }
    for (const tile of next) {
      tile.classList.add("active");
      if (tile.dataset.pic) {
        getCoverColor(tile.dataset.pic).then((color) => {
          if (!color || !tile.classList.contains("active")) return;
          tile.style.setProperty("--tile-accent", color);
        });
      }
    }
    wall._activeTiles = next;
  });
  document
    .querySelectorAll(".poster-wall, .film-wall")
    .forEach((wall) => syncTrackWallActive(wall));
  document
    .querySelectorAll(".constellation-wall")
    .forEach((wall) => syncConstellationActive(wall));
  document
    .querySelectorAll(".shelf-wall")
    .forEach((wall) => syncShelfActive(wall));
  // 切歌后也要刷新放大卡片的播放/暂停图标：
  // 播放状态没变时（自动下一首、暂停中切歌）不会走 updatePlayButton
  syncMosaicPlayIcon();
  if ($playlistPanel && $playlistPanel.style.display !== "none") {
    renderPlaylistPanel();
    const active = $playlistList.querySelector(".pl-row.active");
    if (active) active.scrollIntoView({ block: "nearest" });
  }
  // 音乐墙：切歌/换歌单后让正在播放的卡片保持展开并居中
  restoreMosaicSelection();
}

// ================= 播放进度记忆 =================
const PLAY_POS_KEY = "mlbox:play_positions";
const MEMORY_PLAY_KEY = "mlbox:memory_play";
let playPosMapCache = null;
let lastStartedSongKey = "";
let lastPosSaveTime = 0;

function memoryPlayEnabled() {
  return localStorage.getItem(MEMORY_PLAY_KEY) !== "0";
}

function getPlayPosMap() {
  if (playPosMapCache) return playPosMapCache;
  try {
    playPosMapCache = JSON.parse(localStorage.getItem(PLAY_POS_KEY)) || {};
  } catch (e) {
    playPosMapCache = {};
  }
  return playPosMapCache;
}

function savePlayPosition(key, seconds) {
  if (!memoryPlayEnabled()) return;
  if (!key || !isFinite(seconds) || seconds < 1) return;
  const map = getPlayPosMap();
  map[key] = { p: Math.round(seconds), t: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > 300) {
    keys.sort((a, b) => map[a].t - map[b].t);
    while (keys.length > 300) delete map[keys.shift()];
  }
  try {
    localStorage.setItem(PLAY_POS_KEY, JSON.stringify(map));
  } catch (e) {}
}

function getSavedPlayPosition(song, durationSec) {
  if (!memoryPlayEnabled()) return 0;
  const rec = getPlayPosMap()[songKey(song)];
  const pos = rec && rec.p ? rec.p : 0;
  if (pos < 3) return 0;
  // 接近结尾就不恢复，避免一进来就跳下一首
  if (durationSec && pos > durationSec - 5) return 0;
  return pos;
}

// 同一次启动里连续播放同一首歌（重播）不恢复旧进度
function takeRestorePosition(song, durationSec) {
  const key = songKey(song);
  const same = key === lastStartedSongKey;
  lastStartedSongKey = key;
  if (same) return 0;
  return getSavedPlayPosition(song, durationSec);
}

function saveOutgoingPosition() {
  const song = state.playlist[state.index];
  if (!song) return;
  let pos = 0;
  if (biliMediaActive) {
    pos = audio.currentTime || 0;
  } else if (nativePollTimer || nativePlaying) {
    pos =
      nativeLastPos +
      (nativePlaying
        ? ((performance.now() - nativeLastPosTime) / 1000) * playerSpeed
        : 0);
  } else {
    pos = audio.currentTime || 0;
  }
  savePlayPosition(songKey(song), pos);
}

function restorePositionIfNeeded(song, songIdx) {
  let forced = null;
  if (pendingOutputResume && pendingOutputResume.idx === songIdx) {
    forced = pendingOutputResume.pos;
    pendingOutputResume = null;
  }
  const pos = forced != null ? forced : takeRestorePosition(song, nativeDuration);
  if (pos <= 0) return;
  tauriInvoke("audio_seek", { position: pos })
    .then(() => {
      if (state.index !== songIdx) return;
      nativeLastPos = pos;
      nativeLastPosTime = performance.now();
      playLyricAt(pos * 1000);
    })
    .catch(() => {});
}

// ================= B 站：后台播放视频文件（只取声音） =================
// 部分视频没有独立 DASH 音频流（或原生解码器不支持），直接让 WebView 播放
// 音视频合一的 mp4，复用现有 <audio> 引擎的播放/暂停/进度/歌词/音量逻辑。
let biliMediaActive = false;
// 切歌清理 B 站音频时，暂停事件不应把旧进度存到新歌上
let biliTeardown = false;
// 汽水音乐：用 WebView 的 <audio> 直接播放明文 m4a（rodio 对该格式支持不稳定）
let qishuiMediaActive = false;

// 当前是否真的在出声（原生引擎、B 站或汽水 <audio>）
function isPlaybackPlaying() {
  return (
    nativePlaying ||
    ((biliMediaActive || qishuiMediaActive) && !audio.paused)
  );
}

setInterval(() => {
  if (isPlaybackPlaying()) listenStats.tick(1);
}, 1000);

setInterval(() => {
  if (!document.hidden && currentPageName === "home") renderHomeStats();
}, 30000);

// 切歌/停止时彻底释放 B 站音频
function stopBiliMedia() {
  if (!biliMediaActive) return;
  biliMediaActive = false;
  biliTeardown = true;
  setTimeout(() => {
    biliTeardown = false;
  }, 1000);
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch (e) {}
  nativePlaying = false;
  nativePaused = false;
  document.body.classList.remove("playing");
  $playIcon.setAttribute("href", "#ico-play");
}

// 取视频流（durl mp4，音视频合一），交给 <audio> 后台播放
async function playBiliMedia(bvid, songIdx) {
  stopNativePolling();
  nativePauseSeq++;
  nativeSwitching = false;
  await tauriInvoke("audio_stop").catch(() => {});
  if (state.index !== songIdx) return;

  const song = state.playlist[songIdx];
  audio.pause();
  nativePlaying = false;
  nativePaused = false;
  nativeLastPos = 0;
  nativeLastPosTime = performance.now();
  nativeDuration = song ? song.duration || (song.dt ? song.dt / 1000 : 0) : 0;
  if (nativeDuration) $dur.textContent = fmtTime(nativeDuration);

  try {
    const raw = await tauriInvoke("bilibili_play_url", {
      bvid,
      cid: 0,
      mode: "video",
      qn: 64,
    });
    if (state.index !== songIdx) return;
    const info = JSON.parse(raw || "{}");
    if (!info.url) throw new Error("没有可用的播放地址");

    const restore = song ? takeRestorePosition(song, nativeDuration) : 0;
    audio.addEventListener(
      "loadedmetadata",
      () => {
        if (state.index !== songIdx || !biliMediaActive) return;
        const dur = audio.duration;
        if (Number.isFinite(dur) && dur > 0) {
          nativeDuration = dur;
          $dur.textContent = fmtTime(dur);
          tauriInvoke("audio_set_duration", { duration: dur }).catch(() => {});
        }
        if (restore > 0) {
          audio.currentTime = restore;
          playLyricAt(restore * 1000);
        }
      },
      { once: true },
    );

    biliMediaActive = true;
    audio.volume = currentVolume();
    audio.playbackRate = speeds[curSpeedIndex] || 1;
    audio.src = info.url;
    await audio.play();
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (state.index !== songIdx) return;
    biliMediaActive = false;
    updatePlayButton(false);
    showToast(`B站视频播放失败：${err}`, "err");
  }
}

// 播放/暂停统一入口：B 站走 <audio>，其余走原生引擎
function pausePlayback() {
  if (biliMediaActive || qishuiMediaActive) {
    audio.pause();
    return Promise.resolve();
  }
  return pauseNativeWithFade();
}

function resumePlayback() {
  if (biliMediaActive || qishuiMediaActive) {
    return audio.play().catch(() => {});
  }
  return resumeNativeWithFade();
}

function peekNextSong() {
  const list = state.playlist || [];
  if (!list.length || state.index < 0) return null;
  if (state.mode === "single") return { song: list[state.index], index: state.index };
  if (state.mode === "shuffle") return null;
  let idx = state.index + 1;
  if (idx >= list.length) {
    if (state.mode === "order") return null;
    idx = 0;
  }
  return { song: list[idx], index: idx };
}

function updateNextPreview() {
  const box = document.getElementById("next-preview");
  if (!box) return;
  const nextInfo = peekNextSong();
  const song = nextInfo?.song;
  const has = !!(song && (song.name || song.pic));
  box.hidden = !has;
  if (!has) {
    box.classList.remove("has-next");
    return;
  }
  box.classList.add("has-next");
  const cover = document.getElementById("next-cover");
  const title = document.getElementById("next-title");
  const src = coverUrl(song.pic, 160);
  if (cover) {
    cover.style.backgroundImage = src ? `url('${src}')` : "none";
    cover.classList.remove("np-swap");
    void cover.offsetWidth;
    cover.classList.add("np-swap");
  }
  if (title) {
    title.textContent = `${song.name || t("未知歌曲")}${song.artist ? ` · ${song.artist}` : ""}`;
  }
  box.dataset.index = String(nextInfo.index);
}

function handoffCover(oldImage, newImage) {
  const ghost = document.getElementById("cover-ghost");
  if (!ghost) return;
  if (!oldImage || oldImage === "none" || !newImage || oldImage === newImage) {
    ghost.classList.remove("cover-handoff");
    return;
  }
  ghost.style.backgroundImage = oldImage;
  ghost.classList.remove("cover-handoff");
  void ghost.offsetWidth;
  ghost.classList.add("cover-handoff");
  $cover.classList.remove("cover-in");
  void $cover.offsetWidth;
  $cover.classList.add("cover-in");
  clearTimeout(handoffCover.timer);
  handoffCover.timer = setTimeout(() => {
    ghost.classList.remove("cover-handoff");
    $cover.classList.remove("cover-in");
  }, 620);
}

// 歌曲交接：新歌词首次落地时做一次整体柔焦淡入，避免硬切
let lyricSongEntrancePending = false;
let lyricSongEntranceTimer = 0;
function markLyricSongHandoff() {
  lyricSongEntrancePending = !!$lyricPage?.classList.contains("open");
}
function playLyricSongEntrance() {
  if (!lyricSongEntrancePending) return;
  lyricSongEntrancePending = false;
  clearTimeout(lyricSongEntranceTimer);
  const el = $lyricLines;
  if (!el) return;
  el.classList.remove("lyric-song-in");
  void el.offsetWidth;
  el.classList.add("lyric-song-in");
  lyricSongEntranceTimer = setTimeout(() => {
    el.classList.remove("lyric-song-in");
  }, 420);
}

// ================= 播放核心 =================
function playSong(i, options = {}) {
  if (i < 0 || i >= state.playlist.length) return;
  const silentReload = !!options.silentReload;
  if (state.index !== i) {
    outputReloadPending = false;
    saveOutgoingPosition();
  }
  // 先停掉 B 站 / 汽水音乐的 <audio>（此时 state.index 仍是旧歌，进度会正确存到旧歌上）
  stopBiliMedia();
  stopQishuiMedia();
  state.index = i;
  updateNoSongClass();
  state.seeking = false;
  nativeDuration = 0;
  nativeLastPos =
    pendingOutputResume && pendingOutputResume.idx === i ? pendingOutputResume.pos : 0;
  const song = state.playlist[i];
  if (!options.keepHistory) {
    pushRecentSong(song);
    listenStats.start(song);
    logPlay(song, 0);
  }
  updateNextPreview();

  // 先设置封面和文字信息（强制清除再设置，避免浏览器缓存）
  const oldCoverImage = $cover.style.backgroundImage;
  if (!silentReload) {
    $cover.style.backgroundImage = "";
    $lpCover.style.backgroundImage = "";
  }
  const coverSrc = coverUrl(song.pic, 520);
  const pic = coverSrc ? `url('${coverSrc}')` : "none";
  $cover.style.backgroundImage = pic;
  $lpCover.style.backgroundImage = pic;
  if (!silentReload) {
    handoffCover(oldCoverImage, pic);
    markLyricSongHandoff();
  }
  // 歌词页无封面提取色时显示这张封面的模糊层
  document.getElementById("lyric-page")?.style.setProperty(
    "--lyric-cover-image",
    coverSrc ? `url('${coverSrc}')` : "none",
  );

  // 提取封面主色用于流体背景
  if (coverSrc) {
    extractCoverColors(coverSrc).then((colors) => {
      if (state.index === i) applyFluidColors(colors);
    });
  } else {
    applyFluidColors(null);
  }
  $name.textContent = song.name || "未知歌曲";
  $artist.textContent = song.artist || "";
  $lpName.textContent = song.name || "未知歌曲";
  $lpArtist.textContent = song.artist || "";
  if (!silentReload) {
    window.dispatchEvent(new Event("mlbox:track-change"));
    broadcastPluginEvent("track", {
      name: song.name || "",
      artist: song.artist || "",
      album: song.album || "",
    });
  }

  // 更新系统媒体会话
  updateMediaSession(song);

  // 更新播放栏喜欢按钮状态
  updatePlayerLikeBtn(song);
  // 网易云播放上报与私人 FM 续播
  scheduleNeteasePlayReport(song, i);
  if (state.curType === "fm") ensureFmQueue();

  markActiveRow();
  if (!silentReload) loadLyric(song);

  // 封面缺失时异步补全（网易云歌曲）
  if (!silentReload && !song.pic && song.url && song.url.startsWith("netease-url:")) {
    const coverId = song.url.replace("netease-url:", "");
    const coverIdx = state.index;
    tauriInvoke("netease_api", { type: "song", id: coverId })
      .then((txt) => {
        if (state.index !== coverIdx) return;
        const arr = JSON.parse(txt);
        if (Array.isArray(arr) && arr[0] && arr[0].pic) {
          song.pic = arr[0].pic;
          // 同步时长
          if (arr[0].dt && !nativeDuration) {
            nativeDuration = arr[0].dt / 1000;
            $dur.textContent = fmtTime(nativeDuration);
            tauriInvoke("audio_set_duration", {
              duration: nativeDuration,
            }).catch(() => {});
          }
          const pic520 = coverUrl(arr[0].pic, 520);
          $cover.style.backgroundImage = `url('${pic520}')`;
          $lpCover.style.backgroundImage = `url('${pic520}')`;
          updateMediaSession(song);
          extractCoverColors(coverUrl(arr[0].pic, 80)).then((colors) => {
            if (state.index === coverIdx) applyFluidColors(colors);
          });
        }
      })
      .catch(() => {});
  }

  if (song.url && song.url.startsWith("netease-url:")) {
    // 网易云歌曲：通过 Rust 后端获取真实 URL
    const id = song.url.replace("netease-url:", "");
    const songIdx = state.index;
    const cookie = getNeCookie();
    stopHtmlAudio();
    const urlPromise = cookie
      ? tauriInvoke("netease_url_with_cookie", { id, cookie })
      : tauriInvoke("netease_url", { id });
    urlPromise
      .then((realUrl) => {
        if (state.index !== songIdx) return;
        // 统一用 Rust 原生播放（EQ 也在 Rust 端处理）
        nativePlay(realUrl, songIdx, `ne_${id}`);
      })
      .catch((err) => {
        tip(`获取播放链接失败：${err}`, "err");
      });
  } else if (song.url && song.url.startsWith("qishui-url:")) {
    const id = song.url.replace("qishui-url:", "");
    const songIdx = state.index;
    stopHtmlAudio();
    tauriInvoke("qishui_audio_url", { id })
      .then((raw) => {
        if (state.index !== songIdx) return;
        const data = JSON.parse(raw || "{}");
        if (!data.url) throw new Error("没有可用的汽水播放地址");
        if (song.pic && !song.pic.startsWith("data:")) {
          tauriInvoke("qishui_proxy_image", { url: song.pic })
            .then((proxied) => {
              if (proxied && state.index === songIdx) {
                song.pic = proxied;
                updateMediaSession(song);
                $cover.style.backgroundImage = `url('${proxied}')`;
                $lpCover.style.backgroundImage = `url('${proxied}')`;
              }
            })
            .catch(() => {});
        }
        // 汽水 CDN 的明文 m4a 直接交给 WebView 播放：
        // rodio/symphonia 对这类 m4a 会初始化失败，而 <audio> 原生解码稳定。
        playQishuiThroughHtml(data.url, songIdx, id);
      })
      .catch((err) => {
        tip(`汽水音乐播放失败：${err}`, "err");
      });
  } else if (song.url && song.url.startsWith("kugou-url:")) {
    // 酷狗歌曲：交给音乐源插件解析真实播放地址
    const hash = song.url.replace("kugou-url:", "");
    const songIdx = state.index;
    const provider = musicProviderForSong(song);
    stopHtmlAudio();
    if (!provider) {
      tip("酷狗音乐插件未启用，无法播放", "err");
      return;
    }
    musicProviderCall(provider, "audio-url", {
      hash,
      albumId: song.albumId || 0,
      albumAudioId: song.albumAudioId || 0,
    })
      .then((raw) => {
        if (state.index !== songIdx) return;
        const data = JSON.parse(raw || "{}");
        if (!data.url) throw new Error("没有可用的播放地址");
        nativePlay(data.url, songIdx, `kg_${hash}_${data.quality || "auto"}`);
      })
      .catch((err) => {
        tip(`酷狗播放失败：${err}`, "err");
      });
  } else if (song.url && song.url.startsWith("bili:")) {
    // B 站视频：后台播放视频流出声（部分视频没有独立音频流）
    const bvid = song.url.replace("bili:", "");
    playBiliMedia(bvid, state.index);
  } else {
    // 本地文件或直接 URL — 统一用 Rust 原生播放
    const url = song.url || "";
    if (song.isLocal && song.localPath) {
      nativePlayFile(song.localPath, state.index);
    } else {
      nativePlay(url, state.index);
    }
  }
}

// 原生音量渐变（切歌、暂停时淡出，起播、继续时淡入，避免硬切爆音）
const FADE_ENABLED_KEY = "mlbox:fade_enabled";
let nativeFadeSeq = 0;
let nativePauseSeq = 0;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fadeEnabled() {
  return localStorage.getItem(FADE_ENABLED_KEY) !== "0";
}

function cancelNativeFade() {
  nativeFadeSeq++;
}

// 从 from 平滑过渡到 to（0~1），duration 为 0 时直接设置
async function fadeNativeVolumeTo(from, to, duration) {
  const seq = ++nativeFadeSeq;
  const start = Math.max(0, Math.min(1, Number(from) || 0));
  const end = Math.max(0, Math.min(1, Number(to) || 0));
  if (duration <= 0) {
    tauriInvoke("audio_set_volume", { volume: end }).catch(() => {});
    return;
  }
  const steps = Math.max(1, Math.round(duration / 16));
  for (let i = 1; i <= steps; i++) {
    await sleepMs(duration / steps);
    if (seq !== nativeFadeSeq) return;
    tauriInvoke("audio_set_volume", {
      volume: start + ((end - start) * i) / steps,
    }).catch(() => {});
  }
}

function fadeOutNative(duration = 200) {
  return fadeNativeVolumeTo(audio.volume, 0, fadeEnabled() ? duration : 0);
}

function fadeInNative(duration = 320) {
  return fadeNativeVolumeTo(0, audio.volume, fadeEnabled() ? duration : 0);
}

// 暂停：先淡出再真正暂停，避免突然静音
async function pauseNativeWithFade() {
  const seq = ++nativePauseSeq;
  if (nativePlaying && fadeEnabled()) {
    await fadeNativeVolumeTo(audio.volume, 0, 220);
  }
  if (seq !== nativePauseSeq) return;
  await tauriInvoke("audio_pause").catch(() => {});
  broadcastPluginEvent("playback", { state: "paused" });
}

// 继续播放：恢复后从 0 淡入
async function resumeNativeWithFade() {
  if (outputReloadPending) {
    outputReloadPending = false;
    pendingOutputResume = {
      idx: state.index,
      pos: Math.max(0, getPlayerPositionMs() / 1000 - 0.15),
    };
    playSong(state.index, { keepHistory: true, silentReload: true });
    return;
  }
  nativePauseSeq++;
  await tauriInvoke("audio_resume").catch(() => {});
  broadcastPluginEvent("playback", { state: "playing" });
  if (fadeEnabled()) {
    await tauriInvoke("audio_set_volume", { volume: 0 }).catch(() => {});
    fadeNativeVolumeTo(0, audio.volume, 260);
  } else {
    tauriInvoke("audio_set_volume", { volume: audio.volume }).catch(() => {});
  }
}

// Rust 原生播放 URL
async function nativePlay(url, songIdx, cacheKey) {
  audio.pause();
  stopNativePolling();
  nativeSwitching = true;
  if (nativeRetrySongIdx !== songIdx) {
    nativeRetrySongIdx = songIdx;
    nativeRetryAttempts = 0;
  }
  nativePauseSeq++;
  if (nativePlaying) await fadeOutNative(180);
  await tauriInvoke("audio_stop").catch(() => {});
  await syncEQToRust();
  // 起播前把记忆音量同步给原生引擎，新建 Sink 时即可带上正确音量
  const startVol = currentVolume();
  audio.volume = startVol;
  await tauriInvoke("audio_set_volume", { volume: startVol }).catch(() => {});
  tauriInvoke("audio_play_url", { url, cacheKey: cacheKey || null })
    .then(async () => {
      if (state.index !== songIdx) {
        nativeSwitching = false;
        return;
      }
      const song = state.playlist[songIdx];
      nativeDuration = song?.dt ? song.dt / 1000 : 0;
      if (!nativeDuration && song?.duration) nativeDuration = song.duration;
      console.log(
        "[PLAY] song.dt:",
        song?.dt,
        "nativeDuration:",
        nativeDuration,
        "url:",
        song?.url,
      );
      if (nativeDuration) {
        $dur.textContent = fmtTime(nativeDuration);
        tauriInvoke("audio_set_duration", { duration: nativeDuration }).catch(
          () => {},
        );
      } else if (song?.url?.startsWith("netease-url:")) {
        const id = song.url.replace("netease-url:", "");
        tauriInvoke("netease_api", { type: "song", id })
          .then((txt) => {
            if (state.index !== songIdx) return;
            try {
              const arr = JSON.parse(txt);
              console.log("[DURATION] API response:", arr[0]);
              if (Array.isArray(arr) && arr[0] && arr[0].dt) {
                nativeDuration = arr[0].dt / 1000;
                song.dt = arr[0].dt;
                $dur.textContent = fmtTime(nativeDuration);
                tauriInvoke("audio_set_duration", {
                  duration: nativeDuration,
                }).catch(() => {});
                console.log("[DURATION] set:", nativeDuration);
              }
            } catch (e) {}
          })
          .catch(() => {});
      } else {
        // 非网易云歌曲且无预置时长，从 Rust 解码器获取
        try {
          const rustDur = await tauriInvoke("audio_get_duration");
          if (rustDur) {
            nativeDuration = rustDur;
            $dur.textContent = fmtTime(nativeDuration);
          }
        } catch (e) {}
      }
      if (song) updateMediaSession(song);
      fadeInNative(320);
      setMediaSessionPlaybackState(true);
      updatePlayButton(true);
      nativeSwitching = false;
      nativePlayedThisTrack = false;
      nativeRetryAttempts = 0;
      nativeLoadStartedAt = performance.now();
      restorePositionIfNeeded(song || state.playlist[songIdx], songIdx);
      startNativePolling();
      prefetchNext();
      activeAudioRef = { songIdx, path: null, cacheKey: cacheKey || null };
      scheduleLocalAiForSong();
    })
    .catch((err) => {
      nativeSwitching = false;
      console.error("[nativePlay] 原生播放失败:", err);
      if (state.index !== songIdx) return;
      // 网易云：链接可能过期/被临时拒绝，用新链接重试，而不是直接静默失败
      if (cacheKey && cacheKey.startsWith("ne_")) {
        scheduleNeteaseRetry(songIdx, cacheKey.slice(3));
        return;
      }
      if (cacheKey && cacheKey.startsWith("qishui_")) {
        scheduleQishuiRetry(songIdx, cacheKey.slice(7));
        return;
      }
      // 其他来源回退到 WebView2
      audio.src = url;
      audio.play().catch(() => {});
    });
}

// 汽水音乐等明文音频优先完整下载后交给 Rust 解码，避免 CDN 渐进流兼容问题。
async function nativePlayBytes(audioData, songIdx, cacheKey) {
  if (!Array.isArray(audioData) || audioData.length === 0) {
    tip("汽水音乐音频数据为空", "err");
    return;
  }
  audio.pause();
  stopNativePolling();
  nativeSwitching = true;
  nativePauseSeq++;
  if (nativePlaying) await fadeOutNative(180);
  await tauriInvoke("audio_stop").catch(() => {});
  await syncEQToRust();
  const startVol = currentVolume();
  audio.volume = startVol;
  await tauriInvoke("audio_set_volume", { volume: startVol }).catch(() => {});
  tauriInvoke("audio_play_bytes", { data: audioData })
    .then(async () => {
      if (state.index !== songIdx) {
        nativeSwitching = false;
        return;
      }
      const song = state.playlist[songIdx];
      nativeDuration = Number(song?.duration) || 0;
      if (nativeDuration) {
        $dur.textContent = fmtTime(nativeDuration);
        tauriInvoke("audio_set_duration", { duration: nativeDuration }).catch(() => {});
      } else {
        try {
          const rustDur = await tauriInvoke("audio_get_duration");
          if (rustDur) {
            nativeDuration = rustDur;
            $dur.textContent = fmtTime(nativeDuration);
          }
        } catch (_) {}
      }
      if (song) updateMediaSession(song);
      fadeInNative(320);
      setMediaSessionPlaybackState(true);
      updatePlayButton(true);
      nativeSwitching = false;
      nativePlayedThisTrack = false;
      nativeRetryAttempts = 0;
      nativeLoadStartedAt = performance.now();
      restorePositionIfNeeded(song || state.playlist[songIdx], songIdx);
      startNativePolling();
      prefetchNext();
      activeAudioRef = { songIdx, path: null, cacheKey: cacheKey || null };
      scheduleLocalAiForSong();
    })
    .catch((err) => {
      nativeSwitching = false;
      if (state.index !== songIdx) return;
      if (cacheKey && cacheKey.startsWith("qishui_")) {
        scheduleQishuiRetry(songIdx, cacheKey.slice(7));
      } else {
        tip(`汽水音乐解码失败：${err}`, "err");
      }
    });
}

// 汽水音乐：用 WebView <audio> 播放取到的明文 m4a
function playQishuiThroughHtml(url, songIdx, id) {
  const song = state.playlist[songIdx];
  if (!song) return;
  qishuiMediaActive = true;
  nativeSwitching = false;
  nativePlaying = false;
  nativePaused = false;
  stopNativePolling();
  try {
    audio.pause();
  } catch (e) {}
  audio.src = url;
  audio.volume = currentVolume();
  audio.playbackRate = speeds[curSpeedIndex];
  const dur = Number(song.duration) || (song.dt ? song.dt / 1000 : 0);
  nativeDuration = dur || 0;
  if (dur) {
    $dur.textContent = fmtTime(dur);
    tauriInvoke("audio_set_duration", { duration: dur }).catch(() => {});
  }
  updateMediaSession(song);
  const pos = takeRestorePosition(song, dur);
  if (pos > 1) {
    audio.currentTime = pos;
    playLyricAt(pos * 1000);
  }
  audio.play().catch((err) => {
    if (state.index !== songIdx) return;
    qishuiMediaActive = false;
    const msg = err?.message || String(err);
    tip(`汽水音乐播放失败：${msg}`, "err");
  });
  activeAudioRef = { songIdx, path: null, cacheKey: `qishui_${id}` };
  nativeLoadStartedAt = performance.now();
}

// 网易云链接可能过期/被临时拒绝：重新取链接后重播
function scheduleQishuiRetry(songIdx, id) {
  if (state.index !== songIdx) return;
  nativeRetryAttempts += 1;
  if (nativeRetryAttempts > 3) {
    updatePlayButton(false);
    setMediaSessionPlaybackState(false);
    tip("汽水音乐暂时无法播放，请稍后重试", "err");
    return;
  }
  setTimeout(() => {
    if (state.index !== songIdx) return;
    tauriInvoke("qishui_audio_url", { id })
      .then((raw) => {
        if (state.index !== songIdx) return;
        const data = JSON.parse(raw || "{}");
        if (data.url) playQishuiThroughHtml(data.url, songIdx, id);
        else scheduleQishuiRetry(songIdx, id);
      })
      .catch(() => scheduleQishuiRetry(songIdx, id));
  }, 1200 * nativeRetryAttempts);
}

// 网易云链接可能过期/被临时拒绝：重新取链接后重播
function scheduleNeteaseRetry(songIdx, id) {
  if (state.index !== songIdx) return;
  nativeRetryAttempts += 1;
  if (nativeRetryAttempts > 3) {
    updatePlayButton(false);
    setMediaSessionPlaybackState(false);
    tip("这首歌暂时无法播放，请稍后重试", "err");
    return;
  }
  const delay = 1600 * nativeRetryAttempts;
  setTimeout(() => {
    if (state.index !== songIdx) return;
    const cookie = getNeCookie();
    const p = cookie
      ? tauriInvoke("netease_url_with_cookie", { id, cookie })
      : tauriInvoke("netease_url", { id });
    p.then((realUrl) => {
      if (state.index !== songIdx) return;
      nativePlay(realUrl, songIdx, `ne_${id}`);
    }).catch(() => scheduleNeteaseRetry(songIdx, id));
  }, delay);
}

// Rust 原生播放本地文件
async function nativePlayFile(path, songIdx) {
  audio.pause();
  stopNativePolling();
  nativeSwitching = true;
  nativePauseSeq++;
  if (nativePlaying) await fadeOutNative(180);
  await tauriInvoke("audio_stop").catch(() => {});
  await syncEQToRust();
  // 起播前把记忆音量同步给原生引擎，新建 Sink 时即可带上正确音量
  const startVol = currentVolume();
  audio.volume = startVol;
  await tauriInvoke("audio_set_volume", { volume: startVol }).catch(() => {});
  tauriInvoke("audio_play_file", { path })
    .then(async () => {
      if (state.index !== songIdx) {
        nativeSwitching = false;
        return;
      }
      const song = state.playlist[songIdx];
      nativeDuration = song?.dt ? song.dt / 1000 : 0;
      if (!nativeDuration && song?.duration) nativeDuration = song.duration;
      // 本地文件无预置时长时，从 Rust 解码器获取实际时长
      if (!nativeDuration) {
        try {
          const rustDur = await tauriInvoke("audio_get_duration");
          if (rustDur) nativeDuration = rustDur;
        } catch (e) {}
      }
      if (nativeDuration) {
        $dur.textContent = fmtTime(nativeDuration);
        tauriInvoke("audio_set_duration", { duration: nativeDuration }).catch(
          () => {},
        );
      }
      if (song) updateMediaSession(song);
      fadeInNative(320);
      setMediaSessionPlaybackState(true);
      updatePlayButton(true);
      nativeSwitching = false;
      nativePlayedThisTrack = false;
      nativeLoadStartedAt = performance.now();
      restorePositionIfNeeded(song || state.playlist[songIdx], songIdx);
      startNativePolling();
      prefetchNext();
      activeAudioRef = { songIdx, path, cacheKey: null };
      scheduleLocalAiForSong();
    })
    .catch(() => {
      nativeSwitching = false;
      // 回退到 WebView2
      const song = state.playlist[songIdx];
      if (song) {
        audio.src = song.url || "";
        audio.play().catch(() => {});
      }
    });
}

// 预取下一首到 Rust 磁盘缓存（网易云 / 酷狗歌曲都有稳定的 cacheKey）
// 目的：切歌时直接命中缓存，避免「先下载后播放」的等待
function prefetchNext() {
  if (state.mode === "shuffle") return; // 随机模式无法预测下一首，跳过
  if (!state.playlist.length || state.index < 0) return;
  let idx;
  if (state.mode === "single") {
    idx = state.index; // 单曲循环：预取自己
  } else {
    idx = (state.index + 1) % state.playlist.length;
    if (state.mode === "order" && idx <= state.index) return; // 顺序播放已到末尾
  }
  const song = state.playlist[idx];
  if (!song || song.isLocal || !song.url) return;
  if (song.url.startsWith("kugou-url:")) {
    const hash = song.url.replace("kugou-url:", "");
    const provider = musicProviderForSong(song);
    if (!provider) return;
    musicProviderCall(provider, "audio-url", {
      hash,
      albumId: song.albumId || 0,
      albumAudioId: song.albumAudioId || 0,
    })
      .then((raw) => {
        const data = JSON.parse(raw || "{}");
        if (!data.url) return;
        return tauriInvoke("audio_prefetch", {
          url: data.url,
          cacheKey: `kg_${hash}_${data.quality || "auto"}`,
        });
      })
      .catch(() => {});
    return;
  }
  if (song.url.startsWith("qishui-url:")) {
    const id = song.url.replace("qishui-url:", "");
    tauriInvoke("qishui_audio_url", { id })
      .then((raw) => {
        const data = JSON.parse(raw || "{}");
        if (data.url) {
          tauriInvoke("audio_prefetch", {
            url: data.url,
            cacheKey: `qishui_${id}`,
          }).catch(() => {});
        }
      })
      .catch(() => {});
    return;
  }
  if (!song.url.startsWith("netease-url:")) return; // 无稳定缓存键，跳过
  const id = song.url.replace("netease-url:", "");
  const cookie = getNeCookie();
  const p = cookie
    ? tauriInvoke("netease_url_with_cookie", { id, cookie })
    : tauriInvoke("netease_url", { id });
  p.then((realUrl) => {
    tauriInvoke("audio_prefetch", { url: realUrl, cacheKey: `ne_${id}` }).catch(
      () => {},
    );
  }).catch(() => {});
}

// 同步 EQ 参数到 Rust（返回 Promise，确保参数到达后再播放）
function syncEQToRust() {
  const gains = eqGains || EQ_PRESETS[curEQPreset];
  const qm = QUALITY_MODES[curQuality] || QUALITY_MODES.standard;
  return Promise.all([
    tauriInvoke("audio_set_eq", { enabled: eqOn, gains }),
    tauriInvoke("audio_set_quality", {
      low: qm.low,
      mid: qm.mid,
      high: qm.high,
    }),
    syncFxToRust(),
  ]).catch(() => {});
}

function next() {
  if (!state.playlist.length) return;
  if (state.mode === "shuffle") {
    const candidates = state.playlist
      .map((_, i) => i)
      .filter((i) => i !== state.index);
    const nextIdx = candidates.length
      ? candidates[Math.floor(Math.random() * candidates.length)]
      : state.index;
    playSong(nextIdx);
  } else {
    const nextIdx = (state.index + 1) % state.playlist.length;
    if (state.mode === "order" && nextIdx <= state.index) return;
    playSong(nextIdx);
  }
}

function prev() {
  if (!state.playlist.length) return;
  if (state.mode === "shuffle") {
    const candidates = state.playlist
      .map((_, i) => i)
      .filter((i) => i !== state.index);
    const nextIdx = candidates.length
      ? candidates[Math.floor(Math.random() * candidates.length)]
      : state.index;
    playSong(nextIdx);
  } else {
    playSong((state.index - 1 + state.playlist.length) % state.playlist.length);
  }
}

const modes = ["order", "loop", "single", "shuffle"];
const modeIcons = {
  order: "list",
  loop: "rotate",
  single: "1",
  shuffle: "shuffle",
};
const modeTips = {
  order: "顺序播放",
  loop: "列表循环",
  single: "单曲循环",
  shuffle: "随机播放",
};

function cycleMode() {
  const i = modes.indexOf(state.mode);
  state.mode = modes[(i + 1) % modes.length];
  if ($modeIcon)
    $modeIcon.setAttribute("href", `#ico-${modeIcons[state.mode]}`);
  if ($modeBtn) $modeBtn.title = t(modeTips[state.mode]);
  updateNextPreview();
}

// ================= 播放速度 =================
const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
const SPEED_KEY = "mlbox:speed";
let curSpeedIndex = 2; // 默认 1x

function applySpeed(rate, mood = true) {
  playerSpeed = rate > 0 ? rate : 1;
  audio.playbackRate = rate;
  // 实际出声的是 Rust 侧 rodio 引擎，必须同步到引擎才生效
  tauriInvoke("audio_set_speed", { speed: rate }).catch(() => {});
  emit("player://speed", { speed: playerSpeed }).catch(() => {});
  if ($spedBtn) {
    $spedBtn.textContent = rate === 1 ? "x1" : `x${rate}`;
    $spedBtn.title = `播放速度：${rate}x`;
  }
  if (mood) applySpeedMood(rate);
}
// ================= 倍速彩蛋 & 极端速度下的歌词情绪 =================
const SPEED_EGG = {
  0.5: ["0.5x：歌词已经开始打哈欠了…", "慢到歌词决定先睡一觉，醒了再唱"],
  0.75: ["0.75x：歌词放慢脚步，跟着深呼吸", "这个速度，歌词表示很养生"],
  1: ["x1：歌词松了口气，终于正常上班"],
  1.25: ["1.25x：歌词小跑起来", "1.25x：歌词系好了安全带"],
  1.5: ["1.5x：歌词开始小跑，字幕有点喘", "1.5x：歌词正在努力追赶节拍"],
  2: ["2.0x：太快了！歌词集体罢工 🪧", "2.0x：歌词表示跟不上，先罢工 3 秒"],
};
let speedEggTimer = 0;
let speedEggIdx = 0;
let lyricStrikeUntil = 0;
let lyricStrikePos = 0;
let lastStrikeAt = -1e9;

function speedMoodKind(rate) {
  if (rate <= 0.75) return "slow";
  if (rate >= 2) return "turbo";
  if (rate > 1) return "fast";
  return "";
}

function ensureSpeedEgg() {
  let el = document.getElementById("speed-egg");
  if (el) return el;
  const page = document.getElementById("lyric-page");
  if (!page) return null;
  el = document.createElement("div");
  el.id = "speed-egg";
  page.appendChild(el);
  return el;
}

function flashSpeedEgg(text, kind) {
  const el = ensureSpeedEgg();
  if (!el) return;
  el.textContent = text;
  el.className = `show ${kind || ""}`;
  clearTimeout(speedEggTimer);
  speedEggTimer = setTimeout(() => {
    el.className = kind || "";
  }, 3200);
}

function applySpeedMood(rate) {
  const page = document.getElementById("lyric-page");
  if (!page) return;
  page.classList.remove("speed-slow", "speed-fast", "speed-turbo");
  const kind = speedMoodKind(rate);
  if (kind) page.classList.add(`speed-${kind}`);

  // 2x 触发“歌词罢工”：暂停推进和切行，飘个牌子再回来（20 秒冷却，避免反复卡歌词）
  const now = performance.now();
  let struck = false;
  if (
    rate >= 2 &&
    !!allLyricLines.length &&
    now - lastStrikeAt > 20000 &&
    !lyricStrikeActive()
  ) {
    lastStrikeAt = now;
    lyricStrikePos = lyricPositionMs();
    lyricStrikeUntil = now + 3000;
    struck = true;
    page.classList.add("lyric-strike");
    showStrikeSign(3000);
    setTimeout(() => page.classList.remove("lyric-strike"), 3000);
  }

  if (struck) return; // 罢工时只留大牌子，不再叠顶部小弹窗
  const list = SPEED_EGG[rate];
  if (!list) return;
  let msg = list[speedEggIdx % list.length];
  speedEggIdx += 1;
  if (rate >= 2 && !struck) msg = "2.0x：歌词还在努力追赶，别催它";
  flashSpeedEgg(msg, kind);
}

function lyricStrikeActive() {
  return performance.now() < lyricStrikeUntil;
}

let strikeSignTimer = 0;

function showStrikeSign(ms = 3000) {
  const page = document.getElementById("lyric-page");
  if (!page) return;
  let el = document.getElementById("lyric-strike-sign");
  if (!el) {
    el = document.createElement("div");
    el.id = "lyric-strike-sign";
    el.innerHTML =
      '<span class="strike-emoji">🪧</span>' +
      '<b>2× 太快啦</b>' +
      '<small>歌词罢工中，等它喘口气…</small>';
    page.appendChild(el);
  }
  el.classList.remove("show");
  void el.offsetWidth;
  el.classList.add("show");
  clearTimeout(strikeSignTimer);
  strikeSignTimer = setTimeout(() => el.classList.remove("show"), ms);
}

function restoreSpeed() {
  const saved = parseInt(localStorage.getItem(SPEED_KEY), 10);
  if (saved >= 0 && saved < speeds.length) curSpeedIndex = saved;
  applySpeed(speeds[curSpeedIndex], false);
}

function cycleSpeed() {
  curSpeedIndex = (curSpeedIndex + 1) % speeds.length;
  const rate = speeds[curSpeedIndex];
  localStorage.setItem(SPEED_KEY, String(curSpeedIndex));
  applySpeed(rate);
}

// ================= 歌词（Visualizer 多模式系统） =================
let curLine = -1;
let allLyricLines = [];
// 本地 AI 开关（放前面：歌词渲染函数可能在脚本后半段的声明执行前被调用）
const MOOD_MODE_KEY = "mlbox:local_mood";
const ALIGN_MODE_KEY = "mlbox:local_align";
// 词级时间参数（放前面：播放早于设置面板初始化时也能读到）
const WORD_TIME_CFG_KEY = "mlbox:word_time_cfg";
// 生成期间按下的播放，生成完成后自动续播
let wtAutoResume = false;
// 已经生成失败的歌曲，避免自动续播后立刻重试形成死循环
const wtFailedSongs = new Set();

// 生成结束后恢复之前被压下的播放
function resumeAfterWordTime() {
  if (!wtAutoResume) return;
  wtAutoResume = false;
  if (!isPlaybackPlaying()) $play.click();
}
let moodMode = localStorage.getItem(MOOD_MODE_KEY) === "1";
const MOOD_ONNX_KEY = "mlbox:mood_onnx";
// YAMNet 融合开关（关闭后情绪分析只用纯 DSP）
let moodOnnxEnabled = localStorage.getItem(MOOD_ONNX_KEY) !== "0";
let alignMode = localStorage.getItem(ALIGN_MODE_KEY) !== "0";
let currentMood = null;
let moodBase = null;
let moodEqTimer = 0;
let moodToken = 0;
let alignToken = 0;
// 当前正在播放的音频来源，供 Rust 侧读取缓存/文件做分析
let activeAudioRef = null; // { songIdx, path, cacheKey }

const VIS_MODES = [
  { key: "off", label: "关闭（普通样式）" },
  { key: "flow", label: "流光" },
  { key: "classic", label: "Luminous" },
  { key: "tilt", label: "Tilt" },
  { key: "claddagh", label: "Claddagh" },
  { key: "pendolo", label: "Pendolo" },
  { key: "partita", label: "Partita 烟雾" },
  { key: "nebula", label: "Nebula 粒子星海" },
  { key: "glass", label: "Glass 液态玻璃" },
  { key: "aurora", label: "Aurora 极光光幕" },
  { key: "riser", label: "Riser 逐字上浮" },
  { key: "scatter", label: "Scatter 散字浮游" },
  { key: "shuttle", label: "Shuttle 穿梭飞行" },
  { key: "weave", label: "Weave 舞线" },
  { key: "typewriter", label: "Typewriter 打字数位" },
  { key: "tunnel", label: "Tunnel 字幕隧道" },
  { key: "accent", label: "Accent 重音加粗" },
  { key: "ink", label: "Ink 水墨晕开" },
  { key: "duo", label: "Duo 双轨对唱" },
  { key: "card", label: "Card 卡片翻页" },
];
const DISABLED_VIS_MODES = new Set([]);
const VIS_MODE_CLASSES = {
  off: "plain-lyric",
  flow: "",
  classic: "vis-mode vis-classic",
  tilt: "vis-mode vis-tilt",
  claddagh: "vis-mode vis-claddagh",
  pendolo: "vis-mode vis-pendolo",
  partita: "vis-mode vis-partita",
  nebula: "vis-mode vis-nebula",
  glass: "vis-mode vis-glass",
  aurora: "vis-mode vis-aurora",
  riser: "vis-mode vis-riser",
  scatter: "vis-mode vis-scatter",
  shuttle: "vis-mode vis-shuttle",
  weave: "vis-mode vis-weave",
  typewriter: "vis-mode vis-typewriter",
  tunnel: "vis-mode vis-tunnel",
  accent: "vis-mode vis-accent",
  ink: "vis-mode vis-ink",
  duo: "vis-mode vis-duo",
  card: "vis-mode vis-card",
};
// 硬件加速（WebGL 后端）总开关：关闭即回退到现有 DOM/Canvas2D 实现，效果可一键还原
const HW_ACCEL_KEY = "mlbox:hw_accel";
function hwAccelOn() {
  return localStorage.getItem(HW_ACCEL_KEY) !== "0";
}
let curVisMode = localStorage.getItem("mlbox:vis_mode") || "flow";
// 已下线的模式自动回落到流光：禁用值 + 非法值都拦住
if (
  DISABLED_VIS_MODES.has(curVisMode) ||
  !VIS_MODES.some((m) => m.key === curVisMode)
) {
  curVisMode = "flow";
  localStorage.setItem("mlbox:vis_mode", "flow");
}

let flowPage;
let visClassic, visTilt, visCladdagh, visPendolo, visPartita;
let visNebula, visGlass, visAurora, visRiser, visScatter, visShuttle, visWeave;
let visTypewriter, visTunnel;
let visAccent, visInk, visDuo, visCard;
// player://levels 的最新快照，供 WebGL 动效读取
let lastLevels = { level: 0, bass: 0, treble: 0, spectrum: [], wave: [] };

// AI 动态歌词 PV 状态（引擎在下方 PV 段落初始化，这里提前声明避免 TDZ）
const PV_AI_ON_KEY = "mlbox:pv_ai_on";
const PV_AI_CONFIGS_KEY = "mlbox:pv_ai_configs_v5";
// AI 样式功能暂时下线：后续会重新设计 AI 返回的样式结构。
// 期间保留设置面板入口（置灰占位），但不发起生成请求、不套用任何 AI 文字/装饰样式。
// 恢复整套 AI 动态歌词时，把下面改为 true 即可。
const AI_STYLE_ENABLED = false;
let aiPvLayer = null;
let pvAiConfig = null;
let pvAiBusy = false;
let pvAiReady = false;
let pvAiSerial = 0;
let pvAiOwnerKey = "";
let aiPvAutoTimer = 0;
let pvAiPending = false;

const flowGlowOn = () => localStorage.getItem("mlbox:flow_glow") !== "0";
const flowBlurOn = () => localStorage.getItem("mlbox:flow_blur") !== "0";

// ================= 歌词偏移 / 字号缩放 / 信息行过滤 =================
const LYRIC_OFFSET_KEY = "mlbox:lyric_offset";
const LYRIC_SCALE_KEY = "mlbox:lyric_scale";
const LYRIC_GAP_KEY = "mlbox:lyric_gap";
const LYRIC_ALIGN_KEY = "mlbox:lyric_align";
const LYRIC_WEIGHT_KEY = "mlbox:lyric_weight";
const LYRIC_FILTER_KEY = "mlbox:lyric_filter";
const LYRIC_FILTER_ON_KEY = "mlbox:lyric_filter_on";
const LRC_FONT_KEY = "mlbox:lyric_font";
const CUSTOM_FONT_KEY = "mlbox:custom_font_path";
const CUSTOM_FONT_NAME_KEY = "mlbox:custom_font_name";
const CUSTOM_FONT_TOKEN = "__custom__";
const CUSTOM_FONT_FAMILY = "ML Player Custom Font";
const CDN_FONTS_KEY = "mlbox:cdn_fonts";
const CDN_FONT_MAX = 12;
const LYRIC_BG_KEY = "mlbox:lyric_bg_path";
const LYRIC_BG_NAME_KEY = "mlbox:lyric_bg_name";
const LYRIC_BG_BLUR_KEY = "mlbox:lyric_bg_blur";
const LYRIC_BG_DIM_KEY = "mlbox:lyric_bg_dim";
const LRC_SIZE_KEY = "mlbox:lyric_font_size";
const WALL_LRC_SIZE_KEY = "mlbox:wall_lyric_font_size";
const DEFAULT_LRC_SIZE = 24;
const DEFAULT_WALL_LRC_SIZE = 36;
const MIN_LRC_SIZE = 16;
const MAX_LRC_SIZE = 48;
const MIN_WALL_LRC_SIZE = 16;
const MAX_WALL_LRC_SIZE = 80;
const LRC_SIZE_STEP = 2;
const DEFAULT_LYRIC_FILTER =
  "^(作词|作曲|编曲|制作人|出品人|监制|录音|混音|母带|统筹|发行|原唱|翻唱|词|曲)\\s*[:：]";

function getLyricOffsetMs() {
  const v = parseInt(localStorage.getItem(LYRIC_OFFSET_KEY), 10);
  return isNaN(v) ? 0 : v;
}

function getLyricScale() {
  const v = parseFloat(localStorage.getItem(LYRIC_SCALE_KEY));
  return isNaN(v) ? 1 : Math.min(1.4, Math.max(0.8, v));
}

// 加入偏移后的歌词时间轴位置（正偏移 = 歌词延后）
// 原生位置低频轮询且带 IPC 延迟，直接用会让逐字扫光回跳；播放中改用本地时钟推进，采样偏差只做缓慢校正，不产生回跳。
let lyricSmoothPos = 0;
let lyricSmoothAt = 0;

function lyricPositionMs() {
  if (lyricStrikeActive()) return Math.max(0, lyricStrikePos);
  // 壁纸窗的 getPlayerPositionMs 已做本地外推，直接用即可
  if (IS_PV_WALL) {
    return Math.max(0, getPlayerPositionMs() - getLyricOffsetMs());
  }
  const raw = Math.max(0, getPlayerPositionMs() - getLyricOffsetMs());
  const now = performance.now();
  const dt = now - lyricSmoothAt;
  const playing = nativeLastPos > 0 ? !nativePaused : !audio.paused;
  if (!playing || dt > 250 || Math.abs(raw - lyricSmoothPos) > 300) {
    lyricSmoothPos = raw;
    lyricSmoothAt = now;
    return raw;
  }
  lyricSmoothPos += dt * playerSpeed;
  lyricSmoothAt = now;
  const diff = raw - lyricSmoothPos;
  lyricSmoothPos += Math.max(-1.2, Math.min(1.2, diff * 0.06));
  return Math.max(0, lyricSmoothPos);
}

// 从后台回到前台时，先用播放器真实位置校准本地歌词时钟，
// 再恢复可视层，避免长时间无 rAF 后从旧位置缓慢追赶。
function syncLyricClockNow() {
  if (lyricStrikeActive() || IS_PV_WALL) return;
  lyricSmoothPos = Math.max(0, getPlayerPositionMs() - getLyricOffsetMs());
  lyricSmoothAt = performance.now();
}

function getLyricFilterRegex() {
  if (localStorage.getItem(LYRIC_FILTER_ON_KEY) === "0") return null;
  const src = localStorage.getItem(LYRIC_FILTER_KEY) || DEFAULT_LYRIC_FILTER;
  try {
    return new RegExp(src);
  } catch (e) {
    return null; // 用户正在输入不完整正则时先不过滤
  }
}

// 过滤 LRC 文本中的信息行（作词/作曲等），保留时间轴与空行
function filterLrcText(text) {
  const re = getLyricFilterRegex();
  if (!re) return text || "";
  const policy = getStaffPolicy();
  const filtered = filterStaffFromLrc(text, policy, getStaffDwellMs());
  return (filtered || "")
    .split("\n")
    .filter((line) => {
      const content = line.replace(/\[[^\]]*\]/g, "").trim();
      if (!content) return true;
      if (isStaffCreditLine(content)) return true;
      return !re.test(content);
    })
    .join("\n");
}

const LYRIC_BUFFER = 20;
let lyricRowHeight = 60;

// 普通歌词（关闭视觉样式）：全部 .ly 直接渲染，按活跃行居中滚动
function plainCenterLine(line) {
  const el = $lyricLines.querySelector(`.ly[data-i="${line}"]`);
  if (!el) return;
  // 当前行比容器正中略高 50px，视觉重心更靠上
  const half = $lyricScroll.clientHeight / 2 - 50;
  const center = el.offsetTop + el.offsetHeight / 2;
  $lyricLines.style.transform = `translateY(${half - center}px)`;
}

function plainSetActive(line) {
  $lyricLines.querySelectorAll(".ly.active").forEach((el) => {
    el.classList.remove("active");
  });
  const el = $lyricLines.querySelector(`.ly[data-i="${line}"]`);
  if (!el) return;
  el.classList.add("active");
  plainCenterLine(line);
}

function renderPlainLyrics(line) {
  $lyricLines.innerHTML = "";
  $lyricLines.style.paddingTop = "0px";
  $lyricLines.style.paddingBottom = "0px";
  if (!allLyricLines.length) {
    const p = document.createElement("p");
    p.className = "ly no";
    p.textContent = "当前歌曲暂无歌词";
    $lyricLines.appendChild(p);
    $lyricLines.classList.add("empty");
    $lyricLines.style.transform = "";
    return;
  }
  $lyricLines.classList.remove("empty");
  const frag = document.createDocumentFragment();
  allLyricLines.forEach((l, i) => frag.appendChild(createLyricEl(l, i)));
  $lyricLines.appendChild(frag);
  const idx = visLineIdx(line);
  if (idx >= 0) plainSetActive(idx);
  else $lyricLines.style.transform = "";
}

function findLineIndexByPos(posMs) {
  const lines = allLyricLines;
  if (!lines.length) return -1;
  if (posMs < lines[0].time) return -1;
  let lo = 0, hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].time <= posMs) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// 歌曲前奏阶段没有活跃行，回落到第一句，保证画面不空白
function visLineIdx(idx) {
  if (idx >= 0) return idx;
  return allLyricLines.length ? 0 : -1;
}

let aiPvScatterPreview = null;

function applyVisMode(modeKey) {
  if (!(modeKey in VIS_MODE_CLASSES)) return;
  // 用户手动换样式时接管控制权，AI 生成结束不再强行恢复垫场前的样式
  aiPvScatterPreview = null;
  curVisMode = modeKey;
  localStorage.setItem("mlbox:vis_mode", modeKey);

  // 停掉所有 visualizer
  try { flowPage?.pause(); } catch (e) {}
  try { visClassic?.pause(); } catch (e) {}
  try { visTilt?.pause(); } catch (e) {}
  try { visCladdagh?.pause(); } catch (e) {}
  try { visPendolo?.pause(); } catch (e) {}
  try { visPartita?.pause(); } catch (e) {}
  try { visNebula?.pause(); } catch (e) {}
  try { visGlass?.pause(); } catch (e) {}
  try { visAurora?.pause(); } catch (e) {}
  try { visRiser?.pause(); } catch (e) {}
  try { visScatter?.pause(); } catch (e) {}
  try { visShuttle?.pause(); } catch (e) {}
  try { visWeave?.pause(); } catch (e) {}
  try { visTypewriter?.pause(); } catch (e) {}
  try { visTunnel?.pause(); } catch (e) {}
  try { visAccent?.pause(); } catch (e) {}
  try { visInk?.pause(); } catch (e) {}
  try { visDuo?.pause(); } catch (e) {}
  try { visCard?.pause(); } catch (e) {}

  // 清旧 class + 加 lyric-mode
  document.body.className = document.body.className
    .replace(/vis-mode|vis-classic|vis-tilt|vis-claddagh|vis-pendolo|vis-partita|vis-nebula|vis-glass|vis-aurora|vis-riser|vis-scatter|vis-shuttle|vis-weave|vis-typewriter|vis-tunnel|vis-accent|vis-ink|vis-duo|vis-card|plain-lyric/g, "")
    .trim();
  // 只有歌词页真正打开时才加 lyric-mode，否则启动恢复模式会把主界面当成歌词页
  if ($lyricPage?.classList.contains("open")) {
    document.body.classList.add("lyric-mode");
  }
  let mc = VIS_MODE_CLASSES[modeKey];
  if (mc) document.body.className += " " + mc;  // 应用当前样式自己记住的字号，切换样式不会改动其他样式的字号
  applyLrcSize(getStoredLrcSize(modeKey));

  const posMs = lyricPositionMs();
  const realCurLine = findLineIndexByPos(posMs);
  // 歌曲前奏阶段 realCurLine 为 -1，此时先展示第一句，避免整片空白
  const targetLine = visLineIdx(realCurLine);

  if (modeKey === "off") {
    renderPlainLyrics(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "flow") {
    flowPage.start();
    if (allLyricLines.length) { flowPage.setLines(withVisTrans(allLyricLines)); flowPage.refreshWords(); }
    curLine = realCurLine;
  } else if (modeKey === "classic") {
    visClassic.start();
    if (allLyricLines.length) visClassic.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visClassic.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "tilt") {
    visTilt.start();
    if (allLyricLines.length) visTilt.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visTilt.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "claddagh") {
    visCladdagh.start();
    if (allLyricLines.length) visCladdagh.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visCladdagh.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "pendolo") {
    visPendolo.start();
    if (allLyricLines.length) visPendolo.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visPendolo.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "partita") {
    visPartita.start();
    if (allLyricLines.length) visPartita.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visPartita.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "nebula") {
    visNebula.start();
    if (allLyricLines.length) visNebula.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visNebula.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "glass") {
    visGlass.start();
    if (allLyricLines.length) visGlass.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visGlass.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "aurora") {
    visAurora.start();
    if (allLyricLines.length) visAurora.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visAurora.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "riser") {
    visRiser.start();
    if (allLyricLines.length) visRiser.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visRiser.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "scatter") {
    visScatter.start();
    if (allLyricLines.length) visScatter.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visScatter.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "shuttle") {
    const v = visShuttle;
    v.start();
    if (allLyricLines.length) v.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) v.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "weave") {
    visWeave.start();
    if (allLyricLines.length) visWeave.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visWeave.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "typewriter") {
    visTypewriter?.setParams(getLyricVisParams().typewriter);
    visTypewriter.start();
    if (allLyricLines.length) visTypewriter.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visTypewriter.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "tunnel") {
    visTunnel?.setParams(getLyricVisParams().tunnel);
    visTunnel.start();
    if (allLyricLines.length) visTunnel.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visTunnel.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "accent") {
    visAccent?.setParams(getLyricVisParams().accent);
    visAccent.start();
    if (allLyricLines.length) visAccent.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visAccent.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "ink") {
    visInk?.setParams(getLyricVisParams().ink);
    visInk.start();
    if (allLyricLines.length) visInk.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visInk.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "duo") {
    visDuo?.setParams(getLyricVisParams().duo);
    visDuo.start();
    if (allLyricLines.length) visDuo.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visDuo.highlightLine(targetLine);
    curLine = realCurLine;
  } else if (modeKey === "card") {
    visCard?.setParams(getLyricVisParams().card);
    visCard.start();
    if (allLyricLines.length) visCard.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visCard.highlightLine(targetLine);
    curLine = realCurLine;
  }

  syncVisStyleSelect();
  syncLyricVisPanel();
  syncAiPvTextMode();

  // 上面各分支会无条件 start() 对应引擎，包括"启动时恢复上次样式"的场景。
  // 歌词页没打开时（主页/音乐墙/设置页）必须立刻停掉，否则 rAF 会一直空转，
  // 持续占用主线程并制造抖动。壁纸窗/悬浮歌词窗始终需要动画。
  if (
    !$lyricPage?.classList.contains("open") &&
    !IS_FLOAT_WINDOW &&
    !IS_PV_WALL
  ) {
    pauseLyricVisualizers();
  }
}

// 切换样式时先淡出、换完再淡入，避免重排瞬间闪跳
let visSwitchTimer = 0;
let visSwitchCleanupTimer = 0;
function setVisMode(modeKey) {
  // 禁用模式统一拦截 —— 任何入口（下拉框 / gallery / localStorage / 壁纸窗同步）都走到这里
  if (DISABLED_VIS_MODES.has(modeKey)) {
    showToast("该模式暂时无法使用，请先更新至最新版本");
    return;
  }
  if (!(modeKey in VIS_MODE_CLASSES)) return;
  const animate =
    modeKey !== curVisMode && $lyricPage?.classList.contains("open");
  if (!animate) {
    applyVisMode(modeKey);
    return;
  }
  clearTimeout(visSwitchTimer);
  clearTimeout(visSwitchCleanupTimer);
  document.body.classList.add("vis-fade", "vis-fade-out");
  visSwitchTimer = setTimeout(() => {
    applyVisMode(modeKey);
    requestAnimationFrame(() => {
      document.body.classList.remove("vis-fade-out");
      visSwitchCleanupTimer = setTimeout(
        () => document.body.classList.remove("vis-fade"),
        240,
      );
    });
  }, 180);
}

flowPage = new FlowLyric($lyricLines, {
  mode: "page",
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
  onWordFocus: (el) => syncAiPvWordFocus(el),
});
flowPage.setEffects({ glow: flowGlowOn(), blur: flowBlurOn() });
// 不在模块加载时启动：由 applyVisMode 在歌词页真正打开时才启动，
// 否则应用一启动就会有一个 rAF 循环常驻，主页/音乐墙也跟着抖。

visClassic = new ClassicVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visClassic.pause();

visTilt = new TiltVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visTilt.pause();

visCladdagh = new CladdaghVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  onSeek: (ms) => seekToMs(ms),
});
visCladdagh.pause();

visPendolo = new PendoloVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  onSeek: (ms) => seekToMs(ms),
});
visPendolo.pause();

visPartita = new PartitaVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  onSeek: (ms) => seekToMs(ms),
});
visPartita.pause();

const webglOpts = {
  getPositionMs: lyricPositionMs,
  onSeek: (ms) => seekToMs(ms),
  getLevels: () => lastLevels,
};
visNebula = new NebulaVisualizer($lyricLines, webglOpts);
visNebula.pause();
visGlass = new GlassVisualizer($lyricLines, webglOpts);
visGlass.pause();
visAurora = new AuroraVisualizer($lyricLines, webglOpts);
visAurora.pause();
visRiser = new RiserVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visRiser.pause();
visScatter = new ScatterVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  getLevels: () => lastLevels,
  onSeek: (ms) => seekToMs(ms),
});
visScatter.pause();
visShuttle = new ShuttleVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visShuttle.pause();
visWeave = new WeaveVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visWeave.pause();

visTypewriter = new TypewriterVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visTypewriter.pause();

visTunnel = new TunnelVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  getLevels: () => lastLevels,
  onSeek: (ms) => seekToMs(ms),
});
visTunnel.pause();

visAccent = new AccentVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  getLevels: () => lastLevels,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visAccent.pause();

visInk = new InkVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visInk.pause();

visDuo = new DuoVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visDuo.pause();

visCard = new CardVisualizer($lyricLines, {
  getPositionMs: lyricPositionMs,
  wordsForLine: (line) => findKlyricWordsForLine(currentKlyricLines, line.time),
  onSeek: (ms) => seekToMs(ms),
});
visCard.pause();

const LYRIC_VIS_ENGINES = {
  flow: flowPage,
  classic: visClassic,
  tilt: visTilt,
  claddagh: visCladdagh,
  pendolo: visPendolo,
  partita: visPartita,
  nebula: visNebula,
  glass: visGlass,
  aurora: visAurora,
  riser: visRiser,
  scatter: visScatter,
  shuttle: visShuttle,
  weave: visWeave,
  typewriter: visTypewriter,
  tunnel: visTunnel,
  accent: visAccent,
  ink: visInk,
  duo: visDuo,
  card: visCard,
};

function pauseLyricVisualizers() {
  for (const engine of Object.values(LYRIC_VIS_ENGINES)) {
    try {
      engine?.pause();
    } catch (e) {}
  }
}

function resumeCurrentLyricVisualizer() {
  if (document.hidden) return;
  if (!$lyricPage?.classList.contains("open")) return;
  const engine = LYRIC_VIS_ENGINES[curVisMode];
  if (!engine) return;
  try {
    engine.start();
    if (curVisMode === "flow") {
      flowPage.refreshWords();
    } else if (curLine >= 0) {
      const target = visLineIdx(curLine);
      if (target >= 0) engine.highlightLine(target);
    }
  } catch (e) {}
}

// 启动时应用已保存的歌词样式
if (curVisMode !== "flow") {
  setTimeout(() => setVisMode(curVisMode), 500);
}

const LyricParser =
  window.Lyric ||
  class {
    setLyric() {}
    play() {}
    pause() {}
  };
const lrc = new LyricParser({
  onPlay: (line) => highlightLine(line),
  onSetLyric: (lines) => renderLyricLines(lines),
});

// 统一入口：歌词文本先过滤信息行，再交给解析器，保证行索引与 allLyricLines 对齐
const lrcRawSetLyric = lrc.setLyric.bind(lrc);
const lrcRawPlay = lrc.play.bind(lrc);
let currentRawLrcText = "";

function setLyricText(text) {
  currentRawLrcText = text || "";
  lrcRawSetLyric(filterLrcText(currentRawLrcText));
}

// 偏移在喂给解析器的时间上直接扣减（正偏移 = 歌词延后）
function playLyricAt(ms) {
  if (lyricStrikeActive()) return;
  lrcRawPlay(Math.max(0, (ms || 0) - getLyricOffsetMs()));
}

// 歌词抽换/切换样式后统一校准到播放头，调用点原本重复了 8 次同样的判断
function syncLyricToPlayhead() {
  if (nativePlaying || !audio.paused) playLyricAt(getPlayerPositionMs());
}

// 修改过滤规则后立即重放当前歌词文本
function refreshLyricFilter() {
  lrcRawSetLyric(filterLrcText(currentRawLrcText));
  if (nativePlaying || !audio.paused) {
    playLyricAt(getPlayerPositionMs());
  }
}

// 播放位置（毫秒）：原生引擎用 Rust 回报值 + 本地外推，HTML5 audio 直接读
function getPlayerPositionMs() {
  if (IS_PV_WALL) {
    // 壁纸窗位置来自主窗广播（100ms 一次），用本地时钟外推成连续值
    const elapsed = pvWallPlaying
      ? Math.max(0, performance.now() - pvWallPosAt) * pvWallSpeed
      : 0;
    return pvWallPosMs + elapsed;
  }
  if (nativePlaying || nativeLastPos > 0) {
    const elapsed =
      !nativePaused && nativeLastPosTime
        ? ((performance.now() - nativeLastPosTime) / 1000) * playerSpeed
        : 0;
    return (nativeLastPos + elapsed) * 1000;
  }
  return (audio.currentTime || 0) * 1000;
}

// 切歌/停止时彻底释放汽水音乐的 <audio>
function stopQishuiMedia() {
  if (!qishuiMediaActive) return;
  qishuiMediaActive = false;
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch (e) {}
  nativePlaying = false;
  nativePaused = false;
}

function seekToMs(ms) {
  const sec = ms / 1000;
  if (biliMediaActive || qishuiMediaActive) {
    audio.currentTime = sec;
    playLyricAt(ms);
    return;
  }
  tauriInvoke("audio_seek", { position: sec })
    .then(() => {
      nativeLastPos = sec;
      nativeLastPosTime = performance.now();
      playLyricAt(ms);
    })
    .catch(() => {});
}

// 把当前歌词状态广播给桌面悬浮歌词窗（无监听者时开销可忽略）
function broadcastLyricState() {
  if (IS_PV_WALL) return; // 壁纸窗只接收，避免事件回环
  const song = state.playlist[state.index];
  const palette =
    getComputedStyle(document.documentElement)
      .getPropertyValue("--blob-1")
      .trim() || "#7f5cff";
  emit("player://lyric", {
    song: song ? { name: song.name || "", artist: song.artist || "" } : null,
    lines: allLyricLines.map((l) => ({ time: l.time, text: l.text })),
    klyric: currentKlyricLines || null,
    palette,
    config: { glow: flowGlowOn(), blur: flowBlurOn(), gap: getLrcGap() },
    playing: nativePlaying || (biliMediaActive && !audio.paused),
    position: getPlayerPositionMs(),
    speed: playerSpeed,
  }).catch(() => {});
}

if (!IS_FLOAT_WINDOW) {
  // 悬浮窗就绪后重发一次当前歌词；悬浮窗按钮指令转发给主窗播放逻辑
  listen("float://ready", () => broadcastLyricState());
  // 桌面 PV 壁纸窗就绪后补发当前歌词
  listen("pvwall://ready", () => broadcastLyricState());
  listen("float://cmd", (e) => {
    const cmd = e.payload && e.payload.cmd;
    if (cmd === "prev") prev();
    else if (cmd === "next") next();
    else if (cmd === "toggle") $play.click();
    else if (cmd === "seek" && typeof e.payload.ms === "number")
      seekToMs(e.payload.ms);
    else if (cmd === "closed") syncFloatSettings(false);
  });
}

// 悬浮歌词开关状态回写（悬浮窗自己关闭时同步设置面板）
function syncFloatSettings(open) {
  localStorage.setItem("mlbox:float_lrc", open ? "1" : "0");
  const cb = document.getElementById("float-lrc-enabled");
  if (cb) cb.checked = open;
}

// ================= 桌面悬浮歌词窗初始化 =================
if (IS_FLOAT_WINDOW) {
  initFloatLyricWindow();
}

// ================= 桌面 PV 壁纸窗初始化 =================
// 复用主界面歌词页：隐藏其他界面，只保留歌词 + 粒子 + PV canvas
// 主窗广播的颜色/歌词 → 壁纸窗变量
// 壁纸窗配色缓存：只在真正变化时写 CSS 变量
let lastWallAccent = "";
let lastWallAccent2 = "";

function applyWallPalette(color) {
  const c =
    color ||
    localStorage.getItem("mlbox:pv_accent") ||
    "";
  if (!c) return;
  const root = document.documentElement.style;
  const c2 = localStorage.getItem("mlbox:pv_accent2") || "";
  // 只在配色真正变化时写 CSS 变量，避免定时同步导致整页样式重算
  if (c !== lastWallAccent) {
    lastWallAccent = c;
    root.setProperty("--blob-1", c);
    root.setProperty("--pv-accent", c);
  }
  if (c2 && c2 !== lastWallAccent2) {
    lastWallAccent2 = c2;
    root.setProperty("--pv-accent-2", c2);
  }
  // 桌面壁纸窗同步封面颜色主题（配色存在 localStorage，与主窗共享）
  applyThemeGradient(null);
}

function wallLrcText(lines) {
  return lines
    .filter((l) => l && typeof l.time === "number")
    .map((l) => `[${formatLrcTime(l.time)}]${l.text || ""}`)
    .join("\n");
}

function initPvWallWindow() {
  document.body.classList.add(
    "pv-wall-mode",
    "lyric-mode",
    "pv-mode",
    "lrc-fullscreen",
  );
  const $page = document.getElementById("lyric-page");
  if ($page) $page.classList.add("open");
  applyWallPalette(null);
  syncPvRunning();

  // 与主窗保持同步：颜色、样式、字号、字体、行距、壁纸字号
  let wallFont = getStoredLrcFont();
  let wallSize = parseInt(localStorage.getItem(WALL_LRC_SIZE_KEY));
  if (isNaN(wallSize)) wallSize = DEFAULT_WALL_LRC_SIZE;
  applyCurrentLrcSize(wallSize);
  // 启动时 setVisMode 会用主窗字号覆盖一次，稍后再套回壁纸专用字号
  setTimeout(() => applyCurrentLrcSize(wallSize), 700);
  let wallParamsSig = "";
  let wallLayoutSig = "";
  let wallIntensitySig = "";
  setInterval(() => {
    if (document.hidden) return;
    applyWallPalette(null);
    // 可视化个性化参数实时跟随主窗（内容没变就不重复合并）
    const paramsSig = localStorage.getItem("mlbox:pv_params") || "";
    if (paramsSig !== wallParamsSig) {
      wallParamsSig = paramsSig;
      pvEngine?.setParams(getPvParams());
    }
    const mode = localStorage.getItem("mlbox:vis_mode") || "flow";
    if (mode !== curVisMode) {
      try {
        setVisMode(mode);
      } catch (e) {}
    }
    // 强度/行距/对齐/字重没变就不重复写 CSS 变量，避免无谓的样式重算
    const intensitySig = String(getVisIntensity());
    if (intensitySig !== wallIntensitySig) {
      wallIntensitySig = intensitySig;
      applyVisIntensity();
    }
    const layoutSig = `${getLrcGap()}|${getLrcAlign()}|${getLrcWeight()}`;
    if (layoutSig !== wallLayoutSig) {
      wallLayoutSig = layoutSig;
      applyLrcLayout();
    }
    const font = getStoredLrcFont();
    if (font !== wallFont) {
      wallFont = font;
      applyLrcFont(font);
    }
    // 壁纸窗独立字号 —— 用 WALL_LRC_SIZE_KEY 覆盖主窗的各模式字号
    const sz = parseInt(localStorage.getItem(WALL_LRC_SIZE_KEY));
    const target = isNaN(sz) ? DEFAULT_WALL_LRC_SIZE : sz;
    if (target !== wallSize) {
      wallSize = target;
      applyCurrentLrcSize(target);
    }
  }, 1200);

  // 主窗广播的整份歌词：必须回灌给 lrc 解析器，onPlay 才会切行、各样式才会动
  listen("player://lyric", (event) => {
    const p = event.payload || {};
    if (typeof p.position === "number") {
      pvWallPosMs = p.position;
      pvWallPosAt = performance.now();
    }
    if (typeof p.playing === "boolean") pvWallPlaying = p.playing;
    if (typeof p.speed === "number" && p.speed > 0) pvWallSpeed = p.speed;
    currentKlyricLines = Array.isArray(p.klyric) ? p.klyric : null;
    const lines = Array.isArray(p.lines) ? p.lines : [];
    if (lines.length) {
      setLyricText(wallLrcText(lines));
      if (curVisMode === "flow" && flowPage) flowPage.refreshWords();
    } else {
      setLyricText("");
    }
    applyWallPalette(p.palette);
    playLyricAt(getPlayerPositionMs());
  }).catch(() => {});

  // 用主窗的播放进度驱动歌词与各 visualizer 的动画
  listen("player://progress", (event) => {
    const p = event.payload || {};
    if (typeof p.position === "number") {
      pvWallPosMs = p.position * 1000;
      pvWallPosAt = performance.now();
      playLyricAt(getPlayerPositionMs());
    }
  }).catch(() => {});

  // 播放/暂停：决定位置是否继续外推
  listen("player://state", (event) => {
    const p = event.payload || {};
    if (typeof p.playing === "boolean") pvWallPlaying = p.playing;
  }).catch(() => {});

  // 倍速：外推也要按同样倍率推进，否则高倍速下歌词会越拖越远
  listen("player://speed", (event) => {
    const s = Number(event?.payload?.speed);
    pvWallSpeed = s > 0 ? s : 1;
  }).catch(() => {});

  emit("pvwall://ready", {}).catch(() => {});
}
if (IS_PV_WALL) setTimeout(initPvWallWindow, 0);

function initFloatLyricWindow() {
  document.body.classList.add("float-mode");
  const floatLines = document.getElementById("float-lines");
  const floatBar = document.getElementById("float-bar");
  if (!floatLines || !floatBar) return;

  let floatPos = 0; // 最近一次同步的播放位置（ms）
  let floatPosAt = 0; // 同步时刻的 performance.now()
  let floatPlaying = false;
  let floatKlyric = null;
  let floatLocked = false;
  let through = false; // 当前是否处于穿透态（本地跟踪，避免重复 invoke）

  const syncPos = (ms) => {
    floatPos = ms;
    floatPosAt = performance.now();
  };

  const flowFloat = new FlowLyric(floatLines, {
    mode: "float",
    getPositionMs: () =>
      Math.max(
        0,
        floatPos + (floatPlaying ? performance.now() - floatPosAt : 0) -
          getLyricOffsetMs(),
      ),
    wordsForLine: (line) => findKlyricWordsForLine(floatKlyric, line.time),
    onSeek: (ms) => emit("float://cmd", { cmd: "seek", ms }).catch(() => {}),
  });
  flowFloat.setEffects({ glow: flowGlowOn(), blur: flowBlurOn() });
  flowFloat.start();

  // 歌词行间距跟随主窗设置；悬浮窗更紧凑，按 0.6 缩放并限制上限
  const applyFloatGap = (gap) => {
    const g = Math.min(40, Math.max(8, Math.round((gap || 30) * 0.6)));
    document
      .getElementById("float-lines")
      ?.style.setProperty("--lrc-line-gap", g + "px");
    flowFloat.refresh();
  };
  applyFloatGap(getLrcGap());
  listen("float://gap", (e) => applyFloatGap(e.payload && e.payload.gap));

  const $floatTitle = document.getElementById("float-title");
  const $floatPlay = document.getElementById("float-play");
  const setPlayIcon = (playing) => {
    if ($floatPlay) $floatPlay.innerHTML = svgIcon(playing ? "pause" : "play");
  };

  // 主窗广播的歌词全量状态
  listen("player://lyric", (e) => {
    const p = e.payload || {};
    floatKlyric = p.klyric || null;
    flowFloat.setLines(p.lines || []);
    if (p.palette) {
      const root = document.documentElement.style;
      root.setProperty("--fl-lit", flowSweepColor(p.palette));
      root.setProperty("--fl-glow", rgbToRgba(flowSweepColor(p.palette), 0.5));
      root.setProperty("--fl-glow-soft", rgbToRgba(flowSweepColor(p.palette), 0.26));
    }
    if (p.config)
      flowFloat.setEffects({ glow: p.config.glow, blur: p.config.blur });
    if (p.config && typeof p.config.gap === "number") applyFloatGap(p.config.gap);
    floatPlaying = !!p.playing;
    flowFloat.setPlaying(floatPlaying);
    setPlayIcon(floatPlaying);
    if (typeof p.position === "number") syncPos(p.position);
    if ($floatTitle) {
      $floatTitle.textContent = p.song
        ? `${p.song.name}${p.song.artist ? " - " + p.song.artist : ""}`
        : "";
    }
  });

  listen("player://state", (e) => {
    floatPlaying = !!(e.payload && e.payload.playing);
    flowFloat.setPlaying(floatPlaying);
    setPlayIcon(floatPlaying);
  });

  // Rust 10Hz 进度广播（单位：秒）
  listen("player://progress", (e) => {
    const p = e.payload || {};
    if (typeof p.position === "number") syncPos(p.position * 1000);
  });

  emit("float://ready", {}).catch(() => {});

  // 控制按钮
  const cmd = (c) => emit("float://cmd", { cmd: c }).catch(() => {});
  document
    .getElementById("float-prev")
    ?.addEventListener("click", () => cmd("prev"));
  document
    .getElementById("float-next")
    ?.addEventListener("click", () => cmd("next"));
  $floatPlay?.addEventListener("click", () => cmd("toggle"));
  document.getElementById("float-close")?.addEventListener("click", () => {
    cmd("closed");
    tauriInvoke("float_lyric_hide").catch(() => {});
  });
  const $floatLock = document.getElementById("float-lock");
  $floatLock?.addEventListener("click", () => {
    floatLocked = !floatLocked;
    $floatLock.classList.toggle("on", floatLocked);
    if (!floatLocked) through = false; // 解锁后回到交互态，重新判定
    tauriInvoke("float_lyric_set_locked", { locked: floatLocked }).catch(
      () => {},
    );
  });

  // 拖拽条按住拖动窗口（按钮除外）
  floatBar.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    getCurrentWindow()
      .startDragging()
      .catch(() => {});
  });

  // 悬停穿透：光标离开拖拽条后穿透歌词空白区；
  // hot 把拖拽条矩形（CSS 逻辑像素）传给 Rust，光标回到条内才恢复交互
  const setThrough = (on) => {
    if (on === through || floatLocked) return;
    through = on;
    if (on) {
      const r = floatBar.getBoundingClientRect();
      tauriInvoke("float_lyric_set_click_through", {
        ignore: true,
        hot: [r.left, r.top, r.width, r.height],
      }).catch(() => {});
    } else {
      tauriInvoke("float_lyric_set_click_through", { ignore: false }).catch(
        () => {},
      );
    }
  };
  document.addEventListener("mousemove", (e) => {
    if (floatLocked) return;
    setThrough(!e.target.closest("#float-bar"));
  });
}

// ================= 歌词来源：本地多格式 / 在线回退 / 手动匹配 =================
const LYRIC_MATCH_KEY = "mlbox:lyric_match";
let lyricMatchMapCache = null;
const autoLyricTried = new Set();

function isPureMusicSong(song) {
  if (!song) return false;
  const manual = getManualLyricMatch(song);
  return !!manual?.pure;
}

function setSongPureMusic(song, pure) {
  if (!song) return;
  const map = getLyricMatchMap();
  const key = songKey(song);
  const current = map[key] || {};
  if (pure) {
    map[key] = { ...current, pure: true, t: Date.now() };
  } else if (current.pure) {
    delete current.pure;
    if (Object.keys(current).length <= 2) delete map[key];
  }
  try {
    localStorage.setItem(LYRIC_MATCH_KEY, JSON.stringify(map));
  } catch (_) {}
  autoLyricTried.delete(key);
}

function getLyricMatchMap() {
  if (lyricMatchMapCache) return lyricMatchMapCache;
  try {
    lyricMatchMapCache = JSON.parse(localStorage.getItem(LYRIC_MATCH_KEY)) || {};
  } catch (e) {
    lyricMatchMapCache = {};
  }
  return lyricMatchMapCache;
}

function getManualLyricMatch(song) {
  if (!song) return null;
  return getLyricMatchMap()[songKey(song)] || null;
}

function setManualLyricMatch(song, data) {
  if (!song || !data) return;
  const id =
    data.id ??
    (typeof data.lrc === "string" && data.lrc.startsWith("netease-lrc:")
      ? data.lrc.slice("netease-lrc:".length)
      : "");
  if (!id) return false;
  const map = getLyricMatchMap();
  const key = songKey(song);
  const previous = map[key] || {};
  map[songKey(song)] = {
    id: String(id),
    name: data.name || "",
    artist: data.artist || "",
    pure: !!previous.pure,
    t: Date.now(),
  };
  const keys = Object.keys(map);
  if (keys.length > 200) {
    keys.sort((a, b) => (map[a].t || 0) - (map[b].t || 0));
    while (keys.length > 200) delete map[keys.shift()];
  }
  try {
    localStorage.setItem(LYRIC_MATCH_KEY, JSON.stringify(map));
  } catch (e) {}
  return true;
}

function clearManualLyricMatch(song) {
  if (!song) return;
  const key = songKey(song);
  const map = getLyricMatchMap();
  delete map[key];
  try {
    localStorage.setItem(LYRIC_MATCH_KEY, JSON.stringify(map));
  } catch (e) {}
  // 允许恢复自动匹配时重新尝试在线搜索
  autoLyricTried.delete(key);
}

// SRT 字幕转 LRC（取时间轴 + 文本行）
function srtToLrc(text) {
  if (!text) return "";
  const out = [];
  const re = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->/;
  const blocks = text.split(/\r?\n\r?\n+/);
  for (const block of blocks) {
    const rows = block
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const idx = rows.findIndex((r) => re.test(r));
    if (idx < 0) continue;
    const m = rows[idx].match(re);
    const ms =
      (+m[1] * 3600 + +m[2] * 60 + +m[3]) * 1000 +
      Number((m[4] + "000").slice(0, 3));
    const body = rows
      .slice(idx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "");
    if (body) out.push(`[${formatLrcTime(ms)}]${body}`);
  }
  return out.join("\n");
}

// ASS / SSA 字幕转 LRC（只取 Dialogue 行的开始时间与文本）
function assToLrc(text) {
  if (!text) return "";
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^Dialogue:\s*(.*)$/i);
    if (!m) continue;
    const parts = m[1].split(",");
    if (parts.length < 10) continue;
    const t = parts[1].trim().match(/(\d+):(\d{2}):(\d{2})[.:](\d{1,2})/);
    if (!t) continue;
    const ms =
      (+t[1] * 3600 + +t[2] * 60 + +t[3]) * 1000 +
      Number((t[4] + "000").slice(0, 3));
    const body = parts
      .slice(9)
      .join(",")
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\N|\\n|\\h/g, " ")
      .trim();
    if (body) out.push(`[${formatLrcTime(ms)}]${body}`);
  }
  return out.join("\n");
}

// VTT 字幕转 LRC（支持 WebVTT 标准时间轴）
function vttToLrc(text) {
  const out = [];
  const blocks = String(text || "").split(/\r?\n\r?\n+/);
  for (const block of blocks) {
    const rows = block
      .split(/\r?\n/)
      .map((row) => row.trim())
      .filter(Boolean);
    const cue = rows.find((row) => /^\d{2}:\d{2}[\.,:]\d{3}\s+-->/.test(row) || /^\d{2}:\d{2}:\d{2}[.,]\d{3}\s+-->/.test(row));
    if (!cue) continue;
    const start = cue.split("-->")[0].trim();
    const match = start.match(/(?:(\d{2}):)?(\d{2}):(\d{2})[.,](\d{3})/);
    if (!match) continue;
    const hours = match[1] ? parseInt(match[1], 10) : 0;
    const ms =
      hours * 3600000 +
      parseInt(match[2], 10) * 60000 +
      parseInt(match[3], 10) * 1000 +
      parseInt(match[4], 10);
    const body = rows
      .slice(rows.indexOf(cue) + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .trim();
    if (body) out.push(`[${formatLrcTime(ms)}]${body}`);
  }
  return out.join("\n");
}

// 本地歌词：按优先级读取同名多格式 sidecar，最后使用扫描时读取的标签或文本歌词
function applyTtmlSidecar(ttml, txt) {
  currentTtmlText = txt;
  const lrcText = ttml
    .map((l) => `[${formatLrcTime(l.time)}]${l.text}`)
    .join("\n");
  currentTranslationMap = new Map();
  currentBackgroundMap = new Map();
  currentRomanMap = new Map();
  for (const line of ttml) {
    if (line.translation) currentTranslationMap.set(line.time, line.translation);
    if (line.background) currentBackgroundMap.set(line.time, line.background);
    if (line.romanization) currentRomanMap.set(line.time, line.romanization);
  }
  setLyricText(lrcText);
  currentKlyricLines = ttml
    .filter((l) => l.words && l.words.length)
    .map((l) => ({ time: l.time, end: l.end, words: l.words }));
  const song = state.playlist[state.index];
  logTtmlToDb(song, txt, ttml);
  flowPage.refreshWords();
  broadcastLyricState();
}

function logTtmlToDb(song, txt, ttml) {
  if (!song) return;
  const key = `${song.name || ""}|${song.artist || ""}|${song.localPath || song.url || ""}`;
  saveLyricRecord(key, {
    format: "ttml",
    source: "amll-ttml",
    raw: txt,
    lines: ttml,
    hasWordTiming: ttml.some((l) => l.words && l.words.length),
    translationCount: ttml.filter((l) => l.translation).length,
    backgroundCount: ttml.filter((l) => l.background).length,
    staffCount: ttml.filter((l) => l.staff).length,
  });
}

function saveLyricRecord(key, payload) {
  window.mlLibraryDb?.putLyric(key, payload);
}

async function loadLocalLyric(song, token) {
  if (isPureMusicSong(song)) {
    setLyricText("");
    broadcastLyricState();
    return;
  }
  const base = song.localPath ? song.localPath.replace(/\.[^.]+$/, "") : "";
  if (base) {
    for (const [ext, convert] of [
      ["lrc", (text) => text],
      ["vtt", vttToLrc],
    ]) {
      for (const path of [`${base}.t.${ext}`, `${base}.mp3.t.${ext}`]) {
        try {
          const txt = await tauriInvoke("read_local_file", { path });
          if (txt) {
            currentTranslationMap = parseTlyric(convert(txt));
            break;
          }
        } catch (_) {}
      }
      if (currentTranslationMap.size) break;
    }
    const lyricExts = (localStorage.getItem("mlbox:lyric_source_mode") || "auto") === "amll"
      ? ["ttml", "lrc", "vtt", "qrc", "yrc", "krc", "srt", "ass", "txt"]
      : ["lrc", "ttml", "vtt", "qrc", "yrc", "krc", "srt", "ass", "txt"];
    for (const ext of lyricExts) {
      let txt = "";
      for (const path of [`${base}.${ext}`, `${base}.mp3.${ext}`]) {
        try {
          txt = await tauriInvoke("read_local_file", { path });
          if (txt) break;
        } catch (_) {}
      }
      if (!txt) continue;
      if (token !== state.lrcToken) return;
      if (ext === "ttml") {
        const ttml = parseTtml(txt);
        if (!ttml || !ttml.length) continue;
        applyTtmlSidecar(ttml, txt);
      } else if (ext === "vtt") {
        const conv = vttToLrc(txt);
        if (!conv) continue;
        setLyricText(conv);
        currentKlyricLines = null;
      } else if (ext === "srt") {
        const conv = srtToLrc(txt);
        if (!conv) continue;
        setLyricText(conv);
        currentKlyricLines = null;
      } else if (ext === "ass") {
        const conv = assToLrc(txt);
        if (!conv) continue;
        setLyricText(conv);
        currentKlyricLines = null;
      } else if (ext === "yrc") {
        setLyricText(txt);
        currentKlyricLines = parseYrc(txt);
        flowPage.refreshWords();
      } else if (ext === "qrc" || ext === "krc") {
        setLyricText(txt);
        currentKlyricLines = null;
      } else {
        setLyricText(txt);
        currentKlyricLines = null;
      }
      syncLyricToPlayhead();
      return;
    }
  }
  if (token !== state.lrcToken) return;
  if (song.localLrcText) {
    const format = song.localLyricFormat || "lrc";
    if (format === "vtt") {
      setLyricText(vttToLrc(song.localLrcText));
    } else if (format === "srt") {
      setLyricText(srtToLrc(song.localLrcText));
    } else if (format === "ass") {
      setLyricText(assToLrc(song.localLrcText));
    } else if (format === "yrc") {
      setLyricText(song.localLrcText);
      currentKlyricLines = parseYrc(song.localLrcText);
      flowPage.refreshWords();
    } else if (format === "ttml") {
      const ttml = parseTtml(song.localLrcText);
      if (ttml?.length) {
        applyTtmlSidecar(ttml, song.localLrcText);
      } else {
        setLyricText(song.localLrcText);
      }
    } else {
      setLyricText(song.localLrcText);
    }
    syncLyricToPlayhead();
    return;
  }
  // 本地没有歌词：在线回退
  if ((localStorage.getItem("mlbox:lyric_source_mode") || "auto") === "local") {
    broadcastLyricState();
    return;
  }
  tryAutoOnlineLyric(song, token);
}

function normalizeSearchText(s) {
  return (s || "").toLowerCase().replace(/[^0-9a-z\u4e00-\u9fff]/g, "");
}

// 在线结果挑选：歌名必须一致或互相包含，歌手命中加分
function pickOnlineMatch(results, song) {
  if (!Array.isArray(results) || !results.length) return null;
  const target = normalizeSearchText(song && song.name);
  if (!target) return null;
  const artist = normalizeSearchText(song && song.artist);
  let best = null;
  let bestScore = 0;
  for (const item of results) {
    if (!item || !item.lrc) continue;
    const name = normalizeSearchText(item.name);
    let score = 0;
    if (name === target) score = 3;
    else if (name && (name.includes(target) || target.includes(name))) score = 2;
    else continue;
    if (artist && normalizeSearchText(item.artist).includes(artist)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

function applyNeteaseLyricById(id, token) {
  return tauriInvoke("netease_lrc_detail", { id })
    .then((jsonStr) => {
      if (token !== state.lrcToken) return;
      let obj;
      try {
        obj = JSON.parse(jsonStr);
      } catch {
        // 老后端返回纯字符串，降级处理
        setLyricText(jsonStr || "");
        syncLyricToPlayhead();
        return;
      }
      setLyricText(obj.lrc || "");
      currentTranslationMap = parseTlyric(obj.tlyric || "");
      currentKlyricLines =
        parseYrc(obj.yrc || "") || parseKlyric(obj.klyric || "");
      flowPage.refreshWords(); // 行已渲染、词级时间戳后到，重建词 span
      // 重新渲染普通歌词行以带上翻译副行
      if (curVisMode === "off" && allLyricLines.length) {
        renderPlainLyrics(curLine);
      }
      broadcastLyricState();
      syncLyricToPlayhead();
      return true;
    })
    .catch((err) => {
      if (token === state.lrcToken) {
        setLyricText("");
      }
      throw err;
    });
}

function applyQishuiLyric(id, token) {
  tauriInvoke("qishui_lrc_detail", { id })
    .then((jsonStr) => {
      if (token !== state.lrcToken) return;
      const obj = JSON.parse(jsonStr || "{}");
      const krcText = obj.klyric || "";
      const parsedKrc = krcText ? parseQishuiKrc(krcText) : null;
      if (parsedKrc?.lines?.length) {
        setLyricText(parsedKrc.lrcText);
        currentKlyricLines = parsedKrc.lines;
      } else {
        setLyricText(obj.pure ? "" : obj.lrc || "");
        currentKlyricLines =
          parseYrc(obj.yrc || "") || parseKlyric(obj.klyric || "");
      }
      currentTranslationMap = parseTlyric(obj.tlyric || "");
      flowPage.refreshWords();
      if (curVisMode === "off" && allLyricLines.length) {
        renderPlainLyrics(curLine);
      }
      broadcastLyricState();
      syncLyricToPlayhead();
    })
    .catch(() => {
      if (token === state.lrcToken) setLyricText("");
    });
}

// 酷狗歌词：插件已把 KRC 解成 lrc + 逐字 klyric
function applyKugouLyric(song, token) {
  const provider = musicProviderForSong(song);
  if (!provider) {
    setLyricText("");
    return;
  }
  const hash = String(song.lrc || "").replace("kugou-lrc:", "");
  musicProviderCall(provider, "lyric", {
    hash,
    name: song.name || "",
    artist: song.artist || "",
    duration: Math.round(Number(song.duration) || 0),
  })
    .then((raw) => {
      if (token !== state.lrcToken) return;
      const obj = JSON.parse(raw || "{}");
      setLyricText(obj.lrc || "");
      currentTranslationMap = parseTlyric(obj.tlyric || "");
      currentKlyricLines =
        parseYrc(obj.yrc || "") || parseKlyric(obj.klyric || "");
      flowPage.refreshWords();
      if (curVisMode === "off" && allLyricLines.length) {
        renderPlainLyrics(curLine);
      }
      broadcastLyricState();
      syncLyricToPlayhead();
    })
    .catch(() => {
      if (token === state.lrcToken) setLyricText("");
    });
}

// 解析翻译歌词为 time -> text 映射
function parseTlyric(tlyricText) {
  const map = new Map();
  if (!tlyricText) return map;
  for (const line of tlyricText.split("\n")) {
    const m = line.match(/^\[(\d+):(\d+)(?:[.:](\d+))?\](.*)$/);
    if (!m) continue;
    const min = parseInt(m[1], 10);
    const sec = parseInt(m[2], 10);
    const ms = m[3] ? parseInt(m[3].padEnd(3, "0").slice(0, 3), 10) : 0;
    const time = min * 60000 + sec * 1000 + ms;
    const text = (m[4] || "").trim();
    if (text) map.set(time, text);
  }
  return map;
}

// 本地无歌词时用「歌名 + 歌手」搜索网易云，只有同名命中才采用
async function tryAutoOnlineLyric(song, token) {
  if (!song || !song.name || isPureMusicSong(song)) return;
  const key = songKey(song);
  if (autoLyricTried.has(key)) return;
  autoLyricTried.add(key);
  const keyword = [song.name, song.artist].filter(Boolean).join(" ");
  try {
    const raw = await tauriInvoke("netease_search", { keyword, limit: 5 });
    if (token !== state.lrcToken) return;
    const hit = pickOnlineMatch(JSON.parse(raw), song);
    if (hit) {
      const id = String(hit.lrc).replace("netease-lrc:", "");
      await applyNeteaseLyricById(id, token);
      return;
    }

    // 网易云没有可靠命中时，回退到已启用的酷狗音乐插件
    const provider = activeMusicProvider || musicProviders[0] || null;
    if (!provider) return;
    const providerRaw = await musicProviderCall(provider, "search", {
      keyword,
      page: 1,
      pagesize: 10,
    });
    const results = JSON.parse(providerRaw || "[]");
    if (!Array.isArray(results) || token !== state.lrcToken) return;
    const providerHit = results.find((item) => {
      const name = normalizeSearchText(item?.name);
      const target = normalizeSearchText(song.name);
      if (!name || (name !== target && !name.includes(target) && !target.includes(name))) return false;
      const hash = item?.hash || item?.id || "";
      return !!String(hash);
    });
    if (!providerHit) return;
    const hash = String(providerHit.hash || providerHit.id || "");
    applyKugouLyric(
      { ...song, lrc: `kugou-lrc:${hash}`, provider: provider.plugin_id },
      token,
    );
  } catch (e) {}
}

function loadLyric(song) {
  const token = ++state.lrcToken;
  visRiser?.setAiStyle(null);
  visScatter?.setAiStyle(null);
  visShuttle?.setAiStyle(null);
  visWeave?.setAiStyle(null);
  setLyricText("");
  currentKlyricLines = null; // 每次切歌清空
  officialKlyricLines = null;
  currentTranslationMap = new Map();
  currentBackgroundMap = new Map();
  currentRomanMap = new Map();
  currentTtmlText = "";

  if (isPureMusicSong(song)) {
    setLyricText("");
    broadcastLyricState();
    return Promise.resolve(true);
  }

  if (song.manualTtmlText) {
    const ttml = parseTtml(song.manualTtmlText);
    if (ttml?.length) {
      applyTtmlSidecar(ttml, song.manualTtmlText);
      syncLyricToPlayhead();
      return Promise.resolve(true);
    }
  }

  if (!song.isLocal && (localStorage.getItem("mlbox:lyric_source_mode") || "auto") === "local") {
    setLyricText("");
    broadcastLyricState();
    return Promise.resolve(true);
  }

  // 手动匹配的歌词优先级最高
  const manual = getManualLyricMatch(song);
  if (manual && manual.id) {
    return applyNeteaseLyricById(manual.id, token);
  }

  if (song.isLocal) {
    loadLocalLyric(song, token);
    return;
  }

  if (!song.lrc) return;

  // 网易云歌词：拿完整详情（lrc + klyric 卡拉 OK 逐字 + tlyric）
  if (song.lrc.startsWith("netease-lrc:")) {
    applyNeteaseLyricById(song.lrc.replace("netease-lrc:", ""), token);
    return;
  }

  // 汽水音乐歌词
  if (song.lrc.startsWith("qishui-lrc:")) {
    applyQishuiLyric(song.lrc.replace("qishui-lrc:", ""), token);
    return;
  }

  // 酷狗歌词：音频源插件返回 LRC + KRC 逐字
  if (song.lrc.startsWith("kugou-lrc:")) {
    applyKugouLyric(song, token);
    return;
  }

  // 外部 URL 歌词
  httpGetText(song.lrc)
    .then((txt) => {
      if (token !== state.lrcToken) return;
      setLyricText(txt || "");
      syncLyricToPlayhead();
    })
    .catch(() => {
      if (token === state.lrcToken) setLyricText("");
    });
}

// ================= 歌词匹配弹窗 =================
let lyricMatchResults = [];
let lyricMatchSearchToken = 0;

const $lyricMatchOverlay = document.getElementById("modal-lyric-match");

function setLyricMatchStatus(msg) {
  const $st = document.getElementById("lyric-match-status");
  if ($st) $st.textContent = msg || "";
}

function renderLyricMatchResults() {
  const $list = document.getElementById("lyric-match-list");
  if (!$list) return;
  $list.innerHTML = "";
  const current = getManualLyricMatch(state.playlist[state.index]);
  for (const item of lyricMatchResults) {
    const id =
      item.id ??
      (typeof item.lrc === "string" && item.lrc.startsWith("netease-lrc:")
        ? item.lrc.slice("netease-lrc:".length)
        : null);
    if (!id) continue;
    const matchItem = { ...item, id: String(id) };
    const btn = document.createElement("button");
    btn.className = "lyric-match-item";
    if (current && String(current.id) === String(matchItem.id)) {
      btn.classList.add("current");
    }
    const nameEl = document.createElement("span");
    nameEl.className = "lm-name";
    nameEl.textContent = matchItem.name || "未知歌曲";
    const artistEl = document.createElement("span");
    artistEl.className = "lm-artist";
    artistEl.textContent = matchItem.artist || "";
    btn.append(nameEl, artistEl);
    btn.addEventListener("click", async () => {
      const song = state.playlist[state.index];
      if (!song) return;
      setLyricMatchStatus("正在加载歌词…");
      btn.disabled = true;
      const saved = setManualLyricMatch(song, matchItem);
      if (!saved) {
        btn.disabled = false;
        setLyricMatchStatus("该搜索结果缺少歌曲 ID");
        return;
      }
      try {
        await loadLyric(song);
        closeLyricMatchModal();
        tip("已切换歌词来源", "ok");
      } catch (err) {
        clearManualLyricMatch(song);
        btn.disabled = false;
        setLyricMatchStatus("加载歌词失败，请选择其他结果");
      }
    });
    $list.appendChild(btn);
  }
}

async function searchLyricMatch() {
  const $input = document.getElementById("lyric-match-input");
  const keyword = ($input && $input.value ? $input.value : "").trim();
  if (!keyword) return;
  const token = ++lyricMatchSearchToken;
  setLyricMatchStatus("搜索中…");
  lyricMatchResults = [];
  renderLyricMatchResults();
  try {
    const raw = await tauriInvoke("netease_search", { keyword, limit: 12 });
    if (token !== lyricMatchSearchToken) return;
    const arr = JSON.parse(raw);
    lyricMatchResults = Array.isArray(arr) ? arr : [];
    setLyricMatchStatus(
      lyricMatchResults.length
        ? `找到 ${lyricMatchResults.length} 首`
        : "没有找到结果",
    );
    renderLyricMatchResults();
  } catch (e) {
    if (token !== lyricMatchSearchToken) return;
    setLyricMatchStatus("搜索失败：" + e);
  }
}

// ================= 歌词导出 =================
function exportLyricDialog() {
  if (!allLyricLines.length) {
    tip("当前没有歌词可导出", "err");
    return;
  }
  const fmt = confirm("点击「确定」导出 LRC（含逐字时间戳），\n点击「取消」导出 TTML。")
    ? "lrc"
    : "ttml";
  if (fmt === "lrc") exportLrc();
  else exportTtml();
}

function exportLrc() {
  const lines = allLyricLines;
  const k = currentKlyricLines || [];
  const kMap = new Map();
  for (const kl of k) kMap.set(kl.time, kl);
  const parts = [];
  parts.push("# 歌词由 ML Player 导出");
  const song = state.playlist[state.index];
  if (song && song.name) parts.push(`# ${song.name} - ${song.artist}`);
  for (const l of lines) {
    const kl = kMap.get(l.time);
    let text = l.text;
    if (kl && kl.words && kl.words.length > 1) {
      // 逐字时间戳：在每个词前插入 <mm:ss.xx>
      const segs = [];
      for (const w of kl.words) {
        segs.push(`<${formatLrcTime(w.t)}>${w.text}`);
      }
      text = segs.join("");
    }
    parts.push(`[${formatLrcTime(l.time)}]${text}`);
  }
  triggerDownload(parts.join("\n"), getSongFileName() + ".lrc", "text/plain");
  tip("已导出 LRC 歌词", "ok");
}

function exportTtml() {
  // 如果有原始 TTML 直接导出，否则从 LRC 生成
  if (currentTtmlText) {
    triggerDownload(currentTtmlText, getSongFileName() + ".ttml", "application/ttml+xml");
    tip("已导出 TTML 歌词", "ok");
    return;
  }
  const lines = allLyricLines;
  const body = lines
    .map((l, i) => {
      const next = lines[i + 1];
      const end = next ? next.time : l.time + 3000;
      return `      <p begin="${l.time}ms" end="${end}ms">${escapeXml(l.text)}</p>`;
    })
    .join("\n");
  const ttml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml">
  <body>
    <div>
${body}
    </div>
  </body>
</tt>`;
  triggerDownload(ttml, getSongFileName() + ".ttml", "application/ttml+xml");
  tip("已导出 TTML 歌词", "ok");
}

function getSongFileName() {
  const song = state.playlist[state.index];
  const name = (song && song.name) || "lyric";
  const safe = name.replace(/[\\/:*?"<>|]/g, "_");
  return safe;
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function triggerDownload(text, filename, mime) {
  const blob = new Blob([text], { type: mime + ";charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

// ================= 歌词搜索 =================
const $lrcSearchBar = document.getElementById("lrc-search-bar");
const $lrcSearchInput = document.getElementById("lrc-search-input");
const $lrcSearchCount = document.getElementById("lrc-search-count");
let lrcSearchMatches = [];
let lrcSearchIdx = -1;

document.getElementById("lrc-search-btn")?.addEventListener("click", toggleLrcSearch);

function toggleLrcSearch() {
  if (!$lrcSearchBar) return;
  const open = $lrcSearchBar.style.display !== "none";
  $lrcSearchBar.style.display = open ? "none" : "flex";
  if (!open) {
    $lrcSearchInput.value = "";
    lrcSearchMatches = [];
    lrcSearchIdx = -1;
    if ($lrcSearchCount) $lrcSearchCount.textContent = "";
    clearLrcSearchHighlight();
    setTimeout(() => $lrcSearchInput.focus(), 50);
  }
}

function clearLrcSearchHighlight() {
  document.querySelectorAll(".ly.lrc-search-hit").forEach((el) =>
    el.classList.remove("lrc-search-hit"),
  );
}

// 歌词搜索防抖：空关键词立即清除，非空 150ms 后再遍历高亮，避免每键全量扫描
let lrcSearchTimer = 0;
$lrcSearchInput?.addEventListener("input", () => {
  const kw = $lrcSearchInput.value.trim().toLowerCase();
  clearTimeout(lrcSearchTimer);
  if (!kw) {
    clearLrcSearchHighlight();
    lrcSearchMatches = [];
    lrcSearchIdx = -1;
    if ($lrcSearchCount) $lrcSearchCount.textContent = "";
    return;
  }
  lrcSearchTimer = setTimeout(() => {
    clearLrcSearchHighlight();
    lrcSearchMatches = [];
    lrcSearchIdx = -1;
    const lineEls = document.querySelectorAll("#lyric-lines .ly");
    lineEls.forEach((el, i) => {
      const text = (el.textContent || "").toLowerCase();
      if (text.includes(kw)) {
        el.classList.add("lrc-search-hit");
        lrcSearchMatches.push(i);
      }
    });
    if ($lrcSearchCount) {
      $lrcSearchCount.textContent = lrcSearchMatches.length
        ? `${lrcSearchMatches.length} 处`
        : "无匹配";
    }
    if (lrcSearchMatches.length) {
      lrcSearchIdx = 0;
      scrollToLrcSearchHit();
    }
  }, 150);
});

$lrcSearchInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (lrcSearchMatches.length) {
      lrcSearchIdx = (lrcSearchIdx + 1) % lrcSearchMatches.length;
      scrollToLrcSearchHit();
    }
  } else if (e.key === "Escape") {
    toggleLrcSearch();
  }
});

function scrollToLrcSearchHit() {
  if (lrcSearchIdx < 0) return;
  const lineEls = document.querySelectorAll("#lyric-lines .ly");
  const el = lineEls[lrcSearchMatches[lrcSearchIdx]];
  if (!el) return;
  // 高亮当前命中
  document.querySelectorAll(".ly.lrc-search-current").forEach((e) =>
    e.classList.remove("lrc-search-current"),
  );
  el.classList.add("lrc-search-current");
  const line = allLyricLines[lrcSearchMatches[lrcSearchIdx]];
  if (line) seekToMs(line.time);
  el.scrollIntoView({ behavior: "smooth", block: "center" });
}

// ================= 歌词编辑器 =================
const $lrcEditorOverlay = document.getElementById("modal-lrc-editor");
const $lrcEditorList = document.getElementById("lrc-editor-list");
let lrcEditorLines = [];

function openLrcEditor() {
  if (!allLyricLines.length) {
    tip("当前没有歌词可编辑", "err");
    return;
  }
  lrcEditorLines = allLyricLines.map((l) => ({ time: l.time, text: l.text }));
  renderLrcEditor();
  $lrcEditorOverlay?.classList.add("open");
}

function closeLrcEditor() {
  $lrcEditorOverlay?.classList.remove("open");
}

function renderLrcEditor() {
  if (!$lrcEditorList) return;
  const html = lrcEditorLines
    .map((l, i) => {
      return `<div class="lrc-editor-row" data-i="${i}">
        <input type="text" class="lrc-editor-time" value="${formatLrcTime(l.time)}" />
        <input type="text" class="lrc-editor-text" value="${escapeHtmlAttr(l.text)}" />
        <button class="lrc-editor-btn" data-act="setnow" title="设为当前播放位置">↺</button>
        <button class="lrc-editor-btn" data-act="up" title="-100ms">−</button>
        <button class="lrc-editor-btn" data-act="down" title="+100ms">+</button>
      </div>`;
    })
    .join("");
  $lrcEditorList.innerHTML = html;
}

$lrcEditorList?.addEventListener("input", (e) => {
  const row = e.target.closest(".lrc-editor-row");
  if (!row) return;
  const i = parseInt(row.dataset.i, 10);
  const line = lrcEditorLines[i];
  if (!line) return;
  if (e.target.classList.contains("lrc-editor-time")) {
    const ms = parseLrcTimeStr(e.target.value);
    if (!isNaN(ms)) line.time = ms;
  } else if (e.target.classList.contains("lrc-editor-text")) {
    line.text = e.target.value;
  }
});

$lrcEditorList?.addEventListener("click", (e) => {
  const btn = e.target.closest(".lrc-editor-btn");
  if (!btn) return;
  const row = btn.closest(".lrc-editor-row");
  if (!row) return;
  const i = parseInt(row.dataset.i, 10);
  const line = lrcEditorLines[i];
  if (!line) return;
  const act = btn.dataset.act;
  if (act === "setnow") {
    line.time = getPlayerPositionMs();
  } else if (act === "up") {
    line.time = Math.max(0, line.time - 100);
  } else if (act === "down") {
    line.time = Math.max(0, line.time + 100);
  }
  const timeInput = row.querySelector(".lrc-editor-time");
  if (timeInput) timeInput.value = formatLrcTime(line.time);
});

function parseLrcTimeStr(str) {
  const m = String(str).match(/^(\d+):(\d+)(?:[.:](\d+))?$/);
  if (!m) return NaN;
  const min = parseInt(m[1], 10);
  const sec = parseInt(m[2], 10);
  const frac = m[3] ? parseInt(m[3].padEnd(3, "0").slice(0, 3), 10) : 0;
  return min * 60000 + sec * 1000 + frac;
}

function escapeHtmlAttr(s) {
  return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

document.getElementById("lrc-editor-play")?.addEventListener("click", () => {
  if (nativePlaying || biliMediaActive || qishuiMediaActive) resumePlayback().catch(() => {});
});
document.getElementById("lrc-editor-stop")?.addEventListener("click", () => {
  if (nativePlaying || biliMediaActive || qishuiMediaActive) pausePlayback().catch(() => {});
});
document.getElementById("lrc-editor-cancel")?.addEventListener("click", closeLrcEditor);
document.getElementById("close-lrc-editor")?.addEventListener("click", closeLrcEditor);
$lrcEditorOverlay?.addEventListener("click", (e) => {
  if (e.target === $lrcEditorOverlay) closeLrcEditor();
});

document.getElementById("lrc-editor-save")?.addEventListener("click", () => {
  // 按时间排序后生成 LRC
  const sorted = [...lrcEditorLines].sort((a, b) => a.time - b.time);
  const lrcText = sorted
    .map((l) => `[${formatLrcTime(l.time)}]${l.text}`)
    .join("\n");
  setLyricText(lrcText);
  closeLrcEditor();
  tip("歌词已更新", "ok");
});

function openLyricMatchModal() {
  const song = state.playlist[state.index];
  if (!song) {
    tip("请先播放一首歌", "err");
    return;
  }
  const $input = document.getElementById("lyric-match-input");
  if (!$lyricMatchOverlay || !$input) return;
  const manual = getManualLyricMatch(song);
  $input.value = [manual ? manual.name : song.name, manual ? manual.artist : song.artist]
    .filter(Boolean)
    .join(" ");
  lyricMatchResults = [];
  renderLyricMatchResults();
  setLyricMatchStatus("");
  const pureButton = document.getElementById("lyric-match-pure");
  if (pureButton) {
    pureButton.textContent = isPureMusicSong(song) ? "取消纯音乐标记" : "标记为纯音乐";
  }
  $lyricMatchOverlay.classList.add("open");
  setTimeout(() => $input.focus(), 60);
  searchLyricMatch();
}

function closeLyricMatchModal() {
  $lyricMatchOverlay && $lyricMatchOverlay.classList.remove("open");
}

document.getElementById("lrc-match-btn")?.addEventListener("click", openLyricMatchModal);
document.getElementById("lrc-export-btn")?.addEventListener("click", exportLyricDialog);
document.getElementById("lrc-editor-btn")?.addEventListener("click", openLrcEditor);
document.getElementById("close-lyric-match")?.addEventListener("click", closeLyricMatchModal);
$lyricMatchOverlay?.addEventListener("click", (e) => {
  if (e.target === $lyricMatchOverlay) closeLyricMatchModal();
});
document.getElementById("lyric-match-search-btn")?.addEventListener("click", searchLyricMatch);
document.getElementById("lyric-match-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") searchLyricMatch();
});
document.getElementById("lyric-match-clear")?.addEventListener("click", () => {
  const song = state.playlist[state.index];
  if (!song) return;
  clearManualLyricMatch(song);
  loadLyric(song);
  setLyricMatchStatus("已恢复自动匹配");
  renderLyricMatchResults();
});

document.getElementById("lyric-match-pure")?.addEventListener("click", () => {
  const song = state.playlist[state.index];
  if (!song) return;
  const isPure = isPureMusicSong(song);
  setSongPureMusic(song, !isPure);
  loadLyric(song);
  setLyricMatchStatus(isPure ? "已取消纯音乐标记" : "已标记为纯音乐");
  const button = document.getElementById("lyric-match-pure");
  if (button) button.textContent = isPure ? "标记为纯音乐" : "取消纯音乐标记";
});

// ================= 歌曲 / 歌手详情 =================
const $modalTrackInfo = document.getElementById("modal-track-info");
const $trackInfoBody = document.getElementById("track-info-body");
const $trackInfoTitle = document.getElementById("track-info-title");
const $trackInfoNavItems = document.querySelectorAll(
  "#modal-track-info .settings-nav-item",
);
const trackInfoSongCache = new Map();
const trackInfoArtistCache = new Map();

let trackInfoTab = "song";
let trackInfoSong = null;
let trackInfoNeteaseId = "";
let trackInfoArtistId = 0;
let trackInfoSongDetail = null;
let trackInfoArtistDetail = null;
let trackInfoSongLoading = false;
let trackInfoArtistLoading = false;
let trackInfoSongError = "";
let trackInfoArtistError = "";

function trackInfoEsc(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function trackInfoDuration(ms) {
  const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function trackInfoDate(ts) {
  const time = Number(ts) || 0;
  if (!time) return "未知";
  const d = new Date(time);
  if (Number.isNaN(d.getTime())) return "未知";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function trackInfoYear(ts) {
  const time = Number(ts) || 0;
  if (!time) return "";
  const d = new Date(time);
  return Number.isNaN(d.getTime()) ? "" : String(d.getFullYear());
}

function trackInfoCount(count) {
  const n = Number(count) || 0;
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)} 亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万`;
  return String(n);
}

function trackInfoTags(list) {
  return (list || [])
    .filter(Boolean)
    .map((t) => `<span class="track-info-tag">${trackInfoEsc(t)}</span>`)
    .join("");
}

function trackInfoLoadingHtml(text) {
  return `<div class="track-info-empty">${trackInfoEsc(text)}</div>`;
}

function trackInfoErrorHtml(text, retry) {
  return `<div class="track-info-empty">${trackInfoEsc(
    text,
  )}${retry ? `<br><button class="ghost-btn" data-info-retry>重新加载</button>` : ""}</div>`;
}

function renderLocalTrackInfo() {
  const song = trackInfoSong;
  if (!song) return "";
  const name = song.name || "未知歌曲";
  const ext = (song.localPath || song.url || "")
    .split(".")
    .pop()
    .toUpperCase();
  const cover = song.pic
    ? `<img class="track-info-cover" src="${trackInfoEsc(coverUrl(song.pic, 200))}" alt="" />`
    : `<div class="track-info-cover"></div>`;
  return `
    <div class="track-info-hero">
      ${cover}
      <div class="track-info-hero-text">
        <div class="track-info-name">${trackInfoEsc(name)}</div>
        <div class="track-info-sub">${trackInfoEsc(song.artist || "本地音乐")}</div>
        <div class="track-info-tags">
          <span class="track-info-tag">本地文件</span>
          ${song.localLrcText ? '<span class="track-info-tag">含本地歌词</span>' : ""}
        </div>
      </div>
    </div>
    <div class="track-info-meta">
      <div class="track-info-meta-item"><span>歌手</span><b>${trackInfoEsc(
        song.artist || "未知",
      )}</b></div>
      <div class="track-info-meta-item"><span>格式</span><b>${trackInfoEsc(
        ext,
      )}</b></div>
      <div class="track-info-meta-item wide"><span>文件路径</span><b>${trackInfoEsc(
        song.localPath || "",
      )}</b></div>
    </div>`;
}

function renderTrackInfoSongTab() {
  if (trackInfoSongLoading && !trackInfoSongDetail) {
    return trackInfoLoadingHtml("正在加载歌曲详情...");
  }
  if (trackInfoSongError && !trackInfoSongDetail) {
    return trackInfoErrorHtml(trackInfoSongError, true);
  }
  const detail = trackInfoSongDetail;
  const song = trackInfoSong;
  if (!detail || !song) return trackInfoLoadingHtml("暂无歌曲信息");

  const cover = detail.album?.pic || song.pic || "";
  const artistLinks = (detail.artists || [])
    .filter((a) => a.id)
    .map(
      (a) =>
        `<button class="track-info-link" data-info-artist="${a.id}">${trackInfoEsc(
          a.name,
        )}</button>`,
    )
    .join("");
  const aliasTags = trackInfoTags(detail.alias);
  const album = detail.album || {};
  const neteaseId = detail.id || trackInfoNeteaseId;
  const actions = `
    <div class="ne-actions">
      <button class="ghost-btn" data-info-similar="${neteaseId}">相似歌曲</button>
      <button class="ghost-btn" data-info-comments="${neteaseId}">查看评论</button>
      ${album.id ? `<button class="ghost-btn" data-info-album="${album.id}">专辑详情</button>` : ""}
    </div>`;

  return `
    <div class="track-info-hero">
      ${
        cover
          ? `<img class="track-info-cover" src="${trackInfoEsc(cover)}" alt="" />`
          : `<div class="track-info-cover"></div>`
      }
      <div class="track-info-hero-text">
        <div class="track-info-name">${trackInfoEsc(detail.name || song.name)}</div>
        <div class="track-info-tags">
          ${artistLinks || `<span class="track-info-tag">${trackInfoEsc(song.artist)}</span>`}
          ${aliasTags}
        </div>
        <div class="track-info-sub">${trackInfoEsc(album.name || "")}</div>
      </div>
    </div>
    ${actions}
    <div class="track-info-meta">
      <div class="track-info-meta-item"><span>专辑</span><b>${trackInfoEsc(
        album.name || "未知",
      )}</b></div>
      <div class="track-info-meta-item"><span>唱片公司</span><b>${trackInfoEsc(
        album.company || "未知",
      )}</b></div>
      <div class="track-info-meta-item"><span>发行时间</span><b>${trackInfoDate(
        detail.publishTime || album.publishTime,
      )}</b></div>
      <div class="track-info-meta-item"><span>时长</span><b>${trackInfoDuration(
        detail.duration,
      )}</b></div>
      <div class="track-info-meta-item"><span>热度</span><b>${Math.round(
        Number(detail.popularity) || 0,
      )}%</b></div>
      <div class="track-info-meta-item"><span>播放次数</span><b>${trackInfoCount(
        detail.playedNum,
      )}</b></div>
      <div class="track-info-meta-item"><span>MV</span><b>${
        detail.mvId
          ? `<button class="track-info-link" data-info-mv="${detail.mvId}">播放 MV</button>`
          : "无"
      }</b></div>
      <div class="track-info-meta-item"><span>专辑曲目数</span><b>${
        album.size || 0
      } 首</b></div>
    </div>
    ${
      album.description
        ? `<div class="track-info-section-title">专辑简介</div>
           <p class="track-info-intro">${trackInfoEsc(album.description)}</p>`
        : ""
    }`;
}

function renderTrackInfoArtistTab() {
  if (trackInfoArtistLoading && !trackInfoArtistDetail) {
    return trackInfoLoadingHtml("正在加载歌手详情...");
  }
  if (trackInfoArtistError && !trackInfoArtistDetail) {
    return trackInfoErrorHtml(trackInfoArtistError, true);
  }
  const detail = trackInfoArtistDetail;
  if (!detail) {
    if (!trackInfoSongDetail && trackInfoSongLoading) {
      return trackInfoLoadingHtml("正在加载歌手详情...");
    }
    return trackInfoLoadingHtml("暂无歌手信息");
  }

  const hotSongs = (detail.hotSongs || [])
    .map(
      (s, i) => `
      <div class="track-info-song">
        <span class="idx">${i + 1}</span>
        <div class="ti">
          <b>${trackInfoEsc(s.name)}</b>
          <small>${trackInfoEsc(s.artist)}</small>
        </div>
        <span class="dur">${trackInfoDuration(s.dt)}</span>
      </div>`,
    )
    .join("");

  const albums = (detail.albums || [])
    .map(
      (a) => `
      <button type="button" class="track-info-album" data-info-album="${a.id}">
        <img src="${trackInfoEsc(a.pic)}" alt="" />
        <b>${trackInfoEsc(a.name)}</b>
        <small>${trackInfoYear(a.publishTime)}${
          a.size ? ` · ${a.size} 首` : ""
        }</small>
      </button>`,
    )
    .join("");

  return `
    <div class="track-info-hero">
      ${
        detail.avatar
          ? `<img class="track-info-cover round" src="${trackInfoEsc(
              detail.avatar,
            )}" alt="" />`
          : `<div class="track-info-cover round"></div>`
      }
      <div class="track-info-hero-text">
        <div class="track-info-name">${trackInfoEsc(detail.name)}</div>
        <div class="track-info-tags">${trackInfoTags(detail.alias)}</div>
        <div class="track-info-sub">单曲 ${detail.musicSize || 0} 首 · 专辑 ${
          detail.albumSize || 0
        } 张</div>
      </div>
    </div>
    ${
      detail.briefDesc
        ? `<div class="track-info-section-title">歌手简介</div>
           <p class="track-info-intro">${trackInfoEsc(detail.briefDesc)}</p>`
        : ""
    }
    ${
      hotSongs
        ? `<div class="track-info-section-title">热门歌曲</div>
           <div class="track-info-song-list">${hotSongs}</div>`
        : ""
    }
    ${
      albums
        ? `<div class="track-info-section-title">热门专辑</div>
           <div class="track-info-albums">${albums}</div>`
        : ""
    }`;
}

function renderTrackInfo() {
  if (!$trackInfoBody) return;
  $trackInfoTitle.textContent = trackInfoTab === "artist" ? "歌手" : "歌曲";
  if (!trackInfoNeteaseId) {
    $trackInfoBody.innerHTML =
      trackInfoTab === "artist"
        ? trackInfoLoadingHtml("本地歌曲没有关联的在线歌手信息")
        : renderLocalTrackInfo();
    return;
  }
  $trackInfoBody.innerHTML =
    trackInfoTab === "artist"
      ? renderTrackInfoArtistTab()
      : renderTrackInfoSongTab();
}

function loadTrackInfoSong(id) {
  const cached = trackInfoSongCache.get(id);
  if (cached) {
    trackInfoSongDetail = cached;
    trackInfoArtistId = cached.artists?.[0]?.id || 0;
    trackInfoSongLoading = false;
    trackInfoSongError = "";
    renderTrackInfo();
    if (trackInfoTab === "artist") loadTrackInfoArtist();
    return;
  }

  trackInfoSongLoading = true;
  trackInfoSongError = "";
  renderTrackInfo();
  tauriInvoke("netease_song_detail", { id })
    .then((txt) => {
      if (id !== trackInfoNeteaseId) return;
      const detail = JSON.parse(txt);
      trackInfoSongCache.set(id, detail);
      trackInfoSongDetail = detail;
      trackInfoArtistId = detail.artists?.[0]?.id || 0;
      trackInfoSongLoading = false;
      renderTrackInfo();
      if (trackInfoTab === "artist") loadTrackInfoArtist();
    })
    .catch((err) => {
      if (id !== trackInfoNeteaseId) return;
      trackInfoSongLoading = false;
      trackInfoSongError = String(err || "加载失败");
      renderTrackInfo();
    });
}

function loadTrackInfoArtist() {
  if (!trackInfoArtistId) return;
  loadTrackInfoArtistById(trackInfoArtistId);
}

function loadTrackInfoArtistById(artistId) {
  const cached = trackInfoArtistCache.get(artistId);
  if (cached) {
    trackInfoArtistDetail = cached;
    trackInfoArtistLoading = false;
    trackInfoArtistError = "";
    renderTrackInfo();
    return;
  }

  trackInfoArtistLoading = true;
  trackInfoArtistError = "";
  renderTrackInfo();
  tauriInvoke("netease_artist_detail", { id: String(artistId) })
    .then((txt) => {
      if (Number(artistId) !== Number(trackInfoArtistId)) return;
      const detail = JSON.parse(txt);
      trackInfoArtistCache.set(artistId, detail);
      trackInfoArtistDetail = detail;
      trackInfoArtistLoading = false;
      renderTrackInfo();
    })
    .catch((err) => {
      if (Number(artistId) !== Number(trackInfoArtistId)) return;
      trackInfoArtistLoading = false;
      trackInfoArtistError = String(err || "加载失败");
      renderTrackInfo();
    });
}

function setTrackInfoTab(tab, force = false) {
  if (!force && tab === trackInfoTab) return;
  trackInfoTab = tab;
  $trackInfoNavItems.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.infoTab === tab);
  });
  renderTrackInfo();
  if (tab === "artist") loadTrackInfoArtist();
}

function openTrackInfo(tab = "song") {
  const song = state.playlist[state.index];
  if (!song) {
    tip("请先播放一首歌", "err");
    return;
  }
  trackInfoSong = song;
  trackInfoNeteaseId = "";
  if (song.url && song.url.startsWith("netease-url:")) {
    trackInfoNeteaseId = song.url.slice("netease-url:".length);
  } else if (song.lrc && song.lrc.startsWith("netease-lrc:")) {
    trackInfoNeteaseId = song.lrc.slice("netease-lrc:".length);
  }
  trackInfoArtistId = 0;
  trackInfoSongDetail = null;
  trackInfoArtistDetail = null;
  trackInfoSongLoading = false;
  trackInfoArtistLoading = false;
  trackInfoSongError = "";
  trackInfoArtistError = "";
  setTrackInfoTab(tab, true);
  $modalTrackInfo?.classList.add("open");
  if (trackInfoNeteaseId) loadTrackInfoSong(trackInfoNeteaseId);
}

function closeTrackInfo() {
  $modalTrackInfo?.classList.remove("open");
}

$lpName?.addEventListener("click", () => openTrackInfo("song"));
$lpArtist?.addEventListener("click", () => openTrackInfo("artist"));
document.getElementById("close-track-info")?.addEventListener("click", closeTrackInfo);
$modalTrackInfo?.addEventListener("click", (e) => {
  if (e.target === $modalTrackInfo) closeTrackInfo();
});
$trackInfoNavItems.forEach((btn) => {
  btn.addEventListener("click", () => setTrackInfoTab(btn.dataset.infoTab));
});
$trackInfoBody?.addEventListener("click", (e) => {
  if (e.target.closest("[data-info-retry]")) {
    if (trackInfoTab === "artist") {
      trackInfoArtistDetail = null;
      trackInfoArtistError = "";
      if (trackInfoArtistId) loadTrackInfoArtistById(trackInfoArtistId);
      else if (trackInfoNeteaseId) loadTrackInfoSong(trackInfoNeteaseId);
    } else {
      trackInfoSongDetail = null;
      trackInfoSongError = "";
      if (trackInfoNeteaseId) loadTrackInfoSong(trackInfoNeteaseId);
    }
    return;
  }
  const mvBtn = e.target.closest("[data-info-mv]");
  if (mvBtn) {
    const d = trackInfoSongDetail;
    openMvPage({
      id: parseInt(mvBtn.dataset.infoMv, 10),
      name: d?.name || "",
      artist: (d?.artists || []).map((a) => a.name).join(" / "),
      cover: d?.album?.pic || "",
    });
    return;
  }
  const artistBtn = e.target.closest("[data-info-artist]");
  if (artistBtn) {
    trackInfoArtistId = parseInt(artistBtn.dataset.infoArtist, 10) || 0;
    trackInfoArtistDetail = null;
    trackInfoArtistError = "";
    setTrackInfoTab("artist", true);
    return;
  }
  const albumBtn = e.target.closest("[data-info-album]");
  if (albumBtn) {
    openAlbumDetail(albumBtn.dataset.infoAlbum);
    return;
  }
  const similarBtn = e.target.closest("[data-info-similar]");
  if (similarBtn) {
    openSongExtras(similarBtn.dataset.infoSimilar || trackInfoNeteaseId);
    return;
  }
  const commentBtn = e.target.closest("[data-info-comments]");
  if (commentBtn) {
    const id = commentBtn.dataset.infoComments || trackInfoNeteaseId;
    if (id) openCommentsPanel(`R_SO_4_${id}`, "评论");
  }
});

// 原版 .ly 行 DOM 构造（普通歌词页 + 虚拟滚动通用）
function createLyricEl(l, i) {
  const p = document.createElement("p");
  p.className = "ly";
  p.dataset.i = i;

  const text = l.text || "\u00a0";
  p.dataset.text = text;

  // 括号内容拆成独立副行（中英文歌都可能出现和声/补充说明）
  const { main: mainText, sub } = splitParens(text);
  if (sub) {
    const mainSpan = document.createElement("span");
    mainSpan.className = "ly-en";
    mainSpan.textContent = mainText;
    p.appendChild(mainSpan);

    const subSpan = document.createElement("span");
    subSpan.className = "ly-cn";
    subSpan.textContent = sub;
    p.appendChild(subSpan);
  } else {
    p.textContent = text;
  }

  if (l.extendedLyrics && l.extendedLyrics.length) {
    const ext = document.createElement("span");
    ext.className = "ext";
    ext.textContent = l.extendedLyrics.join(" / ");
    p.appendChild(ext);
  }

  // 翻译歌词：作为独立副行显示在原文下方
  const trans = currentTranslationMap.get(l.time);
  if (trans) {
    const transSpan = document.createElement("span");
    transSpan.className = "ly-trans";
    transSpan.textContent = trans;
    p.appendChild(transSpan);
  }
  const roman = currentRomanMap.get(l.time);
  if (roman) {
    const romanSpan = document.createElement("span");
    romanSpan.className = "ly-roman";
    romanSpan.textContent = roman;
    p.appendChild(romanSpan);
  }
  const bg = currentBackgroundMap.get(l.time);
  if (bg) {
    const bgSpan = document.createElement("span");
    bgSpan.className = "ly-bg";
    bgSpan.textContent = bg;
    p.appendChild(bgSpan);
  }

  // 点击跳转（两种模式都支持）
  p.addEventListener("click", () => seekToMs(l.time));
  return p;
}

// 虚拟滚动：只渲染 centerLine 附近 LYRIC_BUFFER 范围内的行（普通歌词页）
function renderLyricWindow(centerLine) {
  if (!allLyricLines.length) return;

  const total = allLyricLines.length;

  // 检查是否需要重渲染：只有当当前行接近已渲染范围边界时才重建
  const currentEls = $lyricLines.querySelectorAll(".ly");
  const threshold = 5;
  if (currentEls.length) {
    const firstIdx = parseInt(currentEls[0].dataset.i);
    const lastIdx = parseInt(currentEls[currentEls.length - 1].dataset.i);
    if (!isNaN(firstIdx) && !isNaN(lastIdx)) {
      const needRebuildTop = centerLine - firstIdx < threshold && firstIdx > 0;
      const needRebuildBottom =
        lastIdx - centerLine < threshold && lastIdx < total - 1;
      if (!needRebuildTop && !needRebuildBottom) {
        return;
      }
    }
  }

  const start = Math.max(0, centerLine - LYRIC_BUFFER);
  const end = Math.min(total - 1, centerLine + LYRIC_BUFFER);

  $lyricLines.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (let i = start; i <= end; i++) {
    frag.appendChild(createLyricEl(allLyricLines[i], i));
  }
  $lyricLines.appendChild(frag);

  const topPad = start * lyricRowHeight;
  const bottomPad = (total - 1 - end) * lyricRowHeight;
  $lyricLines.style.paddingTop = topPad + "px";
  $lyricLines.style.paddingBottom = bottomPad + "px";
}

// 视觉歌词样式也要显示翻译：把译文并入行文本，各渲染器可复用拆括号逻辑
function withVisTrans(lines) {
  return (lines || []).map((l) => {
    const tr = l && currentTranslationMap.get(l.time);
    if (!tr) return l;
    const text = String(l.text || "");
    if (!text || text.includes(tr)) return l;
    return { ...l, text: `${text}（${tr}）` };
  });
}

function renderLyricLines(lines) {
  allLyricLines = lines || [];
  // 没有官方翻译时，套用上次缓存过的 AI 翻译
  applyCachedAiTranslation();
  // 用当前播放位置反查活跃行，不要盲目清零
  curLine = findLineIndexByPos(lyricPositionMs());
  $lyricLines.innerHTML = "";

  if (!allLyricLines.length) {
    const p = document.createElement("p");
    p.className = "ly no";
    p.textContent = "当前歌曲暂无歌词";
    $lyricLines.appendChild(p);
    $lyricLines.style.transform = "";
    $lyricLines.style.paddingTop = "0px";
    $lyricLines.style.paddingBottom = "0px";
    $lyricLines.classList.add("empty");
    updateMosaicLyric(curLine);
    broadcastLyricState();
    return;
  }
  $lyricLines.classList.remove("empty");

  const mc = VIS_MODES[curVisMode] || VIS_MODES.flow;
  $lyricLines.style.transform = "";
  $lyricLines.style.paddingTop = "0px";
  $lyricLines.style.paddingBottom = "0px";

  const targetLine = visLineIdx(curLine);
  if (curVisMode === "off") {
    renderPlainLyrics(targetLine);
  } else if (curVisMode === "flow") {
    flowPage.setLines(withVisTrans(allLyricLines));
    flowPage.refreshWords();
  } else if (curVisMode === "classic") {
    visClassic.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visClassic.highlightLine(targetLine);
  } else if (curVisMode === "tilt") {
    visTilt.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visTilt.highlightLine(targetLine);
  } else if (curVisMode === "claddagh") {
    visCladdagh.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visCladdagh.highlightLine(targetLine);
  } else if (curVisMode === "pendolo") {
    visPendolo.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visPendolo.highlightLine(targetLine);
  } else if (curVisMode === "partita") {
    visPartita.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visPartita.highlightLine(targetLine);
  } else if (curVisMode === "nebula") {
    visNebula.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visNebula.highlightLine(targetLine);
  } else if (curVisMode === "glass") {
    visGlass.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visGlass.highlightLine(targetLine);
  } else if (curVisMode === "aurora") {
    visAurora.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visAurora.highlightLine(targetLine);
  } else if (curVisMode === "riser") {
    visRiser.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visRiser.highlightLine(targetLine);
  } else if (curVisMode === "scatter") {
    visScatter.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visScatter.highlightLine(targetLine);
  } else if (curVisMode === "shuttle") {
    const v = visShuttle;
    v.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) v.highlightLine(targetLine);
  } else if (curVisMode === "weave") {
    visWeave.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visWeave.highlightLine(targetLine);
  } else if (curVisMode === "typewriter") {
    visTypewriter.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visTypewriter.highlightLine(targetLine);
  } else if (curVisMode === "tunnel") {
    visTunnel.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visTunnel.highlightLine(targetLine);
  } else if (curVisMode === "accent") {
    visAccent.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visAccent.highlightLine(targetLine);
  } else if (curVisMode === "ink") {
    visInk.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visInk.highlightLine(targetLine);
  } else if (curVisMode === "duo") {
    visDuo.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visDuo.highlightLine(targetLine);
  } else if (curVisMode === "card") {
    visCard.setLines(withVisTrans(allLyricLines));
    if (targetLine >= 0) visCard.highlightLine(targetLine);
  }
  // 虚拟滚动的 .ly 行在普通模式下由 renderPlainLyrics 维护

  playLyricSongEntrance();
  updateMosaicLyric(curLine);
  broadcastLyricState();
  // 歌词晚于音频到达时，补触发本地词级对齐
  if (alignMode && !(currentKlyricLines && currentKlyricLines.length)) {
    scheduleLocalWordAlign();
  }
  restoreAiPvForCurrentSong();
  scheduleAiPvAuto();
}

function highlightLine(line) {
  if (!allLyricLines.length) return;
  if (line >= allLyricLines.length) return;
  // 前奏阶段（-1）先渲染第一句，避免空白
  if (line < 0) line = 0;

  // 路由到对应 visualizer
  if (curVisMode === "off") {
    if ($lyricLines.querySelectorAll(".ly").length !== allLyricLines.length) {
      renderPlainLyrics(line);
    } else {
      plainSetActive(line);
    }
  } else if (curVisMode === "flow") {
    curLine = line; // FlowLyric 内部自动按时间走，只需要记住当前行
  } else if (curVisMode === "classic") {
    visClassic.highlightLine(line);
  } else if (curVisMode === "tilt") {
    visTilt.highlightLine(line);
  } else if (curVisMode === "claddagh") {
    visCladdagh.highlightLine(line);
  } else if (curVisMode === "pendolo") {
    visPendolo.highlightLine(line);
  } else if (curVisMode === "partita") {
    visPartita.highlightLine(line);
  } else if (curVisMode === "nebula") {
    visNebula.highlightLine(line);
  } else if (curVisMode === "glass") {
    visGlass.highlightLine(line);
  } else if (curVisMode === "aurora") {
    visAurora.highlightLine(line);
  } else if (curVisMode === "riser") {
    visRiser.highlightLine(line);
  } else if (curVisMode === "scatter") {
    visScatter.highlightLine(line);
  } else if (curVisMode === "shuttle") {
    visShuttle.highlightLine(line);
  } else if (curVisMode === "weave") {
    visWeave.highlightLine(line);
  } else if (curVisMode === "typewriter") {
    visTypewriter.highlightLine(line);
  } else if (curVisMode === "tunnel") {
    visTunnel.highlightLine(line);
  } else if (curVisMode === "accent") {
    visAccent.highlightLine(line);
  } else if (curVisMode === "ink") {
    visInk.highlightLine(line);
  } else if (curVisMode === "duo") {
    visDuo.highlightLine(line);
  } else if (curVisMode === "card") {
    visCard.highlightLine(line);
  }

  curLine = line;
  updateMosaicLyric(line);
  startMosaicWordRaf(line);
  syncAiPvLineFocus();
}

function recenterLyric() {
  if (curLine >= 0 && allLyricLines.length) {
    highlightLine(curLine);
  }
}

// ================= 音频事件 =================

function ensureAudioCtxRunning() {
  if (!audioCtx) return;
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {
      // 自动切歌时 resume 可能被拒绝，延迟重试
      setTimeout(() => {
        if (audioCtx && audioCtx.state === "suspended" && !audio.paused) {
          audioCtx.resume().catch(() => {});
        }
      }, 100);
    });
  }
}

audio.addEventListener("play", () => {
  ensureAudioCtxRunning();
  document.body.classList.add("playing");
  $playIcon.setAttribute("href", "#ico-pause");
  playLyricAt(audio.currentTime * 1000);
  // 恢复播放后重启逐字高亮 rAF（暂停时 rAF 会自行停止）
  if (mosaicExpandedTile && curLine >= 0) startMosaicWordRaf(curLine);
  setMediaSessionPlaybackState(true);
  syncMosaicPlayIcon();
  syncWallPlayIcons();
});
audio.addEventListener("pause", () => {
  document.body.classList.remove("playing");
  $playIcon.setAttribute("href", "#ico-play");
  lrc.pause();
  setMediaSessionPlaybackState(false);
  syncMosaicPlayIcon();
  syncWallPlayIcons();
  if (!nativePlaying && !biliTeardown && audio.currentSrc) {
    savePlayPosition(songKey(state.playlist[state.index]), audio.currentTime);
  }
});

function updatePlayButton(playing) {
  nativePlaying = playing;
  if (playing) {
    document.body.classList.add("playing");
    $playIcon.setAttribute("href", "#ico-pause");
    // 恢复歌词滚动
    if (nativeLastPos > 0) playLyricAt(nativeLastPos * 1000);
    // 恢复逐字高亮 rAF
    if (mosaicExpandedTile && curLine >= 0) startMosaicWordRaf(curLine);
    // 播放即按当前歌词自动生成 AI 动态歌词（有缓存则直接套用）
    scheduleAiPvAuto();
  } else {
    document.body.classList.remove("playing");
    $playIcon.setAttribute("href", "#ico-play");
    // 暂停歌词滚动
    lrc.pause();
    saveOutgoingPosition();
  }
  setMediaSessionPlaybackState(playing);
  // 音乐墙：同步放大卡片上的播放/暂停图标
  syncMosaicPlayIcon();
  syncWallPlayIcons();
}

// ================= 原生播放位置追踪 =================
let nativeDuration = 0;
let nativePollTimer = null;
let nativeUiTimer = null;
let nativeRafId = null;
let nativeSwitching = false; // 切歌中，防止 empty 误触发自动下一首
let nativeSeekTime = 0; // seek 保护期时间戳，0 表示无 seek
let smtcSyncTimer = 0;

function renderNativePlayhead() {
  if (state.seeking) return;
  const pos = getPlayerPositionMs() / 1000;
  $cur.textContent = fmtTime(pos);
  if (nativeDuration > 0) {
    $seek.value = (pos / nativeDuration) * 1000;
    setRangeFill($seek);
  }
  if (!nativePaused) playLyricAt(pos * 1000);
}

function syncNativeUiTicker() {
  const shouldRun = !!nativePlaying && !nativePaused && !document.hidden;
  if (shouldRun && !nativeUiTimer) {
    nativeUiTimer = setInterval(renderNativePlayhead, 100);
  } else if (!shouldRun && nativeUiTimer) {
    clearInterval(nativeUiTimer);
    nativeUiTimer = null;
  }
}

function startNativePolling() {
  if (nativePollTimer) clearInterval(nativePollTimer);
  // 250ms 从 Rust 拉取锚点，界面与歌词由本地时钟在两次 IPC 之间推进
  const poll = async () => {
    try {
      // 一次 IPC 拿齐位置/暂停/空状态，避免多次往返
      const st = await tauriInvoke("audio_get_state");
      const pos = st.position;
      const paused = st.paused;
      const empty = st.empty;

      if (empty && !nativeSwitching) {
        if (nativePlayedThisTrack) {
          // 正常播完：单曲循环或切下一首
          stopNativePolling();
          if (state.mode === "single") playSong(state.index);
          else next();
          return;
        }
        // 还没出声：渐进缓冲刚启动时 sink 可能短暂为空，先给 20 秒宽限期
        const waited = nativeLoadStartedAt
          ? performance.now() - nativeLoadStartedAt
          : 0;
        if (nativeLoadStartedAt && waited < 20000) return;
        stopNativePolling();
        const song = state.playlist[state.index];
        if (song?.url?.startsWith("netease-url:")) {
          // 链接失效或下载异常：换新链接重试，最多 3 次
          scheduleNeteaseRetry(
            state.index,
            song.url.replace("netease-url:", ""),
          );
        } else if (song?.url?.startsWith("qishui-url:")) {
          scheduleQishuiRetry(
            state.index,
            song.url.replace("qishui-url:", ""),
          );
        } else {
          updatePlayButton(false);
          setMediaSessionPlaybackState(false);
          tip("这首歌无法播放（加载或解码失败）", "err");
        }
        return;
      }

      nativeLastPos = pos;
      nativeLastPosTime = performance.now();
      nativePaused = paused;
      syncNativeUiTicker();
      if (nativePlayedThisTrack || pos > 0.2) nativePlayedThisTrack = true;

      // 每 5 秒记录一次播放进度，供下次进入时恢复
      if (!paused && pos > 1) {
        const now = performance.now();
        if (now - lastPosSaveTime > 5000) {
          lastPosSaveTime = now;
          const song = state.playlist[state.index];
          savePlayPosition(songKey(song), pos);
        }
      }

      const actuallyPlaying = !paused;
      if (actuallyPlaying !== nativePlaying) {
        updatePlayButton(actuallyPlaying);
        // 播放状态变化时，动态调整轮询频率
        stopNativePolling();
        startNativePolling();
        return; // 重新开始轮询，当前这次直接返回
      }

      // 拖动中不更新进度条
      if (!state.seeking) {
        // 兜底：如果时长仍为 0，尝试从 Rust 获取（仅一次）
        if (nativeDuration <= 0) {
          try {
            const rustDur = await tauriInvoke("audio_get_duration");
            if (rustDur) {
              nativeDuration = rustDur;
              $dur.textContent = fmtTime(nativeDuration);
              tauriInvoke("audio_set_duration", {
                duration: nativeDuration,
              }).catch(() => {});
            }
          } catch (e) {}
        }
        renderNativePlayhead();
      }

      // 同步 SMTC 进度（节流：每 500ms 一次）
      if (smtcReady) {
        const now = performance.now();
        if (now - smtcSyncTimer >= 500) {
          smtcSyncTimer = now;
          mediaControls.updatePosition(pos).catch(() => {});
        }
      }
    } catch (e) {}
  };
  // 暂停时 500ms，播放时 250ms；窗口在后台时降到 1s，减少无谓 IPC
  const interval = document.hidden ? 1000 : nativePaused ? 500 : 250;
  poll();
  syncNativeUiTicker();
  nativePollTimer = setInterval(poll, interval);
}

// 前后台切换：原生轮询降频但继续走歌词时钟；可视动画先停，回前台校准后再恢复
let visibilityResumeTimer = 0;
document.addEventListener("visibilitychange", () => {
  clearTimeout(visibilityResumeTimer);
  syncLevelsStream();
  if (nativePollTimer) startNativePolling();
  if (document.hidden) {
    pauseLyricVisualizers();
    stopMosaicWordRaf();
    syncPvRunning();
    syncAiPvRunning();
    if (mosaicRafId) {
      cancelAnimationFrame(mosaicRafId);
      mosaicRafId = null;
    }
    return;
  }
  // 等一次后台轮询结果回来再恢复，防止首帧用旧位置高亮
  visibilityResumeTimer = setTimeout(() => {
    syncLyricClockNow();
    resumeCurrentLyricVisualizer();
    syncPvRunning();
    syncAiPvRunning();
    if (mosaicExpandedTile && curLine >= 0) startMosaicWordRaf(curLine);
    if (document.body.classList.contains("mosaic-mode")) startMosaicRaf();
    if (typeof pollAudioOutput === "function") pollAudioOutput(true);
  }, 140);
});

function stopNativePolling() {
  if (nativePollTimer) {
    clearInterval(nativePollTimer);
    nativePollTimer = null;
  }
  if (nativeUiTimer) {
    clearInterval(nativeUiTimer);
    nativeUiTimer = null;
  }
}
audio.addEventListener("ended", () => {
  if (state.mode === "single") {
    audio.currentTime = 0;
    audio.play().catch(() => {});
  } else {
    next();
  }
});
audio.addEventListener("seeked", () => {
  if (!audio.paused) playLyricAt(audio.currentTime * 1000);
});
audio.addEventListener("loadeddata", () => {
  // EQ 模式下，音频数据加载完成后确保 AudioContext 在运行
  if (!audio.paused) ensureAudioCtxRunning();
});
audio.addEventListener("canplay", () => {
  if (!audio.paused) ensureAudioCtxRunning();
});
audio.addEventListener("loadedmetadata", () => {
  $dur.textContent = fmtTime(audio.duration);
  audio.playbackRate = speeds[curSpeedIndex];
});
audio.addEventListener("timeupdate", () => {
  if (state.seeking) return;
  $cur.textContent = fmtTime(audio.currentTime);
  if (audio.duration) {
    $seek.value = (audio.currentTime / audio.duration) * 1000;
    setRangeFill($seek);
  }
});
audio.addEventListener("volumechange", () => {
  const muted = audio.muted || audio.volume === 0;
  $muteIcon.setAttribute(
    "href",
    muted
      ? "#ico-volume-xmark"
      : audio.volume < 0.5
        ? "#ico-volume-low"
        : "#ico-volume-high",
  );
});
audio.addEventListener("error", () => {
  const err = audio.error;
  // 清空 src 时也会触发 error，此时没有真实音频源，忽略即可
  if (!err || !audio.currentSrc) return;
  if (qishuiMediaActive) {
    qishuiMediaActive = false;
    const song = state.playlist[state.index];
    if (song?.url?.startsWith("qishui-url:")) {
      scheduleQishuiRetry(
        state.index,
        song.url.replace("qishui-url:", ""),
      );
      return;
    }
  }
  if (err) {
    let msg = "播放出错";
    switch (err.code) {
      case 1:
        msg = "加载已中止";
        break;
      case 2:
        msg = "网络错误，无法加载音频";
        break;
      case 3:
        msg = "音频解码失败（文件格式不支持）";
        break;
      case 4:
        msg = "音频源不被支持或被 CSP 拦截";
        break;
    }
    tip(msg, "err");
  }
});

// 停止 HTML 音频元素的播放/加载：直接赋 src="" 会触发一次假的网络错误提示
function stopHtmlAudio() {
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch (e) {
    // 忽略
  }
}

// ================= 系统媒体会话（tauri-plugin-media） =================
let smtcReady = false;

async function smtcInit() {
  if (IS_FLOAT_WINDOW || IS_PV_WALL) return; // 只由主窗注册系统媒体会话
  try {
    await mediaControls.initialize("com.mrl.mlplayer", "ML Player");
    smtcReady = true;
    console.log("[SMTC] initialize OK");

    // 用 Tauri 事件监听 SMTC 回调（插件 JS 端 setEventHandler 未实现）
    let lastEventTime = 0;
    let lastEventType = "";
    listen("media://event", (event) => {
      if (IS_FLOAT_WINDOW) return; // 悬浮窗不响应 SMTC，避免与主窗双倍处理
      const ev = event.payload;
      console.log("[SMTC] event raw:", JSON.stringify(ev));
      const rawType = ev.eventType;
      let type, data;
      if (typeof rawType === "string") {
        type = rawType;
      } else if (typeof rawType === "object" && rawType !== null) {
        const keys = Object.keys(rawType);
        type = keys[0];
        data = rawType[keys[0]];
      }
      // 防抖：300ms 内相同事件忽略（Windows SMTC 偶发重复触发）
      const now = Date.now();
      if (type === lastEventType && now - lastEventTime < 300) {
        console.log("[SMTC] debounce skip:", type);
        return;
      }
      lastEventTime = now;
      lastEventType = type;
      console.log("[SMTC] event type:", type, "data:", data);
      switch (type) {
        case "play":
          resumePlayback()
            .then(() => {
              console.log("[SMTC] audio_resume OK");
              if (!biliMediaActive && !qishuiMediaActive) updatePlayButton(true);
            })
            .catch((e) => console.error("[SMTC] audio_resume FAILED:", e));
          break;
        case "pause":
          pausePlayback()
            .then(() => {
              console.log("[SMTC] audio_pause OK");
              if (!biliMediaActive && !qishuiMediaActive) updatePlayButton(false);
            })
            .catch((e) => console.error("[SMTC] audio_pause FAILED:", e));
          break;
        case "playPause":
          if (biliMediaActive || qishuiMediaActive) {
            if (audio.paused) resumePlayback();
            else pausePlayback();
            break;
          }
          tauriInvoke("audio_is_paused")
            .then((paused) => {
              if (paused) {
                resumePlayback()
                  .then(() => updatePlayButton(true))
                  .catch((e) =>
                    console.error("[SMTC] audio_resume FAILED:", e),
                  );
              } else {
                pausePlayback()
                  .then(() => updatePlayButton(false))
                  .catch((e) => console.error("[SMTC] audio_pause FAILED:", e));
              }
            })
            .catch((e) => console.error("[SMTC] audio_is_paused FAILED:", e));
          break;
        case "next":
          next();
          break;
        case "previous":
          prev();
          break;
        case "stop":
          if (biliMediaActive || qishuiMediaActive) {
            pausePlayback();
          } else {
            tauriInvoke("audio_stop")
              .then(() => updatePlayButton(false))
              .catch((e) => console.error("[SMTC] audio_stop FAILED:", e));
          }
          break;
        case "seekTo":
        case "setPosition":
          if (typeof data === "number") {
            if (biliMediaActive || qishuiMediaActive) {
              seekToMs(data * 1000);
            } else {
              tauriInvoke("audio_seek", { position: data }).catch((e) =>
                console.error("[SMTC] audio_seek FAILED:", e),
              );
            }
          }
          break;
      }
    });
    console.log("[SMTC] event handler set (via Tauri event)");
  } catch (e) {
    console.error("[SMTC] initialize FAILED:", e);
  }
}
smtcInit();

function updateMediaSession(song) {
  const metadata = {
    title: song.name || "未知歌曲",
    artist: song.artist || "未知歌手",
    album: song.album || "ML Player",
    artworkData: "", // 插件要求此字段，空字符串表示无封面
  };

  if (nativeDuration > 0) {
    metadata.duration = nativeDuration;
  }

  const info = {
    status: PlaybackStatus.Playing,
    position: 0,
  };

  if (!smtcReady) {
    console.warn("[SMTC] not ready, queuing updateNowPlaying");
    const retry = setInterval(() => {
      if (smtcReady) {
        clearInterval(retry);
        mediaControls
          .updateNowPlaying(metadata, info)
          .then(() => {
            console.log(
              "[SMTC] updateNowPlaying OK (delayed):",
              metadata.title,
            );
            // 元数据设置成功后，异步加载封面
            if (song.pic) loadArtwork(coverUrl(song.pic, 520));
          })
          .catch((e) => {
            console.error("[SMTC] updateNowPlaying FAILED (delayed):", e);
          });
      }
    }, 500);
    setTimeout(() => clearInterval(retry), 10000);
    return;
  }

  mediaControls
    .updateNowPlaying(metadata, info)
    .then(() => {
      console.log("[SMTC] updateNowPlaying OK:", metadata.title);
      // 元数据设置成功后，异步加载封面
      if (song.pic) loadArtwork(coverUrl(song.pic, 520));
    })
    .catch((e) => {
      console.error("[SMTC] updateNowPlaying FAILED:", e);
    });
}

// 异步加载封面图并更新 SMTC
function loadArtwork(picUrl) {
  if (!smtcReady) return;
  if (!picUrl.startsWith("http://") && !picUrl.startsWith("https://")) return;
  fetch(picUrl)
    .then((r) => r.blob())
    .then((blob) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64 = reader.result.split(",")[1];
        // 只更新封面，不覆盖 title/artist/album
        const song = state.playlist[state.index];
        const metadata = {
          title: song?.name || "未知歌曲",
          artist: song?.artist || "未知歌手",
          album: "ML Player",
          artworkData: base64,
        };
        if (nativeDuration > 0) metadata.duration = nativeDuration;
        mediaControls
          .updateNowPlaying(metadata, {
            status: PlaybackStatus.Playing,
            position: nativeLastPos || 0,
          })
          .catch(() => {});
      };
      reader.readAsDataURL(blob);
    })
    .catch(() => {});
}

function setMediaSessionPlaybackState(playing) {
  if (!smtcReady) return;
  const status = playing ? PlaybackStatus.Playing : PlaybackStatus.Paused;
  mediaControls
    .updatePlaybackStatus(status)
    .then(() => {
      console.log("[SMTC] playbackStatus OK:", status);
    })
    .catch((e) => {
      console.error("[SMTC] playbackStatus FAILED:", e);
    });
}

// 监听系统媒体控制（HTML5 Media Session 作为备用）
function setupMediaSessionActions() {
  if (IS_FLOAT_WINDOW || IS_PV_WALL) return; // 副窗不处理媒体键，避免双倍切歌
  if (!("mediaSession" in navigator)) return;

  const actionHandlers = [
    [
      "play",
      () => {
        resumePlayback().catch(() => {});
        if (!biliMediaActive && !qishuiMediaActive) updatePlayButton(true);
      },
    ],
    [
      "pause",
      () => {
        pausePlayback().catch(() => {});
        if (!biliMediaActive && !qishuiMediaActive) updatePlayButton(false);
      },
    ],
    [
      "previoustrack",
      () => {
        prev();
      },
    ],
    [
      "nexttrack",
      () => {
        next();
      },
    ],
    [
      "stop",
      () => {
        if (biliMediaActive || qishuiMediaActive) pausePlayback();
        else tauriInvoke("audio_stop").catch(() => {});
        if (!biliMediaActive && !qishuiMediaActive) updatePlayButton(false);
      },
    ],
  ];

  for (const [action, handler] of actionHandlers) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (e) {
      // 静默忽略
    }
  }
}

// 初始化媒体会话
setupMediaSessionActions();

// 启动时同步 EQ 参数到 Rust 原生引擎
syncEQToRust();

// 启动时同步音质模式到 Rust，并更新 UI
{
  const m = QUALITY_MODES[curQuality] || QUALITY_MODES.standard;
  $qualityBtn.textContent = m.name;
  $qualityBtn.classList.toggle("active", curQuality !== "standard");
  tauriInvoke("audio_set_quality", {
    low: m.low,
    mid: m.mid,
    high: m.high,
  }).catch(() => {});
}

// 初始化媒体会话
setupMediaSessionActions();

// 监听文件关联打开事件
listen("open-file", (event) => {
  if (IS_FLOAT_WINDOW || IS_PV_WALL) return; // 文件关联只由主窗处理
  const filePath = event.payload;
  if (!filePath) return;
  tauriInvoke("process_dropped_files", { paths: [filePath] })
    .then((resultJson) => {
      const result = JSON.parse(resultJson);
      const songs = result.songs || [];
      if (!songs.length) {
        tip("无法识别该音频文件", "err");
        return;
      }
      const normalized = songs.map((s) => ({
        name: s.name,
        artist: s.artist || "本地音乐",
        url: convertFileSrc(s.url),
        pic: s.pic ? convertFileSrc(s.pic) : "",
        lrc: "",
        isLocal: true,
        localPath: s.url,
        localLrcText: s.lrc_text || "",
      }));
      state.curType = "local";
      state.curId = null;
      state.localFolderPath = "";
      applyPlaylist(normalized, `文件打开 (${normalized.length} 首)`);
      tip(`已添加 ${normalized.length} 首歌曲`, "ok");
    })
    .catch((err) => tip(`打开文件失败：${err}`, "err"));
});

// 播放时更新媒体会话
audio.addEventListener("play", () => {
  setMediaSessionPlaybackState(true);
});
audio.addEventListener("pause", () => {
  setMediaSessionPlaybackState(false);
});

// 更新播放位置（用于系统进度显示）
audio.addEventListener("timeupdate", () => {
  if (!audio.duration) return;
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      playbackRate: audio.playbackRate,
      position: audio.currentTime,
    });
  } catch (e) {
    // 静默忽略
  }
  // 同步到 SMTC 插件
  if (smtcReady) {
    mediaControls.updatePosition(audio.currentTime).catch(() => {});
  }
});

// ================= 页面 / 本地音乐库 =================
// ================= 内存回收工具 =================
// 释放容器内所有图片内存（清空 backgroundImage 和 img src）
function releaseImages(container) {
  if (!container) return;
  container.querySelectorAll("img").forEach((img) => {
    img.src = "";
    img.removeAttribute("src");
  });
  container.querySelectorAll('[style*="background-image"]').forEach((el) => {
    el.style.backgroundImage = "none";
  });
  // 懒加载占位元素
  container.querySelectorAll(".lazy-cover").forEach((el) => {
    el.style.backgroundImage = "none";
    el.classList.remove("loaded");
  });
}

// 清理页面 DOM 和图片（切换页面时对离开的页面调用）
let currentPageName = "home";
function cleanupPageMemory(pageName) {
  switch (pageName) {
    case "discover":
      // 发现页有大量封面图，清空释放内存
      if ($discoverGrid) {
        releaseImages($discoverGrid);
        $discoverGrid.innerHTML = "";
        $discoverGrid.style.display = "none";
      }
      if ($discoverLoading) $discoverLoading.style.display = "none";
      break;
    case "search":
      // 搜索结果可能很多，清空列表
      if ($searchList) {
        releaseImages($searchList);
        destroySongView($searchList);
        $searchList.innerHTML = "";
        $searchList.style.display = "none";
      }
      if ($searchEmpty) $searchEmpty.style.display = "none";
      break;
    case "liked":
      // 喜欢的音乐列表，保留数据但清空 DOM（下次进入会重新渲染）
      if ($likedList) {
        releaseImages($likedList);
        destroySongView($likedList);
        $likedList.innerHTML = "";
      }
      break;
    case "collections":
      // 歌单详情的歌曲列表可能很大
      if ($collectionSongList) {
        releaseImages($collectionSongList);
        destroySongView($collectionSongList);
        $collectionSongList.innerHTML = "";
      }
      break;
    case "local":
      // 本地曲库列表可能很多，清空 DOM（下次进入会重新渲染）
      if ($localList) {
        releaseImages($localList);
        destroySongView($localList);
        $localList.innerHTML = "";
      }
      break;
  }
}

function showPage(pageName) {
  // 切换页面时退出批量模式
  if (typeof batchState !== "undefined" && batchState && batchState.active) {
    exitBatchMode(false);
  }

  // 离开当前页面前清理内存（大列表/大图片页面）
  if (currentPageName !== pageName) {
    cleanupPageMemory(currentPageName);
    currentPageName = pageName;
  }

  $pages.forEach((page) =>
    page.classList.toggle("active", page.id === `page-${pageName}`),
  );
  // 播放页没有独立导航项
  $sideButtons.forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.page === pageName),
  );
  if (pageName !== "home" && homeCarouselTimer) {
    clearInterval(homeCarouselTimer);
    homeCarouselTimer = null;
  }
  if (pageName === "home") renderHome();
  if (pageName === "liked") renderLiked();
  if (pageName === "collections") renderCollections();
  if (pageName === "discover") loadDiscoverPage();
  if (pageName === "local") renderLocalPage();
  if (pageName === "wall") {
    // 页面之前处于隐藏状态时封面墙没有排布，进入时补渲染一次
    if (
      document.body.classList.contains("mosaic-mode") &&
      state.playlist.length &&
      !$list.querySelector(".mosaic-wall, .poster-wall, .film-wall, .constellation-wall, .shelf-wall")
    ) {
      renderList();
    }
    restoreMosaicSelection(); // 切回播放页时重新居中到正在播放的卡片
    document
      .querySelectorAll(".poster-wall, .film-wall")
      .forEach((wall) => syncTrackWallActive(wall, true));
    document
      .querySelectorAll(".constellation-wall")
      .forEach((wall) => {
        wall._centeredKey = "";
        syncConstellationActive(wall, true);
      });
    document
      .querySelectorAll(".shelf-wall")
      .forEach((wall) => {
        wall._centeredKey = "";
        syncShelfActive(wall, true);
      });
  }

  // 切换页面后提示 GC（WebView2 下提示回收无用内存）
  if (window.gc) {
    try {
      window.gc();
    } catch (e) {}
  }
}

// ================= 歌单发现页逻辑 =================
function loadDiscoverPage() {
  // 初始化 tab 事件（只绑定一次）
  if (!$discoverGrid.dataset.bound) {
    $discoverGrid.dataset.bound = "1";
    document.querySelectorAll(".discover-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        discoverTab = tab.dataset.tab;
        document
          .querySelectorAll(".discover-tab")
          .forEach((t) =>
            t.classList.toggle("active", t.dataset.tab === discoverTab),
          );
        loadDiscoverContent(false);
      });
    });
    $discoverRefreshBtn.addEventListener("click", () => {
      const now = Date.now();
      const wait = DISCOVER_REFRESH_COOLDOWN - (now - discoverLastRefresh);
      if (wait > 0) {
        tip(`刷新太频繁了，${Math.ceil(wait / 1000)} 秒后再试`, "err");
        return;
      }
      discoverLastRefresh = now;
      // 清缓存强制刷新
      if (discoverTab === "recommend") discoverRecommendCache = null;
      else discoverToplistCache = null;
      loadDiscoverContent(true);
    });
  }
  loadDiscoverContent(false);
}

function loadDiscoverContent(force) {
  if (discoverTab === "recommend") {
    $discoverTitle.textContent = "推荐歌单";
    $discoverSubtitle.textContent = isLoggedInNe()
      ? "根据你的听歌口味推荐"
      : "登录后查看个性化推荐";
    if (!force && discoverRecommendCache) {
      renderDiscoverPlaylists(discoverRecommendCache, "recommend");
      return;
    }
    $discoverLoading.style.display = "block";
    $discoverGrid.style.display = "none";
    $discoverEmpty.style.display = "none";
    const cookie = getNeCookie();
    tauriInvoke("netease_recommend", { cookie })
      .then((txt) => {
        const list = JSON.parse(txt);
        discoverRecommendCache = list;
        renderDiscoverPlaylists(list, "recommend");
      })
      .catch((err) => {
        tip(`加载推荐歌单失败：${err}`, "err");
        $discoverLoading.style.display = "none";
        $discoverEmpty.style.display = "flex";
      });
  } else {
    $discoverTitle.textContent = "排行榜";
    $discoverSubtitle.textContent = "网易云音乐官方榜单";
    if (!force && discoverToplistCache) {
      renderDiscoverPlaylists(discoverToplistCache, "toplist");
      return;
    }
    $discoverLoading.style.display = "block";
    $discoverGrid.style.display = "none";
    $discoverEmpty.style.display = "none";
    tauriInvoke("netease_toplist")
      .then((txt) => {
        const list = JSON.parse(txt);
        discoverToplistCache = list;
        renderDiscoverPlaylists(list, "toplist");
      })
      .catch((err) => {
        tip(`加载榜单失败：${err}`, "err");
        $discoverLoading.style.display = "none";
        $discoverEmpty.style.display = "flex";
      });
  }
}

function formatPlayCount(count) {
  if (count >= 100000000) return (count / 100000000).toFixed(1) + "亿";
  if (count >= 10000) return (count / 10000).toFixed(1) + "万";
  return count.toString();
}

function renderDiscoverPlaylists(list, type) {
  $discoverLoading.style.display = "none";
  if (!list || !list.length) {
    $discoverGrid.style.display = "none";
    $discoverEmpty.style.display = "flex";
    return;
  }
  $discoverEmpty.style.display = "none";
  $discoverGrid.style.display = "grid";
  $discoverGrid.innerHTML = list
    .map((item) => {
      const cover = item.cover || "";
      const name = item.name || "";
      const id = item.id || "";
      const playCount = item.playCount || 0;
      const updateFreq = item.updateFrequency || "";
      const topTracks = item.topTracks || [];
      const tracksHtml = topTracks.length
        ? `<div class="toplist-update">${topTracks
            .slice(0, 3)
            .map((t, i) => `<div>${i + 1}. ${t}</div>`)
            .join("")}</div>`
        : `<div class="toplist-update">${formatPlayCount(playCount)} 次播放</div>`;
      const badge =
        type === "toplist" && updateFreq
          ? `<span class="toplist-cat">${updateFreq}</span>`
          : "";
      return `
            <div class="toplist-card" data-id="${id}" data-type="playlist">
                <div class="toplist-cover lazy-cover" data-lazy="${cover}?param=300y300">
                    <span class="play-count">▶ ${formatPlayCount(playCount)}</span>
                </div>
                <div class="toplist-info">
                    <div class="toplist-name" title="${name}">${name}</div>
                    ${tracksHtml}
                    ${badge}
                </div>
            </div>
        `;
    })
    .join("");

  // 绑定点击事件
  $discoverGrid.querySelectorAll(".toplist-card").forEach((card) => {
    card.addEventListener("click", () => {
      const id = card.dataset.id;
      parseAndLoad("playlist", id, false);
      showPage("wall");
    });
  });

  // 封面懒加载
  $discoverGrid
    .querySelectorAll(".lazy-cover")
    .forEach((el) => lazyObserve(el));
}

function getLiked() {
  return readJSON(LIKED_KEY, []);
}

function isLiked(song) {
  const key = songKey(song);
  return getLiked().some((item) => songKey(item) === key);
}

function updatePlayerLikeBtn(song) {
  if (!$playerLikeBtn || !$playerLikeIcon) return;
  const liked = isLiked(song);
  $playerLikeIcon.setAttribute(
    "href",
    liked ? "#ico-heart" : "#ico-heart-regular",
  );
  $playerLikeBtn.classList.toggle("active", liked);
  $playerLikeBtn.title = liked ? "取消喜欢" : "添加到我喜欢的音乐";
}

function toggleLike(song) {
  const normalized = normalizeSong(song);
  const key = songKey(normalized);
  let liked = getLiked();
  const exists = liked.some((item) => songKey(item) === key);
  liked = exists
    ? liked.filter((item) => songKey(item) !== key)
    : [normalized, ...liked];
  writeJSON(LIKED_KEY, liked);
  // 网易云歌曲：同步到账号红心
  syncNeteaseLike(normalized, !exists);
  tip(exists ? "已取消喜欢" : "已添加到我喜欢的音乐", exists ? "" : "ok");
  if (document.body.classList.contains("mosaic-mode")) {
    // 音乐墙下重建整面墙会打乱布局并让正在播放的卡片失去居中，只做增量更新
    if (mosaicPanel && mosaicPanel._like && mosaicExpandedTile) {
      const cur = mosaicExpandedTile._song;
      if (cur && songKey(cur) === key) {
        updateMosaicLikeBtn(mosaicPanel._like, normalized);
      }
    }
    // 正在看我喜欢的音乐墙面：取消喜欢时直接把对应卡片摘掉
    const likedWall = $likedList.querySelector(".mosaic-wall");
    if (likedWall && exists) {
      const matches = likedWall._tileByKey && likedWall._tileByKey.get(key);
      const tile = matches && matches.length ? matches[0] : null;
      if (tile) {
        if (mosaicExpandedTile === tile) collapseMosaicTile();
        unregisterMosaicTile(likedWall, tile);
        tile.remove();
        if (!likedWall.querySelector(".mosaic-tile")) {
          $likedList.innerHTML = "";
          $likedList.style.display = "none";
          $likedEmpty.style.display = "flex";
        }
      }
    }
    const likedPoster = $likedList.querySelector(".poster-wall");
    if (likedPoster && exists) {
      const matches = likedPoster._cardByKey && likedPoster._cardByKey.get(key);
      const card = matches && matches.length ? matches[0] : null;
      if (card) {
        unregisterWallCard(likedPoster, card);
        card.remove();
        if (!likedPoster.querySelector(".poster-card")) {
          $likedList.innerHTML = "";
          $likedList.style.display = "none";
          $likedEmpty.style.display = "flex";
        }
      }
    }
    const likedFilm = $likedList.querySelector(".film-wall");
    if (likedFilm && exists) {
      const matches = likedFilm._cardByKey && likedFilm._cardByKey.get(key);
      const card = matches && matches.length ? matches[0] : null;
      if (card) {
        unregisterWallCard(likedFilm, card);
        card.remove();
        if (!likedFilm.querySelector(".poster-card")) {
          $likedList.innerHTML = "";
          $likedList.style.display = "none";
          $likedEmpty.style.display = "flex";
        }
      }
    }
    const likedSky = $likedList.querySelector(".constellation-wall");
    if (likedSky && exists) {
      const matches = likedSky._cardByKey && likedSky._cardByKey.get(key);
      const node = matches && matches.length ? matches[0] : null;
      if (node) {
        unregisterWallCard(likedSky, node);
        node.remove();
        if (!likedSky.querySelector(".constellation-node")) {
          $likedList.innerHTML = "";
          $likedList.style.display = "none";
          $likedEmpty.style.display = "flex";
        } else {
          likedSky._centeredKey = "";
          syncConstellationActive(likedSky, true);
        }
      }
    }
    $likedCount.textContent = `${getLiked().length} 首`;
  } else {
    renderList();
    renderLiked();
  }
  renderSearchResults();
  renderCollections();
  if (state.index >= 0 && state.playlist[state.index]) {
    updatePlayerLikeBtn(state.playlist[state.index]);
  }
}

function renderLiked() {
  const liked = getLiked();
  $likedCount.textContent = `${liked.length} 首`;
  $likedPage.classList.toggle("liked-empty-state", liked.length === 0);
  $likedEmpty.style.display = liked.length ? "none" : "flex";
  cancelWallCenter($likedList.querySelector(".poster-wall"));
  cancelWallCenter($likedList.querySelector(".film-wall"));
  $likedList.querySelector(".poster-wall")?._coverObserver?.disconnect();
  $likedList.querySelector(".film-wall")?._coverObserver?.disconnect();
  $likedList.querySelector(".film-wall")?._releaseObserver?.disconnect();
  $likedList.querySelector(".constellation-wall")?._coverObserver?.disconnect();
  destroySongView($likedList);
  $likedList.innerHTML = "";
  if (!liked.length) {
    $likedList.style.display = "none";
    return;
  }
  // 音乐墙模式：我喜欢的音乐也用封面墙展示
  if (document.body.classList.contains("mosaic-mode")) {
    $likedList.style.display = "block";
    // 页面隐藏时先不排布（布局尺寸为 0），进入页面时会重新渲染
    if (!$likedList.closest(".page.active")) return;
    const wallStyle = getWallStyle();
    const layout = getWallThemeLayout(wallStyle);
    if (layout === "poster") {
      renderPosterWall($likedList, liked, {
        play: (i) => playSongFromList(liked, i),
      });
    } else if (layout === "film") {
      renderFilmWall($likedList, liked, {
        play: (i) => playSongFromList(liked, i),
      });
    } else if (layout === "constellation") {
      renderConstellationWall($likedList, liked, {
        play: (i) => playSongFromList(liked, i),
      });
    } else if (layout === "shelf") {
      renderShelfWall($likedList, liked, {
        play: (i) => playSongFromList(liked, i),
      });
    } else {
      renderMosaicWall($likedList, liked, {
        play: (i) => playSongFromList(liked, i),
      });
    }
    return;
  }
  $likedList.style.display = "flex";
  renderSongRows($likedList, liked, {
    onPlay: (i) => playSongFromList(liked, i),
  });
}

function playSongFromList(songs, index) {
  const list = songs.map(normalizeSong);
  const cur = state.index >= 0 ? state.playlist[state.index] : null;
  // 点的是当前正在播放的歌（最近播放/同一歌单再次进入）：不重新起播；
  // 暂停中则从当前位置继续，而不是从头播
  if (cur && list[index] && songKey(list[index]) === songKey(cur)) {
    if (!isPlaybackPlaying()) $play.click();
    return;
  }
  // 同一个歌单：直接切歌，不必重建列表
  if (cur && isSameQueue(list, state.playlist)) {
    playSong(index);
    return;
  }
  state.playlist = list;
  state.index = -1;
  renderList();
  playSong(index);
}

function getCollections() {
  return readJSON(COLLECTIONS_KEY, []);
}

function saveCollections(collections) {
  writeJSON(COLLECTIONS_KEY, collections);
}

function getSelectedCollection() {
  return (
    getCollections().find((item) => item.id === state.selectedCollectionId) ||
    null
  );
}

function createCollection() {
  const title = $collectionName.value.trim();
  if (!title) {
    tip("请先输入歌单名称", "err");
    return;
  }

  const collections = getCollections();
  const collection = {
    id: `col-${Date.now()}`,
    title,
    desc: $collectionDesc.value.trim(),
    cover: state.pendingCollectionCover || "",
    songs: [],
    createdAt: Date.now(),
  };
  collections.unshift(collection);
  saveCollections(collections);
  state.selectedCollectionId = collection.id;
  state.pendingCollectionCover = "";
  $collectionName.value = "";
  $collectionDesc.value = "";
  $collectionCover.value = "";
  closeCreateModal();
  tip("歌单已创建，点歌曲卡片的收藏按钮可加入歌曲", "ok");
  renderCollections();
}

function addSongToSelectedCollection(song) {
  const collections = getCollections();
  if (!collections.length) {
    openCreateModal();
    state.pendingCollectSong = normalizeSong(song);
    tip("还没有歌单，先创建一个吧", "err");
    return;
  }
  state.pendingCollectSong = normalizeSong(song);
  openCollectModal();
}

function openCreateModal() {
  $modalCreateCollection.classList.add("open");
  $coverPreview.style.backgroundImage = "";
  $coverPreview.classList.remove("has-image");
  $collectionName.focus();
}

function closeCreateModal() {
  $modalCreateCollection.classList.remove("open");
  $coverPreview.style.backgroundImage = "";
  $coverPreview.classList.remove("has-image");
}

function openCollectModal() {
  renderCollectList();
  $modalCollectSong.classList.add("open");
}

function closeCollectModal() {
  $modalCollectSong.classList.remove("open");
  state.pendingCollectSong = null;
}

function renderCollectList() {
  const collections = getCollections();
  const song = state.pendingCollectSong;
  $collectList.innerHTML = "";
  if (!collections.length) {
    $collectEmpty.style.display = "block";
    return;
  }
  $collectEmpty.style.display = "none";

  collections.forEach((collection) => {
    const btn = document.createElement("button");
    btn.className = "collect-item";
    const already = (collection.songs || []).some(
      (s) => songKey(s) === songKey(song),
    );
    if (already) btn.classList.add("added");
    btn.innerHTML = `
            <span class="collection-thumb lazy-cover" data-lazy-size="160" ${collection.cover ? `data-lazy="${collection.cover}"` : ""}></span>
            <span class="collect-item-info">
                <span class="collect-item-title">${collection.title}</span>
                <span class="collect-item-sub">${(collection.songs || []).length} 首${already ? " · 已收藏" : ""}</span>
            </span>
            <span class="collect-check"><svg class="icon"><use href="#ico-check"/></svg></span>
        `;
    btn.addEventListener("click", () => {
      if (already) {
        tip(`《${song.name}》已在「${collection.title}」里`, "");
        return;
      }
      if (!collection.songs) collection.songs = [];
      collection.songs.unshift(normalizeSong(song));
      saveCollections(collections);
      state.selectedCollectionId = collection.id;
      tip(`已加入「${collection.title}」`, "ok");
      closeCollectModal();
      renderCollections();
    });
    $collectList.appendChild(btn);
  });

  // 封面懒加载
  $collectList.querySelectorAll(".lazy-cover").forEach((el) => lazyObserve(el));
}

function renderCollections() {
  const collections = getCollections();
  if (!state.selectedCollectionId && collections.length) {
    state.selectedCollectionId = collections[0].id;
  }

  renderSidePlaylists(collections);

  const selected = getSelectedCollection();
  $collectionDetailEmpty.style.display = selected ? "none" : "flex";
  $collectionDetail.classList.toggle("active", !!selected);
  if (!selected) {
    destroySongView($collectionSongList);
    $collectionSongList.innerHTML = "";
    return;
  }

  const songs = selected.songs || [];
  $collectionTitle.textContent = selected.title;
  $collectionDescription.textContent = selected.desc || "这个歌单还没有描述";
  $collectionCount.textContent = `${songs.length} 首`;
  $collectionCoverPreview.style.backgroundImage = selected.cover
    ? `url('${selected.cover}')`
    : "none";
  renderSongRows($collectionSongList, songs, {
    onPlay: (i) => playSongFromList(songs, i),
  });
}

function renderCollectionButtons(container, collections, className) {
  container.innerHTML = "";
  collections.forEach((collection) => {
    const btn = document.createElement("button");
    btn.className = `${className} ${collection.id === state.selectedCollectionId ? "active" : ""}`;
    btn.innerHTML = `
            <span class="collection-thumb lazy-cover" data-lazy-size="160" ${collection.cover ? `data-lazy="${collection.cover}"` : ""}></span>
            <span class="collection-item-info">
                <span class="collection-item-title">${collection.title}</span>
                <span class="collection-item-sub">${(collection.songs || []).length} 首</span>
            </span>
        `;
    btn.addEventListener("click", () => {
      state.selectedCollectionId = collection.id;
      showPage("collections");
      renderCollections();
    });
    container.appendChild(btn);
  });
  // 封面懒加载
  container.querySelectorAll(".lazy-cover").forEach((el) => lazyObserve(el));
}

function deleteCollection(collectionId) {
  const collections = getCollections();
  const target = collections.find((c) => c.id === collectionId);
  if (!target) return;
  $deleteConfirmText.textContent = `确定要删除歌单「${target.title}」吗？删除后不可恢复。`;
  $modalDeleteConfirm.classList.add("open");
  $confirmDeleteBtn.onclick = () => {
    let cols = getCollections();
    cols = cols.filter((c) => c.id !== collectionId);
    saveCollections(cols);
    if (state.selectedCollectionId === collectionId) {
      state.selectedCollectionId = cols.length ? cols[0].id : null;
    }
    $modalDeleteConfirm.classList.remove("open");
    tip(`已删除歌单「${target.title}」`, "ok");
    renderCollections();
  };
}

function renderSidePlaylists(collections = getCollections()) {
  $sidePlaylists.innerHTML = "";
  collections.forEach((collection) => {
    const btn = document.createElement("button");
    btn.className = `side-playlist-btn ${collection.id === state.selectedCollectionId ? "active" : ""}`;
    const thumb = collection.cover
      ? `<span class="side-playlist-thumb lazy-cover" data-lazy-size="60" data-lazy="${collection.cover}"></span>`
      : `<span class="side-playlist-thumb no-cover"><svg class="icon"><use href="#ico-music"/></svg></span>`;
    const count = (collection.songs || []).length;
    btn.innerHTML = `${thumb}<span class="side-playlist-label">${collection.title}</span><span class="ne-playlist-count">${count}</span><span class="side-playlist-del" title="删除歌单"><svg class="icon"><use href="#ico-xmark"/></svg></span>`;
    btn.addEventListener("click", () => {
      state.selectedCollectionId = collection.id;
      showPage("collections");
      renderCollections();
    });
    btn.querySelector(".side-playlist-del").addEventListener("click", (e) => {
      e.stopPropagation();
      deleteCollection(collection.id);
    });
    $sidePlaylists.appendChild(btn);
  });
  // 封面懒加载
  $sidePlaylists
    .querySelectorAll(".lazy-cover")
    .forEach((el) => lazyObserve(el));
}

// ================= 网易云用户歌单 =================
let nePlaylistsCache = null;

function loadNeUserPlaylists() {
  if (!isLoggedInNe()) {
    $nePlaylistsSection.style.display = "none";
    $sideNePlaylists.style.display = "none";
    $sideNePlaylists.innerHTML = "";
    nePlaylistsCache = null;
    return;
  }

  $nePlaylistsSection.style.display = "flex";
  $sideNePlaylists.style.display = "flex";

  if (nePlaylistsCache) {
    renderNeSidePlaylists(nePlaylistsCache);
    return;
  }

  $sideNePlaylists.innerHTML =
    '<div style="padding:8px 12px;color:var(--txt-dim);font-size:0.82rem;">加载中…</div>';

  tauriInvoke("netease_user_playlists", { cookie: getNeCookie() })
    .then((result) => {
      nePlaylistsCache = JSON.parse(result);
      renderNeSidePlaylists(nePlaylistsCache);
    })
    .catch((err) => {
      $sideNePlaylists.innerHTML = `<div style="padding:8px 12px;color:var(--txt-dim);font-size:0.82rem;">加载失败</div>`;
    });
}

// 网易云歌单刷新：清缓存重新拉取
document
  .getElementById("ne-playlists-refresh")
  .addEventListener("click", () => {
    nePlaylistsCache = null;
    loadNeUserPlaylists();
  });

function renderNeSidePlaylists(playlists) {
  $sideNePlaylists.innerHTML = "";
  playlists.forEach((pl) => {
    const btn = document.createElement("button");
    btn.className = "side-playlist-btn ne-playlist-btn";
    const thumb = pl.cover
      ? `<span class="side-playlist-thumb lazy-cover" data-lazy-size="60" data-lazy="${pl.cover}"></span>`
      : `<span class="side-playlist-thumb no-cover"><svg class="icon"><use href="#ico-music"/></svg></span>`;
    btn.innerHTML = `${thumb}<span class="side-playlist-label">${pl.name}</span><span class="ne-playlist-count">${pl.trackCount}</span>`;
    btn.addEventListener("click", () => {
      showPage("wall");
      parseAndLoad("playlist", String(pl.id), true, true, false);
    });
    $sideNePlaylists.appendChild(btn);
  });
  // 封面懒加载
  $sideNePlaylists
    .querySelectorAll(".lazy-cover")
    .forEach((el) => lazyObserve(el));
}

function applyStoredBackground() {
  const bg = localStorage.getItem(BG_KEY);
  $bg.style.backgroundImage = bg ? `url('${bg}')` : "";
  if ($backgroundPreview) {
    if (bg) {
      $backgroundPreview.style.backgroundImage = `url('${bg}')`;
      $backgroundPreview.classList.add("has-image");
    } else {
      $backgroundPreview.style.backgroundImage = "";
      $backgroundPreview.classList.remove("has-image");
    }
  }
}

// ================= 首页仪表盘 =================
const RECENT_KEY = "mlbox:recent";
const RECENT_LIMIT = 20;

const $homeGreeting = document.getElementById("home-greeting");
const $homeDate = document.getElementById("home-date");
const $homeCarouselTrack = document.getElementById("home-carousel-track");
const $homeCarouselDots = document.getElementById("home-carousel-dots");
const $homeRecentRow = document.getElementById("home-recent-row");
const $homeRecentEmpty = document.getElementById("home-recent-empty");
const $homeRecentAll = document.getElementById("home-recent-all");
const $homeDailyRow = document.getElementById("home-daily-row");
const $homeDailyEmpty = document.getElementById("home-daily-empty");
const $homeDailyPlay = document.getElementById("home-daily-play");
const $homeFmPlay = document.getElementById("home-fm-play");
const $homePlRow = document.getElementById("home-pl-row");
const $homePlEmpty = document.getElementById("home-pl-empty");
const $homeRefreshBtn = document.getElementById("home-refresh-btn");
const $homeStatsSection = document.getElementById("home-stats-section");
const $homeStatsSummary = document.getElementById("home-stats-summary");
const $homeStatsWeek = document.getElementById("home-stats-week");
const $homeStatsPlays = document.getElementById("home-stats-plays");
const $homeStatsArtist = document.getElementById("home-stats-artist");
const $homeStatsBars = document.getElementById("home-stats-bars");
const $homeStatsEmpty = document.getElementById("home-stats-empty");
const $homeStatsOpen = document.getElementById("home-stats-open");
const $modalListenStats = document.getElementById("modal-listen-stats");
const $closeListenStats = document.getElementById("close-listen-stats");
const $listenTotal = document.getElementById("listen-total");
const $listenPlays = document.getElementById("listen-plays");
const $listenSongsCount = document.getElementById("listen-songs-count");
const $listenStreak = document.getElementById("listen-streak");
const $listenRangeTotal = document.getElementById("listen-range-total");
const $listenChart = document.getElementById("listen-chart");
const $listenArtists = document.getElementById("listen-artists");
const $listenSongs = document.getElementById("listen-songs");
const $listenRecent = document.getElementById("listen-recent");

function getRecentSongs() {
  return readJSON(RECENT_KEY, []);
}

function pushRecentSong(song) {
  const normalized = normalizeSong(song);
  const key = songKey(normalized);
  const list = getRecentSongs().filter((s) => songKey(s) !== key);
  list.unshift(normalized);
  writeJSON(RECENT_KEY, list.slice(0, RECENT_LIMIT));
}

function renderHomeGreeting() {
  const now = new Date();
  const h = now.getHours();
  let greet = "你好";
  if (h < 5) greet = "夜深了";
  else if (h < 11) greet = "早上好";
  else if (h < 14) greet = "中午好";
  else if (h < 18) greet = "下午好";
  else if (h < 23) greet = "晚上好";
  const user = getNeUser();
  $homeGreeting.textContent = user?.nickname
    ? `${greet},${user.nickname}`
    : greet;
  const week = "日一二三四五六"[now.getDay()];
  $homeDate.textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 · 星期${week}`;
}

// ===== 首页轮播：问候 / 听歌数据 / 猜歌 / 一键直达 =====
let homeQuiz = null;
let homeCarouselHovered = false;
let homeQuizHoldUntil = 0;

function carouselEscape(text) {
  return String(text == null ? "" : text).replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch],
  );
}

function carouselGreeting() {
  const h = new Date().getHours();
  if (h < 5) return { tag: "夜深了", title: "还有音乐陪着你", desc: "睡不着的夜里，挑一首慢一点的歌吧。" };
  if (h < 11) return { tag: "早上好", title: "用一首歌开机", desc: "伸个懒腰，今天也从喜欢的旋律开始。" };
  if (h < 14) return { tag: "中午好", title: "午间充个电", desc: "关掉消息，安静听完一首再继续。" };
  if (h < 18) return { tag: "下午好", title: "给耳朵放个风", desc: "手头的活先放一放，听一段副歌再说。" };
  if (h < 23) return { tag: "晚上好", title: "夜色适合听歌", desc: "把灯调暗一点，让房间只剩音乐。" };
  return { tag: "该睡了", title: "最后再听一首", desc: "设个定时，别让音乐陪你到太晚。" };
}

function carouselSlide(label, title, desc, bg, extra = "") {
  return `
      <div class="home-slide" style="background:${bg}">
        <span class="home-slide-tag">${label}</span>
        <h3>${title}</h3>
        ${desc ? `<p>${desc}</p>` : ""}
        ${extra}
      </div>`;
}

function carouselShortSpan(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${h} 小时 ${mm} 分` : `${h} 小时`;
}

// 从播放记录里挑「本周循环最多」做猜歌题，不足 4 首则不生成
function buildHomeQuiz(snap) {
  const top = snap.songs && snap.songs[0];
  if (!top || !top.key || !top.title) return null;
  const seen = new Set([top.key]);
  const pool = [];
  for (const item of snap.songs.slice(1)) {
    if (item.key && item.title && !seen.has(item.key)) {
      seen.add(item.key);
      pool.push(item);
    }
  }
  for (const item of snap.recent || []) {
    if (item.key && item.title && !seen.has(item.key)) {
      seen.add(item.key);
      pool.push(item);
    }
  }
  if (pool.length < 3) return null;
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const options = [{ key: top.key, title: top.title }];
  for (const item of pool.slice(0, 3)) options.push({ key: item.key, title: item.title });
  for (let i = options.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  return { answerKey: top.key, answerTitle: top.title, plays: top.plays || 0, options };
}

function buildHomeSlides() {
  const snap = listenStats.snapshot(7);
  const slides = [];
  const greet = carouselGreeting();
  slides.push(
    carouselSlide(
      greet.tag,
      greet.title,
      greet.desc,
      "linear-gradient(120deg, #3b1d63, #6d28d9 55%, #0e7490)",
      `<div class="home-slide-actions">
         <button class="home-btn" data-carousel-action="shuffle">随便听一首</button>
       </div>`,
    ),
  );

  if (snap.rangeSec >= 60 || snap.streak > 1) {
    const bits = [];
    if (snap.rangeSec >= 60) bits.push(`本周已经听了 ${carouselShortSpan(snap.rangeSec)}`);
    if (snap.streak > 1) bits.push(`连续 ${snap.streak} 天没断过`);
    const topArtist = snap.artists && snap.artists[0] && snap.artists[0].name;
    slides.push(
      carouselSlide(
        "你的数据",
        snap.streak > 2 ? `已经连续听了 ${snap.streak} 天` : "这周的音乐足迹",
        `${bits.join("，")}${topArtist ? `，最常听的是 ${carouselEscape(topArtist)}。` : "。"}`,
        "linear-gradient(120deg, #4c1d33, #be185d 55%, #7c2d12)",
      ),
    );
  }

  homeQuiz = buildHomeQuiz(snap);
  if (homeQuiz) {
    slides.push(
      carouselSlide(
        "猜一猜",
        "本周你循环最多的是哪首？",
        null,
        "linear-gradient(120deg, #14532d, #0f766e 55%, #1e3a8a)",
        `<div class="home-quiz-opts">
           ${homeQuiz.options
             .map(
               (item) =>
                 `<button class="home-quiz-opt" data-quiz-key="${carouselEscape(item.key)}">${carouselEscape(item.title)}</button>`,
             )
             .join("")}
         </div>
         <div class="home-quiz-tip" hidden></div>`,
      ),
    );
  }

  slides.push(
    carouselSlide(
      "一键直达",
      "想做点什么？",
      "歌词和设置都能从这里一步打开。",
      "linear-gradient(120deg, #164e63, #0e7490 55%, #1e3a8a)",
      `<div class="home-slide-actions">
         <button class="home-btn" data-carousel-action="lyric">打开歌词页</button>
         <button class="home-btn" data-carousel-action="settings">去设置逛逛</button>
       </div>`,
    ),
  );

  return slides;
}

let homeCarouselIndex = 0;
let homeCarouselTimer = null;

function updateHomeCarousel() {
  $homeCarouselTrack.style.transform = `translateX(-${homeCarouselIndex * 100}%)`;
  $homeCarouselDots.querySelectorAll(".home-dot").forEach((dot, i) => {
    dot.classList.toggle("active", i === homeCarouselIndex);
  });
}

function renderHomeCarousel() {
  const slides = buildHomeSlides();
  $homeCarouselTrack.innerHTML = slides.join("");
  $homeCarouselDots.innerHTML = slides
    .map(
      (_, i) =>
        `<button class="home-dot${i === 0 ? " active" : ""}" data-i="${i}"></button>`,
    )
    .join("");
  homeCarouselIndex = 0;
  updateHomeCarousel();
  if (homeCarouselTimer) clearInterval(homeCarouselTimer);
  homeCarouselTimer = setInterval(() => {
    if (document.hidden || currentPageName !== "home") return;
    if (homeCarouselHovered || Date.now() < homeQuizHoldUntil) return;
    homeCarouselIndex = (homeCarouselIndex + 1) % slides.length;
    updateHomeCarousel();
  }, 6000);
}

// 悬停暂停、圆点跳转、卡片内交互
const $homeCarouselShell = $homeCarouselTrack.closest(".home-carousel");
$homeCarouselShell?.addEventListener("mouseenter", () => {
  homeCarouselHovered = true;
});
$homeCarouselShell?.addEventListener("mouseleave", () => {
  homeCarouselHovered = false;
});

$homeCarouselDots.addEventListener("click", (event) => {
  const dot = event.target.closest(".home-dot");
  if (!dot) return;
  const index = Number(dot.dataset.i);
  if (!Number.isFinite(index)) return;
  homeCarouselIndex = index;
  updateHomeCarousel();
});

$homeCarouselTrack.addEventListener("click", (event) => {
  const quizOpt = event.target.closest(".home-quiz-opt");
  if (quizOpt) {
    handleHomeQuizPick(quizOpt);
    return;
  }
  const actionBtn = event.target.closest("[data-carousel-action]");
  if (!actionBtn) return;
  const action = actionBtn.dataset.carouselAction;
  if (action === "lyric") {
    openLyricPageNow();
  } else if (action === "settings") {
    openSettingsModal("appearance");
  } else if (action === "shuffle") {
    const liked = getLiked();
    if (liked.length) {
      playSongFromList(liked, Math.floor(Math.random() * liked.length));
    } else {
      const recent = getRecentSongs();
      if (recent.length) playSongFromList(recent, 0);
    }
  }
});

function handleHomeQuizPick(btn) {
  const quiz = homeQuiz;
  const slide = btn.closest(".home-slide");
  if (!quiz || !slide || slide.dataset.answered) return;
  slide.dataset.answered = "1";
  const correct = btn.dataset.quizKey === quiz.answerKey;
  slide.querySelectorAll(".home-quiz-opt").forEach((item) => {
    item.disabled = true;
    if (item.dataset.quizKey === quiz.answerKey) item.classList.add("is-right");
  });
  if (!correct) btn.classList.add("is-wrong");
  const tip = slide.querySelector(".home-quiz-tip");
  if (tip) {
    tip.hidden = false;
    tip.textContent = correct
      ? `猜对啦！《${quiz.answerTitle}》你一共听了 ${quiz.plays} 次。`
      : `其实是《${quiz.answerTitle}》，你听过 ${quiz.plays} 次，下次记住啦。`;
  }
  // 答完停留一会儿，别马上翻页
  homeQuizHoldUntil = Date.now() + 6000;
}

// 轮播里的小宠物：点击聊一句
const $homePet = document.getElementById("home-pet");
const $homePetBubble = document.getElementById("home-pet-bubble");
let homePetTimer = 0;

function homePetSay() {
  const h = new Date().getHours();
  const snap = listenStats.snapshot(7);
  const lines = [];
  if (h < 5) lines.push("这么晚还在听？记得早点睡。");
  else if (h >= 23) lines.push("夜深啦，把音量调小一点。");
  if (snap.streak >= 3) lines.push(`连续听歌 ${snap.streak} 天，我记住你啦。`);
  if (isPlaybackPlaying()) lines.push("这首我也喜欢，一起听完。");
  lines.push("今天想听点什么？", "点一首喜欢的歌吧。", "我就在这儿陪你听。");
  return lines[Math.floor(Math.random() * lines.length)];
}

$homePet?.addEventListener("click", () => {
  if (!$homePetBubble) return;
  $homePetBubble.textContent = homePetSay();
  $homePet.classList.add("is-talking");
  clearTimeout(homePetTimer);
  homePetTimer = setTimeout(() => $homePet.classList.remove("is-talking"), 3000);
});

function renderHomeRecent() {
  const recent = getRecentSongs();
  $homeRecentRow.innerHTML = "";
  if (!recent.length) {
    $homeRecentRow.style.display = "none";
    $homeRecentEmpty.style.display = "block";
    return;
  }
  $homeRecentEmpty.style.display = "none";
  $homeRecentRow.style.display = "grid";
  recent.slice(0, 8).forEach((song, i) => {
    const card = document.createElement("div");
    card.className = "home-recent-card";
    const cover = document.createElement("div");
    cover.className = "home-recent-cover";
    if (song.pic) cover.style.backgroundImage = `url('${mosaicPicUrl(song.pic, 200)}')`;
    const name = document.createElement("div");
    name.className = "home-recent-name";
    name.textContent = song.name || "未知歌曲";
    const artist = document.createElement("div");
    artist.className = "home-recent-artist";
    artist.textContent = song.artist || "";
    card.append(cover, name, artist);
    card.addEventListener("click", () => {
      showPage("wall");
      playSongFromList(getRecentSongs(), i);
    });
    $homeRecentRow.appendChild(card);
  });
}

function formatListenDuration(sec) {
  const total = Math.max(0, Math.round(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分钟`;
  return `${total} 秒`;
}

function fillListenChart(target, days) {
  target.innerHTML = "";
  const max = Math.max(1, ...days.map((day) => day.sec));
  for (const day of days) {
    const col = document.createElement("div");
    col.className = "listen-bar-col";
    const value = document.createElement("div");
    value.className = "listen-bar-value";
    value.textContent = day.sec ? formatListenDuration(day.sec) : "";
    const track = document.createElement("div");
    track.className = "listen-bar-track";
    const bar = document.createElement("div");
    bar.className = "listen-bar";
    bar.style.height = `${Math.max(day.sec ? 6 : 0, (day.sec / max) * 100)}%`;
    if (!day.sec) bar.style.display = "none";
    bar.title = `${day.key} · ${formatListenDuration(day.sec)}`;
    track.appendChild(bar);
    const label = document.createElement("span");
    label.className = "listen-bar-label";
    label.textContent = day.label;
    col.append(value, track, label);
    target.appendChild(col);
  }
}

function renderHomeStats() {
  const stats = listenStats.snapshot(7);
  const has = stats.totalSec > 0;
  $homeStatsSummary.style.display = has ? "grid" : "none";
  $homeStatsBars.style.display = has ? "flex" : "none";
  $homeStatsEmpty.style.display = has ? "none" : "block";
  if (!has) return;
  $homeStatsWeek.textContent = formatListenDuration(stats.rangeSec);
  $homeStatsPlays.textContent = String(stats.rangePlays);
  $homeStatsArtist.textContent = stats.artists[0]?.name || "—";
  fillListenChart($homeStatsBars, stats.days);
}

function renderListenStats() {
  const stats = listenStats.snapshot(7);
  $listenTotal.textContent = formatListenDuration(stats.totalSec);
  $listenPlays.textContent = String(stats.plays);
  $listenSongsCount.textContent = String(stats.songCount);
  $listenStreak.textContent = `${stats.streak} 天`;
  $listenRangeTotal.textContent = formatListenDuration(stats.rangeSec);
  fillListenChart($listenChart, stats.days);

  $listenArtists.innerHTML = "";
  if (!stats.artists.length) {
    $listenArtists.innerHTML = '<li class="listen-list-empty">暂无数据</li>';
  } else {
    stats.artists.forEach((artist, i) => {
      const li = document.createElement("li");
      const rank = document.createElement("span");
      rank.className = "listen-rank";
      rank.textContent = String(i + 1);
      const name = document.createElement("span");
      name.className = "listen-list-name";
      name.textContent = artist.name || "未知歌手";
      const time = document.createElement("span");
      time.className = "listen-list-meta";
      time.textContent = formatListenDuration(artist.sec);
      li.append(rank, name, time);
      $listenArtists.appendChild(li);
    });
  }

  $listenSongs.innerHTML = "";
  if (!stats.songs.length) {
    $listenSongs.innerHTML = '<li class="listen-list-empty">暂无数据</li>';
  } else {
    stats.songs.forEach((song, i) => {
      const li = document.createElement("li");
      const rank = document.createElement("span");
      rank.className = "listen-rank";
      rank.textContent = String(i + 1);
      const text = document.createElement("div");
      text.className = "listen-list-text";
      const name = document.createElement("span");
      name.className = "listen-list-name";
      name.textContent = song.title || "未知歌曲";
      const artist = document.createElement("span");
      artist.className = "listen-list-sub";
      artist.textContent = song.artist || "";
      text.append(name, artist);
      const time = document.createElement("span");
      time.className = "listen-list-meta";
      time.textContent = formatListenDuration(song.sec);
      li.append(rank, text, time);
      $listenSongs.appendChild(li);
    });
  }

  $listenRecent.innerHTML = "";
  if (!stats.recent.length) {
    $listenRecent.innerHTML = '<div class="listen-list-empty">还没有播放记录</div>';
  } else {
    stats.recent.slice(0, 12).forEach((entry) => {
      const row = document.createElement("div");
      row.className = "listen-recent-row";
      const cover = document.createElement("div");
      cover.className = "listen-recent-cover";
      if (entry.cover) cover.style.backgroundImage = `url('${mosaicPicUrl(entry.cover, 120)}')`;
      const text = document.createElement("div");
      text.className = "listen-recent-text";
      const name = document.createElement("span");
      name.className = "listen-list-name";
      name.textContent = entry.title || "未知歌曲";
      const artist = document.createElement("span");
      artist.className = "listen-list-sub";
      artist.textContent = entry.artist || "";
      text.append(name, artist);
      const time = document.createElement("span");
      time.className = "listen-list-meta";
      time.textContent = new Date(entry.at).toLocaleDateString("zh-CN");
      row.append(cover, text, time);
      $listenRecent.appendChild(row);
    });
  }
}

function openListenStats() {
  renderListenStats();
  $modalListenStats?.classList.add("open");
}

function closeListenStats() {
  $modalListenStats?.classList.remove("open");
}

let homeRecommendCache = null;

function paintHomePlaylists(list) {
  if (!list || !list.length) {
    $homePlRow.style.display = "none";
    $homePlEmpty.style.display = "block";
    $homePlEmpty.textContent = "暂无推荐歌单";
    return;
  }
  $homePlEmpty.style.display = "none";
  $homePlRow.style.display = "flex";
  $homePlRow.innerHTML = "";
  list.forEach((item) => {
    const card = document.createElement("div");
    card.className = "home-pl-card";
    const cover = document.createElement("div");
    cover.className = "home-pl-cover";
    if (item.cover)
      cover.style.backgroundImage = `url('${mosaicPicUrl(item.cover, 260)}')`;
    const name = document.createElement("div");
    name.className = "home-pl-name";
    name.textContent = item.name || "";
    const sub = document.createElement("div");
    sub.className = "home-pl-sub";
    sub.textContent = `${formatPlayCount(item.playCount || 0)} 次播放`;
    card.append(cover, name, sub);
    card.addEventListener("click", () => {
      showPage("wall");
      parseAndLoad("playlist", String(item.id), false);
    });
    $homePlRow.appendChild(card);
  });
}

function renderHomePlaylists(force = false) {
  if (homeRecommendCache && !force) {
    paintHomePlaylists(homeRecommendCache);
    return;
  }
  $homePlRow.style.display = "none";
  $homePlEmpty.style.display = "block";
  $homePlEmpty.textContent = "正在加载推荐歌单…";
  tauriInvoke("netease_recommend", { cookie: getNeCookie() })
    .then((txt) => {
      const list = JSON.parse(txt);
      homeRecommendCache = Array.isArray(list) ? list.slice(0, 12) : [];
      paintHomePlaylists(homeRecommendCache);
    })
    .catch(() => {
      $homePlEmpty.textContent = "推荐歌单加载失败，点右上角刷新重试";
    });
}

// ================= 网易云：每日推荐 / 私人 FM / 红心同步 / 播放上报 =================
const HOME_DAILY_CACHE_KEY = "mlbox:home_daily_cache";
let homeDailySongs = [];
let homeDailyLoading = false;
let neLikesSyncing = false;
let neLikesSyncedThisSession = false;
let playReportTimer = 0;

async function loadHomeDaily(force = false) {
  if (!$homeDailyRow) return;
  const cookie = getNeCookie();
  if (!cookie) {
    homeDailySongs = [];
    renderHomeDaily();
    return;
  }
  // 先用当天缓存立即渲染，再静默刷新
  if (!homeDailySongs.length) {
    const cache = readJSON(HOME_DAILY_CACHE_KEY, null);
    if (
      cache &&
      cache.date === new Date().toDateString() &&
      Array.isArray(cache.songs)
    ) {
      homeDailySongs = cache.songs.map(normalizeSong);
      renderHomeDaily();
    }
  }
  if (homeDailyLoading) return;
  if (!force && homeDailySongs.length) return;
  homeDailyLoading = true;
  if (!homeDailySongs.length) {
    $homeDailyEmpty.textContent = "正在获取每日推荐…";
    $homeDailyEmpty.style.display = "flex";
    $homeDailyRow.style.display = "none";
  }
  try {
    const raw = await tauriInvoke("netease_daily_recommend", { cookie });
    const songs = JSON.parse(raw || "[]");
    homeDailySongs = Array.isArray(songs) ? songs.map(normalizeSong) : [];
    writeJSON(HOME_DAILY_CACHE_KEY, {
      date: new Date().toDateString(),
      songs: homeDailySongs,
    });
  } catch (err) {
    if (!homeDailySongs.length) {
      $homeDailyEmpty.textContent = `每日推荐加载失败：${err}`;
    }
  } finally {
    homeDailyLoading = false;
    renderHomeDaily();
  }
}

function renderHomeDaily() {
  if (!$homeDailyRow) return;
  $homeDailyRow.innerHTML = "";
  if (!homeDailySongs.length) {
    $homeDailyRow.style.display = "none";
    $homeDailyEmpty.style.display = "flex";
    if (!getNeCookie()) {
      $homeDailyEmpty.textContent = "登录网易云后每天为你推荐新歌";
    }
    if ($homeDailyPlay) $homeDailyPlay.disabled = true;
    return;
  }
  $homeDailyEmpty.style.display = "none";
  $homeDailyRow.style.display = "flex";
  if ($homeDailyPlay) $homeDailyPlay.disabled = false;
  homeDailySongs.forEach((song, i) => {
    const card = document.createElement("div");
    card.className = "home-recent-card";
    const cover = document.createElement("div");
    cover.className = "home-recent-cover";
    if (song.pic) cover.style.backgroundImage = `url('${mosaicPicUrl(song.pic, 200)}')`;
    const name = document.createElement("div");
    name.className = "home-recent-name";
    name.textContent = song.name || "未知歌曲";
    const artist = document.createElement("div");
    artist.className = "home-recent-artist";
    artist.textContent = song.artist || "";
    card.append(cover, name, artist);
    card.addEventListener("click", () => {
      showPage("wall");
      playSongFromList(homeDailySongs, i);
    });
    $homeDailyRow.appendChild(card);
  });
}

// 私人 FM 单次接口只返回 3 首，多次拉取拼成一批
async function fetchFmBatch(cookie) {
  const raw = await tauriInvoke("netease_personal_fm", { cookie });
  const list = JSON.parse(raw || "[]");
  return Array.isArray(list) ? list.map(normalizeSong) : [];
}

// 私人 FM：加载一批推荐并切到播放列表
async function startPersonalFm() {
  const cookie = getNeCookie();
  if (!cookie) {
    showToast("请先登录网易云账号", "err");
    return;
  }
  try {
    const songs = [];
    const seen = new Set();
    // 官方私人 FM 一次只给 3 首，连续取 4 次组成 12 首左右的队列
    for (let i = 0; i < 4; i += 1) {
      const batch = await fetchFmBatch(cookie);
      let added = 0;
      for (const song of batch) {
        const key = songKey(song);
        if (seen.has(key)) continue;
        seen.add(key);
        songs.push(song);
        added += 1;
      }
      if (!added && i > 0) break;
    }
    if (!songs.length) {
      showToast("私人 FM 暂无推荐", "err");
      return;
    }
    state.curType = "fm";
    state.curId = null;
    applyPlaylist(songs, "私人 FM", true);
    fmQueue = state.playlist;
    showPage("wall");
    showToast(`私人 FM 开始漫游（${songs.length} 首）`, "ok");
  } catch (err) {
    showToast(`私人 FM 获取失败：${err}`, "err");
  }
}

// 私人 FM 连续播放：快播到队尾时自动补充
let fmLoading = false;
let fmQueue = null;
async function ensureFmQueue() {
  if (fmLoading || state.curType !== "fm") return;
  if (fmQueue !== state.playlist) return;
  if (state.index < state.playlist.length - 3) return;
  const cookie = getNeCookie();
  if (!cookie) return;
  fmLoading = true;
  try {
    const keys = new Set(state.playlist.map(songKey));
    for (let i = 0; i < 2; i += 1) {
      const batch = await fetchFmBatch(cookie);
      let added = 0;
      for (const song of batch) {
        const key = songKey(song);
        if (keys.has(key)) continue;
        keys.add(key);
        state.playlist.push(song);
        added += 1;
      }
      if (!added) break;
    }
    $count.textContent = `${state.playlist.length} 首`;
    renderList();
  } catch (_) {
  } finally {
    fmLoading = false;
  }
}

// 红心同步：本地喜欢 -> 网易云
function syncNeteaseLike(song, like) {
  if (!song?.url?.startsWith("netease-url:")) return;
  const cookie = getNeCookie();
  if (!cookie) return;
  const id = song.url.replace("netease-url:", "");
  tauriInvoke("netease_like_song", { id, like, cookie }).catch((err) => {
    showToast(`网易云红心同步失败：${err}`, "err");
  });
}

// 红心同步：网易云喜欢 -> 本地（登录后自动合并一次）
async function syncNeteaseLikedSongs(manual = false) {
  const cookie = getNeCookie();
  if (!cookie) {
    if (manual) showToast("请先登录网易云账号", "err");
    return;
  }
  if (neLikesSyncing) return;
  neLikesSyncing = true;
  try {
    const raw = await tauriInvoke("netease_liked_songs", { cookie });
    const songs = JSON.parse(raw || "[]").map(normalizeSong);
    if (songs.length) {
      const liked = getLiked();
      const keys = new Set(liked.map(songKey));
      let added = 0;
      for (const s of songs) {
        const key = songKey(s);
        if (keys.has(key)) continue;
        keys.add(key);
        liked.push(s);
        added += 1;
      }
      if (added) {
        writeJSON(LIKED_KEY, liked);
        renderLiked();
        if (state.index >= 0 && state.playlist[state.index]) {
          updatePlayerLikeBtn(state.playlist[state.index]);
        }
      }
    }
    if (manual) {
      showToast(
        songs.length ? `已同步网易云红心：${songs.length} 首` : "网易云暂无红心歌曲",
        songs.length ? "ok" : "",
      );
    }
  } catch (err) {
    if (manual) showToast(`红心同步失败：${err}`, "err");
  } finally {
    neLikesSyncing = false;
  }
}

// 播放上报：稳定播放 5 秒后上报一次
function scheduleNeteasePlayReport(song, idx) {
  clearTimeout(playReportTimer);
  if (!song?.url?.startsWith("netease-url:")) return;
  const cookie = getNeCookie();
  if (!cookie) return;
  const id = song.url.replace("netease-url:", "");
  playReportTimer = setTimeout(() => {
    if (state.index !== idx) return;
    const secs = Math.max(1, Math.round(getPlayerPositionMs() / 1000));
    if (secs < 3) return;
    tauriInvoke("netease_report_play", { id, time: secs, cookie }).catch(() => {});
  }, 5000);
}

// ================= 网易云：歌曲信息弹窗 =================
const $modalSongInfo = document.getElementById("modal-song-info");
const $songInfoBody = document.getElementById("song-info-body");
const $closeSongInfo = document.getElementById("close-song-info");

function closeSongInfo() {
  $modalSongInfo?.classList.remove("open");
}

async function openSongInfo(song) {
  if (!song?.url?.startsWith("netease-url:")) {
    showToast("仅网易云歌曲支持查看详细信息", "err");
    return;
  }
  if (!$modalSongInfo || !$songInfoBody) return;
  const id = song.url.replace("netease-url:", "");
  $modalSongInfo.classList.add("open");
  $songInfoBody.innerHTML = "";
  const loading = document.createElement("div");
  loading.className = "song-info-placeholder";
  loading.textContent = "正在获取歌曲信息…";
  $songInfoBody.appendChild(loading);

  const [detailRaw, commentsRaw] = await Promise.all([
    tauriInvoke("netease_song_detail", { id }).catch(() => ""),
    tauriInvoke("netease_comments", { id, limit: 20 }).catch(() => ""),
  ]);
  let detail = null;
  let comments = null;
  try {
    detail = detailRaw ? JSON.parse(detailRaw) : null;
  } catch (_) {}
  try {
    comments = commentsRaw ? JSON.parse(commentsRaw) : null;
  } catch (_) {}
  renderSongInfo(song, detail, comments);
}

function renderSongInfo(song, detail, commentData) {
  $songInfoBody.innerHTML = "";

  const head = document.createElement("div");
  head.className = "song-info-head";

  const cover = document.createElement("div");
  cover.className = "song-info-cover";
  const pic = detail?.album?.pic || song.pic;
  if (pic) cover.style.backgroundImage = `url('${coverUrl(pic, 300)}')`;

  const info = document.createElement("div");
  info.style.minWidth = "0";

  const title = document.createElement("div");
  title.className = "song-info-title";
  title.textContent = detail?.name || song.name || "未知歌曲";

  const artists = (detail?.artists || [])
    .map((a) => a.name)
    .filter(Boolean)
    .join(" / ");
  const meta = document.createElement("div");
  meta.className = "song-info-meta";
  const lines = [`歌手：${artists || song.artist || "未知歌手"}`];
  if (detail?.album?.name) lines.push(`专辑：${detail.album.name}`);
  const publishTime = detail?.publishTime || detail?.album?.publishTime || 0;
  if (publishTime) {
    lines.push(`发行：${new Date(publishTime).toLocaleDateString("zh-CN")}`);
  }
  if (detail?.duration) lines.push(`时长：${fmtTime(detail.duration / 1000)}`);
  if (detail?.album?.company) lines.push(`唱片公司：${detail.album.company}`);
  if (detail?.popularity) lines.push(`热度：${Math.round(detail.popularity)}`);
  if (detail?.alias?.length) lines.push(`别名：${detail.alias.join(" / ")}`);
  meta.textContent = lines.join("\n");

  info.append(title, meta);

  if (detail?.album?.description) {
    const desc = document.createElement("div");
    desc.className = "song-info-desc";
    desc.style.marginTop = "8px";
    desc.textContent = detail.album.description;
    info.appendChild(desc);
  }

  head.append(cover, info);
  $songInfoBody.appendChild(head);

  const section = document.createElement("div");
  const sectionTitle = document.createElement("div");
  sectionTitle.className = "song-info-section-title";
  const total = Number(commentData?.total) || 0;
  sectionTitle.textContent = total ? `热门评论（共 ${total} 条）` : "热门评论";
  section.appendChild(sectionTitle);

  const list = document.createElement("div");
  list.className = "song-info-comments";
  const items = Array.isArray(commentData?.comments)
    ? commentData.comments.slice(0, 20)
    : [];
  if (!items.length) {
    const ph = document.createElement("div");
    ph.className = "song-info-placeholder";
    ph.textContent = "暂无评论";
    list.appendChild(ph);
  } else {
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "song-info-comment";
      const avatar = document.createElement("img");
      avatar.loading = "lazy";
      avatar.src =
        item.avatar || "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";
      avatar.alt = "";
      const main = document.createElement("div");
      main.className = "song-info-comment-main";
      const user = document.createElement("div");
      user.className = "song-info-comment-user";
      user.textContent = item.user || "网易云用户";
      const text = document.createElement("div");
      text.className = "song-info-comment-text";
      text.textContent = item.content || "";
      const like = document.createElement("div");
      like.className = "song-info-comment-like";
      like.textContent = `👍 ${item.likedCount || 0}`;
      main.append(user, text, like);
      row.append(avatar, main);
      list.appendChild(row);
    }
  }
  section.appendChild(list);
  $songInfoBody.appendChild(section);
}

$closeSongInfo?.addEventListener("click", closeSongInfo);
$modalSongInfo?.addEventListener("click", (e) => {
  if (e.target === $modalSongInfo) closeSongInfo();
});

function renderHome() {
  renderHomeGreeting();
  renderHomeCarousel();
  renderHomeRecent();
  renderHomeDaily();
  loadHomeDaily();
  renderHomeStats();
  renderHomePlaylists(false);
}

$homeCarouselDots?.addEventListener("click", (e) => {
  const dot = e.target.closest(".home-dot");
  if (!dot) return;
  homeCarouselIndex = Number(dot.dataset.i);
  updateHomeCarousel();
});

$homeRecentAll?.addEventListener("click", () => showPage("wall"));
$homeStatsOpen?.addEventListener("click", openListenStats);
$closeListenStats?.addEventListener("click", closeListenStats);
$modalListenStats?.addEventListener("click", (e) => {
  if (e.target === $modalListenStats) closeListenStats();
});

$homeRefreshBtn?.addEventListener("click", () => {
  homeRecommendCache = null;
  renderHomePlaylists(true);
});

// 每日推荐 / 私人 FM
$homeDailyPlay?.addEventListener("click", () => {
  if (!homeDailySongs.length) return;
  state.curType = null;
  state.curId = null;
  fmQueue = null;
  showPage("wall");
  applyPlaylist(homeDailySongs.map(normalizeSong), "每日推荐", true);
});
$homeFmPlay?.addEventListener("click", startPersonalFm);
document
  .getElementById("home-sync-likes")
  ?.addEventListener("click", () => syncNeteaseLikedSongs(true));

// 每日推荐横向滚动：仅滚轮纵向转横向（不再支持按住拖动）
// 首页横向滚动行：滚轮写入合并到 rAF，一帧只写一次。
// 注意用 behavior:"instant" 绕过 CSS 的 scroll-behavior:smooth——
// 否则每个滚轮事件都会触发一段滚动动画，高频滚动时动画反复重启，表现为发涩、卡顿。
function bindHomeRowWheel(el) {
  if (!el) return;
  let pending = 0;
  let raf = 0;
  el.addEventListener(
    "wheel",
    (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      pending += e.deltaY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        const d = pending;
        pending = 0;
        raf = 0;
        if (d) el.scrollTo({ left: el.scrollLeft + d, behavior: "instant" });
      });
    },
    { passive: false },
  );
}
bindHomeRowWheel($homeDailyRow);
// 推荐歌单行：鼠标滚轮转成横向滚动，方便看到右侧剩余歌单
bindHomeRowWheel($homePlRow);


// ================= 设置弹窗（VS Code 风格：左分类 + 右内容） =================
const $modalSettings = document.getElementById("modal-settings");
const $closeSettingsModal = document.getElementById("close-settings-modal");
const $settingsPanelTitle = document.getElementById("settings-panel-title");
const $settingsNavItems = $modalSettings
  ? $modalSettings.querySelectorAll(".settings-nav-item")
  : [];
const $settingsSections = $modalSettings
  ? $modalSettings.querySelectorAll(".settings-section")
  : [];
const $lyricOffsetRange = document.getElementById("lyric-offset-range");
const $lyricOffsetValue = document.getElementById("lyric-offset-value");
const $lyricScaleRange = document.getElementById("lyric-scale-range");
const $lyricScaleValue = document.getElementById("lyric-scale-value");
const $wallLrcSizeRange = document.getElementById("wall-lyric-size-range");
const $wallLrcSizeValue = document.getElementById("wall-lyric-size-value");
const $lyricGapRange = document.getElementById("lyric-gap-range");
const $lyricGapValue = document.getElementById("lyric-gap-value");
const $lyricAlignSelect = document.getElementById("lyric-align-select");
const $lyricWeightRange = document.getElementById("lyric-weight-range");
const $lyricWeightValue = document.getElementById("lyric-weight-value");
const $themeOnCheck = document.getElementById("theme-on-check");
const $themeAutoCheck = document.getElementById("theme-auto-check");
const $themeFlowCheck = document.getElementById("theme-flow-check");
const $themePresetList = document.getElementById("theme-preset-list");
const $lyricFilterCheck = document.getElementById("lyric-filter-check");
const $lyricFilterInput = document.getElementById("lyric-filter-input");
const $settingsExportBtn = document.getElementById("settings-export-btn");
const $settingsImportBtn = document.getElementById("settings-import-btn");
const $settingsImportFile = document.getElementById("settings-import-file");
const $visStyleSelect = document.getElementById("vis-style-select");
const $visIntensityRange = document.getElementById("vis-intensity-range");
const $visIntensityValue = document.getElementById("vis-intensity-value");
const $audioReactCheck = document.getElementById("audio-react-check");
const $hwAccelCheck = document.getElementById("hw-accel-check");
const $audioGainRange = document.getElementById("audio-gain-range");
const $audioGainValue = document.getElementById("audio-gain-value");

// ================= P0: AI 服务配置（请求统一走 Rust 代理） =================
const AI_CONFIG_KEY = "mlbox:ai_config";
const AI_PRESETS = {
  zhipu: { base: "https://open.bigmodel.cn/api/paas/v4", model: "glm-5.3" },
  siliconflow: {
    base: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
  },
  gemini: {
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "",
  },
  groq: { base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  ollama: { base: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  custom: { base: "", model: "" },
};
const $aiEnableCheck = document.getElementById("ai-enable-check");
const $aiProviderSelect = document.getElementById("ai-provider-select");
const $aiBaseUrl = document.getElementById("ai-base-url");
const $aiModel = document.getElementById("ai-model");
const $aiApiKey = document.getElementById("ai-api-key");
const $aiSaveBtn = document.getElementById("ai-save-btn");
const $aiTestBtn = document.getElementById("ai-test-btn");
const $aiTestStatus = document.getElementById("ai-test-status");

function getAiConfig() {
  let raw = {};
  try {
    raw = JSON.parse(localStorage.getItem(AI_CONFIG_KEY)) || {};
  } catch (e) {
    raw = {};
  }
  return {
    enabled: raw.enabled === true,
    provider: raw.provider || "zhipu",
    baseUrl: raw.baseUrl || "",
    model: raw.model || "",
    apiKey: raw.apiKey || "",
  };
}

function saveAiConfig(cfg) {
  localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(cfg));
}

function readAiForm() {
  return {
    enabled: !!$aiEnableCheck?.checked,
    provider: $aiProviderSelect?.value || "custom",
    baseUrl: ($aiBaseUrl?.value || "").trim(),
    model: ($aiModel?.value || "").trim(),
    apiKey: ($aiApiKey?.value || "").trim(),
  };
}

function syncAiSettingsUI() {
  const cfg = getAiConfig();
  if ($aiEnableCheck) $aiEnableCheck.checked = cfg.enabled;
  if ($aiProviderSelect) $aiProviderSelect.value = cfg.provider;
  if ($aiBaseUrl) $aiBaseUrl.value = cfg.baseUrl;
  if ($aiModel) $aiModel.value = cfg.model;
  if ($aiApiKey) $aiApiKey.value = cfg.apiKey;
  // 首次打开还没填过地址时，按当前服务商预填一份，省得手动输入
  if (!cfg.baseUrl) {
    const preset = AI_PRESETS[cfg.provider] || AI_PRESETS.custom;
    if (preset.base && $aiBaseUrl) $aiBaseUrl.value = preset.base;
    if (!cfg.model && preset.model && $aiModel) $aiModel.value = preset.model;
  }
  if ($aiTestStatus) $aiTestStatus.textContent = "";
}

// 统一调用入口：未启用/未配置时抛错，调用方自行降级，不影响播放
async function aiChat(messages, opts = {}) {
  const cfg = getAiConfig();
  if (!cfg.enabled) throw new Error("AI 功能未启用");
  if (!cfg.baseUrl || !cfg.model) throw new Error("AI 接口未配置");
  const args = {
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    model: cfg.model,
    messages,
  };
  if (opts.temperature !== undefined) args.temperature = opts.temperature;
  if (opts.maxTokens !== undefined) args.maxTokens = opts.maxTokens;
  return tauriInvoke("ai_chat", args);
}

$aiEnableCheck?.addEventListener("change", () => {
  saveAiConfig(readAiForm());
  });

$aiProviderSelect?.addEventListener("change", () => {
  const preset = AI_PRESETS[$aiProviderSelect.value] || AI_PRESETS.custom;
  if ($aiBaseUrl) $aiBaseUrl.value = preset.base;
  if ($aiModel) $aiModel.value = preset.model;
});

$aiSaveBtn?.addEventListener("click", () => {
  const cfg = readAiForm();
  if (!cfg.baseUrl || !cfg.model) {
    showToast("请先填写 API 地址和模型名称", "err");
    return;
  }
  saveAiConfig(cfg);
  wtFailedSongs.clear();
  showToast("AI 配置已保存", "ok");
});

$aiTestBtn?.addEventListener("click", async () => {
  const cfg = readAiForm();
  if (!cfg.baseUrl || !cfg.model) {
    if ($aiTestStatus) $aiTestStatus.textContent = "请先填写 API 地址和模型名称";
    return;
  }
  if ($aiTestStatus) $aiTestStatus.textContent = "测试中…";
  const t0 = performance.now();
  try {
    const reply = await tauriInvoke("ai_chat", {
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      messages: [{ role: "user", content: "只回复两个字：正常" }],
      temperature: 0,
      maxTokens: 32,
    });
    const ms = Math.round(performance.now() - t0);
    if ($aiTestStatus) {
      $aiTestStatus.textContent = `连接正常（${ms}ms）：${String(reply)
        .trim()
        .slice(0, 30)}`;
    }
  } catch (err) {
    if ($aiTestStatus) {
      $aiTestStatus.textContent = `连接失败：${String(err || "").slice(0, 120)}`;
    }
  }
});

// ================= P1: AI 歌词翻译 / 解读 =================
const AI_TR_CACHE_PREFIX = "mlbox:ai_trans:";

function aiSongCacheKey(song) {
  if (!song) return "";
  if (song.lrc) return AI_TR_CACHE_PREFIX + song.lrc;
  return `${AI_TR_CACHE_PREFIX}${song.name || ""}|${song.artist || ""}`;
}

// 官方翻译优先；没有官方翻译时套用上次缓存的 AI 翻译
function applyCachedAiTranslation() {
  if (!allLyricLines.length) return;
  if (currentTranslationMap && currentTranslationMap.size) return;
  const key = aiSongCacheKey(state.playlist[state.index]);
  if (!key) return;
  let obj = null;
  try {
    obj = JSON.parse(localStorage.getItem(key) || "null");
  } catch (e) {
    return;
  }
  if (!obj) return;
  const map = new Map();
  Object.keys(obj).forEach((t) => {
    const time = Number(t);
    const text = String(obj[t] || "").trim();
    if (Number.isFinite(time) && text) map.set(time, text);
  });
  if (map.size) currentTranslationMap = map;
}

function parseAiJsonArray(text) {
  const s = String(text || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "");
  const start = s.indexOf("[");
  const end = s.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("AI 返回格式无法解析");
  return JSON.parse(s.slice(start, end + 1));
}

// 输出被截断时尽量补齐引号与括号，避免整段配置作废
function repairTruncatedJson(text) {
  let inStr = false;
  let esc = false;
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") stack.push("}");
    else if (c === "[") stack.push("]");
    else if (c === "}" || c === "]") {
      if (stack[stack.length - 1] === c) stack.pop();
    }
  }
  let out = text;
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, "");
  if (/:\s*$/.test(out)) out += "null";
  for (let i = stack.length - 1; i >= 0; i--) out += stack[i];
  return out;
}

function parseAiJsonObject(text) {
  const s = String(text || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  const slice = start >= 0 ? s.slice(start, end > start ? end + 1 : undefined) : "";
  if (!slice) throw new Error("AI 返回格式无法解析");
  try {
    return JSON.parse(slice);
  } catch (e) {
    const fixed = repairTruncatedJson(slice);
    try {
      return JSON.parse(fixed);
    } catch {
      throw new Error(`AI 返回的 JSON 不完整（${e.message}）`);
    }
  }
}

// ================= AI 歌词视觉方案（云端 JSON 参数，本地白名单执行） =================

async function aiTranslateCurrentLyric() {
  const lines = allLyricLines.filter((l) => (l.text || "").trim());
  if (!lines.length) {
    showToast("当前没有可翻译的歌词", "err");
    return;
  }
  const song = state.playlist[state.index] || {};
  const pending = lines.filter((l) => !currentTranslationMap.get(l.time));
  if (!pending.length) {
    showToast("当前歌词已有翻译", "ok");
    return;
  }
  const batch = pending.slice(0, 80);
  showToast(`AI 翻译中…（${batch.length} 行）`, "ok");
  try {
    const payload = batch.map((l, i) => ({ i, t: l.text }));
    const reply = await aiChat(
      [
        {
          role: "system",
          content:
            '你是专业的歌词翻译。把每条歌词翻译成简体中文，保留语气和意象，人名可音译。只输出 JSON 数组，不要任何解释或 Markdown，格式：[{"i":0,"t":"译文"}]',
        },
        {
          role: "user",
          content: `歌曲：${song.name || ""} - ${
            song.artist || ""
          }\n歌词：${JSON.stringify(payload)}`,
        },
      ],
      { temperature: 0.3, maxTokens: 2000 },
    );
    const arr = parseAiJsonArray(reply);
    let count = 0;
    arr.forEach((it) => {
      const idx = Number(it && it.i);
      const tr = it && typeof it.t === "string" ? it.t.trim() : "";
      if (!Number.isInteger(idx) || idx < 0 || idx >= batch.length || !tr) return;
      currentTranslationMap.set(batch[idx].time, tr);
      count++;
    });
    if (!count) throw new Error("AI 未返回有效翻译");

    const cache = {};
    currentTranslationMap.forEach((v, k) => {
      cache[k] = v;
    });
    const key = aiSongCacheKey(song);
    try {
      localStorage.setItem(key, JSON.stringify(cache));
    } catch (e) {
      /* 存储失败不影响显示 */
    }
    if (allLyricLines.length) renderLyricLines(allLyricLines);
    showToast(`AI 翻译完成，共 ${count} 行`, "ok");
  } catch (err) {
    showToast(`AI 翻译失败：${String(err || "").slice(0, 90)}`, "err");
  }
}

const $aiLyricPanel = document.getElementById("ai-lyric-panel");
const $aiLyricSource = document.getElementById("ai-lyric-source");
const $aiLyricBody = document.getElementById("ai-lyric-body");

function closeAiLyricPanel() {
  if ($aiLyricPanel) $aiLyricPanel.hidden = true;
}

async function aiExplainCurrentLine() {
  const line =
    allLyricLines[curLine] || allLyricLines.find((l) => (l.text || "").trim());
  if (!line) {
    showToast("还没有可解读的歌词", "err");
    return;
  }
  const song = state.playlist[state.index] || {};
  if ($aiLyricPanel) $aiLyricPanel.hidden = false;
  if ($aiLyricSource) $aiLyricSource.textContent = line.text;
  if ($aiLyricBody) $aiLyricBody.textContent = "正在解读…";
  try {
    const reply = await aiChat(
      [
        {
          role: "system",
          content:
            "你是资深乐评人。用简体中文解释这句歌词的含义、情绪和可能的文化典故或创作背景，口语化，不超过 150 字，不要复述歌词。",
        },
        {
          role: "user",
          content: `歌曲：${song.name || ""} - ${
            song.artist || ""
          }\n歌词：${line.text}`,
        },
      ],
      { temperature: 0.8, maxTokens: 400 },
    );
    if ($aiLyricBody) {
      $aiLyricBody.textContent =
        String(reply || "").trim() || "AI 没有返回内容";
    }
  } catch (err) {
    if ($aiLyricBody) {
      $aiLyricBody.textContent = `AI 暂不可用：${String(err || "").slice(
        0,
        120,
      )}`;
    }
  }
}

document
  .getElementById("lrc-ai-trans-btn")
  ?.addEventListener("click", aiTranslateCurrentLyric);
document
  .getElementById("lrc-ai-explain-btn")
  ?.addEventListener("click", aiExplainCurrentLine);
document
  .getElementById("ai-lyric-close")
  ?.addEventListener("click", closeAiLyricPanel);

// ================= P2: AI 语义找歌 =================
const $aiSearchInput = document.getElementById("search-page-input");

function aiSemanticCandidates() {
  const out = [];
  const seen = new Set();
  const push = (s) => {
    if (!s || !s.name) return;
    const key = `${s.name}|${s.artist || s.artists || ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };
  try {
    (getLiked() || []).forEach(push);
  } catch (e) {
    /* 收藏数据不可用时只用当前歌单 */
  }
  (state.playlist || []).forEach(push);
  return out;
}

function pickByKeywords(songs, query) {
  const words = String(query || "")
    .split(/[\s,，。、;；]+/)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  const scored = [];
  songs.forEach((s, i) => {
    const hay = `${s.name || ""} ${s.artist || s.artists || ""} ${
      s.album || ""
    }`.toLowerCase();
    let score = 0;
    words.forEach((w) => {
      if (hay.includes(w)) score += 2;
    });
    if (score > 0) scored.push({ i, score });
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20).map((x) => songs[x.i]);
}

function applyAiSearchResult(query, songs, byAi) {
  searchKind = "song";
  searchLoading = false;
  searchResults = songs;
  searchKeyword = query;
  updateSearchHistoryVisibility();
  document.querySelectorAll(".search-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.kind === "song");
  });
  $searchTitle.textContent = byAi ? "AI 语义匹配" : "关键词匹配";
  $searchSubtitle.textContent = `需求：${query} · 来自我喜欢的与当前歌单`;
  showPage("search");
  renderSearchResults();
}

// 无模型时的离线近似语义：字符 + 二元组重合度
function pickByLocalNgrams(songs, query) {
  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  const q = norm(query);
  if (!q) return [];
  const chars = Array.from(q);
  const qGrams = new Set();
  for (let i = 0; i < chars.length - 1; i++) {
    qGrams.add(chars[i] + chars[i + 1]);
  }
  const scored = [];
  songs.forEach((s, i) => {
    const hay = norm(`${s.name || ""}${s.artist || s.artists || ""}${s.album || ""}`);
    if (!hay) return;
    let score = 0;
    for (const ch of chars) if (hay.includes(ch)) score += 0.25;
    for (const g of qGrams) if (hay.includes(g)) score += 1;
    if (score > 0) scored.push({ i, score });
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20).map((x) => songs[x.i]);
}

async function aiSemanticSearch() {
  const q = ($aiSearchInput?.value || "").trim();
  if (!q) {
    showToast("先输入一句想找的感觉，比如「雨天写代码」", "err");
    $aiSearchInput?.focus();
    return;
  }
  setSearchMode("ai");
  pushSearchHistory(q);
  updateSearchHistoryVisibility();
  const all = aiSemanticCandidates();
  if (!all.length) {
    showToast("我喜欢的和当前歌单里还没有歌曲", "err");
    return;
  }
  // 控制候选规模：优先我喜欢的，最多 200 首
  const pool = all.slice(0, 200);
  const items = pool.map((s) => {
    const artist = s.artist || s.artists || "";
    return artist ? `${s.name} - ${artist}` : s.name;
  });

  // 1) 本地 bge 嵌入（完全离线、无需配置）
  let localErr = null;
  try {
    const st = await tauriInvoke("local_ai_status");
    if (!st || !st.embedReady) throw new Error("本地语义模型未下载");
    showToast(`本地语义正在从 ${pool.length} 首里找…`, "ok");
    const hits = await tauriInvoke("local_ai_semantic_search", {
      query: q,
      items,
      topK: 24,
    });
    const list = Array.isArray(hits) ? hits : [];
    if (list.length) {
      const strong = list.filter((h) => h.score >= 0.3);
      const use = strong.length ? strong : list.slice(0, 8);
      const picked = use.map((h) => pool[h.i]).filter(Boolean);
      if (picked.length) {
        applyAiSearchResult(q, picked, true);
        showToast(`本地语义匹配 ${picked.length} 首`, "ok");
        return;
      }
    }
  } catch (e) {
    localErr = e;
  }

  // 2) 云端 AI（用户已配置时）
  try {
    const payload = pool.map((s, i) => {
      const artist = s.artist || s.artists || "";
      return { i, t: artist ? `${s.name} - ${artist}` : s.name };
    });
    const reply = await aiChat(
      [
        {
          role: "system",
          content:
            "你是音乐推荐助手。用户用一句话描述想听的歌，你从候选中挑出最符合的，按相关度排序。只输出 JSON 数组，元素是候选的 i 值，最多 20 个，例如 [3,0,12]，不要任何解释。",
        },
        { role: "user", content: `需求：${q}\n候选：${JSON.stringify(payload)}` },
      ],
      { temperature: 0.4, maxTokens: 300 },
    );
    const arr = parseAiJsonArray(reply);
    const picked = [];
    const used = new Set();
    arr.forEach((v) => {
      const i = Number(v);
      if (!Number.isInteger(i) || i < 0 || i >= pool.length || used.has(i)) return;
      used.add(i);
      picked.push(pool[i]);
    });
    if (!picked.length) throw new Error("AI 没有选出歌曲");
    applyAiSearchResult(q, picked, true);
  } catch (err) {
    // 3) 本地离线近似兜底
    const fallback = pickByKeywords(all, q);
    const list = fallback.length ? fallback : pickByLocalNgrams(all, q);
    if (list.length) {
      applyAiSearchResult(q, list, list === fallback);
      if (localErr) {
        showToast(
          `本地语义模型未就绪，已用离线近似匹配 ${list.length} 首；可在设置→本地 AI 下载 24MB 模型`,
          "err",
        );
      } else {
        showToast(`AI 不可用，已按离线匹配 ${list.length} 首`, "err");
      }
    } else {
      showToast(
        `本地语义未命中：${String(localErr || err || "").slice(0, 80)}`,
        "err",
      );
    }
  }
}

// ===== 本地 AI 运行时：情绪音效（P3）与词级对齐（P1.5） =====
const moodCacheBySong = new Map();
const alignCacheBySong = new Map();
// 词级时间的来源：ai（大模型切词）/ energy（音频能量）
const alignSourceBySong = new Map();

// 情绪 → 各频段增益偏移（10 段）
function moodDeltaGains(m) {
  const a = (m.arousal ?? 0.5) - 0.5;
  const v = (m.valence ?? 0.5) - 0.5;
  const e = (m.energy ?? 0.5) - 0.5;
  return [
    e * 4 + v * 0.6,
    e * 3 + v * 1.0,
    e * 1.6 - v * 0.8,
    -v * 1.4 + a * 0.4,
    -v * 1.0 + a * 0.8,
    v * 0.8 + a * 0.6,
    v * 1.2 + a * 1.0,
    v * 1.6 + a * 1.6,
    v * 1.8 + a * 2.2,
    v * 2.0 + a * 2.8,
  ];
}

function ensureEqOn() {
  if (eqOn) return;
  eqOn = true;
  if ($eqToggle) $eqToggle.checked = true;
  localStorage.setItem("mlbox:eq_on", "true");
  $eqBtn?.classList.add("active");
  tauriInvoke("audio_set_eq", { enabled: true, gains: eqGains }).catch(() => {});
}

// 在均衡器面板里展示后端返回的情绪数据
function renderEqMood(m) {
  const box = document.getElementById("eq-mood");
  if (!box) return;
  box.textContent = "";
  if (!m) {
    box.style.display = "none";
    return;
  }
  const pct = (v) => Math.max(0, Math.min(100, Math.round((Number(v) || 0) * 100)));
  const onnx = m.source === "local-onnx+dsp";

  const head = document.createElement("div");
  head.className = "eq-mood-head";
  const title = document.createElement("span");
  title.className = "eq-mood-title";
  title.textContent = "当前情绪";

  const right = document.createElement("div");
  right.className = "eq-mood-head-right";
  const badge = document.createElement("span");
  badge.className = "eq-mood-badge" + (onnx ? " onnx" : "");
  badge.textContent = onnx ? "DSP+YAMNet" : "DSP";
  badge.title = onnx
    ? `离线情绪模型已融合（置信度 ${pct(m.onnxConfidence)}%）`
    : "仅使用本地 DSP 分析";

  // YAMNet 融合开关：关闭后重新分析，只用纯 DSP
  const sw = document.createElement("label");
  sw.className = "eq-mood-switch";
  sw.title = "YAMNet 融合开关：关闭后情绪分析仅使用纯 DSP";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = moodOnnxEnabled;
  cb.addEventListener("change", () => {
    moodOnnxEnabled = cb.checked;
    localStorage.setItem(MOOD_ONNX_KEY, cb.checked ? "1" : "0");
    moodCacheBySong.clear();
    moodToken += 1;
    if (moodMode) applyMoodForCurrentSong();
  });
  const swText = document.createElement("span");
  swText.textContent = "融合";
  sw.append(cb, swText);

  right.append(badge, sw);
  head.append(title, right);
  box.appendChild(head);

  if (Array.isArray(m.tags) && m.tags.length) {
    const tags = document.createElement("div");
    tags.className = "eq-mood-tags";
    for (const t of m.tags.slice(0, 6)) {
      const chip = document.createElement("span");
      chip.className = "eq-mood-chip";
      chip.textContent = t;
      tags.appendChild(chip);
    }
    box.appendChild(tags);
  }

  const bars = document.createElement("div");
  bars.className = "eq-mood-bars";
  for (const [label, v] of [
    ["愉悦", m.valence],
    ["唤醒", m.arousal],
    ["能量", m.energy],
  ]) {
    const row = document.createElement("div");
    row.className = "eq-mood-row";
    const name = document.createElement("span");
    name.textContent = label;
    const track = document.createElement("i");
    const fill = document.createElement("b");
    fill.style.width = `${pct(v)}%`;
    track.appendChild(fill);
    const val = document.createElement("em");
    val.textContent = String(pct(v));
    row.append(name, track, val);
    bars.appendChild(row);
  }
  box.appendChild(bars);

  const meta = document.createElement("div");
  meta.className = "eq-mood-meta";
  const bpm = Math.round(Number(m.tempo) || 0);
  meta.textContent = `${bpm} BPM · 明亮度 ${pct(m.brightness)}%`;
  box.appendChild(meta);
  box.style.display = "";
}

// 把情绪应用到 EQ（与自适应音效叠加）与 PV 引擎
function applyMood(m) {
  currentMood = m || null;
  renderEqMood(currentMood);
  if (pvEngine && pvEngine.setMood) {
    pvEngine.setMood(
      m ? { valence: m.valence, arousal: m.arousal, energy: m.energy } : null,
    );
  }
  if (!moodMode || !m) return;
  ensureEqOn();
  if (!moodBase) moodBase = [...eqGains];
  if (moodEqTimer) {
    clearInterval(moodEqTimer);
    moodEqTimer = 0;
  }
  const d = moodDeltaGains(m);
  const target = moodBase.map((g, i) => g + (d[i] || 0));
  let cur = [...eqGains];
  let step = 0;
  moodEqTimer = setInterval(() => {
    step += 1;
    cur = cur.map((g, i) => g + (target[i] - g) * 0.45);
    applyEqLive(cur);
    if (step >= 8) {
      clearInterval(moodEqTimer);
      moodEqTimer = 0;
    }
  }, 100);
}

function setMoodMode(on) {
  moodMode = !!on;
  localStorage.setItem(MOOD_MODE_KEY, on ? "1" : "0");
  if (moodEqTimer) {
    clearInterval(moodEqTimer);
    moodEqTimer = 0;
  }
  if (!on) {
    if (moodBase) {
      applyEqLive([...moodBase]);
      moodBase = null;
    }
    if (pvEngine && pvEngine.setMood) pvEngine.setMood(null);
    renderEqMood(null);
  } else if (currentMood) {
    applyMood(currentMood);
  } else {
    applyMoodForCurrentSong();
  }
}

function currentAudioRef() {
  if (!activeAudioRef) return null;
  if (activeAudioRef.songIdx !== state.index) return null;
  if (!activeAudioRef.path && !activeAudioRef.cacheKey) return null;
  return activeAudioRef;
}

function songKeyOf(song) {
  if (!song) return "";
  return `${song.name || ""}|${song.artist || song.artists || ""}`;
}

async function applyMoodForCurrentSong() {
  if (!moodMode) return;
  const ref = currentAudioRef();
  if (!ref) return;
  const song = state.playlist[state.index];
  const key = songKeyOf(song) || (ref.path || ref.cacheKey || "");
  if (moodCacheBySong.has(key)) {
    applyMood(moodCacheBySong.get(key));
    return;
  }
  const token = ++moodToken;
  const fetchMood = async () => {
    const m = await tauriInvoke("local_ai_analyze_mood", {
      path: ref.path || null,
      cacheKey: ref.cacheKey || null,
      disableOnnx: !moodOnnxEnabled,
    });
    if (token !== moodToken) return;
    moodCacheBySong.set(key, m);
    applyMood(m);
  };
  try {
    await fetchMood();
  } catch (e) {
    // 在线歌曲的缓存可能稍后才写入，重试一次
    setTimeout(() => {
      if (token !== moodToken) return;
      fetchMood().catch(() => {});
    }, 2500);
  }
}

// P1.5：官方逐字优先，没有官方逐字时用音频能量为每个字生成时间轴
async function scheduleLocalWordAlign(force = false) {
  if (!alignMode) {
    resumeAfterWordTime();
    return;
  }
  const song = state.playlist[state.index];
  const key = songKeyOf(song);
  if (!key) return;

  const cached = alignCacheBySong.get(key);

  // 官方逐字在场：直接用官方结果，只有手动「重新生成」才覆盖
  if (!force && currentKlyricLines && currentKlyricLines.length && currentKlyricLines !== cached) {
    officialKlyricLines = currentKlyricLines;
    resumeAfterWordTime();
    return;
  }

  if (!force && cached) {
    if (currentKlyricLines === cached) return;
    if (currentKlyricLines && currentKlyricLines.length && !officialKlyricLines) {
      officialKlyricLines = currentKlyricLines;
    }
    currentKlyricLines = cached;
    renderLyricLines(allLyricLines);
    resumeAfterWordTime();
    return;
  }

  if (wtFailedSongs.has(key)) {
    resumeAfterWordTime();
    return;
  }

  // 现存的是官方逐字：先备份，生成结果接管后仍能回退
  if (currentKlyricLines && currentKlyricLines.length) {
    officialKlyricLines = currentKlyricLines;
    currentKlyricLines = null;
    renderLyricLines(allLyricLines);
  }

  const lines = (allLyricLines || [])
    .filter((l) => l && typeof l.text === "string" && l.text.trim())
    .map((l) => ({ time: l.time, text: l.text }));
  if (lines.length < 4) {
    if (!currentKlyricLines && officialKlyricLines && officialKlyricLines.length) {
      currentKlyricLines = officialKlyricLines;
      renderLyricLines(allLyricLines);
    }
    resumeAfterWordTime();
    hideToast();
    return;
  }

  const token = ++alignToken;

  // 生成期间暂停播放，生成完自动续播
  if (isPlaybackPlaying()) {
    wtAutoResume = true;
    $play.click();
  }
  showToastSticky("正在分析音频生成词级时间…");

  try {
    const ref = currentAudioRef();
    if (!ref) throw new Error("没有可分析的音频");
    const aligned = await tauriInvoke("local_ai_align_lyrics", {
      path: ref.path || null,
      cacheKey: ref.cacheKey || null,
      lines,
      opts: getWordTimeCfg(),
    });
    if (token !== alignToken) {
      hideToast();
      return;
    }
    if (!Array.isArray(aligned) || !aligned.length) throw new Error("对齐结果为空");
    const words = aligned.map((l) => ({
      time: l.time,
      words: Array.isArray(l.words) ? l.words : [],
    }));

    alignCacheBySong.set(key, words);
    alignSourceBySong.set(key, "energy");
    wtFailedSongs.delete(key);
    currentKlyricLines = words;
    renderLyricLines(allLyricLines);
    hideToast();
    showToast("词级时间已生成", "ok", 1600);
    resumeAfterWordTime();
  } catch (e) {
    if (token !== alignToken) {
      hideToast();
      return;
    }
    // 生成失败：有官方逐字就回退官方，没有就保持整行歌词
    wtFailedSongs.add(key);
    if (officialKlyricLines && officialKlyricLines.length) {
      currentKlyricLines = officialKlyricLines;
      renderLyricLines(allLyricLines);
      hideToast();
      showToast("词级时间生成失败，已回退官方逐字歌词", "err", 3200);
    } else {
      currentKlyricLines = null;
      renderLyricLines(allLyricLines);
      hideToast();
      showToast("词级时间生成失败，暂无可用逐字歌词", "err", 3200);
    }
    resumeAfterWordTime();
  }
}
function setAlignMode(on) {
  alignMode = !!on;
  localStorage.setItem(ALIGN_MODE_KEY, on ? "1" : "0");
  if (on) {
    const key = songKeyOf(state.playlist[state.index]);
    if (key && currentKlyricLines && alignCacheBySong.get(key) === currentKlyricLines) return;
    scheduleLocalWordAlign();
  } else if (alignCacheBySong.size) {
    // 只清掉自生成的结果，官方 klyric 保留
    const song = state.playlist[state.index];
    const key = songKeyOf(song);
    if (key && alignCacheBySong.has(key) && currentKlyricLines === alignCacheBySong.get(key)) {
      currentKlyricLines =
        officialKlyricLines && officialKlyricLines.length ? officialKlyricLines : null;
      renderLyricLines(allLyricLines);
    }
  }
}

// 切歌/开始播放后统一触发（由播放函数调用）
function scheduleLocalAiForSong() {
  if (!moodMode && !alignMode) return;
  if (moodMode) {
    currentMood = null;
    if (moodBase) applyEqLive([...moodBase]);
    if (pvEngine && pvEngine.setMood) pvEngine.setMood(null);
    applyMoodForCurrentSong();
  }
  if (alignMode) scheduleLocalWordAlign();
}

// ===== 设置面板绑定 =====
const $localAiDownloadBtn = document.getElementById("local-ai-download-btn");
const $localAiStatus = document.getElementById("local-ai-status");
const $localYamnetDownloadBtn = document.getElementById("local-yamnet-download-btn");
const $localYamnetStatus = document.getElementById("local-yamnet-status");
const $localAiRootBtn = document.getElementById("local-ai-root-btn");
const $localAiRootPath = document.getElementById("local-ai-root-path");
const $localMoodCheck = document.getElementById("local-mood-check");
const $localAlignCheck = document.getElementById("local-align-check");

async function refreshLocalAiStatus() {
  try {
    const st = await tauriInvoke("local_ai_status");
    if ($localAiStatus) {
      if (st && st.embedReady) {
        $localAiStatus.textContent = `模型已就绪 · ${(st.embedBytes / 1048576).toFixed(1)}MB`;
        if ($localAiDownloadBtn) $localAiDownloadBtn.textContent = "重新下载";
      } else {
        $localAiStatus.textContent = "未下载（约 24MB）";
        if ($localAiDownloadBtn) $localAiDownloadBtn.textContent = "下载语义模型";
      }
    }
    if ($localYamnetStatus) {
      if (st && st.moodOnxxReady) {
        $localYamnetStatus.textContent = `模型已就绪 · ${(st.moodOnxxBytes / 1048576).toFixed(1)}MB`;
        if ($localYamnetDownloadBtn) $localYamnetDownloadBtn.textContent = "重新下载";
      } else {
        $localYamnetStatus.textContent = "未下载（约 16MB）";
        if ($localYamnetDownloadBtn) $localYamnetDownloadBtn.textContent = "下载情绪模型";
      }
    }
    if ($localAiRootPath) {
      $localAiRootPath.textContent = (st && st.rootDir) || "未知";
      $localAiRootPath.title = (st && st.rootDir) || "";
    }
  } catch (e) {
    if ($localAiStatus) $localAiStatus.textContent = "状态读取失败";
    if ($localYamnetStatus) $localYamnetStatus.textContent = "状态读取失败";
    if ($localAiRootPath) $localAiRootPath.textContent = "状态读取失败";
  }
}
refreshLocalAiStatus();

$localAiDownloadBtn?.addEventListener("click", async () => {
  $localAiStatus.textContent = "已开始后台下载…";
  try {
    await tauriInvoke("local_ai_download_embedding");
    showToast("已开始后台下载语义模型，可关闭设置页", "ok");
  } catch (e) {
    showToast(`模型下载失败：${String(e || "").slice(0, 120)}`, "err");
  }
});

$localYamnetDownloadBtn?.addEventListener("click", async () => {
  $localYamnetStatus.textContent = "已开始后台下载…";
  try {
    await tauriInvoke("local_ai_download_yamnet");
    showToast("已开始后台下载情绪模型，可关闭设置页", "ok");
  } catch (e) {
    showToast(`模型下载失败：${String(e || "").slice(0, 120)}`, "err");
  }
});

$localAiRootBtn?.addEventListener("click", async () => {
  $localAiRootBtn.disabled = true;
  try {
    await tauriInvoke("local_ai_pick_model_root");
    showToast("模型存储位置已更新", "ok");
  } catch (e) {
    showToast(`更改位置失败：${String(e || "").slice(0, 120)}`, "err");
  } finally {
    $localAiRootBtn.disabled = false;
    refreshLocalAiStatus();
  }
});

listen("local_ai://progress", (event) => {
  const p = event.payload || {};
  const kind = String(p.kind || "");
  const isYamnet = kind.startsWith("yamnet");
  const $status = isYamnet ? $localYamnetStatus : $localAiStatus;
  const total = Number(p.total) || 0;
  const done = Number(p.downloaded) || 0;
  if (p.error) {
    if ($status) $status.textContent = "下载失败";
    dlFinishTask(kind, String(p.error).slice(0, 120));
    return;
  }
  dlUpdateTask(kind, dlTaskLabel(kind), done, total, null);
  if (!$status) return;
  let label = "模型";
  if (kind === "embed-vocab") label = "词表";
  else if (kind === "yamnet-labels") label = "标签";
  $status.textContent = total
    ? `下载${label} ${Math.min(100, Math.round((done / total) * 100))}%`
    : `下载${label} ${(done / 1048576).toFixed(1)}MB`;
}).catch(() => {});

listen("local_ai://done", (event) => {
  const p = event.payload || {};
  const kinds = p.group === "yamnet"
    ? ["yamnet-model", "yamnet-labels"]
    : ["embed-model", "embed-vocab"];
  kinds.forEach((k) => dlFinishTask(k, p.error ? String(p.error).slice(0, 120) : null));
  refreshLocalAiStatus();
  if (p.error) showToast(`模型下载失败：${String(p.error).slice(0, 120)}`, "err");
  else showToast(p.group === "yamnet" ? "情绪模型已就绪" : "语义模型已就绪", "ok");
}).catch(() => {});

// ===== 下载进度悬浮按钮（模型 + 音乐下载共用）=====
const $dlFab = document.getElementById("dl-fab");
const $dlFabBtn = document.getElementById("dl-fab-btn");
const $dlFabPct = document.getElementById("dl-fab-pct");
const $dlFabPanel = document.getElementById("dl-fab-panel");
const $dlFabList = document.getElementById("dl-fab-list");
const dlTasks = new Map();

function dlTaskLabel(kind) {
  switch (kind) {
    case "embed-model": return "语义模型";
    case "embed-vocab": return "语义词表";
    case "yamnet-model": return "情绪模型";
    case "yamnet-labels": return "情绪标签表";
    case "music": return "音乐下载";
    default: return "下载";
  }
}

function dlUpdateTask(key, label, downloaded, total, error) {
  const prev = dlTasks.get(key) || {};
  const ratio = total > 0 ? Math.min(1, downloaded / total) : prev.ratio || 0;
  dlTasks.set(key, {
    label: label || prev.label || dlTaskLabel(key),
    ratio,
    error: error || null,
    finishedAt: prev.finishedAt || 0,
  });
  renderDlFab();
}

function dlFinishTask(key, error) {
  const t = dlTasks.get(key);
  if (t) {
    t.error = error || null;
    if (!error) t.ratio = 1;
    t.finishedAt = Date.now();
  } else {
    dlTasks.set(key, {
      label: dlTaskLabel(key),
      ratio: error ? 0 : 1,
      error: error || null,
      finishedAt: Date.now(),
    });
  }
  renderDlFab();
}

function renderDlFab() {
  if (!$dlFab) return;
  const now = Date.now();
  // 成功完成的任务展示 6 秒后自动消失，失败任务保留
  for (const [k, t] of dlTasks) {
    if (t.finishedAt && !t.error && now - t.finishedAt > 6000) dlTasks.delete(k);
  }
  const items = Array.from(dlTasks.entries());
  if (!items.length) {
    $dlFab.hidden = true;
    $dlFab.classList.remove("is-ear");
    return;
  }
  $dlFab.hidden = false;
  dlResetIdle();
  const sum = items.reduce((acc, [, t]) => acc + (t.error ? 0 : Math.min(1, t.ratio || 0)), 0);
  const pct = Math.round((sum / items.length) * 100);
  $dlFabBtn.style.setProperty("--dl-p", String(pct));
  const running = items.some(([, t]) => !t.finishedAt);
  const failed = items.some(([, t]) => t.error);
  if ($dlFabPct) $dlFabPct.textContent = running ? `${pct}%` : failed ? "!" : "✓";

  if (!$dlFabList) return;
  $dlFabList.innerHTML = "";
  items.forEach(([key, t]) => {
    const row = document.createElement("div");
    row.className = "dl-fab-item" + (t.error ? " is-error" : "");
    const head = document.createElement("div");
    head.className = "dl-fab-item-label";
    const name = document.createElement("span");
    name.textContent = t.label;
    const state = document.createElement("span");
    state.className = "dl-fab-state";
    state.textContent = t.error ? "失败" : t.finishedAt ? "已完成" : `${Math.round((t.ratio || 0) * 100)}%`;
    head.append(name, state);
    const bar = document.createElement("div");
    bar.className = "dl-fab-bar";
    const fill = document.createElement("i");
    fill.style.width = `${Math.round((t.error ? t.ratio || 0 : t.finishedAt ? 1 : t.ratio || 0) * 100)}%`;
    bar.append(fill);
    row.append(head, bar);
    $dlFabList.append(row);
  });
}

// 悬停展开面板由 CSS 控制；长时间不操作缩成右侧耳朵按钮
const DL_IDLE_MS = 8000;
let dlIdleTimer = 0;

function dlResetIdle() {
  if (!$dlFab) return;
  clearTimeout(dlIdleTimer);
  $dlFab.classList.remove("is-ear");
  if ($dlFab.hidden) return;
  dlIdleTimer = setTimeout(() => {
    if ($dlFab.hidden) return;
    $dlFab.classList.add("is-ear");
  }, DL_IDLE_MS);
}

["mousemove", "mousedown", "keydown", "wheel", "touchstart"].forEach((ev) => {
  window.addEventListener(ev, dlResetIdle, { passive: true });
});
$dlFab?.addEventListener("mouseenter", () => {
  clearTimeout(dlIdleTimer);
  $dlFab.classList.remove("is-ear");
});
$dlFab?.addEventListener("mouseleave", dlResetIdle);

// 音乐下载进度适配（下载功能重启后无需改动前端）
listen("download-progress", (event) => {
  const p = event.payload || {};
  const key = `music:${p.id ?? "0"}`;
  if (p.done) {
    dlFinishTask(key, p.error ? String(p.error).slice(0, 120) : null);
  } else {
    dlUpdateTask(key, dlTaskLabel("music"), Number(p.downloaded) || 0, Number(p.total) || 0, null);
  }
}).catch(() => {});

// 重新打开设置页时同步后台下载状态
async function syncDlState() {
  try {
    const list = await tauriInvoke("local_ai_download_state");
    if (!Array.isArray(list)) return;
    list.forEach((t) => {
      if (t.done && !t.error) return;
      if (t.error) dlFinishTask(t.kind, String(t.error).slice(0, 120));
      else dlUpdateTask(t.kind, t.label, t.downloaded, t.total, null);
    });
  } catch (e) {
    // 忽略
  }
}
syncDlState();

if ($localMoodCheck) {
  $localMoodCheck.checked = moodMode;
  $localMoodCheck.addEventListener("change", () => {
    setMoodMode($localMoodCheck.checked);
  });
}
if ($localAlignCheck) {
  $localAlignCheck.checked = alignMode;
  $localAlignCheck.addEventListener("change", () => {
    setAlignMode($localAlignCheck.checked);
  });
}

// ===== 词级时间配置（AI 工具页弹窗） =====
const WORD_TIME_ITEMS = [
  {
    key: "sensitivity",
    label: "能量灵敏度",
    desc: "越低越容易把弱音节判成新词，咬字轻的歌可以调低",
    min: 0.1,
    max: 0.6,
    step: 0.01,
    def: 0.28,
    unit: "",
  },
  {
    key: "snap",
    label: "节拍吸附范围",
    desc: "能量峰与按字长均分位置的允许偏差，越大越贴能量",
    min: 80,
    max: 600,
    step: 10,
    def: 320,
    unit: "ms",
  },
  {
    key: "min_gap",
    label: "最小字间距",
    desc: "相邻两个字的最短间隔，过小会闪字",
    min: 30,
    max: 200,
    step: 5,
    def: 60,
    unit: "ms",
  },
  {
    key: "lead",
    label: "提前量",
    desc: "所有字整体前移，想让字跟着嗓子而不是滞后就调大",
    min: -300,
    max: 300,
    step: 10,
    def: 0,
    unit: "ms",
  },
  {
    key: "max_span",
    label: "单行最长对齐",
    desc: "行尾留白太大时按这个长度收窄，避免后半句被摊得过慢",
    min: 4000,
    max: 16000,
    step: 500,
    def: 12000,
    unit: "ms",
  },
];

function getWordTimeCfg() {
  const cfg = {};
  WORD_TIME_ITEMS.forEach((it) => (cfg[it.key] = it.def));
  try {
    const raw = JSON.parse(localStorage.getItem(WORD_TIME_CFG_KEY) || "{}") || {};
    WORD_TIME_ITEMS.forEach((it) => {
      const v = Number(raw[it.key]);
      if (Number.isFinite(v)) cfg[it.key] = Math.min(it.max, Math.max(it.min, v));
    });
  } catch (e) {
    // 配置损坏时回落到默认
  }
  return cfg;
}

function saveWordTimeCfg(key, value) {
  const cfg = getWordTimeCfg();
  cfg[key] = value;
  localStorage.setItem(WORD_TIME_CFG_KEY, JSON.stringify(cfg));
}

function resetWordTimeCfg() {
  localStorage.removeItem(WORD_TIME_CFG_KEY);
}

// 当前逐字时间的来源：official / energy / none
function currentAlignSource() {
  const song = state.playlist[state.index];
  const key = songKeyOf(song);
  if (!key || !currentKlyricLines || !currentKlyricLines.length) return "none";
  if (alignCacheBySong.get(key) === currentKlyricLines) {
    return alignSourceBySong.get(key) || "energy";
  }
  return "official";
}

function wtNowMs() {
  return getPlayerPositionMs();
}

function wtCurrentLine() {
  const lines = currentKlyricLines;
  if (!lines || !lines.length) return null;
  const now = wtNowMs();
  let pick = lines[0];
  for (const l of lines) {
    if (Number.isFinite(l.time) && l.time <= now + 50) pick = l;
    else break;
  }
  return pick;
}

const $wtModal = document.getElementById("modal-word-time");
const $wtParams = document.getElementById("wt-params");
const $wtStats = document.getElementById("wt-stats");
const $wtPreview = document.getElementById("wt-preview");
const $wtSong = document.getElementById("wt-song");
const $wtHeadStatus = document.getElementById("wt-head-status");
const $wtEnable = document.getElementById("wt-enable-check");
let wtTick = 0;

function renderWtPreview() {
  if (!$wtPreview) return;
  const line = wtCurrentLine();
  if (!line || !Array.isArray(line.words) || !line.words.length) {
    $wtPreview.innerHTML = `<span class="wt-empty">当前句还没有词级时间</span>`;
    return;
  }
  const now = wtNowMs();
  const box = document.createElement("div");
  box.className = "wt-words";
  line.words.forEach((w, i) => {
    const nextT = i + 1 < line.words.length ? line.words[i + 1].t : Infinity;
    const sung = w.t <= now;
    const hot = sung && nextT > now;
    const chip = document.createElement("span");
    chip.className = "wt-word" + (sung ? " sung" : "") + (hot ? " hot" : "");
    const text = document.createElement("b");
    text.textContent = w.text;
    const t = document.createElement("i");
    t.textContent = (Math.max(0, w.t - line.time) / 1000).toFixed(2);
    chip.append(text, t);
    box.appendChild(chip);
  });
  $wtPreview.innerHTML = "";
  $wtPreview.appendChild(box);
}

function renderWtStats() {
  const song = state.playlist[state.index];
  const lines = currentKlyricLines;
  if ($wtSong) {
    $wtSong.textContent = song
      ? `当前歌曲 · ${song.name || song.title || song.fileName || "未知"}`
      : "当前没有播放中的歌曲";
  }
  if (!lines || !lines.length) {
    if ($wtHeadStatus) $wtHeadStatus.textContent = alignMode ? "未生成" : "未启用";
    if ($wtStats) {
      const why = !alignMode
        ? "逐字歌词已关闭，打开上面的开关才会用能量生成"
        : !currentAudioRef()
          ? "这首歌没有可分析的本地音频，无法能量生成"
          : wtFailedSongs.has(songKeyOf(song))
            ? "本地能量生成失败过，可点「重新生成」再试一次"
            : "还没有逐字时间轴，继续播放会自动生成";
      $wtStats.innerHTML = `<span class="wt-empty">${why}</span>`;
    }
    if ($wtPreview) $wtPreview.innerHTML = "";
    return;
  }
  let words = 0;
  for (const l of lines) words += Array.isArray(l.words) ? l.words.length : 0;
  const first = Number(lines[0]?.time) || 0;
  const lastLine = lines[lines.length - 1];
  const lastWords = Array.isArray(lastLine?.words) ? lastLine.words : [];
  const lastT = lastWords.length ? lastWords[lastWords.length - 1].t : 0;
  const span = Math.max(0, lastT - first);
  const perWord = words && span ? span / words : 0;
  const src = currentAlignSource();
  const srcLabel =
    src === "energy" ? "本地能量对齐" : src === "official" ? "官方逐字" : "未生成";
  const headLabel = src === "energy" ? "本地生成" : src === "official" ? "官方逐字" : "未生成";
  if ($wtHeadStatus) $wtHeadStatus.textContent = headLabel;
  if ($wtStats) {
    $wtStats.innerHTML = [
      `<span class="wt-chip">${lines.length} 行</span>`,
      `<span class="wt-chip">${words} 字</span>`,
      perWord ? `<span class="wt-chip">平均 ${Math.round(perWord)}ms/字</span>` : "",
      `<span class="wt-chip wt-chip-src">${srcLabel}</span>`,
    ].join("");
  }
  renderWtPreview();
}

function renderWordTimeParams() {
  if (!$wtParams) return;
  const cfg = getWordTimeCfg();
  const groups = [
    {
      key: "align",
      title: "对齐参数",
      items: WORD_TIME_ITEMS,
      values: cfg,
    },
  ];
  renderParamPanel($wtParams, groups, {
    onSave: (group, key, value) => {
      saveWordTimeCfg(key, value);
      if ($wtHeadStatus) $wtHeadStatus.textContent = "已保存";
    },
  });
}

function openWordTimeModal() {
  if (!$wtModal) return;
  $wtModal.classList.add("open");
  if ($wtEnable) $wtEnable.checked = alignMode;
  renderWordTimeParams();
  renderWtStats();
  if (wtTick) clearInterval(wtTick);
  wtTick = setInterval(() => {
    if (!$wtModal || !$wtModal.classList.contains("open")) {
      clearInterval(wtTick);
      wtTick = 0;
      return;
    }
    renderWtStats();
  }, 900);
}

function closeWordTimeModal() {
  $wtModal?.classList.remove("open");
  if (wtTick) clearInterval(wtTick);
  wtTick = 0;
}

async function rebuildWordTime() {
  const song = state.playlist[state.index];
  const key = songKeyOf(song);
  if (!song || !key) {
    if ($wtHeadStatus) $wtHeadStatus.textContent = "没有播放中的歌曲";
    return;
  }
  if (!alignMode) {
    setAlignMode(true);
    if ($wtEnable) $wtEnable.checked = true;
    if ($localAlignCheck) $localAlignCheck.checked = true;
  }
  wtFailedSongs.delete(key);
  const cached = alignCacheBySong.get(key);
  if (currentKlyricLines && currentKlyricLines.length && currentKlyricLines !== cached) {
    officialKlyricLines = currentKlyricLines;
  }
  alignCacheBySong.delete(key);
  if (cached && currentKlyricLines === cached) {
    currentKlyricLines = null;
    renderLyricLines(allLyricLines);
  }
  if ($wtHeadStatus) $wtHeadStatus.textContent = "生成中…";
  scheduleLocalWordAlign(true);
  const started = Date.now();
  const poll = setInterval(() => {
    if (key && currentKlyricLines && alignCacheBySong.get(key) === currentKlyricLines) {
      clearInterval(poll);
      renderWtStats();
      return;
    }
    if (Date.now() - started > 60000) {
      clearInterval(poll);
      if ($wtHeadStatus) $wtHeadStatus.textContent = "生成失败";
    }
  }, 600);
}

document
  .getElementById("word-time-config-btn")
  ?.addEventListener("click", openWordTimeModal);
document.getElementById("wt-close")?.addEventListener("click", closeWordTimeModal);
document.getElementById("wt-rebuild")?.addEventListener("click", rebuildWordTime);
document.getElementById("wt-reset")?.addEventListener("click", () => {
  resetWordTimeCfg();
  renderWordTimeParams();
  if ($wtHeadStatus) $wtHeadStatus.textContent = "已恢复默认";
});
$wtModal?.addEventListener("click", (e) => {
  if (e.target === $wtModal) closeWordTimeModal();
});
$wtEnable?.addEventListener("change", () => {
  setAlignMode($wtEnable.checked);
  if ($localAlignCheck) $localAlignCheck.checked = $wtEnable.checked;
  renderWtStats();
});


// ===== D1 视觉动效强度 =====
const VIS_INTENSITY_KEY = "mlbox:vis_intensity";
const AUDIO_REACT_KEY = "mlbox:audio_react";
const AUDIO_GAIN_KEY = "mlbox:audio_gain";

function getVisIntensity() {
  const v = parseFloat(localStorage.getItem(VIS_INTENSITY_KEY));
  return isNaN(v) ? 1 : Math.min(1.6, Math.max(0.5, v));
}

function applyVisIntensity() {
  const $lyricLines = document.getElementById("lyric-lines");
  if (!$lyricLines) return;
  $lyricLines.style.setProperty("--vis-intensity", String(getVisIntensity()));
}

// ===== D3 音频响应 =====
function isAudioReactOn() {
  return localStorage.getItem(AUDIO_REACT_KEY) !== "0";
}

function getAudioGain() {
  const v = parseFloat(localStorage.getItem(AUDIO_GAIN_KEY));
  return isNaN(v) ? 1 : Math.min(1.6, Math.max(0.4, v));
}

function setAudioLevelVars(level, bass, treble) {
  const root = document.documentElement;
  root.style.setProperty("--audio-level", String(level));
  root.style.setProperty("--audio-bass", String(bass));
  root.style.setProperty("--audio-treble", String(treble));
}

function applyAudioReactState() {
  if (!isAudioReactOn()) setAudioLevelVars(0, 0, 0);
  if ($audioGainRange) $audioGainRange.disabled = !isAudioReactOn();
}

if (!IS_FLOAT_WINDOW) {
  let audioVarsLive = false;
  let lastPvRectCheck = 0;
  let lastAiRectCheck = 0;
  listen("player://levels", (event) => {
    const p = event.payload || {};
    // WebGL 歌词动效共用的电平快照
    lastLevels = p;
    // 自适应音效：按实时频谱微调 EQ（内部限频 600ms）
    tickAutoEQ(p);
    // PV 引擎始终拿到原始数据（内部有自己的平滑与节拍检测）
    if (pvEngine && pvEngine._raf) {
      pvEngine.setBands(p);
      // 活跃歌词行切换时，让文字化为粒子飘散
      // 每 120ms 才查一次 DOM（30Hz 事件下不必每次都扫歌词树）
      if (
        pvEngine.style !== "off" &&
        performance.now() - lastPvRectCheck > 120
      ) {
        lastPvRectCheck = performance.now();
        const activeEl =
          $lyricLines &&
          ($lyricLines.querySelector(".cv-line.cv-active") ||
            $lyricLines.querySelector(".ly.active") ||
            $lyricLines.querySelector(".lyric-line.active"));
        if (activeEl && activeEl !== lastPvActiveEl) {
          lastPvActiveEl = activeEl;
          const rect = getActiveLyricRect();
          if (rect) {
            pvEngine.setActiveRect(rect);
            pvEngine.burstFromRect(rect, 70);
          }
        }
      }
    }
    // AI 动态歌词层：共用频谱，内部做自适应节拍检测
    if (pvAiReady && aiPvLayer && pvAiConfig) {
      aiPvLayer.setBands(p);
      // 词块切换与装饰贴行都依赖当前位置；这里按频谱事件推进，内部只在变化时写样式
      aiPvLayer.setPosition(lyricPositionMs() / 1000);
      if (performance.now() - lastAiRectCheck > 140) {
        lastAiRectCheck = performance.now();
        aiPvLayer.setActiveRect(getActiveLyricRect(), aiPvRectKeyEl);
        aiPvLayer.setActiveBarRect(getActiveBarRect());
      }
    }
    // 音频响应变量只在歌词页打开时才写：主界面/音乐墙不消费这些变量，
    // 每帧改写会让整页样式失效（尤其音乐墙视差时明显掉帧）
    // 壁纸窗不写这些样式变量，避免每帧整页重算导致主窗播放卡顿
    if (
      IS_PV_WALL ||
      !isAudioReactOn() ||
      !document.body.classList.contains("lyric-mode")
    ) {
      if (audioVarsLive) {
        setAudioLevelVars(0, 0, 0);
        audioVarsLive = false;
      }
      return;
    }
    audioVarsLive = true;
    const gain = getAudioGain();
    const clamp = (v) => Math.min(1, Math.max(0, (Number(v) || 0) * gain));
    setAudioLevelVars(clamp(p.level), clamp(p.bass), clamp(p.treble));
  }).catch(() => {});
}

// 启动时应用强度与音频响应状态
applyVisIntensity();
applyAudioReactState();

// 按需推送：主窗口只有歌词页打开或 AI 调音开启时才需要 30Hz 电平/频谱；
// 壁纸窗/悬浮歌词窗始终需要。Rust 侧按窗口 label 汇总，任一窗口需要就继续推。
function syncLevelsStream() {
  let need = true;
  if (!IS_PV_WALL && !IS_FLOAT_WINDOW) {
    // 主窗口：AI 调音始终需要频谱；歌词页动效只在歌词页打开且窗口可见时需要。
    // 最小化/后台时若只有歌词页这个消费者，推送一并停掉，回前台再恢复。
    need =
      !!eqAuto ||
      (!document.hidden &&
        !!($lyricPage && $lyricPage.classList.contains("open")));
  }
  tauriInvoke("set_levels_stream_enabled", { enabled: need }).catch(() => {});
}
syncLevelsStream();

// ===== 歌词 PV 可视化 =====
const PV_STYLE_KEY = "mlbox:pv_style";
const PV_STAR_KEY = "mlbox:pv_starfield";
const PV_BEAT_KEY = "mlbox:pv_beatfx";
const PV_ON_KEY = "mlbox:pv_on";
const PV_PARAMS_KEY = "mlbox:pv_params";
const PV_PERSONAL_OPEN_KEY = "mlbox:pv_personal_open";
const $pvCanvas = document.getElementById("pv-canvas");
const $pvStyleSelect = document.getElementById("pv-style-select");
const $pvStarCheck = document.getElementById("pv-starfield-check");
const $pvBeatCheck = document.getElementById("pv-beatfx-check");
const $pvBtn = document.getElementById("lrc-pv-btn");
const $pvPresetSave = document.getElementById("pv-preset-save");
const $pvPresetExport = document.getElementById("pv-preset-export");
const $pvPresetImport = document.getElementById("pv-preset-import");
const $pvPresetFile = document.getElementById("pv-preset-file");
const $pvPresetList = document.getElementById("pv-preset-list");
const $lrcMoreBtn = document.getElementById("lrc-more-btn");
const $lrcMoreMenu = document.getElementById("lrc-more-menu");

// 更多菜单：点击展开，点任意项或点空白处收起
function closeLrcMoreMenu() {
  $lrcMoreMenu?.classList.remove("open");
  $lrcMoreBtn?.classList.remove("active");
}
$lrcMoreBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = $lrcMoreMenu?.classList.toggle("open");
  $lrcMoreBtn.classList.toggle("active", !!open);
});
$lrcMoreMenu?.addEventListener("click", (e) => {
  if (e.target.closest(".lyric-more-item")) closeLrcMoreMenu();
});
document.addEventListener("click", (e) => {
  if ($lrcMoreMenu?.classList.contains("open") && !e.target.closest(".lyric-more-wrap")) {
    closeLrcMoreMenu();
  }
});

// 壁纸窗全屏透明，PV 画布限制 DPR 为 1 可显著减少填充开销（粒子观感差异极小）
const pvEngine = $pvCanvas
  ? new PvEngine($pvCanvas, IS_PV_WALL ? { maxDpr: 1 } : {})
  : null;
let pvShakeTimer = null;
let lastPvActiveEl = null;

const decorLayer = createDecorLayer({
  getLevels: () => lastLevels,
});
window.addEventListener("mlbox:track-change", () => decorLayer.refresh());

const DECOR_PARAMS_KEY = "mlbox:decor_params";

function getDecorParams() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(DECOR_PARAMS_KEY) || "{}") || {};
  } catch (e) {
    stored = {};
  }
  const out = {};
  for (const key of Object.keys(DECOR_PARAM_SCHEMA)) {
    const group = stored[key] || {};
    const bucket = {};
    for (const item of DECOR_PARAM_SCHEMA[key]) {
      const v = Number(group[item.key]);
      bucket[item.key] = isFinite(v) ? v : item.def;
    }
    // 旧版图片装饰用 x/y 存位置，迁移到拖动定位用的 px/py
    if (key === "image") {
      if (!isFinite(Number(group.px)) && isFinite(Number(group.x))) bucket.px = Number(group.x);
      if (!isFinite(Number(group.py)) && isFinite(Number(group.y))) bucket.py = Number(group.y);
    }
    out[key] = bucket;
  }
  return out;
}

function saveDecorParam(key, name, value) {
  const all = getDecorParams();
  if (!all[key]) return;
  all[key][name] = value;
  try {
    localStorage.setItem(DECOR_PARAMS_KEY, JSON.stringify(all));
  } catch (e) {}
  decorLayer.setParams(all);
}

function resetDecorParams(key) {
  const all = getDecorParams();
  if (!all[key]) return;
  for (const item of DECOR_PARAM_SCHEMA[key]) all[key][item.key] = item.def;
  try {
    localStorage.setItem(DECOR_PARAMS_KEY, JSON.stringify(all));
  } catch (e) {}
  decorLayer.setParams(all);
  decorLayer.refresh();
  syncDecorPersonalPanel();
}

decorLayer.setParams(getDecorParams());

function getPvStyle() {
  const v = localStorage.getItem(PV_STYLE_KEY) || "off";
  return PV_STYLES.some((s) => s.key === v) ? v : "off";
}

// 读取所有样式的个性化参数（按样式分桶，互不影响）
function getPvParams() {
  try {
    return JSON.parse(localStorage.getItem(PV_PARAMS_KEY)) || {};
  } catch {
    return {};
  }
}

function savePvParam(style, key, value) {
  const all = getPvParams();
  if (!all[style]) all[style] = {};
  all[style][key] = value;
  localStorage.setItem(PV_PARAMS_KEY, JSON.stringify(all));
  pvEngine?.setParams(all);
}

function resetPvParams(style) {
  const all = getPvParams();
  delete all[style];
  localStorage.setItem(PV_PARAMS_KEY, JSON.stringify(all));
  if (pvEngine) {
    const defaults = {};
    for (const k of Object.keys(PV_PARAM_SCHEMA)) {
      defaults[k] = {};
      for (const item of PV_PARAM_SCHEMA[k]) defaults[k][item.key] = item.def;
    }
    pvEngine.setParams(defaults);       // 先全部回默认
    pvEngine.setParams(getPvParams());  // 再套用其他样式已保存的值
  }
  syncPvPersonalPanel();
}

const PV_PRESETS_KEY = "mlbox:pv_presets";
const PV_PRESET_LIMIT = 80;

function getPvPresets() {
  try {
    const list = JSON.parse(localStorage.getItem(PV_PRESETS_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function savePvPresets(list) {
  localStorage.setItem(PV_PRESETS_KEY, JSON.stringify(list.slice(0, PV_PRESET_LIMIT)));
}

function pvStyleLabel(key) {
  return PV_STYLES.find((item) => item.key === key)?.label || key;
}

function pvParamsForStyle(style) {
  const schema = PV_PARAM_SCHEMA[style] || [];
  const saved = getPvParams()[style] || {};
  const out = {};
  for (const item of schema) {
    const value = Number(saved[item.key]);
    out[item.key] = isFinite(value)
      ? Math.min(item.max, Math.max(item.min, value))
      : item.def;
  }
  return out;
}

function applyPvPreset(preset) {
  if (!preset || !PV_PARAM_SCHEMA[preset.style]) return;
  const all = getPvParams();
  all[preset.style] = {};
  for (const item of PV_PARAM_SCHEMA[preset.style]) {
    const value = Number(preset.params?.[item.key]);
    all[preset.style][item.key] = isFinite(value)
      ? Math.min(item.max, Math.max(item.min, value))
      : item.def;
  }
  localStorage.setItem(PV_PARAMS_KEY, JSON.stringify(all));
  localStorage.setItem(PV_STYLE_KEY, preset.style);
  if ($pvStyleSelect) $pvStyleSelect.value = preset.style;
  if (preset.style === "vinyl" && !pvModeOn()) {
    localStorage.setItem(PV_ON_KEY, "1");
    pvAutoByVisStyle = false;
    applyPvMode();
  }
  applyPvSettings();
  syncVinylStickerUI();
  syncPvPersonalPanel();
}

function renderPvPresetList() {
  if (!$pvPresetList) return;
  const presets = getPvPresets();
  $pvPresetList.innerHTML = "";
  if (!presets.length) {
    $pvPresetList.innerHTML =
      '<div class="pv-preset-empty">还没有预设，调好参数后点“保存当前参数为预设”</div>';
    return;
  }
  presets.forEach((preset) => {
    const row = document.createElement("div");
    row.className = "pv-preset-row";
    const text = document.createElement("div");
    text.className = "pv-preset-row-text";
    const name = document.createElement("span");
    name.className = "pv-preset-row-name";
    name.textContent = preset.name || "未命名预设";
    const meta = document.createElement("span");
    meta.className = "pv-preset-row-meta";
    const date = preset.createdAt
      ? new Date(preset.createdAt).toLocaleDateString("zh-CN")
      : "";
    meta.textContent = `${pvStyleLabel(preset.style)}${date ? ` · ${date}` : ""}`;
    text.append(name, meta);
    const actions = document.createElement("div");
    actions.className = "pv-preset-row-actions";
    const apply = document.createElement("button");
    apply.textContent = "应用";
    apply.dataset.pvAction = "apply";
    apply.dataset.pvId = preset.id;
    const remove = document.createElement("button");
    remove.textContent = "删除";
    remove.dataset.pvAction = "delete";
    remove.dataset.pvId = preset.id;
    actions.append(apply, remove);
    row.append(text, actions);
    $pvPresetList.appendChild(row);
  });
}

$pvPresetSave?.addEventListener("click", () => {
  const style = getPvStyle();
  if (!PV_PARAM_SCHEMA[style]) {
    tip("当前没有可保存的可视化样式，先选一种样式", "warn");
    return;
  }
  const fallback = `${pvStyleLabel(style)} ${new Date().toLocaleDateString("zh-CN")}`;
  const name = window.prompt("预设名称", fallback);
  if (name === null) return;
  const presets = getPvPresets();
  presets.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim().slice(0, 32) || fallback,
    style,
    params: pvParamsForStyle(style),
    createdAt: Date.now(),
  });
  savePvPresets(presets);
  renderPvPresetList();
  tip("预设已保存", "ok");
});

$pvPresetExport?.addEventListener("click", () => {
  const presets = getPvPresets();
  if (!presets.length) {
    tip("还没有可导出的预设", "warn");
    return;
  }
  const blob = new Blob(
    [JSON.stringify({ app: "ML Player", version: 1, presets }, null, 2)],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "ml-player-visual-presets.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$pvPresetImport?.addEventListener("click", () => $pvPresetFile?.click());

$pvPresetFile?.addEventListener("change", async () => {
  const file = $pvPresetFile.files?.[0];
  $pvPresetFile.value = "";
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    const incoming = Array.isArray(raw) ? raw : raw?.presets;
    if (!Array.isArray(incoming)) throw new Error("invalid");
    const presets = getPvPresets();
    let added = 0;
    for (const item of incoming) {
      if (!item || !PV_PARAM_SCHEMA[item.style]) continue;
      const id =
        typeof item.id === "string" && item.id
          ? item.id
          : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      if (presets.some((preset) => preset.id === id)) continue;
      presets.unshift({
        id,
        name: String(item.name || "导入预设").slice(0, 32),
        style: item.style,
        params: { ...item.params },
        createdAt: Number(item.createdAt) || Date.now(),
      });
      added += 1;
    }
    savePvPresets(presets);
    renderPvPresetList();
    tip(added ? `已导入 ${added} 个预设` : "没有可导入的新预设", added ? "ok" : "warn");
  } catch {
    tip("预设文件格式不正确", "warn");
  }
});

$pvPresetList?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-pv-action]");
  if (!btn) return;
  const presets = getPvPresets();
  if (btn.dataset.pvAction === "apply") {
    const preset = presets.find((item) => item.id === btn.dataset.pvId);
    if (preset) {
      applyPvPreset(preset);
      tip(`已应用预设：${preset.name}`, "ok");
    }
  } else if (btn.dataset.pvAction === "delete") {
    savePvPresets(presets.filter((item) => item.id !== btn.dataset.pvId));
    renderPvPresetList();
  }
});

function pvStarOn() {
  return localStorage.getItem(PV_STAR_KEY) !== "0";
}

function pvBeatFxOn() {
  return localStorage.getItem(PV_BEAT_KEY) !== "0";
}

// PV 模式是独立的可视化开关，与全屏无关，会记住上次状态
function pvModeOn() {
  return localStorage.getItem(PV_ON_KEY) === "1";
}

function applyPvMode() {
  const on = pvModeOn();
  document.body.classList.toggle("pv-mode", on);
  $pvBtn?.classList.toggle("is-on", on);
  syncPvRunning();
  syncAiPvRunning();
  decorLayer.sync();
}

// 节拍回调：脉冲变量驱动歌词缩放，类名触发震屏
function onPvBeat({ intensity }) {
  const root = document.documentElement;
  root.style.setProperty("--beat-pulse", String(intensity || 0));
  document.body.classList.remove("pv-beat-shake");
  // 强制重排以便重复触发动画
  void document.body.offsetWidth;
  document.body.classList.add("pv-beat-shake");
  clearTimeout(pvShakeTimer);
  pvShakeTimer = setTimeout(() => {
    document.body.classList.remove("pv-beat-shake");
    root.style.setProperty("--beat-pulse", "0");
  }, 300);
}

// 当前歌词行在 PV 画布坐标系中的矩形
// 最近一次的歌词行矩形：riser 换行时旧行会带位移淡出，此时沿用上一帧矩形，
// 避免装饰长条跟着退场动画来回跑
let aiPvRectCache = null;
// 当前行的 DOM 标识：同一行内的字块更新不重复改装饰目标
let aiPvRectKeyEl = null;

// 按最终布局计算整行文字带，忽略逐字入场/上浮的 transform，保证矩形稳定
function lyricBandRect(words, baseEl, c, centered) {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const el of words) {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h) continue;
    // scatter 的字块以 left/top 为中心点，riser 的是流式左边缘
    const x = el.offsetLeft - (centered ? w / 2 : 0);
    const y = el.offsetTop - (centered ? h / 2 : 0);
    if (x < x1) x1 = x;
    if (y < y1) y1 = y;
    if (x + w > x2) x2 = x + w;
    if (y + h > y2) y2 = y + h;
  }
  if (!isFinite(x1) || x2 <= x1) return null;
  const br = baseEl.getBoundingClientRect();
  return {
    x: br.left - c.left + x1,
    y: br.top - c.top + y1,
    w: x2 - x1,
    h: y2 - y1,
  };
}

function getActiveLyricRect() {
  if (!$pvCanvas) return null;
  const c = $pvCanvas.getBoundingClientRect();
  // scatter 用当前（未退场）的整行舞台，避免逐字 active 矩形让装饰高频抖动
  const scStages = $lyricLines?.querySelectorAll(".sc-stage:not(.sc-out)");
  const scStage = scStages && scStages.length ? scStages[scStages.length - 1] : null;
  // shuttle 整行带 3D 变换，直接取包围盒
  const shLine = $lyricLines?.querySelector(".sh-line");
  // riser 优先取没有退场动画的行
  const rsLines = Array.from($lyricLines?.querySelectorAll(".rs-line") || []);
  const rsLine = rsLines.find((el) => !(el.getAnimations && el.getAnimations().length)) || null;
  const active =
    $lyricLines?.querySelector(".cv-line.cv-active") ||
    $lyricLines?.querySelector(".ly.active") ||
    $lyricLines?.querySelector(".lyric-line.active") ||
    // FlowLyric 模式（默认）只在歌词页里渲染 .fl-line
    $lyricPage?.querySelector(".fl-line.fl-active") ||
    rsLine ||
    scStage ||
    $lyricLines?.querySelector(".sc-word.sc-active") ||
    shLine ||
    $lyricLines?.querySelector(".wv-line.is-current") ||
    $lyricLines?.querySelector(".ly");
  if (!active) {
    // riser 换行的空档期沿用上一帧，别让行级装饰跳回默认位置
    return curVisMode === "riser" ? aiPvRectCache : null;
  }
  let rect = null;
  if (active === rsLine) {
    const words = active.querySelectorAll(".rs-word");
    rect = words.length ? lyricBandRect(words, words[0].offsetParent || active, c, false) : null;
  } else if (active === scStage) {
    // 当前行所有字块的最终布局带（不跟着飞入动画抖动）
    const words = active.querySelectorAll(".sc-word");
    rect = words.length ? lyricBandRect(words, active, c, true) : null;
  }
  if (!rect) {
    const r = active.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    rect = {
      x: Math.max(0, r.left - c.left),
      y: Math.max(0, r.top - c.top),
      w: Math.min(r.width, c.width),
      h: Math.min(r.height, c.height),
    };
  }
  // riser / scatter 以「行」为单位更新装饰目标，行内的字块变化不改目标
  aiPvRectKeyEl =
    active === rsLine
      ? rsLine
      : active === scStage
        ? scStage
        : active === shLine
          ? shLine
          : null;
  aiPvRectCache = rect;
  return rect;
}

// 行级长条的跟随目标：riser / scatter 跟当前正在唱的词块。
// 用布局位置（offset / left%）而不是 getBoundingClientRect，避免飞入、上浮动画让长条抖
function getActiveBarRect() {
  if (curVisMode !== "riser" && curVisMode !== "scatter" && curVisMode !== "shuttle") return null;
  if (!$pvCanvas) return null;
  const c = $pvCanvas.getBoundingClientRect();
  if (curVisMode === "shuttle") {
    const el = $lyricLines?.querySelector(".sh-word.sh-active");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height };
  }
  if (curVisMode === "scatter") {
    const stages = $lyricLines?.querySelectorAll(".sc-stage:not(.sc-out)");
    const stage = stages && stages.length ? stages[stages.length - 1] : null;
    const el = stage?.querySelector(".sc-word.sc-active");
    if (!stage || !el) return null;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h) return null;
    const sr = stage.getBoundingClientRect();
    const lx = ((parseFloat(el.style.left) || 0) / 100) * stage.clientWidth;
    const ly = ((parseFloat(el.style.top) || 0) / 100) * stage.clientHeight;
    return { x: sr.left - c.left + lx - w / 2, y: sr.top - c.top + ly - h / 2, w, h };
  }
  const el = $lyricLines?.querySelector(".rs-word.rs-active");
  if (!el) return null;
  const base = el.offsetParent || el.parentElement;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (!base || !w || !h) return null;
  const br = base.getBoundingClientRect();
  return {
    x: br.left - c.left + el.offsetLeft,
    y: br.top - c.top + el.offsetTop,
    w,
    h,
  };
}

function syncPvRunning() {
  if (!pvEngine) return;
  const open = $lyricPage && $lyricPage.classList.contains("open");
  // 只有歌词页打开且 PV 模式开启时才渲染，避免主界面空转
  const wanted =
    !document.hidden &&
    open &&
    (IS_PV_WALL || pvModeOn()) &&
    (getPvStyle() !== "off" || pvStarOn());
  if (wanted) pvEngine.start();
  else pvEngine.pause();
}

function applyPvSettings() {
  if (!pvEngine) return;
  pvEngine.setParams(getPvParams());
  pvEngine.setStyle(getPvStyle());
  pvEngine.setStarfield(pvStarOn());
  pvEngine.setBeatFx(pvBeatFxOn(), onPvBeat);
  decorLayer.sync();
  syncPvRunning();
}

if (pvEngine) {
  applyPvSettings();
}

const VINYL_STICKERS_KEY = "mlbox:vinyl_stickers";
const VINYL_STICKER_LIMIT = 8;
const VINYL_STICKER_MAX_TOTAL = 4.6 * 1024 * 1024;
const $vinylStickerSection = document.getElementById("vinyl-sticker-section");
const $vinylStickerList = document.getElementById("vinyl-sticker-list");
const $vinylStickerPick = document.getElementById("vinyl-sticker-pick");
const $vinylStickerClear = document.getElementById("vinyl-sticker-clear");
const $vinylStickerFile = document.getElementById("vinyl-sticker-file");

function readVinylStickerStore() {
  try {
    const list = JSON.parse(localStorage.getItem(VINYL_STICKERS_KEY) || "[]");
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && typeof item.src === "string" && item.src)
      .slice(0, VINYL_STICKER_LIMIT);
  } catch (e) {
    return [];
  }
}

let vinylStickerItems = readVinylStickerStore();

function vinylStickerFileToDataUrl(file) {
  return new Promise((resolve) => {
    const isGif = /gif/i.test(file.type || "") || /\.gif$/i.test(file.name || "");
    if (isGif && file.size > 2.8 * 1024 * 1024) {
      tip("GIF 太大（超过 2.8MB），先压缩再选", "warn");
      resolve("");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      if (!raw) return resolve("");
      if (isGif) {
        resolve(raw);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const maxSide = 512;
          const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
          const cw = Math.max(1, Math.round(img.width * ratio));
          const ch = Math.max(1, Math.round(img.height * ratio));
          const canvas = document.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, cw, ch);
          resolve(canvas.toDataURL("image/webp", 0.86));
        } catch (e) {
          resolve(raw);
        }
      };
      img.onerror = () => resolve(raw);
      img.src = raw;
    };
    reader.onerror = () => resolve("");
    reader.readAsDataURL(file);
  });
}

function vinylStickerTotalSize(items = vinylStickerItems) {
  return items.reduce((sum, item) => sum + (item.src?.length || 0), 0);
}

function syncVinylStickersToEngine() {
  pvEngine?.setVinylStickers?.(vinylStickerItems);
}

function renderVinylStickerList() {
  if (!$vinylStickerList) return;
  $vinylStickerList.innerHTML = "";
  if (!vinylStickerItems.length) {
    $vinylStickerList.style.display = "none";
    return;
  }
  $vinylStickerList.style.display = "flex";
  for (const item of vinylStickerItems) {
    const box = document.createElement("div");
    box.className = "vinyl-sticker-item";
    const img = document.createElement("img");
    img.src = item.src;
    img.alt = item.name || "唱片贴图";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "vinyl-sticker-remove";
    remove.textContent = "×";
    remove.title = "移除这张贴图";
    remove.addEventListener("click", () => {
      vinylStickerItems = vinylStickerItems.filter((it) => it.id !== item.id);
      saveVinylStickers();
    });
    box.append(img, remove);
    $vinylStickerList.appendChild(box);
  }
}

function syncVinylStickerUI() {
  const show = getPvStyle() === "vinyl";
  if ($vinylStickerSection) $vinylStickerSection.style.display = show ? "" : "none";
  renderVinylStickerList();
  syncVinylStickersToEngine();
}

function saveVinylStickers() {
  try {
    localStorage.setItem(VINYL_STICKERS_KEY, JSON.stringify(vinylStickerItems));
  } catch (e) {
    tip("贴图太大，本地存储失败；换小一点的图片或 GIF 试试", "warn");
    vinylStickerItems = readVinylStickerStore();
  }
  syncVinylStickerUI();
}

async function addVinylStickerFiles(files) {
  const room = VINYL_STICKER_LIMIT - vinylStickerItems.length;
  const list = Array.from(files || []).slice(0, Math.max(0, room));
  if (!list.length) {
    tip(`最多添加 ${VINYL_STICKER_LIMIT} 张贴图`, "warn");
    return;
  }
  let changed = false;
  for (const file of list) {
    const src = await vinylStickerFileToDataUrl(file);
    if (!src) continue;
    if (vinylStickerTotalSize() + src.length > VINYL_STICKER_MAX_TOTAL) {
      tip("贴图总大小超过 4.6MB，先移除几张或压缩后再加", "warn");
      break;
    }
    vinylStickerItems.push({
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name || "贴图",
      src,
    });
    changed = true;
  }
  if (changed) saveVinylStickers();
  if ($vinylStickerFile) $vinylStickerFile.value = "";
}

syncVinylStickersToEngine();
if (!IS_FLOAT_WINDOW) {
  $vinylStickerPick?.addEventListener("click", () => $vinylStickerFile?.click());
  $vinylStickerFile?.addEventListener("change", () => {
    addVinylStickerFiles($vinylStickerFile.files);
  });
  $vinylStickerClear?.addEventListener("click", () => {
    vinylStickerItems = [];
    saveVinylStickers();
  });
  syncVinylStickerUI();
}

// 设置项绑定
if (!IS_FLOAT_WINDOW) {
  $pvStyleSelect?.addEventListener("change", () => {
    localStorage.setItem(PV_STYLE_KEY, $pvStyleSelect.value);
    // 黑胶唱片是独占样式：选中即打开可视化，其他可视化同时让位
    if ($pvStyleSelect.value === "vinyl" && !pvModeOn()) {
      localStorage.setItem(PV_ON_KEY, "1");
      pvAutoByVisStyle = false;
      applyPvMode();
    }
    applyPvSettings();
    syncVinylStickerUI();
    // 样式换了，个性化面板跟着换成对应样式的参数
    syncPvPersonalPanel();
  });
  $pvStarCheck?.addEventListener("change", () => {
    localStorage.setItem(PV_STAR_KEY, $pvStarCheck.checked ? "1" : "0");
    applyPvSettings();
  });
  $pvBeatCheck?.addEventListener("change", () => {
    localStorage.setItem(PV_BEAT_KEY, $pvBeatCheck.checked ? "1" : "0");
    applyPvSettings();
  });
  // PV 可视化开关：只切换可视化，不进入全屏
  $pvBtn?.addEventListener("click", () => {
    const willOn = !pvModeOn();
    localStorage.setItem(PV_ON_KEY, willOn ? "1" : "0");
    if (!willOn) pvAutoByVisStyle = false;
    // 用户手动开关 PV 时尊重当前选择，生成结束不覆盖
    if (aiPvScatterPreview) aiPvScatterPreview.pvOn = willOn;
    // 退出可视化只关闭 PV，riser / scatter 样式保持不动
    applyPvMode();
    if (willOn && getPvStyle() === "off") {
      tip("可在设置 → 歌词中配置 PV 样式", "ok");
    }
  });

  const DECOR_KEYS = ["jelly", "galaxy", "ripple", "monster", "garden"];
  const DECOR_MODE_KEY = "mlbox:vis_decor_mode";
  const $decorSelect = document.getElementById("decor-style-select");

  function decorModeOf() {
    const v = localStorage.getItem(DECOR_MODE_KEY) || "off";
    return v === "all" || DECOR_KEYS.includes(v) ? v : "off";
  }

  function applyDecorMode(mode) {
    for (const key of DECOR_KEYS) {
      decorLayer.setEnabled(key, mode === "all" || key === mode);
    }
  }

  if ($decorSelect) {
    $decorSelect.value = decorModeOf();
    applyDecorMode(decorModeOf());
    $decorSelect.addEventListener("change", () => {
      const mode = $decorSelect.value;
      localStorage.setItem(DECOR_MODE_KEY, mode);
      applyDecorMode(mode);
      syncDecorPersonalPanel();
    });
  }

  // 自定义图片装饰：只影响图片一项，可与其他装饰同时开启
  const IMAGE_ON_KEY = "mlbox:decor_image_on";
  const $imgCheck = document.getElementById("decor-image-check");
  const $imgPick = document.getElementById("decor-image-pick");
  const $imgFile = document.getElementById("decor-image-file");
  const $imgThumb = document.getElementById("decor-image-thumb");
  const $imgMeta = document.getElementById("decor-image-meta");
  const $imgClear = document.getElementById("decor-image-clear");

  function syncImageUI() {
    const on = decorLayer.isEnabled("image");
    if ($imgCheck) $imgCheck.checked = on;
    const src = decorLayer.imageSrc();
    if ($imgThumb) {
      $imgThumb.style.backgroundImage = src ? `url("${src}")` : "none";
      $imgThumb.classList.toggle("empty", !src);
    }
    if ($imgMeta) {
      const size = decorLayer.imageSize();
      const bpm = decorLayer.bpm ? decorLayer.bpm() : 0;
      if (src && size.w) {
        const rhythm = bpm ? `BPM ${bpm} 对齐` : "自由呼吸";
        const gif =
          /^data:image\/gif/i.test(src) || /\.gif(\?|#|$)/i.test(src) ? " · 动图" : "";
        $imgMeta.textContent = `${size.w}×${size.h}${gif} · 等比缩放 · ${rhythm} · ${on ? "已开启" : "已关闭"}`;
      } else {
        $imgMeta.textContent = src
          ? decorLayer.imageFailed()
            ? "图片加载失败"
            : "图片加载中…"
          : "未选择图片";
      }
    }
    if ($imgClear) $imgClear.disabled = !src;
    if ($imgPick) $imgPick.disabled = false;
  }

  // 上传的图先缩到长边 512，避免 localStorage 超限，也让绘制更省
  function shrinkToDataUrl(file, cb) {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 512;
        const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
        const cw = Math.max(1, Math.round(img.width * ratio));
        const ch = Math.max(1, Math.round(img.height * ratio));
        const off = document.createElement("canvas");
        off.width = cw;
        off.height = ch;
        off.getContext("2d").drawImage(img, 0, 0, cw, ch);
        let out = "";
        try {
          out = off.toDataURL("image/png");
        } catch (e) {
          out = "";
        }
        cb(out);
      };
      img.onerror = () => cb("");
      img.src = String(reader.result || "");
    };
    reader.onerror = () => cb("");
    reader.readAsDataURL(file);
  }

  // 动图(GIF)不能进 canvas 压成静态图,直接保留原始 dataURL;静态图照旧缩到 512
  function isAnimatedImageFile(file) {
    return /gif/i.test(file.type || "") || /\.gif$/i.test(file.name || "");
  }

  function readDirectDataUrl(file, cb) {
    const reader = new FileReader();
    reader.onload = () => cb(String(reader.result || ""));
    reader.onerror = () => cb("");
    reader.readAsDataURL(file);
  }

  function loadDecorImageFile(file, cb) {
    if (isAnimatedImageFile(file)) {
      if (file.size > 2.8 * 1024 * 1024) {
        tip("GIF 太大(超过 2.8MB),先压缩再选", "warn");
        return;
      }
      readDirectDataUrl(file, cb);
      return;
    }
    shrinkToDataUrl(file, cb);
  }

  $imgCheck?.addEventListener("change", () => {
    decorLayer.setImageEnabled($imgCheck.checked);
    localStorage.setItem(IMAGE_ON_KEY, $imgCheck.checked ? "1" : "0");
    syncDecorPersonalPanel();
    syncImageUI();
  });

  $imgPick?.addEventListener("click", () => $imgFile?.click());

  $imgFile?.addEventListener("change", () => {
    const file = $imgFile.files && $imgFile.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      tip("请选择图片文件", "warn");
      return;
    }
    loadDecorImageFile(file, (dataUrl) => {
      if (!dataUrl) {
        tip("图片读取失败", "warn");
        return;
      }
      if (!decorLayer.setImage(dataUrl)) {
        tip("图片太大,本地存储失败;换小一点的 GIF 试试", "warn");
        return;
      }
      if (!decorLayer.isEnabled("image")) {
        decorLayer.setImageEnabled(true);
        localStorage.setItem(IMAGE_ON_KEY, "1");
      }
      $imgFile.value = "";
      syncDecorPersonalPanel();
      syncImageUI();
    });
  });

  $imgClear?.addEventListener("click", () => {
    decorLayer.setImage("");
    syncDecorPersonalPanel();
    syncImageUI();
  });

  syncImageUI();
  // BPM 是播放中逐步估出来的，定期刷新一行状态即可
  setInterval(() => {
    if (document.hidden) return;
    if (decorLayer.isEnabled("image") && decorLayer.imageSrc() && $imgMeta) {
      syncImageUI();
    }
  }, 2500);

  // 自定义图片粒子：独立开关 + 独立的贴图，可与图片装饰同时开
  const PARTICLE_ON_KEY = "mlbox:decor_particle_on";
  const $partCheck = document.getElementById("decor-particle-check");
  const $partPick = document.getElementById("decor-particle-pick");
  const $partFile = document.getElementById("decor-particle-file");
  const $partThumb = document.getElementById("decor-particle-thumb");
  const $partMeta = document.getElementById("decor-particle-meta");
  const $partClear = document.getElementById("decor-particle-clear");

  function syncParticleUI() {
    const on = decorLayer.isEnabled("particles");
    if ($partCheck) $partCheck.checked = on;
    const src = decorLayer.particleImageSrc();
    if ($partThumb) {
      $partThumb.style.backgroundImage = src ? `url("${src}")` : "none";
      $partThumb.classList.toggle("empty", !src);
    }
    if ($partMeta) {
      const size = decorLayer.particleImageSize();
      if (src && size.w) {
        const gif = /^data:image\/gif/i.test(src) ? " · 动图" : "";
        $partMeta.textContent = `${size.w}×${size.h}${gif} · 图片粒子 · ${on ? "已开启" : "已关闭"}`;
      } else {
        $partMeta.textContent = src
          ? decorLayer.particleImageFailed()
            ? "图片加载失败"
            : "图片加载中…"
          : "未选择图片(使用主题色光点)";
      }
    }
    if ($partClear) $partClear.disabled = !src;
  }

  $partCheck?.addEventListener("change", () => {
    decorLayer.setParticlesEnabled($partCheck.checked);
    localStorage.setItem(PARTICLE_ON_KEY, $partCheck.checked ? "1" : "0");
    syncDecorPersonalPanel();
    syncParticleUI();
  });

  $partPick?.addEventListener("click", () => $partFile?.click());

  $partFile?.addEventListener("change", () => {
    const file = $partFile.files && $partFile.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      tip("请选择图片文件", "warn");
      return;
    }
    loadDecorImageFile(file, (dataUrl) => {
      if (!dataUrl) {
        tip("图片读取失败", "warn");
        return;
      }
      if (!decorLayer.setParticleImage(dataUrl)) {
        tip("图片太大,本地存储失败;换小一点的 GIF 试试", "warn");
        return;
      }
      if (!decorLayer.isEnabled("particles")) {
        decorLayer.setParticlesEnabled(true);
        localStorage.setItem(PARTICLE_ON_KEY, "1");
      }
      $partFile.value = "";
      syncDecorPersonalPanel();
      syncParticleUI();
    });
  });

  $partClear?.addEventListener("click", () => {
    decorLayer.setParticleImage("");
    syncDecorPersonalPanel();
    syncParticleUI();
  });

  syncParticleUI();

  window.addEventListener("mlbox:decor-image-load", () => {
    syncImageUI();
    syncParticleUI();
    syncDecorPersonalPanel();
  });

  window.addEventListener("mlbox:decor-image-error", (e) => {
    const kind = e?.detail?.kind === "particle" ? "particle" : "image";
    const src = kind === "particle" ? decorLayer.particleImageSrc() : decorLayer.imageSrc();
    syncImageUI();
    syncParticleUI();
    tip(/^https?:/i.test(src) ? "图片加载失败,确认链接能直连" : "图片读取失败,换一张试试", "warn");
  });

  applyPvMode();
}

function syncPvSettingsUI() {
  if ($pvStyleSelect) $pvStyleSelect.value = getPvStyle();
  if ($pvStarCheck) $pvStarCheck.checked = pvStarOn();
  if ($pvBeatCheck) $pvBeatCheck.checked = pvBeatFxOn();
}

syncPvSettingsUI();

// ===== AI 动态歌词 PV（云端 JSON → 装饰/粒子 + 歌词文字动效） =====
const $pvAiCanvas = document.getElementById("pv-ai-canvas");
const $aiPvEnabled = document.getElementById("ai-pv-enabled");
const $aiPvStatus = document.getElementById("ai-pv-status");

aiPvLayer = $pvAiCanvas ? new AiPvLayer($pvAiCanvas, { maxDpr: IS_PV_WALL ? 1 : 1.5 }) : null;
aiPvLayer?.setLyricRoot($lyricPage);

// 只有 DOM 歌词样式能套用文字动效；Canvas 歌词由各自可视化绘制
// flow / off / riser / scatter 都是 DOM 歌词，可叠加 AI 装饰与文字主题
const DOM_LYRIC_MODES = new Set(["off", "flow", "riser", "scatter", "shuttle", "weave"]);

function aiPvEnabledOn() {
  // AI 样式功能下线期间，无论用户开关如何都不启用
  if (!AI_STYLE_ENABLED) return false;
  return localStorage.getItem(PV_AI_ON_KEY) !== "0";
}

function readCssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function readAiPvPalette() {
  // AI 主题自带色板时优先用它；旧缓存没有色板才回落到封面派生色
  if (pvAiConfig && pvAiConfig.palette) return { ...pvAiConfig.palette };
  return {
    primary: readCssVar("--blob-1", "#a78bfa"),
    secondary: readCssVar("--blob-2", "#7dd3fc"),
    accent: readCssVar("--blob-3", "#ffd166"),
    ambient: readCssVar("--blob-4", "#9aa4c0"),
  };
}

// 设备能力粗判：只允许把 AI 给出的性能档下调，不允许上调
function applyAiPvDeviceGrade(cfg) {
  if (!cfg || !cfg.performance) return cfg;
  const rank = { low: 0, medium: 1, high: 2 };
  const reduceMotion = !!(
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 8;
  let device = "high";
  if (reduceMotion || cores <= 4 || mem <= 4 || IS_PV_WALL) device = "medium";
  if (reduceMotion || cores <= 2 || mem <= 2) device = "low";
  if (rank[device] < rank[cfg.performance.grade]) cfg.performance.grade = device;
  return cfg;
}

function pvAiCacheKey() {
  const song = state.playlist[state.index];
  return song ? songKey(song) : "";
}

function writePvAiCache(key, cfg) {
  if (!key) return;
  const map = readJSON(PV_AI_CONFIGS_KEY, {}) || {};
  map[key] = { c: cfg, t: Date.now() };
  const entries = Object.entries(map)
    .sort((a, b) => (b[1]?.t || 0) - (a[1]?.t || 0))
    .slice(0, 40);
  try {
    localStorage.setItem(PV_AI_CONFIGS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (e) {
    // 缓存写满不影响本次渲染
  }
}

function syncAiPvStatus() {
  if (!$aiPvStatus) return;
  if (!AI_STYLE_ENABLED) {
    $aiPvStatus.textContent = "AI 动态歌词暂未上线,敬请期待";
    return;
  }
  const dom = DOM_LYRIC_MODES.has(curVisMode);
  if (pvAiBusy) $aiPvStatus.textContent = "AI 正在生成…";
  else if (pvAiConfig) {
    const name = pvAiConfig.meta.styleName || "AI 动态歌词";
    $aiPvStatus.textContent = dom
      ? `已应用：${name}`
      : `已生成：${name} · 当前歌词样式不支持 AI 主题`;
  } else $aiPvStatus.textContent = "等待播放";
}

function syncAiPvRunning() {
  if (!pvAiReady || !aiPvLayer) return;
  const open = !!$lyricPage && $lyricPage.classList.contains("open");
  // Canvas 歌词模式已有自己的整屏场景，AI 装饰层只在 DOM 歌词模式下叠加
  const dom = DOM_LYRIC_MODES.has(curVisMode);
  const wanted = !document.hidden && open && dom && aiPvEnabledOn() && !!pvAiConfig;
  if (wanted) {
    aiPvLayer.setPalette(readAiPvPalette());
    aiPvLayer.start();
    $pvAiCanvas?.classList.add("is-live");
    if (!syncAiPvRunning._logged) {
      syncAiPvRunning._logged = true;
      console.log("[AI PV] 图层启动", {
        mode: curVisMode,
        canvas: $pvAiCanvas ? `${$pvAiCanvas.width}x${$pvAiCanvas.height}` : "none",
        decors: pvAiConfig.decors?.length || 0,
        emitters: pvAiConfig.emitters?.length || 0,
      });
    }
  } else {
    aiPvLayer.pause();
    $pvAiCanvas?.classList.remove("is-live");
    syncAiPvRunning._logged = false;
  }
}

// DOM 歌词模式才写文字样式；切换可视化时重新计算
function syncAiPvTextMode() {
  if (!pvAiReady) return;
  const dom = DOM_LYRIC_MODES.has(curVisMode);
  applyPvAiTextStyle($lyricPage, dom && aiPvEnabledOn() ? pvAiConfig : null, dom ? readAiPvPalette() : null);
  syncVisAiStyle();
  syncAiPvRunning();
  syncAiPvStatus();
}

// DOM 歌词主题：flow 交给 FlowLyric，riser / scatter 各自做词级层级与关键词配色
function syncVisAiStyle() {
  const on = !!pvAiConfig && DOM_LYRIC_MODES.has(curVisMode) && aiPvEnabledOn();
  const style = on
    ? { wordColors: pvAiConfig.wordColors, palette: pvAiConfig.palette }
    : null;
  flowPage?.setAiStyle(
    on && curVisMode === "flow"
      ? {
          lyric: pvAiConfig.lyric,
          spring: pvAiConfig.springSetting,
          blocks: pvAiConfig.wordBlocks,
          wordColors: pvAiConfig.wordColors,
        }
      : null,
  );
  visRiser?.setAiStyle(curVisMode === "riser" ? style : null);
  visScatter?.setAiStyle(curVisMode === "scatter" ? style : null);
  visShuttle?.setAiStyle(curVisMode === "shuttle" ? style : null);
  visWeave?.setAiStyle(curVisMode === "weave" ? style : null);
}

function applyAiPvConfig(cfg) {
  pvAiConfig = cfg || null;
  // 词块（行时间轴/情绪/逐行动效）由前端生成，云端不再输出；旧缓存里的词块一并覆盖
  if (pvAiConfig) pvAiConfig.wordBlocks = buildAutoWordBlocks(allLyricLines, pvAiConfig);
  aiPvLayer?.setPalette(readAiPvPalette());
  aiPvLayer?.setConfig(pvAiConfig);
  syncAiPvTextMode();
  syncAiPvStatus();
}

function clearAiPvConfig() {
  pvAiConfig = null;
  aiPvLayer?.setPalette(readAiPvPalette());
  aiPvLayer?.setConfig(null);
  applyPvAiTextStyle($lyricPage, null);
  syncVisAiStyle();
  syncAiPvRunning();
  syncAiPvStatus();
}

function restoreAiPvForCurrentSong() {
  if (!pvAiReady || pvAiBusy) return;
  const key = pvAiCacheKey();
  if (!key) {
    clearAiPvConfig();
    return;
  }
  if (key === pvAiOwnerKey && pvAiConfig) {
    syncAiPvRunning();
    return;
  }
  pvAiOwnerKey = key;
  const map = readJSON(PV_AI_CONFIGS_KEY, {});
  const entry = map && map[key];
  const cfg = normalizePvConfig(entry && (entry.c || entry));
  if (cfg) applyAiPvConfig(cfg);
  else clearAiPvConfig();
}

// 歌词行切换时同步活跃矩形与词块覆盖
function syncAiPvLineFocus() {
  if (!pvAiReady || !aiPvLayer || !pvAiConfig) return;
  // flow 模式的文字样式与逐词动画由 FlowLyric 处理，这里不内联改它的 DOM
  const flow = curVisMode === "flow";
  const el = flow
    ? null
    : $lyricLines?.querySelector(".ly.active") ||
      $lyricLines?.querySelector(".lyric-line.active") ||
      $lyricLines?.querySelector(".rs-word.rs-active") ||
      $lyricLines?.querySelector(".sc-word.sc-active") ||
      $lyricLines?.querySelector(".sh-word.sh-active") ||
      null;
  aiPvLayer.setActiveRect(getActiveLyricRect(), aiPvRectKeyEl);
  aiPvLayer.setActiveBarRect(getActiveBarRect());
  aiPvLayer.setActiveLine({ el, active: curLine >= 0, posMs: lyricPositionMs() });
}

// 词级焦点：把正在唱的词 span 转成 AI Canvas 坐标，供 currentWord 装饰/粒子贴住
function syncAiPvWordFocus(el) {
  if (!pvAiReady || !aiPvLayer || !pvAiConfig) return;
  if (!el || !el.getBoundingClientRect) {
    aiPvLayer.setActiveWordRect(null);
    return;
  }
  const canvas = $lyricPage?.querySelector("#pv-ai-canvas");
  if (!canvas) return;
  const cr = canvas.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (cr.width < 2 || r.width < 1) {
    aiPvLayer.setActiveWordRect(null);
    return;
  }
  aiPvLayer.setActiveWordRect({
    x: r.left - cr.left,
    y: r.top - cr.top,
    w: r.width,
    h: r.height,
  });
}

async function generateAiPvConfig({ auto = false } = {}) {
  if (!AI_STYLE_ENABLED) {
    if (!auto) tip("AI 动态歌词功能正在重新设计，敬请期待", "err");
    return;
  }
  if (pvAiBusy) return;
  const aiCfg = getAiConfig();
  const song = state.playlist[state.index];
  if (!aiCfg.enabled) {
    if (auto) return;
    showAppModal({
      state: "warning",
      title: "AI 未启用",
      message: "请先在设置 → AI 中启用云端 AI，再生成动态歌词。",
    });
    return;
  }
  if (!song) {
    if (auto) return;
    showAppModal({
      state: "warning",
      title: "没有正在播放的歌曲",
      message: "请先播放一首歌并加载歌词。",
    });
    return;
  }
  if (!allLyricLines.length) {
    if (auto) return;
    showAppModal({
      state: "warning",
      title: "当前歌曲没有歌词",
      message: "AI 动态歌词需要歌词内容才能生成配置。",
    });
    return;
  }

  // 记录本次请求归属的歌曲，切歌后晚到的结果不能套到新歌上
  const reqKey = pvAiCacheKey();
  const reqTitle = song.name || "当前歌曲";

  // 生成期间不套用任何旧 AI 样式；歌词页可进，但只跑 scatter 垫场
  pvAiBusy = true;
  pvAiSerial += 1;
  const token = pvAiSerial;
  pvAiConfig = null;
  // 生成期间作废歌曲归属，避免歌词重渲染时把旧缓存又恢复回来
  pvAiOwnerKey = "";
  aiPvLayer?.setConfig(null);
  aiPvLayer?.setPalette(readAiPvPalette());
  applyPvAiTextStyle($lyricPage, null);
  syncVisAiStyle();
  syncAiPvRunning();
  syncAiPvStatus();

  showAppModal({
    state: "aiLoading",
    title: "AI 正在设计动态歌词",
    message: `正在分析《${song.name || "当前歌曲"}》的歌词意象、节拍与情绪…`,
    miniBusyText: "AI 正在生成动态歌词…",
    onTimeout: () => {
      if (token !== pvAiSerial) return;
      pvAiSerial += 1;
      pvAiBusy = false;
      endAiPvScatterPreview();
      syncAiPvStatus();
      finishAiPvJob();
    },
    onRetry: () => {
      pvAiBusy = false;
      generateAiPvConfig({ auto });
    },
  });

  try {
    const intensity = getVisIntensity();
    const input = buildPvAiInput({
      song,
      lines: allLyricLines,
      mood: currentMood,
      palette: [
        readCssVar("--blob-1", ""),
        readCssVar("--blob-2", ""),
        readCssVar("--blob-3", ""),
      ],
      userPreference: intensity >= 1.25 ? "energetic" : intensity <= 0.8 ? "calm" : "moderate",
    });
    const t0 = performance.now();
    const reply = await aiChat(
      [
        { role: "system", content: PV_AI_SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify(input) },
      ],
      { temperature: 0.7, maxTokens: /^glm-5/i.test(aiCfg.model || "") ? 32768 : 8000 },
    );
    if (token !== pvAiSerial) return;
    console.log(`[AI PV] 云端耗时 ${((performance.now() - t0) / 1000).toFixed(1)}s`);

    window.__pvAiLastRaw = reply;
    console.log("[AI PV] 请求输入：", input);
    console.log("[AI PV] AI 原始返回：\n" + reply);

    // 云端只给主题资产，本地再编排成完整渲染配置
    const assets = normalizeAiThemeAssets(parseAiJsonObject(reply));
    if (!assets) throw new Error("AI 返回的主题不合法");
    window.__pvAiLastAssets = assets;
    console.log("[AI PV] 主题资产：", assets);
    if (!input.isPureMusic && assets.wordColors.length < 3) {
      // 词色不足不阻断：本地会按歌词关键词补齐，至少保证颜色/字体/装饰生效
      console.warn(`[AI PV] 模型只给了 ${assets.wordColors.length} 个词色，本地补全`);
    }
    const cfg = composePvConfig(assets, {
      lines: allLyricLines,
      mood: currentMood,
      userPreference: intensity >= 1.25 ? "energetic" : intensity <= 0.8 ? "calm" : "moderate",
    });
    if (!cfg) throw new Error("主题编排失败");
    console.log("[AI PV] 本地编排后的配置：", cfg);
    applyAiPvDeviceGrade(cfg);

    pvAiBusy = false;
    // 生成完成：先退出 scatter 垫场，恢复用户原样式，再应用 AI 主题
    endAiPvScatterPreview();
    const stillCurrent = pvAiCacheKey() === reqKey;
    // 始终按请求归属的歌曲缓存：切歌后仍会保留这首歌的结果
    writePvAiCache(reqKey, cfg);
    localStorage.setItem(PV_AI_ON_KEY, "1");
    if ($aiPvEnabled) $aiPvEnabled.checked = true;

    if (stillCurrent) {
      applyAiPvConfig(cfg);
      pvAiOwnerKey = reqKey;
      syncAiPvRunning();
      setTimeout(syncAiPvLineFocus, 80);
    } else {
      console.log(`[AI PV] 《${reqTitle}》配置已缓存，切回该歌曲时自动应用`);
    }

    const summary = [
      cfg.meta.styleName ? `风格 ${cfg.meta.styleName}` : "",
      `词色 ${cfg.wordColors.length}`,
      `装饰 ${cfg.decors.length}`,
      `粒子 ${cfg.emitters.length}`,
      stillCurrent ? `词块 ${cfg.wordBlocks.length}` : "词块本地生成",
    ]
      .filter(Boolean)
      .join(" · ");
    console.log("[AI PV] 应用结果：", summary);

    // 已在歌词页：样式已经生效，弹窗/胶囊自动收起，不必等用户点播放
    const onLyricPage = !!$lyricPage && $lyricPage.classList.contains("open");
    showAppModal({
      state: "success",
      title: stillCurrent ? "AI 动态歌词已就绪" : `《${reqTitle}》已生成`,
      message: stillCurrent ? summary : `${summary}（切回该歌曲后自动应用）`,
      autoClose: 1400,
      miniDoneText: stillCurrent
        ? "AI 动态歌词已就绪 · 点击播放"
        : `《${reqTitle}》已生成 · 切回自动应用`,
      miniAction: onLyricPage ? null : openAiPvResultPage,
    });
    if (onLyricPage) setTimeout(hideAppModal, 1500);
    finishAiPvJob();
  } catch (e) {
    if (token !== pvAiSerial) return;
    pvAiBusy = false;
    endAiPvScatterPreview();
    syncAiPvStatus();
    console.warn("[AI PV] 生成失败：", e);
    showAppModal({
      state: "error",
      title: "AI 动态歌词生成失败",
      message: String(e?.message || e || "请检查 AI 配置与网络后重试。").slice(0, 140),
      onRetry: () => generateAiPvConfig({ auto }),
    });
    finishAiPvJob();
  }
}

// 生成期间切歌：等当前请求结束（结果仍会缓存），再为最新歌曲补一次
function finishAiPvJob() {
  if (!pvAiPending) return;
  pvAiPending = false;
  setTimeout(autoGenerateAiPv, 400);
}

// 小胶囊/“查看”点击：直接打开歌词页并播放，不依赖按钮点击链路
function openAiPvResultPage() {
  openLyricPageNow();
  const paused = biliMediaActive || qishuiMediaActive
    ? audio.paused
    : nativePlaying
      ? nativePaused
      : audio.paused;
  if (paused) {
    if (biliMediaActive || qishuiMediaActive) {
      resumePlayback().catch(() => {});
    } else if (nativePlaying) {
      resumePlayback().catch(() => {});
      updatePlayButton(true);
    } else if (audio.src) {
      audio.play().catch(() => {});
    }
  }
  setTimeout(() => {
    syncAiPvTextMode();
    syncAiPvLineFocus();
  }, 120);
}

// 播放即生成：有缓存直接套用，没有缓存才请求云端
function scheduleAiPvAuto() {
  if (!AI_STYLE_ENABLED) return;
  clearTimeout(aiPvAutoTimer);
  aiPvAutoTimer = setTimeout(autoGenerateAiPv, 800);
}

function autoGenerateAiPv() {
  if (IS_FLOAT_WINDOW || IS_PV_WALL) return;
  if (!pvAiReady) return;
  if (!aiPvEnabledOn()) return;
  if (!document.body.classList.contains("playing")) return;
  if (pvAiBusy) {
    // 正在为上一首生成，结束后再处理当前歌曲
    pvAiPending = true;
    return;
  }
  const song = state.playlist[state.index];
  if (!song) return;
  if (!allLyricLines.some((l) => (l.text || "").trim())) return;
  const key = pvAiCacheKey();
  const map = readJSON(PV_AI_CONFIGS_KEY, {}) || {};
  if (key && map[key]) {
    if (!pvAiConfig || pvAiOwnerKey !== key) restoreAiPvForCurrentSong();
    return;
  }
  if (!getAiConfig().enabled) return;
  generateAiPvConfig({ auto: true });
}

$aiPvEnabled?.addEventListener("change", () => {
  localStorage.setItem(PV_AI_ON_KEY, $aiPvEnabled.checked ? "1" : "0");
  syncAiPvTextMode();
  if (!$aiPvEnabled.checked) return;
  // 没有配置时开关看不出变化，明确告诉用户下一步
  if (!getAiConfig().enabled) {
    tip("请先在设置中配置 AI，才能生成动态歌词", "err");
    return;
  }
  scheduleAiPvAuto();
  if (!pvAiConfig && !document.body.classList.contains("playing")) {
    tip("播放歌曲后会自动生成 AI 动态歌词", "ok");
  }
});

if ($aiPvEnabled) {
  $aiPvEnabled.checked = aiPvEnabledOn();
  // AI 样式功能下线：入口保留但置灰不可触发
  $aiPvEnabled.disabled = !AI_STYLE_ENABLED;
  if (!AI_STYLE_ENABLED) $aiPvEnabled.closest(".setting-card")?.classList.add("is-soon");
}
pvAiReady = true;
syncAiPvStatus();
restoreAiPvForCurrentSong();

// 调试入口：在控制台执行 __pvAiApply(<配置 JSON 或对象>)，可直接用 tests/pv-ai-sample.json 验收效果
window.__pvAiApply = (raw) => {
  try {
    const data = typeof raw === "string" ? JSON.parse(raw) : raw;
    // 兼容两种输入：旧版完整配置（tests/pv-ai-sample.json）与新版 AI 主题资产
    const legacy =
      Array.isArray(data?.decors) ||
      (!!data?.springSetting && typeof data.springSetting === "object");
    const cfg = legacy
      ? normalizePvConfig(data)
      : composePvConfig(normalizeAiThemeAssets(data), {
          lines: allLyricLines,
          mood: currentMood,
          userPreference: getVisIntensity() >= 1.25 ? "energetic" : getVisIntensity() <= 0.8 ? "calm" : "moderate",
        });
    if (!cfg) throw new Error("配置不合法");
    applyAiPvDeviceGrade(cfg);
    applyAiPvConfig(cfg);
    pvAiOwnerKey = pvAiCacheKey();
    localStorage.setItem(PV_AI_ON_KEY, "1");
    if ($aiPvEnabled) $aiPvEnabled.checked = true;
    console.log("[AI PV] 测试配置已应用", {
      style: cfg.meta.styleName,
      wordColors: cfg.wordColors.length,
      decors: cfg.decors.length,
      emitters: cfg.emitters.length,
      blocks: cfg.wordBlocks.length,
    });
    return cfg;
  } catch (e) {
    console.warn("[AI PV] 测试配置应用失败：", e);
    return null;
  }
};

// ===== 设置页「可视个性化」内嵌面板 =====
const $pvPersonalToggle = document.getElementById("pv-personal-toggle");
const $pvPersonalPanel = document.getElementById("pv-personal-panel");
const $pvPersonalParams = document.getElementById("pv-personal-params");
const $pvPersonalCurrent = document.getElementById("pv-personal-current");

function formatPvParam(item, value) {
  const num = item.step >= 1 ? Math.round(value) : Number(value).toFixed(2);
  return num + (item.unit || "");
}

function setPvPersonalOpen(open) {
  $pvPersonalPanel?.classList.toggle("open", open);
  $pvPersonalToggle
    ?.querySelector(".toggle-enter")
    ?.classList.toggle("open", open);
  localStorage.setItem(PV_PERSONAL_OPEN_KEY, open ? "1" : "0");
}

// 按当前可视化样式生成对应的参数控件，样式之间互不影响
function syncPvPersonalPanel() {
  if (!$pvPersonalParams) return;
  renderPvPresetList();
  const style = getPvStyle();
  const styleInfo = PV_STYLES.find((s) => s.key === style);
  const schema = PV_PARAM_SCHEMA[style];
  if ($pvPersonalCurrent) {
    $pvPersonalCurrent.textContent = schema
      ? `当前样式：${styleInfo ? styleInfo.label : style}`
      : "当前样式：关闭";
  }
  if (!schema) {
    $pvPersonalParams.innerHTML =
      '<div class="pv-personal-empty">当前未开启可视化。请先在「歌词 → 音频可视化」选择一种样式，再回来调整参数。</div>';
    return;
  }
  const stored = getPvParams()[style] || {};
  $pvPersonalParams.innerHTML =
    schema
      .map((item) => {
        const value = stored[item.key] ?? item.def;
        return `
          <div class="setting-card" style="margin: 15px;">
            <div>
              <h3>${item.label}</h3>
              <p>${item.desc || ""}</p>
            </div>
            <div class="setting-controls">
              <input type="range" data-key="${item.key}" min="${item.min}" max="${item.max}" step="${item.step}" value="${value}" />
              <span class="setting-value" data-value-for="${item.key}">${formatPvParam(item, value)}</span>
            </div>
          </div>`;
      })
      .join("") +
    '<button class="ghost-btn pv-personal-reset" type="button">恢复默认</button>';

  $pvPersonalParams.querySelectorAll('input[type="range"]').forEach((input) => {
    input.addEventListener("input", () => {
      const key = input.dataset.key;
      const item = schema.find((it) => it.key === key);
      if (!item) return;
      const value = parseFloat(input.value);
      savePvParam(style, key, value);
      const label = $pvPersonalParams.querySelector(
        `[data-value-for="${key}"]`,
      );
      if (label) label.textContent = formatPvParam(item, value);
    });
  });
  $pvPersonalParams
    .querySelector(".pv-personal-reset")
    ?.addEventListener("click", () => resetPvParams(style));
}

$pvPersonalToggle?.addEventListener("click", () => {
  setPvPersonalOpen(!$pvPersonalPanel?.classList.contains("open"));
});

if (!IS_FLOAT_WINDOW) {
  setPvPersonalOpen(localStorage.getItem(PV_PERSONAL_OPEN_KEY) === "1");
}

syncPvPersonalPanel();

// ===== 歌词样式微调（Typewriter / Tunnel）=====
const LYRIC_VIS_PARAM_KEY = "mlbox:lyric_vis_params";

const LYRIC_VIS_PARAM_SCHEMA = {
  typewriter: [
    { key: "size", label: "字号倍率", desc: "整句字号缩放", min: 0.6, max: 1.8, step: 0.05, def: 1, unit: "×" },
    { key: "dim", label: "未唱亮度", desc: "尚未唱到的字的不透明度", min: 0.08, max: 0.7, step: 0.02, def: 0.3, unit: "" },
    { key: "caret", label: "光标宽度", desc: "末尾光标线条粗细", min: 1, max: 8, step: 0.5, def: 2, unit: "px" },
    { key: "blink", label: "光标闪烁间隔", desc: "数值越小闪得越快", min: 0.3, max: 3, step: 0.05, def: 1.05, unit: "s" },
    { key: "glow", label: "已唱辉光", desc: "敲出的字外侧光晕半径", min: 0, max: 24, step: 1, def: 8, unit: "px" },
  ],
  tunnel: [
    { key: "gap", label: "前后行距", desc: "相邻句在屏幕上的纵向间距", min: 40, max: 200, step: 2, def: 104, unit: "px" },
    { key: "depth", label: "纵深间隔", desc: "每远一句沿 Z 轴后退的距离", min: 80, max: 520, step: 10, def: 260, unit: "px" },
    { key: "blur", label: "虚化强度", desc: "后方句子的模糊半径", min: 0, max: 6, step: 0.1, def: 1.4, unit: "px" },
    { key: "scale", label: "透视收缩", desc: "每远一句的缩放衰减", min: 0, max: 0.16, step: 0.005, def: 0.045, unit: "" },
  ],
  accent: [
    { key: "punch", label: "重音倍率", desc: "当前字随能量横向拉开的幅度", min: 0.2, max: 2.4, step: 0.05, def: 1, unit: "×" },
    { key: "stroke", label: "加粗强度", desc: "当前字描边（模拟字重）的最大宽度", min: 0, max: 2, step: 0.05, def: 1, unit: "×" },
  ],
  ink: [
    { key: "bleed", label: "渗开幅度", desc: "未落定时字的放大比例", min: 0.1, max: 1.2, step: 0.05, def: 0.5, unit: "×" },
    { key: "soft", label: "晕染柔度", desc: "起始模糊半径倍率", min: 0.2, max: 2.5, step: 0.05, def: 1, unit: "×" },
    { key: "dim", label: "未唱亮度", desc: "还没唱到的字的底透明度", min: 0.04, max: 0.5, step: 0.02, def: 0.16, unit: "" },
  ],
  duo: [
    { key: "size", label: "主行字号", desc: "主词行的字号倍率", min: 0.7, max: 1.6, step: 0.05, def: 1, unit: "×" },
    { key: "sub", label: "副行亮度", desc: "翻译行的不透明度", min: 0.2, max: 1, step: 0.02, def: 0.6, unit: "" },
    { key: "gap", label: "行间距离", desc: "主副两行之间的间距", min: 0.1, max: 1.2, step: 0.02, def: 0.42, unit: "em" },
  ],
  card: [
    { key: "tilt", label: "侧卡倾角", desc: "前后两句话卡片的旋转角度", min: 0, max: 80, step: 1, def: 46, unit: "°" },
    { key: "offset", label: "侧卡距离", desc: "前后卡片离中心的横向距离", min: 0, max: 110, step: 1, def: 58, unit: "%" },
    { key: "scale", label: "侧卡缩放", desc: "前后卡片的缩放比例", min: 0.5, max: 1, step: 0.01, def: 0.86, unit: "×" },
    { key: "sub", label: "副行亮度", desc: "卡片里翻译行的不透明度", min: 0.2, max: 1, step: 0.02, def: 0.6, unit: "" },
  ],
};

function getLyricVisParams() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(LYRIC_VIS_PARAM_KEY) || "{}") || {};
  } catch (e) {
    stored = {};
  }
  const out = {};
  for (const mode of Object.keys(LYRIC_VIS_PARAM_SCHEMA)) {
    const group = stored[mode] || {};
    const bucket = {};
    for (const item of LYRIC_VIS_PARAM_SCHEMA[mode]) {
      const v = Number(group[item.key]);
      bucket[item.key] = isFinite(v) ? v : item.def;
    }
    out[mode] = bucket;
  }
  return out;
}

function saveLyricVisParam(mode, name, value) {
  const all = getLyricVisParams();
  if (!all[mode]) return;
  all[mode][name] = value;
  try {
    localStorage.setItem(LYRIC_VIS_PARAM_KEY, JSON.stringify(all));
  } catch (e) {}
  applyLyricVisParams(mode);
}

function resetLyricVisParams(mode) {
  const all = getLyricVisParams();
  if (!all[mode]) return;
  for (const item of LYRIC_VIS_PARAM_SCHEMA[mode]) all[mode][item.key] = item.def;
  try {
    localStorage.setItem(LYRIC_VIS_PARAM_KEY, JSON.stringify(all));
  } catch (e) {}
  applyLyricVisParams(mode);
  syncLyricVisPanel();
}

function activeLyricVis() {
  if (curVisMode === "typewriter") return visTypewriter;
  if (curVisMode === "tunnel") return visTunnel;
  if (curVisMode === "accent") return visAccent;
  if (curVisMode === "ink") return visInk;
  if (curVisMode === "duo") return visDuo;
  if (curVisMode === "card") return visCard;
  return null;
}

function applyLyricVisParams(mode) {
  const target = mode || curVisMode;
  if (!LYRIC_VIS_PARAM_SCHEMA[target]) return;
  const body = getLyricVisParams()[target];
  const inst = activeLyricVis();
  if (inst && inst.setParams) inst.setParams(body);
}

// ===== 通用参数面板渲染，装饰与歌词样式共用 =====
function renderParamPanel(host, groups, opts = {}) {
  if (!host) return;
  if (!groups.length) {
    host.innerHTML = `<div class="pv-personal-empty">${opts.empty || "暂无可调参数"}</div>`;
    return;
  }
  const showTitle = groups.length > 1 || !!opts.forceTitle;
  host.innerHTML = groups
    .map(
      (g) => `
      <div class="param-group" data-group="${g.key}">
        ${showTitle ? `<div class="param-group-title">${g.title}</div>` : ""}
        ${(g.items || [])
          .filter((item) => !item.hidden)
          .map((item) => {
            const value = g.values[item.key] ?? item.def;
            return `
            <div class="setting-card" style="margin: 15px;">
              <div>
                <h3>${item.label}</h3>
                <p>${item.desc || ""}</p>
              </div>
              <div class="setting-controls">
                <input type="range" data-group="${g.key}" data-key="${item.key}" min="${item.min}" max="${item.max}" step="${item.step}" value="${value}" />
                <span class="setting-value" data-value-for="${g.key}:${item.key}">${formatPvParam(item, value)}</span>
              </div>
            </div>`;
          })
          .join("")}
        ${
          opts.resettable
            ? `<button class="ghost-btn pv-personal-reset" type="button" data-reset="${g.key}">${g.title}恢复默认</button>`
            : ""
        }
      </div>`,
    )
    .join("");

  // 保存最新上下文，供一次性委托的事件回调读取（避免每次重建都重绑监听）
  host._ppCtx = { groups, opts };

  // 事件委托：host 本身不被销毁（只重建其 innerHTML），input / click 只绑一次
  if (!host._ppBound) {
    host._ppBound = true;
    host.addEventListener("input", (e) => {
      const input = e.target.closest('input[type="range"]');
      if (!input) return;
      const ctx = host._ppCtx;
      if (!ctx) return;
      const { groups, opts } = ctx;
      const group = input.dataset.group;
      const key = input.dataset.key;
      const def = groups.find((g) => g.key === group);
      const item = def && (def.items || []).find((it) => it.key === key);
      if (!item) return;
      const value = parseFloat(input.value);
      if (opts.onSave) opts.onSave(group, key, value);
      const label = host.querySelector(`[data-value-for="${group}:${key}"]`);
      if (label) label.textContent = formatPvParam(item, value);
    });
    host.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-reset]");
      if (!btn) return;
      const ctx = host._ppCtx;
      if (ctx?.opts?.onReset) ctx.opts.onReset(btn.dataset.reset);
    });
  }
}

// ===== 装饰微调面板 =====
const DECOR_PERSONAL_OPEN_KEY = "mlbox:decor_personal_open";
const DECOR_LABELS = {
  jelly: "水母",
  galaxy: "星尘",
  ripple: "涟漪",
  monster: "小怪兽",
  garden: "声波花",
  image: "自定义图片",
  particles: "图片粒子",
};

// 支持在窗口内拖动定位的装饰（星尘/涟漪是全屏程序化效果，没有单点位置）
const DECOR_DRAG_KEYS = new Set(["jelly", "garden", "monster", "image", "particles"]);

const $decorPersonalToggle = document.getElementById("decor-personal-toggle");
const $decorPersonalPanel = document.getElementById("decor-personal-panel");
const $decorPersonalParams = document.getElementById("decor-personal-params");
const $decorPersonalCurrent = document.getElementById("decor-personal-current");

function setDecorPersonalOpen(open) {
  $decorPersonalPanel?.classList.toggle("open", open);
  $decorPersonalToggle
    ?.querySelector(".toggle-enter")
    ?.classList.toggle("open", open);
  try {
    localStorage.setItem(DECOR_PERSONAL_OPEN_KEY, open ? "1" : "0");
  } catch (e) {}
}

function decorGroups() {
  const values = getDecorParams();
  const groups = [];
  for (const key of ["jelly", "galaxy", "ripple", "monster", "garden"]) {
    if (!decorLayer.isEnabled(key)) continue;
    if (!DECOR_PARAM_SCHEMA[key]) continue;
    groups.push({
      key,
      title: DECOR_LABELS[key],
      items: DECOR_PARAM_SCHEMA[key],
      values: values[key] || {},
    });
  }
  if (decorLayer.isEnabled("image") && decorLayer.imageSrc()) {
    groups.push({
      key: "image",
      title: DECOR_LABELS.image,
      items: DECOR_PARAM_SCHEMA.image,
      values: values.image || {},
    });
  }
  if (decorLayer.isEnabled("particles")) {
    groups.push({
      key: "particles",
      title: DECOR_LABELS.particles,
      items: DECOR_PARAM_SCHEMA.particles,
      values: values.particles || {},
    });
  }
  return groups;
}

function syncDecorPersonalPanel() {
  if (!$decorPersonalParams) return;
  const groups = decorGroups();
  if ($decorPersonalCurrent) {
    $decorPersonalCurrent.textContent = groups.length
      ? `已开启：${groups.map((g) => g.title).join("、")}`
      : "当前未开启装饰";
  }
  renderParamPanel($decorPersonalParams, groups, {
    empty: "当前没有开启任何装饰。请先在「歌词 → 歌词装饰」选择一种装饰，再回来调整参数。",
    resettable: true,
    forceTitle: true,
    onSave: (group, key, value) => saveDecorParam(group, key, value),
    onReset: (group) => resetDecorParams(group),
  });
  attachDecorPosRows(groups);
}

function decorPosOf(key) {
  const vals = getDecorParams()[key] || {};
  const schema = DECOR_PARAM_SCHEMA[key] || [];
  const def = (k) => {
    const it = schema.find((i) => i.key === k);
    return it ? it.def : 0.5;
  };
  return {
    x: Number.isFinite(vals.px) ? vals.px : def("px"),
    y: Number.isFinite(vals.py) ? vals.py : def("py"),
  };
}

function attachDecorPosRows(groups) {
  for (const g of groups) {
    if (!DECOR_DRAG_KEYS.has(g.key)) continue;
    const box = $decorPersonalParams?.querySelector(`.param-group[data-group="${g.key}"]`);
    if (!box) continue;
    const pos = decorPosOf(g.key);
    const row = document.createElement("div");
    row.className = "decor-pos-row";
    row.innerHTML = `<span class="decor-pos-text">窗口位置 ${Math.round(pos.x * 100)}% × ${Math.round(pos.y * 100)}%</span><button class="ghost-btn" type="button">拖动定位</button>`;
    row.querySelector("button").addEventListener("click", () => startDecorDrag(g.key));
    const reset = box.querySelector(".pv-personal-reset");
    box.insertBefore(row, reset || null);
  }
}

// 拖动定位：暂时关掉设置弹窗、打开歌词页，用控制点在窗口内摆放，保存后回到设置
function startDecorDrag(key) {
  const page = document.getElementById("lyric-page");
  if (!page || !DECOR_DRAG_KEYS.has(key)) return;
  const label = DECOR_LABELS[key] || key;
  const pos = decorPosOf(key);
  let x = pos.x;
  let y = pos.y;

  closeSettingsModal();
  openLyricPageNow();
  page.querySelector(".decor-drag-overlay")?.remove();

  const ov = document.createElement("div");
  ov.className = "decor-drag-overlay";
  ov.innerHTML = `
    <div class="decor-drag-hint">拖动控制点摆放「${label}」，也可以直接点空白处定位</div>
    <div class="decor-drag-handle"><span>${label}</span></div>
    <div class="decor-drag-bar">
      <button class="ghost-btn" type="button" data-cancel>取消</button>
      <button class="ghost-btn" type="button" data-save>保存位置</button>
    </div>`;
  page.appendChild(ov);

  const handle = ov.querySelector(".decor-drag-handle");
  const thumbSrc =
    key === "image"
      ? decorLayer.imageSrc()
      : key === "particles"
        ? decorLayer.particleImageSrc()
        : "";
  if (thumbSrc) handle.style.backgroundImage = `url("${thumbSrc}")`;

  const clamp = (v) => Math.min(0.98, Math.max(0.02, v));
  const place = () => {
    handle.style.left = `${(x * 100).toFixed(2)}%`;
    handle.style.top = `${(y * 100).toFixed(2)}%`;
  };
  const moveTo = (clientX, clientY) => {
    const r = page.getBoundingClientRect();
    if (!r.width || !r.height) return;
    x = clamp((clientX - r.left) / r.width);
    y = clamp((clientY - r.top) / r.height);
    place();
  };

  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (dragging) moveTo(e.clientX, e.clientY);
  });
  const release = () => {
    dragging = false;
  };
  handle.addEventListener("pointerup", release);
  handle.addEventListener("pointercancel", release);
  ov.addEventListener("pointerdown", (e) => {
    if (e.target === ov || e.target.classList.contains("decor-drag-hint")) {
      moveTo(e.clientX, e.clientY);
    }
  });

  const finish = (save) => {
    ov.remove();
    if (save) {
      saveDecorParam(key, "px", Number(x.toFixed(3)));
      saveDecorParam(key, "py", Number(y.toFixed(3)));
      tip(`「${label}」位置已保存`, "ok");
      syncDecorPersonalPanel();
    }
    setTimeout(() => openSettingsModal("lyrics"), 180);
  };

  ov.querySelector("[data-save]").addEventListener("click", () => finish(true));
  ov.querySelector("[data-cancel]").addEventListener("click", () => finish(false));
  place();
}

$decorPersonalToggle?.addEventListener("click", () => {
  setDecorPersonalOpen(!$decorPersonalPanel?.classList.contains("open"));
});

if (!IS_FLOAT_WINDOW) {
  setDecorPersonalOpen(localStorage.getItem(DECOR_PERSONAL_OPEN_KEY) === "1");
}

// ===== 歌词样式微调面板 =====
const LYRIC_VIS_OPEN_KEY = "mlbox:lyricvis_personal_open";
const $lyricVisToggle = document.getElementById("lyric-vis-personal-toggle");
const $lyricVisPanel = document.getElementById("lyric-vis-personal-panel");
const $lyricVisParams = document.getElementById("lyric-vis-personal-params");
const $lyricVisCurrent = document.getElementById("lyric-vis-personal-current");

function setLyricVisOpen(open) {
  $lyricVisPanel?.classList.toggle("open", open);
  $lyricVisToggle?.querySelector(".toggle-enter")?.classList.toggle("open", open);
  try {
    localStorage.setItem(LYRIC_VIS_OPEN_KEY, open ? "1" : "0");
  } catch (e) {}
}

function syncLyricVisPanel() {
  if (!$lyricVisParams) return;
  const schema = LYRIC_VIS_PARAM_SCHEMA[curVisMode];
  const modeInfo = VIS_MODES.find((m) => m.key === curVisMode);
  if ($lyricVisCurrent) {
    $lyricVisCurrent.textContent = schema
      ? `当前样式：${modeInfo ? modeInfo.label : curVisMode}`
      : "当前样式无微调项";
  }
  if (!schema) {
    $lyricVisParams.innerHTML =
      '<div class="pv-personal-empty">当前样式没有可调参数。请先在「歌词 → 歌词样式」切换到 Typewriter / Tunnel / Accent / Ink / Duo / Card。</div>';
    return;
  }
  renderParamPanel(
    $lyricVisParams,
    [
      {
        key: curVisMode,
        title: modeInfo ? modeInfo.label : curVisMode,
        items: schema,
        values: getLyricVisParams()[curVisMode] || {},
      },
    ],
    {
      resettable: true,
      onSave: (mode, key, value) => saveLyricVisParam(mode, key, value),
      onReset: (mode) => resetLyricVisParams(mode),
    },
  );
}

$lyricVisToggle?.addEventListener("click", () => {
  setLyricVisOpen(!$lyricVisPanel?.classList.contains("open"));
});

if (!IS_FLOAT_WINDOW) {
  setLyricVisOpen(localStorage.getItem(LYRIC_VIS_OPEN_KEY) === "1");
}

syncDecorPersonalPanel();
syncLyricVisPanel();

function syncVisStyleSelect() {
  if ($visStyleSelect) $visStyleSelect.value = curVisMode;
}

function syncLyricSettingsUI() {
  const offset = getLyricOffsetMs();
  if ($lyricOffsetRange) $lyricOffsetRange.value = offset;
  if ($lyricOffsetValue) {
    $lyricOffsetValue.textContent = (offset > 0 ? "+" : "") + offset + " ms";
  }
  const scale = getLyricScale();
  if ($lyricScaleRange) $lyricScaleRange.value = scale;
  if ($lyricScaleValue) $lyricScaleValue.textContent = scale.toFixed(2) + "×";
  const gap = getLrcGap();
  if ($lyricGapRange) $lyricGapRange.value = gap;
  if ($lyricGapValue) $lyricGapValue.textContent = gap + " px";
  if ($lyricAlignSelect) $lyricAlignSelect.value = getLrcAlign();
  const weight = getLrcWeight();
  if ($lyricWeightRange) $lyricWeightRange.value = weight;
  if ($lyricWeightValue) $lyricWeightValue.textContent = String(weight);
  if ($lyricFilterCheck) {
    $lyricFilterCheck.checked =
      localStorage.getItem(LYRIC_FILTER_ON_KEY) !== "0";
  }
  if ($lyricFilterInput) {
    $lyricFilterInput.value = localStorage.getItem(LYRIC_FILTER_KEY) || "";
  }
  const intensity = getVisIntensity();
  if ($visIntensityRange) $visIntensityRange.value = intensity;
  if ($visIntensityValue)
    $visIntensityValue.textContent = intensity.toFixed(2) + "×";
  if ($audioReactCheck) $audioReactCheck.checked = isAudioReactOn();
  if ($hwAccelCheck) $hwAccelCheck.checked = hwAccelOn();
  const gain = getAudioGain();
  if ($audioGainRange) {
    $audioGainRange.value = gain;
    $audioGainRange.disabled = !isAudioReactOn();
  }
  if ($audioGainValue) $audioGainValue.textContent = gain.toFixed(2) + "×";
  // 壁纸字号
  const wSize = parseInt(localStorage.getItem(WALL_LRC_SIZE_KEY));
  const wVal = isNaN(wSize) ? DEFAULT_WALL_LRC_SIZE : wSize;
  if ($wallLrcSizeRange) $wallLrcSizeRange.value = wVal;
  if ($wallLrcSizeValue) $wallLrcSizeValue.textContent = wVal + " px";
  syncThemeSettingsUI();
  syncPvSettingsUI();
}

function syncThemeSettingsUI() {
  if ($themeOnCheck) $themeOnCheck.checked = themeOn();
  if ($themeAutoCheck) $themeAutoCheck.checked = themeAuto();
  if ($themeFlowCheck) $themeFlowCheck.checked = themeFlow();
  renderThemePreview();
  renderThemePresets();
}

function setSettingsTab(tab) {
  $settingsNavItems.forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.tab === tab),
  );
  $settingsSections.forEach((sec) =>
    sec.classList.toggle("active", sec.dataset.tab === tab),
  );
  const active = Array.from($settingsNavItems).find(
    (btn) => btn.dataset.tab === tab,
  );
  if ($settingsPanelTitle && active) {
    $settingsPanelTitle.textContent = t(active.textContent.trim());
  }
  const body = $modalSettings?.querySelector(".settings-body");
  if (body) body.scrollTop = 0;
  if (tab === "personal") syncPvPersonalPanel();
  if (tab === "lyrics") {
    syncLyricVisPanel();
    syncDecorPersonalPanel();
  }
  if (tab === "plugins") {
    refreshPluginList();
    refreshWallThemes({ announceErrors: false }).catch(() => {});
  }
  if (tab === "ai") syncAiSettingsUI();
  if (tab === "about") refreshDbStats();
}

async function refreshDbStats() {
  const [stats, dbPath] = await Promise.all([getStats(), getDatabasePath()]);
  const el = document.getElementById("db-stats");
  if (el) {
    el.textContent = getLanguage() === "en"
      ? `${stats.tracks} tracks · ${stats.lyrics} lyrics · ${stats.plays} plays`
      : `曲目 ${stats.tracks} · 歌词 ${stats.lyrics} · 播放记录 ${stats.plays}`;
  }
  const pathEl = document.getElementById("db-path");
  if (pathEl) {
    const text = dbPath
      ? `${getLanguage() === "en" ? "Path: " : "保存位置："}${dbPath}`
      : getLanguage() === "en" ? "Path: unavailable" : "保存位置：读取失败";
    pathEl.textContent = text;
    pathEl.title = dbPath || "";
  }
}

function openSettingsModal(tab = "appearance") {
  if (!$modalSettings) return;
  setSettingsTab(tab);
  syncVisStyleSelect();
  syncLyricSettingsUI();
  $modalSettings.classList.add("open");
  updateNeLoginStatus();
  updateKgLoginStatus();
  refreshCacheInfo();
  // 后台下载可能正在进行，重新打开设置时同步状态
  refreshLocalAiStatus();
  syncDlState();
}

function closeSettingsModal() {
  $modalSettings?.classList.remove("open");
  if (pendingWallStyle) {
    const style = pendingWallStyle;
    pendingWallStyle = null;
    window.setTimeout(() => {
      applyWallStyle(style).catch((err) => wallThemeLoadError(style, err));
    }, 140);
  }
}

// 插件系统仅在主窗口初始化，插件宿主与插件库 UI 都只需一份
if (!IS_FLOAT_WINDOW && !IS_PV_WALL) {
  initPluginUI({ invoke: tauriInvoke, tip });
  startPlugins();
  refreshMusicProviders();
  listen("plugin:changed", () => refreshMusicProviders()).catch(() => {});
}

// ================= 控件绑定 =================
$sideButtons.forEach((btn) => {
  btn.addEventListener("click", () => showPage(btn.dataset.page));
});
$settingsBtn.addEventListener("click", () => {
  if ($modalSettings?.classList.contains("open")) closeSettingsModal();
  else openSettingsModal();
});
$settingsNavItems.forEach((btn) => {
  btn.addEventListener("click", () => setSettingsTab(btn.dataset.tab));
});
$closeSettingsModal?.addEventListener("click", closeSettingsModal);
$modalSettings?.addEventListener("click", (e) => {
  if (e.target === $modalSettings) closeSettingsModal();
});

// ===== 歌词偏移 / 字号缩放 / 信息行过滤 =====
$lyricOffsetRange?.addEventListener("input", () => {
  const offset = parseInt($lyricOffsetRange.value, 10) || 0;
  localStorage.setItem(LYRIC_OFFSET_KEY, String(offset));
  if ($lyricOffsetValue) {
    $lyricOffsetValue.textContent =
      (offset > 0 ? "+" : "") + offset + " ms";
  }
  syncLyricToPlayhead();
});

$lyricScaleRange?.addEventListener("input", () => {
  const scale = parseFloat($lyricScaleRange.value) || 1;
  localStorage.setItem(LYRIC_SCALE_KEY, String(scale));
  if ($lyricScaleValue) $lyricScaleValue.textContent = scale.toFixed(2) + "×";
  applyCurrentLrcSize(getCurrentLrcSize());
  updateVisSizeFactor();
  if (curVisMode === "off") recenterLyric();
});

$lyricScaleRange?.addEventListener("change", () => {
  // 视觉样式的布局依赖字号，松手后按当前模式重新布局
  if ($lyricPage?.classList.contains("open")) setVisMode(curVisMode);
});

// 桌面可视化壁纸字号
$wallLrcSizeRange?.addEventListener("input", () => {
  let v = parseInt($wallLrcSizeRange.value) || DEFAULT_WALL_LRC_SIZE;
  v = Math.min(MAX_WALL_LRC_SIZE, Math.max(MIN_WALL_LRC_SIZE, v));
  localStorage.setItem(WALL_LRC_SIZE_KEY, String(v));
  if ($wallLrcSizeValue) $wallLrcSizeValue.textContent = v + " px";
});

$lyricGapRange?.addEventListener("input", () => {
  const gap = parseInt($lyricGapRange.value) || 30;
  localStorage.setItem(LYRIC_GAP_KEY, String(gap));
  if ($lyricGapValue) $lyricGapValue.textContent = gap + " px";
  applyLrcLayout();
  // 同步到桌面悬浮歌词窗
  emit("float://gap", { gap }).catch(() => {});
});

$lyricAlignSelect?.addEventListener("change", () => {
  localStorage.setItem(LYRIC_ALIGN_KEY, $lyricAlignSelect.value);
  applyLrcLayout();
});

// ===== 封面颜色主题 =====
$themeOnCheck?.addEventListener("change", () => {
  localStorage.setItem(THEME_ON_KEY, $themeOnCheck.checked ? "1" : "0");
  applyThemeGradient(null);
  syncThemeSettingsUI();
});

$themeAutoCheck?.addEventListener("change", () => {
  localStorage.setItem(THEME_AUTO_KEY, $themeAutoCheck.checked ? "1" : "0");
  // 转为自动模式时，立即用当前封面刷新一次配色
  if ($themeAutoCheck.checked) {
    const song = state.playlist[state.index];
    if (song && song.pic) {
      extractCoverColors(coverUrl(song.pic, 80)).then((colors) => {
        if (colors && colors.length >= 2) applyThemeGradient(colors);
      });
    }
  }
  applyThemeGradient(null);
});

$themeFlowCheck?.addEventListener("change", () => {
  localStorage.setItem(THEME_FLOW_KEY, $themeFlowCheck.checked ? "1" : "0");
  applyThemeGradient(null);
});

document
  .getElementById("theme-repick-btn")
  ?.addEventListener("click", repickThemeFromCover);
document
  .getElementById("theme-save-preset-btn")
  ?.addEventListener("click", saveThemeAsPreset);

$themePresetList?.addEventListener("click", (e) => {
  const applyBtn = e.target.closest("[data-theme-apply]");
  if (applyBtn) {
    applyThemePreset(parseInt(applyBtn.dataset.themeApply, 10));
    return;
  }
  const delBtn = e.target.closest("[data-theme-del]");
  if (delBtn) deleteThemePreset(parseInt(delBtn.dataset.themeDel, 10));
});

$lyricWeightRange?.addEventListener("input", () => {
  const w = parseInt($lyricWeightRange.value) || 500;
  localStorage.setItem(LYRIC_WEIGHT_KEY, String(w));
  if ($lyricWeightValue) $lyricWeightValue.textContent = String(w);
  applyLrcLayout();
});

$lyricFilterCheck?.addEventListener("change", () => {
  localStorage.setItem(
    LYRIC_FILTER_ON_KEY,
    $lyricFilterCheck.checked ? "1" : "0",
  );
  refreshLyricFilter();
});

let lyricFilterTimer = 0;
$lyricFilterInput?.addEventListener("input", () => {
  localStorage.setItem(LYRIC_FILTER_KEY, $lyricFilterInput.value.trim());
  clearTimeout(lyricFilterTimer);
  lyricFilterTimer = setTimeout(refreshLyricFilter, 400);
});

// ===== 歌词样式 / 视觉动效强度 / 音频响应 =====
$visStyleSelect?.addEventListener("change", () => {
  setVisMode($visStyleSelect.value);
});

$visIntensityRange?.addEventListener("input", () => {
  const v = parseFloat($visIntensityRange.value) || 1;
  localStorage.setItem(VIS_INTENSITY_KEY, String(v));
  if ($visIntensityValue) $visIntensityValue.textContent = v.toFixed(2) + "×";
  applyVisIntensity();
});

$audioReactCheck?.addEventListener("change", () => {
  localStorage.setItem(
    AUDIO_REACT_KEY,
    $audioReactCheck.checked ? "1" : "0",
  );
  applyAudioReactState();
});

$hwAccelCheck?.addEventListener("change", () => {
  localStorage.setItem(HW_ACCEL_KEY, $hwAccelCheck.checked ? "1" : "0");
  // 重新按当前样式应用一次，便于后续接入硬件加速后端时即时生效
  applyVisMode(curVisMode);
});

$audioGainRange?.addEventListener("input", () => {
  const v = parseFloat($audioGainRange.value) || 1;
  localStorage.setItem(AUDIO_GAIN_KEY, String(v));
  if ($audioGainValue) $audioGainValue.textContent = v.toFixed(2) + "×";
});

// ===== 配置导出 / 导入 =====
const CONFIG_EXPORT_KEYS = [
  "mlbox:vis_mode",
  "mlbox:vis_intensity",
  "mlbox:audio_react",
  "mlbox:audio_gain",
  "mlbox:hw_accel",
  "mlbox:pv_style",
  "mlbox:pv_starfield",
  "mlbox:pv_beatfx",
  "mlbox:lyric_offset",
  "mlbox:lyric_scale",
  "mlbox:lyric_gap",
  "mlbox:lyric_align",
  "mlbox:lyric_weight",
  "mlbox:theme_on",
  "mlbox:theme_auto",
  "mlbox:theme_flow",
  "mlbox:theme_palette",
  "mlbox:theme_presets",
  "mlbox:lyric_filter",
  "mlbox:lyric_filter_on",
  "mlbox:lyric_match",
  "mlbox:lyric_font",
  "mlbox:lyric_font_size",
  "mlbox:flow_glow",
  "mlbox:flow_blur",
  "mlbox:mosaic_mode",
  "mlbox:wall_style",
  "mlbox:vinyl_stickers",
  "mlbox:download_lrc",
  "mlbox:float_lrc",
  "mlbox:float_wallpaper",
  "mlbox:quality",
  "mlbox:eq_on",
  "mlbox:eq_preset",
  "mlbox:eq_gains",
  "mlbox:fade_enabled",
  "mlbox:background",
  "mlbox:download_path",
  "mlbox:hotkeys",
  "mlbox:lang",
  "mlbox:fx_on",
  "mlbox:fx_preset",
  "mlbox:fx_params",
  "mlbox:lyric_staff_policy",
  "mlbox:lyric_staff_dwell",
  "mlbox:lyric_source_mode",
  "mlbox:ponder_auto",
  "mlbox:ponder_done",
];

function exportAppConfig() {
  const config = {};
  CONFIG_EXPORT_KEYS.forEach((key) => {
    const value = localStorage.getItem(key);
    if (value !== null) config[key] = value;
  });
  const blob = new Blob(
    [JSON.stringify({ app: "ML Player", version: 1, config }, null, 2)],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mlplayer-config-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("配置已导出");
}

async function importAppConfig(file) {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const config = parsed && parsed.config ? parsed.config : parsed;
    if (!config || typeof config !== "object") throw new Error("bad config");
    let count = 0;
    CONFIG_EXPORT_KEYS.forEach((key) => {
      if (typeof config[key] === "string") {
        localStorage.setItem(key, config[key]);
        count++;
      }
    });
    showToast(`已导入 ${count} 项配置，正在重启…`);
    setTimeout(() => location.reload(), 900);
  } catch (e) {
    showToast("导入失败：配置文件格式不正确", "err");
  }
}

$settingsExportBtn?.addEventListener("click", exportAppConfig);
$settingsImportBtn?.addEventListener("click", () => {
  $settingsImportFile?.click();
});
$settingsImportFile?.addEventListener("change", () => {
  const file = $settingsImportFile.files?.[0];
  if (file) importAppConfig(file);
  $settingsImportFile.value = "";
});

syncVisStyleSelect();
syncLyricSettingsUI();

// ================= 在线更新 =================
const $checkUpdateBtn = document.getElementById("check-update-btn");
const $updateStatus = document.getElementById("update-status");
const $updateDetail = document.getElementById("update-detail");
const $updateVersion = document.getElementById("update-version");
const $updatePubDate = document.getElementById("update-pub-date");
const $updateNotes = document.getElementById("update-notes");
const $downloadUpdateBtn = document.getElementById("download-update-btn");
const $closeUpdateDetail = document.getElementById("close-update-detail");
const $updateProgressWrap = document.getElementById("update-progress-wrap");
const $updateProgressFill = document.getElementById("update-progress-fill");
const $updateProgressText = document.getElementById("update-progress-text");

let updateDownloadUrl = "";

// 确保更新详情卡片初始隐藏
if ($updateDetail) $updateDetail.style.display = "none";
if ($updateProgressWrap) $updateProgressWrap.style.display = "none";

async function checkForUpdates() {
  if ($checkUpdateBtn) {
    $checkUpdateBtn.disabled = true;
    $checkUpdateBtn.innerHTML =
      '<svg class="icon"><use href="#ico-arrows-rotate"/></svg> 检查中...';
  }
  if ($updateStatus) $updateStatus.textContent = "正在检查更新...";
  if ($updateDetail) $updateDetail.style.display = "none";

  try {
    const currentVersion = await tauriInvoke("get_app_version");
    const resultJson = await tauriInvoke("check_update", { currentVersion });
    const result = JSON.parse(resultJson);

    if (result.has_update) {
      if ($updateStatus)
        $updateStatus.textContent = `发现新版本 v${result.latest_version}`;
      if ($updateDetail) $updateDetail.style.display = "block";
      if ($updateProgressWrap) $updateProgressWrap.style.display = "none";
      if ($updateVersion)
        $updateVersion.textContent = `v${result.latest_version}`;
      if ($updatePubDate) {
        const d = new Date(result.pub_date);
        $updatePubDate.textContent = isNaN(d.getTime())
          ? result.pub_date
          : d.toLocaleDateString("zh-CN");
      }
      if ($updateNotes)
        $updateNotes.textContent = result.notes || "暂无更新说明";
      updateDownloadUrl = result.download_url || "";
      if (!updateDownloadUrl && $downloadUpdateBtn) {
        $downloadUpdateBtn.disabled = true;
        $downloadUpdateBtn.textContent = "无下载链接";
      }
    } else {
      if ($updateStatus)
        $updateStatus.textContent = `当前已是最新版本 v${result.current_version}`;
    }
  } catch (err) {
    if ($updateStatus) $updateStatus.textContent = `检查失败：${err}`;
  } finally {
    if ($checkUpdateBtn) {
      $checkUpdateBtn.disabled = false;
      $checkUpdateBtn.innerHTML =
        '<svg class="icon"><use href="#ico-arrows-rotate"/></svg> 检查更新';
    }
  }
}

if ($checkUpdateBtn) {
  $checkUpdateBtn.addEventListener("click", checkForUpdates);
}

if ($closeUpdateDetail) {
  $closeUpdateDetail.addEventListener("click", () => {
    if ($updateDetail) $updateDetail.style.display = "none";
    if ($updateStatus) $updateStatus.textContent = "检查是否有新版本";
  });
}

if ($downloadUpdateBtn) {
  $downloadUpdateBtn.addEventListener("click", async () => {
    if (!updateDownloadUrl) return;
    $downloadUpdateBtn.disabled = true;
    $downloadUpdateBtn.textContent = "下载中...";
    if ($updateProgressWrap) $updateProgressWrap.style.display = "block";
    if ($updateProgressFill) $updateProgressFill.style.width = "0%";
    if ($updateProgressText) $updateProgressText.textContent = "准备中...";

    try {
      await tauriInvoke("download_and_install_update", {
        url: updateDownloadUrl,
      });
    } catch (err) {
      $downloadUpdateBtn.disabled = false;
      $downloadUpdateBtn.textContent = "下载并安装";
      if ($updateProgressWrap) $updateProgressWrap.style.display = "none";
      if ($updateStatus) $updateStatus.textContent = `下载失败：${err}`;
    }
  });
}

// 监听下载进度事件
if (window.__TAURI__ && window.__TAURI__.event) {
  window.__TAURI__.event.listen("update-progress", (event) => {
    const data = event.payload;
    if ($updateProgressFill) {
      $updateProgressFill.style.width = data.progress + "%";
    }
    if ($updateProgressText) {
      if (data.total > 0) {
        $updateProgressText.textContent = `${data.progress}%  (${data.downloaded}MB / ${data.total}MB)`;
      } else {
        $updateProgressText.textContent = `已下载 ${data.downloaded}MB`;
      }
    }
    if (data.progress >= 100) {
      if ($updateProgressText)
        $updateProgressText.textContent = "下载完成，正在启动安装程序...";
    }
  });
}

$collectionCover.addEventListener("change", async () => {
  const file = $collectionCover.files?.[0];
  if (!file) return;
  state.pendingCollectionCover = await readFileAsDataURL(file);
  $coverPreview.style.backgroundImage = `url('${state.pendingCollectionCover}')`;
  $coverPreview.classList.add("has-image");
  tip("封面已选择，保存歌单后生效", "ok");
});

$createCollectionBtn.addEventListener("click", createCollection);

$openCreateModalBtn?.addEventListener("click", openCreateModal);
$closeCreateModal?.addEventListener("click", closeCreateModal);
$cancelCreateModal?.addEventListener("click", closeCreateModal);
$closeCollectModal?.addEventListener("click", closeCollectModal);
$collectNewBtn?.addEventListener("click", () => {
  closeCollectModal();
  openCreateModal();
});
$modalCreateCollection?.addEventListener("click", (e) => {
  if (e.target === $modalCreateCollection) closeCreateModal();
});
$modalCollectSong?.addEventListener("click", (e) => {
  if (e.target === $modalCollectSong) closeCollectModal();
});

// 歌单页：播放全部
$collectionPlayAll?.addEventListener("click", () => {
  const col = getSelectedCollection();
  if (!col || !col.songs?.length) return;
  state.playlist = col.songs.map((s) => normalizeSong(s));
  state.index = 0;
  renderList();
  playSong(0);
  showPage("wall");
});

$cancelDeleteBtn?.addEventListener("click", () => {
  $modalDeleteConfirm.classList.remove("open");
});
$modalDeleteConfirm?.addEventListener("click", (e) => {
  if (e.target === $modalDeleteConfirm)
    $modalDeleteConfirm.classList.remove("open");
});

$backgroundFile.addEventListener("change", async () => {
  const file = $backgroundFile.files?.[0];
  if (!file) return;
  const dataUrl = await readFileAsDataURL(file);
  localStorage.setItem(BG_KEY, dataUrl);
  applyStoredBackground();
  if ($backgroundPreview) {
    $backgroundPreview.style.backgroundImage = `url('${dataUrl}')`;
    $backgroundPreview.classList.add("has-image");
  }
  tip("背景已保存到本地", "ok");
});

$resetBackgroundBtn.addEventListener("click", () => {
  localStorage.removeItem(BG_KEY);
  $backgroundFile.value = "";
  applyStoredBackground();
  if ($backgroundPreview) {
    $backgroundPreview.style.backgroundImage = "";
    $backgroundPreview.classList.remove("has-image");
  }
  tip("已恢复默认背景", "ok");
});

$play.addEventListener("click", () => {
  if (!state.playlist.length) return;
  if (biliMediaActive || qishuiMediaActive) {
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
    return;
  }
  if (nativePlaying) {
    pauseNativeWithFade().catch(() => {});
    updatePlayButton(false);
  } else {
    resumeNativeWithFade().catch(() => {});
    updatePlayButton(true);
  }
});
document.getElementById("prev").addEventListener("click", prev);
document.getElementById("next").addEventListener("click", next);

$seek.addEventListener("input", () => {
  state.seeking = true;
  const dur = nativeDuration || audio.duration;
  if (dur) $cur.textContent = fmtTime(($seek.value / 1000) * dur);
  setRangeFill($seek);
});
$seek.addEventListener("change", () => {
  const dur = nativeDuration || audio.duration;
  if (dur) {
    const seekPos = ($seek.value / 1000) * dur;
    if (biliMediaActive || qishuiMediaActive) {
      audio.currentTime = seekPos;
      $cur.textContent = fmtTime(seekPos);
      playLyricAt(seekPos * 1000);
      if (smtcReady) mediaControls.updatePosition(seekPos).catch(() => {});
      state.seeking = false;
      return;
    }
    tauriInvoke("audio_seek", { position: seekPos })
      .then(async () => {
        await new Promise((r) => setTimeout(r, 200));
        const newPos = await tauriInvoke("audio_get_position");
        nativeLastPos = newPos;
        $cur.textContent = fmtTime(newPos);
        if (nativeDuration > 0) {
          $seek.value = (newPos / nativeDuration) * 1000;
          setRangeFill($seek);
        }
        playLyricAt(newPos * 1000);
        if (smtcReady) mediaControls.updatePosition(newPos).catch(() => {});
        state.seeking = false;
      })
      .catch((e) => {
        console.error("[SEEK] FAILED:", e);
        tip("拖动失败：" + (typeof e === "string" ? e : "请稍后重试"), "err");
        state.seeking = false;
      });
    playLyricAt(seekPos * 1000);
  } else {
    state.seeking = false;
  }
});

// 记住上次音量：启动时恢复滑块、audio 与原生引擎
const VOLUME_KEY = "mlbox:volume";

// 读取记忆音量（优先 localStorage，回退当前 audio 音量）
function currentVolume() {
  const raw = localStorage.getItem(VOLUME_KEY);
  if (raw !== null) {
    const v = Number(raw);
    if (Number.isFinite(v)) return Math.min(1, Math.max(0, v));
  }
  return audio.volume;
}

function applyVolumeUI(vol) {
  $volume.value = Math.round(vol * 100);
  audio.volume = vol;
  state.lastVolume = vol || 1;
  setRangeFill($volume);
  $muteIcon.setAttribute(
    "href",
    vol === 0
      ? "#ico-volume-xmark"
      : vol < 0.5
        ? "#ico-volume-low"
        : "#ico-volume-high",
  );
}

(function restoreVolume() {
  const raw = localStorage.getItem(VOLUME_KEY);
  if (raw === null) return;
  const v = Number(raw);
  if (!Number.isFinite(v)) return;
  const vol = Math.min(1, Math.max(0, v));
  applyVolumeUI(vol);
  // 启动阶段命令通道可能尚未就绪，失败时稍后重试一次，确保原生引擎真正用上记忆音量
  tauriInvoke("audio_set_volume", { volume: vol }).catch(() => {
    setTimeout(() => {
      tauriInvoke("audio_set_volume", { volume: currentVolume() }).catch(() => {});
    }, 800);
  });
})();

// 音量滑块：input 实时跟手（audio + UI），IPC / 持久化节流，松手 flush 最终值
let volumeIpcTimer = 0;
let volumeIpcPending = null;
function flushVolumeIpc() {
  if (volumeIpcPending == null) return;
  const vol = volumeIpcPending;
  volumeIpcPending = null;
  tauriInvoke("audio_set_volume", { volume: vol }).catch(() => {});
  localStorage.setItem(VOLUME_KEY, String(vol));
}
$volume.addEventListener("input", () => {
  const vol = $volume.value / 100;
  audio.volume = vol;
  cancelNativeFade();
  state.lastVolume = vol || state.lastVolume;
  setRangeFill($volume);
  $muteIcon.setAttribute(
    "href",
    vol === 0
      ? "#ico-volume-xmark"
      : vol < 0.5
        ? "#ico-volume-low"
        : "#ico-volume-high",
  );
  volumeIpcPending = vol;
  clearTimeout(volumeIpcTimer);
  volumeIpcTimer = setTimeout(flushVolumeIpc, 120);
});
$volume.addEventListener("change", () => {
  clearTimeout(volumeIpcTimer);
  flushVolumeIpc();
});
document.getElementById("mute").addEventListener("click", () => {
  const curVol = $volume.value / 100;
  if (curVol === 0) {
    const v = state.lastVolume || 1;
    $volume.value = v * 100;
    audio.volume = v;
  } else {
    state.lastVolume = curVol;
    $volume.value = 0;
    audio.volume = 0;
  }
  setRangeFill($volume);
  const vol = $volume.value / 100;
  localStorage.setItem(VOLUME_KEY, String(vol));
  tauriInvoke("audio_set_volume", { volume: vol }).catch(() => {});
  $muteIcon.setAttribute(
    "href",
    vol === 0
      ? "#ico-volume-xmark"
      : vol < 0.5
        ? "#ico-volume-low"
        : "#ico-volume-high",
  );
});

function closeLyricPage() {
  $lyricPage.classList.remove("open");
  $lyricToggle.classList.remove("active");
  document.body.classList.remove("lyric-mode");
  // 歌词页已滑出：停掉可视化引擎，避免隐藏后仍每帧绘制
  pauseLyricVisualizers();
  // 音乐墙重新可见：恢复被歌词页暂停的逐字歌词 rAF
  if (mosaicExpandedTile && curLine >= 0) startMosaicWordRaf(curLine);
  // riser / scatter：退出歌词页只关闭可视化，保留当前歌词样式
  exitLyricPageVisual();
  // PV 模式状态保留，下次打开歌词页自动恢复
  syncPvRunning();
  syncAiPvRunning();
  // 歌词页已关：若没有其他消费者，让 Rust 停止 30Hz 电平推送
  syncLevelsStream();
  // 退出歌词页时同步退出全屏
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}

// riser / scatter 样式：进入歌词页自动开启可视化，退出可视化 / 歌词页仅关闭可视化
const AUTO_VIS_MODES = new Set(["riser", "scatter", "shuttle"]);
let pvAutoByVisStyle = false;

function enterLyricPageVisual() {
  if (!AUTO_VIS_MODES.has(curVisMode) || pvModeOn()) return;
  localStorage.setItem(PV_ON_KEY, "1");
  applyPvMode();
  pvAutoByVisStyle = true;
}

function exitLyricPageVisual() {
  if (pvAutoByVisStyle) {
    pvAutoByVisStyle = false;
    if (pvModeOn()) {
      localStorage.setItem(PV_ON_KEY, "0");
      applyPvMode();
    }
  }
}

// AI 生成期间进入歌词页：临时切到 scatter 垫场，生成结束再恢复用户原样式。
// 只改运行态，不覆盖用户保存的可视样式。
// 声明提前到样式切换之前，避免 TDZ（启动时会先调 applyVisMode）

function beginAiPvScatterPreview() {
  if (aiPvScatterPreview || !pvAiReady || !pvAiBusy) return;
  if (!$aiPvEnabled || !$aiPvEnabled.checked) return;
  const prevMode = curVisMode;
  aiPvScatterPreview = {
    mode: prevMode,
    autoMode: AUTO_VIS_MODES.has(prevMode),
    pvAuto: pvAutoByVisStyle,
    pvOn: pvModeOn(),
  };
  if (prevMode !== "scatter") {
    applyVisMode("scatter");
    // applyVisMode 会写保存值；生成结束后要回到用户原样式，这里立即写回
    localStorage.setItem("mlbox:vis_mode", prevMode);
  }
}

function endAiPvScatterPreview() {
  const preview = aiPvScatterPreview;
  if (!preview) return;
  aiPvScatterPreview = null;
  if (preview.mode && preview.mode !== curVisMode) applyVisMode(preview.mode);
  if (preview.mode) localStorage.setItem("mlbox:vis_mode", preview.mode);
  // 进入歌词页时临时打开的 PV，恢复为原来的关闭状态
  if (!preview.autoMode && !preview.pvOn && pvAutoByVisStyle) {
    pvAutoByVisStyle = false;
    if (pvModeOn()) {
      localStorage.setItem(PV_ON_KEY, "0");
      applyPvMode();
    }
  }
  syncPvRunning();
  syncAiPvRunning();
}

// 歌词页激活后的统一入口：切样式、同步 PV/AI 图层，并把 AI 文本样式重新灌入 FlowLyric。
// 配置可能在歌词页关闭时就已经应用，打开时必须再同步一次，否则看起来“开不开都一样”。
function activateLyricPage() {
  syncLyricClockNow();
  // 歌词页打开：通知 Rust 恢复 30Hz 电平/频谱推送
  syncLevelsStream();
  resumeCurrentLyricVisualizer();
  recenterLyric();
  // 歌词页铺满时音乐墙被遮挡：先停掉墙上的逐字歌词与视差 rAF，关闭时再恢复
  stopMosaicWordRaf();
  if (mosaicRafId) {
    cancelAnimationFrame(mosaicRafId);
    mosaicRafId = null;
  }
  // 自定义字体只服务歌词页：进入歌词页再加载，避免启动时下载大字体文件
  if (getStoredLrcFont() === CUSTOM_FONT_TOKEN && !customFontLoaded) {
    loadCustomFont().then(() => {
      if (getStoredLrcFont() === CUSTOM_FONT_TOKEN) applyLrcFont(CUSTOM_FONT_TOKEN);
    });
  }
  beginAiPvScatterPreview();
  enterLyricPageVisual();
  syncPvRunning();
  syncAiPvRunning();
  syncAiPvTextMode();
  setTimeout(() => {
    syncAiPvTextMode();
    syncAiPvLineFocus();
  }, 80);
}

// 供弹窗“查看”/程序化跳转使用，不依赖按钮点击事件
function openLyricPageNow() {
  if (!$lyricPage) return;
  if (!$lyricPage.classList.contains("open")) {
    $lyricPage.classList.add("open");
    $lyricToggle?.classList.add("active");
    document.body.classList.add("lyric-mode");
  }
  activateLyricPage();
}

// ================= MV 播放页 =================
let mvOpen = false;
let mvResume = false; // 进入视频页前是否在播放
let mvResumeNative = false; // 进入前是否走原生播放通道
let mvResumeBili = false; // 进入前是否在用后台视频播放
let mvCurrent = null;
let mvLoadSeq = 0;
let mvDragging = false;
const MV_QUALITY_KEYS = { netease: "mlbox:mv_quality", bili: "mlbox:bili_quality" };
const MV_QUALITY_DEFAULTS = { netease: 1080, bili: 64 };
const MV_QUALITY_OPTIONS = {
  netease: [
    { value: 1080, label: "1080P" },
    { value: 720, label: "720P" },
    { value: 480, label: "480P" },
  ],
  bili: [
    { value: 64, label: "720P" },
    { value: 16, label: "360P" },
  ],
};
let mvQuality = MV_QUALITY_DEFAULTS.netease;

function mvSource() {
  return mvCurrent?.source === "bili" ? "bili" : "netease";
}

function getMvQuality(source) {
  const stored = Number(localStorage.getItem(MV_QUALITY_KEYS[source]));
  return stored || MV_QUALITY_DEFAULTS[source] || 1080;
}

function setMvQualityOptions(source) {
  if (!$mvQuality) return;
  const opts = MV_QUALITY_OPTIONS[source] || MV_QUALITY_OPTIONS.netease;
  $mvQuality.innerHTML = "";
  opts.forEach((o) => {
    const el = document.createElement("option");
    el.value = String(o.value);
    el.textContent = o.label;
    $mvQuality.appendChild(el);
  });
  mvQuality = getMvQuality(source);
  $mvQuality.value = String(mvQuality);
}

function fmtMvTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function mvFmtCount(n) {
  const num = Number(n) || 0;
  if (num >= 100000000) return `${(num / 100000000).toFixed(1)}亿`;
  if (num >= 10000) return `${(num / 10000).toFixed(1)}万`;
  return String(num);
}

function updateMvPlayIcon(playing) {
  $mvPlay
    ?.querySelector("use")
    ?.setAttribute("href", playing ? "#ico-pause" : "#ico-play");
}

function updateMvMuteIcon() {
  if (!$mvVideo || !$mvMute) return;
  const muted = $mvVideo.muted || $mvVideo.volume === 0;
  const href = muted
    ? "#ico-volume-xmark"
    : $mvVideo.volume < 0.5
      ? "#ico-volume-low"
      : "#ico-volume-high";
  $mvMute.querySelector("use")?.setAttribute("href", href);
}

function mvBufferPercent() {
  const v = $mvVideo;
  const dur = v?.duration || 0;
  if (!v || !dur || !v.buffered || !v.buffered.length) return 0;
  try {
    return Math.min(100, (v.buffered.end(v.buffered.length - 1) / dur) * 100);
  } catch (_) {
    return 0;
  }
}

function setMvProgressPercent(played, buffer) {
  if ($mvPlayed) $mvPlayed.style.width = `${played}%`;
  if ($mvBuffer) $mvBuffer.style.width = `${buffer}%`;
  if ($mvThumb) $mvThumb.style.left = `${played}%`;
}

function resetMvProgress() {
  setMvProgressPercent(0, 0);
  if ($mvTime) $mvTime.textContent = "00:00 / 00:00";
  updateMvPlayIcon(false);
}

let mvHideTimer = null;

function showMvUi() {
  $mvPage?.classList.add("mv-ui-visible");
  if (mvHideTimer) clearTimeout(mvHideTimer);
  if ($mvVideo && !$mvVideo.paused) {
    mvHideTimer = setTimeout(() => {
      $mvPage?.classList.remove("mv-ui-visible");
    }, 2800);
  }
}

function hideMvUiNow() {
  if (mvHideTimer) clearTimeout(mvHideTimer);
  $mvPage?.classList.remove("mv-ui-visible");
}

function toggleMvPlay() {
  if (!$mvVideo) return;
  if ($mvVideo.paused) $mvVideo.play().catch(() => {});
  else $mvVideo.pause();
}

// 有详情时才显示详情面板
function fillMvDetail(detail) {
  if (!$mvDetail) return;
  const desc = String(detail?.desc || "").trim();
  const ts = Number(detail?.pubdate) || 0;
  const hasMeta = Boolean(detail?.publishTime || ts || detail?.playCount);
  if (!desc && !hasMeta) {
    $mvDetail.hidden = true;
    return;
  }
  $mvDetail.hidden = false;
  if ($mvDetailTitle) $mvDetailTitle.textContent = detail?.name || "";
  if ($mvDetailMeta) {
    const parts = [];
    if (detail?.artist) parts.push(detail.artist);
    if (ts) {
      try {
        parts.push(new Date(ts * 1000).toLocaleDateString("zh-CN"));
      } catch (_) {}
    } else if (detail?.publishTime) {
      parts.push(String(detail.publishTime));
    }
    if (detail?.playCount) parts.push(`${mvFmtCount(detail.playCount)} 次播放`);
    $mvDetailMeta.textContent = parts.join(" · ");
  }
  if ($mvDetailDesc) {
    $mvDetailDesc.hidden = !desc;
    $mvDetailDesc.textContent = desc;
  }
}

// 只把封面色写到 MV 覆盖层，避免影响全局主题
function setMvCover(url) {
  if (!$mvPage) return;
  if (url) $mvPage.style.setProperty("--mv-cover", `url("${url}")`);
  else $mvPage.style.removeProperty("--mv-cover");
}

function applyMvColors(colors) {
  if (!$mvPage) return;
  const set = (k, v) => $mvPage.style.setProperty(k, v);
  if (!colors || colors.length < 4) {
    // 没取到封面色：不使用默认配色，隐藏三色流体，只保留模糊封面层
    $mvPage.classList.add("mv-no-color");
    set("--fluid-bg", "#0a0a10");
    return;
  }
  $mvPage.classList.remove("mv-no-color");
  set("--blob-1", vividColor(colors[0]));
  set("--blob-2", vividColor(colors[1]));
  set("--blob-3", vividColor(colors[2]));
  set("--blob-4", vividColor(colors[3]));
  const c = colors[0];
  const darkR = Math.max(8, Math.round(c.r * 0.15));
  const darkG = Math.max(8, Math.round(c.g * 0.15));
  const darkB = Math.max(12, Math.round(c.b * 0.18));
  set("--fluid-bg", `rgb(${darkR}, ${darkG}, ${darkB})`);
}

function setMvStatus(text, isErr = false) {
  if (!$mvStatus) return;
  $mvStatus.classList.toggle("is-err", !!isErr);
  $mvStatus.innerHTML = "";
  if (!text) return;
  const line = document.createElement("div");
  line.textContent = text;
  $mvStatus.appendChild(line);
  if (isErr) {
    const btn = document.createElement("button");
    btn.className = "mv-retry";
    btn.type = "button";
    btn.textContent = "重试";
    btn.addEventListener("click", () => {
      if (mvCurrent?.id) loadMv(mvCurrent.id, mvQuality);
    });
    $mvStatus.appendChild(btn);
  }
}

function openMvPage({ id, name, artist, cover, source }) {
  if (!id) {
    showToast("缺少视频信息", "err");
    return;
  }
  if (document.body.classList.contains("lyric-mode")) closeLyricPage();

  mvCurrent = {
    id: String(id),
    source: source === "bili" ? "bili" : "netease",
    name: name || "视频",
    artist: artist || "",
    cover: cover || "",
  };
  if ($mvSubscribeBtn) {
    const isNetease = mvCurrent.source === "netease";
    $mvSubscribeBtn.style.display = isNetease ? "" : "none";
    $mvSubscribeBtn.disabled = false;
    $mvSubscribeBtn.textContent = "收藏 MV";
  }
  mvResumeBili = !!((biliMediaActive || qishuiMediaActive) && !audio.paused);
  mvResumeNative = nativePlaying;
  mvResume = mvResumeBili || nativePlaying || !audio.paused;
  try {
    if (mvResumeBili) pausePlayback();
    else if (mvResumeNative) pauseNativeWithFade();
    else audio.pause();
  } catch (_) {}

  if ($mvTitle) $mvTitle.textContent = mvCurrent.name;
  if ($mvArtist) $mvArtist.textContent = mvCurrent.artist;
  if ($mvDetail) $mvDetail.hidden = true;
  setMvQualityOptions(mvCurrent.source);

  if ($mvSpeed) $mvSpeed.value = "1";
  if ($mvVideo) {
    $mvVideo.playbackRate = 1;
    $mvVideo.volume = 1;
    $mvVideo.muted = false;
  }
  if ($mvVolume) $mvVolume.value = "1";
  setMvVolumePercent(100);
  updateMvMuteIcon();
  resetMvProgress();

  document.body.classList.add("mv-open");
  setMvCover(mvCurrent.cover);
  $mvPage?.classList.remove("mv-no-color");

  extractCoverColors(mvCurrent.cover)
    .then(applyMvColors)
    .catch(() => applyMvColors(null));

  mvOpen = true;
  if (mvHideTimer) clearTimeout(mvHideTimer);
  $mvPage?.classList.remove("mv-window-full", "mv-playing");
  $mvPage?.classList.add("open", "mv-ui-visible");
  $mvPage?.setAttribute("aria-hidden", "false");

  loadMv(mvCurrent.id, mvQuality, false);
}

async function loadMv(id, r, keepPosition = false) {
  if (!$mvVideo) return;
  const seq = ++mvLoadSeq;
  const source = mvSource();
  mvQuality = Number(r) || getMvQuality(source);
  localStorage.setItem(MV_QUALITY_KEYS[source], String(mvQuality));
  const resumeAt = keepPosition ? $mvVideo.currentTime || 0 : 0;

  setMvStatus("正在解析播放地址…");

  try {
    if (source === "bili") {
      const detailRaw = await tauriInvoke("bilibili_video_detail", {
        bvid: String(id),
      });
      if (seq !== mvLoadSeq) return;
      const d = JSON.parse(detailRaw);
      mvCurrent = { ...mvCurrent, ...d, id: String(id), source: "bili" };
      if ($mvTitle) $mvTitle.textContent = d.name || mvCurrent.name;
      if ($mvArtist) $mvArtist.textContent = d.artist || mvCurrent.artist;
      fillMvDetail(d);
      if (d.cover) {
        setMvCover(d.cover);
        extractCoverColors(d.cover)
          .then(applyMvColors)
          .catch(() => {});
      }
      const raw = await tauriInvoke("bilibili_play_url", {
        bvid: String(id),
        cid: Number(d.cid) || 0,
        mode: "video",
        qn: mvQuality,
      });
      if (seq !== mvLoadSeq) return;
      setMvVideoUrl(JSON.parse(raw).url, resumeAt);
      return;
    }

    // 网易云 MV：详情用于补全标题 / 歌手 / 封面 / 详情，失败不阻断播放
    tauriInvoke("netease_mv_detail", { id: String(id) })
      .then((detailRaw) => {
        if (seq !== mvLoadSeq) return;
        const d = JSON.parse(detailRaw);
        mvCurrent = { ...mvCurrent, ...d, id: String(d.id) || String(id) };
        if ($mvTitle) $mvTitle.textContent = d.name || mvCurrent.name;
        if ($mvArtist) $mvArtist.textContent = d.artist || mvCurrent.artist;
        fillMvDetail(d);
        if (d.cover) {
          setMvCover(d.cover);
          extractCoverColors(d.cover)
            .then(applyMvColors)
            .catch(() => {});
        }
      })
      .catch(() => {});

    const raw = await tauriInvoke("netease_mv_url", {
      id: String(id),
      cookie: getNeCookie() || null,
      r: mvQuality,
    });
    if (seq !== mvLoadSeq) return;
    setMvVideoUrl(JSON.parse(raw).url, resumeAt);
  } catch (err) {
    if (seq !== mvLoadSeq) return;
    setMvStatus(`无法播放：${err?.message || err}`, true);
  }
}

function setMvVideoUrl(url, resumeAt = 0) {
  if (!url) throw new Error("没有可用的播放地址");
  $mvVideo.src = url;
  $mvVideo.load();
  setMvStatus("");
  if (resumeAt > 0) {
    const onMeta = () => {
      try {
        $mvVideo.currentTime = resumeAt;
      } catch (_) {}
      $mvVideo.removeEventListener("loadedmetadata", onMeta);
    };
    $mvVideo.addEventListener("loadedmetadata", onMeta);
  }
  $mvVideo.play().catch(() => {
    setMvStatus("已加载，点击播放按钮开始播放");
  });
}

function closeMvPage() {
  if (!mvOpen) return;
  mvOpen = false;
  mvLoadSeq++; // 作废进行中的加载
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (mvHideTimer) clearTimeout(mvHideTimer);
  $mvPage?.classList.remove(
    "open",
    "mv-window-full",
    "mv-ui-visible",
    "mv-playing",
  );
  $mvPage?.setAttribute("aria-hidden", "true");
  if ($mvVideo) {
    try {
      $mvVideo.pause();
    } catch (_) {}
    $mvVideo.removeAttribute("src");
    try {
      $mvVideo.load();
    } catch (_) {}
    $mvVideo.playbackRate = 1;
  }
  if ($mvSpeed) $mvSpeed.value = "1";
  resetMvProgress();
  setMvStatus("");
  if ($mvDetail) $mvDetail.hidden = true;
  if (mvResume) {
    if (mvResumeBili) resumePlayback().catch(() => {});
    else if (mvResumeNative) resumeNativeWithFade().catch(() => {});
    else audio.play().catch(() => {});
  }
  mvResume = false;
  mvResumeNative = false;
  mvResumeBili = false;
  document.body.classList.remove("mv-open");
}

$mvClose?.addEventListener("click", () => closeMvPage());
$mvDownload?.addEventListener("click", () =>
  showToast("视频下载功能暂不支持", "err"),
);

$mvVideo?.addEventListener("error", () => {
  if (!mvOpen || !$mvVideo.getAttribute("src")) return;
  setMvStatus("视频加载失败，请尝试切换清晰度或重试", true);
});

$mvVideo?.addEventListener("play", () => {
  updateMvPlayIcon(true);
  $mvPage?.classList.add("mv-playing");
  showMvUi();
});
$mvVideo?.addEventListener("pause", () => {
  updateMvPlayIcon(false);
  $mvPage?.classList.remove("mv-playing");
  showMvUi();
});
function setMvVolumePercent(percent) {
  if (!$mvVolume) return;
  const value = Math.min(100, Math.max(0, percent));
  $mvVolume.style.setProperty("--mv-volume-progress", `${value}%`);
}

function applyMvSharpen(enabled, strength) {
  if (!$mvVideo) return;
  const safeStrength = Math.min(1.35, Math.max(1, Number(strength) || 1.18));
  $mvVideo.classList.toggle("mv-video-sharpened", enabled);
  $mvVideo.style.setProperty("--mv-sharp-contrast", String(safeStrength));
  $mvVideo.style.setProperty("--mv-sharp-saturate", String(1 + (safeStrength - 1) * 0.18));
  $mvSharpen?.classList.toggle("active", enabled);
  $mvSharpen?.setAttribute("aria-pressed", enabled ? "true" : "false");
  if ($mvSharpSlider) $mvSharpSlider.hidden = !enabled;
  try {
    localStorage.setItem("mlbox:mv_sharpen_enabled", enabled ? "1" : "0");
    localStorage.setItem("mlbox:mv_sharpness", String(safeStrength));
  } catch (_) {}
}

const savedMvSharpEnabled = (() => {
  try {
    return localStorage.getItem("mlbox:mv_sharpen_enabled") === "1";
  } catch (_) {
    return false;
  }
})();
const savedMvSharpness = (() => {
  try {
    const value = Number(localStorage.getItem("mlbox:mv_sharpness"));
    return Number.isFinite(value) ? value : 1.18;
  } catch (_) {
    return 1.18;
  }
})();
if ($mvSharpness) $mvSharpness.value = String(savedMvSharpness);
applyMvSharpen(savedMvSharpEnabled, savedMvSharpness);

$mvVideo?.addEventListener("volumechange", () => {
  if ($mvVolume) {
    $mvVolume.value = String($mvVideo.muted ? 0 : $mvVideo.volume);
    setMvVolumePercent($mvVideo.muted ? 0 : $mvVideo.volume * 100);
  }
  updateMvMuteIcon();
});
$mvVideo?.addEventListener("timeupdate", () => {
  const dur = $mvVideo.duration || 0;
  const cur = $mvVideo.currentTime || 0;
  if (dur && !mvDragging) {
    setMvProgressPercent((cur / dur) * 100, mvBufferPercent());
  }
  if ($mvTime) $mvTime.textContent = `${fmtMvTime(cur)} / ${fmtMvTime(dur)}`;
});
$mvVideo?.addEventListener("progress", () => {
  if (!mvDragging && $mvVideo.duration) {
    setMvProgressPercent(
      ($mvVideo.currentTime / $mvVideo.duration) * 100,
      mvBufferPercent(),
    );
  }
});
$mvVideo?.addEventListener("durationchange", () => {
  const dur = $mvVideo.duration || 0;
  if ($mvTime) {
    $mvTime.textContent = `${fmtMvTime($mvVideo.currentTime || 0)} / ${fmtMvTime(dur)}`;
  }
});

$mvPlay?.addEventListener("click", toggleMvPlay);
$mvBigPlay?.addEventListener("click", toggleMvPlay);
$mvVideo?.addEventListener("click", toggleMvPlay);

function mvSeekFromEvent(e) {
  const rect = $mvProgress.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  const dur = $mvVideo?.duration || 0;
  if (dur) $mvVideo.currentTime = ratio * dur;
  setMvProgressPercent(ratio * 100, mvBufferPercent());
  if ($mvTime && dur) {
    $mvTime.textContent = `${fmtMvTime(ratio * dur)} / ${fmtMvTime(dur)}`;
  }
}

$mvProgress?.addEventListener("pointerdown", (e) => {
  if (!$mvVideo) return;
  mvDragging = true;
  $mvProgress.classList.add("is-dragging");
  try {
    $mvProgress.setPointerCapture(e.pointerId);
  } catch (_) {}
  mvSeekFromEvent(e);
  showMvUi();
});
$mvProgress?.addEventListener("pointermove", (e) => {
  if (mvDragging) mvSeekFromEvent(e);
});
$mvProgress?.addEventListener("pointerup", (e) => {
  if (!mvDragging) return;
  mvDragging = false;
  $mvProgress.classList.remove("is-dragging");
  mvSeekFromEvent(e);
  showMvUi();
});
$mvProgress?.addEventListener("pointercancel", () => {
  mvDragging = false;
  $mvProgress.classList.remove("is-dragging");
});

$mvMute?.addEventListener("click", () => {
  if (!$mvVideo) return;
  $mvVideo.muted = !$mvVideo.muted;
  updateMvMuteIcon();
});
$mvVolume?.addEventListener("input", () => {
  if (!$mvVideo) return;
  const v = Number($mvVolume.value);
  $mvVideo.volume = v;
  $mvVideo.muted = v === 0;
  setMvVolumePercent(v * 100);
  updateMvMuteIcon();
});
$mvSharpen?.addEventListener("click", () => {
  const enabled = $mvSharpen.getAttribute("aria-pressed") !== "true";
  const strength = Number($mvSharpness?.value) || 1.18;
  applyMvSharpen(enabled, strength);
});
$mvSharpness?.addEventListener("input", () => {
  const strength = Number($mvSharpness.value) || 1.18;
  applyMvSharpen(true, strength);
});

$mvSpeed?.addEventListener("change", () => {
  if ($mvVideo) $mvVideo.playbackRate = Number($mvSpeed.value) || 1;
});

$mvQuality?.addEventListener("change", () => {
  if (!mvCurrent?.id) return;
  loadMv(mvCurrent.id, Number($mvQuality.value), true);
});

function updateMvWindowIcon() {
  const active = !!$mvPage?.classList.contains("mv-window-full");
  const use = $mvWindow?.querySelector("use");
  if (use) {
    use.setAttribute("href", active ? "#ico-mv-window-compress" : "#ico-mv-window-expand");
  }
  if ($mvWindow) {
    $mvWindow.title = active ? "退出窗口内全屏" : "窗口内全屏";
  }
}

function updateMvFullscreenIcon() {
  const active = !!document.fullscreenElement;
  const use = $mvFullscreen?.querySelector("use");
  if (use) {
    use.setAttribute("href", active ? "#ico-compress" : "#ico-expand");
  }
  if ($mvFullscreen) {
    $mvFullscreen.title = active ? "退出全屏" : "全屏";
  }
}

$mvWindow?.addEventListener("click", () => {
  $mvPage?.classList.toggle("mv-window-full");
  updateMvWindowIcon();
  showMvUi();
});

$mvFullscreen?.addEventListener("click", () => {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    $mvPage?.requestFullscreen?.().catch(() => {});
  }
});
document.addEventListener("fullscreenchange", updateMvFullscreenIcon);
updateMvWindowIcon();
updateMvFullscreenIcon();

// 鼠标移动时显示控制层，播放中 2.8s 后自动隐藏
$mvPlayer?.addEventListener("mousemove", showMvUi);
$mvPlayer?.addEventListener("mouseenter", showMvUi);
$mvPlayer?.addEventListener("mouseleave", () => {
  if ($mvVideo && !$mvVideo.paused) hideMvUiNow();
});
$mvControls?.addEventListener("mouseenter", () => {
  if (mvHideTimer) clearTimeout(mvHideTimer);
});

document.addEventListener("keydown", (e) => {
  if (!mvOpen) return;
  if (e.key === "Escape") {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if ($mvPage?.classList.contains("mv-window-full")) {
      $mvPage.classList.remove("mv-window-full");
      return;
    }
    closeMvPage();
    return;
  }
  if (e.key === " ") {
    const t = e.target;
    const field = t && t.closest && t.closest("input, select, button, textarea");
    if (field) return;
    e.preventDefault();
    toggleMvPlay();
  }
});

$lyricToggle.addEventListener("click", () => {
  const open = $lyricPage.classList.toggle("open");
  $lyricToggle.classList.toggle("active", open);
  document.body.classList.toggle("lyric-mode", open);
  if (open) {
    activateLyricPage();
  } else {
    closeLyricPage();
    syncPvRunning();
    syncAiPvRunning();
  }
});
$cover.addEventListener("click", () => {
  const isOpen = $lyricPage.classList.toggle("open");
  $lyricToggle.classList.toggle("active", isOpen);
  document.body.classList.toggle("lyric-mode", isOpen);
  if (isOpen) {
    activateLyricPage();
  } else {
    closeLyricPage();
    syncPvRunning();
    syncAiPvRunning();
  }
});

// 小彩蛋：双击封面撒一把音符 / 星光，纯装饰，一点即散
$cover.addEventListener("dblclick", () => {
  const rect = $cover.getBoundingClientRect();
  if (!rect.width) return;
  const layer = document.createElement("div");
  layer.className = "cover-sparkle-layer";
  const chars = ["♪", "♫", "✨", "🎵", "✦"];
  for (let i = 0; i < 14; i++) {
    const s = document.createElement("span");
    s.className = "cover-sparkle";
    s.textContent = chars[i % chars.length];
    s.style.left = `${rect.left + rect.width * (0.15 + Math.random() * 0.7)}px`;
    s.style.top = `${rect.top + rect.height * (0.2 + Math.random() * 0.6)}px`;
    s.style.animationDelay = `${Math.random() * 0.25}s`;
    s.style.setProperty("--dx", `${(Math.random() - 0.5) * 90}px`);
    s.style.setProperty("--rot", `${(Math.random() - 0.5) * 120}deg`);
    s.style.fontSize = `${13 + Math.random() * 10}px`;
    layer.appendChild(s);
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 1400);
});

// 小彩蛋：深夜第一次启动提醒护耳，一天只出现一次
setTimeout(() => {
  try {
    const hour = new Date().getHours();
    if (hour < 22 && hour >= 2) return;
    const today = new Date().toLocaleDateString("zh-CN");
    if (localStorage.getItem("mlbox:night_tip") === today) return;
    localStorage.setItem("mlbox:night_tip", today);
    showToast("夜深了，把音量调低一点，耳朵也需要休息 🌙", "", 4200);
  } catch (e) {}
}, 2600);

// 播放栏喜欢按钮
$playerLikeBtn?.addEventListener("click", () => {
  if (state.index < 0 || !state.playlist[state.index]) return;
  toggleLike(state.playlist[state.index]);
});

// 播放栏收藏到歌单按钮
$playerCollectBtn?.addEventListener("click", () => {
  if (state.index < 0 || !state.playlist[state.index]) return;
  addSongToSelectedCollection(state.playlist[state.index]);
});

// 全屏切换（标题栏按钮）
const $fsBtn = document.getElementById("fullscreen-btn");
function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}
$fsBtn?.addEventListener("click", toggleFullscreen);

function updateFullscreenUI() {
  const isFs = !!document.fullscreenElement;
  document.body.classList.toggle("lrc-fullscreen", isFs);
  if ($fsBtn) {
    const use = $fsBtn.querySelector("use");
    if (use) use.setAttribute("href", isFs ? "#ico-compress" : "#ico-expand");
    $fsBtn.title = isFs ? "退出全屏" : "全屏";
  }
  syncMosaicAfterViewportChange();
}

// 全屏进出后视口尺寸变化：不重排墙面，只重新约束视差并让放大中的卡片重新居中
function syncMosaicAfterViewportChange() {
  if (!document.body.classList.contains("mosaic-mode")) return;
  document
    .querySelectorAll(".poster-wall, .film-wall")
    .forEach((wall) => {
      wall._centeredKey = "";
      wall._activeKey = "";
      syncTrackWallActive(wall);
    });
  document
    .querySelectorAll(".constellation-wall")
    .forEach((wall) => {
      wall._centeredKey = "";
      syncConstellationActive(wall, true);
    });
  document
    .querySelectorAll(".shelf-wall")
    .forEach((wall) => {
      wall._centeredKey = "";
      syncShelfActive(wall, true);
    });
  const apply = () => {
    const wall = getActiveWall();
    if (!wall || !wall.offsetWidth) return;
    const maxX = Math.max(0, wall.offsetWidth - window.innerWidth);
    const maxY = Math.max(0, wall.offsetHeight - window.innerHeight);
    const target = wallTarget(wall);
    target.x = Math.min(0, Math.max(-maxX, target.x));
    target.y = Math.min(0, Math.max(-maxY, target.y));
    if (mosaicExpandedTile) centerMosaicOnTile(mosaicExpandedTile);
    startMosaicRaf();
  };
  requestAnimationFrame(apply);
  setTimeout(apply, 120); // WebView2 退出全屏时视口尺寸更新略有延迟
}

document.addEventListener("fullscreenchange", updateFullscreenUI);

// ================= 歌词页：字体 & 字号 =================
let systemFontList = [];
let fontDropdownOpen = false;

function getStoredLrcFont() {
  return localStorage.getItem(LRC_FONT_KEY) || "";
}

// 各歌词样式独立记忆字号：key 加模式后缀；旧版只有一份全局值，作为首次回退
function lrcSizeKeyFor(mode = curVisMode) {
  return `${LRC_SIZE_KEY}:${mode}`;
}

function getStoredLrcSize(mode = curVisMode) {
  const own = parseInt(localStorage.getItem(lrcSizeKeyFor(mode)));
  if (!isNaN(own)) return own;
  const legacy = parseInt(localStorage.getItem(LRC_SIZE_KEY));
  return isNaN(legacy) ? DEFAULT_LRC_SIZE : legacy;
}

let customFontLoaded = false;
let customFontFace = null;

// 把字体应用到歌词，以及歌词页封面下的歌名/歌手
function applyLrcFont(fontFamily) {
  const family =
    fontFamily === CUSTOM_FONT_TOKEN
      ? customFontLoaded
        ? CUSTOM_FONT_FAMILY
        : ""
      : fontFamily;
  const targets = [
    document.getElementById("lyric-lines"),
    document.getElementById("lp-name"),
    document.getElementById("lp-artist"),
  ];
  targets.forEach((el) => {
    if (!el) return;
    el.style.fontFamily = family ? `"${family}", sans-serif` : "";
  });
  // Canvas 类样式（weave 等）的字体在 _resize 里缓存，字体变化不会触发
  // ResizeObserver，必须手动让它重新测量/重绘，否则切字体不立即生效
  if ($lyricPage?.classList.contains("open")) relayoutVisMode();
}

// 加载已导入的自定义字体文件（复制在应用数据目录，重启后依然可用）
async function loadCustomFont() {
  const path = localStorage.getItem(CUSTOM_FONT_KEY);
  if (!path) {
    customFontLoaded = false;
    return false;
  }
  try {
    const face = new FontFace(
      CUSTOM_FONT_FAMILY,
      `url(${convertFileSrc(path)})`,
    );
    face.display = "swap";
    await face.load();
    if (customFontFace) document.fonts.delete(customFontFace);
    document.fonts.add(face);
    customFontFace = face;
    customFontLoaded = true;
    return true;
  } catch (e) {
    console.warn("自定义字体加载失败:", e);
    customFontLoaded = false;
    return false;
  }
}

function updateCustomFontUI() {
  const $name = document.getElementById("custom-font-name");
  const $remove = document.getElementById("custom-font-remove-btn");
  const has = !!localStorage.getItem(CUSTOM_FONT_KEY);
  if ($name) {
    $name.textContent = has
      ? localStorage.getItem(CUSTOM_FONT_NAME_KEY) || "自定义字体"
      : "未导入";
  }
  if ($remove) $remove.style.display = has ? "" : "none";
}

// 自定义歌词页背景图：有图时歌词页显示图片，流体光斑隐藏，粒子/音频光效保留
function applyLyricBackground() {
  const path = localStorage.getItem(LYRIC_BG_KEY);
  const has = !!path;
  document.body.classList.toggle("lyric-bg-custom", has);
  document.documentElement.style.setProperty(
    "--lyric-bg-image",
    has ? `url("${convertFileSrc(path)}")` : "none",
  );
  const $name = document.getElementById("lyric-bg-name");
  const $remove = document.getElementById("lyric-bg-remove-btn");
  if ($name) {
    $name.textContent = has
      ? localStorage.getItem(LYRIC_BG_NAME_KEY) || "自定义背景"
      : "未设置";
  }
  if ($remove) $remove.style.display = has ? "" : "none";

  // 模糊与暗度
  const blur = getLyricBgBlur();
  const dim = getLyricBgDim();
  document.documentElement.style.setProperty("--lyric-bg-blur", `${blur}px`);
  document.documentElement.style.setProperty("--lyric-bg-dim", dim / 100);
  const $blurRange = document.getElementById("lyric-bg-blur-range");
  const $blurValue = document.getElementById("lyric-bg-blur-value");
  const $dimRange = document.getElementById("lyric-bg-dim-range");
  const $dimValue = document.getElementById("lyric-bg-dim-value");
  if ($blurRange) $blurRange.value = blur;
  if ($blurValue) $blurValue.textContent = blur + "px";
  if ($dimRange) $dimRange.value = dim;
  if ($dimValue) $dimValue.textContent = dim + "%";
}

function getLyricBgBlur() {
  const raw = localStorage.getItem(LYRIC_BG_BLUR_KEY);
  if (raw === null) return 8;
  const v = Number(raw);
  return Number.isFinite(v) ? Math.max(0, Math.min(40, v)) : 8;
}

function getLyricBgDim() {
  const raw = localStorage.getItem(LYRIC_BG_DIM_KEY);
  if (raw === null) return 45;
  const v = Number(raw);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 45;
}

document
  .getElementById("lyric-bg-blur-range")
  ?.addEventListener("input", (e) => {
    const v = Math.max(0, Math.min(40, Number(e.target.value) || 0));
    localStorage.setItem(LYRIC_BG_BLUR_KEY, String(v));
    document.documentElement.style.setProperty("--lyric-bg-blur", v + "px");
    const $value = document.getElementById("lyric-bg-blur-value");
    if ($value) $value.textContent = v + "px";
  });

document
  .getElementById("lyric-bg-dim-range")
  ?.addEventListener("input", (e) => {
    const v = Math.max(0, Math.min(100, Number(e.target.value) || 0));
    localStorage.setItem(LYRIC_BG_DIM_KEY, String(v));
    document.documentElement.style.setProperty("--lyric-bg-dim", v / 100);
    const $value = document.getElementById("lyric-bg-dim-value");
    if ($value) $value.textContent = v + "%";
  });

// ================= CDN 字体：第三方字体 CSS + 最近使用记录 =================
function getCdnFonts() {
  try {
    const list = JSON.parse(localStorage.getItem(CDN_FONTS_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveCdnFonts(list) {
  localStorage.setItem(
    CDN_FONTS_KEY,
    JSON.stringify(list.slice(0, CDN_FONT_MAX)),
  );
}

function cdnStyleId(url) {
  let hash = 0;
  for (let i = 0; i < url.length; i++) {
    hash = (hash * 31 + url.charCodeAt(i)) | 0;
  }
  return "mlbox-cdn-font-" + Math.abs(hash);
}

// 从 CSS 文本里解析字体族，过滤 sans-serif 等通用族
function extractFontFamilies(css) {
  const generic = new Set([
    "sans-serif",
    "serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "emoji",
  ]);
  const result = [];
  const re = /font-family\s*:\s*([^;}]+)/gi;
  let m;
  while ((m = re.exec(css))) {
    m[1]
      .split(",")
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
      .filter((s) => s && !generic.has(s.toLowerCase()))
      .forEach((s) => {
        if (!result.includes(s)) result.push(s);
      });
  }
  return result;
}

// 直链字体文件（而不是 CSS）时也能用：按扩展名生成等价的 @font-face
const FONT_FILE_RE = /\.(woff2|woff|ttf|otf|eot)$/i;
const FONT_FORMATS = {
  woff2: "woff2",
  woff: "woff",
  ttf: "truetype",
  otf: "opentype",
  eot: "embedded-opentype",
};

function urlPathname(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function isFontFileUrl(url) {
  return FONT_FILE_RE.test(urlPathname(url));
}

// 从字体文件地址推断字体族名：/fonts/SmileySans-Oblique.woff2 → SmileySans Oblique
function familyFromUrl(url) {
  const path = urlPathname(url);
  const name = decodeURIComponent(path.split("/").pop() || "");
  return name
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
}

function fontFaceFromFileUrl(url, family) {
  const ext = (urlPathname(url).match(FONT_FILE_RE) || [])[1] || "";
  const format = FONT_FORMATS[ext.toLowerCase()] || "";
  const src = `url("${url}")${format ? ` format("${format}")` : ""}`;
  return `@font-face{font-family:"${family}";src:${src};font-display:swap;}`;
}

// 第三方 CSS 里的字体地址常常是相对路径（如 url(./xxx.woff2)），
// 直接注入会按应用本地目录解析导致 404，必须按 CSS 地址补全成绝对地址
function absolutizeCssUrls(css, baseUrl) {
  // 部分字体服务在 CSS 开头带 BOM，直接注入会让第一条 @font-face 解析失败
  return String(css)
    .replace(/^\uFEFF/, "")
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (raw, _q, ref) => {
      const r = String(ref).trim();
      if (!r || /^(data:|blob:|https?:|\/\/|#)/i.test(r)) return raw;
      try {
        return `url("${new URL(r, baseUrl).href}")`;
      } catch {
        return raw;
      }
    });
}

// 注入后确认浏览器能真正取到字体（跨域 CDN 未开放 CORS 时会被拒绝）
async function cdnFontLoadable(family) {
  try {
    const faces = await Promise.race([
      document.fonts.load(`16px "${family}"`, "Aa"),
      new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
    ]);
    if (!faces) return true; // 超时不阻塞用户，按成功处理
    return faces.some((f) => f.status === "loaded");
  } catch {
    return false;
  }
}

function injectCdnFont(font) {
  if (!font || !font.css) return;
  // 老版本把字体二进制当成 CSS 存下来的记录，注入会污染样式表，直接跳过
  if (/[\uFFFD\u0000]/.test(font.css)) return;
  const id = cdnStyleId(font.url);
  let style = document.getElementById(id);
  if (!style) {
    style = document.createElement("style");
    style.id = id;
    document.head.appendChild(style);
  }
  // 老记录里可能还残留相对字体地址，注入时统一补全，避免重启后字体 404
  style.textContent = absolutizeCssUrls(font.css, font.url);
}

function removeCdnFontStyle(url) {
  document.getElementById(cdnStyleId(url))?.remove();
}

function applyCdnFont(font) {
  injectCdnFont(font);
  localStorage.setItem(LRC_FONT_KEY, font.family);
  applyLrcFont(font.family);
  renderCdnFontHistory();
  renderFontList(document.getElementById("lrc-font-search")?.value || "");
}

function renderCdnFontHistory() {
  const $box = document.getElementById("cdn-font-history");
  if (!$box) return;
  const list = getCdnFonts();
  const current = getStoredLrcFont();
  if (!list.length) {
    $box.innerHTML = '<span class="cdn-font-empty">暂无记录，添加后会出现在这里</span>';
    return;
  }
  $box.innerHTML = list
    .map((f, i) => {
      let host = "";
      try {
        host = new URL(f.url).host;
      } catch {
        host = "";
      }
      return `<div class="cdn-font-chip ${
        current === f.family ? "is-on" : ""
      }" data-idx="${i}" title="${escapeHtmlAttr(f.url)}">
        <span class="cdn-font-chip-name">${escapeHtmlAttr(f.family)}</span>
        ${host ? `<span class="cdn-font-chip-host">${escapeHtmlAttr(host)}</span>` : ""}
        <button class="cdn-font-chip-del" data-del="${i}" title="删除记录">×</button>
      </div>`;
    })
    .join("");
}

// 历史记录：点击应用 / 删除
document
  .getElementById("cdn-font-history")
  ?.addEventListener("click", (e) => {
    const $del = e.target.closest("[data-del]");
    const list = getCdnFonts();
    if ($del) {
      const idx = parseInt($del.dataset.del);
      const font = list[idx];
      if (!font) return;
      removeCdnFontStyle(font.url);
      const next = list.filter((_, i) => i !== idx);
      saveCdnFonts(next);
      if (getStoredLrcFont() === font.family) {
        localStorage.removeItem(LRC_FONT_KEY);
        applyLrcFont("");
      }
      renderCdnFontHistory();
      renderFontList(document.getElementById("lrc-font-search")?.value || "");
      tip("已删除 CDN 字体记录", "ok");
      return;
    }
    const $chip = e.target.closest(".cdn-font-chip");
    if ($chip) {
      const font = list[parseInt($chip.dataset.idx)];
      if (font) {
        applyCdnFont(font);
        tip("已切换到 " + font.family, "ok");
      }
    }
  });

// 添加 CDN 字体：地址可能是字体 CSS，也可能直接是字体文件，两种都要支持
document
  .getElementById("cdn-font-add-btn")
  ?.addEventListener("click", async () => {
    const url = document.getElementById("cdn-font-url")?.value.trim() || "";
    if (!/^https?:\/\//i.test(url)) {
      tip("请输入 http(s) 开头的字体 CSS 或字体文件地址", "err");
      return;
    }
    const $btn = document.getElementById("cdn-font-add-btn");
    if ($btn) $btn.disabled = true;
    try {
      let family =
        document.getElementById("cdn-font-family")?.value.trim() || "";
      let css = "";
      if (isFontFileUrl(url)) {
        // 情况一：直链字体文件，无需抓取文本，直接拼 @font-face
        if (!family) family = familyFromUrl(url);
        if (!family) throw new Error("无法从文件名识别字体名称，请填写字体名称");
        css = fontFaceFromFileUrl(url, family);
      } else {
        // 情况二：字体 CSS，抓取文本后把相对字体地址补全成绝对地址
        const raw = await httpGetText(url);
        if (!raw) throw new Error("空响应");
        css = absolutizeCssUrls(raw, url);
        if (!family) family = extractFontFamilies(css)[0] || "";
        if (!family) {
          // 情况三：地址没带字体扩展名，但返回的也不是 CSS，按字体文件处理
          if (/@font-face|font-family|@import/i.test(raw)) {
            throw new Error("未识别到字体名称，请填写字体名称后重试");
          }
          family = familyFromUrl(url);
          if (!family) throw new Error("无法识别字体名称，请填写字体名称后重试");
          css = fontFaceFromFileUrl(url, family);
        }
      }
      const font = { url, family, css, ts: Date.now() };
      const list = getCdnFonts().filter((f) => f.url !== url);
      list.unshift(font);
      saveCdnFonts(list);
      applyCdnFont(font);
      const $url = document.getElementById("cdn-font-url");
      const $family = document.getElementById("cdn-font-family");
      if ($url) $url.value = "";
      if ($family) $family.value = "";
      const ok = await cdnFontLoadable(family);
      tip(
        ok
          ? "CDN 字体已添加并应用"
          : "字体已保存，但浏览器加载失败：该地址可能没开放跨域(CORS)",
        ok ? "ok" : "err",
      );
    } catch (e) {
      tip("添加 CDN 字体失败：" + e, "err");
    } finally {
      if ($btn) $btn.disabled = false;
    }
  });

// 视觉歌词样式（Luminous/Tilt/Claddagh/Pendolo）用视口自适应字号，
// 这里把「侧栏字号」与「设置页缩放」合成一个系数，保证所有样式都能响应字号调整
function updateVisSizeFactor() {
  const $lyricLines = document.getElementById("lyric-lines");
  if (!$lyricLines) return;
  const factor =
    (getStoredLrcSize() / DEFAULT_LRC_SIZE) * getLyricScale();
  $lyricLines.style.setProperty(
    "--lrc-size-factor",
    String(Math.round(factor * 1000) / 1000),
  );
}

function getLrcGap() {
  const v = parseInt(localStorage.getItem(LYRIC_GAP_KEY));
  return isNaN(v) ? 30 : Math.min(60, Math.max(10, v));
}
function getLrcAlign() {
  return localStorage.getItem(LYRIC_ALIGN_KEY) || "center";
}
function getLrcWeight() {
  const v = parseInt(localStorage.getItem(LYRIC_WEIGHT_KEY));
  return isNaN(v) ? 500 : Math.min(800, Math.max(300, v));
}

function applyLrcLayout() {
  const gap = getLrcGap();
  const $lyricLines = document.getElementById("lyric-lines");
  // 同时写到根节点，保证任何窗口/容器内的歌词行都能继承到最新间距
  document.documentElement.style.setProperty("--lrc-line-gap", gap + "px");
  if (!$lyricLines) return;
  $lyricLines.style.setProperty("--lrc-line-gap", gap + "px");
  $lyricLines.style.textAlign = getLrcAlign();
  $lyricLines.style.setProperty("--lrc-weight", String(getLrcWeight()));
  // 间距变化后行高变了，立即重算滚动目标，避免停留旧位置
  flowPage?.refresh();
}

function applyLrcSize(size) {
  const $lyricLines = document.getElementById("lyric-lines");
  if (!$lyricLines) return;
  const scale = getLyricScale();
  const scaled = Math.round(size * scale);
  $lyricLines.style.setProperty("--lrc-scale", scale);
  $lyricLines.style.setProperty("--lrc-font-size", scaled + "px");
  applyLrcLayout();
  updateVisSizeFactor();
}

function applyCurrentLrcSize(size) {
  applyLrcSize(size);
}

function getCurrentLrcSize() {
  return getStoredLrcSize();
}

function getCurrentLrcSizeBounds() {
  return {
    min: MIN_LRC_SIZE,
    max: MAX_LRC_SIZE,
    key: lrcSizeKeyFor(curVisMode),
  };
}

function updateLrcFontNameDisplay() {
  // 竖版工具栏不显示字体名称，留空函数保持兼容
}

// 加载系统字体
async function loadSystemFonts() {
  if (systemFontList.length > 0) return systemFontList;
  if (window.queryLocalFonts) {
    try {
      const fonts = await window.queryLocalFonts();
      const familySet = new Set();
      fonts.forEach((f) => familySet.add(f.family));
      systemFontList = Array.from(familySet).sort((a, b) =>
        a.localeCompare(b, "zh-Hans-CN"),
      );
    } catch (e) {
      console.warn("queryLocalFonts 失败", e);
    }
  }
  // 后备列表
  if (systemFontList.length === 0) {
    systemFontList = [
      "Microsoft YaHei",
      "微软雅黑",
      "SimSun",
      "宋体",
      "SimHei",
      "黑体",
      "KaiTi",
      "楷体",
      "FangSong",
      "仿宋",
      "PingFang SC",
      "HarmonyOS Sans SC",
      "Source Han Sans CN",
      "Segoe UI",
      "Arial",
      "Times New Roman",
      "Consolas",
    ];
  }
  return systemFontList;
}

// 字体列表渲染优化：事件委托只绑一次 + 选中时只切 active 不重建 +
// 系统字体按帧分批追加，避免一次性 innerHTML 几百项（每项还要用自身字体
// 渲染）导致主线程卡顿
let fontListRenderToken = 0;
let fontListClickBound = false;
const FONT_RENDER_BATCH = 60;

function fontItemHtml(dataFont, active, label, extraTag, family) {
  const fam = family || dataFont;
  const familyStyle = fam ? `'${fam}', sans-serif` : "inherit";
  return `<div class="font-item ${active ? "active" : ""}" data-font="${dataFont}">
        <span style="font-family: ${familyStyle};">${label}</span>
        ${extraTag || ""}
        <svg class="icon font-check"><use href="#ico-check" /></svg>
    </div>`;
}

function renderFontList(filter = "") {
  const $list = document.getElementById("lrc-font-list");
  if (!$list) return;

  // 事件委托：整个列表只绑一次 click；选中时只切换 active 类，不再全量重建
  if (!fontListClickBound) {
    fontListClickBound = true;
    $list.addEventListener("click", (e) => {
      const item = e.target.closest(".font-item");
      if (!item) return;
      const font = item.dataset.font;
      if (font) {
        localStorage.setItem(LRC_FONT_KEY, font);
      } else {
        localStorage.removeItem(LRC_FONT_KEY);
      }
      applyLrcFont(font);
      updateLrcFontNameDisplay();
      const prev = $list.querySelector(".font-item.active");
      if (prev && prev !== item) prev.classList.remove("active");
      if (!item.classList.contains("active")) item.classList.add("active");
    });
  }

  // 作废上一次未完成的分批渲染（搜索 / 重新打开时）
  fontListRenderToken++;
  const myToken = fontListRenderToken;

  const currentFont = getStoredLrcFont();
  const lower = filter ? filter.toLowerCase() : "";
  const filtered = lower
    ? systemFontList.filter((f) => f.toLowerCase().includes(lower))
    : systemFontList;

  // 头部（默认 / 自定义 / CDN）数量少，一次性渲染
  let headHtml = fontItemHtml("", !currentFont, "默认");
  if (localStorage.getItem(CUSTOM_FONT_KEY)) {
    const customName = (
      localStorage.getItem(CUSTOM_FONT_NAME_KEY) || "自定义字体"
    ).replace(/[<>&"]/g, "");
    headHtml += fontItemHtml(
      CUSTOM_FONT_TOKEN,
      currentFont === CUSTOM_FONT_TOKEN,
      customName,
      "",
      CUSTOM_FONT_FAMILY,
    );
  }
  getCdnFonts().forEach((f) => {
    const fam = (f.family || "").replace(/[<>&"]/g, "");
    if (!fam) return;
    headHtml += fontItemHtml(
      f.family,
      currentFont === f.family,
      fam,
      '<span class="font-cdn-tag">CDN</span>',
    );
  });
  $list.innerHTML = headHtml;

  // 系统字体可能有几百项，每帧追加一批，把布局 + 字体光栅化分摊到多帧
  let i = 0;
  const appendBatch = () => {
    if (myToken !== fontListRenderToken) return;
    const frag = document.createDocumentFragment();
    const end = Math.min(i + FONT_RENDER_BATCH, filtered.length);
    for (; i < end; i++) {
      const font = filtered[i];
      const div = document.createElement("div");
      div.className = "font-item" + (font === currentFont ? " active" : "");
      div.dataset.font = font;
      div.innerHTML = `<span style="font-family: '${font}', sans-serif;">${font}</span><svg class="icon font-check"><use href="#ico-check" /></svg>`;
      frag.appendChild(div);
    }
    $list.appendChild(frag);
    if (i < filtered.length) requestAnimationFrame(appendBatch);
  };
  if (filtered.length) requestAnimationFrame(appendBatch);
}

function toggleFontDropdown(show) {
  const $dropdown = document.getElementById("lrc-font-dropdown");
  if (!$dropdown) return;
  fontDropdownOpen = show;
  $dropdown.classList.toggle("show", show);
  if (show) {
    (async () => {
      await loadSystemFonts();
      renderFontList(document.getElementById("lrc-font-search")?.value || "");
      setTimeout(() => document.getElementById("lrc-font-search")?.focus(), 50);
    })();
  }
}

// 字号调整
document.getElementById("lrc-font-smaller")?.addEventListener("click", () => {
  const bounds = getCurrentLrcSizeBounds();
  let size = getCurrentLrcSize();
  size = Math.max(bounds.min, size - LRC_SIZE_STEP);
  localStorage.setItem(bounds.key, size);
  applyCurrentLrcSize(size);
  relayoutVisMode();
});

document.getElementById("lrc-font-bigger")?.addEventListener("click", () => {
  const bounds = getCurrentLrcSizeBounds();
  let size = getCurrentLrcSize();
  size = Math.min(bounds.max, size + LRC_SIZE_STEP);
  localStorage.setItem(bounds.key, size);
  applyCurrentLrcSize(size);
  relayoutVisMode();
});

// 字号变化后视觉样式的布局依赖字号，需要重新测量
function relayoutVisMode() {
  if (curVisMode === "off" || curVisMode === "flow") return;
  if (!$lyricPage?.classList.contains("open")) return;
  applyVisMode(curVisMode);
}

// 字体按钮
document.getElementById("lrc-font-btn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleFontDropdown(!fontDropdownOpen);
});

// 字体搜索：防抖，避免每按一键就全量重建列表
let fontSearchTimer = 0;
document.getElementById("lrc-font-search")?.addEventListener("input", (e) => {
  clearTimeout(fontSearchTimer);
  fontSearchTimer = setTimeout(() => renderFontList(e.target.value), 120);
});

// 点击其他地方关闭下拉
document.addEventListener("click", (e) => {
  if (fontDropdownOpen && !e.target.closest(".lyric-font-select-wrap")) {
    toggleFontDropdown(false);
  }
});

// 设置页：上传 / 移除自定义字体
document
  .getElementById("custom-font-upload-btn")
  ?.addEventListener("click", async () => {
    try {
      const raw = await tauriInvoke("import_custom_font");
      if (!raw) return;
      const info = JSON.parse(raw);
      localStorage.setItem(CUSTOM_FONT_KEY, info.path);
      localStorage.setItem(CUSTOM_FONT_NAME_KEY, info.name || "自定义字体");
      localStorage.setItem(LRC_FONT_KEY, CUSTOM_FONT_TOKEN);
      const ok = await loadCustomFont();
      applyLrcFont(getStoredLrcFont());
      updateCustomFontUI();
      renderFontList(document.getElementById("lrc-font-search")?.value || "");
      tip(ok ? "自定义字体已应用" : "字体加载失败，请换一个文件", ok ? "ok" : "err");
    } catch (e) {
      tip("字体导入失败：" + e, "err");
    }
  });

document
  .getElementById("custom-font-remove-btn")
  ?.addEventListener("click", async () => {
    await tauriInvoke("remove_custom_font").catch(() => {});
    localStorage.removeItem(CUSTOM_FONT_KEY);
    localStorage.removeItem(CUSTOM_FONT_NAME_KEY);
    if (getStoredLrcFont() === CUSTOM_FONT_TOKEN) {
      localStorage.removeItem(LRC_FONT_KEY);
    }
    if (customFontFace) document.fonts.delete(customFontFace);
    customFontFace = null;
    customFontLoaded = false;
    applyLrcFont(getStoredLrcFont());
    updateCustomFontUI();
    renderFontList(document.getElementById("lrc-font-search")?.value || "");
    tip("已移除自定义字体", "ok");
  });

// 设置页：上传 / 移除歌词页背景图
document
  .getElementById("lyric-bg-upload-btn")
  ?.addEventListener("click", async () => {
    try {
      const raw = await tauriInvoke("import_custom_background");
      if (!raw) return;
      const info = JSON.parse(raw);
      localStorage.setItem(LYRIC_BG_KEY, info.path);
      localStorage.setItem(LYRIC_BG_NAME_KEY, info.name || "背景图");
      applyLyricBackground();
      tip("歌词页背景已更新", "ok");
    } catch (e) {
      tip("背景图导入失败：" + e, "err");
    }
  });

document
  .getElementById("lyric-bg-remove-btn")
  ?.addEventListener("click", async () => {
    await tauriInvoke("remove_custom_background").catch(() => {});
    localStorage.removeItem(LYRIC_BG_KEY);
    localStorage.removeItem(LYRIC_BG_NAME_KEY);
    applyLyricBackground();
    tip("已移除歌词页背景图", "ok");
  });

// 初始化应用
applyLyricBackground();
// 先把已保存的 CDN 字体样式注入，保证选中的 CDN 字体启动即可用
getCdnFonts().forEach(injectCdnFont);
renderCdnFontHistory();
applyLrcFont(getStoredLrcFont());
applyLrcSize(getStoredLrcSize());
updateLrcFontNameDisplay();
updateCustomFontUI();
// 悬浮歌词窗没有独立的歌词页入口，启动时就加载自定义字体
if (IS_FLOAT_WINDOW) {
  loadCustomFont().then(() => {
    if (getStoredLrcFont() === CUSTOM_FONT_TOKEN)
      applyLrcFont(CUSTOM_FONT_TOKEN);
  });
}

// 歌词页模式下，鼠标靠近底部弹出播放栏
const $hoverZone = document.getElementById("player-hover-zone");

function showPlayerBar() {
  if (
    !document.body.classList.contains("lyric-mode") &&
    !document.body.classList.contains("mosaic-mode")
  )
    return;
  document.body.classList.add("player-hover");
}

function hidePlayerBar() {
  document.body.classList.remove("player-hover");
}

$hoverZone.addEventListener("mouseenter", showPlayerBar);
$hoverZone.addEventListener("click", showPlayerBar);
let hideCursorTimer = null;
document.addEventListener("mousemove", (e) => {
  const lyric = document.body.classList.contains("lyric-mode");
  const mosaic = document.body.classList.contains("mosaic-mode");
  if (!lyric && !mosaic) return;
  // 音乐墙：鼠标在左侧歌单栏底部时不要弹出播放栏，否则会盖住最下面的网易云歌单
  const leftbar = document.getElementById("leftbar");
  const leftbarCollapsed = document.body.classList.contains("leftbar-collapsed");
  // 鼠标是否已经在 player 本体或 hover zone 上（player 弹出后要能正常交互）
  const player = document.getElementById("player");
  const hoverZoneRect = $hoverZone?.getBoundingClientRect();
  const playerRect = player?.getBoundingClientRect();
  const overPlayer =
    (hoverZoneRect &&
      e.clientY >= hoverZoneRect.top &&
      e.clientY <= hoverZoneRect.bottom &&
      e.clientX >= hoverZoneRect.left &&
      e.clientX <= hoverZoneRect.right) ||
    (playerRect &&
      e.clientY >= playerRect.top &&
      e.clientY <= playerRect.bottom &&
      e.clientX >= playerRect.left &&
      e.clientX <= playerRect.right);
  const overLeftbarBottom =
    !overPlayer &&
    mosaic &&
    !leftbarCollapsed &&
    leftbar &&
    e.clientX < leftbar.getBoundingClientRect().right &&
    e.clientY > window.innerHeight - 160;
  // 底部播放栏：歌词页与音乐墙都支持「靠近底部动画拉出」
  const threshold = 80;
  if (overLeftbarBottom) {
    hidePlayerBar();
  } else if (overPlayer || e.clientY > window.innerHeight - threshold) {
    showPlayerBar();
  } else if (e.clientY < window.innerHeight - 120) {
    hidePlayerBar();
  }
  if (!lyric) return;
  // 右侧工具栏（仅歌词页）
  const rightThreshold = 80;
  if (e.clientX > window.innerWidth - rightThreshold) {
    document.body.classList.add("toolbar-show");
  } else if (e.clientX < window.innerWidth - 180 && !fontDropdownOpen) {
    document.body.classList.remove("toolbar-show");
  }
  // 鼠标静止 3 秒后隐藏光标（工具栏展开时不隐藏）
  clearTimeout(hideCursorTimer);
  document.body.classList.remove("cursor-hidden");
  hideCursorTimer = setTimeout(() => {
    if (!document.body.classList.contains("toolbar-show")) {
      document.body.classList.add("cursor-hidden");
    }
  }, 3000);
});

// 注意：这里不再有"滚动时临时关闭 backdrop-filter"的全局监听。
// 旧实现会在每次滚动开始/停止时增删 body.is-scrolling，触发整文档样式重算
// 和模糊层的销毁/重建，滚动中稍一停顿就重复一次，比一直开着模糊更卡。

document.getElementById("refresh-btn").addEventListener("click", () => {
  if (state.curType === "local") {
    refreshLocalFolder();
    return;
  }
  if (!state.curId) {
    tip("当前没有可刷新的歌单~", "err");
    return;
  }
  tip("正在重新请求接口刷新…");
  parseAndLoad(state.curType, state.curId, true);
});

// 网易云歌单详情入口：收藏 / 评论 / 收藏者 / 编辑 / 删除
document.getElementById("ne-playlist-btn")?.addEventListener("click", () => {
  const first = state.playlist[0];
  const isNetease = (first?.url || "").startsWith("netease-url:");
  if (state.curType !== "playlist" || !state.curId || !isNetease) {
    tip("当前不是网易云歌单，无法查看歌单详情", "err");
    return;
  }
  openPlaylistDetail(state.curId);
});

// 首页「发现」与搜索页「热搜」
document.getElementById("home-discover-btn")?.addEventListener("click", () => openDiscover());
document.getElementById("search-hot-btn")?.addEventListener("click", () => openHotSearch());

// 账号卡片：听歌排行 / 云盘 / 关注 / 粉丝
document.getElementById("ne-user-center-btn")?.addEventListener("click", () => openUserCenter());

if ($modeBtn) {
  $modeBtn.addEventListener("click", cycleMode);
  $modeIcon.setAttribute("href", `#ico-${modeIcons[state.mode]}`);
  $modeBtn.title = modeTips[state.mode];
}

if ($spedBtn) {
  $spedBtn.addEventListener("click", cycleSpeed);
}
restoreSpeed();

// 十个小彩蛋：只挂轻量事件，不参与播放主流程
initEasterEggs({
  toast: showToast,
  isPlaying: () => nativePlaying || !audio.paused,
  hasStarted: () => state.index >= 0 && !!state.playlist[state.index],
});

// ================= 音频输出设备 =================
const AUDIO_OUTPUT_KEY = "mlbox:audio_output_device";
const AUDIO_OUTPUT_POLL_MS = 3000;
let lastDefaultOutputName = "";
let lastAudioOutputDevices = [];
let audioOutputPolling = false;
let audioOutputTimer = null;
let outputReconnectTimer = 0;
let outputPollTicks = 0;

function normalizeOutputName(name) {
  return String(name || "")
    .replace(/（当前默认）$/, "")
    .replace(/（默认）$/, "")
    .trim();
}

function savedOutputName() {
  return normalizeOutputName(localStorage.getItem(AUDIO_OUTPUT_KEY) || "");
}

function fillAudioOutputOptions(devices = [], defaultName = "") {
  if (!$audioOutputDevice) return;
  const pinned = savedOutputName();
  const def = normalizeOutputName(defaultName);
  $audioOutputDevice.innerHTML = "";
  const auto = document.createElement("option");
  auto.value = "";
  auto.textContent = "系统默认设备（自动跟随）";
  $audioOutputDevice.appendChild(auto);
  for (const raw of devices) {
    const name = normalizeOutputName(raw);
    if (!name || name === "系统默认设备") continue;
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name === def ? `${name}（当前默认）` : name;
    $audioOutputDevice.appendChild(option);
  }
  $audioOutputDevice.value =
    pinned && devices.some((name) => normalizeOutputName(name) === pinned) ? pinned : "";
}

async function readAudioOutputSnapshot() {
  try {
    const snap = await tauriInvoke("audio_output_snapshot");
    return {
      defaultName: normalizeOutputName(snap?.default_name || ""),
      devices: (Array.isArray(snap?.devices) ? snap.devices : [])
        .map(normalizeOutputName)
        .filter((name) => name && name !== "系统默认设备"),
    };
  } catch (_) {
    const list = await tauriInvoke("audio_list_output_devices").catch(() => []);
    const devices = (Array.isArray(list) ? list : [])
      .map(normalizeOutputName)
      .filter((name) => name && name !== "系统默认设备");
    const def = normalizeOutputName((list || [])[0] || "");
    return { defaultName: def, devices };
  }
}

async function ensureOutputSourceReady() {
  const ref = activeAudioRef;
  if (!ref) return true;
  if (ref.path) return true;
  if (!ref.cacheKey) return false;
  if (await tauriInvoke("audio_cache_wait", { key: ref.cacheKey, timeoutMs: 0 }).catch(() => false)) {
    return true;
  }
  tip("新输出已接入，正在为当前歌曲准备断点…", "ok");
  return await tauriInvoke("audio_cache_wait", {
    key: ref.cacheKey,
    timeoutMs: 15000,
  }).catch(() => false);
}

async function reconnectPlaybackToOutput() {
  if (IS_FLOAT_WINDOW || IS_PV_WALL) return;
  if (biliMediaActive || state.index < 0 || !state.playlist[state.index]) return;
  if (isPlaybackPlaying()) {
    const idx = state.index;
    const ready = await ensureOutputSourceReady();
    if (state.index !== idx || !isPlaybackPlaying()) return;
    if (!ready) {
      outputReloadPending = true;
      tip("当前歌曲还在缓冲，新输出会在下一首生效", "ok");
      return;
    }
    pendingOutputResume = {
      idx,
      pos: Math.max(0, getPlayerPositionMs() / 1000 - 0.15),
    };
    outputReloadPending = false;
    playSong(idx, { keepHistory: true, silentReload: true });
    return;
  }
  if (nativePlaying || nativePaused) {
    outputReloadPending = true;
  }
}

function scheduleOutputReconnect(delay = 800) {
  clearTimeout(outputReconnectTimer);
  outputReconnectTimer = setTimeout(() => {
    reconnectPlaybackToOutput();
  }, delay);
}

async function initAudioOutputDevices() {
  if (!$audioOutputDevice) return;
  try {
    const { defaultName, devices } = await readAudioOutputSnapshot();
    lastDefaultOutputName = defaultName;
    lastAudioOutputDevices = devices;
    const pinned = savedOutputName();
    if (pinned && !devices.some((name) => normalizeOutputName(name) === pinned)) {
      localStorage.removeItem(AUDIO_OUTPUT_KEY);
      await tauriInvoke("audio_set_output_device", { name: "" }).catch(() => {});
    } else if (pinned) {
      await tauriInvoke("audio_set_output_device", { name: pinned }).catch(() => {});
    }
    fillAudioOutputOptions(devices, defaultName);
  } catch (_) {}
  setTimeout(() => {
    startAudioOutputPolling();
  }, 1500);
}

// 设备轮询跟着窗口可见性启停：窗口在后台时不发 IPC、不占主线程
function startAudioOutputPolling() {
  if (audioOutputTimer || IS_FLOAT_WINDOW || IS_PV_WALL) return;
  if (document.hidden || !$audioOutputDevice) return;
  pollAudioOutput();
  audioOutputTimer = setInterval(pollAudioOutput, AUDIO_OUTPUT_POLL_MS);
}

function stopAudioOutputPolling() {
  if (!audioOutputTimer) return;
  clearInterval(audioOutputTimer);
  audioOutputTimer = null;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopAudioOutputPolling();
  else startAudioOutputPolling();
});

async function pollAudioOutput(forceList = false) {
  if (document.hidden) return;
  if (!$audioOutputDevice || audioOutputPolling || IS_FLOAT_WINDOW || IS_PV_WALL) return;
  audioOutputPolling = true;
  try {
    const quick = await tauriInvoke("audio_default_output_device").catch(() => null);
    const quickName = quick === null ? "" : normalizeOutputName(quick);
    outputPollTicks += 1;
    const prevDefault = lastDefaultOutputName;
    const needList =
      forceList ||
      !lastAudioOutputDevices.length ||
      !quickName ||
      quickName !== prevDefault ||
      outputPollTicks % 5 === 0;
    if (!needList) {
      lastDefaultOutputName = quickName;
      return;
    }

    const { defaultName, devices } = await readAudioOutputSnapshot();
    const def = defaultName || quickName;
    const prevDevices = lastAudioOutputDevices;
    const defaultChanged = !!def && def !== prevDefault;
    const added = devices.filter((name) => !prevDevices.includes(name));
    const pinned = savedOutputName();

    lastDefaultOutputName = def;
    lastAudioOutputDevices = devices;

    if (!prevDefault && !prevDevices.length) {
      fillAudioOutputOptions(devices, def);
      return;
    }
    if (defaultChanged || added.length) fillAudioOutputOptions(devices, def);

    if (pinned && !devices.some((name) => normalizeOutputName(name) === pinned)) {
      localStorage.removeItem(AUDIO_OUTPUT_KEY);
      await tauriInvoke("audio_set_output_device", { name: "" }).catch(() => {});
      if ($audioOutputDevice) $audioOutputDevice.value = "";
      tip(`「${pinned}」已断开，自动切回系统默认输出`, "ok");
      scheduleOutputReconnect(600);
      return;
    }

    if (defaultChanged && !pinned) {
      tip(`检测到系统输出切换：${def}，正在接通`, "ok");
      scheduleOutputReconnect(900);
    } else if (added.length && !pinned && !defaultChanged) {
      tip(`检测到新输出设备：${added.join("、")}`, "ok");
    }
  } catch (_) {
  } finally {
    audioOutputPolling = false;
  }
}

$audioOutputDevice?.addEventListener("change", async () => {
  const name = normalizeOutputName($audioOutputDevice.value);
  try {
    await tauriInvoke("audio_set_output_device", { name });
    if (name) localStorage.setItem(AUDIO_OUTPUT_KEY, name);
    else localStorage.removeItem(AUDIO_OUTPUT_KEY);
    fillAudioOutputOptions(lastAudioOutputDevices, lastDefaultOutputName);
    tip(name ? `已固定输出到「${name}」` : "已改为跟随系统默认输出", "ok");
    scheduleOutputReconnect(300);
  } catch (err) {
    tip(`切换输出设备失败：${err}`, "err");
  }
});

document.getElementById("audio-output-refresh-btn")?.addEventListener("click", async () => {
  lastDefaultOutputName = "";
  lastAudioOutputDevices = [];
  await pollAudioOutput(true);
  tip("已重新检测输出设备", "ok");
});

initAudioOutputDevices();

// ================= 历史（本地缓存歌单） =================
$historyBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  $historyPanel.classList.toggle("open");
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".ph-right")) $historyPanel.classList.remove("open");
});

function getHistory() {
  return readJSON(HIST_KEY, []);
}

function addHistory(type, id, songs) {
  let hist = getHistory().filter((h) => !(h.type === type && h.id === id));
  hist.unshift({
    type,
    id,
    title: makeTitle(songs),
    count: songs.length,
    time: Date.now(),
  });
  hist = hist.slice(0, 30);
  localStorage.setItem(HIST_KEY, JSON.stringify(hist));
  renderHistory();
}

function removeHistory(type, id) {
  const hist = getHistory().filter((h) => !(h.type === type && h.id === id));
  localStorage.setItem(HIST_KEY, JSON.stringify(hist));
  localStorage.removeItem(listKey(type, id));
  renderHistory();
}

function renderHistory() {
  const hist = getHistory();
  $historyList.innerHTML = "";
  if (!hist.length) {
    $historyEmpty.style.display = "block";
    return;
  }
  $historyEmpty.style.display = "none";

  hist.forEach((h) => {
    const item = document.createElement("div");
    item.className = "hist-item";

    const info = document.createElement("div");
    info.className = "hi-info";
    const nm = document.createElement("div");
    nm.className = "hi-name";
    nm.textContent = h.title;
    const sub = document.createElement("div");
    sub.className = "hi-sub";
    sub.textContent = `${h.count} 首 · ${h.type === "album" ? "专辑" : "歌单"}`;
    info.append(nm, sub);

    const del = document.createElement("button");
    del.className = "hi-del";
    del.innerHTML = svgIcon("trash");
    del.title = "删除缓存";
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      removeHistory(h.type, h.id);
    });

    item.append(info, del);
    item.addEventListener("click", () => {
      $historyPanel.classList.remove("open");
      state.curType = h.type;
      state.curId = h.id;
      const cached = readJSON(listKey(h.type, h.id), null);
      if (cached && cached.length) {
        applyPlaylist(cached, makeTitle(cached));
        tip(`已从本地缓存加载 ${cached.length} 首`, "ok");
      } else {
        tip("缓存已失效，重新请求接口…");
        parseAndLoad(h.type, h.id, true);
      }
    });

    $historyList.appendChild(item);
  });
}

// ================= 禁用右键菜单 =================
document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

// ================= 搜索 =================
const $search = document.getElementById("search-page-input");
const $searchList = document.getElementById("search-list");
const $searchEmpty = document.getElementById("search-empty");
const $searchCount = document.getElementById("search-count");
const $searchTitle = document.getElementById("search-title");
const $searchSubtitle = document.getElementById("search-subtitle");
const $searchTabs = document.getElementById("search-tabs");
const $searchSources = document.getElementById("search-sources");
const $searchPlaylistList = document.getElementById("search-playlist-list");
const $searchMvList = document.getElementById("search-mv-list");
const $searchBiliList = document.getElementById("search-bili-list");
let searchTimer = null;
let searchResults = [];
let searchKeyword = "";
let searchOffset = 0;
let searchLoading = false;
let searchHasMore = true;
let searchKind = "song"; // song | playlist | mv | bili
let searchPlaylists = [];
let searchPlaylistOffset = 0;
let searchPlaylistLoading = false;
let searchPlaylistHasMore = true;
let searchMvs = [];
let searchMvOffset = 0;
let searchMvLoading = false;
let searchMvHasMore = true;
let searchBilis = [];
let searchBiliPage = 1;
let searchBiliLoading = false;
let searchBiliHasMore = true;
let searchErr = { song: "", playlist: "", mv: "", bili: "" };
const SEARCH_PAGE_SIZE = 30;
const SEARCH_CARD_PAGE_SIZE = 24;

// 搜索源切换：网易云、音乐源插件、B站同级并列
function renderSearchSources() {
  if (!$searchSources) return;
  const isBili = searchSource === "bili";
  const isQishui = searchSource === "qishui";
  $searchSources.hidden = false;
  // B 站是独立视频源，没有单曲/歌单/MV 之分；插件音源只保留单曲
  if ($searchTabs) $searchTabs.style.display = isBili || isQishui ? "none" : "";
  $searchTabs?.querySelectorAll(".search-tab").forEach((btn) => {
    const hide =
      !isBili &&
      !isQishui &&
      musicProviders.length > 0 &&
      searchSource !== "wyy" &&
      btn.dataset.kind !== "song";
    btn.style.display = hide ? "none" : "";
  });
  $searchSources.innerHTML = "";
  const sources = [
    { plugin_id: "wyy", id: "wyy", name: "网易云音乐" },
    { plugin_id: "qishui", id: "qishui", name: "汽水音乐" },
    ...musicProviders,
    { plugin_id: "bili", id: "bili", name: "B站" },
  ];
  for (const source of sources) {
    const btn = document.createElement("button");
    btn.className = `search-source-btn${source.plugin_id === searchSource ? " active" : ""}`;
    const label = document.createElement("span");
    label.textContent = source.name;
    const badge = document.createElement("span");
    badge.className = "search-source-badge";
    badge.textContent = source.id;
    btn.append(label, badge);
    btn.addEventListener("click", () => setSearchSource(source.plugin_id));
    $searchSources.appendChild(btn);
  }
}

function setSearchSource(pluginId) {
  if (searchSource === pluginId) return;
  searchSource = pluginId;
  localStorage.setItem("mlbox:search_source", searchSource);
  renderSearchSources();
  setSearchKind(searchSource === "bili" ? "bili" : "song", true);
  if (searchKeyword) doSearch(searchKeyword);
}

function setSearchKind(kind, silent = false) {
  const provider = currentSearchProvider();
  if (searchSource === "bili") kind = "bili";
  else if (searchSource === "qishui") kind = "song";
  else if (provider && kind !== "song") kind = "song";
  if (
    kind !== "song" &&
    kind !== "playlist" &&
    kind !== "mv" &&
    kind !== "bili"
  )
    return;
  searchKind = kind;
  $searchTabs?.querySelectorAll(".search-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.kind === kind);
  });
  refreshSearchView();
  if (silent) return;
  // 首屏已并行预取过；只有切到空标签时才补一次
  if (kind === "playlist" && !searchPlaylists.length) loadMoreSearchPlaylists();
  if (kind === "mv" && !searchMvs.length) loadMoreSearchMvs();
  if (kind === "bili" && !searchBilis.length) loadMoreSearchBilis();
}

function doSearch(keyword) {
  keyword = keyword.trim();
  if (!keyword) return;

  searchKeyword = keyword;
  if ($search) $search.value = keyword;
  pushSearchHistory(keyword);
  updateSearchHistoryVisibility();
  searchOffset = 0;
  searchResults = [];
  searchHasMore = true;
  searchLoading = false;
  searchPlaylistOffset = 0;
  searchPlaylists = [];
  searchPlaylistHasMore = true;
  searchPlaylistLoading = false;
  searchMvOffset = 0;
  searchMvs = [];
  searchMvHasMore = true;
  searchMvLoading = false;
  searchBiliPage = 1;
  searchBilis = [];
  searchBiliHasMore = true;
  searchBiliLoading = false;
  searchErr = { song: "", playlist: "", mv: "", bili: "" };

  showPage("search");
  destroySongView($searchList);
  $searchList.innerHTML = "";
  $searchPlaylistList.innerHTML = "";
  $searchMvList.innerHTML = "";
  if ($searchBiliList) $searchBiliList.innerHTML = "";
  $searchTitle.textContent = "搜索结果";
  const provider = currentSearchProvider();
  $searchSubtitle.textContent = provider
    ? `关键词：${keyword} · ${provider.name}`
    : searchSource === "bili"
      ? `关键词：${keyword} · B站`
      : `关键词：${keyword}`;
  $searchEmpty.style.display = "flex";
  $searchEmpty.querySelector("p").textContent = "搜索中...";
  $searchCount.textContent = "0 首";

  if (searchSource === "qishui") {
    setSearchKind("song", true);
    loadQishuiSearch(true);
    return;
  }

  // B 站是独立视频源，只搜视频
  if (searchSource === "bili") {
    setSearchKind("bili", true);
    loadMoreSearchBilis();
    return;
  }

  setSearchKind("song", true);
  if (provider) {
    loadProviderSearch(true);
    return;
  }
  // 一次搜索并行拉取单曲/歌单/MV，点顶部标签即可切换
  loadMoreSearchResults();
  loadMoreSearchPlaylists();
  loadMoreSearchMvs();
}

async function loadQishuiSearch(reset = false) {
  if (!searchKeyword) return;
  if (searchLoading || (!reset && !searchHasMore)) return;
  searchLoading = true;
  if (reset) {
    searchOffset = 0;
    searchHasMore = true;
    searchResults = [];
    searchErr.song = "";
    destroySongView($searchList);
    $searchList.innerHTML = "";
  }
  try {
    const raw = await tauriInvoke("qishui_search", {
      keyword: searchKeyword,
      limit: SEARCH_PAGE_SIZE,
      offset: searchOffset,
    });
    const data = JSON.parse(raw || "[]");
    if (!Array.isArray(data) || data.length === 0) {
      searchHasMore = false;
    } else {
      const mapped = data.map((song) => ({ ...song, source: "qishui" }));
      await Promise.all(
        mapped.map(async (song) => {
          if (!song.pic) return;
          try {
            const proxied = await tauriInvoke("qishui_proxy_image", { url: song.pic });
            if (proxied) song.pic = proxied;
          } catch (_) {}
        }),
      );
      searchResults = searchResults.concat(mapped);
      searchOffset += mapped.length;
      if (mapped.length < SEARCH_PAGE_SIZE) searchHasMore = false;
    }
    $searchTitle.textContent = `搜索：${searchKeyword}`;
    $searchSubtitle.textContent = `关键词：${searchKeyword} · 汽水音乐`;
    $searchCount.textContent = `${searchResults.length} 首`;
    $searchEmpty.style.display = searchResults.length ? "none" : "flex";
    if (!searchResults.length) {
      $searchEmpty.querySelector("p").textContent = "没有找到相关歌曲";
    }
    renderSearchResults();
  } catch (err) {
    if (searchOffset === 0) searchErr.song = `汽水音乐搜索失败：${err}`;
    searchHasMore = false;
    refreshSearchView();
  } finally {
    searchLoading = false;
  }
}

// 插件音源搜索：page 由 offset 换算
async function loadProviderSearch(reset = false) {
  const provider = currentSearchProvider();
  if (!provider || !searchKeyword) return;
  if (searchLoading || (!reset && !searchHasMore)) return;
  searchLoading = true;
  if (reset) {
    searchOffset = 0;
    searchHasMore = true;
    searchResults = [];
    searchErr.song = "";
    destroySongView($searchList);
    $searchList.innerHTML = "";
    $searchEmpty.style.display = "none";
    $searchCount.textContent = "0 首";
  }
  try {
    const page = Math.floor(searchOffset / SEARCH_PAGE_SIZE) + 1;
    const raw = await musicProviderCall(provider, "search", {
      keyword: searchKeyword,
      page,
      pagesize: SEARCH_PAGE_SIZE,
    });
    let data;
    try {
      data = JSON.parse(raw || "[]");
    } catch {
      throw new Error("返回数据异常");
    }
    if (!Array.isArray(data) || data.length === 0) {
      searchHasMore = false;
    } else {
      const mapped = data.map((song) => ({
        ...song,
        source: song.source || provider.id,
        provider: provider.plugin_id,
        duration: Number(song.duration) || 0,
      }));
      searchResults = searchResults.concat(mapped);
      searchOffset += mapped.length;
      if (mapped.length < SEARCH_PAGE_SIZE) searchHasMore = false;
      $searchTitle.textContent = `搜索：${searchKeyword}`;
      $searchEmpty.style.display = "none";
      renderSearchResults();
    }
  } catch (err) {
    if (searchOffset === 0) searchErr.song = `搜索失败：${err}`;
  } finally {
    searchLoading = false;
    refreshSearchView();
  }
}

function loadMoreSearchResults() {
  if (!searchKeyword) return;
  if (searchSource === "qishui") {
    loadQishuiSearch(false);
    return;
  }
  if (currentSearchProvider()) {
    loadProviderSearch(false);
    return;
  }
  if (searchLoading || !searchHasMore) return;
  searchLoading = true;

  tauriInvoke("netease_search", {
    keyword: searchKeyword,
    limit: SEARCH_PAGE_SIZE,
    offset: searchOffset,
  })
    .then((txt) => {
      let data;
      try {
        data = JSON.parse(txt);
      } catch (e) {
        if (searchOffset === 0) searchErr.song = "搜索失败：返回数据异常";
        searchLoading = false;
        refreshSearchView();
        return;
      }
      if (!Array.isArray(data) || data.length === 0) {
        searchHasMore = false;
        searchLoading = false;
        refreshSearchView();
        return;
      }

      searchResults = searchResults.concat(data);
      searchOffset += data.length;
      if (data.length < SEARCH_PAGE_SIZE) {
        searchHasMore = false;
      }

      searchErr.song = "";
      $searchTitle.textContent = `搜索：${searchKeyword}`;
      renderSearchResults();

      // 异步补全缺失封面（补到后直接更新对应行的封面）
      data.forEach((song) => {
        if (!song.pic && song.url && song.url.startsWith("netease-url:")) {
          const id = song.url.replace("netease-url:", "");
          tauriInvoke("netease_api", { type: "song", id })
            .then((txt) => {
              const arr = JSON.parse(txt);
              if (Array.isArray(arr) && arr[0] && arr[0].pic) {
                song.pic = arr[0].pic;
                const key = songKey(song);
                $searchList.querySelectorAll(".song").forEach((row) => {
                  if (row.dataset.key !== key) return;
                  const img = row.querySelector(".s-cover img");
                  if (img) img.src = mosaicPicUrl(song.pic, 80);
                });
              }
            })
            .catch(() => {});
        }
      });

      searchLoading = false;
    })
    .catch((err) => {
      if (searchOffset === 0) searchErr.song = `搜索失败：${err}`;
      searchLoading = false;
      refreshSearchView();
    });
}

// 歌单结果：与单曲并行请求，滚动到底自动加载更多
function loadMoreSearchPlaylists() {
  if (!searchKeyword || searchPlaylistLoading || !searchPlaylistHasMore) return;
  searchPlaylistLoading = true;
  refreshSearchView();

  tauriInvoke("netease_search_playlists", {
    keyword: searchKeyword,
    limit: SEARCH_CARD_PAGE_SIZE,
    offset: searchPlaylistOffset,
  })
    .then((txt) => {
      let data;
      try {
        data = JSON.parse(txt);
      } catch (e) {
        if (searchPlaylistOffset === 0) searchErr.playlist = "搜索失败：返回数据异常";
        searchPlaylistLoading = false;
        refreshSearchView();
        return;
      }
      if (!Array.isArray(data) || data.length === 0) {
        searchPlaylistHasMore = false;
        searchPlaylistLoading = false;
        refreshSearchView();
        return;
      }

      searchPlaylists = searchPlaylists.concat(data);
      searchPlaylistOffset += data.length;
      if (data.length < SEARCH_CARD_PAGE_SIZE) searchPlaylistHasMore = false;

      searchErr.playlist = "";
      renderSearchPlaylists();
      searchPlaylistLoading = false;
      refreshSearchView();
    })
    .catch((err) => {
      if (searchPlaylistOffset === 0) searchErr.playlist = `搜索失败：${err}`;
      searchPlaylistLoading = false;
      refreshSearchView();
    });
}

// MV 结果：只展示卡片，视频页暂未实现
function loadMoreSearchMvs() {
  if (!searchKeyword || searchMvLoading || !searchMvHasMore) return;
  searchMvLoading = true;
  refreshSearchView();

  tauriInvoke("netease_search_mvs", {
    keyword: searchKeyword,
    limit: SEARCH_CARD_PAGE_SIZE,
    offset: searchMvOffset,
  })
    .then((txt) => {
      let data;
      try {
        data = JSON.parse(txt);
      } catch (e) {
        if (searchMvOffset === 0) searchErr.mv = "搜索失败：返回数据异常";
        searchMvLoading = false;
        refreshSearchView();
        return;
      }
      if (!Array.isArray(data) || data.length === 0) {
        searchMvHasMore = false;
        searchMvLoading = false;
        refreshSearchView();
        return;
      }

      searchMvs = searchMvs.concat(data);
      searchMvOffset += data.length;
      if (data.length < SEARCH_CARD_PAGE_SIZE) searchMvHasMore = false;

      searchErr.mv = "";
      renderSearchMvs();
      searchMvLoading = false;
      refreshSearchView();
    })
    .catch((err) => {
      if (searchMvOffset === 0) searchErr.mv = `搜索失败：${err}`;
      searchMvLoading = false;
      refreshSearchView();
    });
}

// B 站视频结果：卡片展示，点击进视频页，右键加入播放列表
function loadMoreSearchBilis() {
  if (!searchKeyword || searchBiliLoading || !searchBiliHasMore) return;
  searchBiliLoading = true;
  refreshSearchView();

  tauriInvoke("bilibili_search", {
    keyword: searchKeyword,
    page: searchBiliPage,
  })
    .then((txt) => {
      let data;
      try {
        data = JSON.parse(txt);
      } catch (e) {
        if (searchBiliPage === 1) searchErr.bili = "搜索失败：返回数据异常";
        searchBiliLoading = false;
        refreshSearchView();
        return;
      }
      if (!Array.isArray(data) || data.length === 0) {
        searchBiliHasMore = false;
        searchBiliLoading = false;
        refreshSearchView();
        return;
      }
      searchBilis = searchBilis.concat(data);
      searchBiliPage += 1;
      if (data.length < 20) searchBiliHasMore = false;
      searchErr.bili = "";
      renderSearchBilis();
      searchBiliLoading = false;
      refreshSearchView();
    })
    .catch((err) => {
      if (searchBiliPage === 1) searchErr.bili = `搜索失败：${err}`;
      searchBiliLoading = false;
      refreshSearchView();
    });
}

function renderSearchBilis() {
  if (!$searchBiliList) return;
  $searchBiliList.innerHTML = "";
  searchBilis.forEach((item) => {
    const card = document.createElement("div");
    card.className = "search-card mv";
    card.title = item.name;

    const cover = document.createElement("div");
    cover.className = "search-card-cover";
    if (item.cover) cover.style.backgroundImage = `url('${item.cover}')`;

    if (item.duration) {
      const badge = document.createElement("span");
      badge.className = "search-card-badge";
      badge.textContent = fmtTime(item.duration);
      cover.appendChild(badge);
    }

    const info = document.createElement("div");
    info.className = "search-card-info";
    const name = document.createElement("div");
    name.className = "search-card-name";
    name.textContent = item.name;
    const sub = document.createElement("div");
    sub.className = "search-card-sub";
    sub.textContent = item.artist || "未知 UP 主";
    info.append(name, sub);
    card.append(cover, info);

    card.addEventListener("click", () => {
      openMvPage({
        id: item.bvid || item.id,
        name: item.name,
        artist: item.artist,
        cover: item.cover,
        source: "bili",
      });
    });
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showBiliContextMenu(e.clientX, e.clientY, item);
    });
    $searchBiliList.appendChild(card);
  });
}

// 极简右键菜单：只服务 B 站搜索结果
let biliCtxEl = null;
function hideBiliContextMenu() {
  if (biliCtxEl) {
    biliCtxEl.remove();
    biliCtxEl = null;
  }
}

function showBiliContextMenu(x, y, item) {
  hideBiliContextMenu();
  const menu = document.createElement("div");
  menu.className = "bili-ctx";
  const actions = [
    [
      "播放视频",
      () =>
        openMvPage({
          id: item.bvid || item.id,
          name: item.name,
          artist: item.artist,
          cover: item.cover,
          source: "bili",
        }),
    ],
    ["添加到播放列表", () => addBiliToPlaylist(item)],
  ];
  actions.forEach(([label, fn]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bili-ctx-item";
    btn.textContent = label;
    btn.addEventListener("click", () => {
      hideBiliContextMenu();
      fn();
    });
    menu.appendChild(btn);
  });
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  let left = x;
  let top = y;
  if (left + rect.width > window.innerWidth - 8) {
    left = window.innerWidth - rect.width - 8;
  }
  if (top + rect.height > window.innerHeight - 8) {
    top = window.innerHeight - rect.height - 8;
  }
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
  biliCtxEl = menu;
}

document.addEventListener("click", (e) => {
  if (biliCtxEl && !biliCtxEl.contains(e.target)) hideBiliContextMenu();
});
window.addEventListener("scroll", hideBiliContextMenu, true);

function addBiliToPlaylist(item) {
  const bvid = item.bvid || item.id;
  if (!bvid) return;
  const url = `bili:${bvid}`;
  if (state.playlist.some((s) => s.url === url)) {
    showToast("播放列表里已经有这个视频", "err");
    return;
  }
  const duration = Number(item.duration) || 0;
  state.playlist.push({
    id: bvid,
    name: item.name || "B站视频",
    artist: item.artist || "",
    pic: item.cover || "",
    url,
    source: "bili",
    duration,
    dt: duration * 1000,
    isVideo: true,
  });
  renderList();
  renderPlaylistPanel();
  showToast(`已添加《${item.name}》到播放列表`, "ok");
}

// 顶部「单曲 / 歌单 / MV」切换
$searchTabs?.addEventListener("click", (e) => {
  const btn = e.target.closest(".search-tab");
  if (btn && btn.dataset.kind) setSearchKind(btn.dataset.kind);
});

// 搜索列表滚动加载更多
let searchScrollTimer = null;
$searchList.addEventListener("scroll", () => {
  if (!searchHasMore || searchLoading) return;
  clearTimeout(searchScrollTimer);
  searchScrollTimer = setTimeout(() => {
    const { scrollTop, scrollHeight, clientHeight } = $searchList;
    if (scrollTop + clientHeight >= scrollHeight - 100) {
      loadMoreSearchResults();
    }
  }, 80);
});

// 歌单 / MV 卡片列表滚动加载更多
function bindCardScroll(el, loader, isDone) {
  let timer = null;
  el.addEventListener("scroll", () => {
    if (isDone()) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const { scrollTop, scrollHeight, clientHeight } = el;
      if (scrollTop + clientHeight >= scrollHeight - 120) loader();
    }, 80);
  });
}
bindCardScroll(
  $searchPlaylistList,
  loadMoreSearchPlaylists,
  () => !searchPlaylistHasMore || searchPlaylistLoading,
);
bindCardScroll(
  $searchMvList,
  loadMoreSearchMvs,
  () => !searchMvHasMore || searchMvLoading,
);
if ($searchBiliList) {
  bindCardScroll(
    $searchBiliList,
    loadMoreSearchBilis,
    () => !searchBiliHasMore || searchBiliLoading,
  );
}

// 输入防抖搜索（AI 模式下不做关键词防抖，由回车/按钮触发）
$search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  if (searchMode === "ai") return;
  const val = $search.value.trim();
  updateSearchHistoryVisibility();
  if (!val) return;
  searchTimer = setTimeout(() => doSearch(val), 700);
});

// 回车立即搜索：按当前模式走关键词或 AI 语义
$search.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    clearTimeout(searchTimer);
    runSearchFromInput();
  }
});

// ===== 搜索页：关键词 / AI 语义 两种模式隔离 =====
let searchMode = "keyword"; // keyword | ai

function setSearchMode(mode) {
  clearTimeout(searchTimer);
  searchMode = mode === "ai" ? "ai" : "keyword";
  document.querySelectorAll(".search-mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === searchMode);
  });
  const input = document.getElementById("search-page-input");
  if (input) {
    input.placeholder =
      searchMode === "ai"
        ? "描述想听的感觉，如「雨天写代码」「深夜开车」…"
        : "搜索歌曲 / 歌手 / 歌单…";
  }
  const go = document.getElementById("search-page-go");
  if (go) go.textContent = searchMode === "ai" ? "AI 找歌" : "搜索";
  // AI 语义只在我喜欢的与当前歌单里匹配，隐藏平台搜索用的标签与搜索源
  const tabs = document.getElementById("search-tabs");
  const sources = document.getElementById("search-sources");
  if (tabs) tabs.style.display = searchMode === "ai" ? "none" : "";
  if (sources) sources.style.display = searchMode === "ai" ? "none" : "";
}

function runSearchFromInput() {
  const val = ($search?.value || "").trim();
  if (!val) {
    showToast(
      searchMode === "ai" ? "先描述一句想听的感觉" : "先输入搜索关键词",
      "err",
    );
    $search?.focus();
    return;
  }
  if (searchMode === "ai") aiSemanticSearch();
  else doSearch(val);
}

document.querySelectorAll(".search-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    setSearchMode(btn.dataset.mode);
    $search?.focus();
  });
});
document.getElementById("search-page-go")?.addEventListener("click", () => {
  clearTimeout(searchTimer);
  runSearchFromInput();
});

// 标题栏搜索图标：进入搜索页并聚焦输入框
document.getElementById("search-open-btn")?.addEventListener("click", () => {
  showPage("search");
  renderSearchHistory();
  $search?.focus();
});

// ===== 搜索历史（localStorage，最多 12 条，新词置顶去重） =====
const SEARCH_HISTORY_KEY = "mlbox:search_history";
const SEARCH_HISTORY_MAX = 12;

function readSearchHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || "[]");
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string" && x.trim()) : [];
  } catch (e) {
    return [];
  }
}

function pushSearchHistory(keyword) {
  const q = String(keyword || "").trim();
  if (!q) return;
  const list = readSearchHistory().filter((x) => x !== q);
  list.unshift(q);
  try {
    localStorage.setItem(
      SEARCH_HISTORY_KEY,
      JSON.stringify(list.slice(0, SEARCH_HISTORY_MAX)),
    );
  } catch (e) {}
}

function updateSearchHistoryVisibility() {
  const box = document.getElementById("search-history");
  if (!box) return;
  const hasQuery = Boolean(($search?.value || "").trim());
  box.style.display = !hasQuery && readSearchHistory().length ? "" : "none";
}

function renderSearchHistory() {
  const listEl = document.getElementById("search-history-list");
  const box = document.getElementById("search-history");
  if (!listEl || !box) return;
  updateSearchHistoryVisibility();
  const list = readSearchHistory();
  listEl.innerHTML = "";
  box.querySelector(".search-history-head").style.display = list.length ? "" : "none";
  list.forEach((word) => {
    const chip = document.createElement("button");
    chip.className = "search-history-chip";
    const text = document.createElement("span");
    text.textContent = word;
    const del = document.createElement("span");
    del.className = "del";
    del.textContent = "×";
    del.title = "删除这条记录";
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      const rest = readSearchHistory().filter((x) => x !== word);
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(rest));
      } catch (err) {}
      renderSearchHistory();
    });
    chip.append(text, del);
    chip.addEventListener("click", () => {
      if ($search) $search.value = word;
      runSearchFromInput();
    });
    listEl.appendChild(chip);
  });
}

document.getElementById("search-history-clear")?.addEventListener("click", () => {
  try {
    localStorage.removeItem(SEARCH_HISTORY_KEY);
  } catch (e) {}
  renderSearchHistory();
});
setSearchMode("keyword");
renderSearchHistory();

// ================= 封面懒加载 =================
const lazyObserver =
  "IntersectionObserver" in window
    ? new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              const el = entry.target;
              const src = el.dataset.lazy;
              if (src) {
                const size = el.dataset.lazySize;
                const url = size ? mosaicPicUrl(src, Number(size)) : src;
                el.style.backgroundImage = `url('${url}')`;
                el.classList.add("lazy-loaded");
                delete el.dataset.lazy;
              }
              lazyObserver.unobserve(el);
            }
          });
        },
        { rootMargin: "200px" },
      )
    : null;

function lazyObserve(el) {
  if (!lazyObserver) {
    // 不支持时直接加载
    const src = el.dataset.lazy;
    if (src) {
      const size = el.dataset.lazySize;
      el.style.backgroundImage = `url('${size ? mosaicPicUrl(src, Number(size)) : src}')`;
    }
    return;
  }
  lazyObserver.observe(el);
}

// ================= 初始化 =================
audio.volume = 0.5;
setRangeFill($volume);
setRangeFill($seek);
applyFluidColors(null);
if (!IS_PV_WALL) updateNeLoginStatus();

// ================= 启动自动检查更新 =================
async function checkUpdateOnStart() {
  try {
    const currentVersion = await tauriInvoke("get_app_version");
    const resultJson = await tauriInvoke("check_update", { currentVersion });
    const result = JSON.parse(resultJson);

    if (result.has_update) {
      updateDownloadUrl = result.download_url || "";
      showToast(
        `发现新版本 v${result.latest_version}，点击前往更新`,
        "update",
        6000,
      );
      if ($toast) {
        $toast.onclick = () => {
          showToast("", "", 1);
          openSettingsModal("about");
        };
      }
    }
  } catch (e) {
    // 静默失败，不打扰用户
  }
}

if (!IS_PV_WALL) setTimeout(checkUpdateOnStart, 2000);

// ================= 动态填充关于版本号 =================
(async () => {
  try {
    const ver = await tauriInvoke("get_app_version");
    const el = document.getElementById("about-version");
    if (el) el.textContent = `MrL's Music Box v${ver}`;
  } catch (e) {}
})();

// ================= 批量选择 =================
const batchState = {
  active: false,
  page: null, // 'home' | 'search' | 'liked' | 'collection'
  selectedIndices: new Set(),
  currentSongs: [],
};

const $batchBar = document.getElementById("batch-bar");
const $batchCount = document.getElementById("batch-selected-count");
const $batchSelectAll = document.getElementById("batch-select-all");
const $batchCancel = document.getElementById("batch-cancel");
const $batchDelete = document.getElementById("batch-delete");
const $batchDownload = document.getElementById("batch-download");
const $batchAddCollection = document.getElementById("batch-add-collection");

function getBatchPageContainer(page) {
  switch (page) {
    case "home":
      return document.getElementById("list");
    case "search":
      return document.getElementById("search-list");
    case "liked":
      return document.getElementById("liked-list");
    case "collection":
      return document.getElementById("collection-song-list");
    default:
      return null;
  }
}

function getBatchPageSongs(page) {
  switch (page) {
    case "home":
      return state.playlist;
    case "search":
      return searchResults;
    case "liked":
      return getLiked();
    case "collection":
      const col = getSelectedCollection();
      return col ? col.songs || [] : [];
    default:
      return [];
  }
}

function getBatchPageName(page) {
  switch (page) {
    case "home":
      return "播放列表";
    case "search":
      return "搜索结果";
    case "liked":
      return "我喜欢的音乐";
    case "collection":
      return "歌单";
    default:
      return "";
  }
}

function toggleBatchMode(page) {
  const container = getBatchPageContainer(page);
  if (!container) return;

  if (batchState.active && batchState.page === page) {
    // 关闭批量模式
    exitBatchMode();
    return;
  }

  // 如果其他页面在批量模式，先关闭
  if (batchState.active) {
    exitBatchMode(false);
  }

  // 开启批量模式
  batchState.active = true;
  batchState.page = page;
  batchState.selectedIndices.clear();
  batchState.currentSongs = getBatchPageSongs(page);

  document.body.classList.add("batch-mode");
  container.classList.add("batch-mode");

  // 更新按钮状态
  document.querySelectorAll(".batch-toggle-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.page === page);
  });

  // 重新渲染歌曲列表以显示复选框
  refreshBatchList();
  updateBatchBar();
}

function exitBatchMode(showToast = true) {
  const oldPage = batchState.page;
  const oldContainer = getBatchPageContainer(oldPage);
  if (oldContainer) {
    oldContainer.classList.remove("batch-mode");
  }

  batchState.active = false;
  batchState.page = null;
  batchState.selectedIndices.clear();
  batchState.currentSongs = [];

  document.body.classList.remove("batch-mode");

  document.querySelectorAll(".batch-toggle-btn").forEach((btn) => {
    btn.classList.remove("active");
  });

  updateBatchBar();

  // 重新渲染以隐藏复选框、恢复序号
  if (oldContainer && oldPage) {
    switch (oldPage) {
      case "home":
        renderList();
        break;
      case "search":
        renderSearchResults();
        break;
      case "liked":
        renderLiked();
        break;
      case "collection":
        renderCollections();
        break;
    }
  }

  if (showToast) {
    // tip('已退出批量管理');
  }
}

function refreshBatchList() {
  const page = batchState.page;
  if (!page) return;

  switch (page) {
    case "home":
      renderList();
      break;
    case "search":
      renderSearchResults();
      break;
    case "liked":
      renderLiked();
      break;
    case "collection":
      renderCollections();
      break;
  }
}

function updateBatchBar() {
  if (!batchState.active || batchState.selectedIndices.size === 0) {
    $batchBar.classList.remove("show");
  } else {
    $batchBar.classList.add("show");
  }
  $batchCount.textContent = batchState.selectedIndices.size;

  // 更新全选按钮状态
  const allSelected =
    batchState.currentSongs.length > 0 &&
    batchState.selectedIndices.size === batchState.currentSongs.length;
  const selectAllIcon = $batchSelectAll.querySelector(".icon use");
  const selectAllText = $batchSelectAll.querySelector("span");
  if (allSelected) {
    selectAllIcon.setAttribute("href", "#ico-square-check");
    selectAllText.textContent = "取消全选";
  } else {
    selectAllIcon.setAttribute("href", "#ico-square");
    selectAllText.textContent = "全选";
  }
}

function toggleSongSelect(index) {
  if (batchState.selectedIndices.has(index)) {
    batchState.selectedIndices.delete(index);
  } else {
    batchState.selectedIndices.add(index);
  }
  updateBatchBar();
  updateRowSelection(index);
}

function updateRowSelection(index) {
  const container = getBatchPageContainer(batchState.page);
  if (!container) return;
  const row = container.querySelector(`.song[data-i="${index}"]`);
  if (row) {
    row.classList.toggle("selected", batchState.selectedIndices.has(index));
    const check = row.querySelector(".song-check use");
    if (check) {
      check.setAttribute(
        "href",
        batchState.selectedIndices.has(index)
          ? "#ico-square-check"
          : "#ico-square",
      );
    }
  }
}

function selectAllSongs() {
  const total = batchState.currentSongs.length;
  if (batchState.selectedIndices.size === total) {
    // 取消全选
    batchState.selectedIndices.clear();
  } else {
    // 全选
    for (let i = 0; i < total; i++) {
      batchState.selectedIndices.add(i);
    }
  }
  updateBatchBar();
  // 更新所有行的选中状态
  const container = getBatchPageContainer(batchState.page);
  if (container) {
    container.querySelectorAll(".song").forEach((row) => {
      const i = Number(row.dataset.i);
      row.classList.toggle("selected", batchState.selectedIndices.has(i));
      const check = row.querySelector(".song-check use");
      if (check) {
        check.setAttribute(
          "href",
          batchState.selectedIndices.has(i)
            ? "#ico-square-check"
            : "#ico-square",
        );
      }
    });
  }
}

function getSelectedSongs() {
  const songs = [];
  batchState.selectedIndices.forEach((i) => {
    if (batchState.currentSongs[i]) {
      songs.push(normalizeSong(batchState.currentSongs[i]));
    }
  });
  return songs;
}

// 批量删除
function batchDelete() {
  const songs = getSelectedSongs();
  if (!songs.length) return;

  const page = batchState.page;
  const pageName = getBatchPageName(page);

  $deleteConfirmText.textContent = `确定要从${pageName}中删除选中的 ${songs.length} 首歌曲吗？`;
  $modalDeleteConfirm.classList.add("open");
  $confirmDeleteBtn.onclick = () => {
    doBatchDelete(page, songs);
    $modalDeleteConfirm.classList.remove("open");
  };
}

function doBatchDelete(page, songs) {
  let deleted = 0;

  switch (page) {
    case "liked": {
      let liked = getLiked();
      const key = songKey;
      songs.forEach((song) => {
        const before = liked.length;
        const songK = key(normalizeSong(song));
        liked = liked.filter((s) => key(s) !== songK);
        deleted += before - liked.length;
      });
      writeJSON(LIKED_KEY, liked);
      renderLiked();
      break;
    }
    case "collection": {
      const collections = getCollections();
      const col = collections.find((c) => c.id === state.selectedCollectionId);
      if (col) {
        const before = col.songs.length;
        const delKeys = new Set(songs.map((s) => songKey(normalizeSong(s))));
        col.songs = col.songs.filter((s) => !delKeys.has(songKey(s)));
        deleted = before - col.songs.length;
        saveCollections(collections);
        renderCollections();
      }
      break;
    }
    case "home": {
      const indices = Array.from(batchState.selectedIndices).sort(
        (a, b) => b - a,
      );
      indices.forEach((i) => {
        if (i < state.playlist.length) {
          state.playlist.splice(i, 1);
          deleted++;
        }
      });
      if (state.index >= state.playlist.length) {
        state.index = state.playlist.length - 1;
      }
      renderList();
      break;
    }
    case "search": {
      const indices = Array.from(batchState.selectedIndices).sort(
        (a, b) => b - a,
      );
      indices.forEach((i) => {
        if (i < searchResults.length) {
          searchResults.splice(i, 1);
          deleted++;
        }
      });
      renderSearchResults();
      break;
    }
  }

  tip(`已删除 ${deleted} 首歌曲`, "ok");
  exitBatchMode(false);
}

// 批量下载
function batchDownload() {
  const songs = getSelectedSongs().filter((s) => !s.isLocal);
  if (!songs.length) {
    tip("没有可下载的歌曲", "err");
    return;
  }

  tip(`开始下载 ${songs.length} 首歌曲…`);
  songs.forEach((song, idx) => {
    setTimeout(() => {
      downloadMusic(song);
    }, idx * 300); // 错开下载避免并发问题
  });
  exitBatchMode(false);
}

// 批量添加到歌单
function batchAddToCollection() {
  const songs = getSelectedSongs().filter((s) => !s.isLocal);
  if (!songs.length) {
    tip("没有可添加的歌曲", "err");
    return;
  }

  const collections = getCollections();
  if (!collections.length) {
    openCreateModal();
    tip("还没有歌单，先创建一个吧", "err");
    return;
  }

  // 打开收藏弹窗，批量添加
  state.pendingBatchSongs = songs;
  renderBatchCollectList();
  $modalCollectSong.classList.add("open");
}

function renderBatchCollectList() {
  const collections = getCollections();
  const songs = state.pendingBatchSongs || [];
  $collectList.innerHTML = "";
  if (!collections.length) {
    $collectEmpty.style.display = "block";
    return;
  }
  $collectEmpty.style.display = "none";
  collections.forEach((col) => {
    const item = document.createElement("div");
    item.className = "collect-item";
    const thumb = col.cover
      ? `<span class="collect-thumb lazy-cover" data-lazy-size="160" data-lazy="${col.cover}"></span>`
      : `<span class="collect-thumb no-cover"><svg class="icon"><use href="#ico-music"/></svg></span>`;
    item.innerHTML = `
            ${thumb}
            <span class="collect-item-info">
                <span class="collect-item-title">${col.title}</span>
                <span class="collect-item-sub">${(col.songs || []).length} 首</span>
            </span>
            <button class="collect-add-btn">添加 ${songs.length} 首</button>
        `;
    item.querySelector(".collect-add-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      doBatchAddToCollection(col.id, songs);
    });
    $collectList.appendChild(item);
  });
  // 封面懒加载
  $collectList.querySelectorAll(".lazy-cover").forEach((el) => lazyObserve(el));
}

function doBatchAddToCollection(collectionId, songs) {
  const collections = getCollections();
  const col = collections.find((c) => c.id === collectionId);
  if (!col) return;

  let added = 0;
  const existingKeys = new Set(col.songs.map((s) => songKey(s)));
  songs.forEach((song) => {
    const normalized = normalizeSong(song);
    const k = songKey(normalized);
    if (!existingKeys.has(k)) {
      col.songs.unshift(normalized);
      existingKeys.add(k);
      added++;
    }
  });

  saveCollections(collections);
  renderCollections();
  closeCollectModal();
  tip(`已添加 ${added} 首到「${col.title}」`, "ok");
  exitBatchMode(false);
}

// 绑定批量管理按钮事件
document.querySelectorAll(".batch-toggle-btn").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const page = btn.dataset.page;
    toggleBatchMode(page);
  });
});

$batchSelectAll.addEventListener("click", selectAllSongs);
$batchCancel.addEventListener("click", () => exitBatchMode());
$batchDelete.addEventListener("click", batchDelete);
$batchDownload.addEventListener("click", batchDownload);
$batchAddCollection.addEventListener("click", batchAddToCollection);

// 下载功能关闭：隐藏批量下载按钮与设置页的下载相关卡片
if (!DOWNLOAD_ENABLED) {
  if ($batchDownload) $batchDownload.style.display = "none";
  ["download-settings-card", "download-lrc-card"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
}

// 壁纸窗只负责渲染歌词/动效，不构建任何主界面页面（省大量 DOM 与网络请求）
if (!IS_PV_WALL) {
  applyStoredBackground();
  renderHistory();
  renderLiked();
  renderCollections();
  renderHome();
  restoreDownloadPath();
}

// ================= 右键菜单 =================
let ctxState = null; // { song, index, songs, options, container }

function showContextMenu(x, y, song, index, songs, options, container) {
  ctxState = { song, index, songs, options, container };
  if (!$contextMenu) return;

  // 更新菜单项状态
  const likeBtn = $contextMenu.querySelector('[data-action="like"] span');
  const likeIcon = $contextMenu.querySelector('[data-action="like"] use');
  if (isLiked(song)) {
    likeBtn.textContent = "取消喜欢";
    likeIcon.setAttribute("href", "#ico-heart");
  } else {
    likeBtn.textContent = "添加到我喜欢的音乐";
    likeIcon.setAttribute("href", "#ico-heart-regular");
  }

  // 判断是否显示删除按钮（搜索结果页不显示删除）
  const deleteBtn = $contextMenu.querySelector('[data-action="delete"]');
  const divider = deleteBtn?.previousElementSibling;
  const isSearch = container?.id === "search-list";
  if (deleteBtn) deleteBtn.style.display = isSearch ? "none" : "flex";
  if (divider && divider.classList.contains("ctx-divider")) {
    divider.style.display = isSearch ? "none" : "block";
  }

  // 下载功能关闭时隐藏菜单里的下载项
  const downloadItem = $contextMenu.querySelector('[data-action="download"]');
  if (downloadItem) {
    downloadItem.style.display = DOWNLOAD_ENABLED ? "flex" : "none";
  }

  // 只有网易云歌曲才显示「歌曲信息」
  const infoItem = $contextMenu.querySelector('[data-action="info"]');
  if (infoItem) {
    infoItem.style.display = song?.url?.startsWith("netease-url:") ? "flex" : "none";
  }

  // 定位菜单，避免超出屏幕
  $contextMenu.classList.add("open");
  const rect = $contextMenu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = x;
  let top = y;
  if (left + rect.width > vw - 8) left = vw - rect.width - 8;
  if (top + rect.height > vh - 8) top = vh - rect.height - 8;
  if (left < 8) left = 8;
  if (top < 8) top = 8;
  $contextMenu.style.left = left + "px";
  $contextMenu.style.top = top + "px";
}

function hideContextMenu() {
  if ($contextMenu) $contextMenu.classList.remove("open");
  ctxState = null;
}

// 点击空白处关闭右键菜单
document.addEventListener("click", (e) => {
  if ($contextMenu && !$contextMenu.contains(e.target)) {
    hideContextMenu();
  }
});

// 点击其他地方（滚动、调整窗口）关闭
window.addEventListener("scroll", hideContextMenu, true);
window.addEventListener("resize", hideContextMenu);

// 右键菜单项点击
$contextMenu?.querySelectorAll(".ctx-item").forEach((item) => {
  item.addEventListener("click", () => {
    if (!ctxState) return;
    const action = item.dataset.action;
    const { song, index, songs, options, container } = ctxState;

    switch (action) {
      case "play":
        if (options.onPlay) options.onPlay(index);
        else playSongFromList(songs, index);
        break;
      case "play-next":
        addPlayNext(song);
        break;
      case "like":
        toggleLike(song);
        break;
      case "collect":
        addSongToSelectedCollection(song);
        break;
      case "info":
        openSongInfo(song);
        break;
      case "download":
        downloadMusic(song);
        break;
      case "delete":
        deleteSongFromContext(song, index, songs, container);
        break;
    }
    hideContextMenu();
  });
});

// 从对应列表删除歌曲
function deleteSongFromContext(song, index, songs, container) {
  const containerId = container?.id;

  // 播放列表
  if (containerId === "list") {
    state.playlist.splice(index, 1);
    // 如果删除的是当前播放歌曲，调整索引
    if (index === state.index) {
      if (state.playlist.length === 0) {
        state.index = -1;
        audio.pause();
        $name.textContent = "暂无播放";
        $artist.textContent = "";
        $cover.style.backgroundImage = "none";
        $lpCover.style.backgroundImage = "none";
      } else {
        state.index = Math.min(state.index, state.playlist.length - 1);
        playSong(state.index);
      }
    } else if (index < state.index) {
      state.index--;
    }
    applyPlaylist(
      state.playlist,
      state.curType ? makeTitle(state.playlist) : "播放列表",
    );
    tip("已从播放列表删除", "ok");
    return;
  }

  // 我喜欢的音乐
  if (containerId === "liked-list") {
    const liked = readJSON(LIKED_KEY, []);
    const newLiked = liked.filter((s) => songKey(s) !== songKey(song));
    writeJSON(LIKED_KEY, newLiked);
    renderLiked();
    tip("已从我喜欢的音乐删除", "ok");
    return;
  }

  // 收藏歌单详情
  if (containerId === "collection-song-list") {
    if (!state.selectedCollectionId) return;
    const collections = readJSON(COLLECTIONS_KEY, []);
    const col = collections.find((c) => c.id === state.selectedCollectionId);
    if (col) {
      col.songs = col.songs.filter((s) => songKey(s) !== songKey(song));
      col.updatedAt = Date.now();
      writeJSON(COLLECTIONS_KEY, collections);
      renderCollections();
      tip("已从歌单删除", "ok");
    }
    return;
  }

  // 搜索结果（理论上不会走到这，因为搜索结果隐藏了删除按钮）
  if (containerId === "search-list") {
    searchResults.splice(index, 1);
    renderSongRows(container, searchResults, options);
    $searchCount.textContent = `${searchResults.length} 首`;
    tip("已从搜索结果移除", "ok");
    return;
  }
}

// ================= 下载路径设置 =================
function restoreDownloadPath() {
  const path = localStorage.getItem(DOWNLOAD_PATH_KEY);
  if (path) {
    if ($downloadPathName) $downloadPathName.textContent = "更换位置";
    if ($downloadPathDisplay) {
      $downloadPathDisplay.textContent = `当前保存位置：${path}`;
      $downloadPathDisplay.style.display = "block";
    }
  }
}

$downloadPathPicker?.addEventListener("click", () => {
  tauriInvoke("pick_folder")
    .then((path) => {
      if (!path) return;
      localStorage.setItem(DOWNLOAD_PATH_KEY, path);
      restoreDownloadPath();
      tip(`下载位置已设置为：${path}`, "ok");
    })
    .catch((err) => {
      tip(`选择失败：${err}`, "err");
    });
});

// ================= 记忆播放开关 =================
const $memoryPlayCheck = document.getElementById("memory-play-check");
if ($memoryPlayCheck) {
  $memoryPlayCheck.checked = memoryPlayEnabled();
  $memoryPlayCheck.addEventListener("change", () => {
    localStorage.setItem(
      MEMORY_PLAY_KEY,
      $memoryPlayCheck.checked ? "1" : "0",
    );
    if (!$memoryPlayCheck.checked) {
      // 关闭时清空已保存的进度，避免重新开启后跳回旧位置
      playPosMapCache = null;
      localStorage.removeItem(PLAY_POS_KEY);
    }
    tip(
      $memoryPlayCheck.checked ? "已开启记忆播放" : "已关闭记忆播放",
      "ok",
    );
  });
}

// ================= 歌曲淡入淡出开关 =================
const $fadeCheck = document.getElementById("fade-check");
if ($fadeCheck) {
  $fadeCheck.checked = fadeEnabled();
  $fadeCheck.addEventListener("change", () => {
    localStorage.setItem(FADE_ENABLED_KEY, $fadeCheck.checked ? "1" : "0");
    if (!$fadeCheck.checked) {
      // 关闭时取消进行中的渐变并恢复实际音量
      cancelNativeFade();
      tauriInvoke("audio_set_volume", { volume: audio.volume }).catch(() => {});
    }
    tip(
      $fadeCheck.checked ? "已开启歌曲淡入淡出" : "已关闭歌曲淡入淡出",
      "ok",
    );
  });
}

// ================= 歌词下载开关 =================
const $downloadLrcCheck = document.getElementById("download-lrc-check");
if ($downloadLrcCheck) {
  $downloadLrcCheck.checked =
    localStorage.getItem("mlbox:download_lrc") !== "false";
  $downloadLrcCheck.addEventListener("change", () => {
    localStorage.setItem(
      "mlbox:download_lrc",
      $downloadLrcCheck.checked ? "true" : "false",
    );
    tip(
      $downloadLrcCheck.checked ? "已开启自动保存歌词" : "已关闭自动保存歌词",
      "ok",
    );
  });
}

// ================= 音乐墙模式开关 =================
const $mosaicCheck = document.getElementById("mosaic-check");
const $wallStyleSelect = document.getElementById("wall-style-select");

function refreshActiveWall() {
  if ($list?.closest(".page.active")) renderList();
  if ($likedList?.closest(".page.active")) renderLiked();
}

let pendingWallStyle = null;
let wallStyleSwitchToken = 0;
let wallThemeApplySeq = 0;

function wallThemeLoadError(style, err) {
  showAppModal({
    state: "error",
    title: "音乐墙样式加载失败",
    message: `样式「${style}」没有被加载：${err || "未知错误"}\n\n已回退到马赛克封面墙。`,
  });
}

async function applyWallStyleUI(style) {
  const wallOn = document.body.classList.contains("mosaic-mode");
  const target = normalizeWallThemeId(style);
  const seq = ++wallThemeApplySeq;
  try {
    await applyWallTheme(target, wallOn);
    if (seq !== wallThemeApplySeq) return true;
    refreshRangeFills();
    return true;
  } catch (err) {
    if (seq !== wallThemeApplySeq) return true;
    wallThemeLoadError(target, err);
    localStorage.setItem(WALL_STYLE_KEY, "mosaic");
    if ($wallStyleSelect) $wallStyleSelect.value = "mosaic";
    try {
      await applyWallTheme("mosaic", wallOn);
    } catch (e) {}
    refreshRangeFills();
    return false;
  }
}

function wallStyleHost() {
  if ($likedList?.closest(".page.active")) return $likedList;
  if ($list?.closest(".page.active")) return $list;
  return null;
}

async function applyWallStyle(style, animate = true) {
  const target = normalizeWallThemeId(style);
  const host = wallStyleHost();
  const currentTheme = document.body.dataset.wallStyle || "base";
  const themeChanging = target !== currentTheme;
  if (!host) {
    if (themeChanging) document.body.classList.add("wall-style-switching");
    const ok = await applyWallStyleUI(target);
    refreshActiveWall();
    window.setTimeout(
      () => document.body.classList.remove("wall-style-switching"),
      420,
    );
    return ok;
  }
  const token = ++wallStyleSwitchToken;
  if (!animate) {
    const ok = await applyWallStyleUI(target);
    document.body.classList.remove("wall-style-switching");
    refreshActiveWall();
    return ok;
  }
  if (themeChanging) document.body.classList.add("wall-style-switching");
  host.classList.remove("wall-switch-in");
  host.classList.add("wall-switch-out");
  window.setTimeout(async () => {
    if (token !== wallStyleSwitchToken) return;
    const ok = await applyWallStyleUI(target);
    refreshActiveWall();
    host.classList.remove("wall-switch-out");
    host.classList.add("wall-switch-in");
    window.setTimeout(() => {
      if (token === wallStyleSwitchToken) host.classList.remove("wall-switch-in");
    }, 420);
    if (!ok) return;
  }, 170);
  window.setTimeout(() => {
    if (token === wallStyleSwitchToken)
      document.body.classList.remove("wall-style-switching");
  }, 620);
  return true;
}

async function switchWallStyle(next) {
  const style = normalizeWallThemeId(next);
  localStorage.setItem(WALL_STYLE_KEY, style);
  refreshRangeFills();
  if ($wallStyleSelect) $wallStyleSelect.value = style;
  if ($modalSettings?.classList.contains("open")) {
    const ok = await applyWallStyleUI(style);
    pendingWallStyle = ok ? style : null;
    return;
  }
  const ok = await applyWallStyle(style);
  if (!ok) pendingWallStyle = null;
}

if ($wallStyleSelect) {
  const initialWallStyle = getWallStyle();
  $wallStyleSelect.value = initialWallStyle;
  $wallStyleSelect.addEventListener("change", () => {
    switchWallStyle($wallStyleSelect.value).catch((err) => {
      wallThemeLoadError($wallStyleSelect.value, err);
    });
  });

  initWallThemes({
    invoke: tauriInvoke,
    select: $wallStyleSelect,
    listEl: document.getElementById("wall-theme-list"),
    dirEl: document.getElementById("wall-theme-dir-path"),
    openBtn: document.getElementById("wall-theme-open-dir-btn"),
    refreshBtn: document.getElementById("wall-theme-refresh-btn"),
    showError: (title, message) => showAppModal({ state: "error", title, message }),
    notify: (message, type) => showToast(message, type || "ok", 2600),
    onActiveThemeRemoved: (id) => {
      if (id !== getWallStyle()) return;
      localStorage.setItem(WALL_STYLE_KEY, "mosaic");
      if ($wallStyleSelect) $wallStyleSelect.value = "mosaic";
      applyWallStyle("mosaic").catch(() => {});
    },
  })
    .then(async () => {
      const saved = getWallStyle();
      const next = normalizeWallThemeId(saved);
      if (next !== saved) localStorage.setItem(WALL_STYLE_KEY, next);
      if ($wallStyleSelect) $wallStyleSelect.value = next;
      await applyWallStyleUI(next);
      refreshActiveWall();
    })
    .catch((err) => wallThemeLoadError(getWallStyle(), err));

  window.addEventListener("focus", () => {
    if (!$modalSettings?.classList.contains("open")) return;
    const active = Array.from($settingsNavItems || []).find((btn) =>
      btn.classList.contains("active"),
    );
    if (active?.dataset.tab === "plugins") {
      refreshWallThemes({ announceErrors: false }).catch(() => {});
    }
  });
}

if ($mosaicCheck) {
  $mosaicCheck.checked = document.body.classList.contains("mosaic-mode");
  $mosaicCheck.addEventListener("change", () => {
    const on = $mosaicCheck.checked;
    localStorage.setItem("mlbox:mosaic_mode", on ? "true" : "false");
    document.body.classList.toggle("mosaic-mode", on);
    applyWallStyleUI(getWallStyle()).catch((err) => {
      wallThemeLoadError(getWallStyle(), err);
    });
    applyStoredBackground();
    document.body.classList.remove("player-hover");
    renderList();
    if ($likedList?.closest(".page.active")) renderLiked();
    tip(on ? "已开启音乐墙模式" : "已关闭音乐墙模式", "ok");
  });
}

// ================= 音乐墙自定义背景 =================
const WALL_BG_KEY = "mlbox:wall_bg";
const WALL_BG_BLUR_KEY = "mlbox:wall_bg_blur";
const WALL_BG_MASK_KEY = "mlbox:wall_bg_mask";
const WALL_BG_GRAY_KEY = "mlbox:wall_bg_gray";
const $wallBgFile = document.getElementById("wall-bg-file");
const $wallBgResetBtn = document.getElementById("wall-bg-reset-btn");
const $wallBgPreview = document.getElementById("wall-bg-preview");
const $wallBgBlurRange = document.getElementById("wall-bg-blur-range");
const $wallBgBlurValue = document.getElementById("wall-bg-blur-value");
const $wallBgMaskRange = document.getElementById("wall-bg-mask-range");
const $wallBgMaskValue = document.getElementById("wall-bg-mask-value");
const $wallBgGrayRange = document.getElementById("wall-bg-gray-range");
const $wallBgGrayValue = document.getElementById("wall-bg-gray-value");

function getWallBgParams() {
  const blur = parseInt(localStorage.getItem(WALL_BG_BLUR_KEY));
  const mask = parseInt(localStorage.getItem(WALL_BG_MASK_KEY));
  const gray = parseInt(localStorage.getItem(WALL_BG_GRAY_KEY));
  return {
    blur: isNaN(blur) ? 12 : blur,
    mask: isNaN(mask) ? 35 : mask,
    gray: isNaN(gray) ? 0 : gray,
  };
}

function applyWallBg() {
  let layer = document.getElementById("wall-bg-layer");
  if (!layer) {
    layer = document.createElement("div");
    layer.id = "wall-bg-layer";
    document.body.prepend(layer);
  }
  const url = localStorage.getItem(WALL_BG_KEY);
  const has = !!url;
  const { blur, mask, gray } = getWallBgParams();
  document.body.classList.toggle("has-wall-bg", has);
  layer.style.backgroundImage = has ? `url('${url}')` : "";
  layer.style.filter = `blur(${blur}px) grayscale(${gray}%)`;
  layer.style.setProperty("--wall-bg-mask", String(mask / 100));
  // 设置页小预览同步
  if ($wallBgPreview) {
    $wallBgPreview.style.backgroundImage = has ? `url('${url}')` : "";
    $wallBgPreview.style.filter = `blur(${Math.min(blur, 10)}px) grayscale(${gray}%)`;
    $wallBgPreview.style.setProperty("--wall-bg-mask", String(mask / 100));
    $wallBgPreview.classList.toggle("has-image", has);
  }
  if ($wallBgBlurRange) $wallBgBlurRange.value = blur;
  if ($wallBgBlurValue) $wallBgBlurValue.textContent = blur + " px";
  if ($wallBgMaskRange) $wallBgMaskRange.value = mask;
  if ($wallBgMaskValue) $wallBgMaskValue.textContent = mask + "%";
  if ($wallBgGrayRange) $wallBgGrayRange.value = gray;
  if ($wallBgGrayValue) $wallBgGrayValue.textContent = gray + "%";
}

$wallBgFile?.addEventListener("change", async () => {
  const file = $wallBgFile.files?.[0];
  if (!file) return;
  const dataUrl = await readFileAsDataURL(file);
  try {
    localStorage.setItem(WALL_BG_KEY, dataUrl);
  } catch (e) {
    tip("图片过大，无法保存到本地，请换一张更小的图", "err");
    return;
  }
  applyWallBg();
  tip("音乐墙背景已保存", "ok");
});

$wallBgResetBtn?.addEventListener("click", () => {
  localStorage.removeItem(WALL_BG_KEY);
  if ($wallBgFile) $wallBgFile.value = "";
  applyWallBg();
  tip("已清除音乐墙背景", "ok");
});

$wallBgBlurRange?.addEventListener("input", () => {
  localStorage.setItem(WALL_BG_BLUR_KEY, $wallBgBlurRange.value);
  applyWallBg();
});
$wallBgMaskRange?.addEventListener("input", () => {
  localStorage.setItem(WALL_BG_MASK_KEY, $wallBgMaskRange.value);
  applyWallBg();
});
$wallBgGrayRange?.addEventListener("input", () => {
  localStorage.setItem(WALL_BG_GRAY_KEY, $wallBgGrayRange.value);
  applyWallBg();
});

applyWallBg();

// ================= 桌面悬浮歌词 / 流光效果开关 =================
function setFloatLyricOpen(on) {
  syncFloatSettings(on);
  if (!on) {
    tauriInvoke("float_lyric_hide").catch(() => {});
    return;
  }
  tauriInvoke("float_lyric_show")
    .then(() => {
      // 恢复壁纸底层模式
      if (localStorage.getItem("mlbox:float_wallpaper") === "1")
        tauriInvoke("float_lyric_set_wallpaper", { on: true }).catch(() => {});
    })
    .catch(() => {});
}

const $floatLrcCheck = document.getElementById("float-lrc-enabled");
if ($floatLrcCheck) {
  $floatLrcCheck.checked = false; // 暂时关闭悬浮窗功能
  $floatLrcCheck.disabled = true;
}

const $floatWallpaper = document.getElementById("float-lrc-wallpaper");
if ($floatWallpaper) {
  $floatWallpaper.checked =
    localStorage.getItem("mlbox:float_wallpaper") === "1";
  $floatWallpaper.addEventListener("change", () => {
    const on = $floatWallpaper.checked;
    localStorage.setItem("mlbox:float_wallpaper", on ? "1" : "0");
    tauriInvoke("float_lyric_set_wallpaper", { on }).catch(() => {});
  });
}

// 桌面 PV 壁纸：全屏透明、沉底、点击穿透的独立窗口（index.html?pvwall=1）
const PV_WALL_KEY = "mlbox:pv_wall";
const $pvWallCheck = document.getElementById("pv-wall-enabled");

function syncPvWallUI() {
  if ($pvWallCheck) {
    $pvWallCheck.checked = localStorage.getItem(PV_WALL_KEY) === "1";
  }
}

async function applyPvWall(on) {
  try {
    if (on) await tauriInvoke("pv_wall_show");
    else await tauriInvoke("pv_wall_hide");
  } catch (e) {
    tip("桌面 PV 壁纸操作失败：" + e, "err");
  }
}

if ($pvWallCheck) {
  syncPvWallUI();
  $pvWallCheck.addEventListener("change", () => {
    const on = $pvWallCheck.checked;
    localStorage.setItem(PV_WALL_KEY, on ? "1" : "0");
    applyPvWall(on);
    const styleOff = (localStorage.getItem(PV_STYLE_KEY) || "off") === "off";
    const starOff = localStorage.getItem(PV_STAR_KEY) === "0";
    if (on && styleOff && starOff) {
      tip("PV 样式和星空都已关闭，壁纸窗口会是空的，请先在 PV 设置里选一个样式", "err");
    } else {
      tip(on ? "已开启桌面 PV 壁纸" : "已关闭桌面 PV 壁纸", "ok");
    }
  });
}

// 桌面 PV 壁纸改为只在设置页手动开启，启动时不再自动拉起全屏窗口
// （透明全屏窗一旦内容为空就是一片黑，容易把整个桌面挡掉）

const $flowGlowCheck = document.getElementById("flow-glow-check");
const $flowBlurCheck = document.getElementById("flow-blur-check");
if ($flowGlowCheck) {
  $flowGlowCheck.checked = flowGlowOn();
  $flowGlowCheck.addEventListener("change", () => {
    localStorage.setItem("mlbox:flow_glow", $flowGlowCheck.checked ? "1" : "0");
    flowPage.setEffects({ glow: $flowGlowCheck.checked });
    broadcastLyricState();
  });
}
if ($flowBlurCheck) {
  $flowBlurCheck.checked = flowBlurOn();
  $flowBlurCheck.addEventListener("change", () => {
    localStorage.setItem("mlbox:flow_blur", $flowBlurCheck.checked ? "1" : "0");
    flowPage.setEffects({ blur: $flowBlurCheck.checked });
    broadcastLyricState();
  });
}

// ================= 侧栏收起/展开（音乐墙模式） =================
const $leftbarToggle = document.getElementById("leftbar-toggle");
if ($leftbarToggle) {
  $leftbarToggle.addEventListener("click", () => {
    const collapsed = document.body.classList.toggle("leftbar-collapsed");
    $leftbarToggle.classList.toggle("is-collapsed", collapsed);
  });
}

// ================= 音乐墙鼠标视差 =================
// 鼠标只更新目标位置，由 rAF 以 lerp 平滑逼近；不再用 CSS transition（避免每帧追插值）
let mosaicParallaxBound = false;
let mosaicRafId = null;
let mosaicFrameTick = 0;

function mosaicStep() {
  mosaicRafId = null;
  if (document.hidden) return;
  const wall = getActiveWall();
  if (!wall || !document.body.classList.contains("mosaic-mode")) return;
  const s = wall._scale || 1;
  const view = wallView(wall);
  const target = wallTarget(wall);
  const dx = target.x - view.x;
  const dy = target.y - view.y;
  if (Math.abs(dx) < 0.4 && Math.abs(dy) < 0.4) {
    view.x = target.x;
    view.y = target.y;
    wall.style.transform = `translate3d(${view.x.toFixed(1)}px, ${view.y.toFixed(1)}px, 0) scale(${s})`;
    updateMosaicVisible();
    return;
  }
  view.x += dx * 0.14;
  view.y += dy * 0.14;
  wall.style.transform = `translate3d(${view.x.toFixed(1)}px, ${view.y.toFixed(1)}px, 0) scale(${s})`;
  // 视差移动期间每 12 帧刷新一次可视区（不需要每帧扫 DOM）
  if ((++mosaicFrameTick & 11) === 0) updateMosaicVisible();
  mosaicRafId = requestAnimationFrame(mosaicStep);
}

function startMosaicRaf() {
  if (document.hidden) return;
  if (!mosaicRafId) mosaicRafId = requestAnimationFrame(mosaicStep);
}

function bindMosaicParallax() {
  if (mosaicParallaxBound) return;
  mosaicParallaxBound = true;
  document.addEventListener(
    "mousemove",
    (e) => {
      if (document.hidden) return;
      if (!document.body.classList.contains("mosaic-mode")) return;
      if (mosaicParallaxLocked) return; // 卡片放大期间不跟随鼠标
      const wall = getActiveWall();
      if (!wall) return;
      const s = wall._scale || 1;
      const maxX = Math.max(0, wall.offsetWidth * s - window.innerWidth);
      const maxY = Math.max(0, wall.offsetHeight * s - window.innerHeight);
      if (maxX === 0 && maxY === 0) return;
      const target = wallTarget(wall);
      target.x = maxX > 0 ? -(e.clientX / window.innerWidth) * maxX : 0;
      target.y = maxY > 0 ? -(e.clientY / window.innerHeight) * maxY : 0;
      startMosaicRaf();
    },
    { passive: true },
  );
  // 窗口尺寸变化：重算各面墙的相机缩放档位，并把平移目标钳回合法范围
  window.addEventListener("resize", () => {
    document.querySelectorAll(".mosaic-wall").forEach((wall) => {
      wall._scale = mosaicWallScale(
        wall.parentElement?.clientWidth || window.innerWidth,
      );
      wall._expand = MOSAIC_EXPAND / wall._scale;
      wall.style.setProperty(
        "--expand-size",
        `${Math.round(wall._expand)}px`,
      );
      const s = wall._scale;
      const target = wallTarget(wall);
      const maxX = Math.max(0, wall.offsetWidth * s - window.innerWidth);
      const maxY = Math.max(0, wall.offsetHeight * s - window.innerHeight);
      target.x = Math.min(0, Math.max(-maxX, target.x));
      target.y = Math.min(0, Math.max(-maxY, target.y));
    });
    document.querySelectorAll(".film-wall").forEach((wall) => {
      wall._centeredKey = "";
      syncTrackWallActive(wall);
    });
    document.querySelectorAll(".shelf-wall").forEach((wall) => {
      wall._centeredKey = "";
      syncShelfActive(wall, true);
    });
    startMosaicRaf();
  });
}
bindMosaicParallax();

// ================= 全局热键 =================
const HOTKEY_STORAGE_KEY = "mlbox:hotkeys";
const HOTKEY_ACTIONS = [
  "playPause",
  "prev",
  "next",
  "volumeUp",
  "volumeDown",
  "mute",
  "seekBackward",
  "seekForward",
  "toggleLyric",
];

// 默认热键
const DEFAULT_HOTKEYS = {
  playPause: "Ctrl+Alt+Space",
  prev: "Ctrl+Alt+ArrowLeft",
  next: "Ctrl+Alt+ArrowRight",
  volumeUp: "Ctrl+Alt+ArrowUp",
  volumeDown: "Ctrl+Alt+ArrowDown",
  mute: "Ctrl+Alt+M",
  seekBackward: "Ctrl+Alt+Shift+ArrowLeft",
  seekForward: "Ctrl+Alt+Shift+ArrowRight",
  toggleLyric: "Ctrl+Alt+L",
};

// 按键名映射（显示用）
const KEY_DISPLAY_MAP = {
  Control: "Ctrl",
  Meta: "Win",
  " ": "Space",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  MediaPlayPause: "播放/暂停",
  MediaTrackNext: "下一首",
  MediaTrackPrevious: "上一首",
};

function getStoredHotkeys() {
  try {
    const stored = JSON.parse(localStorage.getItem(HOTKEY_STORAGE_KEY) || "{}");
    return { ...DEFAULT_HOTKEYS, ...stored };
  } catch {
    return { ...DEFAULT_HOTKEYS };
  }
}

function saveHotkey(action, shortcut) {
  const hotkeys = getStoredHotkeys();
  hotkeys[action] = shortcut;
  localStorage.setItem(HOTKEY_STORAGE_KEY, JSON.stringify(hotkeys));
}

function formatShortcutForDisplay(shortcut) {
  if (!shortcut) return "未设置";
  return shortcut
    .split("+")
    .map((k) => KEY_DISPLAY_MAP[k] || k)
    .join(" + ");
}

// 将 KeyboardEvent 转换为 Tauri 热键格式字符串
function eventToShortcut(e) {
  const parts = [];
  if (e.ctrlKey) parts.push("Control");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");

  let key = e.key;
  // 忽略纯修饰键
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) return null;

  // 特殊按键处理
  if (key === " ") key = "Space";
  else if (key.length === 1) key = key.toUpperCase();

  parts.push(key);
  return parts.join("+");
}

// 注册单个热键
async function registerHotkey(action, shortcut) {
  if (!shortcut) return;
  try {
    await tauriInvoke("register_shortcut", { id: action, shortcut });
  } catch (e) {
    console.error("[HOTKEY] 注册失败:", action, shortcut, e);
    tip(`热键注册失败：${shortcut}`, "err");
  }
}

// 注销单个热键
async function unregisterHotkey(action) {
  try {
    await tauriInvoke("unregister_shortcut", { id: action });
  } catch (e) {}
}

// 初始化所有热键
async function initGlobalHotkeys() {
  const hotkeys = getStoredHotkeys();
  for (const action of HOTKEY_ACTIONS) {
    if (hotkeys[action]) {
      await registerHotkey(action, hotkeys[action]);
    }
  }
  // 更新 UI 显示
  updateHotkeyUI();
}

// 更新热键 UI 显示
function updateHotkeyUI() {
  const hotkeys = getStoredHotkeys();
  for (const action of HOTKEY_ACTIONS) {
    const btn = document.getElementById(
      `hotkey-${action.replace(/([A-Z])/g, "-$1").toLowerCase()}`,
    );
    const textEl = btn?.querySelector(".hotkey-text");
    if (textEl) {
      textEl.textContent = formatShortcutForDisplay(hotkeys[action]);
    }
  }
}

// 热键录制状态
let recordingAction = null;
let recordingBtn = null;

function startRecording(action, btn) {
  // 停止之前的录制
  stopRecording();
  recordingAction = action;
  recordingBtn = btn;
  btn.classList.add("recording");
  const textEl = btn.querySelector(".hotkey-text");
  if (textEl) textEl.textContent = "按下组合键…";
  // 立即失焦，避免空格/回车触发按钮 click 干扰录制
  btn.blur();

  // 5 秒超时
  btn._recordTimeout = setTimeout(() => {
    stopRecording();
    tip("热键设置超时", "err");
  }, 5000);
}

function stopRecording(keepText) {
  if (recordingBtn) {
    recordingBtn.classList.remove("recording");
    if (recordingBtn._recordTimeout) {
      clearTimeout(recordingBtn._recordTimeout);
      recordingBtn._recordTimeout = null;
    }
    // 如果不需要保留文本（取消/超时时），恢复显示存储的热键
    if (!keepText) {
      updateHotkeyUI();
    }
  }
  recordingAction = null;
  recordingBtn = null;
}

// 全局 keydown 捕获录制
document.addEventListener(
  "keydown",
  (e) => {
    if (!recordingAction) return;
    e.preventDefault();
    e.stopPropagation();

    // Esc 取消
    if (e.key === "Escape") {
      stopRecording(false);
      tip("已取消热键设置", "");
      return;
    }

    const shortcut = eventToShortcut(e);
    if (!shortcut) return; // 纯修饰键，忽略

    const action = recordingAction;
    const btn = recordingBtn;
    const displayText = formatShortcutForDisplay(shortcut);

    // 立即更新 UI，给用户即时反馈
    const textEl = btn?.querySelector(".hotkey-text");
    if (textEl) textEl.textContent = displayText;
    stopRecording(true); // 停止录制，但保留刚才设置的文本

    // 异步注册热键
    const oldHotkeys = getStoredHotkeys();
    const oldShortcut = oldHotkeys[action];

    (async () => {
      await unregisterHotkey(action);
      try {
        await tauriInvoke("register_shortcut", { id: action, shortcut });
        saveHotkey(action, shortcut);
        tip(`热键已设置：${displayText}`, "ok");
      } catch (err) {
        console.error("[HOTKEY] 设置失败:", err);
        tip(`热键设置失败：${err}`, "err");
        // 回滚：恢复旧热键和 UI 显示
        if (oldShortcut) {
          registerHotkey(action, oldShortcut);
        }
        if (textEl) {
          textEl.textContent = formatShortcutForDisplay(oldShortcut);
        }
      }
    })();
  },
  true,
); // 捕获阶段，优先处理

// 点击热键按钮开始录制
document.querySelectorAll(".hotkey-btn").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const action = btn.dataset.action;
    if (recordingAction === action) {
      stopRecording(false);
    } else {
      startRecording(action, btn);
    }
  });
});

// 点击其他地方停止录制
document.addEventListener("click", (e) => {
  if (recordingAction && !e.target.closest(".hotkey-btn")) {
    stopRecording(false);
  }
});

// 监听全局热键事件
if (window.__TAURI__?.event) {
  window.__TAURI__.event.listen("global-shortcut", (event) => {
    const action = event.payload;
    switch (action) {
      case "playPause":
        $play.click();
        break;
      case "prev":
        prev();
        break;
      case "next":
        next();
        break;
      case "volumeUp":
      case "volumeDown": {
        const delta = action === "volumeUp" ? 5 : -5;
        const nextVal = Math.min(
          100,
          Math.max(0, (Number($volume.value) || 0) + delta),
        );
        $volume.value = String(nextVal);
        $volume.dispatchEvent(new Event("input", { bubbles: true }));
        break;
      }
      case "mute":
        document.getElementById("mute").click();
        break;
      case "seekBackward":
      case "seekForward": {
        const dur = (nativeDuration || audio.duration || 0) * 1000;
        if (!dur) break;
        const delta = action === "seekForward" ? 10000 : -10000;
        seekToMs(
          Math.min(dur - 500, Math.max(0, getPlayerPositionMs() + delta)),
        );
        break;
      }
      case "toggleLyric":
        $lyricToggle?.click();
        break;
    }
  });
}

// 初始化热键（全局注册走 IPC，空闲时再做，不占首屏）
runWhenIdle(initGlobalHotkeys);

// ================= E2 应用内键盘快捷键 =================
function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName ? el.tagName.toLowerCase() : "";
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    el.isContentEditable === true
  );
}

// 关闭最上层的弹窗 / 歌词页 / 右键菜单，返回是否有可关闭的目标
function closeTopOverlay() {
  if ($contextMenu?.classList.contains("open")) {
    hideContextMenu();
    return true;
  }
  const neOverlay = document.getElementById("ne-login-overlay");
  if (neOverlay && neOverlay.style.display === "flex") {
    closeNeLogin();
    return true;
  }
  if ($lyricMatchOverlay?.classList.contains("open")) {
    closeLyricMatchModal();
    return true;
  }
  if ($modalSettings?.classList.contains("open")) {
    closeSettingsModal();
    return true;
  }
  const openModals = document.querySelectorAll(".modal-overlay.open");
  if (openModals.length) {
    openModals.forEach((el) => el.classList.remove("open"));
    return true;
  }
  // 全屏状态下 Esc 只退出全屏，不关闭歌词页
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
    return true;
  }
  // Esc 关闭 PV 可视化（保留歌词页）
  if (pvModeOn()) {
    localStorage.setItem(PV_ON_KEY, "0");
    applyPvMode();
    return true;
  }
  if ($lyricPage.classList.contains("open")) {
    closeLyricPage();
    return true;
  }
  return false;
}

document.addEventListener("keydown", (e) => {
  if (IS_FLOAT_WINDOW) return;
  if (recordingAction) return;
  if (isTypingTarget(e.target)) return;

  const key = e.key;
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;

  // Esc：优先关闭最上层弹窗 / 歌词页 / 右键菜单
  if (key === "Escape") {
    if (closeTopOverlay()) e.preventDefault();
    return;
  }

  // Ctrl + ←/→ 切换上 / 下一首
  if (e.ctrlKey && !e.altKey && !e.metaKey) {
    if (key === "ArrowLeft") {
      prev();
      e.preventDefault();
      return;
    }
    if (key === "ArrowRight") {
      next();
      e.preventDefault();
      return;
    }
    if (key === "f" || key === "F") {
      // 仅在歌词页打开时激活搜索
      if ($lyricPage?.classList.contains("open")) {
        toggleLrcSearch();
        e.preventDefault();
      }
      return;
    }
  }

  if (!plain) return;

  if (key === "ArrowLeft" || key === "ArrowRight") {
    if (!state.playlist.length) return;
    const dur = (nativeDuration || audio.duration || 0) * 1000;
    if (!dur) return;
    const delta = key === "ArrowRight" ? 5000 : -5000;
    const target = Math.min(dur - 500, Math.max(0, getPlayerPositionMs() + delta));
    seekToMs(target);
    e.preventDefault();
  } else if (key === "ArrowUp" || key === "ArrowDown") {
    const delta = key === "ArrowUp" ? 5 : -5;
    const nextVal = Math.min(100, Math.max(0, (Number($volume.value) || 0) + delta));
    $volume.value = String(nextVal);
    $volume.dispatchEvent(new Event("input", { bubbles: true }));
    e.preventDefault();
  } else if (key === " ") {
    if (e.repeat || !state.playlist.length) return;
    $play.click();
    e.preventDefault();
  } else if (key === "m" || key === "M") {
    if (e.repeat) return;
    document.getElementById("mute").click();
  } else if (key === "l" || key === "L") {
    if (e.repeat) return;
    $lyricToggle?.click();
  }
});


function wireNewFeatures() {
  const langSelect = document.getElementById("app-language-select");
  if (langSelect) {
    langSelect.value = getLanguage();
    langSelect.addEventListener("change", () => {
      applyLanguage(langSelect.value);
    });
  }

  const fxToggle = document.getElementById("fx-enabled");
  const fxPreset = document.getElementById("fx-preset");
  const fxReset = document.getElementById("fx-reset-btn");
  const fxIds = ["fx-highpass", "fx-lowpass", "fx-drive", "fx-crush", "fx-space", "fx-width", "fx-punch"];
  const fxKeys = {
    "fx-highpass": "highpass", "fx-lowpass": "lowpass", "fx-drive": "drive",
    "fx-crush": "crush", "fx-space": "space", "fx-width": "width", "fx-punch": "punch",
  };
  const saveFx = () => {
    localStorage.setItem("mlbox:fx_on", fxEnabled ? "1" : "0");
    localStorage.setItem("mlbox:fx_params", JSON.stringify(fxParams));
  };
  if (fxToggle) {
    fxToggle.checked = !!fxEnabled;
    fxToggle.addEventListener("change", () => {
      fxEnabled = fxToggle.checked;
      saveFx();
      syncFxToRust();
      syncFxControls();
    });
  }
  if (fxPreset) {
    fxPreset.addEventListener("change", () => applyFxPreset(fxPreset.value));
  }
  if (fxReset) fxReset.addEventListener("click", () => applyFxPreset("flat"));
  for (const id of fxIds) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.value = fxParams[fxKeys[id]];
    el.addEventListener("input", () => {
      fxParams[fxKeys[id]] = Number(el.value);
      curFxPreset = "flat";
      if (fxPreset) fxPreset.value = "flat";
      fxEnabled = true;
      if (fxToggle) fxToggle.checked = true;
      saveFx();
      syncFxToRust();
      syncFxControls();
    });
  }
  syncFxControls();
  syncFxToRust();

  const staffPolicy = document.getElementById("lyric-staff-policy");
  const staffDwell = document.getElementById("lyric-staff-dwell");
  const staffDwellValue = document.getElementById("lyric-staff-dwell-value");
  if (staffPolicy) {
    staffPolicy.value = getStaffPolicy();
    staffPolicy.addEventListener("change", () => {
      localStorage.setItem("mlbox:lyric_staff_policy", staffPolicy.value);
      refreshLyricFilter();
    });
  }
  if (staffDwell) {
    staffDwell.value = getStaffDwellMs();
    const updateDwell = () => {
      localStorage.setItem("mlbox:lyric_staff_dwell", String(staffDwell.value));
      if (staffDwellValue) staffDwellValue.textContent = `${(Number(staffDwell.value) / 1000).toFixed(1)} s`;
      refreshLyricFilter();
    };
    if (staffDwellValue) staffDwellValue.textContent = `${(Number(staffDwell.value) / 1000).toFixed(1)} s`;
    staffDwell.addEventListener("input", updateDwell);
  }

  const sourceMode = document.getElementById("lyric-source-mode");
  if (sourceMode) {
    sourceMode.value = localStorage.getItem("mlbox:lyric_source_mode") || "auto";
    sourceMode.addEventListener("change", () => {
      localStorage.setItem("mlbox:lyric_source_mode", sourceMode.value);
      if (state.playlist[state.index]) loadLyric(state.playlist[state.index]);
    });
  }
  const ttmlFile = document.getElementById("lyric-ttml-file");
  if (ttmlFile) {
    ttmlFile.addEventListener("change", async () => {
      const file = ttmlFile.files && ttmlFile.files[0];
      if (!file) return;
      try {
        const txt = await file.text();
        const ttml = parseTtml(txt);
        if (!ttml?.length) {
          tip("TTML 解析失败，请检查文件结构", "err");
          return;
        }
        const song = state.playlist[state.index];
        if (!song) {
          tip("请先播放一首歌", "err");
          return;
        }
        song.manualTtmlText = txt;
        applyTtmlSidecar(ttml, txt);
        if (song.isLocal) {
          const lib = readLocalLibrary();
          const row = lib?.songs?.find((s) => s.url === song.localPath);
          if (row) {
            row.lrc_text = txt;
            row.lyric_format = "ttml";
            writeLocalLibrary(lib.folder, lib.songs);
          }
        }
        tip("已加载 AMLL TTML 逐字歌词", "ok");
      } catch (err) {
        tip(`导入失败：${err}`, "err");
      } finally {
        ttmlFile.value = "";
      }
    });
  }

  const nextPreview = document.getElementById("next-preview");
  if (nextPreview) {
    nextPreview.addEventListener("click", () => {
      const idx = Number(nextPreview.dataset.index);
      if (Number.isFinite(idx)) playSong(idx);
      else next();
    });
  }
  const nextBtn = document.getElementById("next");
  if (nextBtn) nextBtn.addEventListener("click", updateNextPreview);
  updateNextPreview();

  const dbRebuild = document.getElementById("db-rebuild-btn");
  const dbClear = document.getElementById("db-clear-btn");
  if (dbRebuild) {
    dbRebuild.addEventListener("click", async () => {
      const lib = readLocalLibrary();
      const count = await migrateLocalLibrary(lib);
      await refreshDbStats();
      tip(`已重建 ${count} 首曲目的结构化索引`, "ok");
    });
  }
  if (dbClear) {
    dbClear.addEventListener("click", async () => {
      if (!confirm("清空结构化资料库？本地曲库与设置不会删除。")) return;
      await clearAll();
      await refreshDbStats();
      tip("已清空结构化数据库", "ok");
    });
  }
  refreshDbStats();
  window.addEventListener("mlbox:lang", refreshDbStats);

  const ponderAuto = document.getElementById("ponder-auto-check");
  if (ponderAuto) {
    ponderAuto.checked = getPonderAuto();
    ponderAuto.addEventListener("change", () => {
      setPonderAuto(ponderAuto.checked);
    });
  }
  const ponderReplay = document.getElementById("ponder-replay-btn");
  if (ponderReplay) {
    ponderReplay.addEventListener("click", () => {
      document.getElementById("close-settings-modal")?.click();
      setTimeout(() => startPonder({ force: true }), 180);
    });
  }
}

initI18n();
wireNewFeatures();
const initialLib = readLocalLibrary();
migrateLocalLibrary(initialLib);
if (!IS_PV_WALL && !IS_FLOAT_WINDOW) ponderOnFirstRun();

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      updateNoSongClass();
    });
  });

// 收藏 MV（仅网易云源）
$mvSubscribeBtn?.addEventListener("click", async () => {
  const cookie = getNeCookie();
  if (!cookie) {
    tip("登录后才能收藏 MV", "err");
    return;
  }
  if (!mvCurrent?.id || mvCurrent.source !== "netease") return;
  $mvSubscribeBtn.disabled = true;
  try {
    await tauriInvoke("netease_mv_subscribe", {
      id: String(mvCurrent.id),
      t: true,
      cookie,
    });
    $mvSubscribeBtn.textContent = "已收藏";
    tip("已收藏 MV", "ok");
  } catch (err) {
    tip(String(err || "收藏失败"), "err");
    $mvSubscribeBtn.disabled = false;
  }
});

// 网易云扩展详情（专辑 / 歌手 / 歌单 / 用户 / 发现 / 评论）
initNeteaseExtra({
  invoke: tauriInvoke,
  tip,
  getCookie: getNeCookie,
  playSongFromList,
  doSearch,
  openMv: openMvPage,
  getCurrentSong: () => state.playlist[state.index] || null,
  // 收藏/取消收藏/新建/删除歌单后，刷新左侧「网易云歌单」列表
  onPlaylistChanged: () => {
    nePlaylistsCache = null;
    loadNeUserPlaylists();
  },
});

// 搜索框联想
attachSearchSuggest(document.getElementById("search-page-input"));



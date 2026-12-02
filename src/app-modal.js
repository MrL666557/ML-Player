// app-modal.js — 全局弹窗系统（aiLoading / loading / warning / error / success）
// 动画管线独立于 PV 弹簧系统：统一三次贝塞尔，入场 320ms、退场 260ms。
// 交互：加载态不可关闭；aiLoading 默认不超时，直接等到云端返回；结果态可关闭，error 附带重试。

import sparklesLoaderUrl from "./assets/sparkles-loader.svg";

const MIN_SHOW_MS = 500;
const EXIT_MS = 260;
// 0 = 不自动超时，一直等到请求成功或失败；需要时可传 timeoutMs 开启
const AI_TIMEOUT_MS = 0;

const STATES = new Set(["aiLoading", "loading", "warning", "error", "success"]);

const DEFAULT_TEXT = {
  aiLoading: ["AI 正在生成", "正在分析歌曲情绪与歌词意象…"],
  loading: ["加载中", "正在处理，请稍候…"],
  warning: ["需要注意", ""],
  error: ["操作失败", "请稍后重试。"],
  success: ["已完成", ""],
};

// 直接使用上传的 Sparkles Loop Loader（内联 SMIL 动画，保持原样）
const AI_LOADER = `<img class="app-ai-loader" src="${sparklesLoaderUrl}" alt="" aria-hidden="true" />`;

const ICONS = {
  warning: `<svg class="app-modal-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 2.8 20h18.4L12 3.5Z"/><path d="M12 9.5v5"/><circle cx="12" cy="17.4" r="0.9" fill="currentColor" stroke="none"/></svg>`,
  error: `<svg class="app-modal-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4"/></svg>`,
  success: `<svg class="app-modal-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M7.8 12.4l3 3 5.4-6"/></svg>`,
  loading: `<span class="app-modal-ring" aria-hidden="true"></span>`,
};

let root = null;
let card = null;
let iconEl = null;
let titleEl = null;
let msgEl = null;
let actionsEl = null;
let miniEl = null;
let miniIconEl = null;
let miniTextEl = null;

let state = null;
let shownAt = 0;
let refreshToken = 0;
let exitTimer = 0;
let waitTimer = 0;
let stateTimer = 0;
let autoTimer = 0;
let miniTimer = 0;
let currentRetry = null;
let miniOpen = false;
let miniAction = null;
let miniDoneText = "";
let miniBusyText = "";

function ensure() {
  if (root) return;
  root = document.createElement("div");
  root.className = "app-modal";
  root.id = "app-modal";
  root.hidden = true;
  root.setAttribute("aria-hidden", "true");
  root.innerHTML = `
    <div class="app-modal-backdrop"></div>
    <div class="app-modal-card" role="dialog" aria-modal="true" aria-live="polite">
      <button class="app-modal-min" type="button" aria-label="最小化" title="最小化">–</button>
      <div class="app-modal-icon"></div>
      <div class="app-modal-title"></div>
      <div class="app-modal-msg"></div>
      <div class="app-modal-actions"></div>
    </div>
    <div class="app-modal-mini" role="button" tabindex="0" hidden>
      <span class="app-modal-mini-icon"></span>
      <span class="app-modal-mini-text"></span>
    </div>`;
  document.body.appendChild(root);
  card = root.querySelector(".app-modal-card");
  iconEl = root.querySelector(".app-modal-icon");
  titleEl = root.querySelector(".app-modal-title");
  msgEl = root.querySelector(".app-modal-msg");
  actionsEl = root.querySelector(".app-modal-actions");

  root.querySelector(".app-modal-min").addEventListener("click", (e) => {
    e.stopPropagation();
    minimizeAppModal();
  });
  miniEl = root.querySelector(".app-modal-mini");
  miniIconEl = miniEl.querySelector(".app-modal-mini-icon");
  miniTextEl = miniEl.querySelector(".app-modal-mini-text");
  miniEl.addEventListener("click", () => {
    if (state === "success") {
      const fn = miniAction;
      hideAppModal();
      if (typeof fn === "function") fn();
      return;
    }
    restoreAppModal();
  });

  root.querySelector(".app-modal-backdrop").addEventListener("click", () => {
    if (isClosable(state)) hideAppModal();
    // 进行中允许点遮罩收起成小胶囊，避免挡住歌词页等操作
    else minimizeAppModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !root.hidden && isClosable(state)) hideAppModal();
  });
}

function isClosable(s) {
  return s === "warning" || s === "error" || s === "success";
}

function clearTimers() {
  clearTimeout(exitTimer);
  clearTimeout(waitTimer);
  clearTimeout(stateTimer);
  clearTimeout(autoTimer);
  clearTimeout(miniTimer);
  exitTimer = waitTimer = stateTimer = autoTimer = 0;
}

function addButton(label, kind, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `app-modal-btn${kind ? ` is-${kind}` : ""}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  actionsEl.appendChild(btn);
}

function render(next, opts) {
  const [defTitle, defMsg] = DEFAULT_TEXT[next] || DEFAULT_TEXT.loading;
  root.dataset.state = next;
  card.dataset.state = next;

  iconEl.innerHTML =
    next === "aiLoading" ? AI_LOADER : next === "loading" ? ICONS.loading : ICONS[next] || "";

  titleEl.textContent = opts.title || defTitle;
  const msg = opts.message !== undefined ? opts.message : defMsg;
  msgEl.textContent = msg || "";
  msgEl.hidden = !msg;

  // 只有进行中的状态可以最小化
  const minBtn = root.querySelector(".app-modal-min");
  if (minBtn) minBtn.hidden = !(next === "aiLoading" || next === "loading");

  actionsEl.innerHTML = "";
  actionsEl.hidden = !isClosable(next);
  if (next === "error") {
    addButton("重试", "primary", () => {
      const fn = currentRetry;
      if (typeof fn === "function") fn();
      else hideAppModal();
    });
    addButton("关闭", "", hideAppModal);
  } else if (next === "success") {
    if (typeof miniAction === "function") {
      addButton("查看", "primary", () => {
        const fn = miniAction;
        hideAppModal();
        fn();
      });
    }
    addButton("关闭", "", hideAppModal);
  } else if (next === "warning") {
    addButton("关闭", "", hideAppModal);
  }
}

// 最小化后用顶部小胶囊提示，不阻塞其他操作
function syncMini() {
  if (!miniEl) return;
  miniEl.hidden = !miniOpen;
  root.classList.toggle("is-mini", miniOpen);
  if (!miniOpen) return;
  miniEl.classList.remove("is-hiding");
  const done = state === "success";
  const failed = state === "error";
  miniEl.dataset.state = state || "";
  miniIconEl.innerHTML = done
    ? ICONS.success
    : failed
      ? ICONS.error
      : state === "aiLoading"
        ? AI_LOADER
        : ICONS.loading;
  miniTextEl.textContent = done
    ? miniDoneText || "已完成 · 点击查看"
    : failed
      ? "生成失败 · 点击查看"
      : miniBusyText || "正在处理…";
}

function minimizeAppModal() {
  if (!root || root.hidden) return;
  if (state !== "aiLoading" && state !== "loading") return;
  miniOpen = true;
  syncMini();
}

function restoreAppModal() {
  miniOpen = false;
  if (!root) return;
  root.classList.remove("is-mini");
  if (miniEl && !miniEl.hidden) {
    miniEl.classList.add("is-hiding");
    setTimeout(() => {
      if (miniOpen) return;
      miniEl.hidden = true;
      miniEl.classList.remove("is-hiding");
    }, 180);
  }
}

function exitNow(cb) {
  card.classList.remove("is-open");
  card.classList.add("is-closing");
  exitTimer = setTimeout(() => {
    card.classList.remove("is-closing");
    cb();
  }, EXIT_MS);
}

function startExit(waitMs, cb) {
  if (waitMs > 0) {
    waitTimer = setTimeout(() => exitNow(cb), waitMs);
  } else {
    exitNow(cb);
  }
}

export function showAppModal(options = {}) {
  ensure();
  const next = STATES.has(options.state) ? options.state : "loading";
  const token = ++refreshToken;
  clearTimers();

  // 重试回调要跨状态保留：超时切 error 后仍能重试原任务
  if (typeof options.onRetry === "function") currentRetry = options.onRetry;
  miniAction = typeof options.miniAction === "function" ? options.miniAction : null;
  if (typeof options.miniDoneText === "string") miniDoneText = options.miniDoneText;
  if (typeof options.miniBusyText === "string") miniBusyText = options.miniBusyText;

  const paint = () => {
    if (token !== refreshToken) return;
    render(next, options);
    state = next;
    if (miniOpen) syncMini();
    shownAt = performance.now();
    root.hidden = false;
    root.setAttribute("aria-hidden", "false");
    // 先让浏览器记录初始缩放，再加 is-open 触发过渡
    void card.offsetWidth;
    card.classList.remove("is-closing");
    card.classList.add("is-open");

    if (next === "aiLoading") {
      const limit =
        options.timeoutMs === undefined ? AI_TIMEOUT_MS : Number(options.timeoutMs) || 0;
      if (limit > 0) {
        stateTimer = setTimeout(
          () => {
            if (token !== refreshToken) return;
            if (typeof options.onTimeout === "function") options.onTimeout();
            showAppModal({
              state: "error",
              title: "AI 生成超时",
              message:
                options.timeoutMessage ||
                `云端 AI 响应超过 ${Math.round(limit / 1000)} 秒，请重试。`,
              onRetry: currentRetry,
            });
          },
          limit,
        );
      }
      // 生成较久时自动收起成小胶囊，保证歌词页等其他操作不被遮挡
      const autoMin = Number(options.autoMinimizeMs) || 0;
      if (autoMin > 0) {
        miniTimer = setTimeout(() => {
          if (state === "aiLoading" && !miniOpen) minimizeAppModal();
        }, autoMin);
      }
    }

    // success 展示后自动退场；最小化时保留胶囊等用户点击
    if (next === "success") {
      const delay = options.autoClose === false ? 0 : Number(options.autoClose) || 1400;
      if (delay > 0 && !miniOpen) autoTimer = setTimeout(hideAppModal, delay);
    }
  };

  if (state && !root.hidden) {
    // 状态切换：先停留满最小展示时长，再退场，再入场，禁止硬切
    const wait = Math.max(0, MIN_SHOW_MS - (performance.now() - shownAt));
    startExit(wait, paint);
  } else {
    paint();
  }
}

export function hideAppModal() {
  if (!root || root.hidden) return;
  refreshToken++;
  const wasState = state;
  clearTimers();
  miniOpen = false;
  const wait = Math.max(0, MIN_SHOW_MS - (performance.now() - shownAt));
  startExit(wait, () => {
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    root.classList.remove("is-mini");
    if (miniEl) miniEl.hidden = true;
    if (wasState === state) state = null;
  });
}

export function isAppModalOpen() {
  return !!root && !root.hidden;
}

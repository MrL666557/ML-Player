import { getLanguage, t } from "./i18n.js";

const DONE_KEY = "mlbox:ponder_done";
const AUTO_KEY = "mlbox:ponder_auto";

const STEPS = [
  {
    title: "欢迎使用 ML Player",
    text: "这里是你的音乐空间。花 30 秒熟悉主要区域，随时可以跳过。",
    target: null,
  },
  {
    title: "侧栏导航",
    text: "侧栏汇集了首页、发现、搜索与本地曲库。",
    target: "#leftbar",
    place: "right",
  },
  {
    title: "搜索",
    text: "顶部搜索可以按关键词、歌词或 AI 语义找歌。",
    target: "#search-open-btn",
    place: "bottom",
  },
  {
    title: "播放栏",
    text: "播放栏控制播放、音量与音效；点开均衡器可进入音效链。",
    target: "#player",
    place: "top",
  },
  {
    title: "歌词",
    text: "歌词页支持逐字时间与多种视觉样式。",
    target: "#lyric-toggle",
    place: "top",
  },
  {
    title: "设置",
    text: "设置里可以调整外观、音效与资料库。新手引导可以随时重播。",
    target: "#settings-btn",
    place: "bottom",
  },
];

let state = null;
let removeTimer = 0;

function ensureRoot() {
  let root = document.getElementById("ponder-root");
  if (root) return root;
  root = document.createElement("div");
  root.id = "ponder-root";
  root.innerHTML = `
    <div class="ponder-panel" data-p="top"></div>
    <div class="ponder-panel" data-p="left"></div>
    <div class="ponder-panel" data-p="right"></div>
    <div class="ponder-panel" data-p="bottom"></div>
    <div class="ponder-ring"></div>
    <div class="ponder-card" role="dialog" aria-live="polite">
      <div class="ponder-kicker"></div>
      <div class="ponder-title"></div>
      <div class="ponder-text"></div>
      <div class="ponder-foot">
        <div class="ponder-dots"></div>
        <div class="ponder-actions">
          <button class="ponder-skip" type="button">跳过</button>
          <button class="ponder-prev ghost-btn" type="button">上一步</button>
          <button class="ponder-next primary-btn" type="button">下一步</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(root);
  root.querySelector(".ponder-skip").addEventListener("click", () => finishPonder());
  root.querySelector(".ponder-prev").addEventListener("click", () => stepPonder(-1));
  root.querySelector(".ponder-next").addEventListener("click", () => {
    if (state.index >= STEPS.length - 1) finishPonder();
    else stepPonder(1);
  });
  return root;
}

function visibleRect(selector) {
  if (!selector) return null;
  const el = document.querySelector(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return null;
  if (getComputedStyle(el).visibility === "hidden" || getComputedStyle(el).display === "none") return null;
  return rect;
}

function placeCard(rect) {
  const root = document.getElementById("ponder-root");
  if (!root) return;
  const card = root.querySelector(".ponder-card");
  const step = STEPS[state.index];
  if (!rect) {
    card.style.left = "50%";
    card.style.top = "50%";
    card.style.transform = "translate(-50%, -50%)";
    card.dataset.place = "center";
    return;
  }
  const gap = 18;
  const cardW = Math.min(370, window.innerWidth - 32);
  let left;
  let top;
  const place = step.place || "auto";
  if (place === "right" && rect.right + cardW + gap < window.innerWidth) {
    left = rect.right + gap;
    top = Math.max(80, Math.min(window.innerHeight - 260, rect.top + rect.height / 2 - 120));
  } else if (place === "bottom" && rect.bottom + gap + 220 < window.innerHeight) {
    left = Math.max(18, Math.min(window.innerWidth - cardW - 18, rect.left));
    top = rect.bottom + gap;
  } else if (rect.top > 260) {
    left = Math.max(18, Math.min(window.innerWidth - cardW - 18, rect.left));
    top = rect.top - 230;
  } else {
    left = Math.max(18, Math.min(window.innerWidth - cardW - 18, rect.left));
    top = Math.min(window.innerHeight - 220, rect.bottom + gap);
  }
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.transform = "none";
  card.dataset.place = place;
}

function setPanel(p, left, top, width, height) {
  const root = document.getElementById("ponder-root");
  const el = root?.querySelector(`.ponder-panel[data-p="${p}"]`);
  if (!el) return;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.width = `${Math.max(0, width)}px`;
  el.style.height = `${Math.max(0, height)}px`;
  el.style.display = width > 0 && height > 0 ? "block" : "none";
}

function layoutPonder() {
  if (!state) return;
  const root = document.getElementById("ponder-root");
  if (!root) return;
  const step = STEPS[state.index];
  const target = visibleRect(step.target);
  const ring = root.querySelector(".ponder-ring");
  if (!target) {
    setPanel("top", 0, 0, window.innerWidth, window.innerHeight);
    setPanel("left", 0, 0, 0, 0);
    setPanel("right", 0, 0, 0, 0);
    setPanel("bottom", 0, 0, 0, 0);
    ring.style.display = "none";
    placeCard(null);
    return;
  }
  const pad = 8;
  const r = {
    left: Math.max(0, target.left - pad),
    top: Math.max(0, target.top - pad),
    right: Math.min(window.innerWidth, target.right + pad),
    bottom: Math.min(window.innerHeight, target.bottom + pad),
  };
  setPanel("top", 0, 0, window.innerWidth, r.top);
  setPanel("bottom", 0, r.bottom, window.innerWidth, window.innerHeight - r.bottom);
  setPanel("left", 0, r.top, r.left, r.bottom - r.top);
  setPanel("right", r.right, r.top, window.innerWidth - r.right, r.bottom - r.top);
  ring.style.display = "block";
  ring.style.left = `${r.left}px`;
  ring.style.top = `${r.top}px`;
  ring.style.width = `${r.right - r.left}px`;
  ring.style.height = `${r.bottom - r.top}px`;
  placeCard(r);
}

function renderPonder() {
  const root = document.getElementById("ponder-root");
  if (!root || !state) return;
  const step = STEPS[state.index];
  root.querySelector(".ponder-kicker").textContent = getLanguage() === "en"
    ? `Step ${state.index + 1} / ${STEPS.length}`
    : `${state.index + 1} / ${STEPS.length}`;
  root.querySelector(".ponder-title").textContent = t(step.title);
  root.querySelector(".ponder-text").textContent = t(step.text);
  const dots = root.querySelector(".ponder-dots");
  dots.innerHTML = STEPS.map((_, i) => `<i class="${i === state.index ? "on" : ""}"></i>`).join("");
  root.querySelector(".ponder-prev").style.visibility = state.index === 0 ? "hidden" : "visible";
  root.querySelector(".ponder-skip").textContent = t("跳过");
  root.querySelector(".ponder-prev").textContent = t("上一步");
  root.querySelector(".ponder-next").textContent = t(state.index === STEPS.length - 1 ? "完成" : "下一步");
  layoutPonder();
}

function stepPonder(dir) {
  if (!state) return;
  state.index = Math.max(0, Math.min(STEPS.length - 1, state.index + dir));
  renderPonder();
}

export function startPonder(options = {}) {
  if (!options.force && (localStorage.getItem(DONE_KEY) === "1" || localStorage.getItem(AUTO_KEY) === "0")) return;
  if (state) return;
  clearTimeout(removeTimer);
  const root = ensureRoot();
  root.classList.remove("ponder-out");
  root.classList.add("ponder-in");
  state = { index: 0 };
  renderPonder();
  window.addEventListener("resize", layoutPonder);
  window.addEventListener("scroll", layoutPonder, true);
  document.addEventListener("keydown", onKey);
}

function onKey(e) {
  if (!state) return;
  if (e.key === "Escape") finishPonder();
  else if (e.key === "Enter" && e.target?.closest?.("button")) return;
  else if (e.key === "ArrowRight" || e.key === "Enter") stepPonder(1);
  else if (e.key === "ArrowLeft") stepPonder(-1);
}

export function finishPonder() {
  localStorage.setItem(DONE_KEY, "1");
  const root = document.getElementById("ponder-root");
  if (root) {
    root.classList.remove("ponder-in");
    root.classList.add("ponder-out");
    clearTimeout(removeTimer);
    removeTimer = setTimeout(() => root.remove(), 320);
  }
  state = null;
  window.removeEventListener("resize", layoutPonder);
  window.removeEventListener("scroll", layoutPonder, true);
  document.removeEventListener("keydown", onKey);
}

export function ponderOnFirstRun() {
  if (localStorage.getItem(DONE_KEY) === "1" || localStorage.getItem(AUTO_KEY) === "0") return;
  setTimeout(() => {
    if (!document.hidden) startPonder();
  }, 1100);
}

export function setPonderAuto(on) {
  localStorage.setItem(AUTO_KEY, on ? "1" : "0");
  if (!on) localStorage.removeItem(DONE_KEY);
}

export function getPonderAuto() {
  return localStorage.getItem(AUTO_KEY) !== "0";
}

window.mlPonder = { startPonder, finishPonder, setPonderAuto, getPonderAuto };

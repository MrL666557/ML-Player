// decor-layer.js — 歌词页装饰层（水母 / 星尘 / 涟漪 / 小怪兽 / 声波花）
// 命名约定：decor-* 为装饰层模块；vis-* 为歌词可视化样式模块

import {
  drawJelly,
  makeJelly,
  drawGarden,
  makeGarden,
  drawGalaxy,
  drawRipple,
  drawMonster,
} from "./pv-scenes.js";
import { createBeatGrid } from "./beat-grid.js";

const DECOR_KEYS = ["jelly", "galaxy", "ripple", "monster", "garden"];
const STORE_KEY = "mlbox:vis_decor";
const IMAGE_KEY = "mlbox:decor_image";
const IMAGE_ON_KEY = "mlbox:decor_image_on";
const PARTICLE_IMG_KEY = "mlbox:decor_particle_image";
const PARTICLE_ON_KEY = "mlbox:decor_particle_on";

const JELLY_COUNT = 5;

const GARDEN_COUNT_MIN = 10;
const GARDEN_COUNT_MAX = 20;
const GARDEN_BASE = 0.075;

/** 每种装饰各自的可调参数，设置页「装饰微调」按已开启的装饰动态生成 */
export const DECOR_PARAM_SCHEMA = {
  jelly: [
    { key: "size", label: "水母大小", desc: "单只水母伞体半径倍率", min: 0.6, max: 1.8, step: 0.05, def: 1, unit: "×" },
    { key: "count", label: "水母数量", desc: "画布内的水母只数", min: 2, max: 10, step: 1, def: JELLY_COUNT, unit: " 只" },
    { key: "swim", label: "游动速度", desc: "触手摆动与漂浮的快慢", min: 0.3, max: 2.4, step: 0.05, def: 1, unit: "×" },
    { key: "tent", label: "触手长度", desc: "触手相对伞体的长度倍率", min: 0.5, max: 1.8, step: 0.05, def: 1, unit: "×" },
    { key: "px", label: "横向位置", desc: "整群水母在窗口内的横向位置", min: 0, max: 1, step: 0.005, def: 0.5, unit: "", hidden: true },
    { key: "py", label: "纵向位置", desc: "整群水母在窗口内的纵向位置", min: 0, max: 1, step: 0.005, def: 0.5, unit: "", hidden: true },
  ],
  galaxy: [
    { key: "count", label: "星尘数量", desc: "同时存在的星点数量", min: 40, max: 320, step: 10, def: 180, unit: " 颗" },
    { key: "size", label: "星点大小", desc: "星点半径倍率", min: 0.4, max: 2.2, step: 0.05, def: 1, unit: "×" },
  ],
  ripple: [
    { key: "speed", label: "扩散速度", desc: "水波向外扩散的快慢", min: 0.2, max: 2, step: 0.05, def: 1, unit: "×" },
    { key: "width", label: "水波线宽", desc: "涟漪线条的基础粗细", min: 0.5, max: 6, step: 0.1, def: 2, unit: "px" },
  ],
  monster: [
    { key: "size", label: "怪兽大小", desc: "小怪兽整体半径倍率", min: 0.5, max: 1.8, step: 0.05, def: 1, unit: "×" },
    { key: "mouth", label: "张嘴幅度", desc: "随低音张口的幅度", min: 0, max: 1.4, step: 0.05, def: 0.7, unit: "×" },
    { key: "px", label: "横向位置", desc: "小怪兽在窗口内的横向位置", min: 0, max: 1, step: 0.005, def: 0.55, unit: "", hidden: true },
    { key: "py", label: "纵向位置", desc: "小怪兽在窗口内的纵向位置", min: 0, max: 1, step: 0.005, def: 0.9, unit: "", hidden: true },
  ],
  garden: [
    { key: "length", label: "花朵大小", desc: "声波花花瓣长度倍率", min: 0.5, max: 1.8, step: 0.05, def: 1, unit: "×" },
    { key: "count", label: "花朵数量", desc: "画布内随机散布的花朵数", min: 4, max: 30, step: 1, def: 14, unit: " 朵" },
    { key: "petals", label: "花瓣数", desc: "每朵花的花瓣数量", min: 5, max: 22, step: 1, def: 14, unit: " 瓣" },
    { key: "spin", label: "旋转速度", desc: "花朵随节拍旋转的快慢", min: 0.2, max: 3, step: 0.05, def: 1, unit: "×" },
    { key: "px", label: "横向位置", desc: "整片花丛在窗口内的横向位置", min: 0, max: 1, step: 0.005, def: 0.5, unit: "", hidden: true },
    { key: "py", label: "纵向位置", desc: "整片花丛在窗口内的纵向位置", min: 0, max: 1, step: 0.005, def: 0.5, unit: "", hidden: true },
  ],
  image: [
    { key: "size", label: "图片大小", desc: "图片最长边占画布的比例倍率", min: 0.4, max: 2, step: 0.05, def: 1, unit: "×" },
    { key: "breath", label: "呼吸幅度", desc: "静息时的缩放呼吸幅度", min: 0, max: 1.5, step: 0.05, def: 1, unit: "×" },
    { key: "energy", label: "鼓点增益", desc: "随电平/低音放大的幅度", min: 0, max: 2, step: 0.05, def: 1, unit: "×" },
    { key: "beat", label: "节拍跟随", desc: "呼吸改为对齐真实 BPM 鼓点，0 为自由呼吸", min: 0, max: 1, step: 0.05, def: 0.7, unit: "" },
    { key: "alpha", label: "不透明度", desc: "图片整体透明度", min: 0.2, max: 1, step: 0.02, def: 1, unit: "×" },
    { key: "px", label: "横向位置", desc: "图片中心在窗口内的横向位置", min: 0, max: 1, step: 0.005, def: 0.8, unit: "", hidden: true },
    { key: "py", label: "纵向位置", desc: "图片中心在窗口内的纵向位置", min: 0, max: 1, step: 0.005, def: 0.5, unit: "", hidden: true },
  ],
  particles: [
    { key: "count", label: "粒子数量", desc: "同时存在的粒子数", min: 8, max: 220, step: 1, def: 56, unit: " 个" },
    { key: "size", label: "粒子大小", desc: "粒子最长边相对画面短边的比例", min: 0.03, max: 0.32, step: 0.01, def: 0.09, unit: "" },
    { key: "speed", label: "漂移速度", desc: "粒子漂浮/上浮的快慢", min: 0.2, max: 2.6, step: 0.05, def: 1, unit: "×" },
    { key: "spread", label: "散布范围", desc: "粒子围绕定位点分布的范围", min: 0.1, max: 0.9, step: 0.01, def: 0.34, unit: "" },
    { key: "alpha", label: "不透明度", desc: "粒子整体透明度", min: 0.2, max: 1, step: 0.02, def: 0.9, unit: "×" },
    { key: "spin", label: "旋转速度", desc: "粒子自身旋转快慢，0 为不转", min: -1, max: 1, step: 0.05, def: 0.2, unit: "×" },
    { key: "px", label: "横向位置", desc: "粒子群中心在窗口内的横向位置", min: 0, max: 1, step: 0.005, def: 0.5, unit: "", hidden: true },
    { key: "py", label: "纵向位置", desc: "粒子群中心在窗口内的纵向位置", min: 0, max: 1, step: 0.005, def: 0.5, unit: "", hidden: true },
  ],
};

function rnd(min, max) {
  return min + Math.random() * (max - min);
}

function buildJellyLayout(aspect, avoid, count) {
  const items = [];
  for (let i = 0; i < count; i++) {
    let spot = null;
    for (let t = 0; t < 70 && !spot; t++) {
      const side = Math.floor(Math.random() * 4);
      let nx;
      let ny;
      if (side === 0) {
        nx = rnd(0.05, 0.26);
        ny = rnd(0.12, 0.88);
      } else if (side === 1) {
        nx = rnd(0.74, 0.95);
        ny = rnd(0.12, 0.88);
      } else if (side === 2) {
        nx = rnd(0.22, 0.78);
        ny = rnd(0.07, 0.22);
      } else {
        nx = rnd(0.22, 0.78);
        ny = rnd(0.78, 0.92);
      }
      let ok = true;
      for (const it of items) {
        if (Math.hypot((it.x - nx) * aspect, it.y - ny) < 0.2) {
          ok = false;
          break;
        }
      }
      if (ok) {
        for (const it of avoid) {
          if (Math.hypot((it.x - nx) * aspect, it.y - ny) < 0.16) {
            ok = false;
            break;
          }
        }
      }
      if (ok && Math.hypot((nx - 0.55) * aspect, ny - 0.9) < 0.18) ok = false;
      if (ok) spot = { x: nx, y: ny };
    }
    if (!spot) spot = { x: rnd(0.06, 0.94), y: rnd(0.1, 0.9) };
    items.push({ ...spot, s: rnd(0.5, 0.78), phase: Math.random() * Math.PI * 2 });
  }
  return items;
}

function buildGardenLayout(aspect, count) {
  const total = Math.max(1, Math.round(count));
  const items = [];
  for (let i = 0; i < total; i++) {
    let spot = null;
    for (let t = 0; t < 60 && !spot; t++) {
      const limit = t < 40 ? 0.13 : 0.09;
      const ang = Math.random() * Math.PI * 2;
      const rad = rnd(0.12, 0.62);
      const nx = 0.5 + (Math.cos(ang) * rad) / aspect;
      const ny = 0.5 + Math.sin(ang) * rad;
      if (nx < 0.05 || nx > 0.95 || ny < 0.05 || ny > 0.95) continue;
      if (Math.hypot((nx - 0.55) * aspect, ny - 0.9) < 0.15) continue;
      let ok = true;
      for (const it of items) {
        if (Math.hypot((it.x - nx) * aspect, it.y - ny) < limit) {
          ok = false;
          break;
        }
      }
      if (ok) spot = { x: nx, y: ny };
    }
    if (!spot) spot = { x: rnd(0.08, 0.92), y: rnd(0.08, 0.92) };
    items.push({ ...spot, s: rnd(0.6, 1.1), phase: Math.random() * Math.PI * 2 });
  }
  return items;
}

const DEFAULTS = {};
for (const key of Object.keys(DECOR_PARAM_SCHEMA)) {
  DEFAULTS[key] = {};
  for (const item of DECOR_PARAM_SCHEMA[key]) DEFAULTS[key][item.key] = item.def;
}

function loadStore() {
  const out = {};
  let raw = {};
  try {
    raw = JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {};
  } catch (e) {
    raw = {};
  }
  for (const key of DECOR_KEYS) out[key] = !!raw[key];
  out.image = localStorage.getItem(IMAGE_ON_KEY) === "1" || !!raw.image;
  out.particles = localStorage.getItem(PARTICLE_ON_KEY) === "1" || !!raw.particles;
  return out;
}

function saveStore(values) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(values));
  } catch (e) {}
}

function parseColor(str, fallback) {
  const s = String(str || "").trim();
  let m = s.match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (m) return { r: +m[1], g: +m[2], b: +m[3] };
  m = s.match(/#([0-9a-f]{6})/i);
  if (m) {
    return {
      r: parseInt(m[1].slice(0, 2), 16),
      g: parseInt(m[1].slice(2, 4), 16),
      b: parseInt(m[1].slice(4, 6), 16),
    };
  }
  return fallback;
}

const FALLBACK_A = { r: 127, g: 92, b: 255 };
const FALLBACK_B = { r: 78, g: 205, b: 196 };

export function createDecorLayer(opts = {}) {
  const page = document.getElementById("lyric-page");
  if (!page) {
    return {
      setEnabled() {},
      isEnabled: () => false,
      values: () => loadStore(),
      params: {},
      setParams() {},
      getParams() { return {}; },
      setImage() {},
      setImageEnabled() {},
      setParticleImage() {},
      setParticlesEnabled() {},
      imageSrc: () => "",
      imageSize: () => ({ w: 0, h: 0 }),
      particleImageSrc: () => "",
      particleImageSize: () => ({ w: 0, h: 0 }),
      imageFailed: () => false,
      particleImageFailed: () => false,
      bpm: () => 0,
      refresh() {},
      sync() {},
      destroy() {},
    };
  }

  const enabled = loadStore();
  const params = JSON.parse(JSON.stringify(DEFAULTS));
  const beatGrid = createBeatGrid();

  let canvas = page.querySelector("#decor-canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "decor-canvas";
    canvas.className = "decor-canvas";
    const pv = page.querySelector("#pv-canvas");
    if (pv && pv.parentNode === page) page.insertBefore(canvas, pv);
    else page.appendChild(canvas);
  }
  const ctx = canvas.getContext("2d");

  let dpr = 1;
  let w = 0;
  let h = 0;
  let raf = 0;
  let lastTs = 0;
  let time = 0;
  let pulse = 0;
  let bassAvg = 0;
  let palette = { a: FALLBACK_A, b: FALLBACK_B };
  let paletteAt = -1e9;
  let anim = 0;
  let animTarget = 1;
  let pendingReset = false;

  const bands = {
    level: 0,
    bass: 0,
    treble: 0,
    spectrum: new Array(32).fill(0),
    wave: new Array(48).fill(0),
  };

  const st = {
    jelly: { items: [] },
    garden: { items: [] },
    galaxy: {},
    ripple: {},
    monster: { wob: Math.random() * 6 },
    particles: { items: [] },
  };

  // 动图（GIF）用一层 <img> 直接播，canvas drawImage 只会定格在第一帧
  let gifEl = null;

  function ensureGifEl() {
    if (gifEl && gifEl.isConnected) return gifEl;
    gifEl = document.createElement("img");
    gifEl.className = "decor-image-el";
    gifEl.alt = "";
    gifEl.draggable = false;
    const pv = page.querySelector("#pv-ai-canvas") || page.querySelector(".pv-canvas");
    if (pv && pv.parentNode === page) page.insertBefore(gifEl, pv.nextSibling);
    else page.appendChild(gifEl);
    return gifEl;
  }

  function hideGif() {
    if (gifEl) gifEl.style.display = "none";
  }

  // 自定义图片装饰：图片自然尺寸在这里记录，绘制时等比缩放
  const image = { img: null, src: "", nw: 0, nh: 0, animated: false, err: false };
  // 图片粒子：用自己的图作为粒子贴图
  const pimage = { img: null, src: "", nw: 0, nh: 0, animated: false, err: false };
  let drawDt = 1 / 60;

  function resetJelly(avoid = []) {
    const aspect = w > 0 && h > 0 ? w / h : 16 / 9;
    const count = Math.max(1, Math.round(params.jelly.count || JELLY_COUNT));
    st.jelly.items = buildJellyLayout(aspect, avoid, count).map((p) => ({
      ...p,
      state: makeJelly(),
    }));
  }

  function resetGarden() {
    const aspect = w > 0 && h > 0 ? w / h : 16 / 9;
    const count = Math.max(4, Math.round(params.garden.count || GARDEN_COUNT_MIN));
    const petals = Math.max(4, Math.round(params.garden.petals || 14));
    st.garden.items = buildGardenLayout(aspect, count).map((p) => ({
      ...p,
      state: makeGarden(petals),
    }));
  }

  function resetScene(key) {
    if (key === "jelly") resetJelly(st.garden.items);
    else if (key === "garden") resetGarden();
    else if (key === "galaxy") {
      st.galaxy = {};
    } else if (key === "ripple") {
      st.ripple = { ripples: [] };
    } else if (key === "monster") {
      st.monster = { wob: Math.random() * 6 };
    } else if (key === "particles") {
      st.particles = { items: [] };
    }
  }

  function rebuildAll() {
    resetScene("garden");
    resetJelly(st.garden.items);
    resetScene("galaxy");
    resetScene("ripple");
    resetScene("monster");
    resetScene("particles");
  }

  // 参数变更：只重建受影响的场景，避免每次拖动都把整层重新洗牌
  function applyParams(next) {
    if (!next) return;
    for (const key of Object.keys(params)) {
      const src = next[key];
      if (!src) continue;
      const prev = params[key];
      let reset = false;
      for (const k of Object.keys(prev)) {
        const v = Number(src[k]);
        if (!isFinite(v)) continue;
        if (prev[k] !== v) {
          if (
            (key === "jelly" && k === "count") ||
            (key === "garden" && (k === "count" || k === "petals"))
          ) {
            reset = true;
          }
          prev[k] = v;
        }
      }
      if (reset) resetScene(key);
    }
    sync();
  }

  function applyImg(target, src) {
    target.src = src || "";
    target.img = null;
    target.err = false;
    target.animated = /^data:image\/gif/i.test(target.src);
    target.nw = 0;
    target.nh = 0;
    if (!target.src) {
      if (target === image) hideGif();
      sync();
      return;
    }
    const img = new Image();
    img.onload = () => {
      target.img = img;
      target.nw = img.naturalWidth || img.width || 1;
      target.nh = img.naturalHeight || img.height || 1;
      if (target === image && image.animated) {
        const el = ensureGifEl();
        el.src = target.src;
        el.style.display = "block";
      } else if (target === image) {
        hideGif();
      }
      window.dispatchEvent(new CustomEvent("mlbox:decor-image-load", { detail: { kind: target === pimage ? "particle" : "image" } }));
      sync();
    };
    img.onerror = () => {
      target.img = null;
      target.err = true;
      if (target === image) hideGif();
      window.dispatchEvent(new CustomEvent("mlbox:decor-image-error", { detail: { kind: target === pimage ? "particle" : "image" } }));
      sync();
    };
    img.src = target.src;
  }

  function applyImage(src) {
    applyImg(image, src);
  }

  function applyParticleImage(src) {
    applyImg(pimage, src);
  }

  // 装饰在窗口内的定位点（0~1），默认值来自参数表
  function anchorOf(key) {
    const p = params[key] || {};
    const defX = key === "image" ? 0.8 : key === "monster" ? 0.55 : 0.5;
    const defY = key === "monster" ? 0.9 : 0.5;
    const x = Number.isFinite(p.px) ? p.px : defX;
    const y = Number.isFinite(p.py) ? p.py : defY;
    return { x, y };
  }

  function drawImageDecor() {
    const p = params.image;
    if (!image.img || !image.nw || !image.nh) return;
    const budget = Math.min(w, h) * 0.26 * (p.size || 1);
    const ratio = image.nw / image.nh;
    let dw = ratio >= 1 ? budget : budget * ratio;
    let dh = ratio >= 1 ? budget / ratio : budget;
    const fit = Math.min(1, (w * 0.55) / dw, (h * 0.72) / dh);
    dw *= fit;
    dh *= fit;

    const a = anchorOf("image");
    const cx = a.x * w;
    const cy = a.y * h;
    const beatMix = p.beat ?? 0.7;
    const beatEnv = beatGrid.envelope();
    const breath =
      1 +
      p.breath *
      (0.05 * Math.sin(time * 1.5) * (1 - beatMix) + 0.085 * beatEnv * beatMix);
    const energy = 1 + (p.energy ?? 1) * (bands.level * 0.14 + bands.bass * 0.12);
    const k = breath * energy;
    const dwK = dw * k;
    const dhK = dh * k;

    // 动图交给 DOM <img>：位置/大小/透明度照旧按节拍更新
    if (image.animated) {
      const el = ensureGifEl();
      if (el.getAttribute("src") !== image.src) el.src = image.src;
      el.style.display = "block";
      el.style.left = `${cx}px`;
      el.style.top = `${cy}px`;
      el.style.width = `${dwK}px`;
      el.style.height = `${dhK}px`;
      el.style.opacity = String(Math.max(0, Math.min(1, anim * (p.alpha ?? 1))));
      return;
    }
    hideGif();

    ctx.save();
    const glowR = Math.max(dwK, dhK) * 0.62;
    const glow = ctx.createRadialGradient(cx, cy, Math.min(dwK, dhK) * 0.25, cx, cy, glowR);
    glow.addColorStop(0, `rgba(${palette.a.r},${palette.a.g},${palette.a.b},${0.16 + bands.level * 0.12})`);
    glow.addColorStop(1, `rgba(${palette.a.r},${palette.a.g},${palette.a.b},0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = anim * (p.alpha ?? 1);
    ctx.drawImage(image.img, cx - dwK / 2, cy - dhK / 2, dwK, dhK);
    ctx.restore();
  }

  // 图片粒子：围绕定位点散开、上浮、淡入淡出，贴图支持动图
  function spawnParticle(items, cx, cy, R, instant) {
    const ang = Math.random() * Math.PI * 2;
    const rad = Math.sqrt(Math.random()) * R;
    items.push({
      x: cx + Math.cos(ang) * rad,
      y: cy + Math.sin(ang) * rad,
      vx: (Math.random() - 0.5) * 0.7,
      vy: -0.35 - Math.random() * 0.9,
      r: 0.4 + Math.random() * 0.6,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.8,
      life: instant ? Math.random() * 1.6 : 0,
      max: 1.8 + Math.random() * 2.6,
    });
  }

  function drawParticles(dt) {
    const p = params.particles;
    if (!p) return;
    const a = anchorOf("particles");
    const cx = a.x * w;
    const cy = a.y * h;
    const R = Math.min(w, h) * (p.spread ?? 0.34);
    const count = Math.max(4, Math.round(p.count ?? 56));
    const items = st.particles.items;
    while (items.length < count) spawnParticle(items, cx, cy, R, true);
    if (items.length > count) items.length = count;

    const base = Math.min(w, h) * (p.size ?? 0.09);
    const spd = Math.min(w, h) * 0.05 * (p.speed ?? 1) * dt;
    const spin = p.spin ?? 0.2;
    const total = p.alpha ?? 0.9;
    const ratio = pimage.nw && pimage.nh ? pimage.nw / pimage.nh : 1;

    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      it.life += dt;
      it.x += it.vx * spd + Math.sin(time * 0.8 + it.rot) * base * 0.02;
      it.y += it.vy * spd;
      it.rot += it.vr * spin * dt * 2;
      const k = Math.min(1, it.life / it.max);
      if (k >= 1 || it.x < -base * 2 || it.x > w + base * 2) {
        items.splice(i, 1);
        continue;
      }
      const alpha = total * Math.sin(k * Math.PI) * (0.75 + 0.25 * (bands.level || 0));
      const size = base * it.r * (1 + (bands.bass || 0) * 0.35);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.translate(it.x, it.y);
      if (pimage.img) {
        ctx.rotate(it.rot);
        const dw = ratio >= 1 ? size : size * ratio;
        const dh = ratio >= 1 ? size / ratio : size;
        ctx.drawImage(pimage.img, -dw / 2, -dh / 2, dw, dh);
      } else {
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 0.6);
        const c = palette.b;
        g.addColorStop(0, `rgba(${c.r},${c.g},${c.b},0.9)`);
        g.addColorStop(1, `rgba(${c.r},${c.g},${c.b},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function refresh() {
    if (!want()) {
      rebuildAll();
      anim = 1;
      animTarget = 1;
      pendingReset = false;
      return;
    }
    pendingReset = true;
    animTarget = 0;
    if (!raf) start();
  }

  function refreshPalette() {
    const now = performance.now();
    if (now - paletteAt < 600) return;
    paletteAt = now;
    let css = "";
    try {
      css = getComputedStyle(document.documentElement);
    } catch (e) {
      return;
    }
    palette = {
      a: parseColor(css.getPropertyValue("--blob-1"), FALLBACK_A),
      b: parseColor(css.getPropertyValue("--blob-2"), FALLBACK_B),
    };
  }

  function resize() {
    const cw = canvas.clientWidth || page.clientWidth || 0;
    const ch = canvas.clientHeight || page.clientHeight || 0;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = cw;
    h = ch;
    const pw = Math.max(1, Math.round(cw * dpr));
    const ph = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function readLevels(dt) {
    const raw = (opts.getLevels && opts.getLevels()) || null;
    const k = Math.min(1, dt * 14);
    const target = {
      level: raw ? raw.level || 0 : 0,
      bass: raw ? raw.bass || 0 : 0,
      treble: raw ? raw.treble || 0 : 0,
    };
    bands.level += (target.level - bands.level) * k;
    bands.bass += (target.bass - bands.bass) * k;
    bands.treble += (target.treble - bands.treble) * k;
    for (let i = 0; i < 32; i++) {
      const v = raw && raw.spectrum ? raw.spectrum[i] || 0 : 0;
      bands.spectrum[i] += (v - bands.spectrum[i]) * k;
    }
    for (let i = 0; i < 48; i++) {
      const v = raw && raw.wave ? raw.wave[i] || 0 : 0;
      bands.wave[i] += (v - bands.wave[i]) * k;
    }

    bassAvg += (bands.bass - bassAvg) * Math.min(1, dt * 8);
    if (bands.bass > 0.14 && bands.bass > bassAvg * 1.2 + 0.02) pulse = 1;
    else pulse *= Math.pow(0.86, dt * 60);
    beatGrid.update(dt, bands.bass);
  }

  function draw() {
    if (!ctx || w === 0 || h === 0) return;
    refreshPalette();
    if (!enabled.image) hideGif();
    ctx.clearRect(0, 0, w, h);
    if (anim <= 0.002) {
      hideGif();
      return;
    }
    ctx.save();
    ctx.globalAlpha = anim;
    const zoom = 1 + (1 - anim) * 0.06;
    if (zoom !== 1) {
      ctx.translate(w * 0.5, h * 0.5);
      ctx.scale(zoom, zoom);
      ctx.translate(-w * 0.5, -h * 0.5);
    }
    const a = palette.a;
    const b = palette.b;
    const s = {
      w,
      h,
      dt: drawDt,
      time,
      bands,
      pulse,
      params: {},
      rgb: (alpha) => `rgba(${a.r},${a.g},${a.b},${alpha})`,
      rgb2: (alpha) => `rgba(${b.r},${b.g},${b.b},${alpha})`,
    };

    if (enabled.image) drawImageDecor();
    if (enabled.particles) drawParticles(drawDt);
    if (enabled.galaxy) drawGalaxy(ctx, { ...s, params: params.galaxy }, st.galaxy);
    if (enabled.ripple) drawRipple(ctx, { ...s, params: params.ripple }, st.ripple);
    if (enabled.garden) {
      const ga = anchorOf("garden");
      const ox = (ga.x - 0.5) * w;
      const oy = (ga.y - 0.5) * h;
      const base = Math.min(w, h) * GARDEN_BASE * (params.garden.length || 1);
      for (const item of st.garden.items) {
        drawGarden(
          ctx,
          { ...s, params: params.garden },
          { cx: item.x * w + ox, cy: item.y * h + oy, r: base * item.s },
          item.state,
        );
      }
    }
    if (enabled.jelly) {
      const ja = anchorOf("jelly");
      const ox = (ja.x - 0.5) * w;
      const oy = (ja.y - 0.5) * h;
      const base = Math.min(w, h) * 0.14 * (params.jelly.size || 1);
      for (const item of st.jelly.items) {
        drawJelly(
          ctx,
          { ...s, params: params.jelly },
          { cx: item.x * w + ox, cy: item.y * h + oy, r: base * item.s },
          item.state,
        );
      }
    }
    if (enabled.monster) {
      const ma = anchorOf("monster");
      const R = Math.min(w, h) * 0.075 * (params.monster.size || 1);
      drawMonster(
        ctx,
        { ...s, params: params.monster },
        { cx: ma.x * w, cy: ma.y * h, r: R },
        st.monster,
      );
    }
    ctx.restore();
  }

  function frame(ts) {
    raf = 0;
    if (!want()) {
      stop();
      return;
    }
    raf = requestAnimationFrame(frame);
    if (lastTs === 0) lastTs = ts;
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    time += dt;
    drawDt = dt;
    if (anim !== animTarget) {
      const step = dt / 0.3;
      anim =
        anim < animTarget
          ? Math.min(animTarget, anim + step)
          : Math.max(animTarget, anim - step);
    }
    if (pendingReset && animTarget === 0 && anim === 0) {
      rebuildAll();
      pendingReset = false;
      animTarget = 1;
    }
    resize();
    readLevels(dt);
    draw();
  }

  function want() {
    if (!ctx) return false;
    if (!page.classList.contains("open")) return false;
    if (document.hidden) return false;
    if (opts.isSuppressed && opts.isSuppressed()) return false;
    return (
      DECOR_KEYS.some((key) => enabled[key]) ||
      (!!enabled.image && !!image.img) ||
      !!enabled.particles
    );
  }

  function start() {
    if (raf) return;
    lastTs = 0;
    anim = pendingReset ? 0 : animTarget;
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastTs = 0;
    if (ctx) ctx.clearRect(0, 0, w, h);
    hideGif();
  }

  function sync() {
    if (want()) start();
    else stop();
  }

  function setEnabled(key, on) {
    if (!DECOR_KEYS.includes(key)) return;
    const next = !!on;
    if (enabled[key] === next) {
      sync();
      return;
    }
    enabled[key] = next;
    saveStore(enabled);
    if (next) resetScene(key);
    sync();
  }

  function setParticleImage(src) {
    let ok = true;
    try {
      if (src) localStorage.setItem(PARTICLE_IMG_KEY, src);
      else localStorage.removeItem(PARTICLE_IMG_KEY);
    } catch (e) {
      ok = false;
    }
    applyParticleImage(src || "");
    return ok;
  }

  function setParticlesEnabled(on) {
    const next = !!on;
    if (enabled.particles === next) {
      sync();
      return;
    }
    enabled.particles = next;
    try {
      localStorage.setItem(PARTICLE_ON_KEY, next ? "1" : "0");
    } catch (e) {}
    sync();
  }

  function setImageEnabled(on) {
    const next = !!on;
    if (enabled.image === next) {
      sync();
      return;
    }
    enabled.image = next;
    try {
      localStorage.setItem(IMAGE_ON_KEY, next ? "1" : "0");
    } catch (e) {}
    sync();
  }

  function setImage(src) {
    let ok = true;
    try {
      if (src) localStorage.setItem(IMAGE_KEY, src);
      else localStorage.removeItem(IMAGE_KEY);
    } catch (e) {
      ok = false;
    }
    applyImage(src || "");
    return ok;
  }

  const observer = new MutationObserver(sync);
  observer.observe(page, { attributes: true, attributeFilter: ["class"] });

  document.addEventListener("visibilitychange", sync);
  window.addEventListener("resize", sync);

  resetGarden();
  resetJelly(st.garden.items);
  applyImage(localStorage.getItem(IMAGE_KEY) || "");
  applyParticleImage(localStorage.getItem(PARTICLE_IMG_KEY) || "");

  sync();

  return {
    setEnabled,
    setParams: applyParams,
    getParams: () => JSON.parse(JSON.stringify(params)),
    setImage,
    setImageEnabled,
    setParticleImage,
    setParticlesEnabled,
    imageSrc: () => image.src,
    imageSize: () => ({ w: image.nw, h: image.nh }),
    particleImageSrc: () => pimage.src,
    particleImageSize: () => ({ w: pimage.nw, h: pimage.nh }),
    imageFailed: () => !!image.err,
    particleImageFailed: () => !!pimage.err,
    bpm: () => (beatGrid.locked ? beatGrid.bpm : 0),
    isEnabled: (key) => !!enabled[key],
    values: () => ({ ...enabled }),
    params,
    refresh,
    sync,
    destroy() {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("resize", sync);
      stop();
    },
  };
}


// pv.js — 歌词页音频可视化（PV）引擎
// 数据来自 Rust 侧 player://levels：{ level, bass, treble, spectrum[32], wave[48] }
// 支持：频谱条 / 圆形频谱 / 波形 / 粒子 / 极简，另有星空背景、节拍检测、
// 节拍粒子爆发、歌词文字粒子化、震屏与节拍脉冲回调。

const TAU = Math.PI * 2;
const SPECTRUM_N = 32;
const WAVE_N = 48;

import {
  drawVinyl,
  drawTerrain,
  drawPolarRing,
  drawWaterCurtain,
} from "./pv-scenes.js";
import { clamp01 } from "./shared-utils.js";

export const PV_STYLES = [
  { key: "off", label: "关闭" },
  { key: "minimal", label: "极简" },
  { key: "spectrum", label: "频谱条" },
  { key: "radial", label: "圆形频谱" },
  { key: "polar", label: "极坐标频谱环" },
  { key: "hex", label: "六边形频谱" },
  { key: "waveform", label: "波形" },
  { key: "terrain", label: "频谱地形" },
  { key: "water", label: "波形水幕" },
  { key: "particle", label: "粒子" },
  { key: "vinyl", label: "黑胶唱片" },
];

/**
 * 每种可视化样式各自的可调参数。
 * 设置页「可视个性化」面板按当前样式动态生成，样式之间互不影响。
 */
export const PV_PARAM_SCHEMA = {
  spectrum: [
    { key: "height", label: "频谱条高度", desc: "最高频段占画布高度的比例", min: 0.1, max: 0.95, step: 0.01, def: 0.42, unit: "×" },
    { key: "gap", label: "条间距", desc: "相邻频段之间的空隙比例", min: 0, max: 0.6, step: 0.01, def: 0.14, unit: "×" },
    { key: "mirror", label: "倒影长度", desc: "底部向下淡出的倒影长度", min: 0, max: 0.8, step: 0.01, def: 0.35, unit: "×" },
  ],
  radial: [
    { key: "inner", label: "内圈半径", desc: "频谱起点距中心的距离", min: 0.08, max: 0.34, step: 0.01, def: 0.16, unit: "×" },
    { key: "length", label: "频谱长度", desc: "频段最大外扩长度", min: 0.08, max: 0.45, step: 0.01, def: 0.26, unit: "×" },
    { key: "hot", label: "高亮阈值", desc: "高于该值的频段使用第二配色", min: 0.3, max: 0.95, step: 0.01, def: 0.55, unit: "" },
  ],
  hex: [
    { key: "scale", label: "六边形缩放", desc: "格子大小的整体倍率", min: 0.5, max: 2.2, step: 0.05, def: 1, unit: "×" },
    { key: "threshold", label: "显示阈值", desc: "频段低于该值时不绘制", min: 0.01, max: 0.3, step: 0.01, def: 0.04, unit: "" },
    { key: "alpha", label: "亮度倍率", desc: "整体透明度倍率", min: 0.3, max: 2, step: 0.05, def: 1, unit: "×" },
  ],
  waveform: [
    { key: "amp", label: "波形振幅", desc: "波形上下摆动的幅度", min: 0.05, max: 0.45, step: 0.01, def: 0.2, unit: "×" },
    { key: "baseline", label: "波形位置", desc: "波形基线在画布中的高度", min: 0.4, max: 0.95, step: 0.01, def: 0.82, unit: "×" },
    { key: "glow", label: "辉光强度", desc: "波形外发光的半径", min: 0, max: 40, step: 1, def: 12, unit: "px" },
  ],
  particle: [
    { key: "count", label: "粒子数量", desc: "同时存在的粒子上限", min: 30, max: 220, step: 5, def: 90, unit: " 个" },
    { key: "speed", label: "上升速度", desc: "粒子向上飘动的速度倍率", min: 0.4, max: 3, step: 0.05, def: 1, unit: "×" },
    { key: "size", label: "粒子大小", desc: "粒子半径的倍率", min: 0.4, max: 2.2, step: 0.05, def: 1, unit: "×" },
  ],
  minimal: [
    { key: "bar", label: "底边高度", desc: "随音量变化的底边线高度", min: 1, max: 8, step: 0.5, def: 3, unit: "px" },
    { key: "dot", label: "光点大小", desc: "中心呼吸光点的半径倍率", min: 0.3, max: 2.2, step: 0.05, def: 1, unit: "×" },
  ],
  vinyl: [
    { key: "size", label: "唱片大小", desc: "唱片半径的整体倍率", min: 0.6, max: 1.8, step: 0.05, def: 1, unit: "×" },
    { key: "bars", label: "频谱长度", desc: "外圈放射频谱的最大长度", min: 0, max: 1.2, step: 0.05, def: 0.6, unit: "×" },
    { key: "speed", label: "转速倍率", desc: "唱片旋转速度倍率", min: 0.4, max: 2.4, step: 0.05, def: 1, unit: "×" },
  ],
  polar: [
    { key: "inner", label: "内圈半径", desc: "环形频谱起始半径", min: 0.08, max: 0.42, step: 0.01, def: 0.2, unit: "×" },
    { key: "length", label: "频谱长度", desc: "频段最大外扩长度", min: 0.05, max: 0.45, step: 0.01, def: 0.24, unit: "×" },
    { key: "tail", label: "峰值拖尾", desc: "峰值标记的残留强度", min: 0, max: 1, step: 0.05, def: 0.6, unit: "" },
  ],
  terrain: [
    { key: "rows", label: "山脊层数", desc: "从远到近叠出的线框层数", min: 6, max: 24, step: 1, def: 14, unit: " 层" },
    { key: "height", label: "山体高度", desc: "频谱峰值的纵向倍率", min: 0.08, max: 0.6, step: 0.01, def: 0.3, unit: "×" },
    { key: "base", label: "地平线位置", desc: "最前一层山脊的落点高度", min: 0.3, max: 0.95, step: 0.01, def: 0.62, unit: "×" },
  ],
  water: [
    { key: "amp", label: "波动幅度", desc: "水面的起伏高度", min: 0.02, max: 0.4, step: 0.01, def: 0.14, unit: "×" },
    { key: "layers", label: "水幕层数", desc: "叠加的水面层数", min: 1, max: 6, step: 1, def: 3, unit: " 层" },
    { key: "lift", label: "水面高度", desc: "水幕基线在画布中的位置", min: 0.35, max: 0.95, step: 0.01, def: 0.72, unit: "×" },
  ],
};

/** 按 schema 生成一套默认参数 */
function buildDefaultParams() {
  const out = {};
  for (const style of Object.keys(PV_PARAM_SCHEMA)) {
    out[style] = {};
    for (const item of PV_PARAM_SCHEMA[style]) out[style][item.key] = item.def;
  }
  return out;
}

function parseColor(str, fallback) {
  if (!str) return fallback;
  const s = String(str).trim();
  let m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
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

export class PvEngine {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.opts = opts;
    this.style = "off";
    this.starfield = false;
    this.beatFx = true;
    this.params = buildDefaultParams();

    this.w = 0;
    this.h = 0;
    this.dpr = 1;

    this.target = {
      level: 0, bass: 0, treble: 0,
      spectrum: new Float32Array(SPECTRUM_N),
      wave: new Float32Array(WAVE_N),
    };
    this.bands = {
      level: 0, bass: 0, treble: 0,
      spectrum: new Float32Array(SPECTRUM_N),
      wave: new Float32Array(WAVE_N),
    };

    this.bursts = [];
    this.ambient = [];
    this.stars = [];

    this.pulse = 0;
    this.shake = 0;
    this.spin = 0;
    // 本地情绪分析（P3）：valence/arousal/energy ∈ [0,1]，active=false 时不影响画面
    this.mood = { valence: 0.5, arousal: 0.5, energy: 0.5, active: false };
    this._time = 0;
    this._raf = 0;
    this._lastTs = 0;
    this._activeRect = null;
    this._beatCb = null;

    // 帧内高频读取的缓存：画布尺寸走 ResizeObserver，配色最多每 600ms 取一次
    this._ro = null;
    this._accentCache = null;
    this._accentAt = 0;
    this.maxDpr = Number(opts.maxDpr) > 0 ? Number(opts.maxDpr) : Infinity;
    if (typeof ResizeObserver !== "undefined" && canvas) {
      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(canvas);
    }

    // 节拍检测：adaptive spectral flux（自适应谱通量）
    this._prevBins = null;
    this._prevLow = 0;
    this._mean = 0;
    this._variance = 0;
    this._lastBeat = -Infinity;
    this._lastFeed = 0;
    this._fadeFrom = null;
    this._fade = 0;
    this.vinylStickers = [];
    this._vinylStickerImgs = new Map();
  }

  setStyle(key) {
    const next = PV_STYLES.some((s) => s.key === key) ? key : "off";
    if (next !== this.style && this.canvas && this.w > 0 && this.h > 0) {
      try {
        const snap = document.createElement("canvas");
        snap.width = this.canvas.width;
        snap.height = this.canvas.height;
        const sctx = snap.getContext("2d");
        if (sctx) {
          sctx.drawImage(this.canvas, 0, 0);
          this._fadeFrom = snap;
          this._fade = 1;
        }
      } catch {}
    }
    this.style = next;
    if (this.style === "off") this.bursts.length = 0;
  }

  _drawSnapshot(ctx, dt) {
    if (!this._fadeFrom || this._fade <= 0) return;
    ctx.save();
    ctx.globalAlpha = Math.min(1, this._fade);
    ctx.drawImage(this._fadeFrom, 0, 0, this.w, this.h);
    ctx.restore();
    this._fade -= dt / 0.32;
    if (this._fade <= 0) this._fadeFrom = null;
  }

  /* 合并外部传入的个性化参数，只接受 schema 中已定义的键 */
  setParams(obj) {
    if (!obj) return;
    for (const style of Object.keys(this.params)) {
      const src = obj[style];
      if (!src) continue;
      for (const key of Object.keys(this.params[style])) {
        const v = Number(src[key]);
        if (isFinite(v)) this.params[style][key] = v;
      }
    }
  }

  setStarfield(on) {
    this.starfield = !!on;
    if (on && !this.stars.length) this._initStars();
  }

  setVinylStickers(items) {
    const next = (Array.isArray(items) ? items : [])
      .map((item) => (typeof item === "string" ? { src: item } : item))
      .filter((item) => item && item.src)
      .slice(0, 8);
    this.vinylStickers = next.map((item, index) => {
      let img = this._vinylStickerImgs.get(item.src);
      if (!img) {
        img = new Image();
        img.decoding = "async";
        img.src = item.src;
        this._vinylStickerImgs.set(item.src, img);
      }
      return {
        img,
        src: item.src,
        angle: Number(item.angle) || 0,
        radius: Number(item.radius) || 0,
        size: Number(item.size) || 0,
        index,
      };
    });
    for (const src of this._vinylStickerImgs.keys()) {
      if (!next.some((item) => item.src === src)) {
        this._vinylStickerImgs.delete(src);
      }
    }
  }

  /**
   * 应用本地情绪分析结果（P3）。传 null 关闭情绪联动，恢复默认视觉强度。
   * 只改变画面的"力度/亮度"，不会替换用户的个性化参数。
   */
  setMood(mood) {
    if (!mood) {
      this.mood = { valence: 0.5, arousal: 0.5, energy: 0.5, active: false };
      return;
    }
    this.mood = {
      valence: clamp01(mood.valence),
      arousal: clamp01(mood.arousal),
      energy: clamp01(mood.energy),
      active: true,
    };
  }

  /** 情绪带来的整体强度倍率：高唤醒 → 更强的频谱/波形/粒子 */
  _moodGain() {
    const m = this.mood;
    if (!m.active) return 1;
    return 0.82 + m.arousal * 0.42;
  }

  /** 情绪带来的速度倍率：高唤醒 → 旋转更快、粒子更快 */
  _moodSpeed() {
    const m = this.mood;
    if (!m.active) return 1;
    return 0.85 + m.arousal * 0.4;
  }

  setBeatFx(on, cb) {
    this.beatFx = !!on;
    this._beatCb = cb || null;
  }

  /** 当前歌词行的矩形（画布 CSS 像素坐标），供粒子从文字位置喷发 */
  setActiveRect(rect) {
    this._activeRect = rect;
  }

  /** 由 renderer 在每次 levels 事件中调用 */
  setBands(payload) {
    const p = payload || {};
    const t = this.target;
    t.level = clamp01(p.level);
    t.bass = clamp01(p.bass);
    t.treble = clamp01(p.treble);
    const sp = Array.isArray(p.spectrum) ? p.spectrum : [];
    const wv = Array.isArray(p.wave) ? p.wave : [];
    for (let i = 0; i < SPECTRUM_N; i++) t.spectrum[i] = clamp01(sp[i] || 0);
    for (let i = 0; i < WAVE_N; i++) t.wave[i] = clamp01(wv[i] || 0);
    if (this.beatFx) this._detectBeat(p);
  }

  _detectBeat(p) {
    const now = performance.now() / 1000;
    const dt = this._lastFeed ? Math.min(0.2, now - this._lastFeed) : 0.033;
    this._lastFeed = now;

    // 低频谱通量：只统计上升的部分
    let flux = 0;
    const sp = p.spectrum || [];
    if (sp.length > 12) {
      if (!this._prevBins) this._prevBins = new Float32Array(12);
      for (let i = 1; i <= 12; i++) {
        const v = clamp01(sp[i]);
        flux += Math.max(0, v - this._prevBins[i - 1]);
        this._prevBins[i - 1] = v;
      }
      flux /= 12;
    } else {
      const low = 0.7 * clamp01(p.bass);
      flux = Math.max(0, low - this._prevLow);
      this._prevLow = low;
    }

    const alpha = 1 - Math.exp(-dt / 1.2);
    const dev = Math.sqrt(Math.max(this._variance, 0));
    const threshold = Math.max(0.012, this._mean + 1.55 * dev);
    const since = now - this._lastBeat;
    const onset = flux > threshold && since >= 0.28;

    this._mean += alpha * (flux - this._mean);
    this._variance += alpha * ((flux - this._mean) ** 2 - this._variance);

    if (onset || since >= 2.0) {
      this._lastBeat = now;
      if (onset) this._triggerBeat(flux);
    }
  }

  _triggerBeat(flux) {
    this.pulse = Math.min(1, 0.5 + flux * 6);
    this.shake = Math.min(16, 3 + flux * 40);
    if (this.style === "particle") this._spawnBurst(null, 26);
    if (this._beatCb) {
      try {
        this._beatCb({ intensity: this.pulse, flux });
      } catch (e) {}
    }
  }

  _initStars() {
    this.stars = [];
    const count = 140;
    for (let i = 0; i < count; i++) {
      this.stars.push({
        x: Math.random(),
        y: Math.random(),
        z: 0.25 + Math.random() * 0.9,
        r: 0.5 + Math.random() * 1.8,
        phase: Math.random() * TAU,
        speed: 0.02 + Math.random() * 0.06,
      });
    }
  }

  _resize() {
    if (!this.canvas) return;
    // getBoundingClientRect 会触发布局计算，只在 ResizeObserver 回调 / 首次绘制时调用
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === this.w && h === this.h && this.ctx) return;
    this.w = w;
    this.h = h;
    this.dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!this.stars.length) this._initStars();
  }

  _accent() {
    // getComputedStyle 每帧调用会强制样式重算：缓存 600ms，配色切换最多延迟半秒
    const now = performance.now();
    if (this._accentCache && now - this._accentAt < 600) {
      return this._accentCache;
    }
    const rootStyle = getComputedStyle(document.documentElement);
    const a = rootStyle.getPropertyValue("--pv-accent").trim();
    const b = rootStyle.getPropertyValue("--pv-accent-2").trim();
    const fallback = parseColor(
      rootStyle.getPropertyValue("--blob-1"),
      { r: 167, g: 139, b: 250 },
    );
    this._accentCache = {
      a: parseColor(a, fallback),
      b: parseColor(b, { r: 255, g: 255, b: 255 }),
    };
    this._accentAt = now;
    return this._accentCache;
  }

  start() {
    if (this._raf) return;
    if (this.canvas) this.canvas.classList.add("is-live");
    this._lastTs = 0;
    this._raf = requestAnimationFrame(this._tick);
  }

  pause() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._lastTs = 0;
    // 停止后立即清空画布，避免残留最后一帧
    if (this.canvas) this.canvas.classList.remove("is-live");
    const ctx = this.ctx;
    if (ctx) ctx.clearRect(0, 0, this.w, this.h);
  }

  destroy() {
    this.pause();
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    this.bursts.length = 0;
    this.ambient.length = 0;
    this.stars.length = 0;
    const ctx = this.ctx;
    if (ctx) ctx.clearRect(0, 0, this.w, this.h);
  }

  /** 让指定矩形内的文字化为粒子飘散 */
  burstFromRect(rect, count = 90) {
    if (!rect || this.style === "off") return;
    for (let i = 0; i < count; i++) {
      const x = rect.x + Math.random() * rect.w;
      const y = rect.y + Math.random() * rect.h;
      this.bursts.push({
        x, y,
        vx: (Math.random() - 0.5) * 1.6,
        vy: -0.4 - Math.random() * 1.6,
        size: 1.6 + Math.random() * 3.4,
        life: 0,
        maxLife: 1.1 + Math.random() * 1.2,
        drag: 0.94,
        text: true,
      });
    }
  }

  _spawnBurst(origin, count) {
    const n = Math.max(1, count | 0);
    const cx = origin ? origin.x + origin.w / 2 : this.w / 2;
    const cy = origin ? origin.y + origin.h / 2 : this.h * 0.55;
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * TAU;
      const spd = 1.2 + Math.random() * 4.5;
      this.bursts.push({
        x: cx, y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        size: 1.5 + Math.random() * 4,
        life: 0,
        maxLife: 0.7 + Math.random() * 0.9,
        drag: 0.9,
        text: false,
      });
    }
    if (this.bursts.length > 900) this.bursts.splice(0, this.bursts.length - 900);
  }

  _tick = (ts) => {
    this._raf = requestAnimationFrame(this._tick);
    if (!this.ctx) return;
    const dt = this._lastTs ? Math.min(0.05, (ts - this._lastTs) / 1000) : 0.016;
    this._lastTs = ts;
    this._time += dt;

    // 尺寸变化由 ResizeObserver 处理，这里只在首次绘制时兜底测量
    if (this.w === 0) this._resize();

    // 平滑逼近目标值（Rust 30Hz → 屏幕 60fps）
    const k = Math.min(1, dt * 14);
    const b = this.bands;
    const t = this.target;
    b.level += (t.level - b.level) * k;
    b.bass += (t.bass - b.bass) * k;
    b.treble += (t.treble - b.treble) * k;
    for (let i = 0; i < SPECTRUM_N; i++) b.spectrum[i] += (t.spectrum[i] - b.spectrum[i]) * k;
    for (let i = 0; i < WAVE_N; i++) b.wave[i] += (t.wave[i] - b.wave[i]) * k;

    this.pulse *= Math.pow(0.86, dt * 60);
    this.shake *= Math.pow(0.82, dt * 60);
    this.spin += dt * (0.15 + b.level * 0.4) * this._moodSpeed();

    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    if (this.style === "off" && !this.starfield) {
      this._drawSnapshot(ctx, dt);
      return;
    }

    const { a, b: accent2 } = this._accent();
    const rgb = (alpha) => `rgba(${a.r},${a.g},${a.b},${alpha})`;
    const rgb2 = (alpha) => `rgba(${accent2.r},${accent2.g},${accent2.b},${alpha})`;

    if (this.starfield && this.style !== "vinyl") this._drawStars(ctx, rgb);

    ctx.save();
    if (this.style === "spectrum") {
      this._drawSpectrum(ctx, rgb);
    } else if (this.style === "radial") {
      this._drawRadial(ctx, rgb, rgb2);
    } else if (this.style === "polar") {
      if (!this._polarSt) this._polarSt = {};
      drawPolarRing(
        ctx,
        {
          w: this.w, h: this.h, dt, time: this._time,
          pulse: this.pulse, bands: this.bands,
          params: this.params.polar, rgb, rgb2,
        },
        this._polarSt,
      );
    } else if (this.style === "terrain") {
      if (!this._terrainSt) this._terrainSt = {};
      drawTerrain(
        ctx,
        {
          w: this.w, h: this.h, dt, time: this._time,
          pulse: this.pulse, bands: this.bands,
          params: this.params.terrain, rgb, rgb2,
        },
        this._terrainSt,
      );
    } else if (this.style === "water") {
      if (!this._waterSt) this._waterSt = {};
      drawWaterCurtain(
        ctx,
        {
          w: this.w, h: this.h, dt, time: this._time,
          pulse: this.pulse, bands: this.bands,
          params: this.params.water, rgb, rgb2,
        },
        this._waterSt,
      );
    } else if (this.style === "hex") {
      this._drawHexGrid(ctx, rgb);
    } else if (this.style === "waveform") {
      this._drawWave(ctx, rgb);
    } else if (this.style === "particle") {
      this._drawParticleField(ctx, rgb, dt);
    } else if (this.style === "minimal") {
      this._drawMinimal(ctx, rgb);
    } else if (this.style === "vinyl") {
      this._drawVinyl(ctx, rgb, rgb2, dt);
    }
    this._drawBursts(ctx, rgb, rgb2, dt);
    ctx.restore();
    this._drawSnapshot(ctx, dt);
  };

  _drawVinyl(ctx, rgb, rgb2, dt) {
    if (!this._vinylSt) this._vinylSt = {};
    drawVinyl(
      ctx,
      {
        w: this.w,
        h: this.h,
        dt,
        time: this._time,
        pulse: this.pulse,
        bands: this.bands,
        params: this.params.vinyl,
        rgb,
        rgb2,
        stickers: this.vinylStickers,
      },
      this._vinylSt,
    );
  };

  _drawSpectrum(ctx, rgb) {
    const w = this.w, h = this.h;
    const p = this.params.spectrum;
    const bars = SPECTRUM_N;
    const gap = Math.max(2, w / bars * p.gap);
    const barW = Math.max(2, w / bars - gap);
    const baseH = h;
    const gain = this._moodGain();
    const grad = ctx.createLinearGradient(0, h, 0, h * 0.55);
    grad.addColorStop(0, rgb(0.65));
    grad.addColorStop(0.6, rgb(0.28));
    grad.addColorStop(1, rgb(0.06));
    ctx.fillStyle = grad;
    for (let i = 0; i < bars; i++) {
      const v = this.bands.spectrum[i];
      const bh = Math.max(2, v * h * p.height * gain);
      const x = i * (w / bars) + gap / 2;
      ctx.fillRect(x, baseH - bh, barW, bh);
      // 镜像（向下淡出），形成倒影
      const mirror = bh * p.mirror;
      if (mirror > 0) {
        ctx.globalAlpha = 0.25;
        ctx.fillRect(x, baseH, barW, mirror);
        ctx.globalAlpha = 1;
      }
    }
  }

  _drawRadial(ctx, rgb, rgb2) {
    const p = this.params.radial;
    const cx = this.w / 2;
    const cy = this.h / 2;
    const inner = Math.min(this.w, this.h) * (p.inner + this.bands.bass * 0.03);
    const maxLen = Math.min(this.w, this.h) * p.length * this._moodGain();
    const bars = SPECTRUM_N * 2;
    for (let i = 0; i < bars; i++) {
      const idx = i < SPECTRUM_N ? i : SPECTRUM_N * 2 - 1 - i;
      const v = this.bands.spectrum[idx];
      const ang = this.spin + (i / bars) * TAU;
      const len = inner + v * maxLen;
      const x1 = cx + Math.cos(ang) * inner;
      const y1 = cy + Math.sin(ang) * inner;
      const x2 = cx + Math.cos(ang) * len;
      const y2 = cy + Math.sin(ang) * len;
      ctx.strokeStyle = v > p.hot ? rgb2(0.9) : rgb(0.55);
      ctx.lineWidth = Math.max(1.5, (TAU * inner / bars) * 0.65);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    // 中心呼吸圈
    ctx.strokeStyle = rgb(0.25 + this.bands.bass * 0.4);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, inner * (1 + this.pulse * 0.12), 0, TAU);
    ctx.stroke();
  }

  _drawWave(ctx, rgb) {
    const w = this.w, h = this.h;
    const p = this.params.waveform;
    const cy = h * p.baseline;
    const amp = h * p.amp * this._moodGain();
    const pts = WAVE_N;
    ctx.strokeStyle = rgb(0.75);
    ctx.lineWidth = 2;
    ctx.shadowColor = rgb(0.6);
    ctx.shadowBlur = p.glow;
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      for (let i = 0; i < pts; i++) {
        const x = (i / (pts - 1)) * w;
        const y = cy + dir * this.bands.wave[i] * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
  }

  _drawHexGrid(ctx, rgb) {
    const w = this.w, h = this.h;
    const p = this.params.hex;
    const size = Math.max(8, Math.min(48, Math.min(w, h) / 26 * p.scale));
    const sx = Math.sqrt(3) * size;
    const sy = 1.5 * size;
    const cx = w / 2;
    const cy = h / 2;
    const maxD = Math.hypot(w, h) / 2;

    ctx.lineWidth = 1;
    const rows = Math.ceil(h / sy) + 1;
    const cols = Math.ceil(w / sx) + 1;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = col * sx + (row % 2 ? sx / 2 : 0);
        const y = row * sy;
        const d = Math.hypot(x - cx, y - cy) / maxD;
        // 距离中心越远，对应越高频段
        const idx = Math.min(SPECTRUM_N - 1, Math.floor(d * SPECTRUM_N));
        const v = this.bands.spectrum[idx];
        if (v < p.threshold) continue;
        const alpha =
          Math.min(1, v * 0.9 * p.alpha) *
          (0.35 + this.bands.level * 0.65) *
          this._moodGain();
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.strokeStyle = rgb(1);
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const ang = (Math.PI / 3) * k - Math.PI / 6;
          const px = x + Math.cos(ang) * size * (0.86 + v * 0.14);
          const py = y + Math.sin(ang) * size * (0.86 + v * 0.14);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  _drawParticleField(ctx, rgb, dt) {
    const w = this.w, h = this.h;
    const pr = this.params.particle;
    const target = Math.max(1, pr.count | 0);
    if (this.ambient.length < target) {
      this.ambient.push({
        x: Math.random() * w,
        y: h + Math.random() * 40,
        vx: (Math.random() - 0.5) * 0.3,
        vy: -(0.2 + Math.random() * 0.8),
        size: 1.2 + Math.random() * 3,
        phase: Math.random() * TAU,
      });
    }
    const b = this.bands;
    const count = this.ambient.length;
    if (!count) return;
    const speedMul = pr.speed * this._moodSpeed();
    const sizeMul = pr.size * this._moodGain();
    // 所有粒子共用同一 alpha/颜色：合并成一条路径一次填充，避免逐粒子 draw call
    ctx.globalAlpha = 0.25 + b.level * 0.45;
    ctx.fillStyle = rgb(1);
    ctx.beginPath();
    for (let i = count - 1; i >= 0; i--) {
      const p = this.ambient[i];
      p.phase += dt * (1 + b.treble * 3);
      p.x += p.vx + Math.sin(p.phase) * 0.6;
      p.y += p.vy * (1 + b.level * 2.2) * speedMul;
      if (p.y < -30 || p.x < -30 || p.x > w + 30) {
        this.ambient.splice(i, 1);
        continue;
      }
      const r = p.size * sizeMul * (0.7 + b.bass * 0.8);
      ctx.moveTo(p.x + r, p.y);
      ctx.arc(p.x, p.y, r, 0, TAU);
    }
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  _drawMinimal(ctx, rgb) {
    const w = this.w, h = this.h;
    const b = this.bands;
    const pr = this.params.minimal;
    const lineH = 1 + b.level * pr.bar;
    const grad = ctx.createLinearGradient(0, h - lineH, 0, h);
    grad.addColorStop(0, rgb(0.05));
    grad.addColorStop(1, rgb(0.35 + b.level * 0.4));
    ctx.fillStyle = grad;
    ctx.fillRect(0, h - lineH, w, lineH);

    // 中线上一枚随低频呼吸的光点
    const cx = w / 2;
    const cy = h * 0.5;
    const r = (6 + b.bass * 26 + this.pulse * 14) * pr.dot * this._moodGain();
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, rgb(0.35 + b.level * 0.3));
    g.addColorStop(1, rgb(0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.fill();
  }

  _drawStars(ctx, rgb) {
    const w = this.w, h = this.h;
    const b = this.bands;
    const stars = this.stars;
    // 先更新位置并把亮度量化，再按亮度分组批量填充，避免 140 次独立 draw call
    for (const s of stars) {
      s.y -= s.speed * (0.002 + b.treble * 0.004);
      if (s.y < -0.05) {
        s.y = 1.05;
        s.x = Math.random();
      }
      const tw = 0.35 + 0.65 * Math.abs(Math.sin(this._time * 1.2 + s.phase));
      s._a = Math.min(
        1,
        tw * (0.35 + b.treble * 0.5 + this.pulse * 0.6),
      );
      s._x = s.x * w;
      s._y = s.y * h;
      s._r = s.r * (0.8 + b.treble * 0.6 + this.pulse * 0.8);
    }
    ctx.fillStyle = rgb(1);
    const BUCKETS = 6;
    for (let bi = 0; bi < BUCKETS; bi++) {
      const lo = bi / BUCKETS;
      const hi = (bi + 1) / BUCKETS;
      let any = false;
      ctx.beginPath();
      for (const s of stars) {
        if (s._a >= lo && (bi === BUCKETS - 1 ? s._a <= hi : s._a < hi)) {
          ctx.moveTo(s._x + s._r, s._y);
          ctx.arc(s._x, s._y, s._r, 0, TAU);
          any = true;
        }
      }
      if (!any) continue;
      ctx.globalAlpha = (lo + hi) / 2;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  _drawBursts(ctx, rgb, rgb2, dt) {
    if (!this.bursts.length) return;
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const p = this.bursts[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.bursts.splice(i, 1);
        continue;
      }
      const t = p.life / p.maxLife;
      p.vx *= p.drag;
      p.vy *= p.drag;
      p.x += p.vx;
      p.y += p.vy;
      const alpha = (1 - t) * (p.text ? 0.75 : 0.9);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = t > 0.65 ? rgb2(1) : rgb(1);
      const size = p.size * (1 - t * 0.35);
      ctx.beginPath();
      ctx.arc(p.x, p.y, size, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

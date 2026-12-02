// vis-partita.js — Partita / Smoke 烟雾粒子 visualizer
// 文字 → 采样像素 → 化为烟雾粒子上升飘散膨胀，文字本身随时间淡出（溶解效果）

import { BaseVisualizer, cssColor, measureText } from './vis-core.js';

const PARTICLE_LIFE_MS = 3000;
const MAX_PARTICLES = 600;
const SPAWN_PER_FRAME = 4;
const TEXT_FADE_MS = 3500; // 文字从高亮到完全淡出的时间
const FONT_STACK = '"HarmonyOS Sans SC", "Noto Sans SC", system-ui';

export class PartitaVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._offscreenCanvas = null;
    this._offCtx = null;
    this._particles = [];
    this._cachedPoints = [];
    this._fontSize = 72;
    this._cw = 0;
    this._ch = 0;
    this._fsKey = "";
    this._fsValue = 0;
    this._lineStartTs = 0; // 当前行高亮的时间戳，用于文字淡出
  }

  _ensureRoot() {
    if (!this._root || !this._root.isConnected) {
      this._root = document.createElement('div');
      this._root.className = 'pp-page';
      this._canvas = document.createElement('canvas');
      this._canvas.className = 'pp-canvas';
      this._root.appendChild(this._canvas);
      this.container.appendChild(this._root);
      this._ctx = null;
      if (!this._offscreenCanvas) {
        this._offscreenCanvas = document.createElement('canvas');
        this._offCtx = this._offscreenCanvas.getContext('2d');
      }
      this._canvas.addEventListener('click', () => {
        const line = this.lines[this.activeIdx];
        if (line && this.opts.onSeek) this.opts.onSeek(line.time);
      });
      this._resize();
    }
    return this._root;
  }

  _resize() {
    if (!this._canvas || !this._root) return;
    const rect = this._root.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === this._cw && h === this._ch && this._ctx) return;
    this._cw = w; this._ch = h;
    const dpr = window.devicePixelRatio || 1;
    this._canvas.width = w * dpr;
    this._canvas.height = h * dpr;
    this._canvas.style.width = w + 'px';
    this._canvas.style.height = h + 'px';
    this._ctx = this._canvas.getContext('2d');
    if (this._ctx) this._ctx.scale(dpr, dpr);
    this._fontSize = Math.max(44, Math.min(110, w * 0.055));
    this._cachedPoints = [];
    this._particles = [];
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._particles = [];
    this._cachedPoints = [];
    this.container.innerHTML = '';
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._cw = 0;
    this._ch = 0;
    this._ensureRoot();
  }

  highlightLine(idx) {
    if (idx === this.activeIdx && this._root && this._root.isConnected) return;
    // 先留住上一行的采样点：切行时让旧文字真正"碎成烟"，而不是直接消失
    const prevPoints = this._cachedPoints;
    this.activeIdx = idx;
    this._lineStartTs = performance.now();
    this._ensureRoot();
    this._cachedPoints = [];
    this._sampleCache();
    if (prevPoints.length) {
      for (let i = 0; i < 80; i++) {
        const p = prevPoints[(Math.random() * prevPoints.length) | 0];
        this._spawnParticle(
          p.x + (Math.random() - 0.5) * 10,
          p.y + (Math.random() - 0.5) * 10
        );
      }
    }
    // 新行自身也喷出一波烟
    for (let i = 0; i < 60; i++) this._spawnOneFromCache();
  }

  refresh() {}
  pause() { super.pause(); }
  start() { if (!this._raf) { this._lastTs = 0; this._raf = requestAnimationFrame(this._tick); } }
  destroy() { super.destroy(); }

  _sampleCache() {
    if (this.activeIdx < 0 || !this.lines[this.activeIdx]) { this._cachedPoints = []; return; }
    this._cachedPoints = this._sampleTextPixels(this.lines[this.activeIdx].text);
  }

  _spawnOneFromCache() {
    if (!this._cachedPoints.length) return;
    const p = this._cachedPoints[(Math.random() * this._cachedPoints.length) | 0];
    this._spawnParticle(
      p.x + (Math.random() - 0.5) * 8,
      p.y + (Math.random() - 0.5) * 8
    );
  }

  _fitFs(text, w) {
    const key = w + "|" + (text || "");
    if (this._fsKey === key) return this._fsValue;
    this._fsKey = key;
    let fs = this._fontSize;
    const maxW = Math.max(60, w * 0.88);
    const mw = measureText(text || "", fs, FONT_STACK);
    if (mw > maxW) fs = Math.max(22, fs * maxW / mw);
    this._fsValue = fs;
    return fs;
  }

  _sampleTextPixels(text) {
    const octx = this._offCtx;
    if (!octx || !text) return [];
    const w = this._cw, h = this._ch;
    if (!w || !h) return [];
    const off = this._offscreenCanvas;
    off.width = w;
    off.height = h;
    octx.clearRect(0, 0, w, h);
    octx.fillStyle = '#fff';
    octx.font = `700 ${this._fitFs(text, w)}px ${FONT_STACK}`;
    octx.textAlign = 'center';
    octx.textBaseline = 'middle';
    octx.fillText(text, w / 2, h / 2);

    const img = octx.getImageData(0, 0, w, h);
    const data = img.data;
    const points = [];
    const step = 4;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const idx = (y * w + x) * 4;
        if (data[idx + 3] > 200) points.push({ x, y });
      }
    }
    return points;
  }

  _spawnParticle(x, y) {
    // 向上为主（-PI/2），带 ±30° 散布
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * (Math.PI / 3);
    const speed = 0.5 + Math.random() * 1.2;
    // 深度 0（贴近观众）~ 1（远处）：远处的烟更小、更淡、更快融进雾色
    const z = 0.08 + Math.pow(Math.random(), 1.7) * 0.82;
    this._particles.push({
      x, y, z,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: (12 + Math.random() * 22) * (1.12 - z * 0.42),
      birth: performance.now(),
      maxLife: PARTICLE_LIFE_MS + Math.random() * 1400,
      seed: Math.random(),
    });
    if (this._particles.length > MAX_PARTICLES) {
      this._particles.splice(0, this._particles.length - MAX_PARTICLES);
    }
  }

  _tick(ts) {
    if (!this._lastTs) this._lastTs = ts;
    this._lastTs = ts;
    const root = this._ensureRoot();
    if (root.clientWidth !== this._cw || root.clientHeight !== this._ch) this._resize();

    if (this.activeIdx >= 0 && this._particles.length < MAX_PARTICLES) {
      if (!this._cachedPoints.length) this._sampleCache();
      for (let i = 0; i < SPAWN_PER_FRAME; i++) this._spawnOneFromCache();
    }
    this._updateAndDraw();
    this._raf = requestAnimationFrame(this._tick);
  }

  _drawText(ctx, w, h, palette) {
    if (this.activeIdx < 0) return;
    const line = this.lines[this.activeIdx];
    if (!line || !line.text) return;
    // 文字随时间淡出（溶解为烟），同时颜色向雾色过渡，而不是纯白硬切
    const elapsed = performance.now() - this._lineStartTs;
    const fade = Math.max(0.12, 1 - elapsed / TEXT_FADE_MS);
    const dissolve = 1 - fade;
    const [fr, fg, fb] = palette.fog;
    // 溶解过程中饱和度下降、明度略降，视觉上像被雾气吞没
    const k = dissolve * 0.6;
    const r = Math.round(255 * (1 - k) + fr * k);
    const g = Math.round(255 * (1 - k) + fg * k);
    const b = Math.round(255 * (1 - k) + fb * k);
    const fs = this._fitFs(line.text, w);
    ctx.save();
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.globalAlpha = Math.pow(fade, 0.85) * 0.95;
    ctx.shadowColor = `rgba(${fr},${fg},${fb},0.5)`;
    ctx.shadowBlur = 14 + dissolve * 26; // 溶解时辉光扩散，像被雾吞掉
    ctx.font = `700 ${fs}px ${FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(line.text, w / 2, h / 2);
    ctx.restore();
  }

  // ---- 颜色工具：雾化需要在 HSV 空间调整饱和度/明度，而不是简单混白 ----
  _parseHex(c) {
    const m = /^#([0-9a-f]{6})/i.exec(c || "");
    if (!m) return [159, 122, 234];
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  _rgbToHsv(r, g, b) {
    const rr = r / 255, gg = g / 255, bb = b / 255;
    const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb);
    const d = max - min;
    let h = 0;
    if (d > 1e-6) {
      if (max === rr) h = ((gg - bb) / d) % 6;
      else if (max === gg) h = (bb - rr) / d + 2;
      else h = (rr - gg) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return [h, max <= 1e-6 ? 0 : d / max, max];
  }

  _hsvToRgb(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return [
      Math.round((r + m) * 255),
      Math.round((g + m) * 255),
      Math.round((b + m) * 255),
    ];
  }

  /**
   * 烟雾调色板
   * smoke：封面主色在 HSV 里大幅降饱和 + 提亮，接近真实烟雾的柔和色
   * fog：偏冷的中性浅灰，作为大气雾色，远处粒子向它过渡
   */
  _smokePalette() {
    const [r, g, b] = this._parseHex(cssColor(this.container, '--blob-1', '#9f7aea'));
    const [h, s, v] = this._rgbToHsv(r, g, b);
    const smoke = this._hsvToRgb(h, Math.min(0.26, s * 0.3), Math.min(1, 0.74 + v * 0.26));
    const fog = [
      Math.round(214 + smoke[0] * 0.16),
      Math.round(220 + smoke[1] * 0.14),
      Math.round(232 + smoke[2] * 0.1),
    ];
    return { smoke, fog };
  }

  // 体积雾底层：一层极淡的雾色渐变，制造大气纵深（每帧一次渐变，开销很低）
  _drawFogLayer(ctx, w, h, palette) {
    const [r, g, b] = palette.smoke;
    const cx = w / 2;
    const cy = h * 0.58;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.75);
    grad.addColorStop(0, `rgba(${r},${g},${b},0.055)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // 边缘柔化：靠近画布边缘的粒子降低透明度，避免溢出感
  _edgeFade(x, y, w, h) {
    const margin = 80;
    const edgeL = Math.min(1, x / margin);
    const edgeR = Math.min(1, (w - x) / margin);
    const edgeT = Math.min(1, y / margin);
    const edgeB = Math.min(1, (h - y) / margin);
    return Math.max(0, Math.min(edgeL, edgeR, edgeT, edgeB));
  }

  _updateAndDraw() {
    const ctx = this._ctx;
    if (!ctx) return;
    const w = this._cw, h = this._ch;
    if (!w || !h) return;

    // 淡出上一帧
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';

    const palette = this._smokePalette();
    // 大气雾底层 → 文字 → 烟雾粒子，三层叠加形成纵深
    this._drawFogLayer(ctx, w, h, palette);
    this._drawText(ctx, w, h, palette);

    const [sr, sg, sb] = palette.smoke;
    const [fr, fg, fb] = palette.fog;
    const BETA = 2.1; // 大气消光系数，越大雾感越重

    const now = performance.now();
    this._particles = this._particles.filter((p) => {
      p.life = now - p.birth;
      if (p.life > p.maxLife) return false;
      const t = p.life / p.maxLife;
      // 布朗扰动（烟雾飘动）
      p.vx += (Math.random() - 0.5) * 0.15;
      p.vy += (Math.random() - 0.5) * 0.06 - 0.004; // 轻微持续上升
      p.vx *= 0.992;
      p.vy *= 0.997;
      p.x += p.vx;
      p.y += p.vy;
      if (p.y < -60 || p.x < -100 || p.x > w + 100) return false;

      const edgeAlpha = this._edgeFade(p.x, p.y, w, h);
      if (edgeAlpha <= 0.002) return true;

      // Beer-Lambert 定律：光学厚度随「深度 + 生命进度」累积
      // 透射率 T = e^(-βd)，越远 / 越接近消散，T 越小，颜色越接近大气雾色
      const opticalDepth = p.z * 1.15 + t * 1.5;
      const transmit = Math.exp(-BETA * opticalDepth);
      const haze = 1 - transmit;

      // 雾色混合：C = C_smoke·T + C_fog·(1-T)
      const cr = Math.round(sr * transmit + fr * haze);
      const cg = Math.round(sg * transmit + fg * haze);
      const cb = Math.round(sb * transmit + fb * haze);

      // 先淡入再淡出，体积随时间膨胀
      const lifeAlpha = Math.sin(t * Math.PI);
      const depthFade = 1 - p.z * 0.38; // 远处整体更淡
      const alpha = lifeAlpha * edgeAlpha * (0.13 + 0.17 * transmit) * depthFade;
      if (alpha <= 0.002) return true;
      const size = p.size * (0.6 + t * 2.2);

      // Phong 简化的体积光照：光源固定在左上，高光中心向光方向偏移，
      // 让每团烟有明暗过渡而不是均匀色块
      const lx = p.x - size * 0.3;
      const ly = p.y - size * 0.34;
      const grad = ctx.createRadialGradient(lx, ly, 0, p.x, p.y, size);
      const hr = Math.min(255, cr * 1.16);
      const hg = Math.min(255, cg * 1.16);
      const hb = Math.min(255, cb * 1.12);
      grad.addColorStop(0, `rgba(${hr | 0},${hg | 0},${hb | 0},0.95)`);
      grad.addColorStop(0.32, `rgba(${cr},${cg},${cb},0.72)`);
      grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);

      ctx.globalAlpha = alpha;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
      ctx.fill();
      return true;
    });
    ctx.globalAlpha = 1;
  }
}

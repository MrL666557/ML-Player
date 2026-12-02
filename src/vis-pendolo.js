// vis-pendolo.js — Pendolo 钟摆（只渲染活跃行 + Canvas 齿轮）
import { BaseVisualizer, cssColor, splitParens } from './vis-core.js';

function drawGear(ctx, cx, cy, outerR, teeth = 12, toothH = 8) {
  ctx.beginPath();
  for (let i = 0; i < teeth * 2; i++) {
    const a = (i / (teeth * 2)) * Math.PI * 2;
    const r = i % 2 === 0 ? outerR : outerR - toothH;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export class PendoloVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._gearSpring = { x: 0, v: 0, target: 0 };
    this._items = [];
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._cw = 0;
    this._ch = 0;
  }

  // 歌词容器会被整体清空，所以根节点必须能按需重建
  _ensureRoot() {
    if (!this._root || !this._root.isConnected) {
      this._root = document.createElement('div');
      this._root.className = 'pv-page';
      this._canvas = document.createElement('canvas');
      this._canvas.className = 'pv-canvas';
      this._root.appendChild(this._canvas);
      this.container.appendChild(this._root);
      this._ctx = null;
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
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._items = [];
    this.container.innerHTML = '';
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._cw = 0;
    this._ch = 0;
    this._ensureRoot();
  }

  pause() { super.pause(); }
  start() { if (!this._raf) { this._lastTs = 0; this._raf = requestAnimationFrame(this._tick); } }
  destroy() { super.destroy(); }

  highlightLine(idx) {
    if (idx === this.activeIdx && this._root && this._root.isConnected) return;
    this.activeIdx = idx;
    const root = this._ensureRoot();
    this._items.forEach(i => i.el.remove());
    this._items = [];
    this._gearSpring.target = idx < 0 ? 0 : idx;
    if (idx < 0 || !this.lines[idx]) return;

    const lineEl = document.createElement('div');
    lineEl.className = 'pv-active';
    lineEl.style.cursor = 'pointer';
    lineEl.addEventListener('click', () => {
      if (this.opts.onSeek) this.opts.onSeek(this.lines[idx].time);
    });
    // 括号内容拆成副行，主行只留括号外的文字
    const { main, sub } = splitParens(this.lines[idx].text);
    lineEl.textContent = main;
    root.appendChild(lineEl);
    this._items.push({ el: lineEl });
    if (sub) {
      const subEl = document.createElement('div');
      subEl.className = 'pv-sub';
      subEl.textContent = sub;
      root.appendChild(subEl);
      this._items.push({ el: subEl });
    }
  }

  _tick(ts) {
    if (!this._lastTs) this._lastTs = ts;
    const dt = Math.min(0.05, (ts - this._lastTs) / 1000);
    this._lastTs = ts;

    const root = this._ensureRoot();
    if (root.clientWidth !== this._cw || root.clientHeight !== this._ch) this._resize();

    // spring (k=180, c=18)
    const g = this._gearSpring;
    const f = -180 * (g.x - g.target) - 18 * g.v;
    g.v += f * dt; g.x += g.v * dt;
    this._drawGear();

    const breath = 1 + Math.sin(ts / 600) * 0.02;
    this._items.forEach(i => {
      if (i.el.classList.contains('pv-active')) {
        i.el.style.transform = `translate(-50%,-50%) scale(${breath})`;
      }
    });
    this._raf = requestAnimationFrame(this._tick);
  }

  _drawGear() {
    const ctx = this._ctx;
    if (!ctx) return;
    const w = this._cw, h = this._ch;
    if (!w || !h) return;
    ctx.clearRect(0, 0, w, h);
    const primary = cssColor(this.container, '--blob-1', '#7f5cff');
    const rotation = this._gearSpring.x * 0.6;
    const base = Math.min(w, h);

    // 主齿轮（左下）
    const cx = w * 0.16, cy = h * 0.76;
    ctx.strokeStyle = primary + '99';
    ctx.lineWidth = 1.4;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(rotation);
    drawGear(ctx, 0, 0, base * 0.18, 14, 9);
    ctx.stroke();
    ctx.restore();

    // 副齿轮（右上）
    ctx.save(); ctx.translate(w * 0.86, h * 0.2); ctx.rotate(-rotation * 0.4);
    drawGear(ctx, 0, 0, base * 0.1, 10, 6);
    ctx.stroke();
    ctx.restore();

    // 主齿轮光晕
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, base * 0.3);
    grad.addColorStop(0, primary + '22');
    grad.addColorStop(1, primary + '00');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(cx, cy, base * 0.3, 0, Math.PI * 2); ctx.fill();
  }
}

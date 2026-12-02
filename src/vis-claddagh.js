// vis-claddagh.js — Claddagh 圆环（只渲染活跃行）
import { BaseVisualizer, Spring, segmentGraphemes, cssColor, seededRandom, mixHex, splitParens } from './vis-core.js';

export class CladdaghVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._spring = new Spring(55, 14, 0.9);
    this._spring.snap(0);
    this._chars = [];
    this._root = null;
    this._axisEl = null;
  }

  // 歌词容器会被整体清空，所以根节点必须能按需重建
  _ensureRoot() {
    if (!this._root || !this._root.isConnected) {
      this._root = document.createElement('div');
      this._root.className = 'cv-page';
      this._axisEl = document.createElement('div');
      this._axisEl.className = 'cv-axis';
      this._root.appendChild(this._axisEl);
      this.container.appendChild(this._root);
    }
    return this._root;
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._chars = [];
    this.container.innerHTML = '';
    this._root = null;
    this._axisEl = null;
    this._ensureRoot();
  }

  pause() { super.pause(); }
  start() { if (!this._raf) { this._lastTs = 0; this._raf = requestAnimationFrame(this._tick); } }
  destroy() { super.destroy(); }

  highlightLine(idx) {
    if (idx === this.activeIdx && this._root && this._root.isConnected) return;
    this.activeIdx = idx;
    const root = this._ensureRoot();
    root.style.cursor = 'pointer';
    root.onclick = () => {
      const line = this.lines[this.activeIdx];
      if (line && this.opts.onSeek) this.opts.onSeek(line.time);
    };
    root.querySelectorAll('.cv-ring-g, .cv-sub').forEach(e => e.remove());
    this._chars = [];
    this._spring.target = idx < 0 ? 0 : idx * Math.PI;
    if (idx < 0 || !this.lines[idx]) return;

    const line = this.lines[idx];
    // 括号内容拆成副行，主行只留括号外的文字
    const { main, sub } = splitParens(line.text);
    if (sub) {
      const subEl = document.createElement('div');
      subEl.className = 'cv-sub';
      subEl.textContent = sub;
      root.appendChild(subEl);
    }
    const seed = (line.time || 1) + idx * 0.001;
    const gfs = segmentGraphemes(main).filter(g => g.trim());
    const arcRange = Math.PI * 1.4;
    const startAngle = Math.PI / 2 - arcRange / 2;
    gfs.forEach((g, i) => {
      const t = gfs.length === 1 ? 0.5 : i / (gfs.length - 1);
      const jitter = (seededRandom(seed, i) - 0.5) * 0.03;
      const theta = startAngle + t * arcRange + jitter;
      const span = document.createElement('span');
      span.className = 'cv-ring-g cv-ring-g-active';
      span.textContent = g;
      root.appendChild(span);
      this._chars.push({ el: span, theta });
    });
  }

  _tick(ts) {
    if (!this._lastTs) this._lastTs = ts;
    const dt = Math.min(0.05, (ts - this._lastTs) / 1000);
    this._lastTs = ts;
    this._spring.step(dt);

    const root = this._ensureRoot();
    const w = root.clientWidth;
    const h = root.clientHeight;
    if (!w || !h) { this._raf = requestAnimationFrame(this._tick); return; }

    // 半径同时受宽高约束，避免窗口偏高时歌词跑到上下边界外
    const Rx = Math.min(w * 0.44, h * 0.62, 560);
    const Ry = Rx * 0.707;
    const cx = w / 2, cy = h / 2;
    const rot = this._spring.x;
    this._chars.forEach(c => {
      const cos = Math.cos(rot + c.theta);
      const sin = Math.sin(rot + c.theta);
      const x = cx + cos * Rx;
      const y = cy + sin * Ry;
      const deg = (rot + c.theta) * 180 / Math.PI + 90;
      // 补上 -50% 让每个字以自己的锚点为中心
      c.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%) rotate(${deg.toFixed(1)}deg)`;
    });

    if (this._axisEl) {
      this._axisEl.style.setProperty('--cv-axis-rotate', `${90 + rot * 20}deg`);
      const breath = 0.5 + 0.5 * Math.sin((this.opts.getPositionMs?.() || 0) / 3000);
      const primary = cssColor(this.container, '--blob-1', '#7f5cff');
      const accent = cssColor(this.container, '--blob-2', primary);
      const mixed = mixHex(primary, accent, breath * 0.3);
      this._axisEl.style.setProperty('--cv-axis-mix', mixed);
      this._axisEl.style.setProperty('--cv-axis-color', primary);
    }
    this._raf = requestAnimationFrame(this._tick);
  }
}

// vis-tunnel.js — Z Tunnel 字幕隧道
// 前后各两句在 perspective 里沿 Z 轴排队，当前句顶到最前并随音频轻微鼓起。

import { BaseVisualizer, splitParens } from "./vis-core.js";

const WINDOW = 2;

const DEFAULTS = { gap: 104, depth: 260, blur: 1.4, scale: 0.045 };

export class TunnelVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this.stage = null;
    this._nodes = new Map();
    this.params = { ...DEFAULTS };
  }

  setParams(next) {
    if (!next) return;
    for (const key of Object.keys(DEFAULTS)) {
      const v = Number(next[key]);
      if (isFinite(v)) this.params[key] = v;
    }
    if (this.activeIdx >= 0) this._syncWindow();
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._nodes.clear();
    this.stage = null;
    this.container.innerHTML = "";
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._syncWindow();
  }

  start() {
    if (!this._raf) {
      this._lastTs = 0;
      this._raf = requestAnimationFrame(this._tick);
    }
  }

  _ensureStage() {
    if (this.stage) return this.stage;
    this.container.innerHTML = "";
    const stage = document.createElement("div");
    stage.className = "tn-stage";
    this.container.appendChild(stage);
    this.stage = stage;
    return stage;
  }

  _makeLine(i) {
    const line = this.lines[i];
    const { main, sub } = splitParens(line.text);
    const el = document.createElement("div");
    el.className = "tn-line";
    const text = document.createElement("div");
    text.className = "tn-text";
    text.textContent = main;
    el.appendChild(text);
    if (sub) {
      const s = document.createElement("div");
      s.className = "tn-sub";
      s.textContent = sub;
      el._sub = s;
      el.appendChild(s);
    }
    el.addEventListener("click", () => {
      if (this.opts.onSeek) this.opts.onSeek(line.time);
    });
    return el;
  }

  _syncWindow() {
    const cur = this.activeIdx;
    if (cur < 0 || !this.lines[cur]) {
      this.container.innerHTML = "";
      this._nodes.clear();
      this.stage = null;
      return;
    }
    const stage = this._ensureStage();
    const keep = new Set();
    for (let i = cur - WINDOW; i <= cur + WINDOW; i++) {
      if (!this.lines[i]) continue;
      keep.add(i);
      let el = this._nodes.get(i);
      if (!el) {
        el = this._makeLine(i);
        stage.appendChild(el);
        this._nodes.set(i, el);
      }
      const d = i - cur;
      const ad = Math.abs(d);
      const p = this.params;
      el.classList.toggle("tn-cur", d === 0);
      if (el._sub) el._sub.style.display = d === 0 ? "" : "none";
      el.style.opacity = d === 0 ? "1" : String(Math.max(0.1, 0.52 - (ad - 1) * 0.16));
      el.style.filter = ad ? `blur(${(ad * p.blur).toFixed(2)}px)` : "none";
      el.style.transform = `translateY(calc(-50% + ${d * p.gap}px)) translateZ(${(-ad * p.depth).toFixed(0)}px) scale(${(1 - ad * p.scale).toFixed(3)})`;
      el.style.zIndex = String(10 - ad);
      el.dataset.i = String(i);
    }
    for (const [i, el] of this._nodes) {
      if (keep.has(i)) continue;
      el.remove();
      this._nodes.delete(i);
    }
  }

  _tick() {
    const cur = this._nodes.get(this.activeIdx);
    if (cur) {
      const lv = (this.opts.getLevels && this.opts.getLevels()) || { level: 0, bass: 0 };
      const k = 1 + (lv.level || 0) * 0.05 + (lv.bass || 0) * 0.06;
      const inner = cur.firstChild;
      if (inner) inner.style.transform = `scale(${k.toFixed(3)})`;
    }
    this._raf = requestAnimationFrame(this._tick);
  }
}


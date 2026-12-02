// vis-card.js — Card 卡片翻页
// 每句像唱片标签卡：当前句摊平居中，前一句与后一句分别在两侧立起，切换时整组翻转。

import { BaseVisualizer, charTimings, splitParens } from "./vis-core.js";

const DEFAULTS = { tilt: 46, offset: 58, scale: 0.86, sub: 0.6 };

export class CardVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this.stage = null;
    this._nodes = new Map();
    this._chars = [];
    this._raf = null;
    this.params = { ...DEFAULTS };
    this._applyParams();
  }

  setParams(next) {
    if (!next) return;
    for (const key of Object.keys(DEFAULTS)) {
      const v = Number(next[key]);
      if (isFinite(v)) this.params[key] = v;
    }
    this._applyParams();
    if (this.activeIdx >= 0) this._syncWindow();
  }

  _applyParams() {
    const p = this.params;
    this.container.style.setProperty("--cd-tilt", `${p.tilt}deg`);
    this.container.style.setProperty("--cd-offset", `${p.offset}%`);
    this.container.style.setProperty("--cd-scale", String(p.scale));
    this.container.style.setProperty("--cd-sub", String(p.sub));
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._nodes.clear();
    this._chars = [];
    this.stage = null;
    this.container.innerHTML = "";
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._syncWindow();
  }

  start() {
    if (!this._raf) this._raf = requestAnimationFrame(this._tick);
  }

  pause() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  _ensureStage() {
    if (this.stage) return this.stage;
    this.container.innerHTML = "";
    const stage = document.createElement("div");
    stage.className = "cd-stage";
    this.container.appendChild(stage);
    this.stage = stage;
    return stage;
  }

  _makeCard(i) {
    const line = this.lines[i];
    const { main, sub } = splitParens(line.text);
    const el = document.createElement("div");
    el.className = "cd-card";

    const label = document.createElement("div");
    label.className = "cd-label";
    label.textContent = `TRACK ${String(i + 1).padStart(2, "0")}`;
    el.appendChild(label);

    const text = document.createElement("div");
    text.className = "cd-text";
    const next =
      i + 1 < this.lines.length ? this.lines[i + 1].time : (line.time || 0) + 6000;
    const timings = charTimings(
      { ...line, text: main || line.text },
      next,
      this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
    );
    const chars = [];
    for (const t of timings) {
      if (/^\s+$/.test(t.ch)) {
        text.appendChild(document.createTextNode("\u00A0"));
        continue;
      }
      const s = document.createElement("span");
      s.className = "cd-ch";
      s.textContent = t.ch;
      s._t = t;
      s._on = false;
      chars.push(s);
      text.appendChild(s);
    }
    el.appendChild(text);
    el._chars = chars;

    if (sub) {
      const subEl = document.createElement("div");
      subEl.className = "cd-sub";
      subEl.textContent = sub;
      el.appendChild(subEl);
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
      this._chars = [];
      return;
    }
    const stage = this._ensureStage();
    const keep = new Set();
    this._chars = [];
    for (let i = cur - 1; i <= cur + 1; i++) {
      if (!this.lines[i]) continue;
      keep.add(i);
      let el = this._nodes.get(i);
      if (!el) {
        el = this._makeCard(i);
        stage.appendChild(el);
        this._nodes.set(i, el);
      }
      const d = i - cur;
      el.classList.toggle("cd-cur", d === 0);
      const dir = d > 0 ? 1 : -1;
      el.style.transform = d === 0
        ? "translate(-50%, -50%) rotateY(0deg) scale(1)"
        : `translate(-50%, -50%) translateX(calc(var(--cd-offset) * ${dir})) rotateY(calc(var(--cd-tilt) * ${-dir})) scale(var(--cd-scale))`;
      el.style.opacity = d === 0 ? "1" : "0.42";
      el.style.zIndex = String(10 - Math.abs(d));
      if (d === 0) this._chars = el._chars;
      el.dataset.i = String(i);
    }
    for (const [i, el] of this._nodes) {
      if (keep.has(i)) continue;
      el.classList.add("is-out");
      setTimeout(() => el.remove(), 500);
      this._nodes.delete(i);
    }
    this._syncChars();
  }

  _syncChars() {
    const pos = this._getPosMs();
    let shown = 0;
    for (let i = 0; i < this._chars.length; i++) {
      if (pos >= this._chars[i]._t.start) shown = i + 1;
    }
    for (let i = 0; i < this._chars.length; i++) {
      const on = i < shown;
      if (on !== this._chars[i]._on) {
        this._chars[i]._on = on;
        this._chars[i].classList.toggle("cd-on", on);
      }
    }
  }

  _tick() {
    this._raf = requestAnimationFrame(this._tick);
    this._syncChars();
  }
}

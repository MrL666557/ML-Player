// vis-accent.js — Accent 重音加粗
// 唱到的字不再靠辉光，而是随瞬时能量做 scaleX / 字重（描边）的硬变化。

import { BaseVisualizer, charTimings, splitParens } from "./vis-core.js";

const DEFAULTS = { punch: 1, stroke: 1, decay: 0.6 };

export class AccentVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._chars = [];
    this._hot = -1;
    this._raf = null;
    this.params = { ...DEFAULTS };
  }

  setParams(next) {
    if (!next) return;
    for (const key of Object.keys(DEFAULTS)) {
      const v = Number(next[key]);
      if (isFinite(v)) this.params[key] = v;
    }
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._chars = [];
    this._hot = -1;
    this.container.innerHTML = "";
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._build();
  }

  start() {
    if (!this._raf) this._raf = requestAnimationFrame(this._tick);
  }

  pause() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  _retire() {
    for (const el of [...this.container.children]) {
      if (el.classList.contains("is-out")) continue;
      el.classList.add("is-out");
      setTimeout(() => el.remove(), 620);
    }
  }

  _build() {
    this._retire();
    this._chars = [];
    this._hot = -1;
    const idx = this.activeIdx;
    if (idx < 0 || !this.lines[idx]) return;

    const line = this.lines[idx];
    const next =
      idx + 1 < this.lines.length ? this.lines[idx + 1].time : (line.time || 0) + 6000;
    const { main, sub } = splitParens(line.text);
    const timings = charTimings(
      { ...line, text: main || line.text },
      next,
      this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
    );

    const wrap = document.createElement("div");
    wrap.className = "ac-wrap";
    const lineEl = document.createElement("div");
    lineEl.className = "ac-line";
    lineEl.addEventListener("click", () => {
      if (this.opts.onSeek) this.opts.onSeek(line.time);
    });

    for (const t of timings) {
      if (/^\s+$/.test(t.ch)) {
        lineEl.appendChild(document.createTextNode("\u00A0"));
        continue;
      }
      const s = document.createElement("span");
      s.className = "ac-ch";
      s.textContent = t.ch;
      s._t = t;
      s._on = false;
      this._chars.push(s);
      lineEl.appendChild(s);
    }

    wrap.appendChild(lineEl);
    if (sub) {
      const subEl = document.createElement("div");
      subEl.className = "ac-sub";
      subEl.textContent = sub;
      wrap.appendChild(subEl);
    }
    this.container.appendChild(wrap);
    this._sync(true);
  }

  _sync(force) {
    const pos = this._getPosMs();
    let shown = 0;
    for (let i = 0; i < this._chars.length; i++) {
      if (pos >= this._chars[i]._t.start) shown = i + 1;
    }
    for (let i = 0; i < this._chars.length; i++) {
      const on = i < shown;
      if (on !== this._chars[i]._on) {
        this._chars[i]._on = on;
        this._chars[i].classList.toggle("ac-on", on);
      }
    }
    const hot = Math.max(-1, shown - 1);
    if (hot !== this._hot) {
      const prev = this._chars[this._hot];
      if (prev) {
        prev.classList.remove("ac-hot");
        prev.style.transform = "";
        prev.style.webkitTextStroke = "";
      }
      const cur = this._chars[hot];
      if (cur) cur.classList.add("ac-hot");
      this._hot = hot;
    }
    if (!force) this._shown = shown;
  }

  _tick() {
    this._raf = requestAnimationFrame(this._tick);
    this._sync(false);
    const el = this._chars[this._hot];
    if (!el) return;
    const lv = (this.opts.getLevels && this.opts.getLevels()) || { level: 0, bass: 0 };
    const e = Math.min(1, (lv.bass || 0) * 0.75 + (lv.level || 0) * 0.45);
    const p = this.params;
    const sx = 1 + e * 0.26 * p.punch;
    const sy = 1 + e * 0.12 * p.punch;
    el.style.transform = `scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    el.style.webkitTextStroke = `${(e * 0.8 * p.stroke).toFixed(2)}px rgba(255,255,255,${(0.55 + e * 0.4).toFixed(2)})`;
  }
}

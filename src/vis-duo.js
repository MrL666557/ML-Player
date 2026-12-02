// vis-duo.js — Duo 双轨对唱
// 主词逐字高亮，副行（翻译 / 括号内容）常驻 60% 透明度，两行对照。

import { BaseVisualizer, charTimings, splitParens } from "./vis-core.js";

const DEFAULTS = { size: 1, sub: 0.6, gap: 0.42 };

export class DuoVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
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
  }

  _applyParams() {
    const p = this.params;
    this.container.style.setProperty("--du-size", String(p.size));
    this.container.style.setProperty("--du-sub", String(p.sub));
    this.container.style.setProperty("--du-gap", `${p.gap}em`);
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._chars = [];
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
    const idx = this.activeIdx;
    if (idx < 0 || !this.lines[idx]) return;

    const line = this.lines[idx];
    const next =
      idx + 1 < this.lines.length ? this.lines[idx + 1].time : (line.time || 0) + 6000;
    const parts = splitParens(line.text);
    const main = parts.main || line.text || "";
    const sub = line.sub || parts.sub || "";
    const timings = charTimings(
      { ...line, text: main },
      next,
      this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
    );

    const wrap = document.createElement("div");
    wrap.className = "du-wrap";
    const lineEl = document.createElement("div");
    lineEl.className = "du-main";
    lineEl.addEventListener("click", () => {
      if (this.opts.onSeek) this.opts.onSeek(line.time);
    });

    for (const t of timings) {
      if (/^\s+$/.test(t.ch)) {
        lineEl.appendChild(document.createTextNode("\u00A0"));
        continue;
      }
      const s = document.createElement("span");
      s.className = "du-ch";
      s.textContent = t.ch;
      s._t = t;
      s._on = false;
      this._chars.push(s);
      lineEl.appendChild(s);
    }

    wrap.appendChild(lineEl);
    if (sub) {
      const subEl = document.createElement("div");
      subEl.className = "du-sub";
      subEl.textContent = sub;
      wrap.appendChild(subEl);
    }
    this.container.appendChild(wrap);
    this._sync(true);
  }

  _sync() {
    const pos = this._getPosMs();
    let shown = 0;
    for (let i = 0; i < this._chars.length; i++) {
      if (pos >= this._chars[i]._t.start) shown = i + 1;
    }
    for (let i = 0; i < this._chars.length; i++) {
      const on = i < shown;
      if (on !== this._chars[i]._on) {
        this._chars[i]._on = on;
        this._chars[i].classList.toggle("du-on", on);
      }
    }
  }

  _tick() {
    this._raf = requestAnimationFrame(this._tick);
    this._sync();
  }
}

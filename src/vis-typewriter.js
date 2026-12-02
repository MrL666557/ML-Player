// vis-typewriter.js — Typewriter 打字数位
// 当前句逐字敲出：已唱字实心，未唱字 30% 透明，末尾跟随一个闪烁光标。

import { BaseVisualizer, charTimings, splitParens } from "./vis-core.js";

const DEFAULTS = { size: 1, dim: 0.3, caret: 2, blink: 1.05, glow: 8 };

export class TypewriterVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._chars = [];
    this._caret = null;
    this._shown = 0;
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
    if (this._caret) this._placeCaret(this._shown);
  }

  _applyParams() {
    const root = this.container;
    const p = this.params;
    root.style.setProperty("--tw-size", String(p.size));
    root.style.setProperty("--tw-dim", String(p.dim));
    root.style.setProperty("--tw-caret", `${p.caret}px`);
    root.style.setProperty("--tw-blink", `${p.blink}s`);
    root.style.setProperty("--tw-glow", `${p.glow}px`);
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._chars = [];
    this._caret = null;
    this._shown = 0;
    this.container.innerHTML = "";
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._build();
  }

  start() {
    if (!this._raf) {
      this._lastTs = 0;
      this._raf = requestAnimationFrame(this._tick);
    }
  }

  // 换句时让上一句淡出留场，避免瞬间消失
  _retire() {
    for (const el of [...this.container.children]) {
      if (el.classList.contains("is-out")) continue;
      el.classList.add("is-out");
      setTimeout(() => el.remove(), 700);
    }
  }

  _build() {
    this._retire();
    this._chars = [];
    this._caret = null;
    this._shown = 0;
    const idx = this.activeIdx;
    if (idx < 0 || !this.lines[idx]) return;

    const line = this.lines[idx];
    const next =
      idx + 1 < this.lines.length ? this.lines[idx + 1].time : (line.time || 0) + 6000;
    const { main, sub } = splitParens(line.text);
    const timings = charTimings(
      { ...line, text: main },
      next,
      this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
    );

    const wrap = document.createElement("div");
    wrap.className = "tw-wrap";
    const lineEl = document.createElement("div");
    lineEl.className = "tw-line";
    lineEl.addEventListener("click", () => {
      if (this.opts.onSeek) this.opts.onSeek(line.time);
    });

    for (const t of timings) {
      if (/^\s+$/.test(t.ch)) {
        lineEl.appendChild(document.createTextNode("\u00A0"));
        continue;
      }
      const s = document.createElement("span");
      s.className = "tw-ch";
      s.textContent = t.ch;
      s._t = t;
      s._on = false;
      this._chars.push(s);
      lineEl.appendChild(s);
    }

    const caret = document.createElement("span");
    caret.className = "tw-caret";
    caret.setAttribute("aria-hidden", "true");
    lineEl.appendChild(caret);
    this._caret = caret;

    wrap.appendChild(lineEl);
    if (sub) {
      const subEl = document.createElement("div");
      subEl.className = "tw-sub";
      subEl.textContent = sub;
      wrap.appendChild(subEl);
    }
    this.container.appendChild(wrap);

    // 立刻同步一次，避免从别的样式切进来时空一整句
    this._sync(true);
  }

  _sync(force) {
    const pos = this._getPosMs();
    let shown = 0;
    for (let i = 0; i < this._chars.length; i++) {
      if (pos >= this._chars[i]._t.start) shown = i + 1;
    }
    if (!force && shown === this._shown) return;
    const grew = shown >= this._shown;
    for (let i = 0; i < this._chars.length; i++) {
      const on = i < shown;
      if (on !== this._chars[i]._on) {
        this._chars[i]._on = on;
        this._chars[i].classList.toggle("tw-on", on);
      }
    }
    this._shown = shown;
    if (grew) this._placeCaret(shown);
  }

  _placeCaret(shown) {
    const caret = this._caret;
    if (!caret) return;
    const el = this._chars[shown - 1];
    if (!el) {
      caret.style.opacity = "0";
      return;
    }
    caret.style.opacity = "";
    caret.style.left = el.offsetLeft + el.offsetWidth + 2 + "px";
    caret.style.top = el.offsetTop + "px";
    caret.style.height = el.offsetHeight + "px";
  }

  _tick() {
    this._sync(false);
    this._raf = requestAnimationFrame(this._tick);
  }
}

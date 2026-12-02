// vis-classic.js — Classic / Luminous visualizer
// 整行显示 + 封面提取色渐变高亮 + 呼吸浮动（不再做逐字块）

import { BaseVisualizer, seededRandom, splitParens } from './vis-core.js';

export class ClassicVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._breathStart = performance.now();
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    // 不渲染，等 highlightLine
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._breathStart = performance.now();
    this._buildActiveLine();
  }

  pause() { super.pause(); }
  start() {
    if (!this._raf) { this._lastTs = 0; this._raf = requestAnimationFrame(this._tick); }
  }
  destroy() { super.destroy(); }

  _buildActiveLine() {
    const prev = this.container.querySelector(".cv-block");
    const idx = this.activeIdx;
    const line = idx >= 0 ? this.lines[idx] : null;

    const build = () => {
      // 期间已切到别的行，放弃这次构建
      if (this.activeIdx !== idx) return;
      this.container.innerHTML = "";
      if (!line) return;

      // 括号内容（以及合并进来的译文）拆成副行
      const { main, sub } = splitParens(line.text || "");

      const block = document.createElement("div");
      block.className = "cv-block";

      const lineEl = document.createElement("div");
      lineEl.className = "cv-line cv-active";
      lineEl.dataset.i = idx;
      lineEl.textContent = main || line.text || "";
      // 每句随机左右偏转 0~3 度（按行索引确定性生成，不会抖动）
      const mag = seededRandom(idx + 1, 3) * 3;
      const dir = seededRandom(idx + 1, 5) < 0.5 ? -1 : 1;
      lineEl.style.setProperty("--cv-rot", `${(mag * dir).toFixed(1)}deg`);
      block.appendChild(lineEl);

      let subEl = null;
      if (sub) {
        subEl = document.createElement("div");
        subEl.className = "cv-sub";
        subEl.textContent = sub;
        block.appendChild(subEl);
      }

      this.container.appendChild(block);

      lineEl.animate(
        [
          { opacity: 0, transform: "translateY(16px)", filter: "blur(6px)" },
          { opacity: 1, transform: "translateY(0)", filter: "blur(0px)" },
        ],
        { duration: 480, easing: "cubic-bezier(.22,.61,.36,1)" },
      );
      if (subEl) {
        subEl.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 520,
          delay: 90,
          easing: "ease",
        });
      }
    };

    if (prev && line) {
      // 旧句整体淡出上移，再换新句，避免生硬跳变
      prev.animate(
        [
          { opacity: 1, transform: "translateY(0)", filter: "blur(0px)" },
          { opacity: 0, transform: "translateY(-14px)", filter: "blur(6px)" },
        ],
        { duration: 260, easing: "ease", fill: "forwards" },
      ).onfinish = build;
    } else {
      build();
    }
  }

  _tick(ts) {
    if (!this._lastTs) this._lastTs = ts;
    this._lastTs = ts;
    // 呼吸 float（整行 translateY 轻微上下）
    const breathT = (ts - this._breathStart) / 1000;
    const breathY = Math.sin((breathT / 8.5) * Math.PI * 2) * 6;
    const activeLine = this.container.querySelector(".cv-line.cv-active");
    if (activeLine) {
      activeLine.style.setProperty("--cv-breath-y", `${breathY.toFixed(1)}px`);
    }
    this._raf = requestAnimationFrame(this._tick);
  }
}

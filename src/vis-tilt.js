// vis-tilt.js — Tilt visualizer（只渲染活跃行）
import {
  BaseVisualizer,
  segmentGraphemes,
  seededRandom,
  splitParens,
} from "./vis-core.js";


function splitSegs(text, seed) {
  const t = (text || "").trim();
  if (!t) return [];
  const units = [];
  const unitRe =
    /[A-Za-z0-9]+(?:['’_-][A-Za-z0-9]+)*|[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]|[^\sA-Za-z0-9]+|\s+/gu;
  let match;
  while ((match = unitRe.exec(t)) !== null) {
    const textUnit = match[0];
    if (/^\s+$/.test(textUnit) && units.length) {
      units[units.length - 1] += textUnit;
    } else {
      units.push(textUnit);
    }
  }
  if (!units.length) return [{ text: t, tilt: false }];

  const n = Math.min(4, Math.max(1, units.length));
  const tiltIdx = Math.min(n - 1, Math.floor(seededRandom(seed, 200) * n));
  const targetCount = units.length / n;
  const parts = [];
  let start = 0;
  for (let i = 0; i < n; i++) {
    const end =
      i === n - 1
        ? units.length
        : Math.min(units.length, Math.max(start + 1, Math.round((i + 1) * targetCount)));
    parts.push({ text: units.slice(start, end).join(""), tilt: i === tiltIdx });
    start = end;
  }
  return parts;
}

function splitTiltUnits(text) {
  const units = [];
  const unitRe =
    /[A-Za-z0-9]+(?:['’_-][A-Za-z0-9]+)*|[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]|[^\sA-Za-z0-9]+|\s+/gu;
  let match;
  while ((match = unitRe.exec(text || "")) !== null) units.push(match[0]);
  return units.length ? units : [text || ""];
}

export class TiltVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._charEls = []; // [{el, start, end}]
  }
  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._charEls = [];
  }
  pause() {
    super.pause();
  }
  start() {
    if (!this._raf) {
      this._lastTs = 0;
      this._raf = requestAnimationFrame(this._tick);
    }
  }
  destroy() {
    super.destroy();
  }
  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this.container.innerHTML = "";
    this._charEls = [];
    if (idx < 0 || !this.lines[idx]) return;
    const line = this.lines[idx];
    const seed = (line.time || 1) + idx * 0.001;
    // 括号内容拆成副行，主行只留括号外的文字
    const { main, sub } = splitParens(line.text);
    const segs = splitSegs(main, seed);
    const nextTime =
      idx + 1 < this.lines.length
        ? this.lines[idx + 1].time
        : (line.time || 0) + 6000;
    const lineDur = nextTime - (line.time || 0);
    const segDur = segs.length ? lineDur / segs.length : lineDur;
    const wrap = document.createElement("div");
    wrap.className = "tv-wrap";
    wrap.style.cursor = "pointer";
    wrap.addEventListener("click", () => {
      if (this.opts.onSeek) this.opts.onSeek(line.time);
    });

    segs.forEach((seg, si) => {
      const segEl = document.createElement("div");
      segEl.className = seg.tilt ? "tv-seg tv-tilt" : "tv-seg tv-normal";
      const segsStart = (line.time || 0) + si * segDur;
      const units = splitTiltUnits(seg.text);
      let gi = 0;
      units.forEach((unit) => {
        const graphemes = segmentGraphemes(unit);
        if (/^\s+$/.test(unit)) {
          const span = document.createElement("span");
          span.className = "tv-g tv-space";
          span.textContent = "\u00A0".repeat(Array.from(unit).length);
          span.style.setProperty("--tv-stagger", gi * 45 + "ms");
          segEl.appendChild(span);
          gi++;
          return;
        }

        const isLatinWord = /^[A-Za-z0-9]+(?:['’_-][A-Za-z0-9]+)*$/.test(unit);
        const holder = isLatinWord ? document.createElement("span") : segEl;
        if (isLatinWord) {
          holder.className = "tv-word";
        }

        graphemes.forEach((g) => {
          const span = document.createElement("span");
          span.className = "tv-g";
          span.textContent = g;
          span.style.setProperty("--tv-stagger", gi * 45 + "ms");
          if (seg.tilt)
            span.style.setProperty(
              "--tv-y-stagger",
              (gi % 2 === 0 ? -1 : 1) + "",
            );
          const cs = segsStart + gi * (segDur / Math.max(1, units.length));
          const ce =
            segsStart + (gi + 1) * (segDur / Math.max(1, units.length));
          span._timing = { start: cs, end: ce };
          this._charEls.push(span);
          holder.appendChild(span);
          gi++;
        });
        if (isLatinWord) segEl.appendChild(holder);
      });
      wrap.appendChild(segEl);
    });

    if (sub) {
      const subEl = document.createElement("div");
      subEl.className = "tv-sub";
      subEl.textContent = sub;
      wrap.appendChild(subEl);
    }
    this.container.appendChild(wrap);
  }
  _tick(ts) {
    if (!this._lastTs) this._lastTs = ts;
    this._lastTs = ts;
    const posMs = this.opts.getPositionMs ? this.opts.getPositionMs() : 0;
    this._charEls.forEach((el) => {
      const t = el._timing;
      let intensity = 0;
      if (posMs >= t.start && posMs <= t.end) {
        const d = t.end - t.start;
        const p = (posMs - t.start) / Math.max(1, d);
        intensity = Math.sin(p * Math.PI);
      } else if (posMs > t.end) {
        intensity = 0.2;
      }
      el.style.setProperty("--tv-pulse", intensity.toFixed(3));
      el.classList.toggle("tv-sung", posMs >= t.start);
    });
    this._raf = requestAnimationFrame(this._tick);
  }
}

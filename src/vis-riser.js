// vis-riser.js — Riser 逐字上浮
// 每个字 / 单词独立成块：配合网易云 klyric 词级时间，唱到时从下方浮到自己的位置，
// 顶部高度按种子随机错落；落位后持续呼吸。没有词级时间时按文本长度比例分配。

import {
  BaseVisualizer,
  buildWordTokens,
  splitParens,
  seededRandom,
  aiHash,
  aiWordTier,
  aiWordScale,
  aiWordDy,
  buildAiColorRanges,
} from './vis-core.js';
import { clamp } from './shared-utils.js';

const RISE_MS = 460;
const EASE_C1 = 1.70158;
const EASE_C3 = EASE_C1 + 1;

export class RiserVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._words = [];
    // AI 主题：词色 + 关键词层级（null 表示未启用）
    this.ai = null;
  }

  setAiStyle(style) {
    const next =
      style && Array.isArray(style.wordColors) && style.wordColors.length
        ? { wordColors: style.wordColors }
        : null;
    const had = !!this.ai;
    this.ai = next;
    if (!!next === had) return;
    // 正在播放时立即按新主题重建当前行，避免等待下一次切句
    if (this._raf && this.activeIdx >= 0) {
      this.container.innerHTML = '';
      this._words = [];
      this._buildNow();
    }
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._words = [];
    this.container.innerHTML = '';
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._build();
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

  _build() {
    const idx = this.activeIdx;
    const prevLine = this.container.querySelector('.rs-line');
    const prevSub = this.container.querySelector('.rs-sub');
    // 停掉旧句的逐字驱动，改为整体退场，避免退场时字块继续跳动
    this._words = [];

    const buildNow = () => {
      // 期间已切到别的行，放弃这次构建
      if (this.activeIdx !== idx) return;
      this.container.innerHTML = '';
      this._buildNow();
    };

    if (prevLine) {
      prevLine.animate(
        [
          { opacity: 1, transform: 'translateY(0)', filter: 'blur(0px)' },
          { opacity: 0, transform: 'translateY(-22px)', filter: 'blur(5px)' },
        ],
        { duration: 240, easing: 'ease', fill: 'forwards' },
      ).onfinish = buildNow;
      if (prevSub) {
        prevSub.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 200,
          easing: 'ease',
          fill: 'forwards',
        });
      }
    } else {
      buildNow();
    }
  }

  _buildNow() {
    if (this.activeIdx < 0 || !this.lines[this.activeIdx]) return;
    const line = this.lines[this.activeIdx];
    const next =
      this.activeIdx + 1 < this.lines.length
        ? this.lines[this.activeIdx + 1].time
        : null;
    const { main, sub } = splitParens(line.text);
    const tokens = buildWordTokens(
      { ...line, text: main },
      next,
      this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
    );

    const lineEl = document.createElement('div');
    lineEl.className = 'rs-line';
    lineEl.dataset.i = this.activeIdx;

    const seed = (line.time || 1) + this.activeIdx * 0.017;
    // AI 主题：词色区间 + 每个字块的层级缩放 / 垂直错落
    const ranges = this.ai ? buildAiColorRanges(main, this.ai.wordColors) : [];
    let cursor = 0;
    tokens.forEach((w, i) => {
      const el = document.createElement('span');
      el.className = 'rs-word';
      // 顶部错落：静止位置上下轻微浮动
      const dy = (seededRandom(seed, i * 4) - 0.5) * 26;
      // 上浮距离：每个字略有差异
      const rise = 34 + seededRandom(seed, i * 4 + 1) * 30;
      const rot = (seededRandom(seed, i * 4 + 2) - 0.5) * 7;
      const breathPh = seededRandom(seed, i * 4 + 3) * Math.PI * 2;

      // AI 层级：命中词色 → 关键词，虚词收小，实词轻微浮动
      const off = main.indexOf(w.text, cursor);
      if (off >= 0) cursor = off + w.text.length;
      const hit =
        off >= 0
          ? ranges.find((r) => off < r.end && off + w.text.length > r.start)
          : null;
      const tier = this.ai ? aiWordTier(w.text, !!hit) : "body";
      const aseed = aiHash(`${this.activeIdx}:${i}:${w.text}`);
      const baseScale = this.ai ? aiWordScale(tier, aseed) : 1;
      const baseDy = this.ai ? aiWordDy(tier, aseed) : 0;
      el.classList.add(
        tier === "kw" ? "rs-w-kw" : tier === "weak" ? "rs-w-weak" : "rs-w-body",
      );

      const label = w.text.replace(/ /g, '\u00A0');
      const glow = document.createElement('span');
      glow.className = 'rs-word-glow';
      glow.textContent = label;
      glow.setAttribute('aria-hidden', 'true');

      const body = document.createElement('span');
      body.className = 'rs-word-body';
      body.textContent = label;

      // 关键词用 AI 主题色（内联色优先级高于状态色）
      if (hit) {
        glow.style.color = hit.color;
        body.style.color = hit.color;
      }

      el.append(glow, body);
      el.style.transform = `translateY(${(dy + rise).toFixed(2)}px) rotate(${rot.toFixed(2)}deg) scale(${(0.9 * baseScale).toFixed(3)})`;
      el.style.opacity = '0.16';
      el.classList.add('rs-waiting');
      lineEl.appendChild(el);
      this._words.push({
        el,
        w,
        dy,
        rise,
        rot,
        breathPh,
        baseScale,
        baseDy,
        aiDy: 0,
        state: 'waiting',
      });

      // 英文单词之间补一个间隔，避免粘连
      if (/[A-Za-z0-9]/.test(w.text) && i < tokens.length - 1) {
        lineEl.appendChild(document.createTextNode('\u00A0'));
      }
    });

    this.container.appendChild(lineEl);
    // 插入 DOM 后字号才可测量：把 em 错落换算成 px，并重写初始位姿
    const fs = parseFloat(getComputedStyle(lineEl).fontSize) || 32;
    for (const it of this._words) {
      it.aiDy = it.baseDy * fs;
      if (it.state === 'waiting') {
        it.el.style.transform = `translateY(${(it.dy + it.rise + it.aiDy).toFixed(2)}px) rotate(${it.rot.toFixed(2)}deg) scale(${(0.9 * it.baseScale).toFixed(3)})`;
      }
    }
    if (sub) {
      const subEl = document.createElement('div');
      subEl.className = 'rs-sub';
      subEl.textContent = sub;
      this.container.appendChild(subEl);
    }
  }

  _tick(ts) {
    const posMs = this._getPosMs();
    const t = ts / 1000;
    this._words.forEach((it) => {
      const p = clamp((posMs - it.w.start) / RISE_MS, 0, 1);
      // 还没唱到：位置 / 透明度都是常量，跳过每帧写入；
      // 仅在从其他状态回退（拖动进度条）时复位一次
      if (p <= 0) {
        if (it.state !== 'waiting') {
          it.el.classList.remove('rs-active', 'rs-passed');
          it.el.classList.add('rs-waiting');
          it.state = 'waiting';
          it._op = '0.160';
          it.el.style.opacity = '0.16';
          it.el.style.transform = `translateY(${(it.dy + it.rise + it.aiDy).toFixed(2)}px) rotate(${it.rot.toFixed(2)}deg) scale(${(0.9 * it.baseScale).toFixed(3)})`;
        }
        return;
      }
      // easeOutBack：落位时轻微回弹
      const e = 1 + EASE_C3 * Math.pow(p - 1, 3) + EASE_C1 * Math.pow(p - 1, 2);
      const settled = p >= 1;
      const breath = settled
        ? Math.sin(t * 1.5 + it.breathPh) * 2.6
        : 0;
      const y = it.dy + it.aiDy + (1 - e) * it.rise + breath;
      const scale = (0.9 + 0.1 * e + (settled ? breath * 0.004 : 0)) * it.baseScale;
      it.el.style.transform = `translateY(${y.toFixed(2)}px) rotate(${it.rot.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      const op = (0.16 + 0.84 * clamp(e, 0, 1)).toFixed(3);
      if (op !== it._op) {
        it.el.style.opacity = op;
        it._op = op;
      }

      const state = posMs <= it.w.end ? 'active' : 'passed';
      if (state !== it.state) {
        it.el.classList.remove('rs-waiting', 'rs-active', 'rs-passed');
        it.el.classList.add(`rs-${state}`);
        it.state = state;
      }
    });
    this._raf = requestAnimationFrame(this._tick);
  }
}

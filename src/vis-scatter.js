// vis-scatter.js — Scatter 散字浮游
// 歌词拆成独立字块，按词级时间从窗口外随机方向飞入，落到有秩序的中心带位置；
// 每块字号、旋转（±15°）随机，周围随机生成方块 / 直线 / 折线装饰，
// 装饰色取当前主题色的浅色版本。一行唱完后整行上移淡出，与下一行并行。

import {
  BaseVisualizer,
  buildWordTokens,
  splitParens,
  seededRandom,
  cssColor,
  lightenHex,
  aiHash,
  aiWordTier,
  aiWordScale,
  buildAiColorRanges,
} from './vis-core.js';
import { clamp } from './shared-utils.js';

const FLY_MS = 760;
const OUT_MS = 1600;

// 装饰色来自 CSS 变量，getComputedStyle 很贵；缓存一小段时间，
// 节拍爆发时不再每次都取 4 个变量的计算值
let _decoColorCache = '';
let _decoColorAt = 0;
function decoThemeColor() {
  const now = performance.now();
  if (_decoColorCache && now - _decoColorAt < 800) return _decoColorCache;
  const root = document.documentElement;
  let out = '';
  for (const name of ['--theme-c1', '--theme-c2', '--theme-c3', '--blob-1']) {
    const c = cssColor(root, name, '');
    if (c) {
      out = lightenHex(c, 0.42);
      break;
    }
  }
  _decoColorCache = out || '#c9c4ff';
  _decoColorAt = now;
  return _decoColorCache;
}

export class ScatterVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._words = [];
    this._decos = [];
    // 中文字幕层：本行最后一个字出现后，交叉切换到下一句字幕
    this._capEl = null;
    this._capText = '';
    this._capNextText = '';
    this._capSwitched = false;
    this._capSwitchAt = 0;
    // 字号 / 字体 / 窗口尺寸变化时原地重排，保证字块间距自动适配
    this._builtSig = '';
    // AI 主题：词色 + 关键词层级（null 表示未启用）
    this.ai = null;
    this._sizeObserver = new MutationObserver(() => this._relayout());
    this._sizeObserver.observe(this.container, {
      attributes: true,
      attributeFilter: ['style'],
    });
  }

  // 影响字块实际宽度的因素，变化后需要重新量测排布
  _layoutSig() {
    const cs = getComputedStyle(this.container);
    return [
      cs.getPropertyValue('--lrc-size-factor').trim(),
      cs.fontFamily,
      this.container.clientWidth,
      this.container.clientHeight,
    ].join('|');
  }

  // 字号变化后按新字号重建当前行：不播飞入、不重复退场，只更新排布
  _relayout() {
    if (!this._raf || this.activeIdx < 0 || !this._stage) return;
    if (this._layoutSig() === this._builtSig) return;
    this._build({ instant: true });
  }

  destroy() {
    clearTimeout(this._capTimer);
    this._sizeObserver?.disconnect();
    this._fxRO?.disconnect();
    this._fxRO = null;
    super.destroy();
  }

  setLines(lines) {
    clearTimeout(this._capTimer);
    this._capSeq = (this._capSeq || 0) + 1;
    this.lines = lines || [];
    this.activeIdx = -1;
    this._words = [];
    this._decos = [];
    this._fx = null;
    this._fxCtx = null;
    this._fxParticles = [];
    this._stage = null;
    this._outgoing = [];
    this._capEl = null;
    this._capText = '';
    this._capNextText = '';
    this._capSwitched = false;
    this.container.innerHTML = '';
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._build();
  }

  setAiStyle(style) {
    const next =
      style && Array.isArray(style.wordColors) && style.wordColors.length
        ? { wordColors: style.wordColors }
        : null;
    const had = !!this.ai;
    this.ai = next;
    if (!!next === had) return;
    // 正在播放时原地重排当前行，让 AI 层级立即生效
    if (this._raf && this.activeIdx >= 0 && this._stage) {
      this._build({ instant: true });
    }
  }

  _build(opts = {}) {
    const instant = !!opts.instant;
    this._ensureFx();
    // 上一行转入待退场队列：继续驱动其字块飞行，全部落位后再整行上移淡出
    const prevStage = this._stage;
    if (instant) {
      // 字号变化触发的重排：当前行直接替换，不播放退场
      if (prevStage) prevStage.remove();
    } else if (prevStage && !prevStage.classList.contains('sc-out')) {
      this._outgoing = this._outgoing || [];
      this._outgoing.push({
        stage: prevStage,
        words: this._words,
        at: performance.now(),
        settledAt: 0,
      });
    }
    this._words = [];
    this._decos = [];
    this._stage = null;
    if (this.activeIdx < 0 || !this.lines[this.activeIdx]) return;

    const line = this.lines[this.activeIdx];
    const next =
      this.activeIdx + 1 < this.lines.length
        ? this.lines[this.activeIdx + 1].time
        : null;
    const { main } = splitParens(line.text);
    const tokens = buildWordTokens(
      { ...line, text: main },
      next,
      this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
    );

    const stage = document.createElement('div');
    stage.className = 'sc-stage';
    stage.style.setProperty('--sc-deco-c', decoThemeColor());
    this._stage = stage;
    this._setupCaption(line, tokens, instant);

    const n = tokens.length;
    const seed = (line.time || 1) + this.activeIdx * 0.013;
    // AI 主题：词色区间 + 关键词层级（与 riser / flow 口径一致）
    const ranges = this.ai ? buildAiColorRanges(main, this.ai.wordColors) : [];
    let cursor = 0;
    // 按歌词区实际宽度排布：歌词页左侧有封面占位时，可用宽度会变小
    const W = this.container.clientWidth || window.innerWidth || 1200;
    const H = this.container.clientHeight || window.innerHeight || 800;

    // 先建字块（含随机飞入参数）并插入 DOM，再按真实渲染宽度排布：
    // 这样字号 / 字体 / 整体缩放变化时间距都会自动适配，不会互相遮挡
    const items = [];
    for (let i = 0; i < n; i++) {
      const scale = 0.7 + seededRandom(seed, i * 7 + 2) * 0.44;
      const rot = (seededRandom(seed, i * 7 + 3) - 0.5) * 30;

      // AI 层级：命中词色 → 关键词放大，虚词收小
      const off = main.indexOf(tokens[i].text, cursor);
      if (off >= 0) cursor = off + tokens[i].text.length;
      const hit =
        off >= 0
          ? ranges.find((r) => off < r.end && off + tokens[i].text.length > r.start)
          : null;
      const tier = this.ai ? aiWordTier(tokens[i].text, !!hit) : "body";
      const aiScale = this.ai
        ? aiWordScale(tier, aiHash(`${this.activeIdx}:${i}:${tokens[i].text}`))
        : 1;

      // 随机从窗口外四条边之一飞入
      const side = Math.floor(seededRandom(seed, i * 7 + 4) * 4) % 4;
      let fx = 0;
      let fy = 0;
      if (side === 0) {
        fx = -W * 0.9;
        fy = (seededRandom(seed, i * 7 + 5) - 0.5) * H * 0.5;
      } else if (side === 1) {
        fx = W * 0.9;
        fy = (seededRandom(seed, i * 7 + 5) - 0.5) * H * 0.5;
      } else if (side === 2) {
        fx = (seededRandom(seed, i * 7 + 5) - 0.5) * W * 0.5;
        fy = -H * 0.9;
      } else {
        fx = (seededRandom(seed, i * 7 + 5) - 0.5) * W * 0.5;
        fy = H * 0.9;
      }

      const el = document.createElement('span');
      el.className = 'sc-word sc-waiting';
      if (tier === 'kw') el.classList.add('sc-w-kw');
      else if (tier === 'weak') el.classList.add('sc-w-weak');
      el.style.left = '50%';
      el.style.top = '50%';
      el.style.setProperty('--sc-scale', (scale * aiScale).toFixed(3));
      el.style.setProperty('--sc-fit', '1');
      const label = tokens[i].text.replace(/ /g, '\u00A0');
      const body = document.createElement('span');
      body.className = 'sc-body';
      body.textContent = label;
      if (hit) {
        body.style.color = hit.color;
        el.style.setProperty('--sc-kw-c', hit.color);
      }
      el.appendChild(body);
      el.style.transform = `translate(-50%,-50%) translate(${fx.toFixed(0)}px,${fy.toFixed(0)}px) rotate(${rot.toFixed(1)}deg)`;
      el.style.opacity = '0';
      el.addEventListener('click', () => {
        if (this.opts.onSeek) this.opts.onSeek(line.time);
      });
      stage.appendChild(el);
      items.push({
        el,
        fx,
        fy,
        rot,
        ph: seededRandom(seed, i * 7 + 6) * Math.PI * 2,
      });
    }
    this.container.appendChild(stage);

    // 量测自然宽度：--sc-fit 固定为 1 时 offsetWidth 即当前字号下的实际宽度
    const widthsRaw = items.map((it) => Math.max(6, it.el.offsetWidth));
    const sampleFont = items.length
      ? parseFloat(getComputedStyle(items[0].el).fontSize) || W * 0.034
      : W * 0.034;
    // 词块间距按字号放大；优先保证字块大小不被压缩：
    // 每行放不下时减少每行字数、增加行数，而不是整体缩小字号
    const gapRaw = sampleFont * 0.8;
    const avail = W * 0.88;
    let perRow = 14;
    let rows = Math.max(1, Math.ceil(n / perRow));
    while (perRow > 4) {
      rows = Math.ceil(n / perRow);
      let widest = 0;
      for (let r = 0; r < rows; r++) {
        const from = r * perRow;
        const to = Math.min(n, from + perRow);
        let sum = gapRaw * Math.max(0, to - from - 1);
        for (let i = from; i < to; i++) sum += widthsRaw[i];
        if (sum > widest) widest = sum;
      }
      if (widest <= avail) break;
      perRow -= 1;
    }
    // 行数确定后重新均分，避免最后一行只剩一两个字
    rows = Math.max(1, Math.ceil(n / perRow));
    perRow = Math.ceil(n / rows);
    // 行数增多时收紧行距，避免超出歌词区
    const rowStep = rows > 2 ? Math.min(13, 56 / (rows - 1)) : 17;

    // 每行容量；超出时整行统一缩小字号
    const rowRanges = [];
    for (let r = 0; r < rows; r++) {
      const from = r * perRow;
      const to = Math.min(n, from + perRow);
      if (to <= from) continue;
      let sum = gapRaw * Math.max(0, to - from - 1);
      for (let i = from; i < to; i++) sum += widthsRaw[i];
      rowRanges.push({ r, from, to, fit: Math.min(1, avail / Math.max(1, sum)) });
    }
    const fit = rowRanges.reduce((m, rr) => Math.min(m, rr.fit), 1);

    rowRanges.forEach(({ r, from, to }) => {
      const count = to - from;
      let sum = gapRaw * Math.max(0, count - 1);
      for (let i = from; i < to; i++) sum += widthsRaw[i];
      sum *= fit;
      const startPx = W / 2 - Math.min(sum, avail) / 2;
      const rowCenter = 50 + (r - (rows - 1) / 2) * rowStep;
      let cum = 0;

      for (let i = from; i < to; i++) {
        const widthPx = widthsRaw[i] * fit;
        const cx = startPx + cum + widthPx / 2;
        const x = clamp((cx / W) * 100, 4, 96);
        cum += widthPx + gapRaw * fit;

        const y = rowCenter + (seededRandom(seed, i * 7 + 1) - 0.5) * 6;
        const it = items[i];
        it.el.style.left = x.toFixed(2) + '%';
        it.el.style.top = y.toFixed(2) + '%';
        it.el.style.setProperty('--sc-fit', fit.toFixed(3));

        this._words.push({
          el: it.el,
          w: tokens[i],
          fx: it.fx,
          fy: it.fy,
          rot: it.rot,
          ph: it.ph,
          state: 'waiting',
        });

        // 装饰贴在该字块外侧，避免压在字上
        const halfPct = (widthPx / 2 / W) * 100;
        const decoCount = seededRandom(seed, i * 7 + 7) < 0.4 ? 2 : 1;
        for (let d = 0; d < decoCount; d++) {
          if (seededRandom(seed, i * 17 + d * 3 + 11) < 0.2) continue;
          this._addDeco(stage, x, y, halfPct, tokens[i].start, seed, i * 17 + d * 3);
        }
      }
    });

    this._builtSig = this._layoutSig();
  }

  _addDeco(stage, x, y, halfPct, startAt, seed, salt) {
    const side = seededRandom(seed, salt + 20) < 0.5 ? -1 : 1;
    const spread = 4 + seededRandom(seed, salt + 21) * 12;
    const px = clamp(x + side * (halfPct + spread), 3, 97);
    const py = clamp(y + (seededRandom(seed, salt + 22) - 0.5) * 24, 8, 92);
    const kind = Math.floor(seededRandom(seed, salt + 23) * 4) % 4;
    const rot = (seededRandom(seed, salt + 24) - 0.5) * 70;
    const base = 0.22 + seededRandom(seed, salt + 25) * 0.3;
    const NS = 'http://www.w3.org/2000/svg';
    let el;

    if (kind === 0) {
      // 柔和光斑
      el = document.createElement('span');
      el.className = 'sc-deco sc-glow';
      const s = 26 + seededRandom(seed, salt + 27) * 42;
      el.style.width = s.toFixed(1) + 'px';
      el.style.height = s.toFixed(1) + 'px';
    } else if (kind === 1) {
      // 十字星芒
      el = document.createElement('span');
      el.className = 'sc-deco sc-star';
      const len = 26 + seededRandom(seed, salt + 28) * 34;
      el.style.setProperty('--star-len', len.toFixed(1) + 'px');
    } else if (kind === 2) {
      // 细弧线 + 端点圆点
      el = document.createElementNS(NS, 'svg');
      el.setAttribute('class', 'sc-deco sc-arc');
      const w = 80 + seededRandom(seed, salt + 29) * 50;
      const h = 48 + seededRandom(seed, salt + 30) * 30;
      el.setAttribute('width', w.toFixed(0));
      el.setAttribute('height', h.toFixed(0));
      const path = document.createElementNS(NS, 'path');
      path.setAttribute(
        'd',
        `M 6 ${(h - 8).toFixed(1)} Q ${(w * 0.42).toFixed(1)} ${(4 + seededRandom(seed, salt + 31) * 14).toFixed(1)} ${(w - 6).toFixed(1)} ${(h - 12).toFixed(1)}`,
      );
      el.appendChild(path);
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', (w - 6).toFixed(1));
      dot.setAttribute('cy', (h - 12).toFixed(1));
      dot.setAttribute('r', '2.4');
      dot.setAttribute('class', 'sc-arc-dot');
      el.appendChild(dot);
    } else {
      // 点阵
      el = document.createElementNS(NS, 'svg');
      el.setAttribute('class', 'sc-deco sc-dots');
      const nDots = 3 + Math.floor(seededRandom(seed, salt + 32) * 3);
      const gap = 10 + seededRandom(seed, salt + 33) * 8;
      el.setAttribute('width', ((nDots + 1) * gap).toFixed(0));
      el.setAttribute('height', (gap * 2).toFixed(0));
      for (let k = 0; k < nDots; k++) {
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', ((k + 1) * gap).toFixed(1));
        c.setAttribute('cy', (gap + Math.sin(k * 1.2) * gap * 0.35).toFixed(1));
        c.setAttribute('r', (1.4 + seededRandom(seed, salt + 40 + k) * 1.2).toFixed(1));
        el.appendChild(c);
      }
    }

    el.style.left = px.toFixed(2) + '%';
    el.style.top = py.toFixed(2) + '%';
    el.style.opacity = '0';
    el.style.transform = `translate(-50%,-50%) rotate(${rot.toFixed(1)}deg) scale(0.7)`;
    stage.appendChild(el);
    this._decos.push({
      el,
      start: startAt,
      base,
      rot,
      ph: seededRandom(seed, salt + 28) * Math.PI * 2,
    });
  }

  _ensureFx() {
    if (this._fx && this.container.contains(this._fx)) return this._fx;
    const cv = document.createElement('canvas');
    cv.className = 'sc-fx';
    this.container.appendChild(cv);
    this._fx = cv;
    this._fxCtx = cv.getContext('2d');
    this._fxW = 0;
    this._fxH = 0;
    this._fxParticles = this._fxParticles || [];
    this._fxDirty = true;
    // 尺寸变化由 ResizeObserver 通知，绘制帧内不再读 clientWidth（避免每帧强制布局）
    if (typeof ResizeObserver !== 'undefined') {
      if (!this._fxRO) {
        this._fxRO = new ResizeObserver(() => {
          this._fxW = 0;
          this._fxDirty = true;
        });
      }
      // 换歌后画布会重建，重新观察新画布
      this._fxRO.disconnect();
      this._fxRO.observe(cv);
    }
    return cv;
  }

  _resizeFx() {
    if (!this._fx || !this._fxCtx) return;
    const w = this.container.clientWidth || 0;
    const h = this.container.clientHeight || 0;
    if (!w || !h) return;
    // 壁纸窗是整屏透明窗口，DPR 压到 1 可显著降低全屏画布的填充/合成开销
    const isWall = document.body.classList.contains('pv-wall-mode');
    const dpr = Math.min(isWall ? 1 : 2, window.devicePixelRatio || 1);
    if (this._fxW === w && this._fxH === h && this._fx.width === Math.round(w * dpr)) return;
    this._fxW = w;
    this._fxH = h;
    this._fx.width = Math.round(w * dpr);
    this._fx.height = Math.round(h * dpr);
    this._fx.style.width = w + 'px';
    this._fx.style.height = h + 'px';
    this._fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** 从字块中心向外迸发的节拍粒子 */
  _burstFromWord(it) {
    if (this._fxW === 0) this._resizeFx();
    if (!this._fxCtx || !this._fxW) return;
    const cr = this.container.getBoundingClientRect();
    const wr = it.el.getBoundingClientRect();
    const cx = wr.left - cr.left + wr.width / 2;
    const cy = wr.top - cr.top + wr.height / 2;
    const color = decoThemeColor();
    this._fxColor = color;
    const count = 16 + Math.floor(Math.random() * 12);
    for (let k = 0; k < count; k++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 90 + Math.random() * 300;
      this._fxParticles.push({
        x: cx + Math.cos(a) * 6,
        y: cy + Math.sin(a) * 4,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp * 0.72,
        age: 0,
        ttl: 0.5 + Math.random() * 0.5,
        size: 1.2 + Math.random() * 2.2,
        white: Math.random() < 0.35,
      });
    }
    if (this._fxParticles.length > 700) {
      this._fxParticles.splice(0, this._fxParticles.length - 700);
    }
    this._fxDirty = true;
  }

  _updateFx(ts, dt) {
    if (!this._fxCtx) return;

    // 低频突增 → 节拍
    if (this._words.length) {
      const lv = this.opts.getLevels ? this.opts.getLevels() : null;
      const bass = lv && typeof lv.bass === 'number' ? lv.bass : 0;
      this._bassAvg = (this._bassAvg || 0) * 0.9 + bass * 0.1;
      if (
        bass > 0.1 &&
        bass > this._bassAvg * 1.32 + 0.02 &&
        ts - (this._lastBeat || 0) > 150
      ) {
        this._lastBeat = ts;
        const active = this._words.filter((it) => it.state === 'active');
        const pool = active.length
          ? active
          : this._words.filter((it) => it.state === 'passed').slice(-2);
        const picks = pool
          .map((it) => ({ it, r: Math.random() }))
          .sort((a, b) => a.r - b.r)
          .slice(0, 2);
        for (const p of picks) this._burstFromWord(p.it);
      }
    }

    const particles = this._fxParticles;
    if (this._fxW === 0) this._resizeFx();
    if (!this._fxW || !this._fxH) return;

    // 没有粒子时只需要把画布清空一次，避免每帧对整屏做 clearRect
    if (!particles.length) {
      if (this._fxDirty) {
        this._fxCtx.clearRect(0, 0, this._fxW, this._fxH);
        this._fxDirty = false;
      }
      return;
    }

    const ctx = this._fxCtx;
    ctx.clearRect(0, 0, this._fxW, this._fxH);
    this._fxDirty = true;

    // 按「颜色 × 4 个透明度档位」分桶，合并成少量路径一次填充，
    // 避免每个粒子单独设置 fillStyle/globalAlpha 并各画一次
    const buckets =
      this._fxBuckets ||
      (this._fxBuckets = [
        [[], [], [], []],
        [[], [], [], []],
      ]);
    const white = buckets[0];
    const tinted = buckets[1];
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.age += dt;
      if (p.age >= p.ttl) {
        particles.splice(i, 1);
        continue;
      }
      const drag = 1 - 1.7 * dt;
      p.vx *= drag;
      p.vy = p.vy * drag + 70 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const k = 1 - p.age / p.ttl;
      const a = k * k;
      const bi = a >= 0.75 ? 3 : a >= 0.5 ? 2 : a >= 0.25 ? 1 : 0;
      const r = p.size * (0.5 + k * 0.8);
      const arr = (p.white ? white : tinted)[bi];
      arr.push(p.x, p.y, r);
    }

    ctx.globalCompositeOperation = 'lighter';
    this._drawFxBuckets(ctx, white, '#ffffff');
    this._drawFxBuckets(ctx, tinted, this._fxColor || '#c9c4ff');
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  _drawFxBuckets(ctx, buckets, color) {
    for (let b = 0; b < 4; b++) {
      const arr = buckets[b];
      if (!arr.length) continue;
      ctx.globalAlpha = ((b + 0.5) / 4) * 0.9;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i += 3) {
        const x = arr[i];
        const y = arr[i + 1];
        const r = arr[i + 2];
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
      arr.length = 0;
    }
  }

  _captionText(line) {
    if (!line) return '';
    // 括号中文字幕，以及 withVisTrans 并入括号的歌词翻译
    return splitParens(line.text).sub || '';
  }

  _makeCaptionEl(text) {
    const el = document.createElement('div');
    el.className = 'sc-caption';
    el._capText = text || '';
    el.textContent = text || '';
    return el;
  }

  // 只维护一个字幕元素：淡出 → 换文本 → 淡入，避免出现两行字幕。
  // 使用可取消的 class + 定时器，避免 Web Animations 的 forwards 填充或旧回调
  // 在快速切句后把字幕留在 opacity:0，或覆盖成上一句文本。
  _fadeCaptionTo(text, dur = 320) {
    const el = this._capEl;
    if (!el) return;
    const seq = (this._capSeq || 0) + 1;
    this._capSeq = seq;
    clearTimeout(this._capTimer);
    this._capText = text;
    if (el._capText === text && el.textContent === text && el.classList.contains('sc-cap-on')) return;
    el._capText = text;
    el.style.transitionDuration = `${dur}ms`;
    el.classList.remove('sc-cap-on');
    el.classList.add('sc-cap-off');
    this._capTimer = setTimeout(() => {
      if (seq !== this._capSeq || this._capEl !== el || !el.isConnected) return;
      el.textContent = text;
      el.classList.remove('sc-cap-off');
      // 空字幕保持隐藏；有中文/翻译时自动淡入。
      if (text) el.classList.add('sc-cap-on');
      else el.classList.remove('sc-cap-on');
    }, dur);
  }

  // 本行字幕：在最后一个字出现时切换到下一句字幕
  _setupCaption(line, tokens, keepSwitch = false) {
    const curText = this._captionText(line);
    const nextLine = this.lines[this.activeIdx + 1] || null;
    this._capNextText = this._captionText(nextLine);

    if (!this._capEl) {
      this._capEl = this._makeCaptionEl(curText);
      this._capText = curText;
      this.container.appendChild(this._capEl);
      requestAnimationFrame(() => {
        if (this._capEl) this._capEl.classList.add('sc-cap-on');
      });
    } else if (!keepSwitch && this._capText !== curText) {
      // 上一句字幕没来得及切换（行特别短），直接淡出换到本句
      this._fadeCaptionTo(curText, 260);
    }

    // 字号变化触发的重排沿用原字幕进度，避免字幕来回跳
    if (keepSwitch) return;
    this._capSwitchAt = tokens.length
      ? tokens[tokens.length - 1].start
      : line.time + 2200;
    this._capSwitched = false;
  }

  _updateWord(it, posMs, t) {
    const p = clamp((posMs - it.w.start) / FLY_MS, 0, 1);
    // 还没唱到：位置与透明度都停在初始值，不必每帧重写；
    // 仅在从其他状态回退（拖动进度条）时复位一次
    if (p <= 0) {
      if (it.state !== 'waiting') {
        it.el.classList.remove('sc-active', 'sc-passed');
        it.el.classList.add('sc-waiting');
        it.state = 'waiting';
        it._op = '0.000';
        it.el.style.opacity = '0';
        it.el.style.transform = `translate(-50%,-50%) translate(${it.fx.toFixed(0)}px,${it.fy.toFixed(0)}px) rotate(${it.rot.toFixed(1)}deg)`;
      }
      return;
    }
    const e = 1 - Math.pow(1 - p, 3);
    const settled = p >= 1;
    // 落位后漂浮振幅渐入，避免到位瞬间被"吸"一下
    const ramp = settled ? clamp((posMs - it.w.start - FLY_MS) / 650, 0, 1) : 0;
    const dx = Math.sin(t * 1.1 + it.ph) * 5 * ramp;
    const dy = Math.cos(t * 0.85 + it.ph) * 6 * ramp;
    const wob = Math.sin(t * 1.6 + it.ph) * 0.8 * ramp;
    const x = it.fx * (1 - e) + dx;
    const y = it.fy * (1 - e) + dy;
    it.el.style.transform = `translate(-50%,-50%) translate(${x.toFixed(2)}px,${y.toFixed(2)}px) rotate(${(it.rot + wob).toFixed(2)}deg)`;
    const op = e.toFixed(3);
    if (op !== it._op) {
      it.el.style.opacity = op;
      it._op = op;
    }

    const state = posMs <= it.w.end ? 'active' : 'passed';
    if (state !== it.state) {
      it.el.classList.remove('sc-waiting', 'sc-active', 'sc-passed');
      it.el.classList.add(`sc-${state}`);
      it.state = state;
    }
  }

  _tick(ts) {
    const dt = clamp((ts - (this._lastTs || ts)) / 1000, 0, 0.05);
    this._lastTs = ts;
    const posMs = this._getPosMs();
    const t = ts / 1000;

    for (const it of this._words) this._updateWord(it, posMs, t);

    // 本行最后一个字出现后：字幕渐隐并显示下一句字幕
    if (!this._capSwitched && posMs >= this._capSwitchAt) {
      this._capSwitched = true;
      if (this._capNextText !== this._capText) {
        this._fadeCaptionTo(this._capNextText, 350);
      }
    }

    // 旧行字块继续飞行；全部落位并停留片刻后再整行上移淡出
    if (this._outgoing && this._outgoing.length) {
      const nowWall = performance.now();
      for (let i = this._outgoing.length - 1; i >= 0; i--) {
        const o = this._outgoing[i];
        let allSettled = true;
        for (const it of o.words) {
          this._updateWord(it, posMs, t);
          if (posMs - it.w.start < FLY_MS) allSettled = false;
        }
        if (allSettled && !o.settledAt) o.settledAt = nowWall;
        const held = o.settledAt && nowWall - o.settledAt >= 260;
        if (held || nowWall - o.at > 2200) {
          o.stage.classList.add('sc-out');
          setTimeout(() => o.stage.remove(), OUT_MS + 60);
          this._outgoing.splice(i, 1);
        }
      }
    }

    for (const d of this._decos) {
      const p = clamp((posMs - d.start) / FLY_MS, 0, 1);
      const e = 1 - Math.pow(1 - p, 3);
      const dy = p >= 1 ? Math.sin(t * 0.7 + d.ph) * 3 : 0;
      const spin = p >= 1 ? Math.sin(t * 0.32 + d.ph) * 4 : 0;
      const sc = (0.7 + 0.3 * e).toFixed(3);
      // 透明度只在变化时写；落位后 transform 仍带缓慢悬浮，需继续更新
      const op = (e * d.base).toFixed(3);
      if (op !== d._op) {
        d.el.style.opacity = op;
        d._op = op;
      }
      d.el.style.transform = `translate(-50%,-50%) translate(0,${dy.toFixed(2)}px) rotate(${(d.rot + spin).toFixed(1)}deg) scale(${sc})`;
    }

    this._updateFx(ts, dt);
    this._raf = requestAnimationFrame(this._tick);
  }
}

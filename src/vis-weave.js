// vis-weave.js — Weave 舞线（Canvas 渲染）
// 每句歌词首尾相接成一条 90° 折线（像“跳舞的线”），镜头转到当前句时水平居中。
// 之前是 DOM + 大 transform 世界：上百个文字层、旋转父层、大范围 text-shadow，
// 每帧还要做样式剔除，合成开销很大。现在改成单张 Canvas 每帧重绘：
// 只有一块画布、没有合成层和样式重算，几百句歌词也能稳定流畅。

import {
  BaseVisualizer,
  buildWordTokens,
  splitParens,
  aiHash,
  aiWordTier,
  aiWordScale,
  aiWordDy,
  buildAiColorRanges,
} from './vis-core.js';

const WINDOW = 5; // 当前句前后各绘制多少句
const DPR_MAX = 2;

export class WeaveVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this.ai = null;
    this._aiKey = '';
    this._palette = null;
    this._rows = [];
    this._segs = [];
    this._ptArr = [];
    this._cam = { x: 0, y: 0, a: 0, k: 1 };
    this._target = { x: 0, y: 0, a: 0, k: 1 };
    this._camReady = false;
    this._dirty = true;
    this._lastPosMs = -1;
    this._cv = null;
    this._ctx = null;
    this._rectEl = null;
    this._rectStr = '';
    this._cw = 0;
    this._ch = 0;
    this._dpr = 1;
    this._fs = 30;
    this._subFs = 17;
    this._gap = 6;
    this._font = '';
    this._fontKw = '';
    this._fontWeak = '';
    this._subFont = '';
    this._ro = new ResizeObserver(() => {
      clearTimeout(this._roT);
      this._roT = setTimeout(() => this._resize(), 120);
    });
    this._ro.observe(container);
  }

  start() {
    if (!this._cw) this._resize();
    super.start();
  }

  destroy() {
    clearTimeout(this._roT);
    this._ro?.disconnect();
    super.destroy();
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this.container.innerHTML = '';

    const cv = document.createElement('canvas');
    cv.className = 'wv-canvas';
    // 隐形盒子：只给 AI 装饰等外部逻辑取“当前句屏幕位置”，不参与绘制
    const rect = document.createElement('div');
    rect.className = 'wv-line is-current wv-rect';
    this.container.appendChild(cv);
    this.container.appendChild(rect);

    this._cv = cv;
    this._ctx = cv.getContext('2d');
    this._rectEl = rect;
    this._rectStr = '';
    this._camReady = false;
    this._dirty = true;
    this._lastPosMs = -1;
    cv.addEventListener('click', (e) => this._onClick(e));

    this._buildRows();
    this._resize();
  }

  // 封面提取色（换歌时由 renderer 传入），用于句子上的淡色矩形
  setPalette(colors) {
    const list = Array.isArray(colors)
      ? colors.filter((c) => c && typeof c.r === 'number')
      : [];
    this._palette = list.length ? list : null;
    this._rows.forEach((row, i) => {
      row.barColor = this._barColor(i);
    });
    this._dirty = true;
  }

  setAiStyle(style) {
    const next =
      style && Array.isArray(style.wordColors) && style.wordColors.length
        ? { wordColors: style.wordColors }
        : null;
    const key = next ? JSON.stringify(next.wordColors) : '';
    if (key === this._aiKey) return;
    this._aiKey = key;
    this.ai = next;
    if (!this.lines.length) return;
    const idx = this.activeIdx;
    this.setLines(this.lines);
    if (idx >= 0) this.highlightLine(idx);
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    const instant = this.activeIdx < 0 || !this._camReady;
    this.activeIdx = idx;
    this._rows.forEach((row, i) => {
      row.alphaTarget = i === idx ? 1 : i < idx ? 0.42 : 0.24;
      if (instant) row.alpha = row.alphaTarget;
    });
    this._updateTarget();
    if (instant) this._snapCamera();
    this._updateRectEl(true);
  }

  // ================= 数据准备 =================
  _buildRows() {
    this._rows = this.lines.map((line, idx) => {
      const next = idx + 1 < this.lines.length ? this.lines[idx + 1].time : null;
      const { main, sub } = splitParens(line.text);
      const tokens = buildWordTokens(
        { ...line, text: main },
        next,
        this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
      );

      // AI 主题：词色区间 + 每字层级（口径与 flow / riser 一致）
      const ranges = this.ai ? buildAiColorRanges(main, this.ai.wordColors) : [];
      let cursor = 0;
      const words = tokens.map((w, i) => {
        const off = main.indexOf(w.text, cursor);
        if (off >= 0) cursor = off + w.text.length;
        const hit =
          off >= 0
            ? ranges.find((r) => off < r.end && off + w.text.length > r.start)
            : null;
        const tier = this.ai ? aiWordTier(w.text, !!hit) : 'body';
        const seed = aiHash(`${idx}:${i}:${w.text}`);
        return {
          draw: w.text.replace(/ /g, '\u00A0'),
          start: w.start,
          end: w.end,
          color: hit ? hit.color : null,
          tier,
          scale: this.ai ? 1 + (aiWordScale(tier, seed) - 1) * 0.5 : 1,
          dyRatio: this.ai ? aiWordDy(tier, seed) : 0,
          w: 0,
        };
      });

      // 随机挑一部分句子，在歌词上叠一块淡色矩形：高度占歌词高度的 50%~70%，
      // 随机贴上半区或下半区（与文字部分重叠），宽度随词级时间生长
      const barSeed = aiHash(`wvbar:${idx}:${main}`);
      return {
        hasBar: words.length > 0 && barSeed < 0.5,
        barH: 0.5 + aiHash(`wvbar-h:${idx}:${main}`) * 0.2,
        barTop: aiHash(`wvbar-b:${idx}:${main}`) < 0.5,
        barColor: this._barColor(idx),
        words,
        sub: sub || '',
        w: 0,
        span: words.length
          ? { start: words[0].start, end: words[words.length - 1].end }
          : null,
        alpha: 0.24,
        alphaTarget: 0.24,
      };
    });
  }

  // 从封面提取色里按句子挑一个，与白色混合成淡色，半透明避免压住白字
  _barColor(idx) {
    const pal = this._palette;
    if (!pal || !pal.length) return 'rgba(255, 255, 255, 0.13)';
    const c = pal[Math.floor(aiHash(`wvbar-c:${idx}`) * pal.length) % pal.length];
    const mix = 0.55;
    const r = Math.round(c.r + (255 - c.r) * mix);
    const g = Math.round(c.g + (255 - c.g) * mix);
    const b = Math.round(c.b + (255 - c.b) * mix);
    return `rgba(${r}, ${g}, ${b}, 0.42)`;
  }

  // ================= 尺寸 / 布局 =================
  _resize() {
    const cv = this._cv;
    if (!cv) return;
    // 容器偶尔还没有内容高度时，退回到父级（#lyric-scroll）的尺寸
    const w = this.container.clientWidth || this.container.parentElement?.clientWidth || 0;
    const h = this.container.clientHeight || this.container.parentElement?.clientHeight || 0;
    if (!w || !h) return;
    const dpr = Math.min(DPR_MAX, window.devicePixelRatio || 1);
    this._cw = w;
    this._ch = h;
    this._dpr = dpr;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);

    const cs = getComputedStyle(this.container);
    const factor = parseFloat(cs.getPropertyValue('--lrc-size-factor')) || 1;
    const base = Math.max(20, Math.min(40, w * 0.027));
    this._fs = base * factor;
    this._subFs = this._fs * 0.56;
    // 词块之间的呼吸间距，避免一句里所有词挤成一团
    this._gap = this._fs * 0.2;
    const family = cs.fontFamily || 'system-ui, sans-serif';
    const px = this._fs.toFixed(1);
    this._font = `700 ${px}px ${family}`;
    this._fontKw = `800 ${px}px ${family}`;
    this._fontWeak = `600 ${px}px ${family}`;
    this._subFont = `500 ${this._subFs.toFixed(1)}px ${family}`;
    this._relayout();
  }

  // 量宽度 + 排世界坐标折线（只在这里做，播放时不再触发布局）
  _relayout() {
    const ctx = this._ctx;
    if (!ctx || !this._cw || !this._rows.length) return;
    const fs = this._fs;
    const wordGap = this._gap;

    for (const row of this._rows) {
      let total = 0;
      for (const t of row.words) {
        ctx.font =
          t.tier === 'kw'
            ? this._fontKw
            : t.tier === 'weak'
              ? this._fontWeak
              : this._font;
        t.w = ctx.measureText(t.draw).width;
        total += t.w + wordGap;
      }
      row.w = Math.max(0, total - (row.words.length ? wordGap : 0));
    }

    const gap = fs * 0.08;
    let x = 0;
    let y = 0;
    let heading = 0;
    const segs = [];
    const starts = [];
    const dirs = [];
    const norms = [];
    const lens = [];
    for (let i = 0; i < this._rows.length; i++) {
      const w = Math.max(30, this._rows[i].w);
      const ang = heading;
      const rad = (ang * Math.PI) / 180;
      const dx = Math.cos(rad);
      const dy = Math.sin(rad);
      const len = w + gap;
      const cx = x + (dx * len) / 2;
      const cy = y + (dy * len) / 2;
      segs.push({ cx, cy, ang, w, len });
      starts.push([x, y]);
      dirs.push([dx, dy]);
      lens.push(len);
      // 法线方向（屏幕 y 向下）：轨迹线压到文字下沿
      norms.push([-dy * fs * 0.6, dx * fs * 0.6]);
      x += dx * len;
      y += dy * len;
      heading += i % 2 === 0 ? 90 : -90;
    }
    this._segs = segs;

    // 拐角取前后两条偏移线的交点，整条轨迹是连续的 90° 折角
    const pts = [[starts[0][0] + norms[0][0], starts[0][1] + norms[0][1]]];
    for (let i = 0; i + 1 < starts.length; i++) {
      const j = starts[i + 1];
      pts.push([
        j[0] + norms[i][0] + norms[i + 1][0],
        j[1] + norms[i][1] + norms[i + 1][1],
      ]);
    }
    const lastI = starts.length - 1;
    pts.push([
      starts[lastI][0] + dirs[lastI][0] * lens[lastI] + norms[lastI][0],
      starts[lastI][1] + dirs[lastI][1] * lens[lastI] + norms[lastI][1],
    ]);
    this._ptArr = pts;

    this._updateTarget();
    if (!this._camReady) this._snapCamera();
    this._dirty = true;
    this._updateRectEl(true);
  }

  _updateTarget() {
    const seg = this._segs[this.activeIdx];
    if (!seg) {
      this._target = { x: 0, y: 0, a: 0, k: 1 };
      return;
    }
    // 整句比可视区还宽时把画面等比缩小，保证当前句完整落在屏幕内
    const avail = (this._cw || 0) * 0.88;
    const k = avail > 0 && seg.w > avail ? avail / seg.w : 1;
    this._target = { x: seg.cx, y: seg.cy, a: seg.ang, k };
  }

  _snapCamera() {
    this._cam = { ...this._target };
    this._camReady = true;
    this._dirty = true;
  }

  // ================= 每帧绘制 =================
  _tick(ts) {
    const posMs = this._getPosMs();
    const dt = this._lastTs
      ? Math.min(0.05, Math.max(0.008, (ts - this._lastTs) / 1000))
      : 0.016;
    this._lastTs = ts;

    // 镜头平滑转向当前句（指数收敛，无回弹）
    let moved = false;
    if (this._camReady) {
      const k = 1 - Math.exp(-dt * 3.8);
      const c = this._cam;
      const t = this._target;
      c.x += (t.x - c.x) * k;
      c.y += (t.y - c.y) * k;
      c.a += (t.a - c.a) * k;
      c.k += (t.k - c.k) * k;
      if (
        Math.abs(t.x - c.x) < 0.05 &&
        Math.abs(t.y - c.y) < 0.05 &&
        Math.abs(t.a - c.a) < 0.01 &&
        Math.abs(t.k - c.k) < 0.001
      ) {
        c.x = t.x;
        c.y = t.y;
        c.a = t.a;
        c.k = t.k;
      } else {
        moved = true;
      }
    }

    // 行透明度过渡（0.5s 左右）
    const ka = 1 - Math.exp(-dt * 7);
    let faded = false;
    for (const row of this._rows) {
      if (Math.abs(row.alpha - row.alphaTarget) > 0.002) {
        row.alpha += (row.alphaTarget - row.alpha) * ka;
        faded = true;
      } else {
        row.alpha = row.alphaTarget;
      }
    }

    // 暂停/静止时不重绘：画面没有变化就不烧 GPU
    const posChanged = posMs !== this._lastPosMs;
    this._lastPosMs = posMs;
    if (posChanged || moved || faded || this._dirty) {
      this._dirty = false;
      this._draw(posMs);
    }
    this._updateRectEl();
    this._raf = requestAnimationFrame(this._tick);
  }

  _draw(posMs) {
    const ctx = this._ctx;
    if (!ctx || !this._cw) return;
    const W = this._cw;
    const H = this._ch;
    const dpr = this._dpr;
    const c = this._cam;
    const k = c.k || 1;
    const aRad = (-c.a * Math.PI) / 180;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(aRad);
    ctx.scale(k, k);
    ctx.translate(-c.x, -c.y);

    const n = this._rows.length;
    const a = this.activeIdx < 0 ? 0 : this.activeIdx;
    const from = Math.max(0, a - WINDOW);
    const to = Math.min(n - 1, a + WINDOW);

    this._drawPath(ctx, from, to);

    for (let i = from; i <= to; i++) {
      const row = this._rows[i];
      const seg = this._segs[i];
      if (!row || !seg || row.alpha < 0.02) continue;
      ctx.save();
      ctx.translate(seg.cx, seg.cy);
      ctx.rotate((seg.ang * Math.PI) / 180);
      this._drawLine(ctx, row, i, posMs);
      ctx.restore();
    }

    ctx.restore();
  }

  _drawPath(ctx, from, to) {
    const pts = this._ptArr;
    if (!pts || pts.length < 2) return;
    const lastI = Math.min(to, this._rows.length - 1);
    ctx.beginPath();
    ctx.moveTo(pts[from][0], pts[from][1]);
    for (let i = from + 1; i <= lastI + 1; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  _drawLine(ctx, row, i, posMs) {
    const fs = this._fs;
    const alpha = row.alpha;
    const isCur = i === this.activeIdx;
    const left = -row.w / 2;

    // 淡色矩形：宽度跟着词级时间生长，唱完保持满格
    if (row.hasBar && row.span) {
      const span = row.span;
      let p = 0;
      if (span.end > span.start) p = (posMs - span.start) / (span.end - span.start);
      else if (posMs >= span.start) p = 1;
      p = p <= 0 ? 0 : p >= 1 ? 1 : p;
      if (p > 0) {
        const h = fs * 1.2 * row.barH;
        const top = row.barTop ? -fs * 0.6 : fs * 0.6 - h;
        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = row.barColor;
        ctx.beginPath();
        const w = row.w * p;
        const r = Math.min(6, h / 3, w / 2);
        if (ctx.roundRect) ctx.roundRect(left, top, Math.max(0.5, w), h, r);
        else ctx.rect(left, top, Math.max(0.5, w), h);
        ctx.fill();
      }
    }

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const gap = this._gap;
    // 词级时间「流动」：把播放位置插值成一条扫描线的像素位置，
    // 每个词按到扫描线的距离柔和点亮，光感连续从句首流到句尾，而不是逐个硬切
    let sweepX = left + row.w;
    if (row.span) {
      const span = row.span;
      if (posMs <= span.start) {
        sweepX = left;
      } else if (posMs < span.end) {
        let ax = left;
        for (const t of row.words) {
          const dur = Math.max(1, t.end - t.start);
          if (posMs < t.end) {
            const lp = Math.max(0, Math.min(1, (posMs - t.start) / dur));
            sweepX = ax + t.w * lp;
            break;
          }
          ax += t.w + gap;
        }
      }
    }
    const soft = Math.max(10, fs * 1.2);

    let x = left;
    let curFont = '';
    for (const t of row.words) {
      let a2 = 1;
      if (isCur) {
        const wx = x + t.w / 2;
        const e = Math.max(0, Math.min(1, 0.5 + (sweepX - wx) / soft));
        a2 = 0.32 + 0.68 * e;
      }
      if (t.tier === 'weak') a2 *= 0.85;
      a2 *= alpha;
      const f =
        t.tier === 'kw'
          ? this._fontKw
          : t.tier === 'weak'
            ? this._fontWeak
            : this._font;
      if (f !== curFont) {
        ctx.font = f;
        curFont = f;
      }
      const w = t.w;
      ctx.save();
      ctx.translate(x + w / 2, t.dyRatio * fs);
      if (t.scale !== 1) ctx.scale(t.scale, t.scale);
      ctx.globalAlpha = a2;
      ctx.fillStyle = t.color || '#fff';
      ctx.fillText(t.draw, -w / 2, 0);
      ctx.restore();
      x += w + gap;
    }

    // 中文翻译：跟在句子下方，方向随句子旋转
    if (row.sub) {
      ctx.font = this._subFont;
      ctx.globalAlpha = alpha * (isCur ? 0.78 : 0.58);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.fillText(row.sub, 0, fs * 0.6 + this._subFs * 1.6);
      ctx.textAlign = 'left';
    }
    ctx.globalAlpha = 1;
  }

  // 给 getActiveLyricRect 用的隐形盒子：跟随当前句的屏幕位置
  _updateRectEl(force) {
    const el = this._rectEl;
    if (!el) return;
    const seg = this._segs[this.activeIdx];
    if (!seg || !this._camReady) {
      if (this._rectStr !== 'hidden') {
        this._rectStr = 'hidden';
        el.style.visibility = 'hidden';
      }
      return;
    }
    const c = this._cam;
    const k = c.k || 1;
    const rad = (-c.a * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = seg.cx - c.x;
    const ry = seg.cy - c.y;
    const sx = (rx * cos - ry * sin) * k + this._cw / 2;
    const sy = (rx * sin + ry * cos) * k + this._ch / 2;
    const ang = seg.ang - c.a;
    const key = `${sx.toFixed(1)}|${sy.toFixed(1)}|${ang.toFixed(2)}|${k.toFixed(3)}|${seg.w.toFixed(1)}`;
    if (!force && key === this._rectStr) return;
    this._rectStr = key;
    el.style.visibility = 'visible';
    el.style.width = `${seg.w.toFixed(1)}px`;
    el.style.height = `${(this._fs * 1.2).toFixed(1)}px`;
    el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) rotate(${ang.toFixed(
      2,
    )}deg) scale(${k.toFixed(3)}) translate(-50%, -50%)`;
  }

  _onClick(e) {
    if (!this._cv || !this._cw) return;
    const rect = this._cv.getBoundingClientRect();
    const px = e.clientX - rect.left - this._cw / 2;
    const py = e.clientY - rect.top - this._ch / 2;
    const c = this._cam;
    const k = c.k || 1;
    const rad = (c.a * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const qx = px / k;
    const qy = py / k;
    // 屏幕 → 世界（镜头变换的逆）
    const wx = c.x + qx * cos - qy * sin;
    const wy = c.y + qx * sin + qy * cos;

    for (let i = 0; i < this._segs.length; i++) {
      const seg = this._segs[i];
      const ang = (seg.ang * Math.PI) / 180;
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      const lx = (wx - seg.cx) * dx + (wy - seg.cy) * dy;
      const ly = -(wx - seg.cx) * dy + (wy - seg.cy) * dx;
      if (Math.abs(lx) <= seg.len / 2 + 12 && Math.abs(ly) <= this._fs * 1.1) {
        if (this.opts.onSeek && this.lines[i]) this.opts.onSeek(this.lines[i].time);
        return;
      }
    }
  }
}

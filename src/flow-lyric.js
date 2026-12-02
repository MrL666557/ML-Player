// flow-lyric.js 流光歌词组件（主页歌词区 + 桌面悬浮窗共用）
// 弹簧滚动 + 行深度衰减（透明度/缩放/模糊）+ 逐字流光（双层 mask 扫过 + 发光包络）

import { splitParens } from './vis-core.js';
import { smoothstep } from './shared-utils.js';

const SCROLL_SPRING = { k: 142, c: 28, m: 0.82 }; // 滚动弹簧参数

class Spring {
  constructor(k, c, m) {
    this.k = k;
    this.c = c;
    this.m = m;
    this.x = 0;
    this.v = 0;
    this.target = 0;
  }
  step(dt) {
    const f = -this.k * (this.x - this.target) - this.c * this.v;
    this.v += (f / this.m) * dt;
    this.x += this.v * dt;
  }
  get settled() {
    return Math.abs(this.x - this.target) < 0.1 && Math.abs(this.v) < 0.1;
  }
  snap(v) {
    this.x = this.target = v;
    this.v = 0;
  }
}

// ===== AI 词级入场/循环/退场参数（与 pv-ai.js 的 lyric 配置对接） =====
// 位移用 em，随字号自适应；blur 只在这一行正在入场时写，稳定后清空。
const AI_IN = {
  fadeSoft: { dy: 0.26, dx: 0, blur: 4, scale: 0.985, dur: 520 },
  scaleUp: { dy: 0.14, dx: 0, blur: 5, scale: 0.82, dur: 560 },
  slideUp: { dy: 0.52, dx: 0, blur: 3, scale: 0.97, dur: 540 },
  slideLeft: { dy: 0.06, dx: 0.6, blur: 4, scale: 0.97, dur: 540 },
  blurIn: { dy: 0.22, dx: 0, blur: 14, scale: 1.03, dur: 640 },
};
const AI_OUT = {
  fadeSoft: { dy: 0.16, blur: 4, scale: 1, dur: 380 },
  scaleDown: { dy: 0, blur: 2, scale: 0.74, dur: 420 },
  slideDown: { dy: 0.55, blur: 3, scale: 1, dur: 420 },
  slideRight: { dx: 0.45, blur: 3, scale: 1, dur: 420 },
  blurOut: { dy: 0.16, blur: 16, scale: 1, dur: 480 },
};

// 和 pv-ai.js 的 springDur 一致：只把弹簧参数换算成时长，不做回弹
function aiSpringDur(spring, base) {
  const s = Math.max(60, Number(spring?.stiffness) || 220);
  const d = Math.max(5, Number(spring?.damping) || 20);
  const k = Math.sqrt(220 / s) * Math.pow(20 / d, 0.35);
  return Math.round(Math.min(1200, Math.max(220, base * k)));
}

// 无逐字时间戳时，把一行按字/词切成等距的伪时间戳，让词级入场仍然成立
function synthWords(text, start, end) {
  const raw = String(text || "");
  if (!raw.trim()) return null;
  const tokens = [];
  const re = /([A-Za-z0-9'’\-]+)|([\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af])|([^\sA-Za-z0-9'’\-\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const t = m[0];
    if (!t.trim()) continue;
    tokens.push(t);
  }
  if (tokens.length < 2) return null;
  const weights = tokens.map((t) =>
    /[A-Za-z0-9]/.test(t) ? Math.max(1, t.length * 0.45) : /^[^A-Za-z0-9\u3400-\u9fff]+$/.test(t) ? 0.45 : 1,
  );
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  // 只占行时长的前 72%，给发光包络和尾字留时间
  const span = Math.max(360, (end - start) * 0.72);
  let acc = 0;
  return tokens.map((t, i) => {
    const at = start + (acc / total) * span;
    acc += weights[i];
    return { t: Math.round(at), text: t };
  });
}

// AI 词色 → 字符区间。命中按“长词优先、区间不重叠”处理，
// 这样「月光」这类跨两个单字 span 的关键词也能整段染色。
function buildColorRanges(text, colors) {
  const src = String(text || "");
  const lower = src.toLowerCase();
  const ranges = [];
  for (const item of colors || []) {
    const word = String(item?.word || "");
    const color = item?.color;
    if (!word || !color) continue;
    const needle = word.toLowerCase();
    let from = 0;
    while (from <= lower.length - needle.length) {
      const idx = lower.indexOf(needle, from);
      if (idx < 0) break;
      const before = lower[idx - 1] || "";
      const after = lower[idx + needle.length] || "";
      const latin = /^[a-z0-9'’]/.test(needle);
      const boundaryOk =
        !latin || (!/[a-z0-9'’]/.test(before) && !/[a-z0-9'’]/.test(after));
      if (boundaryOk) {
        ranges.push({ start: idx, end: idx + needle.length, color, priority: needle.length });
      }
      from = idx + Math.max(1, needle.length);
    }
  }
  ranges.sort((a, b) => b.priority - a.priority || a.start - b.start);
  const picked = [];
  for (const r of ranges) {
    if (picked.some((p) => r.start < p.end && r.end > p.start)) continue;
    picked.push(r);
  }
  return picked;
}

// ===== AI 词级排版层级 =====
// 虚词/标点收小、关键词放大、其余实词按种子轻微浮动，并给极小的垂直错落。
// 只用 transform，不改字号，避免行内重排跳动。
const FL_STOPWORDS =
  /^(the|a|an|of|to|in|on|at|and|or|but|is|are|was|were|am|be|been|being|i|you|he|she|it|we|they|me|my|your|his|her|its|our|their|so|if|as|by|for|with|from|that|this|do|does|did|not|no|up|out|just|can|will|would)$/i;
const FL_PARTICLES = new Set(
  "的了着过地得之乎者也而及其与和就都也还很太最不没在是有个把被让给向从对为以于这那哪么吗呢吧啊呀哦嗯".split(""),
);
const FL_PUNCT = /^[\s，。！？、；：""''（）【】《》…—～·,.;:!?()[\]{}"'\-—~]+$/;

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function wordTier(text, isKw) {
  if (isKw) return "kw";
  const t = String(text || "").trim();
  if (!t || FL_PUNCT.test(t)) return "blank";
  if (FL_STOPWORDS.test(t)) return "weak";
  if (t.length === 1 && FL_PARTICLES.has(t)) return "weak";
  return "body";
}

function wordBaseScale(tier, seed) {
  if (tier === "kw") return 1.24 + seed * 0.1;
  if (tier === "weak") return 0.74 + seed * 0.06;
  if (tier === "blank") return 0.9;
  return 0.95 + seed * 0.13;
}

function wordBaseDy(tier, seed) {
  if (tier === "kw") return 0;
  const sgn = seed < 0.5 ? -1 : 1;
  return sgn * (0.012 + Math.abs(seed - 0.5) * 0.07);
}

// 行深度衰减表：d = 与活跃行的距离
function lineTone(d, passed) {
  if (d === 0) return { a: 1, s: 1, b: 0 };
  const s = Math.max(0.68, 0.72 * Math.pow(0.9, d - 1));
  if (passed) {
    return {
      a: Math.max(0.28, 0.52 - (d - 1) * 0.12),
      s,
      b: 1.1 + (d - 1) * 0.7,
    };
  }
  return {
    a: Math.max(0.36, 0.72 - (d - 1) * 0.18),
    s,
    b: d === 1 ? 0.7 : 1.8 + (d - 2) * 0.8,
  };
}

// 悬浮窗模式：只显示当前行 + 下一行预览
function floatTone(d, passed) {
  if (d === 0) return { a: 1, s: 1, b: 0 };
  if (!passed && d === 1) return { a: 0.45, s: 0.55, b: 0 };
  return { a: 0, s: 0.55, b: 0 };
}

export class FlowLyric {
  /**
   * @param {HTMLElement} track 行容器（组件直接往里面建行元素，并接管其 transform）
   * @param {object} opts
   *   getPositionMs: () => number   当前播放位置（毫秒）
   *   wordsForLine: (line) => [{t, text}] | null   词级时间戳（可选）
   *   onSeek: (ms) => void | null   点击行跳转（可选）
   *   mode: "page" | "float"
   */
  constructor(track, opts = {}) {
    this.track = track;
    this.opts = opts;
    this.mode = opts.mode || "page";
    this.lines = [];
    this.lineEls = [];
    this.activeIdx = -1;
    this.spring = new Spring(SCROLL_SPRING.k, SCROLL_SPRING.c, SCROLL_SPRING.m);
    this.playing = true;
    this.glow = true;
    this.blurFx = true;
    this._raf = null;
    this._lastTs = 0;
    this._tSec = 0;
    this._interlude = false;
    this.ai = null;
    this._aiSig = "";
    this._aiBlocks = [];
    this._tick = this._tick.bind(this);
    if (opts.onSeek) {
      this.track.addEventListener("click", (e) => {
        const el = e.target.closest(".fl-line");
        if (!el) return;
        const line = this.lines[Number(el.dataset.i)];
        if (line) opts.onSeek(line.time);
      });
    }
  }

  setEffects({ glow, blur }) {
    if (glow !== undefined) this.glow = glow;
    if (blur !== undefined) this.blurFx = blur;
    this.track.classList.toggle("fl-no-glow", !this.glow);
    this.track.classList.toggle("fl-no-blur", !this.blurFx);
    this._applyTones();
  }

  setPlaying(playing) {
    this.playing = playing;
  }

  /**
   * 套用 AI 歌词样式（来自 pv-ai 的 lyric / springSetting / wordBlocks）。
   * 传 null 恢复原生流光；样式变化时重建词 span（必要时合成伪词级时间戳）。
   * @param {{lyric:object, spring:object, blocks:Array, wordColors:Array}|null} style
   */
  setAiStyle(style) {
    const sig = style
      ? JSON.stringify([
          style.lyric,
          style.spring,
          style.wordColors || [],
          (style.blocks || []).map((b) => `${b.id}:${b.startTime}:${b.endTime}:${b.emotionHint}:${b.inAnim || ""}:${b.outAnim || ""}`),
        ])
      : "";
    if (sig === this._aiSig) return;
    this._aiSig = sig;
    this.ai = style || null;
    this.track.classList.toggle("fl-ai", !!style);
    this._aiBlocks = style && Array.isArray(style.blocks)
      ? style.blocks
          .filter((b) => b && Number.isFinite(b.startTime))
          .sort((a, b) => a.startTime - b.startTime)
      : [];
    // 清掉上一套样式残留的逐词内联动画
    for (const line of this.lines) {
      if (!line._words) continue;
      for (const w of line._words) {
        if (!w.el) continue;
        w.el.style.opacity = "";
        w.el.style.transform = "";
        w.el.style.filter = "";
        w.el.classList.remove("fl-w-kw", "fl-w-hi");
        w.el.style.removeProperty("--fl-kw-color");
        w.baseScale = 1;
        w.baseDy = 0;
        w.baseOp = undefined;
        w.fxKey = "";
        w._fxKey = "";
      }
    }
    this.refreshWords();
    this._applyTones();
    if (!style && this.opts.onWordFocus) this.opts.onWordFocus(null);
  }

  _blockFor(ms) {
    const list = this._aiBlocks;
    if (!list.length) return null;
    const sec = ms / 1000;
    for (const b of list) {
      if (sec >= b.startTime && sec <= b.endTime) return b;
      if (b.startTime > sec) break;
    }
    return null;
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._interlude = false;
    this.track.innerHTML = "";
    this.lineEls = [];
    if (!this.lines.length) {
      const p = document.createElement("p");
      p.className = "fl-line fl-empty";
      p.textContent = "暂无歌词 / 纯音乐，请欣赏";
      this.track.appendChild(p);
      return;
    }
    const frag = document.createDocumentFragment();
    this.lines.forEach((line, i) => {
      const el = this._buildLine(line, i);
      this.lineEls.push(el);
      frag.appendChild(el);
    });
    this.track.appendChild(frag);
    // 初始直接落位，不做弹簧动画
    this._applyTones();
    this.spring.snap(this._scrollTarget(this._findActive(this._pos())));
    this._applyTransform();
  }

  // 词级时间戳到达后重建词 span（歌词行先渲染、卡拉 OK 数据后到的场景）
  refreshWords() {
    if (!this.lines.length) return;
    this.lines.forEach((line, i) => this._buildWords(this.lineEls[i], line, i));
  }

  // 模式/字号等外部变化后重新应用行态并立即归位
  refresh() {
    this._applyTones();
    this.spring.snap(this._scrollTarget(this.activeIdx));
    this._applyTransform();
  }

  start() {
    if (!this._raf) {
      this._lastTs = 0;
      this._raf = requestAnimationFrame(this._tick);
    }
  }

  pause() {
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
  }

  destroy() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  _pos() {
    return this.opts.getPositionMs ? this.opts.getPositionMs() : 0;
  }

  _buildLine(line, i) {
    const el = document.createElement("p");
    el.className = "fl-line";
    el.dataset.i = i;
    // 括号内容拆成副行（中英文歌都可能出现和声/补充说明），副行不参与逐字
    const text = line.text || " ";
    const { main: mainText, sub } = splitParens(text);
    line._main = mainText || text;
    line._trans = sub;
    const main = document.createElement("span");
    main.className = "fl-main";
    el.appendChild(main);
    if (line._trans) {
      const tr = document.createElement("span");
      tr.className = "fl-trans";
      tr.textContent = line._trans;
      el.appendChild(tr);
    }
    this._buildWords(el, line, i);
    return el;
  }

  _buildWords(el, line, i) {
    const main = el.querySelector(".fl-main");
    if (!main) return;
    main.innerHTML = "";
    line._words = [];
    line._block = this._blockFor(line.time);
    line._lnVarDone = "";
    // 词级时间戳：文本对得上才用（去空白比较，防止翻译/空格差异误判）
    let words = this.opts.wordsForLine ? this.opts.wordsForLine(line) : null;
    if (words && words.length) {
      const concat = words.map((w) => w.text).join("");
      const norm = (s) => s.replace(/\s+/g, "");
      if (norm(concat) !== norm(line._main)) words = null;
    }
    const next = this.lines[i + 1];
    const lineEnd = next ? next.time : line.time + 6000;
    line._end = lineEnd;
    if (!words || !words.length) {
      // AI 模式下没有官方逐字数据时，本地合成词级时间戳，保证词级入场
      const synth = this.ai ? synthWords(line._main, line.time, lineEnd) : null;
      if (synth) {
        words = synth;
        line._lineLevel = false;
      } else {
        words = [{ t: line.time, text: line._main }];
        line._lineLevel = true;
      }
    } else {
      line._lineLevel = false;
    }
    // AI 词色只作用于真正的逐词/逐字 span，整行级词不染色（否则整行变色）
    const colorRanges =
      this.ai && Array.isArray(this.ai.wordColors) && !line._lineLevel
        ? buildColorRanges(line._main, this.ai.wordColors)
        : [];
    line._colorRanges = colorRanges;
    let cursor = 0;
    words.forEach((w, wi) => {
      const wNext = words[wi + 1];
      const word = {
        start: w.t,
        end: wNext ? wNext.t : lineEnd,
        text: w.text,
        lastI: -1,
        lastMask: undefined,
        fxKey: "",
        cur: false,
        baseScale: 1,
        baseDy: 0,
        baseOp: undefined,
      };
      let off = -1;
      if (!line._lineLevel) {
        off = line._main.indexOf(w.text, cursor);
        if (off >= 0) cursor = off + w.text.length;
      }
      const wrap = document.createElement("span");
      wrap.className = "fl-w";
      const offEnd = off >= 0 ? off + w.text.length : -1;
      const hit =
        off >= 0 && colorRanges.length
          ? colorRanges.find((r) => off < r.end && offEnd > r.start)
          : null;
      if (hit) {
        wrap.classList.add("fl-w-kw");
        wrap.style.setProperty("--fl-kw-color", hit.color);
      }
      // AI 模式：按词级层级先给一个基础姿态，未进入动画窗口的行也保持一致
      if (this.ai && !line._lineLevel) {
        const tier = wordTier(w.text, !!hit);
        const seed = fnv1a(`${i}:${wi}:${w.text}`);
        const bs = wordBaseScale(tier, seed);
        const bd = wordBaseDy(tier, seed);
        word.baseScale = bs;
        word.baseDy = bd;
        word.baseOp = tier === "kw" ? 0.62 : tier === "weak" ? 0.38 : 0.52;
        if (tier === "kw") wrap.classList.add("fl-w-hi");
        wrap.dataset.tier = tier;
        wrap.style.opacity = String(word.baseOp);
        wrap.style.transform = `translate3d(0, ${bd.toFixed(3)}em, 0) scale(${bs.toFixed(3)})`;
      }
      const dim = document.createElement("span");
      dim.className = "fl-w-dim";
      dim.textContent = w.text;
      const lit = document.createElement("span");
      lit.className = "fl-w-lit";
      lit.textContent = w.text;
      lit.setAttribute("aria-hidden", "true");
      wrap.append(dim, lit);
      // 词间保留空白（英文分词后需要空格；token 自带空格时不重复补）
      main.appendChild(wrap);
      if (
        !line._lineLevel &&
        wNext &&
        /[A-Za-z0-9'’]$/.test(w.text) &&
        /^[A-Za-z0-9'’]/.test(wNext.text)
      ) {
        main.appendChild(document.createTextNode(" "));
      }
      word.lit = lit;
      word.el = wrap;
      line._words.push(word);
    });
  }

  _findActive(pos) {
    const lines = this.lines;
    if (!lines.length) return -1;
    if (pos < lines[0].time) return -1;
    let lo = 0,
      hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid].time <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  _applyTones() {
    const idx = this.activeIdx;
    const toneFn = this.mode === "float" ? floatTone : lineTone;
    this.lineEls.forEach((el, i) => {
      if (idx < 0) {
        const t = toneFn(i + 1, false); // 前奏：全部 waiting
        this._tone(el, t);
        el.classList.remove("fl-active");
        return;
      }
      const d = Math.abs(i - idx);
      this._tone(el, toneFn(d, i < idx));
      el.classList.toggle("fl-active", i === idx);
      if (i === idx && this.ai && this.lines[i]) {
        if (this.lines[i]._lineLevel) this._lineEnterVars(el, this.lines[i]);
        else el.classList.remove("fl-ai-line");
      }
      // 非活跃行清掉残留发光（上一行除外，留给包络衰减）
      if (i !== idx && i !== idx - 1) this._resetLit(this.lines[i]);
    });
  }

  _tone(el, t) {
    el.style.opacity = t.a.toFixed(3);
    el.style.transform = `scale(${t.s.toFixed(3)})`;
    el.style.filter = this.blurFx && t.b > 0 ? `blur(${t.b.toFixed(1)}px)` : "";
  }

  _lineEnterVars(el, line) {
    if (line._lnVarDone === this._aiSig) return;
    line._lnVarDone = this._aiSig;
    const l = this.ai.lyric;
    const spec = AI_IN[l.inAnim] || AI_IN.fadeSoft;
    const dur = aiSpringDur(this.ai.spring, spec.dur);
    el.classList.add("fl-ai-line");
    el.style.setProperty("--fl-ln-dy", `${(spec.dy * 1.4).toFixed(2)}em`);
    el.style.setProperty("--fl-ln-dx", `${(spec.dx * 1.4).toFixed(2)}em`);
    el.style.setProperty("--fl-ln-blur", `${Math.min(24, spec.blur * 1.5).toFixed(1)}px`);
    el.style.setProperty("--fl-ln-scale", (1 - (1 - spec.scale) * 1.2).toFixed(3));
    el.style.setProperty("--fl-ln-dur", `${dur}ms`);
  }

  // 词级时间入场 / 保持 / 退场：每帧只写当前行与上一行的词，且只在数值变化时写样式
  // preview=true 时给“下一行”一个固定的残影姿态，保证它成为活跃行时不会突然跳位
  _applyWordFx(line, w, wi, pos, preview) {
    const l = this.ai.lyric;
    const blk = line._block;
    // 行级词块（buildAutoWordBlocks）可以覆盖整首的入场/保持/退场
    const inName = (blk && blk.inAnim) || l.inAnim;
    const holdName = (blk && blk.holdAnim) || l.holdAnim;
    const outName = (blk && blk.outAnim) || l.outAnim;
    const inSpec = AI_IN[inName] || AI_IN.fadeSoft;
    // 词级入场比整行入场收得更快，避免逐字错峰时长时间一片模糊
    const inDur = aiSpringDur(this.ai.spring, inSpec.dur * 0.62);
    const hint = blk ? blk.emotionHint : "normal";
    const amp = hint === "burst" ? 1.4 : hint === "highlight" ? 1.12 : hint === "whisper" ? 0.82 : 1;

    const e = preview ? 0 : pos >= w.start ? smoothstep((pos - w.start) / inDur) : 0;
    // 未唱到的词留残影：看得见下文，又能明确感到它还没被“点亮”
    const baseOp = w.baseOp === undefined ? 0.42 : w.baseOp;
    let op = baseOp + (1 - baseOp) * e;
    let tx = inSpec.dx * (1 - e) * amp;
    let ty = (w.baseDy || 0) + inSpec.dy * (1 - e) * amp;
    let sc = (w.baseScale || 1) * (1 - (1 - inSpec.scale) * (1 - e) * amp);
    let blur = Math.min(4.6, inSpec.blur * (1 - e) * amp);

    const tail = Math.max(line._end, w.end);
    const o = !preview && pos > tail ? Math.min(1, (pos - tail) / aiSpringDur(this.ai.spring, AI_OUT[outName]?.dur || 420)) : 0;
    if (o > 0) {
      const k = smoothstep(o);
      op *= 1 - k;
      const out = AI_OUT[outName] || AI_OUT.fadeSoft;
      if (outName === "scaleDown") sc *= 1 - (1 - out.scale) * k;
      else if (outName === "slideDown") ty += out.dy * k;
      else if (outName === "slideRight") tx += (out.dx || 0.45) * k;
      else if (outName === "blurOut") blur += out.blur * k;
      else ty += out.dy * k;
    }

    // 保持阶段：极小幅循环，让画面一直在呼吸
    if (!preview && e > 0.985 && o <= 0) {
      const seed = (wi * 1.73) % 6.283;
      const t = this._tSec;
      if (holdName === "breath") {
        const s = Math.sin(t * 1.45 + seed);
        ty += 0.022 * s * amp;
        sc *= 1 + 0.004 * s;
      } else if (holdName === "sway") {
        tx += 0.03 * Math.sin(t * 1.05 + seed) * amp;
      } else if (holdName === "pulse") {
        sc *= 1 + 0.007 * Math.sin(t * 3.1 + seed) * amp;
      }
    }

    // 正在唱的词：轻微浮起，与发光包络同步
    const singing = !preview && pos >= w.start && pos < w.end;
    if (singing) {
      sc *= 1.03;
      ty -= 0.02;
    }
    if (singing !== w.cur) {
      w.cur = singing;
      w.el.classList.toggle("fl-w-cur", singing);
      if (singing && this.opts.onWordFocus) this.opts.onWordFocus(w.el);
    }

    const opq = Math.max(0, Math.min(1, op));
    const tr = `translate3d(${tx.toFixed(3)}em, ${ty.toFixed(3)}em, 0) scale(${sc.toFixed(3)})`;
    const fl = blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : "";
    const key = `${opq.toFixed(3)}|${tr}|${fl}`;
    if (key !== w.fxKey) {
      w.fxKey = key;
      w.el.style.opacity = opq.toFixed(3);
      w.el.style.transform = tr;
      w.el.style.filter = fl;
    }
  }

  // 回到词的静态层级姿态（行离开动画窗口或跳转时用）
  _baseWordFx(w) {
    if (!w || !w.el) return;
    w.fxKey = "base";
    w.el.style.opacity = w.baseOp === undefined ? "" : String(w.baseOp);
    w.el.style.filter = "";
    const s = w.baseScale || 1;
    const dy = w.baseDy || 0;
    w.el.style.transform =
      s === 1 && dy === 0
        ? ""
        : `translate3d(0, ${dy.toFixed(3)}em, 0) scale(${s.toFixed(3)})`;
  }

  _resetFarWordFx(idx) {
    if (!this.ai) return;
    this.lines.forEach((line, i) => {
      if (!line._words || Math.abs(i - idx) <= 1) return;
      for (const w of line._words) {
        if (w.fxKey !== "base") this._baseWordFx(w);
      }
    });
  }

  _resetLit(line) {
    if (!line || !line._words) return;
    for (const w of line._words) {
      if (w.lastI !== 0) {
        w.lit.style.opacity = "0";
        w.lastI = 0;
      }
      if (w.lastMask) {
        w.lit.style.maskImage = "";
        w.lit.style.webkitMaskImage = "";
        w.lastMask = undefined;
      }
    }
  }

  _scrollTarget(idx) {
    if (idx < 0 || !this.lineEls[idx]) return 0;
    const box = this.track.parentElement;
    const el = this.lineEls[idx];
    const anchor = this.mode === "float" ? 0.38 : 0.5;
    return box.clientHeight * anchor - (el.offsetTop + el.offsetHeight / 2);
  }

  _applyTransform() {
    const x = this.spring.x;
    if (x !== this._lastX) {
      this._lastTransform = `translate3d(0, ${x.toFixed(1)}px, 0)`;
      this.track.style.transform = this._lastTransform;
    }
  }

  _tick(ts) {
    const dt = this._lastTs
      ? Math.min((ts - this._lastTs) / 1000, 0.05)
      : 1 / 60;
    this._lastTs = ts;
    this._tSec += dt;
    const pos = this._pos();
    const idx = this._findActive(pos);
    if (idx !== this.activeIdx) {
      this.activeIdx = idx;
      this._applyTones();
      this._resetFarWordFx(idx);
      if (this.opts.onWordFocus) this.opts.onWordFocus(null);
      if (this.opts.onLineChange) this.opts.onLineChange(idx);
    }
    if (idx >= 0) this.spring.target = this._scrollTarget(idx);
    if (!this.spring.settled || !this.playing) {
      this.spring.step(dt);
      this._applyTransform();
    }
    this._updateWords(pos, idx);
    if (this.mode === "float") this._updateInterlude(pos, idx);
    this._raf = requestAnimationFrame(this._tick);
  }

  _updateWords(pos, idx) {
    // 活跃行 + 上一行（包络衰减期需要继续驱动）+ 下一行（AI 模式下提前摆好残影姿态）
    const rows = this.ai
      ? [
          [idx, false],
          [idx - 1, false],
          [idx + 1, true],
        ]
      : [
          [idx, false],
          [idx - 1, false],
        ];
    for (const [i, preview] of rows) {
      const line = this.lines[i];
      if (!line || !line._words) continue;
      for (let wi = 0; wi < line._words.length; wi++) {
        const w = line._words[wi];
        let I = 0;
        let mask = null;
        if (pos >= w.start) {
          const dur = Math.max(1, w.end - w.start);
          const rise = dur * 1.18; // 发光包络：缓慢升至峰值
          const tail = Math.max(line._end, w.end + 1050);
          if (pos < w.start + rise) {
            I = smoothstep((pos - w.start) / rise);
          } else {
            I = 1;
          }
          if (pos >= tail) {
            const d = (pos - tail) / 350;
            I = d >= 1 ? 0 : 1 - smoothstep(d);
          }
          // 正在唱的词：软边 mask 从左扫到右
          const local = Math.min(1, (pos - w.start) / dur);
          if (local < 1 && pos < w.end) {
            const a = Math.max(0, local * 100 - 16);
            const b = Math.min(100, local * 100 + 4);
            mask = `linear-gradient(90deg, #000 ${a.toFixed(1)}%, transparent ${b.toFixed(1)}%)`;
          }
        }
        const Iq = Math.round(I * 1000) / 1000;
        if (Iq !== w.lastI) {
          w.lit.style.opacity = String(Iq);
          w.lastI = Iq;
        }
        if (mask !== w.lastMask) {
          w.lit.style.maskImage = mask || "";
          w.lit.style.webkitMaskImage = mask || "";
          w.lastMask = mask;
        }
        if (this.ai) this._applyWordFx(line, w, wi, pos, preview);
      }
    }
  }

  // 间奏 > 5s 自动淡出，临近下一行淡回
  _updateInterlude(pos, idx) {
    let gap = false;
    if (idx >= 0) {
      const cur = this.lines[idx];
      const next = this.lines[idx + 1];
      if (next && next.time - cur._end > 5000) {
        gap = pos > cur._end + 800 && pos < next.time - 600;
      } else if (!next && pos > cur._end + 800) {
        gap = true; // 尾奏
      }
    } else if (this.lines[0] && this.lines[0].time - pos > 5000) {
      gap = true; // 前奏
    }
    if (gap !== this._interlude) {
      this._interlude = gap;
      this.track.classList.toggle("fl-interlude", gap);
    }
  }
}

// ================= TTML sidecar 解析（本地逐字歌词） =================
// 支持 <p begin end> 行级与内部 <span begin end> 词级，时间格式：
// "HH:MM:SS.mmm" / "MM:SS.mmm" / "12.3s" / "500ms"

function parseTtmlTime(s, frameRate = 30) {
  if (!s) return null;
  s = String(s).trim();
  let m = s.match(/^(\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/);
  if (m) {
    const value = parseFloat(m[1]);
    const unit = m[2];
    if (unit === "h") return Math.round(value * 3600000);
    if (unit === "m") return Math.round(value * 60000);
    if (unit === "s") return Math.round(value * 1000);
    if (unit === "ms") return Math.round(value);
    if (unit === "f") return Math.round((value / frameRate) * 1000);
    return Math.round(value);
  }
  m = s.match(/^(\d+):(\d+):(\d+):(\d+)(?:[.,](\d+))?$/);
  if (m) {
    const frame = parseInt(m[4], 10);
    const sub = m[5] ? parseInt(m[5].padEnd(3, "0").slice(0, 3), 10) / 1000 : 0;
    return (parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10)) * 1000
      + Math.round((frame + sub) / frameRate * 1000);
  }
  m = s.match(/^(\d+):(\d+):(\d+)(?:[.,](\d+))?$/);
  if (m) {
    return (
      (parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10)) * 1000
      + parseInt((m[4] || "0").padEnd(3, "0").slice(0, 3), 10)
    );
  }
  m = s.match(/^(\d+):(\d+)(?:[.,](\d+))?$/);
  if (m) {
    return (
      (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) * 1000
      + parseInt((m[3] || "0").padEnd(3, "0").slice(0, 3), 10)
    );
  }
  return null;
}

function ttmlRole(el) {
  return (
    el.getAttribute("ttm:role") ||
    el.getAttribute("role") ||
    el.getAttributeNS("http://www.w3.org/ns/ttml#metadata", "role") ||
    ""
  ).toLowerCase();
}

function ttmlSpans(p) {
  return Array.from(p.children || []).filter(
    (el) => (el.localName || el.tagName || "").toLowerCase() === "span",
  );
}

function spanWords(span, frameRate) {
  const nested = ttmlSpans(span);
  if (!nested.length) {
    const t = parseTtmlTime(span.getAttribute("begin"), frameRate);
    const text = (span.textContent || "").replace(/\s+/g, " ").trim();
    return t !== null && text ? [{ t, text }] : [];
  }
  const words = [];
  for (const child of nested) {
    if (ttmlRole(child)) continue;
    const t = parseTtmlTime(child.getAttribute("begin"), frameRate);
    const text = (child.textContent || "").replace(/\s+/g, " ").trim();
    if (t !== null && text) words.push({ t, text });
  }
  return words;
}

export function parseTtml(text) {
  if (!text || !text.includes("<")) return null;
  let doc;
  try {
    doc = new DOMParser().parseFromString(text, "text/xml");
  } catch {
    return null;
  }
  if (doc.getElementsByTagName("parsererror").length) return null;
  const tt = doc.documentElement;
  const frameRate = parseFloat(
    tt?.getAttribute("ttp:frameRate") || tt?.getAttribute("frameRate") || "30",
  ) || 30;
  const ps = doc.getElementsByTagName("p");
  if (!ps.length) return null;
  const lines = [];
  for (const p of ps) {
    const begin = parseTtmlTime(p.getAttribute("begin"), frameRate);
    if (begin === null) continue;
    const end = parseTtmlTime(p.getAttribute("end"), frameRate);
    const role = ttmlRole(p);
    let mainText = "";
    let translation = "";
    let romanization = "";
    let background = "";
    const words = [];
    for (const span of ttmlSpans(p)) {
      const spanRole = ttmlRole(span);
      const raw = (span.textContent || "").replace(/\s+/g, " ").trim();
      if (spanRole.includes("translation") || spanRole.includes("translate")) {
        if (raw) translation += (translation ? " " : "") + raw;
        continue;
      }
      if (spanRole.includes("roman")) {
        if (raw) romanization += (romanization ? " " : "") + raw;
        continue;
      }
      if (spanRole.includes("bg") || spanRole.includes("background")) {
        if (raw) background += (background ? " " : "") + raw;
        continue;
      }
      if (spanRole.includes("staff") || spanRole.includes("credit")) continue;
      if (!raw) continue;
      const ws = spanWords(span, frameRate);
      if (ws.length) words.push(...ws);
      const needSpace = mainText && /[A-Za-z0-9.,!?;:'"]$/.test(mainText) && /^[A-Za-z0-9]/.test(raw);
      mainText += needSpace ? ` ${raw}` : raw;
    }
    if (!mainText) {
      mainText = Array.from(p.childNodes)
        .filter((n) => n.nodeType === 3 || (n.nodeType === 1 && !ttmlRole(n)))
        .map((n) => n.textContent || "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    }
    if (!mainText) continue;
    lines.push({
      time: begin,
      end: end === null ? null : Math.max(begin, end),
      text: mainText,
      words: words.length ? words : null,
      translation: translation || null,
      romanization: romanization || null,
      background: background || null,
      staff: role.includes("staff") || role.includes("credit"),
      role: role || null,
      source: "amll-ttml",
    });
  }
  lines.sort((a, b) => a.time - b.time);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].end === null) {
      const next = lines[i + 1];
      lines[i].end = next ? next.time : lines[i].time + 3000;
    }
  }
  return lines.length ? lines : null;
}

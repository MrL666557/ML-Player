// vis-core.js — visualizer 共享工具
// Spring 物理、颜色工具、文本测量、grapheme 拆分、模式注册

// ================= Spring 物理 =================
export class Spring {
  constructor(k = 100, c = 20, m = 1) {
    this.k = k; this.c = c; this.m = m;
    this.x = 0; this.v = 0; this.target = 0;
  }
  step(dt) {
    const f = -this.k * (this.x - this.target) - this.c * this.v;
    this.v += (f / this.m) * dt;
    this.x += this.v * dt;
  }
  get settled() {
    return Math.abs(this.x - this.target) < 0.05 && Math.abs(this.v) < 0.05;
  }
  snap(v) { this.x = this.target = v; this.v = 0; }
}

// ================= 颜色工具 =================
export function hexToRgb(hex) {
  hex = hex.replace(/^#/, '');
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
}
export function lightenHex(hex, amt) {
  const [r, g, b] = hexToRgb(hex);
  const mix = c => Math.min(255, c + (255 - c) * amt);
  return rgbToHex(mix(r), mix(g), mix(b));
}
export function mixHex(a, b, t, alpha = 1) {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const r = r1 + (r2 - r1) * t;
  const g = g1 + (g2 - g1) * t;
  const bl = b1 + (b2 - b1) * t;
  if (alpha < 1) return `rgba(${r|0},${g|0},${bl|0},${alpha})`;
  return rgbToHex(r, g, bl);
}
export function cssColor(el, varName, fallback = '#7f5cff') {
  const v = getComputedStyle(el || document.documentElement).getPropertyValue(varName).trim();
  if (!v) return fallback;
  if (v.startsWith('rgb')) {
    const m = v.match(/\d+/g);
    if (m && m.length >= 3) return rgbToHex(+m[0], +m[1], +m[2]);
  }
  return v;
}

// ================= 括号内容拆分 =================
// 一行歌词里可能有多组括号（中英文括号都算）：
// 所有括号内容合并成副行，多组之间用空格隔开；主行只保留括号外的文字
export function splitParens(text) {
  const s = (text || "").trim();
  if (!s) return { main: "", sub: "" };

  let hasParen = false;
  let depth = 0;
  let main = "";
  let sub = "";
  for (const ch of s) {
    if (ch === "（" || ch === "(") {
      hasParen = true;
      // 相邻两组括号之间补一个空格，避免副行粘连
      if (depth === 0 && sub && !/\s$/.test(sub)) sub += " ";
      depth++;
      continue;
    }
    if (ch === "）" || ch === ")") {
      if (depth > 0) {
        depth--;
        continue;
      }
      // 未配对的右括号按普通字符保留
    }
    if (depth > 0) sub += ch;
    else main += ch;
  }
  if (!hasParen) return { main: s, sub: "" };

  main = main.replace(/\s+/g, " ").trim();
  sub = sub.replace(/\s+/g, " ").trim();
  // 整行都在括号里时，副行就地转正，避免主行空白
  if (!main) return { main: sub, sub: "" };
  if (!sub) return { main, sub: "" };
  return { main, sub };
}

// ================= 文本测量 =================
let _measureCanvas = null;
export function measureText(text, pxSize, fontStack = 'system-ui') {
  if (typeof document === 'undefined') return text.length * pxSize * 0.6;
  if (!_measureCanvas) _measureCanvas = document.createElement('canvas');
  const ctx = _measureCanvas.getContext('2d');
  if (!ctx) return text.length * pxSize * 0.6;
  ctx.font = `700 ${pxSize}px ${fontStack}`;
  return ctx.measureText(text || '').width;
}

// ================= Grapheme 拆分（处理 emoji/组合字符/CJK） =================
let _segmenter = null;
export function segmentGraphemes(text) {
  if (!text) return [];
  try {
    if (!_segmenter) _segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return [..._segmenter.segment(text)].map(s => s.segment);
  } catch (e) {
    // fallback: Array.from 对大多数情况也够用（除了组合 emoji）
    return Array.from(text);
  }
}

// ================= 确定性随机（基于种子） =================
export function seededRandom(seed, offset = 0) {
  const x = Math.sin(seed * 1000 + offset) * 10000;
  return x - Math.floor(x);
}

// ================= 词级时间切分（klyric / yrc 通用） =================
function tokenizeText(text) {
  const out = [];
  const re = /[A-Za-z0-9][A-Za-z0-9'’_-]*|[\s]+|./gu;
  let m;
  while ((m = re.exec(text || '')) !== null) {
    if (/^\s+$/.test(m[0])) continue;
    out.push({ text: m[0] });
  }
  return out;
}

// words: [{ t, end?, text }]（parseYrc / parseKlyric 的结果）
// 词级文本与整行匹配时用真实时间，否则按字符数均摊整行时长
export function buildWordTokens(line, nextLineTime, words) {
  const start = line.time || 0;
  const end = nextLineTime || start + 6000;
  const concat = words ? words.map((w) => w.text).join('').replace(/\s+/g, '') : '';
  const target = (line.text || '').replace(/\s+/g, '');
  if (words && words.length && concat === target) {
    return words.map((w, i) => ({
      start: Math.max(start, w.t ?? start),
      end: w.end ?? ((words[i + 1] && words[i + 1].t) || end),
      text: w.text,
    }));
  }
  const parts = tokenizeText(line.text || '');
  if (!parts.length) return [{ start, end, text: line.text || '' }];
  const total = parts.reduce((a, p) => a + Math.max(1, p.text.length), 0);
  let acc = 0;
  return parts.map((p) => {
    const wgt = Math.max(1, p.text.length);
    const s = start + ((end - start) * acc) / total;
    acc += wgt;
    const e = start + ((end - start) * acc) / total;
    return { start: s, end: e, text: p.text };
  });
}

// 按字拆分（词级时间按 grapheme 均分），供逐字类样式使用
// 词级 token 通常不带空格，这里按原行文本重建字符序列，把空格原样补回去
export function charTimings(line, nextLineTime, words) {
  const tokens = buildWordTokens(line, nextLineTime, words);
  const timed = [];
  for (const t of tokens) {
    const gs = segmentGraphemes(t.text);
    const dur = Math.max(1, t.end - t.start) / Math.max(1, gs.length);
    gs.forEach((g, i) => {
      timed.push({ ch: g, start: t.start + dur * i, end: t.start + dur * (i + 1) });
    });
  }

  const src = segmentGraphemes(line.text || "");
  const out = [];
  let k = 0;
  let ok = true;
  for (const g of src) {
    if (/^\s+$/.test(g)) {
      const prev = out[out.length - 1];
      const nextT = timed[k];
      const s = prev ? prev.end : (line.time || 0);
      out.push({ ch: " ", start: s, end: nextT ? Math.max(s, nextT.start) : s + 1 });
      continue;
    }
    let hit = -1;
    for (let j = k; j < timed.length; j++) {
      if (!/^\s+$/.test(timed[j].ch) && timed[j].ch === g) {
        hit = j;
        break;
      }
    }
    if (hit < 0) {
      ok = false;
      break;
    }
    out.push(timed[hit]);
    k = hit + 1;
  }

  if (ok && out.length) return out;

  const start = line.time || 0;
  const end = nextLineTime || start + 6000;
  const gs = src.length ? src : segmentGraphemes(line.text || "");
  const dur = (end - start) / Math.max(1, gs.length);
  return gs.map((g, i) => ({ ch: g, start: start + dur * i, end: start + dur * (i + 1) }));
}

// ================= AI 主题：词级排版 / 关键词配色 =================
// 与 FlowLyric 的 AI 排版口径保持一致：虚词收小、关键词放大、实词轻微错落。
const AI_STOPWORDS =
  /^(the|a|an|of|to|in|on|at|and|or|but|is|are|was|were|am|be|been|being|i|you|he|she|it|we|they|me|my|your|his|her|its|our|their|so|if|as|by|for|with|from|that|this|do|does|did|not|no|up|out|just|can|will|would)$/i;
const AI_PARTICLES = new Set(
  "的了着过地得之乎者也而及其与和就都也还很太最不没在是有个把被让给向从对为以于这那哪么吗呢吧啊呀哦嗯".split(""),
);
const AI_PUNCT = /^[\s，。！？、；：""''（）【】《》…—～·,.;:!?()[\]{}"'\-—~]+$/;

export function aiHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export function aiWordTier(text, isKeyword) {
  if (isKeyword) return "kw";
  const t = String(text || "").trim();
  if (!t || AI_PUNCT.test(t)) return "blank";
  if (AI_STOPWORDS.test(t)) return "weak";
  if (t.length === 1 && AI_PARTICLES.has(t)) return "weak";
  return "body";
}

export function aiWordScale(tier, seed) {
  if (tier === "kw") return 1.24 + seed * 0.1;
  if (tier === "weak") return 0.74 + seed * 0.06;
  if (tier === "blank") return 0.9;
  return 0.95 + seed * 0.13;
}

// 以 em 为单位的垂直错落，由调用方乘以实际字号
export function aiWordDy(tier, seed) {
  if (tier === "kw") return 0;
  const sgn = seed < 0.5 ? -1 : 1;
  return sgn * (0.012 + Math.abs(seed - 0.5) * 0.07);
}

// AI 词色 → 字符区间（长词优先、区间不重叠），支持跨多个单字 span 的关键词
export function buildAiColorRanges(text, colors) {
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

// ================= 模式注册表 =================
const MODES = new Map();
export function defineVisualizer(entry) {
  MODES.set(entry.id, entry);
  return entry;
}
export function getVisualizerEntry(id) { return MODES.get(id); }
export function allVisualizerEntries() {
  return [...MODES.values()].sort((a, b) => a.order - b.order);
}


// ================= Visualizer 基类 =================
export class BaseVisualizer {
  constructor(container, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.playing = true;
    this._raf = null;
    this._lastTs = 0;
    this._tick = this._tick.bind(this);
  }
  _getPosMs() { return this.opts.getPositionMs ? this.opts.getPositionMs() : 0; }
  start() {
    if (!this._raf) { this._lastTs = 0; this._raf = requestAnimationFrame(this._tick); }
  }
  pause() {
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = null; }
  }
  destroy() { this.pause(); this.container.innerHTML = ''; }
  // 子类覆盖
  _tick(ts) {}
  setLines(lines) {}
  highlightLine(idx) {}
  refresh() {}
  seekTo(ms) { if (this.opts.onSeek) this.opts.onSeek(ms); }
}

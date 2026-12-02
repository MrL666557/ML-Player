// pv-ai.js — AI 歌词主题：云端只产“语义资产”，本地负责视觉编排
// 云端：色板 / 字体样式 / 词色 / 图标名；本地：装饰、粒子、弹簧、入场动画、词块。
// 约束：不绘制背景；装饰 alpha 上限 0.4；颜色最终由本地调色板解析。

export const PV_AI_VERSION = "3.0";

export const DECOR_TYPES = [
  "blurSpot",
  "thinLine",
  "softRing",
  "halo",
  "triangle",
  "cube",
  "gridPlane",
  "rectBar",
  "cross",
  "dotMatrix",
  "waveLine",
  "spiral",
  "hexagon",
  "star",
];

export const EMITTER_SHAPES = ["circle", "square", "triangle", "star", "diamond", "note"];
export const IN_ANIMS = ["fadeSoft", "scaleUp", "slideUp", "slideLeft", "blurIn"];
export const HOLD_ANIMS = ["breath", "static", "sway", "pulse"];
export const OUT_ANIMS = ["fadeSoft", "scaleDown", "slideDown", "slideRight", "blurOut"];
export const COLOR_TAGS = ["primary", "secondary", "accent", "ambient"];
export const EMOTION_HINTS = ["normal", "highlight", "whisper", "burst"];
const KNOWN_TARGETS = new Set(["screen", "currentLine", "currentWord"]);
const TRIGGERS = ["lyricActive", "beat", "always"];

export const PV_AI_SYSTEM_PROMPT = `你是歌词主题设计师。
只输出纯 JSON,禁止 Markdown、注释、解释或额外文字。

你只负责“读歌词，给主题资产”：色板、字体度量、关键字词色、意象图标。
装饰、粒子、弹簧、入场/保持/退场动画、词块时间轴全部由前端本地编排，你不要输出。

输出结构（字段必须齐全）：
{"styleName":"2~8个汉字","moodTag":"calm|sad|romantic|happy|energetic|moderate","intensityLevel":3,"description":"一句30字内的画面描述","palette":{"primary":"#rrggbb","secondary":"#rrggbb","accent":"#rrggbb","ambient":"#rrggbb"},"lyric":{"fontWeight":500,"letterSpacing":0,"lineHeight":1.25,"useGradient":true,"gradientAngle":90},"wordColors":[{"word":"月光","color":"#c4b5fd"}],"lyricsIcons":["moon","star","cloud"]}

生成流程（必须按顺序）：
1) 先从歌词里挑 10~20 个真正带情绪的连续片段，逐条给 wordColors 配色。
2) 再由这些词色归纳出四色 palette,保证词色与整体色板属于同一情绪体系。
3) 最后定 lyric 的字体度量与 intensityLevel。

硬性规则：
1) wordColors 的 word 必须原样出现在歌词里：中文取 2~4 字连续片段，英文取完整单词；不要标点、空格、编号。
2) lyricsIcons 给 3~6 个 Lucide 官方图标名，必须和歌词意象相关（star, moon, cloud, sun, sparkles, music, headphones, mic, guitar, piano, radio, heart, flame, droplet, wind, eye, clock, snowflake, feather, rose, waves）。
3) palette 四色用于深色歌词页叠加primary/secondary 是主字/次字色，accent 是点睛色，ambient 是低饱和环境色；禁止纯黑，四色之间要有明度差。
4) intensityLevel 按歌曲能量给：安静 1~2,常规 3，摇滚/电子/高潮 4~5。
5) fontWeight 300~800,letterSpacing -1~8,lineHeight 1.05~1.6，gradientAngle 0~360。
6) 禁止输出 decors、emitters、动画、spring、performance、wordBlocks、segmentStyles、timelineSegments。
7) 禁止照抄示例数值与颜色；一切按当前歌词重新设计，不得留空。`;

// ================= 工具 =================
const clampNum = (v, min, max, def) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
};
const pickEnum = (v, list, def) => (typeof v === "string" && list.includes(v) ? v : def);
const pair = (v, min, max, def) => {
  if (!Array.isArray(v) || v.length !== 2) return def;
  return [clampNum(v[0], min, max, def[0]), clampNum(v[1], min, max, def[1])];
};
const quad = (v, min, max, def) => {
  if (!Array.isArray(v) || v.length !== 4) return def;
  return v.map((x, i) => clampNum(x, min, max, def[i]));
};
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// 只接受 #rgb / #rrggbb，统一成 6 位；非法值直接丢弃，交给调用方兜底
export function normalizeHexColor(value) {
  const s = String(value || "").trim();
  let m = s.match(/^#([0-9a-f]{3})$/i);
  if (m) return `#${m[1][0]}${m[1][0]}${m[1][1]}${m[1][1]}${m[1][2]}${m[1][2]}`.toLowerCase();
  m = s.match(/^#([0-9a-f]{6})$/i);
  return m ? `#${m[1].toLowerCase()}` : "";
}

const DEFAULT_PALETTE = {
  primary: "#a78bfa",
  secondary: "#7dd3fc",
  accent: "#ffd166",
  ambient: "#9aa4c0",
};

function normalizePalette(raw) {
  const src = isObj(raw) ? raw : {};
  return {
    primary: normalizeHexColor(src.primary) || DEFAULT_PALETTE.primary,
    secondary: normalizeHexColor(src.secondary) || DEFAULT_PALETTE.secondary,
    accent: normalizeHexColor(src.accent) || DEFAULT_PALETTE.accent,
    ambient: normalizeHexColor(src.ambient) || DEFAULT_PALETTE.ambient,
  };
}

function normalizeWordColors(raw) {
  const seen = new Set();
  return (Array.isArray(raw) ? raw : [])
    .slice(0, 24)
    .map((item) => {
      if (!isObj(item)) return null;
      const word = String(item.word || "").replace(/[\s,，。.!！?？、;；:：]+$/g, "").slice(0, 24);
      const color = normalizeHexColor(item.color);
      if (!word || !color) return null;
      const key = word.toLowerCase();
      if (seen.has(key)) return null;
      seen.add(key);
      return { word, color };
    })
    .filter(Boolean);
}

function normalizeLyric(raw, base) {
  const src = isObj(raw) ? raw : {};
  const d = base || {
    fontWeight: 400,
    letterSpacing: 0,
    lineHeight: 1.2,
    tintPrimary: "primary",
    tintSecondary: "secondary",
    tintTertiary: "ambient",
    glowTint: "primary",
    glowRadius: 6,
    useGradient: true,
    gradientAngle: 0,
    inAnim: "fadeSoft",
    holdAnim: "static",
    outAnim: "fadeSoft",
    charAnim: false,
    charDelay: 0,
    charRotateRange: [0, 0],
    charSwingRange: [0, 0],
    flowSpeed: 0,
    flowMode: "hue",
    beatPulse: false,
    pulseScaleRange: [1, 1.2],
    easingType: "spring",
    intensityCap: 0.4,
  };
  return {
    fontFamily: "external",
    fontWeight: clampNum(src.fontWeight, 200, 900, d.fontWeight),
    letterSpacing: clampNum(src.letterSpacing, -2, 12, d.letterSpacing),
    lineHeight: clampNum(src.lineHeight, 0.9, 2, d.lineHeight),
    tintPrimary: pickEnum(src.tintPrimary, COLOR_TAGS, d.tintPrimary),
    tintSecondary: pickEnum(src.tintSecondary, COLOR_TAGS, d.tintSecondary),
    tintTertiary: pickEnum(src.tintTertiary, COLOR_TAGS, d.tintTertiary),
    glowTint: pickEnum(src.glowTint, COLOR_TAGS, d.glowTint),
    glowRadius: clampNum(src.glowRadius, 0, 30, d.glowRadius),
    useGradient: typeof src.useGradient === "boolean" ? src.useGradient : d.useGradient,
    gradientAngle: clampNum(src.gradientAngle, 0, 360, d.gradientAngle),
    inAnim: pickEnum(src.inAnim, IN_ANIMS, d.inAnim),
    holdAnim: pickEnum(src.holdAnim, HOLD_ANIMS, d.holdAnim),
    outAnim: pickEnum(src.outAnim, OUT_ANIMS, d.outAnim),
    charAnim: typeof src.charAnim === "boolean" ? src.charAnim : d.charAnim,
    charDelay: clampNum(src.charDelay, 0, 120, d.charDelay),
    charRotateRange: pair(src.charRotateRange, -45, 45, d.charRotateRange),
    charSwingRange: pair(src.charSwingRange, -45, 45, d.charSwingRange),
    flowSpeed: clampNum(src.flowSpeed, 0, 2, d.flowSpeed),
    flowMode: pickEnum(src.flowMode, ["hue", "linear", "none"], d.flowMode),
    beatPulse: typeof src.beatPulse === "boolean" ? src.beatPulse : d.beatPulse,
    pulseScaleRange: pair(src.pulseScaleRange, 1, 1.6, d.pulseScaleRange),
    easingType: "spring",
    intensityCap: clampNum(src.intensityCap, 0, 1, d.intensityCap),
  };
}

function normalizeDecor(raw, i) {
  if (!isObj(raw)) return null;
  const decorType = pickEnum(raw.decorType, DECOR_TYPES, null);
  if (!decorType) return null;
  return {
    id: String(raw.id || `d${i + 1}`).slice(0, 40),
    decorType,
    target: typeof raw.target === "string" && raw.target ? raw.target.slice(0, 40) : "screen",
    trigger: pickEnum(raw.trigger, TRIGGERS, "always"),
    beatMode: pickEnum(raw.beatMode, ["pulse", "track"], "pulse"),
    colorTag: pickEnum(raw.colorTag, COLOR_TAGS, "primary"),
    opacity: clampNum(raw.opacity, 0, 0.4, 0.18),
    baseSize: clampNum(raw.baseSize, 2, 400, 60),
    offsetX: clampNum(raw.offsetX, -100, 100, 0),
    offsetY: clampNum(raw.offsetY, -100, 100, 0),
    rotateSpeed: clampNum(raw.rotateSpeed, -2, 2, 0),
    pulseRange: clampNum(raw.pulseRange, 0, 0.6, 0.15),
    count: Math.round(clampNum(raw.count, 1, 12, 1)),
    zIndex: Math.round(clampNum(raw.zIndex, 0, 3, 0)),
    randomOffset: raw.randomOffset !== false,
  };
}

function normalizeEmitter(raw, i) {
  if (!isObj(raw)) return null;
  const shape = pickEnum(raw.shape, EMITTER_SHAPES, "circle");
  const burst = isObj(raw.burst)
    ? {
        count: Math.round(clampNum(raw.burst.count, 3, 80, 12)),
        interval: clampNum(raw.burst.interval, 0.2, 8, 2.4),
        once: raw.burst.once === true,
      }
    : null;
  const orbit = isObj(raw.orbit)
    ? {
        radius: clampNum(raw.orbit.radius, 10, 600, 80),
        speed: clampNum(raw.orbit.speed, -2, 2, 0.3),
      }
    : null;
  return {
    id: String(raw.id || `e${i + 1}`).slice(0, 40),
    shape,
    target: typeof raw.target === "string" && raw.target ? raw.target.slice(0, 40) : "screen",
    trigger: pickEnum(raw.trigger, TRIGGERS, "beat"),
    spawnRate: clampNum(raw.spawnRate, 0.2, 30, 5),
    lifeTime: clampNum(raw.lifeTime, 0.4, 8, 2.4),
    lifeTimeCurve: pickEnum(raw.lifeTimeCurve, ["linear", "easeOut", "easeIn"], "linear"),
    speed: clampNum(raw.speed, 5, 600, 40),
    angleRange: pair(raw.angleRange, -180, 180, [-25, 25]),
    sizeMin: clampNum(raw.sizeMin, 1, 40, 2),
    sizeMax: clampNum(raw.sizeMax, 1, 40, 6),
    opacityCurve: pickEnum(raw.opacityCurve, ["linear", "easeOut", "easeIn"], "easeOut"),
    rotateRange: pair(raw.rotateRange, -360, 360, [-45, 45]),
    scaleCurve: pickEnum(raw.scaleCurve, ["linear", "shrink", "grow", "pop"], "shrink"),
    burst,
    orbit,
    colorTag: pickEnum(raw.colorTag, COLOR_TAGS, "accent"),
    zIndex: Math.round(clampNum(raw.zIndex, 0, 3, 1)),
  };
}

function normalizeWordBlock(raw, i) {
  if (!isObj(raw)) return null;
  const startTime = clampNum(raw.startTime, 0, 36000, 0);
  const endTime = clampNum(raw.endTime, startTime, 36000, startTime + 4);
  return {
    id: String(raw.id || `w${i + 1}`).slice(0, 40),
    text: String(raw.text || "").slice(0, 160),
    startTime,
    endTime,
    emotionHint: pickEnum(raw.emotionHint, EMOTION_HINTS, "normal"),
    beatScaleEnable: raw.beatScaleEnable === true,
    inAnim: pickEnum(raw.inAnim, IN_ANIMS, null),
    holdAnim: pickEnum(raw.holdAnim, HOLD_ANIMS, null),
    outAnim: pickEnum(raw.outAnim, OUT_ANIMS, null),
    lyricOverride: isObj(raw.lyricOverride) ? raw.lyricOverride : {},
    bindDecorIds: (Array.isArray(raw.bindDecorIds) ? raw.bindDecorIds : [])
      .slice(0, 8)
      .map((v) => String(v).slice(0, 40)),
    bindEmitterIds: (Array.isArray(raw.bindEmitterIds) ? raw.bindEmitterIds : [])
      .slice(0, 8)
      .map((v) => String(v).slice(0, 40)),
  };
}

function normalizeSegments(rawStyles, rawTimeline) {
  const styles = (Array.isArray(rawStyles) ? rawStyles : [])
    .slice(0, 16)
    .map((s, i) => {
      if (!isObj(s)) return null;
      return {
        id: String(s.id || `s${i + 1}`).slice(0, 40),
        lyric: isObj(s.lyric) ? s.lyric : s,
      };
    })
    .filter(Boolean);
  const timeline = (Array.isArray(rawTimeline) ? rawTimeline : [])
    .slice(0, 24)
    .map((t, i) => {
      if (!isObj(t)) return null;
      const startTime = clampNum(t.startTime, 0, 36000, 0);
      return {
        startTime,
        endTime: clampNum(t.endTime, startTime, 36000, startTime + 30),
        styleId: String(t.styleId || t.style || `s${i + 1}`).slice(0, 40),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.startTime - b.startTime);
  return { styles, timeline };
}

export function normalizePvConfig(raw) {
  if (!isObj(raw) || !isObj(raw.lyric)) return null;
  const spring = isObj(raw.springSetting) ? raw.springSetting : {};
  const perf = isObj(raw.performance) ? raw.performance : {};
  const rules = isObj(raw.rules) ? raw.rules : {};
  const low = isObj(rules.lowFallback) ? rules.lowFallback : {};
  const canvas = isObj(raw.canvasAdapt) ? raw.canvasAdapt : {};
  const meta = isObj(raw.meta) ? raw.meta : {};
  const scene = isObj(raw.scene) ? raw.scene : {};
  const { styles, timeline } = normalizeSegments(raw.segmentStyles, raw.timelineSegments);

  return {
    version: PV_AI_VERSION,
    hardwareAccel: raw.hardwareAccel !== false,
    enableRandomOffset: raw.enableRandomOffset !== false,
    safePadding: quad(raw.safePadding, 0, 120, [12, 12, 12, 12]),
    audioSmooth: clampNum(raw.audioSmooth, 0, 1, 0.5),
    springSetting: {
      stiffness: clampNum(spring.stiffness, 60, 500, 220),
      damping: clampNum(spring.damping, 5, 60, 20),
      avoidSnap: spring.avoidSnap !== false,
      useRealDeltaTime: true,
    },
    canvasAdapt: {
      aspect: pair(canvas.aspect, 1, 32, [16, 9]),
      scaleMode: pickEnum(canvas.scaleMode, ["cover", "contain"], "cover"),
      fontStrategy: "external",
    },
    // AI 主题色板与词色：旧缓存没有这两项时分别回落到封面调色板 / 空词色
    palette: isObj(raw.palette) ? normalizePalette(raw.palette) : null,
    wordColors: normalizeWordColors(raw.wordColors),
    lyric: normalizeLyric(raw.lyric),
    scene: {
      bgTintTag: pickEnum(scene.bgTintTag, COLOR_TAGS, "ambient"),
      // 项目禁止自绘背景，这里强制关闭
      enableBlur: false,
      blurStrength: 0,
      enableVignette: false,
      vignetteStrength: 0,
    },
    segmentStyles: styles,
    timelineSegments: timeline,
    decors: (Array.isArray(raw.decors) ? raw.decors : [])
      .slice(0, 12)
      .map(normalizeDecor)
      .filter(Boolean),
    emitters: (() => {
      const list = (Array.isArray(raw.emitters) ? raw.emitters : [])
        .map(normalizeEmitter)
        .filter(Boolean);
      // 同一目标最多 2 组，总数最多 5 组
      const perTarget = new Map();
      const out = [];
      for (const em of list) {
        const n = perTarget.get(em.target) || 0;
        if (n >= 2) continue;
        perTarget.set(em.target, n + 1);
        out.push(em);
        if (out.length >= 5) break;
      }
      return out;
    })(),
    wordBlocks: (Array.isArray(raw.wordBlocks) ? raw.wordBlocks : [])
      .slice(0, 300)
      .map(normalizeWordBlock)
      .filter(Boolean)
      .sort((a, b) => a.startTime - b.startTime),
    performance: {
      grade: pickEnum(perf.grade, ["high", "medium", "low"], "medium"),
      maxActiveParticle: Math.round(clampNum(perf.maxActiveParticle, 20, 300, 120)),
      maxDecor: Math.round(clampNum(perf.maxDecor, 0, 12, 8)),
      cullDistance: clampNum(perf.cullDistance, 600, 3600, 1800),
    },
    rules: {
      particleLifetimeCap: clampNum(rules.particleLifetimeCap, 0.5, 8, 3),
      allowOrbit: rules.allowOrbit !== false,
      allowRotation: rules.allowRotation !== false,
      allowColorFlow: rules.allowColorFlow !== false,
      lowFallback: {
        particleCount: Math.round(clampNum(low.particleCount, 10, 120, 40)),
        disableOrbit: low.disableOrbit !== false,
        disableRotation: low.disableRotation !== false,
        disableComplexDecor: low.disableComplexDecor !== false,
        reduceFlowSpeed: low.reduceFlowSpeed !== false,
      },
    },
    meta: {
      styleName: String(meta.styleName || "").slice(0, 60),
      moodTag: String(meta.moodTag || "").slice(0, 40),
      intensityLevel: Math.round(clampNum(meta.intensityLevel, 1, 5, 3)),
      description: String(meta.description || "").slice(0, 200),
    },
  };
}

// ================= AI 主题资产（云端只给语义，本地负责视觉编排） =================
const MOOD_TAGS = ["calm", "sad", "romantic", "happy", "energetic", "moderate"];

// Lucide 图标名 → 本地可画的装饰母题 / 粒子形状。未知图标直接忽略，不退回默认
const ICON_MOTIFS = [
  { re: /star|sparkle|moon|night|planet|orbit|galaxy/i, decor: ["star", "softRing"], shape: "star" },
  { re: /music|note|headphone|mic|disc|radio|piano|guitar|drum/i, decor: ["waveLine", "rectBar"], shape: "note" },
  { re: /heart|love|kiss|rose|flower|feather/i, decor: ["halo", "softRing"], shape: "diamond" },
  { re: /cloud|wind|rain|drop|water|wave|sea|ocean|snow/i, decor: ["blurSpot", "waveLine"], shape: "circle" },
  { re: /sun|light|lamp|flame|fire|spark/i, decor: ["halo", "star"], shape: "star" },
  { re: /city|building|home|road|car|train|plane|map/i, decor: ["gridPlane", "thinLine"], shape: "square" },
  { re: /eye|glass|camera|mirror|binocular/i, decor: ["softRing", "cross"], shape: "circle" },
  { re: /clock|time|hourglass|calendar/i, decor: ["thinLine", "softRing"], shape: "circle" },
];

const MOOD_MOTIFS = {
  calm: {
    decor: ["blurSpot", "thinLine", "softRing"],
    lineType: "thinLine", wordType: "softRing", beatType: "softRing",
    shape: "circle", inAnim: "fadeSoft", holdAnim: "breath", outAnim: "blurOut",
  },
  sad: {
    decor: ["blurSpot", "thinLine", "softRing"],
    lineType: "thinLine", wordType: "softRing", beatType: "thinLine",
    shape: "circle", inAnim: "blurIn", holdAnim: "breath", outAnim: "blurOut",
  },
  romantic: {
    decor: ["halo", "softRing", "star"],
    lineType: "thinLine", wordType: "halo", beatType: "halo",
    shape: "diamond", inAnim: "slideUp", holdAnim: "breath", outAnim: "blurOut",
  },
  happy: {
    decor: ["star", "dotMatrix", "halo"],
    lineType: "rectBar", wordType: "star", beatType: "dotMatrix",
    shape: "star", inAnim: "scaleUp", holdAnim: "sway", outAnim: "fadeSoft",
  },
  energetic: {
    decor: ["rectBar", "cross", "hexagon", "dotMatrix"],
    lineType: "rectBar", wordType: "softRing", beatType: "cross",
    shape: "triangle", inAnim: "scaleUp", holdAnim: "pulse", outAnim: "scaleDown",
  },
  moderate: {
    decor: ["blurSpot", "star", "softRing", "thinLine"],
    lineType: "rectBar", wordType: "softRing", beatType: "rectBar",
    shape: "circle", inAnim: "slideUp", holdAnim: "breath", outAnim: "fadeSoft",
  },
};

export function normalizeAiThemeAssets(raw) {
  if (!isObj(raw)) return null;
  const meta = isObj(raw.meta) ? raw.meta : {};
  const srcLyric = isObj(raw.lyric) ? raw.lyric : isObj(raw.typography) ? raw.typography : {};
  const paletteRaw = isObj(raw.palette) ? raw.palette : isObj(raw.colors) ? raw.colors : {};
  const styleName = String(raw.styleName || raw.name || meta.styleName || "").trim().slice(0, 40);
  const moodRaw = String(raw.moodTag || meta.moodTag || "").trim().toLowerCase();
  const assets = {
    styleName: styleName || "AI 歌词主题",
    moodTag: MOOD_TAGS.includes(moodRaw) ? moodRaw : "moderate",
    intensityLevel: Math.round(
      clampNum(raw.intensityLevel === undefined ? meta.intensityLevel : raw.intensityLevel, 1, 5, 3),
    ),
    description: String(raw.description || meta.description || "").slice(0, 200),
    palette: normalizePalette(paletteRaw),
    lyric: {
      fontWeight: clampNum(srcLyric.fontWeight, 300, 800, 500),
      letterSpacing: clampNum(srcLyric.letterSpacing, -1, 8, 0),
      lineHeight: clampNum(srcLyric.lineHeight, 1.05, 1.6, 1.25),
      useGradient: srcLyric.useGradient !== false,
      gradientAngle: clampNum(srcLyric.gradientAngle, 0, 360, 90),
    },
    wordColors: normalizeWordColors(raw.wordColors),
    lyricsIcons: (Array.isArray(raw.lyricsIcons) ? raw.lyricsIcons : [])
      .filter((s) => typeof s === "string" && s.trim())
      .slice(0, 8)
      .map((s) => s.trim().toLowerCase().slice(0, 40)),
  };
  if (!assets.styleName && !assets.wordColors.length) return null;
  return assets;
}

function fallbackWordColors(lines, palette) {
  const colors = [palette.accent, palette.secondary, palette.primary, palette.ambient];
  return extractPvKeywords(lines, 10).map((word, i) => ({
    word,
    color: colors[i % colors.length],
  }));
}

/**
 * 把 AI 主题资产编排成渲染配置：装饰/粒子/弹簧/动画全部由本地按情绪与强度决定。
 * 输入只有语义（色板、词色、图标、字体度量），不信任云端给任何视觉编排。
 */
export function composePvConfig(assets, { lines = [], mood = null, userPreference = "moderate" } = {}) {
  if (!assets) return null;
  const sourceLevel = Math.max(1, Math.min(5, Number(assets.intensityLevel) || 3));
  let level = sourceLevel >= 4 ? 3 : sourceLevel === 3 ? 2 : 1;
  if (userPreference === "energetic") level = Math.min(3, level + 1);
  if (userPreference === "calm") level = Math.max(1, level - 1);

  const moodTag = MOOD_TAGS.includes(assets.moodTag) ? assets.moodTag : moodTagOf(mood);
  const motif = MOOD_MOTIFS[moodTag] || MOOD_MOTIFS.moderate;
  const iconMotifs = [];
  for (const icon of assets.lyricsIcons || []) {
    const hit = ICON_MOTIFS.find((m) => m.re.test(icon));
    if (hit && !iconMotifs.some((m) => m.shape === hit.shape)) iconMotifs.push(hit);
  }

  const decors = [];
  const usedTypes = new Set();
  const pushDecor = (decorType, opts = {}) => {
    if (!DECOR_TYPES.includes(decorType)) return;
    const d = normalizeDecor(
      {
        id: `d${decors.length + 1}`,
        decorType,
        target: opts.target || "screen",
        trigger: opts.trigger || "always",
        beatMode: opts.beatMode || "pulse",
        colorTag: opts.colorTag || "primary",
        opacity: opts.opacity,
        baseSize: opts.baseSize,
        count: opts.count,
        rotateSpeed: opts.rotateSpeed,
        pulseRange: opts.pulseRange,
        zIndex: opts.zIndex,
        randomOffset: true,
      },
      decors.length,
    );
    if (!d) return;
    decors.push(d);
    usedTypes.add(d.decorType);
  };

  // 基础构图：环境光斑 + 星点 + 行/词/节拍定位
  pushDecor("blurSpot", {
    target: "screen", trigger: "always", colorTag: "primary",
    opacity: 0.16 + level * 0.02, baseSize: 150 + level * 30, count: 1,
    pulseRange: 0.2 + level * 0.04, zIndex: 0,
  });
  pushDecor("star", {
    target: "screen", trigger: "always", colorTag: "secondary",
    opacity: 0.16 + level * 0.02, baseSize: 2.2 + level * 0.4,
    count: 3 + level * 2, rotateSpeed: 0.03, pulseRange: 0.28, zIndex: 0,
  });
  pushDecor(motif.lineType, {
    target: "currentLine", trigger: "lyricActive", colorTag: "primary",
    opacity: 0.18 + level * 0.02, baseSize: 110 + level * 20, count: 1, zIndex: 0,
  });
  pushDecor(motif.wordType, {
    target: "currentWord", trigger: "lyricActive", colorTag: "accent",
    opacity: 0.26 + level * 0.02, baseSize: 38 + level * 4,
    count: 1, pulseRange: 0.18, zIndex: 1,
  });
  pushDecor(motif.beatType, {
    target: "screen", trigger: "beat", colorTag: "accent",
    opacity: 0.2 + level * 0.02, baseSize: 70 + level * 15,
    count: level >= 3 ? 2 : 1, rotateSpeed: 0.02, zIndex: 0,
  });

  // 图标母题：只作为装饰类型/粒子形状来源
  iconMotifs.slice(0, 2).forEach((m, i) => {
    pushDecor(m.decor[0], {
      target: i === 0 ? "screen" : "currentLine",
      trigger: i === 0 ? "always" : "lyricActive",
      colorTag: i === 0 ? "secondary" : "accent",
      opacity: 0.16 + level * 0.02,
      baseSize: 90 + i * 30,
      count: 1,
      zIndex: 0,
    });
  });

  // 保证至少 5 条、3 种类型，避免画面单薄
  if (usedTypes.size < 3 || decors.length < 5) {
    pushDecor("dotMatrix", {
      target: "screen", trigger: "always", colorTag: "ambient",
      opacity: 0.16, baseSize: 60, count: 1, zIndex: 0,
    });
  }
  if (decors.length < 5) {
    pushDecor("halo", {
      target: "currentLine", trigger: "lyricActive", colorTag: "secondary",
      opacity: 0.18, baseSize: 130, count: 1, zIndex: 0,
    });
  }

  const emitters = [];
  const pushEmitter = (shape, opts = {}) => {
    emitters.push({
      id: `e${emitters.length + 1}`,
      shape: EMITTER_SHAPES.includes(shape) ? shape : "circle",
      target: opts.target || "screen",
      trigger: opts.trigger || "always",
      spawnRate: opts.spawnRate,
      lifeTime: opts.lifeTime,
      lifeTimeCurve: "easeOut",
      speed: opts.speed,
      angleRange: opts.angleRange,
      sizeMin: opts.sizeMin,
      sizeMax: opts.sizeMax,
      opacityCurve: "easeOut",
      rotateRange: [-90, 90],
      scaleCurve: "shrink",
      colorTag: opts.colorTag || "accent",
      zIndex: opts.zIndex === undefined ? 1 : opts.zIndex,
      burst: opts.burst || null,
      orbit: opts.orbit || null,
    });
  };

  pushEmitter(iconMotifs[0]?.shape || motif.shape, {
    target: "currentWord", trigger: "lyricActive", colorTag: "accent",
    spawnRate: 2.5 + level, lifeTime: 1.8, speed: 22 + level * 8,
    angleRange: [-70, 70], sizeMin: 1.6, sizeMax: 4.2, zIndex: 1,
    burst: level >= 3 ? { count: 10, interval: 2.4, once: false } : null,
    orbit: level >= 3 ? { radius: 56, speed: 0.35 } : null,
  });
  pushEmitter(iconMotifs[1]?.shape || motif.shape, {
    target: "currentLine", trigger: "beat", colorTag: "secondary",
    spawnRate: 3 + level, lifeTime: 2.2, speed: 36,
    angleRange: [-40, 40], sizeMin: 1.8, sizeMax: 5, zIndex: 1,
  });
  if (level >= 2) {
    pushEmitter(level >= 3 ? "star" : "circle", {
      target: "screen", trigger: "always", colorTag: "primary",
      spawnRate: 1.8 + level * 0.6, lifeTime: 3, speed: 18,
      angleRange: [-180, 180], sizeMin: 1.4, sizeMax: 3.6, zIndex: 0,
    });
  }

  const maxDecor = level >= 3 ? 10 : 8;
  const raw = {
    lyric: {
      fontWeight: assets.lyric.fontWeight,
      letterSpacing: assets.lyric.letterSpacing,
      lineHeight: assets.lyric.lineHeight,
      tintPrimary: "primary",
      tintSecondary: "secondary",
      tintTertiary: level >= 2 ? "accent" : "ambient",
      glowTint: level >= 2 ? "accent" : "primary",
      glowRadius: 4 + level * 2,
      useGradient: assets.lyric.useGradient,
      gradientAngle: assets.lyric.gradientAngle,
      inAnim: motif.inAnim,
      holdAnim: motif.holdAnim,
      outAnim: motif.outAnim,
      charAnim: false,
      charDelay: 24,
      charRotateRange: [0, 0],
      charSwingRange: [0, 0],
      flowSpeed: 0.05 + level * 0.07,
      flowMode: "hue",
      beatPulse: level >= 2,
      pulseScaleRange: [1, 1.02 + level * 0.03],
      easingType: "spring",
      intensityCap: Math.min(0.4, 0.32 + level * 0.02),
    },
    springSetting: {
      stiffness: [0, 180, 210, 250][level],
      damping: [0, 24, 21, 18][level],
      avoidSnap: true,
      useRealDeltaTime: true,
    },
    decors: decors.slice(0, maxDecor),
    emitters,
    wordBlocks: [],
    palette: assets.palette,
    wordColors: assets.wordColors.length >= 3
      ? assets.wordColors
      : [
          ...assets.wordColors,
          ...fallbackWordColors(lines, assets.palette).filter(
            (w) => !assets.wordColors.some((a) => a.word.toLowerCase() === w.word.toLowerCase()),
          ),
        ],
    performance: {
      grade: level >= 3 ? "high" : "medium",
      maxActiveParticle: level >= 3 ? 150 : 90,
      maxDecor,
      cullDistance: level >= 3 ? 2200 : 1700,
    },
    meta: {
      styleName: assets.styleName,
      moodTag,
      intensityLevel: sourceLevel,
      description: assets.description,
    },
  };
  return normalizePvConfig(raw);
}

// ================= 输入参数 =================
const moodTagOf = (m) => {
  if (!m) return "moderate";
  const v = Number(m.valence);
  const a = Number(m.arousal);
  const e = Number(m.energy);
  const bpm = Number(m.tempo) || 0;
  if ((e > 0.72 || bpm > 128) && a > 0.62) return "energetic";
  if (v < 0.34) return "sad";
  if (v > 0.66 && a > 0.52) return "happy";
  if (v > 0.56 && a < 0.55) return "romantic";
  if (a < 0.4 && e < 0.45) return "calm";
  return "moderate";
};

const STOP_WORDS = new Set(
  "我们 你们 他们 她们 自己 这个 那个 什么 怎么 没有 就是 可以 因为 所以 如果 这样 那样 时候 一个 一些 已经 还是 但是 然后 现在 知道 感觉 真的 不会 不要 只能 不是 一样 所有 每个 一起 一直 一定 曾经 为何 如何 是我 是你 the and you for with that this have from your not but all can just".split(
    /\s+/,
  ),
);

export function extractPvKeywords(lines, limit = 8) {
  const text = (lines || []).map((l) => String(l.text || "")).join(" ");
  const freq = new Map();
  const bump = (w) => {
    if (!w || STOP_WORDS.has(w)) return;
    freq.set(w, (freq.get(w) || 0) + 1);
  };
  const cjkRe = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
  let m;
  while ((m = cjkRe.exec(text))) {
    const chars = Array.from(m[0]);
    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i + n <= chars.length; i++) bump(chars.slice(i, i + n).join(""));
    }
  }
  const lower = text.toLowerCase();
  const enRe = /[a-z][a-z'’-]{2,}/g;
  while ((m = enRe.exec(lower))) bump(m[0]);
  const sorted = Array.from(freq.entries()).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
  // 贪心去重叠：滑窗会产出大量共享双字的词，避免同时输出
  const picked = [];
  const bigrams = (w) => {
    const out = [];
    for (let i = 0; i + 1 < w.length; i++) out.push(w.slice(i, i + 2));
    return out;
  };
  for (const [word] of sorted) {
    if (picked.length >= limit) break;
    const grams = bigrams(word);
    const clash = picked.some((p) => {
      if (p.includes(word) || word.includes(p)) return true;
      const pg = bigrams(p);
      return grams.some((g) => pg.includes(g));
    });
    if (!clash) picked.push(word);
  }
  return picked;
}

function hueName(hex) {
  const c = String(hex || "").trim();
  const m = c.match(/^#?([0-9a-f]{6})$/i);
  if (!m) return "";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 24) return "中性灰";
  let h = 0;
  if (max === r) h = ((g - b) / (max - min)) % 6;
  else if (max === g) h = (b - r) / (max - min) + 2;
  else h = (r - g) / (max - min) + 4;
  h = (h * 60 + 360) % 360;
  if (h < 20 || h >= 340) return "红粉";
  if (h < 50) return "暖橙";
  if (h < 70) return "明黄";
  if (h < 160) return "青绿";
  if (h < 200) return "湖蓝";
  if (h < 255) return "冷蓝";
  if (h < 290) return "紫罗兰";
  return "品红";
}

// 把歌词文本、歌名和情绪摘要送给模型。
// 词级时间、装饰、粒子、动画都不上传，云端不需要也不允许编排。
export function buildPvAiInput({ song, lines, mood, palette, userPreference } = {}) {
  const src = Array.isArray(lines) ? lines : [];
  const lyricsText = src
    .map((l) => String(l.text || "").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
  const energy = Number(mood && mood.energy);
  const pref =
    userPreference === "calm" || userPreference === "energetic" ? userPreference : "moderate";
  const colors = Array.isArray(palette) ? palette.filter(Boolean) : [];
  return {
    songTitle: String(song?.name || ""),
    artist: String(song?.artist || ""),
    isPureMusic: !lyricsText,
    lyricsText,
    moodTag: moodTagOf(mood),
    tempo: Math.round(Number(mood?.tempo) || 0),
    energy: Number.isFinite(energy) ? Math.round(energy * 100) / 100 : 0.5,
    valence: Math.round((Number(mood?.valence) || 0.5) * 100) / 100,
    keywords: extractPvKeywords(src, 10),
    userPreference: pref,
    coverColorHint: colors.map(hueName).filter(Boolean).join(" / "),
  };
}

// ================= 本地词块生成 =================
// 词块（行时间轴、情绪、逐行动效）全部由前端计算，云端不参与。
const AUTO_EMO_RULES = [
  {
    hint: "burst",
    re: /(喊|叫|炸|燃|崩|碎|疯|死|痛|杀|一半|不想要|burn|scream|break|crash|drown|lose)/i,
  },
  {
    hint: "whisper",
    re: /(泪|哭|睡|梦|夜|雨|风|静|孤单|轻声|慢慢|whisper|tears|cry|sleep|dream|night|rain|soft|low)/i,
  },
  {
    hint: "highlight",
    re: /(爱|恨|想|念|心|光|星|永远|love|hate|miss|heart|light|star|always|mind)/i,
  },
];

const AUTO_EMO_ANIM = {
  burst: { inAnim: "scaleUp", holdAnim: "pulse", outAnim: "scaleDown", beat: true },
  highlight: { inAnim: "slideUp", holdAnim: "pulse", outAnim: "fadeSoft", beat: true },
  whisper: { inAnim: "blurIn", holdAnim: "breath", outAnim: "blurOut", beat: false },
};

/**
 * 按歌词行生成 wordBlocks。
 * lines: [{ time(ms), text }]；config.meta.intensityLevel 参与节奏判断。
 * 只给有情绪差异的行写入 inAnim/holdAnim/outAnim，其余行沿用 lyric 全局样式。
 */
export function buildAutoWordBlocks(lines, config) {
  const src = Array.isArray(lines) ? lines : [];
  const rows = [];
  src.forEach((l, i) => {
    if (!l) return;
    const text = String(l.text || "").trim();
    if (!text) return;
    // 跳过 [00:00] / (旁白) 这类标注行
    if (/^[\[(（【].*[\])）】]$/.test(text)) return;
    const start = Math.max(0, Number(l.time) || 0) / 1000;
    let next = start + 6;
    for (let j = i + 1; j < src.length; j++) {
      const t = Number(src[j] && src[j].time);
      if (Number.isFinite(t)) {
        next = t / 1000;
        break;
      }
    }
    const end = Math.min(start + 12, Math.max(start + 0.9, next - 0.04));
    rows.push({ text, start, end });
  });
  if (!rows.length) return [];

  const keywords = extractPvKeywords(src, 10);
  const level = Math.max(1, Math.min(3, Number(config?.meta?.intensityLevel) || 2));
  return rows.slice(0, 300).map((r, i) => {
    let score = 0;
    for (const rule of AUTO_EMO_RULES) {
      if (!rule.re.test(r.text)) continue;
      score += rule.hint === "burst" ? 2 : 1;
    }
    if (keywords.some((k) => k.length >= 2 && r.text.includes(k))) score += 1;
    if (/[!?！？…]$/.test(r.text)) score += 1;
    if (r.text.length <= 4) score -= 1;
    if (level >= 3 && i % 4 === 0) score += 1;

    let hint = "normal";
    if (score >= 2) hint = "burst";
    else if (score >= 1) hint = "highlight";
    else if (r.text.length <= 6) hint = "whisper";

    const anim = AUTO_EMO_ANIM[hint];
    const block = {
      id: `w${i + 1}`,
      text: r.text.slice(0, 160),
      startTime: r.start,
      endTime: r.end,
      emotionHint: hint,
      beatScaleEnable: !!anim?.beat,
      lyricOverride: {},
      bindDecorIds: [],
      bindEmitterIds: [],
    };
    if (anim) {
      block.inAnim = anim.inAnim;
      block.holdAnim = anim.holdAnim;
      block.outAnim = anim.outAnim;
    }
    return block;
  });
}

// ================= 歌词文字样式 =================
const IN_DUR = { fadeSoft: 520, scaleUp: 560, slideUp: 520, slideLeft: 520, blurIn: 620 };
const HOLD_DUR = { breath: 3200, static: 0, sway: 3600, pulse: 1800 };
const OUT_DUR = { fadeSoft: 380, scaleDown: 420, slideDown: 420, slideRight: 420, blurOut: 480 };

// 文字动画禁用欠阻尼回弹：按刚度/阻尼换算到「近临界阻尼」的时长，只会更快更稳
function springDur(spring, base) {
  const s = Math.max(60, Number(spring?.stiffness) || 220);
  const d = Math.max(5, Number(spring?.damping) || 20);
  const k = Math.sqrt(220 / s) * Math.pow(20 / d, 0.35);
  return Math.round(Math.min(1200, Math.max(200, base * k)));
}

function writeTextVars(el, l, spring) {
  el.style.setProperty("--aipv-in-anim", `aipv-in-${l.inAnim}`);
  el.style.setProperty(
    "--aipv-hold-anim",
    l.holdAnim === "static" ? "none" : `aipv-hold-${l.holdAnim}`,
  );
  el.style.setProperty("--aipv-in-dur", `${springDur(spring, IN_DUR[l.inAnim] || 520)}ms`);
  el.style.setProperty("--aipv-hold-dur", `${HOLD_DUR[l.holdAnim] || 3200}ms`);
  el.style.setProperty("--aipv-out-anim", `aipv-out-${l.outAnim}`);
  el.style.setProperty("--aipv-out-dur", `${springDur(spring, OUT_DUR[l.outAnim] || 420)}ms`);
  el.style.setProperty("--aipv-weight", String(l.fontWeight));
  el.style.setProperty("--aipv-spacing", `${l.letterSpacing}px`);
  el.style.setProperty("--aipv-glow", `${l.glowRadius}px`);
  el.style.setProperty("--aipv-line-height", String(l.lineHeight));
  el.style.setProperty("--aipv-char-delay", String(l.charDelay || 24));
  const rot = Math.max(Math.abs(l.charRotateRange[0]), Math.abs(l.charRotateRange[1]));
  const swing = Math.max(Math.abs(l.charSwingRange[0]), Math.abs(l.charSwingRange[1]));
  el.style.setProperty("--aipv-ch-rot-max", String(rot));
  el.style.setProperty("--aipv-ch-swing-max", String(swing));
}

const TEXT_VARS = [
  "--aipv-in-anim",
  "--aipv-hold-anim",
  "--aipv-in-dur",
  "--aipv-hold-dur",
  "--aipv-out-anim",
  "--aipv-out-dur",
  "--aipv-weight",
  "--aipv-spacing",
  "--aipv-glow",
  "--aipv-line-height",
  "--aipv-char-delay",
  "--aipv-ch-rot-max",
  "--aipv-ch-swing-max",
];

export function applyPvAiTextStyle(root, config, palette) {
  if (!root) return;
  if (!config) {
    root.classList.remove("aipv-text", "aipv-grad", "aipv-char");
    [...TEXT_VARS, "--aipv-c1", "--aipv-c2", "--aipv-c3", "--aipv-glow-color", "--aipv-grad-angle", "--aipv-grad-pos"].forEach(
      (k) => root.style.removeProperty(k),
    );
    return;
  }
  const l = config.lyric;
  root.classList.add("aipv-text");
  root.classList.toggle("aipv-grad", l.useGradient === true);
  root.classList.toggle("aipv-char", l.charAnim === true);
  writeTextVars(root, l, config.springSetting);
  if (palette) {
    const pick = (tag, fb) => palette[tag] || palette[fb] || "#a78bfa";
    root.style.setProperty("--aipv-c1", pick(l.tintPrimary, "primary"));
    root.style.setProperty("--aipv-c2", pick(l.tintSecondary, "secondary"));
    root.style.setProperty("--aipv-c3", pick(l.tintTertiary, "ambient"));
    root.style.setProperty("--aipv-glow-color", pick(l.glowTint, "primary"));
  }
  root.style.setProperty("--aipv-grad-angle", `${l.gradientAngle}deg`);
  root.style.setProperty("--aipv-grad-pos", "50%");
}

// ================= DOM 渲染层 =================
// 装饰与粒子全部用 DOM + CSS 动画渲染：动画交给合成器，不再每帧重绘 Canvas。
// 装饰只在换行 / 尺寸变化时重新定位；粒子出生后由 CSS 关键帧自行飞行。
export class AiPvLayer {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.maxDpr = opts.maxDpr || 1.5;
    this.config = null;
    this.palette = {
      primary: "#a78bfa",
      secondary: "#7dd3fc",
      accent: "#ffd166",
      ambient: "#9aa4c0",
    };
    this._w = 0;
    this._h = 0;
    this._raf = 0;
    this._last = 0;
    this._t = 0;
    this._beat = 0;
    this._lastBeat = 0;
    this._bassSmooth = 0;
    this._midSmooth = 0;
    this._trebleSmooth = 0;
    this._bands = { level: 0, bass: 0, treble: 0 };
    this._decors = [];
    this._emitters = [];
    this._particles = [];
    this._rect = null;
    this._wordRect = null;
    // 行级长条单独跟随当前词块（riser / scatter），其它行装饰仍贴整行
    this._barRect = null;
    this._pos = 0;
    this._lineActive = false;
    this._lyricRoot = null;
    this._segKey = "";
    this._lineEl = null;
    this._layoutPending = false;
    // 文字节拍缩放的最近写入值，变化很小就不写 DOM
    this._beatScaleWritten = 1;
    // 装饰层：插在 canvas 之后，隐藏 canvas
    this.root = null;
    if (canvas?.parentNode) {
      const layer = document.createElement("div");
      layer.className = "aipv-layer";
      canvas.parentNode.insertBefore(layer, canvas.nextSibling);
      canvas.style.display = "none";
      this.root = layer;
    }
    this._ro = new ResizeObserver(() => this.resize());
    if (this.root) this._ro.observe(this.root);
    else if (canvas) this._ro.observe(canvas);
    this.resize();
  }

  setLyricRoot(root) {
    this._lyricRoot = root || null;
  }

  setPalette(p) {
    const next = { ...this.palette };
    for (const key of COLOR_TAGS) {
      if (p && p[key]) next[key] = String(p[key]);
    }
    this.palette = next;
    // 暗角 / 环境色随色板变化
    if (this.root) this.root.style.setProperty("--aipv-ambient", next.ambient);
    // 已存在的装饰直接换色，不必重建 DOM
    for (const rec of this._decorEls || []) {
      if (rec.el._shape) {
        rec.el._shape.style.color = next[rec.spec.colorTag] || next.primary;
      }
    }
  }

  setConfig(config) {
    this.config = config || null;
    this._clearParticles();
    this._beat = 0;
    this._segKey = "";
    if (!config) {
      this._decors = [];
      this._emitters = [];
      this._bindDecor = new Map();
      this._bindEmitter = new Map();
      this._blockById = new Map();
      this._currentBlock = null;
      this._wordRect = null;
      this._barRect = null;
      this._clearParticles();
      if (this.root) this.root.innerHTML = "";
      this._lastStyledEl && this._resetInline(this._lastStyledEl);
      this._lastStyledEl = null;
      return;
    }
    const grade = config.performance.grade;
    // safePadding: [上, 右, 下, 左]，屏幕级装饰与粒子不越出安全区
    const sp = config.safePadding || [12, 12, 12, 12];
    this._pad = { t: sp[0], r: sp[1], b: sp[2], l: sp[3] };
    const maxDecor = Math.min(config.decors.length, config.performance.maxDecor || 12);
    this._decors = config.decors.slice(0, maxDecor).map((d, i) => ({
      spec: d,
      phase: (i * 1.7) % (Math.PI * 2),
      dx: d.randomOffset ? (((i * 37) % 17) / 17 - 0.5) * 0.6 : 0,
      dy: d.randomOffset ? (((i * 53) % 19) / 19 - 0.5) * 0.6 : 0,
    }));
    this._emitters = config.emitters.map((spec, i) => ({
      spec,
      acc: 0,
      timer: spec.burst ? spec.burst.interval : 0,
      pending: 0,
      angle: (i * 2.1) % (Math.PI * 2),
    }));
    // 词块绑定：bindDecorIds / bindEmitterIds 以及 target 直接写词块 id
    this._blockById = new Map(config.wordBlocks.map((b) => [b.id, b]));
    this._bindDecor = new Map();
    this._bindEmitter = new Map();
    for (const b of config.wordBlocks) {
      for (const id of b.bindDecorIds) this._bindDecor.set(id, b);
      for (const id of b.bindEmitterIds) this._bindEmitter.set(id, b);
    }
    this._currentBlock = null;
    this._wordRect = null;
    this._barRect = null;
    this._levelSmooth = 0;
    this._flowTick = 0;
    // 低性能档只保留基础光斑呼吸，粒子聚合为单发射器并大幅降频
    if (grade === "low") {
      this._decors = this._decors.filter((d) =>
        ["blurSpot", "thinLine", "softRing"].includes(d.spec.decorType),
      );
      this._emitters = this._emitters.slice(0, 1).map((em) => ({
        ...em,
        spec: { ...em.spec, spawnRate: Math.min(3, em.spec.spawnRate), orbit: null, burst: null },
      }));
    }
    // 装饰实例分配：先保证每条装饰至少 1 份，再按类型上限轮转加量。
    // 之前按顺序贪心分配，count 大的星光一上来就吃光预算，后面的装饰直接 0 份不可见。
    const COUNT_CAP = {
      star: 8,
      dotMatrix: 6,
      triangle: 4,
      hexagon: 4,
      softRing: 3,
      halo: 3,
      thinLine: 3,
      rectBar: 3,
      cross: 3,
      cube: 2,
      spiral: 2,
      gridPlane: 2,
      waveLine: 2,
      blurSpot: 2,
    };
    let budget = grade === "low" ? 6 : 24;
    for (const d of this._decors) d.count = 1;
    budget -= this._decors.length;
    let grew = true;
    while (budget > 0 && grew) {
      grew = false;
      for (const d of this._decors) {
        if (budget <= 0) break;
        const cap = Math.max(1, Math.min(COUNT_CAP[d.spec.decorType] || 4, d.spec.count || 1));
        if (d.count < cap) {
          d.count += 1;
          budget -= 1;
          grew = true;
        }
      }
    }
    this._rebuildDecors();
    this._applyTextForPosition(true);
    if (this._lastStyledEl && this._lastStyledEl.isConnected) this._applyInline(this._lastStyledEl);
  }

  resize() {
    const el = this.root || this.canvas;
    if (!el) return;
    const w = el.clientWidth || 0;
    const h = el.clientHeight || 0;
    if (w === this._w && h === this._h) return;
    this._w = w;
    this._h = h;
    // 尺寸变了要重新量当前行
    this._rectKey = null;
    this._scheduleLayout();
  }

  setBands(p) {
    const bands = p || {};
    const bass = Number(bands.bass) || 0;
    this._bands = {
      level: Number(bands.level) || 0,
      bass,
      treble: Number(bands.treble) || 0,
    };
    const smooth = Number(this.config?.audioSmooth);
    const k = 0.25 + (1 - (Number.isFinite(smooth) ? smooth : 0.5)) * 0.5;
    this._bassSmooth += (bass - this._bassSmooth) * k;
    this._midSmooth += ((Number(bands.mid) || 0) - this._midSmooth) * k;
    this._trebleSmooth += ((Number(bands.treble) || 0) - this._trebleSmooth) * k;
    this._levelSmooth = (this._levelSmooth || 0) + ((Number(bands.level) || 0) - (this._levelSmooth || 0)) * k;
    const now = performance.now();
    if (bass - this._bassSmooth > 0.055 && now - this._lastBeat > 220) {
      this._lastBeat = now;
      this._beat = 1;
    }
  }

  setActiveRect(rect, key) {
    // riser / scatter 每个字块都会触发同步；同一行（key 相同）只取一次目标，
    // 避免装饰条在一行里追着字块跑、还没到位就被下一块带走
    if (key) {
      if (key === this._rectKey && this._rect) return;
      this._rectKey = key;
    }
    const prev = this._rect;
    this._rect = rect || null;
    // 歌词行矩形基本不变时不重复排版，减少 DOM 写入
    const moved =
      !prev ||
      !this._rect ||
      Math.abs(prev.x - this._rect.x) > 1 ||
      Math.abs(prev.y - this._rect.y) > 1 ||
      Math.abs(prev.w - this._rect.w) > 1 ||
      Math.abs(prev.h - this._rect.h) > 1;
    if (moved) this._scheduleLayout();
  }

  // 行级长条的跟随目标：riser / scatter 里跟当前词块，词块一换就平滑滑过去
  setActiveBarRect(rect) {
    const next = rect && rect.w > 0 ? rect : null;
    const prev = this._barRect;
    this._barRect = next;
    const moved =
      !prev !== !next ||
      (prev &&
        next &&
        (Math.abs(prev.x - next.x) > 1 ||
          Math.abs(prev.y - next.y) > 1 ||
          Math.abs(prev.w - next.w) > 1 ||
          Math.abs(prev.h - next.h) > 1));
    if (moved) this._scheduleLayout();
  }

  // 当前正在唱的词（flow 模式由 FlowLyric 实测词 span），让 currentWord 装饰真正贴住它
  setActiveWordRect(rect) {
    const next = rect && rect.w > 0 ? rect : null;
    const prev = this._wordRect;
    this._wordRect = next;
    const moved =
      !prev ||
      !next ||
      Math.abs(prev.x - next.x) > 1 ||
      Math.abs(prev.y - next.y) > 1 ||
      Math.abs(prev.w - next.w) > 1;
    if (moved) this._scheduleLayout();
  }

  setPosition(seconds) {
    this._pos = Number(seconds) || 0;
    const prev = this._currentBlock?.id || "";
    this._applyTextForPosition(false);
    // 词块切换时装饰的显隐/位置会变，其他时候不重复排版
    if ((this._currentBlock?.id || "") !== prev) this._scheduleLayout();
  }

  // 歌词行切换：清理上一行内联覆盖，应用当前词块差异
  setActiveLine({ el, active = true, posMs } = {}) {
    if (Number.isFinite(posMs)) this.setPosition(posMs / 1000);
    this._lineActive = !!active;
    const nextEl = active ? el || null : null;
    if (this._lastStyledEl && this._lastStyledEl !== nextEl) {
      this._resetInline(this._lastStyledEl);
      this._leave(this._lastStyledEl);
    }
    this._lastStyledEl = nextEl;
    this._lineEl = nextEl;
    this._scheduleLayout();
    if (nextEl) this._applyInline(nextEl);
    else if (!active) this._currentBlock = null;
    // active 但没有 el（flow 模式由 FlowLyric 自己渲染词 span）：保留 setPosition 算出的词块
  }

  start() {
    if (this._raf) return;
    // 歌词页刚打开时尺寸可能还没同步，启动前再量一次
    this.resize();
    this._layoutDecors();
    this.root?.classList.add("is-live");
    this._last = 0;
    this._raf = requestAnimationFrame(this._tick);
  }

  pause() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this.root?.classList.remove("is-live");
    // 暂停时停发粒子，已出生的粒子由 CSS 动画自然结束
  }

  destroy() {
    this.pause();
    this._ro?.disconnect();
    this._ro = null;
    this._lastStyledEl && this._resetInline(this._lastStyledEl);
    this._lastStyledEl = null;
    this._lineEl = null;
    this._clearParticles();
    if (this.root) {
      this.root.innerHTML = "";
      this.root.remove();
      this.root = null;
    }
    if (this.canvas) this.canvas.style.display = "";
    this.config = null;
    this.canvas = null;
  }

  // ---------- 文字 ----------
  _lyricAt(pos) {
    const cfg = this.config;
    if (!cfg) return null;
    let base = cfg.lyric;
    if (cfg.timelineSegments.length && cfg.segmentStyles.length) {
      for (const seg of cfg.timelineSegments) {
        if (pos >= seg.startTime && pos < seg.endTime) {
          const style = cfg.segmentStyles.find((s) => s.id === seg.styleId);
          if (style) base = normalizeLyric(style.lyric, base);
          break;
        }
      }
    }
    const block = this._findWordBlock(pos);
    if (block && isObj(block.lyricOverride) && Object.keys(block.lyricOverride).length) {
      base = normalizeLyric({ ...base, ...block.lyricOverride }, base);
    }
    return { lyric: base, block };
  }

  _findWordBlock(pos) {
    const blocks = this.config?.wordBlocks;
    if (!blocks || !blocks.length) return null;
    for (const b of blocks) {
      if (pos >= b.startTime && pos <= b.endTime) return b;
    }
    return null;
  }

  _applyTextForPosition(force) {
    const cfg = this.config;
    if (!cfg || !this._lyricRoot) return;
    const { lyric, block } = this._lyricAt(this._pos);
    this._currentBlock = block || null;
    const key = [
      lyric.inAnim,
      lyric.holdAnim,
      lyric.fontWeight,
      lyric.letterSpacing,
      lyric.glowRadius,
      lyric.lineHeight,
      lyric.charAnim,
      lyric.charDelay,
      lyric.useGradient ? 1 : 0,
      lyric.tintPrimary,
      lyric.tintSecondary,
      lyric.tintTertiary,
      lyric.glowTint,
      lyric.beatPulse ? 1 : 0,
      lyric.flowSpeed,
      lyric.flowMode,
      lyric.charRotateRange.join(","),
      lyric.charSwingRange.join(","),
      lyric.pulseScaleRange.join(","),
    ].join("|");
    if (!force && key === this._segKey) return;
    this._segKey = key;
    // 段落切换时镜头色温缓慢漂移，整层装饰一起变
    if (this.root) {
      let h = 7;
      for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
      this.root.style.setProperty("--aipv-seg-hue", `${h % 41 - 20}deg`);
      this.root.style.setProperty("--aipv-seg-sat", (0.88 + (h % 13) / 28).toFixed(2));
    }
    writeTextVars(this._lyricRoot, lyric, cfg.springSetting);
    if (this._lastStyledEl) this._applyInline(this._lastStyledEl);
  }

  _applyInline(el) {
    const info = this._lyricAt(this._pos);
    if (!el || !info) return;
    const { lyric, block } = info;
    this._lastLyric = lyric;
    this._currentBlock = block || null;
    writeTextVars(el, lyric, this.config.springSetting);
    el.classList.toggle("aipv-emo-highlight", block?.emotionHint === "highlight");
    el.classList.toggle("aipv-emo-whisper", block?.emotionHint === "whisper");
    el.classList.toggle("aipv-emo-burst", block?.emotionHint === "burst");
    el.classList.toggle("aipv-beat-scale", block?.beatScaleEnable === true);
    if (lyric.charAnim) this._splitChars(el, lyric);
    else this._unsplitChars(el);
  }

  _resetInline(el) {
    TEXT_VARS.forEach((k) => el.style.removeProperty(k));
    el.classList.remove(
      "aipv-emo-highlight",
      "aipv-emo-whisper",
      "aipv-emo-burst",
      "aipv-beat-scale",
    );
    this._unsplitChars(el);
  }

  // 退场：套用配置里的 outAnim，结束后自动摘掉，不影响后续复用
  _leave(el) {
    const lyric = this._lastLyric;
    if (!lyric || !el?.classList) return;
    const dur = springDur(this.config?.springSetting, OUT_DUR[lyric.outAnim] || 420);
    el.style.setProperty("--aipv-out-anim", `aipv-out-${lyric.outAnim}`);
    el.style.setProperty("--aipv-out-dur", `${dur}ms`);
    el.classList.add("aipv-leaving");
    setTimeout(() => {
      el.classList.remove("aipv-leaving");
      el.style.removeProperty("--aipv-out-anim");
      el.style.removeProperty("--aipv-out-dur");
    }, dur + 40);
  }

  // 逐字动画：只拆当前活跃行的文本节点，离开时还原原始 HTML
  _splitChars(el, lyric) {
    if (el.dataset.aipvSplit === "1" || !el.firstChild) return;
    el.dataset.aipvSplit = "1";
    el._aipvOrigHTML = el.innerHTML;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      const parent = node.parentElement;
      if (parent && parent.classList.contains("ly-trans")) continue;
      nodes.push(node);
    }
    const rotMax = Math.max(Math.abs(lyric.charRotateRange[0]), Math.abs(lyric.charRotateRange[1]));
    const swingMax = Math.max(Math.abs(lyric.charSwingRange[0]), Math.abs(lyric.charSwingRange[1]));
    let index = 0;
    for (const node of nodes) {
      const frag = document.createDocumentFragment();
      for (const ch of Array.from(node.nodeValue)) {
        const span = document.createElement("span");
        span.className = "aipv-ch";
        span.textContent = ch === " " ? "\u00a0" : ch;
        span.style.setProperty("--ch-i", String(index));
        const seed = ((index * 37) % 13) / 13;
        span.style.setProperty("--ch-r", `${((seed - 0.5) * 2 * rotMax).toFixed(2)}deg`);
        span.style.setProperty("--ch-x", `${((0.5 - seed) * 2 * swingMax).toFixed(2)}em`);
        index += 1;
        frag.appendChild(span);
      }
      node.parentNode?.replaceChild(frag, node);
    }
  }

  _unsplitChars(el) {
    if (el._aipvOrigHTML == null) return;
    el.innerHTML = el._aipvOrigHTML;
    el._aipvOrigHTML = null;
    delete el.dataset.aipvSplit;
  }

  // ---------- 主循环 ----------
  _tick = (ts) => {
    if (!this.config) {
      this._raf = 0;
      return;
    }
    const dt = this._last ? Math.min(0.05, (ts - this._last) / 1000) : 0.016;
    this._last = ts;
    this._t += dt;
    this._beat *= Math.exp(-dt * 6);
    this._syncTextDynamics();
    this._syncSpin();
    this._syncDecorPulse();
    this._syncCamera();
    this._smoothDecors(dt);
    this._tickParticles(dt);
    this._raf = requestAnimationFrame(this._tick);
  };

  // 装饰自转随低频能量 / 鼓点加速：只改动画播放速率，动画仍在合成器上跑
  _syncSpin() {
    const bass = Math.min(1, Math.max(0, this._bassSmooth || 0));
    const boost = 1 + bass * 2 + this._beat * 2.2;
    for (const rec of this._decorEls || []) {
      const anim = rec.el._spinAnim;
      if (!anim) continue;
      if (Math.abs(anim.playbackRate - boost) > 0.02) anim.playbackRate = boost;
    }
  }

  // 节拍缩放 + 渐变流动：只写 CSS 变量，不碰文字本身的 animation
  _syncTextDynamics() {
    const cfg = this.config;
    const root = this._lyricRoot;
    if (!cfg || !root) return;
    const l = cfg.lyric;
    if (l.beatPulse || this._currentBlock?.beatScaleEnable) {
      const range = l.pulseScaleRange || [1, 1.2];
      const amt = Math.min(1, this._beat * 0.9 + (this._levelSmooth || 0) * 0.35);
      const next = 1 + (range[1] - 1) * amt;
      // 变化很小就不写 DOM，避免每帧触发歌词页样式重算
      if (Math.abs(next - this._beatScaleWritten) > 0.004) {
        this._beatScaleWritten = next;
        root.style.setProperty("--aipv-beat-scale", next.toFixed(3));
      }
    } else if (root.style.getPropertyValue("--aipv-beat-scale")) {
      this._beatScaleWritten = 1;
      root.style.removeProperty("--aipv-beat-scale");
    }
    if (l.useGradient && l.flowMode !== "none" && l.flowSpeed > 0 && this.config.rules.allowColorFlow) {
      const flow =
        l.flowSpeed *
        (this.config.performance.grade === "low" && this.config.rules.lowFallback.reduceFlowSpeed
          ? 0.35
          : 1);
      this._flowTick = (this._flowTick + 1) % 6;
      if (!this._flowTick) {
        if (l.flowMode === "hue") {
          const angle = (l.gradientAngle + this._t * flow * 45) % 360;
          root.style.setProperty("--aipv-grad-angle", `${angle.toFixed(1)}deg`);
        } else {
          root.style.setProperty("--aipv-grad-pos", `${((this._t * flow * 14) % 200).toFixed(1)}%`);
        }
      }
    }
  }

  _targetFor(spec) {
    const w = this._w;
    const h = this._h;
    let cx = w / 2;
    let cy = h / 2;
    let unit = Math.min(w, h);
    // riser / scatter 下所有行级装饰都跟当前词块，而不是整行
    const lineRect = spec.target === "currentWord" ? this._rect : this._barRect || this._rect;
    const needsRect = spec.target === "currentLine" || spec.target === "currentWord" || !KNOWN_TARGETS.has(spec.target);
    if (needsRect && lineRect) {
      cx = lineRect.x + lineRect.w / 2;
      cy = lineRect.y + lineRect.h / 2;
      unit = Math.max(140, lineRect.h * 5);
      if (spec.target === "currentWord" && this._wordRect) {
        cx = this._wordRect.x + this._wordRect.w / 2;
        cy = this._wordRect.y + this._wordRect.h / 2;
        unit = Math.max(90, this._wordRect.h * 4.2);
      } else if (spec.target === "currentWord") {
        cx += lineRect.w * 0.28;
      }
    }
    return {
      x: cx + (spec.offsetX / 100) * unit,
      y: cy + (spec.offsetY / 100) * unit,
      unit,
      // 行/词级目标带上实测矩形，用于让矩形条等装饰贴合歌词宽度
      rect:
        spec.target === "currentWord" && this._wordRect
          ? this._wordRect
          : needsRect && lineRect
            ? lineRect
            : null,
    };
  }

  _decorVisible(spec) {
    // 绑定词块 / target 直接写词块 id：只有该词块活跃时显示
    const boundBlock = this._bindDecor?.get(spec.id) || this._blockById?.get(spec.target);
    if (boundBlock && boundBlock !== this._currentBlock) return 0;
    if (spec.trigger === "lyricActive" && !this._lineActive) return 0;
    if (spec.trigger === "beat") return Math.min(1, 0.35 + this._beat);
    return 1;
  }

  // ---------- 装饰（DOM + CSS 动画） ----------
  _scheduleLayout() {
    if (this._layoutPending || !this.root) return;
    this._layoutPending = true;
    requestAnimationFrame(() => {
      this._layoutPending = false;
      this._layoutDecors();
    });
  }

  _clearParticles() {
    for (const p of this._particles) p.el?.remove();
    this._particles = [];
  }

  _rebuildDecors() {
    if (!this.root) return;
    this.root.textContent = "";
    this._decorEls = [];
    if (!this.config) return;
    for (const d of this._decors) {
      const count = Math.max(0, d.count ?? d.spec.count ?? 1);
      for (let i = 0; i < count; i++) {
        const el = this._makeDecorEl(d);
        if (!el) continue;
        this.root.appendChild(el);
        this._decorEls.push({ ...d, el, index: i, _count: count });
      }
    }
    this._layoutDecors();
  }

  // 装饰图形：统一 200×200 视口，线宽用 non-scaling-stroke 固定为 3px
  _decorSvg(type) {
    const stroke = (inner) =>
      `<svg viewBox="-100 -100 200 200" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="3" vector-effect="non-scaling-stroke">${inner}</svg>`;
    switch (type) {
      case "triangle":
        return stroke(`<polygon points="0,-88 76,44 -76,44" />`);
      case "hexagon":
        return stroke(`<polygon points="0,-90 78,-45 78,45 0,90 -78,45 -78,-45" />`);
      case "star": {
        const pts = [];
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
          const r = i % 2 ? 30 : 88;
          pts.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
        }
        return `<svg viewBox="-100 -100 200 200" width="100%" height="100%" fill="currentColor"><polygon points="${pts.join(" ")}" /></svg>`;
      }
      case "cube":
        return stroke(
          `<rect x="-30" y="-30" width="60" height="60"/><rect x="-14" y="-80" width="60" height="60" opacity=".5"/>`,
        );
      case "gridPlane": {
        let d = "";
        for (let i = 0; i <= 4; i++) {
          const p = -90 + (i / 4) * 180;
          d += `M-90 ${(-50 + p * 0.28).toFixed(1)}H90`;
          d += `M${p} -90L${(p * 0.55).toFixed(1)} 50`;
        }
        return stroke(`<path d="${d}" opacity=".8" />`);
      }
      case "cross":
        return stroke(`<path d="M-88 0H88M0 -88V88" />`);
      case "dotMatrix": {
        let dots = "";
        for (let ix = -1; ix <= 1; ix++) {
          for (let iy = -1; iy <= 1; iy++) {
            dots += `<circle cx="${ix * 46}" cy="${iy * 46}" r="9" fill="currentColor" stroke="none"/>`;
          }
        }
        return `<svg viewBox="-100 -100 200 200" width="100%" height="100%">${dots}</svg>`;
      }
      case "waveLine": {
        let d = "";
        for (let x = -180; x <= 180; x += 8) {
          const y = Math.sin(x / 46) * 26;
          d += `${x === -180 ? "M" : "L"}${x} ${y.toFixed(1)}`;
        }
        return `<svg viewBox="-200 -100 400 200" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="3" vector-effect="non-scaling-stroke"><path d="${d}"/></svg>`;
      }
      case "spiral": {
        let d = "";
        for (let i = 0; i <= 34; i++) {
          const p = i / 34;
          const ang = p * Math.PI * 2 * 2.6;
          const r = p * 88;
          const x = (Math.cos(ang) * r).toFixed(1);
          const y = (Math.sin(ang) * r).toFixed(1);
          d += `${i === 0 ? "M" : "L"}${x} ${y}`;
        }
        return stroke(`<path d="${d}" />`);
      }
      default:
        return "";
    }
  }

  _makeDecorEl(d) {
    const spec = d.spec;
    const el = document.createElement("div");
    el.className = `aipv-d aipv-d-${spec.decorType}`;
    el.style.zIndex = String(spec.zIndex >= 2 ? 2 : 1);
    const rot = document.createElement("div");
    rot.className = "aipv-d-rot";
    const shape = document.createElement("div");
    shape.className = "aipv-d-shape";
    shape.style.color = this.palette[spec.colorTag] || this.palette.primary;
    const type = spec.decorType;
    if (type === "blurSpot") {
      shape.style.background = "radial-gradient(circle, currentColor 0%, transparent 66%)";
      shape.style.filter = "blur(6px)";
    } else if (type === "thinLine") {
      shape.style.background = "linear-gradient(90deg, transparent, currentColor, transparent)";
    } else if (type === "softRing" || type === "halo") {
      shape.style.border = "2px solid currentColor";
      shape.style.borderRadius = "50%";
      if (type === "halo") {
        const outer = document.createElement("div");
        outer.className = "aipv-halo-outer";
        shape.appendChild(outer);
      }
    } else if (type === "rectBar") {
      shape.style.background =
        "linear-gradient(90deg, transparent, currentColor 18%, currentColor 82%, transparent)";
    } else {
      const svg = this._decorSvg(type);
      if (svg) shape.innerHTML = svg;
    }
    rot.appendChild(shape);
    el.appendChild(rot);
    el._rot = rot;
    const spin = Math.abs(spec.rotateSpeed);
    const isBar = type === "rectBar" || type === "thinLine";
    // 景深分层：越远越淡越虚，视差幅度越大
    const depth = isBar ? 0.5 : ((d.phase || 0) * 0.618) % 1;
    el._depth = depth;
    if (!isBar) {
      rot.style.filter = `blur(${(0.4 + depth * 2.6).toFixed(2)}px)`;
      rot.style.opacity = (0.55 + depth * 0.45).toFixed(2);
    }
    // 视差：用独立的 translate 属性，和定位用的 transform 互不干扰
    el.style.setProperty("--cam-x", `${((depth - 0.5) * 34).toFixed(1)}px`);
    el.style.setProperty("--cam-y", `${(((((d.phase || 0) * 1.7) % 1) - 0.5) * 26).toFixed(1)}px`);
    el.style.setProperty("--cam-dur", `${(14 + depth * 14).toFixed(1)}s`);
    // 分频驱动：不同装饰跟不同频段
    el._band = ["bass", "treble", "mid"][Math.abs(Math.round((d.phase || 0) * 10)) % 3];
    if (spin > 0.02 || !isBar) {
      // 没配旋转的装饰补一个很慢的自转，长条类保持不转
      const ph = ((d.phase || 0) % 1 + 1) % 1;
      const dur = spin > 0.02 ? 6.283 / spin : 16 + ph * 14;
      const dir =
        spin > 0.02
          ? spec.rotateSpeed < 0 ? "reverse" : "normal"
          : ph > 0.5 ? "reverse" : "normal";
      if (typeof rot.animate === "function") {
        el._spinAnim = rot.animate(
          [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
          { duration: dur * 1000, iterations: Infinity, direction: dir, easing: "linear" },
        );
      } else {
        rot.style.animation = `aipv-d-spin ${dur.toFixed(2)}s linear infinite`;
        rot.style.animationDirection = dir;
      }
    }
    if (!isBar) {
      // 所有装饰都呼吸：没配 pulseRange 的给一个很轻的默认幅度
      const amp = spec.pulseRange > 0.01 ? spec.pulseRange : 0.05;
      shape.style.setProperty("--d-pulse", String(amp));
      const dur =
        spec.beatMode === "track"
          ? Math.max(2, 6 / Math.max(0.3, spec.rotateSpeed + 0.8))
          : 6;
      shape.style.animation = `aipv-d-breath ${dur.toFixed(2)}s ease-in-out infinite`;
      shape.style.animationDelay = `-${((d.phase || 0) * 0.8).toFixed(2)}s`;
    }
    el._shape = shape;
    // 鼓点大小脉冲：长条不参与，其它按相位给不同强度
    el._noPulse = isBar;
    el._pulseK = 0.65 + (((d.phase || 0) % 1 + 1) % 1) * 0.7;
    return el;
  }

  // 镜头：几段极慢正弦叠加出漂浮感，能量越高镜头越贴近，
  // 整个装饰层一起变换，装饰自身再按景深做二次视差
  _syncCamera() {
    if (!this.root) return;
    const t = performance.now() / 1000;
    const bass = Math.min(1, Math.max(0, this._bassSmooth || 0));
    const x = Math.sin(t / 23) * 7 + Math.sin(t / 41 + 1.7) * 4;
    const y = Math.cos(t / 27) * 5 + Math.sin(t / 53 + 0.6) * 3.5;
    const rot = Math.sin(t / 61) * 0.35;
    const zoom = 1.008 + bass * 0.014 + Math.min(1, this._beat) * 0.008;
    this.root.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${rot.toFixed(
      3,
    )}deg) scale(${zoom.toFixed(4)})`;
  }

  // 低频 / 中频 / 高频分别驱动不同装饰，鼓点再统一叠一下
  _syncDecorPulse() {
    const beat = this._beat;
    for (const rec of this._decorEls || []) {
      const el = rec.el;
      const shape = el._shape;
      if (!shape || el._noPulse || !shape.style) continue;
      const band =
        el._band === "mid" ? this._midSmooth : el._band === "treble" ? this._trebleSmooth : this._bassSmooth;
      const v = Math.min(1, Math.max(0, band || 0));
      const amt = Math.min(0.32, v * 0.14 + beat * 0.16);
      const s = 1 + amt * el._pulseK;
      if (Math.abs(s - (el._lastPulse || 1)) < 0.004) continue;
      el._lastPulse = s;
      shape.style.scale = s.toFixed(3);
    }
  }

  _layoutDecors() {
    if (!this.root || !this.config || !this._w || !this._h) return;
    const cap = Math.min(0.4, Math.max(0.08, this.config.lyric.intensityCap || 0.4));
    const baseUnit = Math.min(this._w, this._h);
    const pad = this._pad || { t: 0, r: 0, b: 0, l: 0 };
    for (const rec of this._decorEls || []) {
      const spec = rec.spec;
      const el = rec.el;
      const vis = this._decorVisible(spec);
      if (vis <= 0) {
        el.style.display = "none";
        continue;
      }
      el.style.display = "";
      let alpha = Math.min(cap, spec.opacity * vis);
      if (this.config.performance.grade === "low") alpha *= 0.6;
      el.style.opacity = alpha.toFixed(3);
      const { x, y, unit, rect } = this._targetFor(spec);
      let ox = x;
      let oy = y;
      // 屏幕级装饰没给偏移时，用相位散到画面各处
      if (spec.target === "screen" && !spec.offsetX && !spec.offsetY) {
        const k = ((rec.phase || 0) / (Math.PI * 2)) % 1;
        const gx = (k * 1.618 + 0.17) % 1;
        const gy = (k * 2.414 + 0.31) % 1;
        ox = pad.l + Math.max(0, this._w - pad.l - pad.r) * (0.18 + 0.64 * gx);
        oy = pad.t + Math.max(0, this._h - pad.t - pad.b) * (0.2 + 0.6 * gy);
      }
      // 同一条装饰按圆周铺开多份
      const count = Math.max(1, rec._count || 1);
      const ang = (rec.index / count) * Math.PI * 2 + (rec.phase || 0);
      const spread = count > 1 ? unit * (0.06 + Math.min(rec.index, 6) * 0.035) : 0;
      let px = ox + Math.cos(ang) * spread;
      let py = oy + Math.sin(ang) * spread;
      const size = Math.max(1, spec.baseSize * (baseUnit / 900));
      let w = size * 2;
      let h = size * 2;
      if (spec.decorType === "thinLine") {
        w = rect ? Math.max(size * 1.4, rect.w * 1.08) : size * 3.2;
        h = Math.max(2, size * 0.12);
        if (rect) {
          px = rect.x + rect.w / 2;
          py = rect.y + rect.h / 2;
        }
      } else if (spec.decorType === "rectBar") {
        if (rect) {
          // 行级长条跟住整行宽度，限制在画面内，避免逐字矩形导致来回抖动
          w = Math.min(Math.max(48, rect.w * 1.08 + 12), this._w * 0.92);
          h = Math.max(4, Math.min(10, size * 0.16));
          px = rect.x + rect.w / 2;
          py = rect.y + rect.h / 2;
        } else {
          w = Math.max(4, size * 0.22);
          h = size * 3;
        }
      } else if (spec.decorType === "blurSpot") {
        w = size * 4.8;
        h = size * 4.8;
      }
      // 行级长条对 1~2px 的采样抖动不敏感，避免看起来一直在动
      if (spec.decorType === "rectBar" || spec.decorType === "thinLine") {
        const box = rec._box;
        if (
          box &&
          Math.abs(box.px - px) < 2.5 &&
          Math.abs(box.py - py) < 2.5 &&
          Math.abs(box.w - w) < 3 &&
          Math.abs(box.h - h) < 2
        ) {
          px = box.px;
          py = box.py;
          w = box.w;
          h = box.h;
        } else {
          rec._box = { px, py, w, h };
        }
      }
      // 安全边距：中心限制在安全区内
      px = Math.min(Math.max(px, pad.l + w / 2), Math.max(pad.l + w / 2, this._w - pad.r - w / 2));
      py = Math.min(Math.max(py, pad.t + h / 2), Math.max(pad.t + h / 2, this._h - pad.b - h / 2));
      const box = { px, py, w, h };
      // 首次直接落位；之后交给统一的短时常量缓动，换行时平滑滑过去
      if (!rec._anim) {
        this._writeDecorBox(rec, box);
      } else if (
        Math.abs(box.px - rec._anim.px) > 0.2 ||
        Math.abs(box.py - rec._anim.py) > 0.2 ||
        Math.abs(box.w - rec._anim.w) > 0.2 ||
        Math.abs(box.h - rec._anim.h) > 0.2
      ) {
        rec._target = box;
      }
    }
  }

  _writeDecorBox(rec, box) {
    rec.el.style.width = box.w.toFixed(1) + "px";
    rec.el.style.height = box.h.toFixed(1) + "px";
    rec.el.style.transform = `translate3d(${(box.px - box.w / 2).toFixed(1)}px, ${(box.py - box.h / 2).toFixed(1)}px, 0)`;
    rec._anim = box;
  }

  // 装饰位置缓动：短时常量，既跟得住又不会一顿一顿
  _smoothDecors(dt) {
    const k = 1 - Math.exp(-dt / 0.09);
    for (const rec of this._decorEls || []) {
      const target = rec._target;
      if (!target || !rec._anim) continue;
      const cur = rec._anim;
      const next = { px: cur.px, py: cur.py, w: cur.w, h: cur.h };
      let moving = false;
      for (const key of ["px", "py", "w", "h"]) {
        const d = target[key] - next[key];
        if (Math.abs(d) > 0.2) {
          next[key] += d * k;
          moving = true;
        } else {
          next[key] = target[key];
        }
      }
      this._writeDecorBox(rec, next);
      if (!moving) rec._target = null;
    }
  }

  // ---------- 粒子（DOM 出生 + CSS 关键帧飞行） ----------
  _emitterActive(spec) {
    const boundBlock = this._bindEmitter?.get(spec.id) || this._blockById?.get(spec.target);
    if (boundBlock && boundBlock !== this._currentBlock) return false;
    if (spec.trigger === "lyricActive" && !this._lineActive) return false;
    return true;
  }

  _tickParticles(dt) {
    if (!this.root || !this.config) return;
    const perf = this.config.performance;
    const grade = perf.grade;
    const low = this.config.rules.lowFallback;
    const cap =
      grade === "low"
        ? Math.min(perf.maxActiveParticle, low.particleCount)
        : grade === "medium"
          ? Math.round(perf.maxActiveParticle * 0.5)
          : perf.maxActiveParticle;
    for (const em of this._emitters) {
      const spec = em.spec;
      if (!this._emitterActive(spec)) {
        em.acc = 0;
        continue;
      }
      em.angle += dt * (spec.orbit?.speed || 0);
      if (spec.burst && (spec.trigger !== "beat" || this._beat > 0.12)) {
        em.timer -= dt;
        if (em.timer <= 0) {
          em.timer = spec.burst.interval;
          em.pending += spec.burst.count;
        }
      }
      const rateScale = spec.trigger === "beat" ? 0.35 + this._beat * 1.8 : 1 + this._beat * 1.2;
      em.acc += spec.spawnRate * dt * rateScale;
      const n = Math.floor(em.acc) + em.pending;
      em.acc -= Math.floor(em.acc);
      em.pending = 0;
      for (let i = 0; i < n && this._particles.length < cap; i++) this._spawnParticle(em);
    }
  }

  _spawnParticle(em) {
    const spec = em.spec;
    const cfg = this.config;
    const perf = cfg.performance;
    const rect = spec.target === "currentWord" && this._wordRect ? this._wordRect : this._rect;
    // 一部分粒子直接从当前词块溢出，跟着歌词位置走
    const wordSrc =
      spec.target !== "screen" && this._barRect && perf.grade !== "low" && Math.random() < 0.5
        ? this._barRect
        : null;
    const src = wordSrc || rect;
    const useRect = spec.target !== "screen" && src && perf.grade !== "low";
    const pad = cfg.safePadding;
    const baseUnit = Math.min(this._w, this._h);
    const sx = useRect
      ? src.x + Math.random() * src.w
      : pad[0] + Math.random() * Math.max(1, this._w - pad[0] - pad[1]);
    const sy = useRect
      ? src.y + src.h * (0.2 + Math.random() * 0.6)
      : pad[2] + Math.random() * Math.max(1, this._h - pad[2] - pad[3]);
    const ang =
      ((spec.angleRange[0] + Math.random() * (spec.angleRange[1] - spec.angleRange[0])) *
        Math.PI) /
        180 -
      Math.PI / 2;
    const speed = spec.speed * (baseUnit / 900);
    const size = Math.max(1, spec.sizeMin + Math.random() * Math.max(0.2, spec.sizeMax - spec.sizeMin));
    const life = Math.max(
      0.3,
      Math.min(spec.lifeTime, cfg.rules.particleLifetimeCap || spec.lifeTime),
    );
    // 不同生命曲线换算成整体位移倍率，近似原来的速度变化
    const dist =
      speed * life * (spec.lifeTimeCurve === "easeOut" ? 0.62 : spec.lifeTimeCurve === "easeIn" ? 1.3 : 1);
    const el = document.createElement("span");
    el.className = `aipv-p aipv-p-${spec.shape || "circle"}`;
    el.style.left = (sx - size).toFixed(1) + "px";
    el.style.top = (sy - size).toFixed(1) + "px";
    el.style.width = size * 2 + "px";
    el.style.height = size * 2 + "px";
    el.style.color = this.palette[spec.colorTag] || this.palette.accent;
    el.style.zIndex = String(spec.zIndex >= 2 ? 2 : 1);
    el.style.setProperty("--p-dx", (Math.cos(ang) * dist).toFixed(1) + "px");
    el.style.setProperty("--p-dy", (Math.sin(ang) * dist).toFixed(1) + "px");
    el.style.setProperty(
      "--p-rot",
      (spec.rotateRange[0] + Math.random() * (spec.rotateRange[1] - spec.rotateRange[0])).toFixed(0) +
        "deg",
    );
    const sc = spec.scaleCurve;
    el.style.setProperty("--p-s0", sc === "grow" ? "0.35" : sc === "pop" ? "0.3" : "1");
    el.style.setProperty(
      "--p-s1",
      sc === "shrink" ? "0.3" : sc === "grow" ? "1.2" : sc === "pop" ? "1.1" : "1",
    );
    el.style.setProperty(
      "--p-a",
      (spec.opacityCurve === "easeIn" ? 0.28 : spec.opacityCurve === "linear" ? 0.4 : 0.42).toFixed(2),
    );
    el.style.animationDuration = life.toFixed(2) + "s";
    el.style.animationName = "aipv-p-flow";
    el.style.animationTimingFunction = "linear";
    const rec = { el, timer: 0 };
    // 兜底清理，避免动画事件丢失后元素残留
    rec.timer = setTimeout(() => this._removeParticle(rec), life * 1000 + 200);
    el.addEventListener("animationend", () => this._removeParticle(rec), { once: true });
    this._particles.push(rec);
    this.root.appendChild(el);
  }

  _removeParticle(rec) {
    if (!rec || rec.dead) return;
    rec.dead = true;
    clearTimeout(rec.timer);
    rec.el.remove();
    const i = this._particles.indexOf(rec);
    if (i >= 0) this._particles.splice(i, 1);
  }

}

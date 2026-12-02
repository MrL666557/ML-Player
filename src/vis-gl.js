// vis-gl.js — 统一 WebGL 2.5D/3D 歌词与精灵渲染引擎
// 为所有 WebGL 样式提供：词纹理图集、批量四边形绘制、透视投影、深度测试、
// 词级时序、音频/鼓点 uniform、调色板、装饰图精灵。
// WebGL1 兼容（不依赖实例化扩展），getContext 失败自动回退静态文本。
import { BaseVisualizer, buildWordTokens, measureText, aiHash } from "./vis-core.js";

// ---------------- mat4 工具（行主序，16 元） ----------------
function mat4Identity() {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[i * 4 + k] * b[k * 4 + j];
      out[i * 4 + j] = s;
    }
  }
  return out;
}
// 透视投影：世界坐标 = CSS 像素，原点左上，y 向下，z 向观察者为正
// 在 z=0 平面 1 单位 = 1 像素
function mat4PerspectivePixels(w, h, fovyDeg, near, far) {
  const fovy = (fovyDeg * Math.PI) / 180;
  const dist = h / 2 / Math.tan(fovy / 2);
  const aspect = w / h;
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = -f; // 翻转 y：像素 y 向下 → 裁剪 y 向上
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  // 相机在 z=-dist 看向 +z，所以整体平移：把 z 映射到 [near,far]
  // 这里用 lookAt 组合更稳，此函数仅给透视，相机由 lookAt 处理
  return m;
}
function mat4LookAt(eye, target, up) {
  const zx = eye[0] - target[0],
    zy = eye[1] - target[1],
    zz = eye[2] - target[2];
  let zl = Math.hypot(zx, zy, zz) || 1;
  const z = [zx / zl, zy / zl, zz / zl];
  const xx = up[1] * z[2] - up[2] * z[1];
  const xy = up[2] * z[0] - up[0] * z[2];
  const xz = up[0] * z[1] - up[1] * z[0];
  let xl = Math.hypot(xx, xy, xz) || 1;
  const x = [xx / xl, xy / xl, xz / xl];
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const m = new Float32Array(16);
  m[0] = x[0]; m[1] = y[0]; m[2] = z[0]; m[3] = 0;
  m[4] = x[1]; m[5] = y[1]; m[6] = z[1]; m[7] = 0;
  m[8] = x[2]; m[9] = y[2]; m[10] = z[2]; m[11] = 0;
  m[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]);
  m[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]);
  m[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]);
  m[15] = 1;
  return m;
}
// 构建模型矩阵：先缩放、再旋转(euler XYZ)、再平移
function mat4Model(x, y, z, sx, sy, sz, rx, ry, rz) {
  const cx = Math.cos(rx), sxr = Math.sin(rx);
  const cy = Math.cos(ry), syr = Math.sin(ry);
  const cz = Math.cos(rz), szr = Math.sin(rz);
  const m = new Float32Array(16);
  // Rz * Ry * Rx * S，然后平移
  m[0] = (cz * cy) * sx;
  m[1] = (szr * cy) * sx;
  m[2] = (-syr) * sx;
  m[4] = (cz * syr * sxr - szr * cx) * sy;
  m[5] = (szr * syr * sxr + cz * cx) * sy;
  m[6] = (cy * sxr) * sy;
  m[8] = (cz * syr * cx + szr * sxr) * sz;
  m[9] = (szr * syr * cx - cz * sxr) * sz;
  m[10] = (cy * cx) * sz;
  m[12] = x; m[13] = y; m[14] = z; m[15] = 1;
  return m;
}
function mat4Apply(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
// 行主序 → 列主序：WebGL uniformMatrix4fv(transpose=false) 与命中反算都按列主序读取
function mat4Transpose(m) {
  const o = new Float32Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = m[r * 4 + c];
  return o;
}

// ---------------- 着色器 ----------------
const VERT = `
attribute vec3 aPos;
attribute vec2 aUV;
attribute vec4 aColor;
uniform mat4 uProj;
varying vec2 vUV;
varying vec4 vColor;
void main() {
  vUV = aUV;
  vColor = aColor;
  gl_Position = uProj * vec4(aPos, 1.0);
}`;
const FRAG = `
precision mediump float;
varying vec2 vUV;
varying vec4 vColor;
uniform sampler2D uTex;
void main() {
  vec4 t = texture2D(uTex, vUV);
  if (t.a < 0.01) discard;
  gl_FragColor = t * vColor;
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.warn("GL shader error:", gl.getShaderInfoLog(s));
    return null;
  }
  return s;
}

const ATLAS_MAX = 2048;
const FLOATS_PER_VERT = 9; // pos3 + uv2 + color4
const VERTS_PER_QUAD = 6;

export class GLLyricEngine extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this.palette = ["#ffffff", "#7f5cff", "#28d8a3"];
    this.decorImages = []; // [{src, tex, w, h}]
    this._rows = []; // [{words:[{text,start,end,w,atlas:{x,y,w,h}}], sub, span:{start,end}, lineIndex}]
    this._wordQuads = []; // 本帧待绘制
    this._decorQuads = [];
    this._hitList = []; // [{lineIndex, sx, sy, r}] 供点击命中
    this._camera = { x: 0, y: 0, z: 0, shake: 0 };
    this._gl = null;
    this._fallback = false;
    this._cv = null;
    this._atlasCanvas = null;
    this._atlasTex = null;
    this._atlasW = 512; this._atlasH = 512;
    this._decorCanvas = null;
    this._decorTex = null;
    this._decorW = 512; this._decorH = 512;
    this._program = null;
    this._vbo = null;
    this._vboCap = 0; // 顶点数容量
    this._cw = 0; this._ch = 0; this._dpr = 1;
    this._fs = 32; this._subFs = 18;
    this._fontFamily = "system-ui";
    this._fontKey = "";
    this._atlasDirty = true;
    this._decorDirty = true;
    this._needsRedraw = true;
    this._lastPosMs = -1;
    this._proj = mat4Identity();
    this._levels = { level: 0, bass: 0, treble: 0, spectrum: [] };
    this._bassSmooth = 0;
    this._burst = 0;
    this._prevBass = 0;
    this._clickHandler = null;
  }

  start() {
    this._ensureCanvas();
    if (this._fallback) { this._renderFallback(); return; }
    this._needsRedraw = true;
    super.start();
  }

  destroy() {
    super.destroy();
    try {
      if (this._clickHandler && this._cv) this._cv.removeEventListener("click", this._clickHandler);
      this._gl?.getExtension?.(""); // noop
    } catch {}
  }

  setLines(lines) {
    this.lines = lines || [];
    this._buildRows();
    this._atlasDirty = true;
    this._needsRedraw = true;
    if (this._fallback) this._renderFallback();
  }

  highlightLine(idx) {
    this.activeIdx = idx;
    this._needsRedraw = true;
  }

  setPalette(colors) {
    if (Array.isArray(colors) && colors.length) this.palette = colors;
    this._decorDirty = true;
    this._needsRedraw = true;
  }

  // 取调色板第 i 个颜色，转成 Canvas 2D 可用的 CSS 颜色字符串。
  // 兼容两种来源：封面提取色 {r,g,b}（0~255）与 hex 字符串。
  _paletteCss(i) {
    const pal = this.palette;
    const c = pal && pal.length ? pal[i % pal.length] : null;
    if (c && typeof c === "object") return `rgb(${c.r | 0},${c.g | 0},${c.b | 0})`;
    return c ? String(c) : "#7f5cff";
  }

  setDecorImages(srcs) {
    this.decorImages = Array.isArray(srcs) ? srcs.filter(Boolean) : [];
    this._decorDirty = true;
    this._needsRedraw = true;
  }

  // 子类覆盖：返回 { level, bass, treble, spectrum, wave }
  _audioLevels() {
    try {
      const l = this.opts.getLevels && this.opts.getLevels();
      if (l) { this._levels = l; return l; }
    } catch {}
    return this._levels;
  }

  _ensureCanvas() {
    if (this._cv) return;
    const cv = document.createElement("canvas");
    cv.className = "gl-lyric-canvas";
    cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;";
    this.container.innerHTML = "";
    this.container.appendChild(cv);
    this._cv = cv;
    const gl =
      cv.getContext("webgl", { antialias: true, alpha: true, premultipliedAlpha: false }) ||
      cv.getContext("experimental-webgl", { antialias: true, alpha: true });
    if (!gl) {
      this._fallback = true;
      return;
    }
    this._gl = gl;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0, 0, 0, 0);
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn("GL link error:", gl.getProgramInfoLog(prog));
      this._fallback = true;
      return;
    }
    this._program = prog;
    this._aPos = gl.getAttribLocation(prog, "aPos");
    this._aUV = gl.getAttribLocation(prog, "aUV");
    this._aColor = gl.getAttribLocation(prog, "aColor");
    this._uProj = gl.getUniformLocation(prog, "uProj");
    this._uTex = gl.getUniformLocation(prog, "uTex");
    this._vbo = gl.createBuffer();
    this._atlasTex = gl.createTexture();
    this._decorTex = gl.createTexture();
    this._atlasCanvas = document.createElement("canvas");
    this._decorCanvas = document.createElement("canvas");

    this._resize();
    const ro = new ResizeObserver(() => this._scheduleResize());
    ro.observe(cv.parentElement || cv);
    this._ro = ro;

    this._clickHandler = (e) => this._onClick(e);
    cv.addEventListener("click", this._clickHandler);
    cv.style.cursor = "pointer";
  }

  _scheduleResize() {
    if (this._rT) return;
    this._rT = setTimeout(() => {
      this._rT = 0;
      this._resize();
      this._atlasDirty = true;
      this._needsRedraw = true;
    }, 120);
  }

  _readFont() {
    const el = document.getElementById("lyric-lines") || this.container;
    const cs = getComputedStyle(el);
    const fam = cs.fontFamily || "system-ui";
    const factor = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--lrc-size-factor")) || 1;
    const base = Math.max(20, Math.min(40, (this.container.clientWidth || 800) * 0.027));
    // fontBoost：子类可放大初始字号（如重力样式需要更大的字）
    const fs = base * factor * (this.fontBoost || 1);
    const key = fam + "|" + fs.toFixed(1);
    if (key !== this._fontKey) {
      this._fontKey = key;
      this._fontFamily = fam;
      this._fs = fs;
      this._subFs = fs * 0.56;
      this._atlasDirty = true;
    }
  }

  _resize() {
    if (!this._cv) return;
    const parent = this._cv.parentElement;
    const w = this._cv.clientWidth || (parent && parent.clientWidth) || 800;
    const h = this._cv.clientHeight || (parent && parent.clientHeight) || 600;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._cw = w; this._ch = h; this._dpr = dpr;
    this._cv.width = Math.max(1, Math.floor(w * dpr));
    this._cv.height = Math.max(1, Math.floor(h * dpr));
    this._gl?.viewport(0, 0, this._cv.width, this._cv.height);
    this._readFont();
    this._rebuildProjection();
  }

  _rebuildProjection() {
    const w = Math.max(1, this._cw), h = Math.max(1, this._ch);
    const persp = mat4PerspectivePixels(w, h, 50, 1, 5000);
    this._persp = persp;
  }

  _getProjection() {
    // 直接构造列主序投影矩阵（WebGL uniformMatrix4fv 与命中反算都按列主序读取）。
    // 约定：世界坐标 = CSS 像素，原点左上，y 向下，z 向观察者为正（+z 靠近镜头）。
    // 相机位于 z = +dist 处看向 -z；z=0 平面 1 单位 = 1 像素。
    // 覆盖穿梭样式的 z 行程：入场 z=-2200（远）→ 飞掠 z 正向（近，越过相机后裁剪）。
    const w = Math.max(1, this._cw), h = Math.max(1, this._ch);
    const dist = h / 2 / Math.tan((50 * Math.PI) / 180 / 2);
    const cam = this._camera;
    const d = Math.max(1, dist + (cam.z || 0));
    const near = 1, far = d + 10000;
    const Cz = (far + near) / ((far - near) * d); // clip_z 中 z 的系数（取负后使用）
    const Cconst = (far + near) / (far - near) - (2 * far * near) / ((far - near) * d);
    const m = new Float32Array(16);
    // 列主序：M[col*4+row]
    m[0] = 2 / w;            // col0 row0: clip_x 的 x 系数
    m[5] = -2 / h;           // col1 row1: clip_y 的 y 系数（y 向下 → 取负）
    m[10] = -Cz;            // col2 row2: clip_z 的 z 系数
    m[11] = -1 / d;          // col2 row3: clip_w 的 z 系数 → clip_w = 1 - z/d
    m[12] = -(2 * (cam.x || 0)) / w - 1; // col3 row0: clip_x 常数项
    m[13] = (2 * (cam.y || 0)) / h + 1;  // col3 row1: clip_y 常数项
    m[14] = Cconst;          // col3 row2: clip_z 常数项
    m[15] = 1;               // col3 row3: clip_w 常数项
    return m;
  }

  _buildRows() {
    const wordsForLine = this.opts.wordsForLine;
    this._rows = this.lines.map((line, i) => {
      const next = this.lines[i + 1];
      const words = (wordsForLine ? wordsForLine(line) : null) || [];
      const tokens = buildWordTokens(line, next ? next.time : null, words);
      const sub = line.trans || line.translation || "";
      return {
        lineIndex: i,
        text: line.text || "",
        sub,
        span: { start: line.time || 0, end: next ? next.time : (line.time || 0) + 6000 },
        words: tokens.map((t) => ({
          text: t.text,
          start: t.start,
          end: t.end,
          w: 0,
          atlas: null,
        })),
      };
    });
  }

  _buildAtlas() {
    const gl = this._gl;
    const cv = this._atlasCanvas;
    const ctx = cv.getContext("2d");
    const fs = this._fs;
    ctx.font = `700 ${fs}px ${this._fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    // 测量
    for (const row of this._rows) {
      for (const t of row.words) {
        t.w = Math.ceil(ctx.measureText(t.text || " ").width);
      }
    }
    // shelf 打包
    const aw = ATLAS_MAX;
    let x = 0, y = 0, rowH = 0;
    const padding = 2;
    const placed = [];
    for (const row of this._rows) {
      for (const t of row.words) {
        const w = Math.max(1, t.w) + padding * 2;
        const h = Math.ceil(fs * 1.3) + padding * 2;
        if (x + w > aw) { x = 0; y += rowH; rowH = 0; }
        if (h > rowH) rowH = h;
        placed.push({ t, x, y, w, h });
        t.atlas = { x: x + padding, y: y + padding, w: t.w, h: Math.ceil(fs * 1.3) };
        x += w;
      }
    }
    const ah = Math.max(64, Math.min(ATLAS_MAX, y + rowH));
    cv.width = aw;
    cv.height = ah;
    this._atlasW = aw; this._atlasH = ah;
    ctx.clearRect(0, 0, aw, ah);
    ctx.font = `700 ${fs}px ${this._fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#fff";
    for (const p of placed) {
      ctx.fillText(p.t.text || " ", p.x + padding, p.y + p.h / 2);
    }
    gl.bindTexture(gl.TEXTURE_2D, this._atlasTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _buildDecorAtlas() {
    // 把自定义图片 + 预设几何形状打包进装饰图集
    const gl = this._gl;
    const cv = this._decorCanvas;
    const ctx = cv.getContext("2d");
    const cell = 128;
    const presets = this._makePresetDecorCanvases(cell);
    const all = [...presets];
    // 自定义图片（异步加载，先占位；加载完标脏重建）
    const items = all.map((c, i) => ({ canvas: c, isImg: false, i }));
    let x = 0, y = 0, rowH = 0;
    const aw = ATLAS_MAX;
    const placed = [];
    for (const it of items) {
      const w = cell, h = cell;
      if (x + w > aw) { x = 0; y += rowH; rowH = 0; }
      if (h > rowH) rowH = h;
      placed.push({ it, x, y });
      it.uv = { x, y, w, h };
      x += w;
    }
    const ah = Math.max(cell, Math.min(ATLAS_MAX, y + rowH));
    cv.width = aw; cv.height = ah;
    this._decorW = aw; this._decorH = ah;
    ctx.clearRect(0, 0, aw, ah);
    for (const p of placed) {
      ctx.drawImage(p.it.canvas, p.x, p.y);
    }
    gl.bindTexture(gl.TEXTURE_2D, this._decorTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._decorItems = items;
    // 触发自定义图片加载
    this._loadCustomDecorImages(cell);
  }

  _makePresetDecorCanvases(cell) {
    // 每个预设用封面调色板的不同色，装饰整体跟随封面提取色
    const mk = (draw) => {
      const c = document.createElement("canvas");
      c.width = c.height = cell;
      const g = c.getContext("2d");
      draw(g, cell);
      return c;
    };
    return [
      // 光点
      mk((g, s) => {
        const col = this._paletteCss(1);
        const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
        grd.addColorStop(0, "#ffffff");
        grd.addColorStop(0.35, col);
        grd.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = grd;
        g.fillRect(0, 0, s, s);
      }),
      // 圆环
      mk((g, s) => {
        g.strokeStyle = this._paletteCss(2);
        g.lineWidth = 6;
        g.globalAlpha = 0.85;
        g.beginPath();
        g.arc(s / 2, s / 2, s * 0.36, 0, Math.PI * 2);
        g.stroke();
      }),
      // 星芒
      mk((g, s) => {
        g.translate(s / 2, s / 2);
        g.fillStyle = this._paletteCss(3);
        g.globalAlpha = 0.9;
        g.beginPath();
        for (let i = 0; i < 8; i++) {
          const r = i % 2 === 0 ? s * 0.42 : s * 0.16;
          const a = (i / 8) * Math.PI * 2;
          const px = Math.cos(a) * r, py = Math.sin(a) * r;
          if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
        }
        g.closePath();
        g.fill();
      }),
      // 方块
      mk((g, s) => {
        g.fillStyle = this._paletteCss(1);
        g.globalAlpha = 0.7;
        const m = s * 0.22;
        g.fillRect(m, m, s - 2 * m, s - 2 * m);
      }),
      // 三角
      mk((g, s) => {
        g.fillStyle = this._paletteCss(2);
        g.globalAlpha = 0.8;
        g.beginPath();
        g.moveTo(s / 2, s * 0.2);
        g.lineTo(s * 0.82, s * 0.78);
        g.lineTo(s * 0.18, s * 0.78);
        g.closePath();
        g.fill();
      }),
    ];
  }

  _loadCustomDecorImages(cell) {
    // 简单占位：自定义图片加载由子类/外部调用 setDecorImages 并提供已加载的 HTMLImageElement
    // 这里预留接口，避免阻塞主流程
  }

  // ---- 每帧批处理接口（子类调用） ----
  _beginFrame() {
    this._wordQuads.length = 0;
    this._decorQuads.length = 0;
    this._hitList.length = 0;
  }

  // word: {w,h,atlas} ; t: {x,y,z, sx,sy, rx,ry,rz, color:[r,g,b], alpha, lineIndex}
  _pushWord(word, t) {
    this._wordQuads.push({ word, t });
  }
  _pushDecor(item, t) {
    this._decorQuads.push({ item, t });
  }

  // 点击命中：子类在 push 时登记屏幕坐标
  _registerHit(lineIndex, sx, sy, r) {
    this._hitList.push({ lineIndex, sx, sy, r });
  }

  _onClick(e) {
    const rect = this._cv.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    let best = null, bestD = Infinity;
    for (const h of this._hitList) {
      const d = Math.hypot(h.sx - sx, h.sy - sy);
      if (d < h.r && d < bestD) { bestD = d; best = h; }
    }
    if (best && this.lines[best.lineIndex]) {
      this.opts.onSeek && this.opts.onSeek(this.lines[best.lineIndex].time || 0);
    }
  }

  _renderFallback() {
    const idx = Math.max(0, this.activeIdx);
    const line = this.lines[idx];
    this.container.innerHTML = line && line.text ? `<div style="padding:20px;color:#fff;font-size:22px;text-align:center">${line.text}</div>` : "";
  }

  _tick(ts) {
    if (!this._lastTs) this._lastTs = ts;
    const dt = Math.min(0.05, (ts - this._lastTs) / 1000);
    this._lastTs = ts;
    const lvl = this._audioLevels();
    this._updateBeat(lvl, dt);
    const posMs = this._getPosMs();
    this._readFont();
    if (this._atlasDirty) { this._buildAtlas(); this._atlasDirty = false; this._needsRedraw = true; }
    if (this._decorDirty) { this._buildDecorAtlas(); this._decorDirty = false; this._needsRedraw = true; }
    this._scene(posMs, dt, lvl);
    if (this._needsRedraw || this._moving) {
      this._needsRedraw = false;
      this._draw();
    }
    this._lastPosMs = posMs;
    this._raf = requestAnimationFrame(this._tick);
  }

  _updateBeat(lvl, dt) {
    const bass = lvl.bass || 0;
    this._bassSmooth += (bass - this._bassSmooth) * Math.min(1, dt * 12);
    const deriv = (bass - this._prevBass) / Math.max(dt, 0.001);
    this._prevBass = bass;
    this._burst *= Math.exp(-dt * 6);
    if (bass > 0.55 && deriv > 2.5) this._burst = 1;
  }

  // 子类覆盖：布局本帧所有词/装饰，调用 _beginFrame/_pushWord/_pushDecor
  _scene(posMs, dt, lvl) {}

  _draw() {
    const gl = this._gl;
    if (!gl) return;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this._program);
    gl.uniformMatrix4fv(this._uProj, false, this._getProjection());
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
    const stride = FLOATS_PER_VERT * 4;
    gl.enableVertexAttribArray(this._aPos);
    gl.vertexAttribPointer(this._aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(this._aUV);
    gl.vertexAttribPointer(this._aUV, 2, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(this._aColor);
    gl.vertexAttribPointer(this._aColor, 4, gl.FLOAT, false, stride, 20);
    // words
    this._drawLayer(this._wordQuads, this._atlasTex, true);
    // decors
    this._drawLayer(this._decorQuads, this._decorTex, false);
  }

  _drawLayer(quads, tex, useAtlas) {
    const gl = this._gl;
    if (!quads.length) return;
    const verts = quads.length * VERTS_PER_QUAD;
    if (verts > this._vboCap) {
      this._vboCap = verts;
      gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this._vboCap * FLOATS_PER_VERT * 4, gl.DYNAMIC_DRAW);
    }
    const arr = new Float32Array(verts * FLOATS_PER_VERT);
    let o = 0;
    for (const q of quads) {
      const t = q.t;
      let w, h, u0, v0, u1, v1;
      if (useAtlas) {
        const at = q.word.atlas;
        w = at.w; h = at.h;
        u0 = at.x / this._atlasW; v0 = at.y / this._atlasH;
        u1 = (at.x + at.w) / this._atlasW; v1 = (at.y + at.h) / this._atlasH;
      } else {
        const uv = q.item.uv;
        w = 64; h = 64;
        u0 = uv.x / this._decorW; v0 = uv.y / this._decorH;
        u1 = (uv.x + uv.w) / this._decorW; v1 = (uv.y + uv.h) / this._decorH;
      }
      const col = t.color || [1, 1, 1];
      const alpha = t.alpha != null ? t.alpha : 1;
      const M = mat4Model(t.x, t.y, t.z, t.sx || 1, t.sy || 1, 1, t.rx || 0, t.ry || 0, t.rz || 0);
      const hx = w / 2, hy = h / 2;
      const C = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]];
      const U = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
      const order = [0, 1, 2, 0, 2, 3];
      for (const idx of order) {
        const p = mat4Apply(M, C[idx][0], C[idx][1], 0);
        arr[o++] = p[0]; arr[o++] = p[1]; arr[o++] = p[2];
        arr[o++] = U[idx][0]; arr[o++] = U[idx][1];
        arr[o++] = col[0]; arr[o++] = col[1]; arr[o++] = col[2]; arr[o++] = alpha;
      }
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, arr);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this._uTex, 0);
    gl.drawArrays(gl.TRIANGLES, 0, verts);
  }

  // 把世界坐标投影到屏幕（用于命中登记）
  _projectToScreen(x, y, z) {
    const m = this._getProjection();
    const px = m[0] * x + m[4] * y + m[8] * z + m[12];
    const py = m[1] * x + m[5] * y + m[9] * z + m[13];
    const pw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (Math.abs(pw) < 1e-6) return null;
    const nx = px / pw, ny = py / pw;
    return { sx: (nx * 0.5 + 0.5) * this._cw, sy: (1 - (ny * 0.5 + 0.5)) * this._ch };
  }
}

// 颜色工具：hex 字符串 或 {r,g,b}（0~255）→ [r,g,b] 0..1
export function hexToRgb01(hex) {
  if (hex && typeof hex === "object") {
    return [(hex.r || 0) / 255, (hex.g || 0) / 255, (hex.b || 0) / 255];
  }
  let h = String(hex || "#ffffff").replace(/^#/, "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export { aiHash };

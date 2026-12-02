// vis-webgl.js — WebGL 硬件加速歌词动效（v2 重写）
// 参考图形学常用技巧：
//   1. 反馈拖尾：用 ZERO / ONE_MINUS_SRC_ALPHA 混合每帧把画布乘衰，粒子Additive叠加 → 光迹
//   2. 节拍脉冲：低频能量突变时给全屏粒子一个径向爆发冲量（uBurst 指数衰减）
//   3. 形态保持：粒子锚定在文字像素上，仅做小幅呼吸扰动，保证可读性
//   4. 边缘色散：Glass 按到中心距离放大 RGB 错位采样
//   5. 四点采样式辉光：Aurora 用 max(四次偏移采样) 近似文字外发光
import { BaseVisualizer, cssColor, measureText } from "./vis-core.js";

const FONT_STACK = '"HarmonyOS Sans SC", "Noto Sans SC", system-ui';

// ================= GL 工具 =================
function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error("shader compile failed: " + log);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw new Error("program link failed: " + log);
  }
  return p;
}

function hexToUnit(hex) {
  const m = /^#([0-9a-f]{6})/i.exec(hex || "");
  if (!m) return [0.62, 0.48, 0.92];
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

// 全屏四边形
const QUAD_VS = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// 拖尾衰减：dst *= (1 - uFade)，颜色与 alpha 一起衰减
const FADE_FS = `
precision mediump float;
uniform float uFade;
void main() {
  gl_FragColor = vec4(0.0, 0.0, 0.0, uFade);
}
`;

// ================= 基类 =================
class WebGLLyric extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._root = null;
    this._canvas = null;
    this._gl = null;
    this._ready = false;
    this._failed = false;
    this._cw = 0;
    this._ch = 0;
    this._dpr = 1;
    this._lineTs = 0;
    this._fsKey = "";
    this._fsValue = 0;
    this._fontSize = 72;
    this._tex = null;
    this._textCanvas = document.createElement("canvas");
    this._offCtx = this._textCanvas.getContext("2d");
    this._fallbackEl = null;
    this._levels = { level: 0, bass: 0, treble: 0 };
    this._smooth = { level: 0, bass: 0, treble: 0 };
    this._burst = 0; // 节拍/切行爆发冲量，指数衰减
    this._needClear = true;
    this._colorA = [0.72, 0.58, 0.98];
    this._colorB = [0.55, 0.85, 1.0];
    this._colorC = [0.35, 0.85, 0.78];
    this._colorD = [0.95, 0.62, 0.25];
    this._colorTs = 0;
    this._t0 = 0;
  }

  _getLevels() {
    const p = this.opts.getLevels ? this.opts.getLevels() : null;
    return p || this._levels;
  }

  _currentText() {
    const line = this.lines[this.activeIdx];
    return line && line.text ? line.text : "";
  }

  _ensureRoot() {
    if (!this._root || !this._root.isConnected) {
      this._root = document.createElement("div");
      this._root.className = "wg-page";
      this._canvas = document.createElement("canvas");
      this._canvas.className = "wg-canvas";
      this._root.appendChild(this._canvas);
      this.container.appendChild(this._root);
      this._canvas.addEventListener(
        "webglcontextlost",
        (e) => {
          e.preventDefault();
          this._ready = false;
        },
        false,
      );
      this._canvas.addEventListener(
        "webglcontextrestored",
        () => {
          this._gl = null;
          this._ready = false;
          this._needClear = true;
          this._ensureGL();
        },
        false,
      );
      this._resize();
    }
    return this._root;
  }

  _ensureGL() {
    if (this._failed || (this._gl && this._ready)) return;
    if (!this._canvas) return;
    const attrs = {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    };
    const gl =
      this._canvas.getContext("webgl", attrs) ||
      this._canvas.getContext("experimental-webgl", attrs);
    if (!gl) {
      this._fallback("当前环境不支持 WebGL");
      return;
    }
    this._gl = gl;
    gl.viewport(0, 0, this._canvas.width, this._canvas.height);
    try {
      this._setup();
      this._ready = true;
      this._needClear = true;
      this._uploadText();
    } catch (err) {
      console.warn("[vis-webgl] setup failed:", err);
      this._fallback("WebGL 初始化失败");
    }
  }

  _fallback(msg) {
    this._failed = true;
    this._ready = false;
    if (!this._root) return;
    this._root.innerHTML = "";
    const d = document.createElement("div");
    d.className = "wg-fallback";
    d.textContent = this._currentText();
    this._root.appendChild(d);
    this._fallbackEl = d;
    console.warn("[vis-webgl] " + msg + "，已回退为静态歌词");
  }

  _resize() {
    if (!this._canvas || !this._root) return false;
    const rect = this._root.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === this._cw && h === this._ch) return false;
    this._cw = w;
    this._ch = h;
    this._dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._canvas.width = Math.round(w * this._dpr);
    this._canvas.height = Math.round(h * this._dpr);
    this._canvas.style.width = w + "px";
    this._canvas.style.height = h + "px";
    if (this._gl) this._gl.viewport(0, 0, this._canvas.width, this._canvas.height);
    this._fontSize = Math.max(44, Math.min(110, w * 0.055));
    this._fsKey = "";
    this._needClear = true;
    this._uploadText();
    this._onResize();
    return true;
  }

  _fitFs(text, w) {
    const key = w + "|" + (text || "");
    if (this._fsKey === key) return this._fsValue;
    this._fsKey = key;
    let fs = this._fontSize;
    const maxW = Math.max(60, w * 0.88);
    const mw = measureText(text || "", fs, FONT_STACK);
    if (mw > maxW) fs = Math.max(20, (fs * maxW) / mw);
    this._fsValue = fs;
    return fs;
  }

  _uploadText() {
    const gl = this._gl;
    if (!gl || this._failed) return;
    const w = this._cw;
    const h = this._ch;
    if (!w || !h) return;
    const text = this._currentText();
    const cv = this._textCanvas;
    cv.width = w;
    cv.height = h;
    const ctx = this._offCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (text) {
      const fs = this._fitFs(text, w);
      ctx.fillStyle = "#fff";
      ctx.font = `700 ${fs}px ${FONT_STACK}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, w / 2, h / 2);
    }
    if (!this._tex) {
      this._tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this._tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this._tex);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    this._onTextChanged(text);
  }

  // ---------- 供子类覆盖 ----------
  _setup() {}
  _render(t, dt) {}
  _onResize() {}
  _onTextChanged(text) {}

  // ---------- BaseVisualizer 接口 ----------
  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._failed = false;
    this._fallbackEl = null;
    this._ready = false;
    this._gl = null;
    this._tex = null;
    this._root = null;
    this._canvas = null;
    this._cw = 0;
    this._ch = 0;
    this._fsKey = "";
    this.container.innerHTML = "";
    this._ensureRoot();
  }

  highlightLine(idx) {
    if (idx === this.activeIdx && this._root && this._root.isConnected) return;
    this.activeIdx = idx;
    this._lineTs = performance.now();
    this._burst = 1; // 切行爆发
    this._ensureRoot();
    if (this._failed) {
      if (this._fallbackEl) this._fallbackEl.textContent = this._currentText();
      return;
    }
    this._ensureGL();
    this._uploadText();
  }

  refresh() {}

  start() {
    if (!this._raf) {
      this._lastTs = 0;
      this._raf = requestAnimationFrame(this._tick);
    }
  }

  pause() {
    super.pause();
  }

  destroy() {
    super.destroy();
    this._failed = true;
    this._ready = false;
    this._gl = null;
  }

  _tick(ts) {
    if (!this._lastTs) this._lastTs = ts;
    const dt = Math.min(0.05, Math.max(0.001, (ts - this._lastTs) / 1000));
    this._lastTs = ts;
    if (!this._t0) this._t0 = ts;

    const root = this._ensureRoot();
    if (root.clientWidth !== this._cw || root.clientHeight !== this._ch) this._resize();

    this._ensureGL();
    this._updateLevels(dt);
    this._refreshColors();

    if (this._gl && this._ready) {
      try {
        this._render((ts - this._t0) / 1000, dt);
      } catch (err) {
        console.warn("[vis-webgl] render failed:", err);
        this._ready = false;
      }
    }
    this._raf = requestAnimationFrame(this._tick);
  }

  _updateLevels(dt) {
    const p = this._getLevels();
    const k = 1 - Math.pow(0.004, dt);
    const prevBass = this._smooth.bass;
    this._smooth.level += ((p.level || 0) - this._smooth.level) * k;
    this._smooth.bass += ((p.bass || 0) - this._smooth.bass) * k;
    this._smooth.treble += ((p.treble || 0) - this._smooth.treble) * k;
    // 低频能量突增 → 爆发冲量（鼓点检测）
    if (this._smooth.bass - prevBass > 0.14 && this._smooth.bass > 0.25) {
      this._burst = Math.min(1, this._burst + 0.7);
    }
    this._burst *= Math.pow(0.05, dt); // 指数衰减
    if (this._burst < 0.002) this._burst = 0;
  }

  _refreshColors() {
    const now = performance.now();
    if (now - this._colorTs < 500) return;
    this._colorTs = now;
    // 封面颜色主题开启时，直接消费 4 色渐变，喂给各 WebGL 管线
    const themeOn = document.body.classList.contains("lyric-theme-on");
    if (themeOn) {
      const c = (name, fallback) =>
        hexToUnit(cssColor(this.container, name, fallback));
      const lift = (v) => Math.min(1, v * 1.08 + 0.08);
      this._colorA = c("--theme-c1", "#7f5cff").map(lift);
      this._colorB = c("--theme-c2", "#ec4899").map(lift);
      this._colorC = c("--theme-c3", "#06b6d4").map(lift);
      this._colorD = c("--theme-c4", "#f59e0b").map(lift);
      return;
    }
    const [r, g, b] = hexToUnit(cssColor(this.container, "--blob-1", "#9f7aea"));
    const lift = (v) => Math.min(1, v * 1.12 + 0.12);
    this._colorA = [lift(r), lift(g), lift(b)];
    this._colorB = [Math.min(1, 0.42 + b * 0.3), Math.min(1, 0.78 + g * 0.15), 1.0];
    // 主题关闭时退化为双色，保持原有视觉
    this._colorC = this._colorA;
    this._colorD = this._colorB;
  }
}

// ================= 1. Nebula 粒子文字（拖尾 + 节拍脉冲） =================
const NEBULA_VS = `
precision highp float;
attribute vec2 aOrigin;
attribute float aSeed;
uniform float uTime;
uniform float uBass;
uniform float uLevel;
uniform float uBurst;
uniform float uDpr;
varying float vAlpha;
varying float vMix;

void main() {
  vec2 p = aOrigin;
  // 小幅呼吸扰动：保持文字形态可读
  p += vec2(
    sin(uTime * 1.4 + aSeed * 43.0),
    cos(uTime * 1.1 + aSeed * 31.7)
  ) * 0.0028;

  // 以画面中心为原点的径向脉冲（鼓点时文字向外"震"一下）
  vec2 c = p - vec2(0.5, 0.5);
  float dl = max(length(c), 1e-4);
  float pulse = uBass * 0.022 + uBurst * (0.10 + fract(aSeed * 9.13) * 0.16);
  p += (c / dl) * pulse * (0.35 + fract(aSeed * 7.77));

  // 爆发瞬间叠加随机飞散，形成"炸开"感
  p += (vec2(fract(aSeed * 17.31), fract(aSeed * 23.77)) - 0.5) * uBurst * 0.22;

  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);

  float tw = 0.75 + 0.25 * sin(uTime * (2.0 + fract(aSeed * 5.3) * 3.0) + aSeed * 97.0);
  gl_PointSize = (2.0 + fract(aSeed * 5.7) * 3.2)
    * (1.0 + uBass * 0.9 + uBurst * 1.4) * uDpr * tw;
  vAlpha = 0.55 + 0.45 * tw;
  vMix = fract(aSeed * 11.3);
}
`;

const NEBULA_FS = `
precision mediump float;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;
uniform vec3 uColorD;
uniform float uBurst;
varying float vAlpha;
varying float vMix;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  float a = pow(1.0 - r, 1.6);
  float core = pow(1.0 - r, 4.0) * 0.7; // 高亮内核
  // 4 色渐变：A→B→C→D 沿粒子随机相位平滑过渡
  vec3 g1 = mix(uColorA, uColorB, smoothstep(0.0, 0.5, vMix));
  vec3 g2 = mix(uColorC, uColorD, smoothstep(0.5, 1.0, vMix));
  vec3 c = mix(g1, g2, step(0.5, vMix)) * (1.0 + uBurst * 0.8);
  gl_FragColor = vec4(c + core, a * vAlpha);
}
`;

export class NebulaVisualizer extends WebGLLyric {
  constructor(container, opts = {}) {
    super(container, opts);
    this._targetCount = 32000;
    this._count = 0;
    this._originBuf = null;
    this._seedBuf = null;
    this._sampleCanvas = null;
  }

  _setup() {
    const gl = this._gl;
    this._prog = createProgram(gl, NEBULA_VS, NEBULA_FS);
    this._loc = {
      origin: gl.getAttribLocation(this._prog, "aOrigin"),
      seed: gl.getAttribLocation(this._prog, "aSeed"),
      time: gl.getUniformLocation(this._prog, "uTime"),
      bass: gl.getUniformLocation(this._prog, "uBass"),
      level: gl.getUniformLocation(this._prog, "uLevel"),
      burst: gl.getUniformLocation(this._prog, "uBurst"),
      dpr: gl.getUniformLocation(this._prog, "uDpr"),
      colorA: gl.getUniformLocation(this._prog, "uColorA"),
      colorB: gl.getUniformLocation(this._prog, "uColorB"),
      colorC: gl.getUniformLocation(this._prog, "uColorC"),
      colorD: gl.getUniformLocation(this._prog, "uColorD"),
    };
    // 拖尾衰减程序
    this._fadeProg = createProgram(gl, QUAD_VS, FADE_FS);
    this._fadeLoc = {
      pos: gl.getAttribLocation(this._fadeProg, "aPos"),
      fade: gl.getUniformLocation(this._fadeProg, "uFade"),
    };
    this._quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    this._originBuf = gl.createBuffer();
    this._seedBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._originBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(this._targetCount * 2), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._seedBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(this._targetCount), gl.DYNAMIC_DRAW);
    this._buildParticles();
  }

  _onTextChanged() {
    // 不清屏：旧粒子带着拖尾"流"向新文字位置，形成 morph 光迹
    this._buildParticles();
  }

  _onResize() {
    this._buildParticles();
  }

  _buildParticles() {
    const gl = this._gl;
    if (!gl || !this._originBuf) return;
    this._count = 0;
    const text = this._currentText();
    if (!text || !this._cw || !this._ch) return;

    const sw = 420;
    const sh = Math.max(40, Math.round((sw * this._ch) / Math.max(1, this._cw)));
    const cv = this._sampleCanvas || (this._sampleCanvas = document.createElement("canvas"));
    cv.width = sw;
    cv.height = sh;
    const c = cv.getContext("2d", { willReadFrequently: true });
    if (!c) return;
    c.clearRect(0, 0, sw, sh);
    c.fillStyle = "#fff";
    c.textAlign = "center";
    c.textBaseline = "middle";

    const pageRatio = Math.min(0.9, (this._fitFs(text, this._cw) / Math.max(1, this._ch)) * 1.9);
    let fs = Math.max(12, sh * pageRatio);
    for (let i = 0; i < 4; i++) {
      c.font = `700 ${fs}px ${FONT_STACK}`;
      if (c.measureText(text).width <= sw * 0.92 || fs <= 12) break;
      fs *= 0.86;
    }

    c.fillText(text, sw / 2, sh / 2);
    let img;
    try {
      img = c.getImageData(0, 0, sw, sh);
    } catch (e) {
      return;
    }
    const data = img.data;
    const pts = [];
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        if (data[(y * sw + x) * 4 + 3] > 60) pts.push(x / sw, y / sh);
      }
    }
    const total = pts.length / 2;
    if (!total) return;

    const n = this._targetCount;
    const origins = new Float32Array(n * 2);
    const seeds = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = (Math.random() * total) | 0;
      origins[i * 2] = pts[k * 2] + (Math.random() - 0.5) * 0.003;
      origins[i * 2 + 1] = pts[k * 2 + 1] + (Math.random() - 0.5) * 0.006;
      seeds[i] = Math.random();
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this._originBuf);
    gl.bufferData(gl.ARRAY_BUFFER, origins, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._seedBuf);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.DYNAMIC_DRAW);
    this._count = n;
  }

  _render(t) {
    const gl = this._gl;
    gl.viewport(0, 0, this._canvas.width, this._canvas.height);
    if (this._needClear) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this._needClear = false;
    }

    // 1) 拖尾衰减：dst *= (1 - fade)
    gl.useProgram(this._fadeProg);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.enableVertexAttribArray(this._fadeLoc.pos);
    gl.vertexAttribPointer(this._fadeLoc.pos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(this._fadeLoc.fade, 0.17);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // 2) 粒子 Additive 叠加
    if (!this._count) return;
    gl.useProgram(this._prog);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._originBuf);
    gl.enableVertexAttribArray(this._loc.origin);
    gl.vertexAttribPointer(this._loc.origin, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._seedBuf);
    gl.enableVertexAttribArray(this._loc.seed);
    gl.vertexAttribPointer(this._loc.seed, 1, gl.FLOAT, false, 0, 0);

    gl.uniform1f(this._loc.time, t);
    gl.uniform1f(this._loc.bass, this._smooth.bass);
    gl.uniform1f(this._loc.level, this._smooth.level);
    gl.uniform1f(this._loc.burst, this._burst);
    gl.uniform1f(this._loc.dpr, this._dpr);
    gl.uniform3fv(this._loc.colorA, this._colorA);
    gl.uniform3fv(this._loc.colorB, this._colorB);
    if (this._loc.colorC) gl.uniform3fv(this._loc.colorC, this._colorC);
    if (this._loc.colorD) gl.uniform3fv(this._loc.colorD, this._colorD);

    gl.drawArrays(gl.POINTS, 0, this._count);
  }
}

// ================= 2. Glass 液态玻璃（边缘色散 + 流动高光） =================
const GLASS_FS = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uTime;
uniform float uBass;
uniform float uLevel;
uniform float uBurst;
uniform vec3 uTint;
uniform vec3 uTint2;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return v;
}
void main() {
  vec2 uv = vUv;
  // 双频流动场：低频主导扭曲，高频给表面细节
  vec2 flow = vec2(
    fbm(uv * 2.6 + vec2(uTime * 0.10, uTime * 0.06)),
    fbm(uv * 2.6 + vec2(-uTime * 0.08, uTime * 0.11) + 11.0)
  );
  float strength = 0.004 + uBass * 0.012 + uLevel * 0.004 + uBurst * 0.010;
  vec2 dist = (flow - 0.5) * strength * 2.0;

  // 边缘色散：离中心越远 RGB 错位越明显
  float edge = smoothstep(0.2, 0.9, length(vUv - 0.5) * 1.4);
  float chroma = 0.12 * (0.5 + edge) + uBurst * 0.15;
  float ar = texture2D(uTex, uv + dist * (1.0 + chroma)).a;
  float ag = texture2D(uTex, uv + dist).a;
  float ab = texture2D(uTex, uv + dist * (1.0 - chroma)).a;

  // 法线高光：alpha 梯度当作高度场
  float dx = texture2D(uTex, uv + vec2(0.0022, 0.0)).a - texture2D(uTex, uv - vec2(0.0022, 0.0)).a;
  float dy = texture2D(uTex, uv + vec2(0.0, 0.0022)).a - texture2D(uTex, uv - vec2(0.0, 0.0022)).a;
  float spec = clamp(length(vec2(dx, dy)) * (1.6 + uBass * 2.0), 0.0, 1.0);

  // 周期性扫过文字的流动高光带
  float bandPos = fract(uTime * 0.12) * 2.4 - 0.7;
  float sheen = pow(max(0.0, 1.0 - abs(uv.x + uv.y - bandPos)), 8.0) * 0.35 * ag;

  vec3 tint = mix(
    uTint,
    uTint2,
    smoothstep(0.12, 0.88, uv.x + sin(uv.y * 3.0 + uTime * 0.32) * 0.12)
  );
  vec3 col = vec3(ar, ag, ab) * tint + spec * 0.45 + sheen * vec3(0.9, 0.95, 1.0);
  float alpha = max(ar, max(ag, ab)) * 0.96 + spec * 0.14;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

export class GlassVisualizer extends WebGLLyric {
  _setup() {
    const gl = this._gl;
    this._prog = createProgram(gl, QUAD_VS, GLASS_FS);
    this._quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    this._loc = {
      pos: gl.getAttribLocation(this._prog, "aPos"),
      tex: gl.getUniformLocation(this._prog, "uTex"),
      time: gl.getUniformLocation(this._prog, "uTime"),
      bass: gl.getUniformLocation(this._prog, "uBass"),
      level: gl.getUniformLocation(this._prog, "uLevel"),
      burst: gl.getUniformLocation(this._prog, "uBurst"),
      tint: gl.getUniformLocation(this._prog, "uTint"),
      tint2: gl.getUniformLocation(this._prog, "uTint2"),
    };
  }

  _render(t) {
    const gl = this._gl;
    gl.viewport(0, 0, this._canvas.width, this._canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this._tex) return;

    gl.useProgram(this._prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.enableVertexAttribArray(this._loc.pos);
    gl.vertexAttribPointer(this._loc.pos, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._tex);
    gl.uniform1i(this._loc.tex, 0);

    gl.uniform1f(this._loc.time, t);
    gl.uniform1f(this._loc.bass, this._smooth.bass);
    gl.uniform1f(this._loc.level, this._smooth.level);
    gl.uniform1f(this._loc.burst, this._burst);
    gl.uniform3fv(this._loc.tint, this._colorA);
    if (this._loc.tint2) gl.uniform3fv(this._loc.tint2, this._colorC);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}

// ================= 3. Aurora 极光光幕（文字辉光置顶） =================
const AURORA_FS = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uTime;
uniform float uBass;
uniform float uBurst;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;
uniform vec3 uColorD;

void main() {
  vec2 uv = vUv;
  float t = uTime;

  // 三层错落光幕，鼓点时增亮
  float band = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float cy = 0.5 + (fi - 1.0) * 0.15;
    cy += sin(uv.x * (2.1 + fi * 1.4) + t * (0.45 + fi * 0.22) + fi * 2.1) * 0.07;
    cy += sin(uv.x * (5.3 + fi) - t * 0.36) * 0.028;
    float d = abs(uv.y - cy);
    band += smoothstep(0.15 + uBass * 0.05, 0.0, d) * (0.34 - fi * 0.07);
  }
  band *= 1.0 + uBurst * 0.8;

  // 水平方向 4 色渐变：左 A/C、右 B/D，再按垂直光幕位置混合
  vec3 leftCol = mix(uColorA, uColorC, smoothstep(0.1, 0.6, uv.x));
  vec3 rightCol = mix(uColorB, uColorD, smoothstep(0.4, 0.95, uv.x));
  vec3 aurora = mix(
    leftCol,
    rightCol,
    smoothstep(0.15, 0.85, uv.y + sin(uv.x * 3.0 + t * 0.8) * 0.1)
  ) * band;

  // 文字轻微波动
  vec2 warp = vec2(
    sin(uv.y * 6.0 + t * 1.1),
    cos(uv.x * 5.0 - t * 0.9)
  ) * 0.0018;
  float ta = texture2D(uTex, uv + warp).a;

  // 四点采样近似外发光
  float g = 0.0;
  g = max(g, texture2D(uTex, uv + vec2(0.004, 0.0)).a);
  g = max(g, texture2D(uTex, uv - vec2(0.004, 0.0)).a);
  g = max(g, texture2D(uTex, uv + vec2(0.0, 0.004)).a);
  g = max(g, texture2D(uTex, uv - vec2(0.0, 0.004)).a);
  float glow = max(g - ta, 0.0) * (0.55 + uBass * 0.6);

  vec3 tcol = mix(mix(uColorA, uColorC, 0.5 + 0.5 * sin(uTime * 0.35)), vec3(1.0), 0.45) * 1.3;
  vec3 col = aurora * 0.85 + tcol * ta + uColorA * glow;
  float alpha = clamp(ta * 0.96 + glow * 0.5 + band * 0.20, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

export class AuroraVisualizer extends WebGLLyric {
  _setup() {
    const gl = this._gl;
    this._prog = createProgram(gl, QUAD_VS, AURORA_FS);
    this._quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    this._loc = {
      pos: gl.getAttribLocation(this._prog, "aPos"),
      tex: gl.getUniformLocation(this._prog, "uTex"),
      time: gl.getUniformLocation(this._prog, "uTime"),
      bass: gl.getUniformLocation(this._prog, "uBass"),
      burst: gl.getUniformLocation(this._prog, "uBurst"),
      colorA: gl.getUniformLocation(this._prog, "uColorA"),
      colorB: gl.getUniformLocation(this._prog, "uColorB"),
      colorC: gl.getUniformLocation(this._prog, "uColorC"),
      colorD: gl.getUniformLocation(this._prog, "uColorD"),
    };
  }

  _render(t) {
    const gl = this._gl;
    gl.viewport(0, 0, this._canvas.width, this._canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this._tex) return;

    gl.useProgram(this._prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.enableVertexAttribArray(this._loc.pos);
    gl.vertexAttribPointer(this._loc.pos, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._tex);
    gl.uniform1i(this._loc.tex, 0);

    gl.uniform1f(this._loc.time, t);
    gl.uniform1f(this._loc.bass, this._smooth.bass);
    gl.uniform1f(this._loc.burst, this._burst);
    gl.uniform3fv(this._loc.colorA, this._colorA);
    gl.uniform3fv(this._loc.colorB, this._colorB);
    if (this._loc.colorC) gl.uniform3fv(this._loc.colorC, this._colorC);
    if (this._loc.colorD) gl.uniform3fv(this._loc.colorD, this._colorD);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}

// vis-shuttle-gl.js — 穿梭飞行 · 重度 Z 轴版（WebGL）
// 逐词赋予不同 z 深度形成视差；旧句沿 z 轴显著向镜头飞掠穿出；
// 深度测试保证遮挡正确；保留镜头甩动与鼓点手感。
import { GLLyricEngine, hexToRgb01, aiHash } from "./vis-gl.js";
import { clamp, easeOutCubic } from "./shared-utils.js";

const FAR = -2200; // 入场起点 z（远处）
const FLY = 2800; // 退场 z 行程（向镜头）
const ENT_DUR = 0.55; // 单字入场所需秒
const STAGGER = 0.06; // 逐字入场错峰
const EXIT_DUR = 0.7; // 退场时长
const Z_PARALLAX = 46; // 句内逐词 z 间距

export class ShuttleGLVisualizer extends GLLyricEngine {
  constructor(container, opts) {
    super(container, opts);
    this._lastActive = -1;
    this._shake = { x: 0, y: 0, vx: 0, vy: 0 };
    this._time = 0;
  }

  _scene(posMs, dt, lvl) {
    this._time += dt;
    this._beginFrame();
    const W = this._cw, H = this._ch;
    if (!W || !H) return;

    // 镜头甩动：切句时给一个冲量，弹簧衰减
    if (this.activeIdx !== this._lastActive && this._lastActive >= 0) {
      this._shake.vx += (Math.random() - 0.5) * 240;
      this._shake.vy += (Math.random() - 0.5) * 180;
    }
    this._lastActive = this.activeIdx;
    const k = 220, c = 26;
    this._shake.vx += (-k * this._shake.x - c * this._shake.vx) * dt;
    this._shake.vy += (-k * this._shake.y - c * this._shake.vy) * dt;
    this._shake.x += this._shake.vx * dt;
    this._shake.y += this._shake.vy * dt;
    this._camera.x = this._shake.x;
    this._camera.y = this._shake.y;
    this._camera.z = 0;

    const bass = lvl.bass || 0;
    const burst = this._burst;
    const palCol = hexToRgb01(this.palette[1] || "#9b7bff");
    const white = [1, 1, 1];
    const activeIdx = this.activeIdx >= 0 ? this.activeIdx : 0;

    // 渲染：前一句（退场）+ 当前句（入场/悬停）
    const visible = [activeIdx - 1, activeIdx].filter((i) => i >= 0 && i < this._rows.length);
    for (const i of visible) {
      this._drawLine(i, posMs, W, H, i === activeIdx, bass, burst, palCol, white);
    }
    this._moving = true;
  }

  _drawLine(i, posMs, W, H, isActive, bass, burst, palCol, white) {
    const row = this._rows[i];
    if (!row) return;
    const lineStart = row.span.start;
    const lineEnd = row.span.end;
    const gap = this._fs * 0.2;
    let totalW = 0;
    for (const w of row.words) totalW += (w.atlas ? w.atlas.w : 0) + gap;
    totalW -= gap;
    let x = W / 2 - totalW / 2;
    const mid = (row.words.length - 1) / 2;

    // 退场进度（仅非当前句）
    let exitQ = 0;
    if (!isActive) exitQ = clamp((posMs - lineEnd) / EXIT_DUR, 0, 1);

    for (let j = 0; j < row.words.length; j++) {
      const w = row.words[j];
      if (!w.atlas) continue;
      const ww = w.atlas.w;
      const cx = x + ww / 2;
      x += ww + gap;

      // 逐词 z 视差：围绕 0 分布
      const baseZ = (j - mid) * Z_PARALLAX;

      let z = baseZ, alpha = 1, scale = 1, ry = 0;
      if (isActive) {
        const enterT = posMs - (lineStart + j * STAGGER * 1000);
        const p = clamp(enterT / (ENT_DUR * 1000), 0, 1);
        const e = easeOutCubic(p);
        z = FAR + (baseZ - FAR) * e;
        alpha = e;
        scale = 0.55 + 0.45 * e;
        ry = (1 - e) * 0.5;
      } else {
        // 退场：向镜头飞掠，逐词差异放大视差
        const e = easeOutCubic(exitQ);
        z = baseZ + e * FLY;
        alpha = 1 - clamp((exitQ - 0.55) / 0.45, 0, 1);
        scale = 1 + e * 0.5;
        ry = e * 0.9;
      }

      // 词级高亮
      const isCur = posMs >= w.start && posMs <= (w.end || w.start + 2000);
      let col = isActive ? (isCur ? white : palCol) : palCol;
      if (!isActive) col = [col[0] * 0.7, col[1] * 0.7, col[2] * 0.85];
      const sc = scale * (1 + (isCur ? bass * 0.1 + burst * 0.18 : 0));

      this._pushWord(w, {
        x: cx, y: H / 2, z,
        sx: sc, sy: sc,
        rx: 0, ry, rz: 0,
        color: col, alpha,
      });
      if (isActive) {
        const scr = this._projectToScreen(cx, H / 2, baseZ);
        if (scr) this._registerHit(row.lineIndex, scr.sx, scr.sy, ww / 2 + 16);
      }
    }
  }
}

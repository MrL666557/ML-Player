// vis-shuttle.js — Shuttle 穿梭飞行（伪 3D）
// 整体一句作为一个刚体：从随机方向由远及近飞入，停在随机的 3D 姿态上悬停，
// 换句时旧句朝镜头掠过。旋转只作用于整句，字块保持规整排版不做单独旋转，
// 避免字与字互相遮挡。句内字块按词级时间出现，AI 主题下复用词级排版。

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
} from "./vis-core.js";
import { clamp, easeOutCubic } from "./shared-utils.js";

const ENTER_MS = 760;
const OUT_MS = 640;
const WORD_MS = 300;
// 透视距离：所有 z 必须保持在它之内，否则会被投影到相机背后（镜像 / 倒转）
const PERSPECTIVE = 1400;

export class ShuttleVisualizer extends BaseVisualizer {
  constructor(container, opts = {}) {
    super(container, opts);
    this.lines = [];
    this.activeIdx = -1;
    this._words = [];
    this._cur = null; // 当前句
    this._flights = []; // 正在飞出的旧句
    // 镜头：甩动冲量 + 弹簧回正（过冲）+ 手抖噪波
    this._camEl = null;
    this._cam = {
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      yaw: 0,
      vyaw: 0,
      roll: 0,
      vroll: 0,
    };
    // AI 主题：词色 + 关键词层级（null 表示未启用）
    this.ai = null;
  }

  // 镜头容器：所有行都挂在它下面，镜头甩动作用于整层
  _ensureCam() {
    if (this._camEl && this._camEl.isConnected) return this._camEl;
    const cam = document.createElement("div");
    cam.className = "sh-cam";
    this.container.appendChild(cam);
    this._camEl = cam;
    return cam;
  }

  setAiStyle(style) {
    const next =
      style && Array.isArray(style.wordColors) && style.wordColors.length
        ? { wordColors: style.wordColors }
        : null;
    const had = !!this.ai;
    this.ai = next;
    if (!!next === had) return;
    // 播放中直接按新主题重建当前句（不重新播入场，避免突然又飞一次）
    if (this._raf && this.activeIdx >= 0) {
      this.container.innerHTML = "";
      this._camEl = null;
      this._flights = [];
      this._words = [];
      this._build({ instant: true });
    }
  }

  setLines(lines) {
    this.lines = lines || [];
    this.activeIdx = -1;
    this._words = [];
    this._cur = null;
    this._flights = [];
    this.container.innerHTML = "";
    this._camEl = null;
    Object.assign(this._cam, {
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      yaw: 0,
      vyaw: 0,
      roll: 0,
      vroll: 0,
    });
  }

  highlightLine(idx) {
    if (idx === this.activeIdx) return;
    this.activeIdx = idx;
    this._build();
  }

  start() {
    if (!this._raf) {
      this._lastTs = 0;
      this._raf = requestAnimationFrame(this._tick);
    }
  }

  // 生成一行 DOM（不插入），词块保持规整排版，只带 AI 层级 / 词色
  _createLine(idx) {
    const line = this.lines[idx];
    const next = idx + 1 < this.lines.length ? this.lines[idx + 1].time : null;
    const { main, sub } = splitParens(line.text);
    const tokens = buildWordTokens(
      { ...line, text: main },
      next,
      this.opts.wordsForLine ? this.opts.wordsForLine(line) : null,
    );

    const seed = (line.time || 1) + idx * 0.021;
    const el = document.createElement("div");
    el.className = "sh-line";
    el.dataset.i = idx;
    const row = document.createElement("div");
    row.className = "sh-row";
    el.appendChild(row);

    // AI 主题：词色区间 + 每字层级
    const ranges = this.ai ? buildAiColorRanges(main, this.ai.wordColors) : [];
    let cursor = 0;
    const words = [];

    tokens.forEach((w, i) => {
      const wordEl = document.createElement("span");
      wordEl.className = "sh-word";

      const off = main.indexOf(w.text, cursor);
      if (off >= 0) cursor = off + w.text.length;
      const hit =
        off >= 0
          ? ranges.find((r) => off < r.end && off + w.text.length > r.start)
          : null;
      const tier = this.ai ? aiWordTier(w.text, !!hit) : "body";
      const aseed = aiHash(`${idx}:${i}:${w.text}`);
      const baseScale = this.ai ? aiWordScale(tier, aseed) : 1;
      const baseDy = this.ai ? aiWordDy(tier, aseed) : 0;
      wordEl.classList.add(
        tier === "kw" ? "sh-w-kw" : tier === "weak" ? "sh-w-weak" : "sh-w-body",
      );

      const body = document.createElement("span");
      body.className = "sh-body";
      body.textContent = w.text.replace(/ /g, "\u00A0");
      if (hit) body.style.color = hit.color;
      wordEl.appendChild(body);

      const it = {
        el: wordEl,
        w,
        baseScale,
        baseDy,
        aiDy: 0,
        state: "new",
        _op: "",
      };
      wordEl.style.opacity = "0";
      row.appendChild(wordEl);
      words.push(it);

      if (/[A-Za-z0-9]/.test(w.text) && i < tokens.length - 1) {
        row.appendChild(document.createTextNode("\u00A0"));
      }
    });

    if (sub) {
      const subEl = document.createElement("div");
      subEl.className = "sh-sub";
      subEl.textContent = sub;
      el.appendChild(subEl);
    }

    return { el, words };
  }

  // 字块只做淡入 + 轻微上浮，不做独立旋转 / 纵深，保证互不遮挡
  _poseWord(it, e) {
    const y = it.aiDy + (1 - e) * 10;
    const s = (0.92 + 0.08 * e) * it.baseScale;
    it.el.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
  }

  _build(opts = {}) {
    const instant = !!opts.instant;
    const idx = this.activeIdx;
    if (idx < 0 || !this.lines[idx]) return;

    const now = performance.now();
    const W = this.container.clientWidth || window.innerWidth || 1200;
    const H = this.container.clientHeight || window.innerHeight || 800;
    const seed = (this.lines[idx].time || 1) + idx * 0.021;

    // 旧句：继续沿当前飞行方向飞出画面
    if (this._cur) {
      this._flights.push({ ...this._cur, outAt: now });
      this._cur = null;
    }

    const made = this._createLine(idx);
    const lineEl = made.el;
    const words = made.words;
    this._words = words;
    this._ensureCam().appendChild(lineEl);

    // 字号就绪后把 AI 的 em 错落换算成 px
    const fs = parseFloat(getComputedStyle(lineEl).fontSize) || 32;
    for (const it of words) it.aiDy = it.baseDy * fs;

    // 停靠姿态：每句随机的 3D 角度（限制在可读范围内，避免 90° / 倒转）
    // 停靠位置收在中间 8% 内，保证倾斜后整行仍完整落在歌词区内，不会被裁到
    const to = {
      x: (((seededRandom(seed, 91) - 0.5) * 16) / 100) * W,
      y: (((seededRandom(seed, 92) - 0.5) * 12) / 100) * H,
      z: 0,
      rx: (seededRandom(seed, 88) - 0.5) * 24,
      ry: (seededRandom(seed, 89) - 0.5) * 44,
      rz: (seededRandom(seed, 90) - 0.5) * 8,
    };

    // 飞入起点：方向随机，z 保持在透视距离内
    const side = Math.floor(seededRandom(seed, 93) * 4) % 4;
    let fx = 0;
    let fy = 0;
    if (side === 0) {
      fx = -W * 1.1;
      fy = (seededRandom(seed, 94) - 0.5) * H * 0.5;
    } else if (side === 1) {
      fx = W * 1.1;
      fy = (seededRandom(seed, 94) - 0.5) * H * 0.5;
    } else if (side === 2) {
      fx = (seededRandom(seed, 94) - 0.5) * W * 0.5;
      fy = -H * 1.1;
    } else {
      fx = (seededRandom(seed, 94) - 0.5) * W * 0.5;
      fy = H * 1.1;
    }
    const from = {
      x: fx,
      y: fy,
      z: -PERSPECTIVE * 0.62,
      rx: to.rx + (fy > 0 ? 1 : -1) * 22,
      ry: to.ry + (fx > 0 ? -1 : 1) * 26,
      rz: to.rz + (fx > 0 ? -1 : 1) * 6,
    };

    const dirX = Math.sign(to.x - from.x) || 1;
    const dirY = Math.sign(to.y - from.y) || 1;

    // 镜头甩动：顺着飞船来的方向给一个冲量，回正时带过冲
    if (!instant) {
      const kick = W / 1200;
      this._cam.vx += dirX * 620 * kick;
      this._cam.vy += dirY * 360 * kick;
      this._cam.vyaw += dirX * 10;
      this._cam.vroll += -dirY * 1.8;
    }

    this._cur = {
      el: lineEl,
      words,
      from: instant ? { ...to } : from,
      to,
      startAt: now - (instant ? ENTER_MS : 0),
      ph: seededRandom(seed, 97) * Math.PI * 2,
      dirX,
      dirY,
      side,
    };
    if (instant) lineEl.style.opacity = "1";
  }

  _tick(ts) {
    const posMs = this._getPosMs();
    const now = performance.now();
    const dt = this._lastTs
      ? Math.min(0.05, Math.max(0.008, (ts - this._lastTs) / 1000))
      : 0.016;
    this._lastTs = ts;
    const t = ts / 1000;
    const W = this.container.clientWidth || window.innerWidth || 1200;
    const H = this.container.clientHeight || window.innerHeight || 800;

    // 旧句掠过镜头
    if (this._flights.length) {
      for (let i = this._flights.length - 1; i >= 0; i--) {
        const fl = this._flights[i];
        const p = clamp((now - fl.outAt) / OUT_MS, 0, 1);
        const e = p * p;
        const tx = fl.to.x + fl.dirX * W * 1.25 * e;
        const ty =
          fl.to.y + (fl.side >= 2 ? (fl.side === 2 ? -1 : 1) * H * 0.9 * e : 0);
        const tz = Math.min(PERSPECTIVE * 0.42, fl.to.z + 760 * e);
        fl.el.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, ${tz.toFixed(
          0,
        )}px) rotateY(${(fl.to.ry + fl.dirX * 46 * e).toFixed(2)}deg) rotateX(${(
          fl.to.rx +
          (fl.side === 2 ? 24 : -24) * e
        ).toFixed(2)}deg) rotateZ(${(fl.to.rz * (1 - e)).toFixed(2)}deg)`;
        fl.el.style.opacity = (1 - p * p).toFixed(3);
        if (p >= 1) {
          fl.el.remove();
          this._flights.splice(i, 1);
        }
      }
    }

    // 当前句：入场飞行 → 悬停漂移
    const cur = this._cur;
    if (cur) {
      // const p = clamp((now - cur.startAt) / ENTER_MS, 0, 1);
      // const e = easeOutCubic(p);
      // const settled = p >= 1;
      // const hoverX = settled ? Math.sin(t * 0.42 + cur.ph) * 9 : 0;
      // const hoverY = settled ? Math.cos(t * 0.35 + cur.ph * 1.3) * 7 : 0;
      // const hoverZ = settled ? Math.sin(t * 0.26 + cur.ph) * 14 : 0;
      // // 飞行弧线：横着飞时上下兜一下，竖着飞时左右兜一下
      // const pbow = Math.sin(p * Math.PI);
      // const bowX = cur.side >= 2 ? pbow * 68 * cur.dirX : 0;
      // const bowY = cur.side < 2 ? pbow * 52 * cur.dirY : 0;
      // const x = cur.from.x + (cur.to.x - cur.from.x)* e + hoverX + bowX
      // const y = cur.from.y + (cur.to.y - cur.from.y)* e + hoverY + bowY
      // const z = cur.from.z + (cur.to.z - cur.from.z)* e + hoverZ
      // const ry =
      //   cur.from.ry + (cur.to.ry - cur.from.ry) * e + (settled ? Math.sin(t * 0.3 + cur.ph) * 4 : 0);
      // const rx =
      //   cur.from.rx +
      //   (cur.to.rx - cur.from.rx) * e +
      //   (settled ? Math.cos(t * 0.24 + cur.ph) * 3 : 0);
      // const rz = cur.from.rz + (cur.to.rz - cur.from.rz) * e;

      const p = clamp((now - cur.startAt) / ENTER_MS, 0, 1);
      const e = easeOutCubic(p);
      const settled = p >= 1;
      // 飞行阶段：hover值存在，但e还没到1，飞行动画的差值权重主导；时间一到e=1，直接无缝叠加hover，无硬跳转吸附
      const hoverX = Math.sin(t * 0.42 + cur.ph) * 9;
      const hoverY = Math.cos(t * 0.35 + cur.ph * 1.3) * 7;
      const hoverZ = Math.sin(t * 0.26 + cur.ph) * 14;
      const hoverRy = Math.sin(t * 0.3 + cur.ph) * 4;
      const hoverRx = Math.cos(t * 0.24 + cur.ph) * 3;
      // 飞行弧线：横着飞时上下兜一下，竖着飞时左右兜一下
      const pbow = Math.sin(p * Math.PI);
      const bowX = cur.side >= 2 ? pbow * 68 * cur.dirX : 0;
      const bowY = cur.side < 2 ? pbow * 52 * cur.dirY : 0;
      const x = cur.from.x + (cur.to.x - cur.from.x) * e + hoverX + bowX;
      const y = cur.from.y + (cur.to.y - cur.from.y) * e + hoverY + bowY;
      const z = cur.from.z + (cur.to.z - cur.from.z) * e + hoverZ;
      const ry = cur.from.ry + (cur.to.ry - cur.from.ry) * e + hoverRy;
      const rx = cur.from.rx + (cur.to.rx - cur.from.rx) * e + hoverRx;
      const rz = cur.from.rz + (cur.to.rz - cur.from.rz) * e;

      cur.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, ${clamp(
        z,
        -PERSPECTIVE * 0.62,
        PERSPECTIVE * 0.4,
      ).toFixed(
        0,
      )}px) rotateY(${ry.toFixed(2)}deg) rotateX(${rx.toFixed(2)}deg) rotateZ(${rz.toFixed(
        2,
      )}deg)`;
      cur.el.style.opacity = settled ? "1" : (0.2 + 0.8 * e).toFixed(3);
    }

    // 镜头：弹簧回正的甩动 + 轻微手抖
    // const cam = this._cam;
    // const K = 95;
    // const D = 11;
    // const spring = (key) => {
    //   const vk = "v" + key;
    //   cam[vk] += (-K * cam[key] - D * cam[vk]) * dt;
    //   cam[key] += cam[vk] * dt;
    // };
    // spring("x");
    // spring("y");
    // spring("yaw");
    // spring("roll");
    // const hx = Math.sin(t * 0.53) * 2.2 + Math.sin(t * 1.31 + 0.7) * 1.1;
    // const hy = Math.cos(t * 0.47) * 1.8 + Math.sin(t * 1.07 + 1.4) * 0.9;
    // if (this._camEl) {
    //   this._camEl.style.transform = `translate3d(${(cam.x + hx).toFixed(2)}px, ${(cam.y + hy).toFixed(
    //     2,
    //   )}px, 0) rotateY(${cam.yaw.toFixed(3)}deg) rotateZ(${(
    //     cam.roll +
    //     Math.sin(t * 0.6) * 0.15
    //   ).toFixed(3)}deg) scale(1.02)`;
    // }

    // 逐字出现
    this._words.forEach((it) => {
      const p = clamp((posMs - it.w.start) / WORD_MS, 0, 1);
      if (p <= 0) {
        if (it.state !== "waiting") {
          it.el.classList.remove("sh-active", "sh-passed");
          it.el.classList.add("sh-waiting");
          it.state = "waiting";
          it._op = "";
          it.el.style.opacity = "0";
        }
        return;
      }
      const e = easeOutCubic(p);
      this._poseWord(it, e);
      const op = e.toFixed(3);
      if (op !== it._op) {
        it.el.style.opacity = op;
        it._op = op;
      }
      const state = posMs <= it.w.end ? "active" : "passed";
      if (state !== it.state) {
        it.el.classList.remove("sh-waiting", "sh-active", "sh-passed");
        it.el.classList.add(`sh-${state}`);
        it.state = state;
      }
    });

    this._raf = requestAnimationFrame(this._tick);
  }
}

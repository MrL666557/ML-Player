const TAU = Math.PI * 2;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (cur, target, dt, rate = 6) =>
  cur + (target - cur) * Math.min(1, dt * rate);
const spectrumAt = (s, i) => s.bands.spectrum[i & 31] || 0;

export function makeJelly(rand = Math.random) {
  const tentacles = Array.from({ length: 10 }, (_, i) => ({
    spread: (i - 4.5) / 4.5,
    phase: rand() * TAU,
    len: 0.5 + rand() * 0.55,
    width: 1.1 + rand() * 1.3,
    bend: 0.7 + rand() * 0.6,
  }));
  return { tentacles, env: 0, wob: rand() * TAU };
}

export function drawJelly(ctx, s, pose, st) {
  const bass = s.bands.bass;
  const level = s.bands.level;
  st.env = smooth(st.env || 0, clamp(bass * 0.72 + level * 0.28, 0, 1), s.dt, 4.5);
  const beat = clamp(s.pulse || 0, 0, 1);
  const eff = st.env * 0.8 + beat * 0.45;
  const r = pose.r * (1 + eff * 0.16);
  const time = s.time;
  const swim = clamp((s.params && s.params.swim) ?? 1, 0.2, 3);
  const tent = clamp((s.params && s.params.tent) ?? 1, 0.4, 1.8);
  const breathe = Math.sin(time * 1.6 + st.wob) * 0.035;

  ctx.save();
  ctx.translate(
    pose.cx + Math.sin(time * 0.55 * swim + st.wob) * pose.r * 0.12,
    pose.cy + Math.sin(time * 0.85 * swim + st.wob * 1.4) * pose.r * 0.1,
  );
  ctx.scale(1 + breathe, 1 - breathe * 0.6);

  const halo = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 2.1);
  halo.addColorStop(0, s.rgb(0.2 + eff * 0.22));
  halo.addColorStop(0.45, s.rgb(0.08 + eff * 0.1));
  halo.addColorStop(1, s.rgb(0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 2.1, 0, TAU);
  ctx.fill();

  const dome = ctx.createRadialGradient(0, -r * 0.3, r * 0.08, 0, 0, r * 1.05);
  dome.addColorStop(0, s.rgb2(0.5 + eff * 0.28));
  dome.addColorStop(0.5, s.rgb(0.38 + eff * 0.24));
  dome.addColorStop(1, s.rgb(0.05));
  ctx.fillStyle = dome;
  ctx.beginPath();
  ctx.ellipse(0, 0, r, r * 0.95, 0, Math.PI, TAU);
  ctx.fill();

  const lobes = 8;
  const lw = Math.max(1, r * 0.045);
  ctx.strokeStyle = s.rgb(0.24 + eff * 0.24);
  ctx.lineWidth = lw;
  for (let i = 0; i < lobes; i++) {
    const x0 = -r + 2 * r * (i / lobes);
    ctx.beginPath();
    ctx.arc(x0 + r / lobes, r * 0.02, (r / lobes) * 0.92, 0, Math.PI);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.62, r * 0.62, 0, Math.PI * 1.12, Math.PI * 1.88);
  ctx.strokeStyle = s.rgb2(0.26 + eff * 0.3);
  ctx.lineWidth = Math.max(1, r * 0.055);
  ctx.stroke();

  const segs = 12;
  for (const t of st.tentacles) {
    const x0 = t.spread * r * 0.68;
    const y0 = r * 0.04;
    const len = r * (0.8 + t.len * 0.95) * (0.7 + eff * 0.7) * tent;
    const amp = r * (0.16 + eff * 0.26) * t.bend;
    const drift = Math.sin(time * 1.35 * swim + t.phase) * r * 0.18;

    const grad = ctx.createLinearGradient(x0, y0, x0 + drift, y0 + len);
    grad.addColorStop(0, s.rgb(0.62 + eff * 0.3));
    grad.addColorStop(0.55, s.rgb(0.3));
    grad.addColorStop(1, s.rgb(0));

    const drawWavy = (width, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      for (let k = 1; k <= segs; k++) {
        const p = k / segs;
        const wave =
          Math.sin(time * 2.1 * swim + t.phase + p * 5.2 + st.env * 2.4) * 0.72 +
          Math.sin(time * 1.1 * swim + t.phase * 1.7 + p * 9.5) * 0.28;
        ctx.lineTo(
          x0 + drift * p + wave * amp * p * Math.sqrt(p),
          y0 + len * p,
        );
      }
      ctx.stroke();
    };

    drawWavy(t.width * (1.5 + eff * 1.1), grad);
    drawWavy(Math.max(1, t.width * 0.6), s.rgb2(0.32 + eff * 0.2));
  }

  ctx.restore();
}

export function makeGarden(petals = 14, rand = Math.random) {
  return {
    petals: Array.from({ length: petals }, () => rand() * 0.5),
    env: 0,
    spin: rand() * TAU,
  };
}

export function drawGarden(ctx, s, pose, st) {
  st.env = smooth(st.env || 0, s.bands.bass, s.dt, 5);
  const base = pose.r;
  const spinSpeed = clamp((s.params && s.params.spin) ?? 1, 0.2, 3);
  const spin = st.spin + s.time * (0.08 + s.bands.level * 0.2) * spinSpeed;
  const n = st.petals.length;

  const haloR = base * (1.6 + st.env * 1.1);
  const halo = ctx.createRadialGradient(pose.cx, pose.cy, base * 0.2, pose.cx, pose.cy, haloR);
  halo.addColorStop(0, s.rgb2(0.22 + st.env * 0.24));
  halo.addColorStop(1, s.rgb2(0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(pose.cx, pose.cy, haloR, 0, TAU);
  ctx.fill();

  for (let i = 0; i < n; i++) {
    const v = spectrumAt(s, (i * 32) / n);
    st.petals[i] = smooth(st.petals[i], v, s.dt, 8);
    const pv = st.petals[i];
    const ang = (i / n) * TAU + spin;
    const len = base * (0.45 + pv * 1.7);
    const wid = base * (0.26 + pv * 0.22);

    ctx.save();
    ctx.translate(pose.cx, pose.cy);
    ctx.rotate(ang);
    ctx.fillStyle = i % 2 === 0 ? s.rgb(0.18 + pv * 0.3) : s.rgb2(0.16 + pv * 0.34);
    const rootX = base * 0.16;
    const tipX = rootX + len;
    const ctrlX = rootX + len * 0.55;
    ctx.beginPath();
    ctx.moveTo(rootX, 0);
    ctx.bezierCurveTo(ctrlX, -wid * 1.25, tipX - wid * 0.15, -wid * 0.6, tipX, 0);
    ctx.bezierCurveTo(tipX - wid * 0.15, wid * 0.6, ctrlX, wid * 1.25, rootX, 0);
    ctx.fill();
    ctx.restore();
  }

  const core = ctx.createRadialGradient(pose.cx, pose.cy, 1, pose.cx, pose.cy, base * (0.3 + st.env * 0.4));
  core.addColorStop(0, `rgba(255,251,220,${0.7 + st.env * 0.25})`);
  core.addColorStop(0.6, s.rgb2(0.5));
  core.addColorStop(1, s.rgb2(0));
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(pose.cx, pose.cy, base * (0.3 + st.env * 0.4), 0, TAU);
  ctx.fill();
}

export function drawGalaxy(ctx, s, st) {
  const want = Math.round(s.params.count ?? 180);
  if (!st.stars || st.want !== want) {
    st.want = want;
    st.stars = Array.from({ length: want }, () => ({
      x: Math.random(),
      y: Math.random(),
      bin: Math.floor(Math.random() * 32),
      phase: Math.random() * TAU,
      size: 0.7 + Math.random() * 1.8,
    }));
  }
  if (!st.meteors) st.meteors = [];

  st.bassAvg = smooth(st.bassAvg || 0, s.bands.bass, s.dt, 9);

  if (s.bands.bass > 0.45 && s.bands.bass > st.bassAvg * 1.25 + 0.02) {
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      st.meteors.push({
        x: Math.random() * s.w,
        y: -20 - Math.random() * s.h * 0.2,
        vx: -(60 + Math.random() * 160),
        vy: 140 + Math.random() * 260,
        life: 1,
      });
    }
  }

  const time = s.time;
  const starScale = clamp((s.params && s.params.size) ?? 1, 0.4, 2.2);
  for (const star of st.stars) {
    const v = spectrumAt(s, star.bin);
    const tw = 0.5 + 0.5 * Math.sin(time * 1.4 + star.phase);
    const alpha = clamp(0.1 + v * tw * 0.8, 0, 0.85);
    const size = star.size * starScale * (0.8 + v * 1.2);
    ctx.fillStyle = s.rgb2(alpha);
    ctx.beginPath();
    ctx.arc(star.x * s.w, star.y * s.h, size, 0, TAU);
    ctx.fill();
  }

  for (let i = st.meteors.length - 1; i >= 0; i--) {
    const m = st.meteors[i];
    m.x += m.vx * s.dt;
    m.y += m.vy * s.dt;
    m.life -= s.dt * 0.75;
    if (m.life <= 0) {
      st.meteors.splice(i, 1);
      continue;
    }
    const tailX = m.x - m.vx * 0.14;
    const tailY = m.y - m.vy * 0.14;
    const grad = ctx.createLinearGradient(m.x, m.y, tailX, tailY);
    grad.addColorStop(0, s.rgb2(clamp(m.life, 0, 1)));
    grad.addColorStop(1, s.rgb2(0));
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(m.x, m.y);
    ctx.lineTo(tailX, tailY);
    ctx.stroke();
  }
}

export function drawRipple(ctx, s, st) {
  if (!st.ripples) st.ripples = [];
  st.bassAvg = smooth(st.bassAvg || 0, s.bands.bass, s.dt, 9);
  st.idle = (st.idle || 0) + s.dt;

  const beat = s.bands.bass > 0.15 && s.bands.bass > st.bassAvg * 1.35 + 0.02;
  if (beat || st.idle > 1.1) {
    st.idle = 0;
    const count = beat ? 1 + Math.floor(Math.random() * 2) : 1;
    for (let k = 0; k < count; k++) {
      st.ripples.push({
        x: s.w * (0.1 + Math.random() * 0.8),
        y: s.h * (0.12 + Math.random() * 0.76),
        r: 1,
        life: 1,
        hue: Math.random(),
      });
    }
    if (st.ripples.length > 22) st.ripples.splice(0, st.ripples.length - 22);
  }

  const speed = 220 * (s.params.speed ?? 1);
  const baseWidth = s.params.width ?? 2;

  for (let i = st.ripples.length - 1; i >= 0; i--) {
    const p = st.ripples[i];
    p.r += speed * s.dt;
    p.life -= s.dt * 0.55;
    if (p.life <= 0) {
      st.ripples.splice(i, 1);
      continue;
    }
    const alpha = Math.pow(clamp(p.life, 0, 1), 1.4) * 0.8;
    const mixColor = p.hue > 0.5 ? s.rgb2 : s.rgb;
    ctx.strokeStyle = mixColor(alpha);
    ctx.lineWidth = baseWidth * (0.8 + p.life * 2.2);
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, TAU);
    ctx.stroke();

    ctx.strokeStyle = mixColor(alpha * 0.4);
    ctx.lineWidth = baseWidth * 0.5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.72, 0, TAU);
    ctx.stroke();
  }
}

export function drawVinyl(ctx, s, st) {
  st.rot = (st.rot || 0) + s.dt * (0.12 + s.bands.level * 1.6) * (s.params.speed ?? 1);
  const disc = Math.min(s.w, s.h) * (0.26 * (s.params.size ?? 1));
  const cx = s.w * 0.5;
  const cy = s.h * 0.5;
  const barLen = (s.params.bars ?? 0.6) * disc * 0.9;

  ctx.save();
  ctx.translate(cx, cy);

  const sheen = ctx.createRadialGradient(-disc * 0.3, -disc * 0.3, disc * 0.05, 0, 0, disc * 1.15);
  sheen.addColorStop(0, s.rgb2(0.1));
  sheen.addColorStop(1, s.rgb2(0));
  ctx.fillStyle = sheen;
  ctx.beginPath();
  ctx.arc(0, 0, disc * 1.15, 0, TAU);
  ctx.fill();

  ctx.save();
  ctx.rotate(st.rot);
  const body = ctx.createLinearGradient(-disc, -disc, disc, disc);
  body.addColorStop(0, "rgba(18,18,22,0.92)");
  body.addColorStop(0.5, "rgba(8,8,11,0.96)");
  body.addColorStop(1, "rgba(22,22,28,0.92)");
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, 0, disc, 0, TAU);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.055)";
  ctx.lineWidth = 1;
  for (let r = disc * 0.2; r < disc * 0.97; r += disc * 0.055) {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = Math.max(1, disc * 0.02);
  ctx.beginPath();
  ctx.arc(0, 0, disc * 0.985, 0, TAU);
  ctx.stroke();

  const label = ctx.createRadialGradient(0, 0, 0, 0, 0, disc * 0.28);
  label.addColorStop(0, s.rgb2(0.62));
  label.addColorStop(1, s.rgb(0.42));
  ctx.fillStyle = label;
  ctx.beginPath();
  ctx.arc(0, 0, disc * 0.28, 0, TAU);
  ctx.fill();

  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath();
  ctx.arc(0, 0, disc * 0.045, 0, TAU);
  ctx.fill();

  const stickers = s.stickers || [];
  const count = stickers.length;
  for (let i = 0; i < count; i++) {
    const stk = stickers[i] || {};
    const img = stk.img;
    if (!img || !img.complete || !img.naturalWidth) continue;
    const angle =
      Number.isFinite(stk.angle) && stk.angle !== 0
        ? stk.angle
        : (i / Math.max(1, count)) * TAU - Math.PI / 2;
    const radius = Math.min(
      disc * 0.92,
      stk.radius > 0
        ? disc * stk.radius
        : disc * (count === 1 ? 0.58 : i % 2 ? 0.76 : 0.54),
    );
    const size = disc * (stk.size > 0 ? stk.size : count === 1 ? 0.3 : 0.22);
    const ratio = img.naturalHeight / img.naturalWidth || 1;
    const w = size;
    const h = size * ratio;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = 0.94;
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    ctx.globalAlpha = 1;
    ctx.restore();
  }
  ctx.restore();

  for (let i = 0; i < 32; i++) {
    const ang = (i / 32) * TAU - Math.PI / 2;
    const v = spectrumAt(s, i);
    const r1 = disc * 1.02;
    const r2 = r1 + 2 + v * barLen;
    ctx.strokeStyle = i % 2 === 0 ? s.rgb(0.25 + v * 0.5) : s.rgb2(0.2 + v * 0.55);
    ctx.lineWidth = Math.max(2, (TAU * r1) / 32 - 2);
    ctx.beginPath();
    ctx.moveTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
    ctx.lineTo(Math.cos(ang) * r2, Math.sin(ang) * r2);
    ctx.stroke();
  }

  ctx.strokeStyle = s.rgb2(0.12);
  ctx.lineWidth = Math.max(1, disc * 0.035);
  ctx.beginPath();
  ctx.arc(0, 0, disc * 1.16, 0, TAU);
  ctx.stroke();

  ctx.restore();
}

export function drawMonster(ctx, s, pose, st) {
  const bass = s.bands.bass;
  const high = s.bands.treble;
  st.open = smooth(st.open || 0, bass, s.dt, 7);
  st.ear = smooth(st.ear || 0, high, s.dt, 9);

  if (st.blink == null) st.blink = 0;
  if (st.nextBlink == null) st.nextBlink = 2 + Math.random() * 3;
  st.blink -= s.dt;
  if (st.blink < -st.nextBlink) {
    st.blink = 0.16;
    st.nextBlink = 2.2 + Math.random() * 3.4;
  }
  const eyeScale = st.blink > 0 ? clamp(st.blink / 0.16, 0.15, 1) : 1;

  const R = pose.r;
  const body = R * (1 + st.open * 0.06);
  const time = s.time;

  ctx.save();
  ctx.translate(pose.cx, pose.cy + Math.sin(time * 1.4 + (st.wob || 0)) * R * 0.03);

  const halo = ctx.createRadialGradient(0, 0, body * 0.6, 0, 0, body * 1.9);
  halo.addColorStop(0, s.rgb(0.18 + bass * 0.12));
  halo.addColorStop(1, s.rgb(0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, body * 1.9, 0, TAU);
  ctx.fill();

  ctx.fillStyle = s.rgb(0.55);
  const earY = -body * 0.95 - st.ear * body * 0.22;
  ctx.beginPath();
  ctx.moveTo(-body * 0.72, -body * 0.5);
  ctx.lineTo(-body * 1.02, earY);
  ctx.lineTo(-body * 0.3, -body * 0.72);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(body * 0.72, -body * 0.5);
  ctx.lineTo(body * 1.02, earY);
  ctx.lineTo(body * 0.3, -body * 0.72);
  ctx.closePath();
  ctx.fill();

  const skin = ctx.createRadialGradient(-body * 0.3, -body * 0.4, body * 0.1, 0, 0, body * 1.05);
  skin.addColorStop(0, s.rgb2(0.85));
  skin.addColorStop(0.45, s.rgb(0.8));
  skin.addColorStop(1, s.rgb(0.42));
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(0, 0, body, 0, TAU);
  ctx.fill();

  const eyeR = body * 0.22 * eyeScale;
  const eyeX = body * 0.4;
  const eyeY = -body * 0.18;
  ctx.fillStyle = "rgba(255,255,255,0.94)";
  ctx.beginPath();
  ctx.ellipse(-eyeX, eyeY, body * 0.22, eyeR, 0, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(eyeX, eyeY, body * 0.22, eyeR, 0, 0, TAU);
  ctx.fill();

  ctx.fillStyle = "rgba(20,16,28,0.9)";
  const pupil = body * 0.1;
  ctx.beginPath();
  ctx.arc(-eyeX + body * 0.03, eyeY + (1 - eyeScale) * body * 0.1, pupil, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(eyeX + body * 0.03, eyeY + (1 - eyeScale) * body * 0.1, pupil, 0, TAU);
  ctx.fill();

  const mouthH = body * (0.06 + st.open * 0.42 * (s.params.mouth ?? 0.7));
  const mouthW = body * 0.5;
  ctx.fillStyle = "rgba(24,12,32,0.88)";
  ctx.beginPath();
  ctx.ellipse(0, body * 0.42, mouthW, mouthH, 0, 0, TAU);
  ctx.fill();

  if (mouthH > body * 0.14) {
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.beginPath();
    ctx.moveTo(-mouthW * 0.5, body * 0.42 - mouthH * 0.55);
    ctx.lineTo(-mouthW * 0.4, body * 0.42 - mouthH * 0.05);
    ctx.lineTo(-mouthW * 0.3, body * 0.42 - mouthH * 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(mouthW * 0.3, body * 0.42 - mouthH * 0.55);
    ctx.lineTo(mouthW * 0.4, body * 0.42 - mouthH * 0.05);
    ctx.lineTo(mouthW * 0.5, body * 0.42 - mouthH * 0.55);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = s.rgb2(0.22 + high * 0.2);
  ctx.beginPath();
  ctx.arc(-body * 0.62, body * 0.28, body * 0.14, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(body * 0.62, body * 0.28, body * 0.14, 0, TAU);
  ctx.fill();

  ctx.restore();
}

// ================= Terrain 频谱地形 =================
// 用 spectrum 当前沿高度，叠成一排排透视线框山脊，远窄近宽。
export function drawTerrain(ctx, s, st) {
  const p = s.params || {};
  const rows = Math.max(6, Math.round(p.rows ?? 14));
  const cols = 26;
  const height = clamp(p.height ?? 0.3, 0.08, 0.6);
  const baseline = clamp(p.base ?? 0.62, 0.3, 0.95);

  st.ease = st.ease || new Float32Array(cols);
  const gain = 1 + clamp(s.bands.level || 0, 0, 1) * 0.25;

  for (let c = 0; c < cols; c++) {
    const v = spectrumAt(s, Math.floor((c / cols) * 32));
    st.ease[c] = smooth(st.ease[c] || 0, v, s.dt, 5);
  }

  const cx = s.w * 0.5;
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    const depth = 1 - t;
    const scale = 0.42 + t * 0.95;
    const spanX = s.w * 0.72 * scale;
    const baseY = s.h * (baseline - 0.22) + s.h * 0.34 * (t * t);
    const amp = s.h * height * scale * gain;
    const alpha = 0.1 + t * 0.32;
    ctx.strokeStyle = r % 2 ? s.rgb2(alpha) : s.rgb(alpha);
    ctx.lineWidth = 0.8 + t * 1.1;
    ctx.beginPath();
    for (let c = 0; c < cols; c++) {
      const x = cx - spanX / 2 + (spanX * c) / (cols - 1);
      const hgt = st.ease[c] * amp * (0.55 + depth * 0.6);
      const y = baseY - hgt;
      if (c === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // 竖向网格：把同一列前后山脊连起来，形成地形网面
    if (r < rows - 1) {
      ctx.strokeStyle = s.rgb(alpha * 0.45);
      ctx.lineWidth = 0.7;
      for (let c = 0; c < cols; c += 3) {
        const x = cx - spanX / 2 + (spanX * c) / (cols - 1);
        const y = baseY - st.ease[c] * amp * (0.55 + depth * 0.6);
        const nx = cx - spanX / 2 + (spanX * c) / (cols - 1);
        const ny = baseY + s.h * 0.05;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(nx, ny);
        ctx.stroke();
      }
    }
  }

  const glow = ctx.createLinearGradient(0, s.h * 0.3, 0, s.h);
  glow.addColorStop(0, s.rgb(0));
  glow.addColorStop(1, s.rgb2(0.12 + (s.bands.bass || 0) * 0.16));
  ctx.fillStyle = glow;
  ctx.fillRect(0, s.h * 0.3, s.w, s.h * 0.7);
}

// ================= Polar 极坐标频谱环 =================
// 环形频谱 + 峰值拖尾，适合压在黑胶唱片外圈。
export function drawPolarRing(ctx, s, st) {
  const p = s.params || {};
  const inner = clamp(p.inner ?? 0.2, 0.08, 0.42);
  const length = clamp(p.length ?? 0.24, 0.05, 0.45);
  const tail = clamp(p.tail ?? 0.6, 0, 1);
  const bars = 72;

  if (!st.peak || st.peak.length !== bars) st.peak = new Float32Array(bars);

  const cx = s.w * 0.5;
  const cy = s.h * 0.5;
  const R = Math.min(s.w, s.h) * inner;
  const maxLen = Math.min(s.w, s.h) * length * (1 + (s.bands.level || 0) * 0.2);

  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < bars; i++) {
    const v = spectrumAt(s, Math.floor(i / 2));
    const ang = (i / bars) * TAU - Math.PI / 2 + s.time * 0.05;
    st.peak[i] = Math.max(v, (st.peak[i] || 0) - s.dt * 0.9);
    const len = R + v * maxLen;
    const x1 = Math.cos(ang) * R;
    const y1 = Math.sin(ang) * R;
    const x2 = Math.cos(ang) * len;
    const y2 = Math.sin(ang) * len;
    ctx.strokeStyle = i % 3 ? s.rgb(0.42 + v * 0.4) : s.rgb2(0.4 + v * 0.45);
    ctx.lineWidth = Math.max(1.5, R * 0.012);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    if (tail > 0 && st.peak[i] > 0.08) {
      const pr = R + st.peak[i] * maxLen;
      ctx.fillStyle = s.rgb2(0.35 * tail * clamp(st.peak[i], 0, 1));
      ctx.beginPath();
      ctx.arc(Math.cos(ang) * pr, Math.sin(ang) * pr, Math.max(1.2, R * 0.012), 0, TAU);
      ctx.fill();
    }
  }

  ctx.strokeStyle = s.rgb(0.14 + (s.bands.bass || 0) * 0.18);
  ctx.lineWidth = Math.max(1, R * 0.006);
  ctx.beginPath();
  ctx.arc(0, 0, R - 2, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

// ================= Water 波形水幕 =================
// 底部多层正弦波面，振幅由波形数据驱动，像一整片被声音推起的水幕。
export function drawWaterCurtain(ctx, s, st) {
  const p = s.params || {};
  const amp = clamp(p.amp ?? 0.14, 0.02, 0.4);
  const layers = Math.max(1, Math.round(p.layers ?? 3));
  const lift = clamp(p.lift ?? 0.72, 0.35, 0.95);
  const wave = s.bands.wave || [];
  const n = wave.length || 48;

  for (let l = 0; l < layers; l++) {
    const k = l / Math.max(1, layers - 1);
    const baseY = s.h * lift + l * s.h * 0.06;
    const alpha = 0.18 + (1 - k) * 0.22;
    ctx.strokeStyle = l % 2 ? s.rgb2(alpha) : s.rgb(alpha);
    ctx.lineWidth = 1.4 + (1 - k) * 1.6;
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const idx = i % n;
      const x = (s.w * i) / n;
      const wv = wave[idx] || 0;
      const swell =
        Math.sin(s.time * 1.6 + i * 0.35 + l * 0.9) * 0.35 +
        Math.sin(s.time * 0.7 + i * 0.11) * 0.2;
      const y =
        baseY - (wv * amp * s.h * (1 - k * 0.35) + swell * s.h * amp * 0.35);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const grad = ctx.createLinearGradient(0, baseY - s.h * amp, 0, s.h);
    grad.addColorStop(0, s.rgb(0));
    grad.addColorStop(0.4, s.rgb2(alpha * 0.35));
    grad.addColorStop(1, s.rgb2(0));
    ctx.fillStyle = grad;
    ctx.fillRect(0, baseY - s.h * amp, s.w, s.h - baseY + s.h * amp);
  }
}

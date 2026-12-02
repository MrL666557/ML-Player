// shared-utils.js — 跨模块共用的小工具
// 之前 clamp / easeOutCubic / smoothstep / clamp01 在多个 visualizer 里各写一份，
// 统一收在这里，改一处即全项目生效，也少一点重复解析。

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const clamp01 = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
};

export const easeOutCubic = (x) => 1 - (1 - x) ** 3;

export const smoothstep = (t) => {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
};

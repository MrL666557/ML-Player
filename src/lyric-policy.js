const STAFF_POLICY_KEY = "mlbox:lyric_staff_policy";
const STAFF_DWELL_KEY = "mlbox:lyric_staff_dwell";
const DEFAULT_DWELL = 1500;

const STAFF_TERMS = [
  "作词", "作曲", "编曲", "制作人", "出品人", "监制", "录音", "混音", "母带",
  "统筹", "发行", "原唱", "翻唱", "词", "曲", "和声", "和声编写", "吉他", "贝斯",
  "鼓", "键盘", "弦乐", "管乐", "合唱", "配唱", "人声编辑", "混音师", "母带师",
  "艺术指导", "视觉", "封面", "设计", "企划", "宣发", "版权", "OP", "SP",
  "lyrics", "lyric", "composer", "arranger", "producer", "executive producer",
  "mix", "mixer", "master", "mastering", "vocal", "vocals", "guitar", "bass",
  "drums", "keyboard", "strings", "art direction", "cover", "design", "op", "sp",
];

const STAFF_RE = new RegExp(
  `^(?:${STAFF_TERMS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s*[:：]`,
  "i",
);

function stripTags(text) {
  return String(text || "")
    .replace(/<\d+:\d+(?:[.:]\d+)?>/g, "")
    .replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isStaffCreditLine(text) {
  const content = stripTags(text);
  if (!content || content.length > 80) return false;
  return STAFF_RE.test(content);
}

export function getStaffPolicy() {
  const value = localStorage.getItem(STAFF_POLICY_KEY);
  return value === "hide" || value === "keep" || value === "smart" ? value : "smart";
}

export function getStaffDwellMs() {
  const value = parseInt(localStorage.getItem(STAFF_DWELL_KEY), 10);
  return Number.isFinite(value) ? Math.max(300, Math.min(8000, value)) : DEFAULT_DWELL;
}

export function setStaffPolicy(policy) {
  localStorage.setItem(STAFF_POLICY_KEY, policy === "hide" || policy === "keep" ? policy : "smart");
}

export function setStaffDwellMs(ms) {
  localStorage.setItem(STAFF_DWELL_KEY, String(Math.max(300, Math.min(8000, ms))));
}

function lrcTime(text) {
  const m = String(text || "").match(/^\s*\[(\d+):(\d{1,2})(?:[.:](\d+))?\]/);
  if (!m) return null;
  const fraction = (m[3] || "0").padEnd(3, "0").slice(0, 3);
  return (+m[1] * 60 + +m[2]) * 1000 + parseInt(fraction, 10);
}

export function filterStaffFromLrc(text, policy = getStaffPolicy(), dwellMs = getStaffDwellMs()) {
  if (!text || policy === "keep") return text || "";
  const rows = String(text).split("\n");
  const info = rows.map((row) => {
    const content = stripTags(row);
    const meta = /^\[(ti|ar|al|by|offset|re|ve|length):/i.test(content);
    return {
      row,
      content,
      time: lrcTime(row),
      staff: !meta && isStaffCreditLine(row),
      meta,
    };
  });
  const firstLyric = info.findIndex((item) => item.content && !item.staff && !item.meta);
  if (firstLyric < 0) return "";
  const lead = info.slice(0, firstLyric).filter((item) => item.staff);
  if (!lead.length) return text;
  if (policy === "hide") {
    return info
      .filter((item) => !(item.staff && info.indexOf(item) < firstLyric))
      .map((item) => item.row)
      .join("\n");
  }
  const firstTime = lead.find((item) => item.time !== null)?.time ?? null;
  const nextTime = info[firstLyric].time;
  const span = firstTime !== null && nextTime !== null ? nextTime - firstTime : 0;
  if (span >= dwellMs) return text;
  return info
    .filter((item) => !(item.staff && info.indexOf(item) < firstLyric))
    .map((item) => item.row)
    .join("\n");
}

export function applyStaffPolicyToLines(lines, policy = getStaffPolicy(), dwellMs = getStaffDwellMs()) {
  if (!Array.isArray(lines) || policy === "keep") return lines || [];
  const items = lines.map((line) => ({ line, staff: isStaffCreditLine(line.text) }));
  const firstLyric = items.findIndex((item) => !item.staff && item.line.text);
  if (firstLyric < 0) return [];
  const lead = items.slice(0, firstLyric).filter((item) => item.staff);
  if (!lead.length) return lines;
  if (policy === "hide") return items.filter((item, i) => !(item.staff && i < firstLyric)).map((item) => item.line);
  const firstTime = lead[0]?.line.time ?? 0;
  const nextTime = items[firstLyric]?.line.time ?? firstTime;
  if (nextTime - firstTime >= dwellMs) return lines;
  return items.filter((item, i) => !(item.staff && i < firstLyric)).map((item) => item.line);
}

const DAY_MS = 86400000;

function dayKeyOf(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function createListenStats({
  storageKey = "mlbox:listen_stats",
  now = () => Date.now(),
  limitSongs = 800,
  limitDays = 120,
  limitRecent = 60,
} = {}) {
  let data = load();
  let session = null;
  let lastSaveAt = 0;

  function blank() {
    return {
      version: 1,
      totalSec: 0,
      plays: 0,
      days: {},
      songs: {},
      artists: {},
      recent: [],
    };
  }

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (!raw || typeof raw !== "object") return blank();
      return {
        version: 1,
        totalSec: Number(raw.totalSec) || 0,
        plays: Number(raw.plays) || 0,
        days: raw.days && typeof raw.days === "object" ? raw.days : {},
        songs: raw.songs && typeof raw.songs === "object" ? raw.songs : {},
        artists: raw.artists && typeof raw.artists === "object" ? raw.artists : {},
        recent: Array.isArray(raw.recent) ? raw.recent : [],
      };
    } catch {
      return blank();
    }
  }

  function save(force = false) {
    const t = now();
    if (!force && t - lastSaveAt < 5000) return;
    lastSaveAt = t;
    try {
      localStorage.setItem(storageKey, JSON.stringify(data));
    } catch {}
  }

  function songKeyOf(song) {
    return String(song?.id || song?.url || `${song?.name || ""}|${song?.artist || ""}`);
  }

  function dayOf(ms) {
    const key = dayKeyOf(ms);
    if (!data.days[key]) data.days[key] = { sec: 0, plays: 0 };
    return data.days[key];
  }

  function trim() {
    const songs = Object.entries(data.songs).sort((a, b) => (b[1].last || 0) - (a[1].last || 0));
    for (const [key] of songs.slice(limitSongs)) delete data.songs[key];
    const days = Object.keys(data.days).sort().reverse();
    for (const key of days.slice(limitDays)) delete data.days[key];
    data.recent = data.recent.slice(0, limitRecent);
  }

  function start(song) {
    if (!song) return;
    const key = songKeyOf(song);
    const t = now();
    const item = data.songs[key] || { sec: 0, plays: 0, last: 0 };
    item.title = song.name || song.title || "未知歌曲";
    item.artist = song.artist || song.artists || "";
    item.cover = song.pic || song.cover || "";
    item.plays += 1;
    item.last = t;
    data.songs[key] = item;
    data.plays += 1;
    if (item.artist) {
      if (!data.artists[item.artist]) data.artists[item.artist] = { sec: 0, plays: 0 };
      data.artists[item.artist].plays += 1;
    }
    const day = dayOf(t);
    day.plays += 1;
    data.recent = [
      { key, title: item.title, artist: item.artist, cover: item.cover, at: t },
      ...data.recent.filter((entry) => entry.key !== key),
    ].slice(0, limitRecent);
    session = { key, artist: item.artist };
    lastSaveAt = 0;
    trim();
    save(true);
  }

  function tick(seconds = 1) {
    if (!session) return;
    const dt = Math.max(0, Math.min(10, Number(seconds) || 0));
    if (!dt) return;
    const t = now();
    const item = data.songs[session.key];
    if (!item) {
      session = null;
      return;
    }
    item.sec += dt;
    if (session.artist) {
      if (!data.artists[session.artist]) data.artists[session.artist] = { sec: 0, plays: 0 };
      data.artists[session.artist].sec += dt;
    }
    data.totalSec += dt;
    dayOf(t).sec += dt;
    save();
  }

  function snapshot(rangeDays = 7) {
    const today = new Date(now());
    today.setHours(0, 0, 0, 0);
    const keys = [];
    for (let i = rangeDays - 1; i >= 0; i -= 1) {
      const d = new Date(today.getTime() - i * DAY_MS);
      keys.push(dayKeyOf(d.getTime()));
    }
    const days = keys.map((key) => {
      const d = new Date(`${key}T00:00:00`);
      return {
        key,
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        sec: data.days[key]?.sec || 0,
        plays: data.days[key]?.plays || 0,
      };
    });
    const rangeSec = days.reduce((sum, day) => sum + day.sec, 0);
    const rangePlays = days.reduce((sum, day) => sum + day.plays, 0);
    const artists = Object.entries(data.artists)
      .map(([name, item]) => ({ name, ...item }))
      .sort((a, b) => b.sec - a.sec)
      .slice(0, 6);
    const songs = Object.entries(data.songs)
      .map(([key, item]) => ({ key, ...item }))
      .sort((a, b) => b.sec - a.sec || b.plays - a.plays)
      .slice(0, 6);
    let streak = 0;
    for (let i = 0; i < 365; i += 1) {
      const d = new Date(today.getTime() - i * DAY_MS);
      if ((data.days[dayKeyOf(d.getTime())]?.sec || 0) > 0) streak += 1;
      else if (i > 0) break;
    }
    return {
      totalSec: data.totalSec,
      plays: data.plays,
      songCount: Object.keys(data.songs).length,
      streak,
      rangeSec,
      rangePlays,
      days,
      artists,
      songs,
      recent: data.recent,
    };
  }

  function reset() {
    data = blank();
    session = null;
    save(true);
  }

  return { start, tick, snapshot, reset };
}

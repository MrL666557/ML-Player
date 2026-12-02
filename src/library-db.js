import { invoke } from "@tauri-apps/api/core";

const DB_VERSION = 1;
const DB_FILE_NAME = "structured.db";
let dbPromise = null;
let writeQueue = Promise.resolve();

function emptyDb() {
  return {
    version: DB_VERSION,
    tracks: [],
    lyrics: {},
    plays: [],
    kv: {},
    updated_at: 0,
  };
}

function normalizeDb(raw) {
  const base = emptyDb();
  if (!raw || typeof raw !== "object") return base;
  base.version = Number(raw.version) || DB_VERSION;
  base.tracks = Array.isArray(raw.tracks) ? raw.tracks.filter((row) => row && row.url) : [];
  if (raw.lyrics && !Array.isArray(raw.lyrics) && typeof raw.lyrics === "object") {
    base.lyrics = raw.lyrics;
  } else if (Array.isArray(raw.lyrics)) {
    for (const row of raw.lyrics) {
      if (row && row.key) base.lyrics[row.key] = row;
    }
  }
  base.plays = Array.isArray(raw.plays) ? raw.plays : [];
  base.kv = raw.kv && typeof raw.kv === "object" && !Array.isArray(raw.kv) ? raw.kv : {};
  base.updated_at = Number(raw.updated_at) || 0;
  return base;
}

async function loadDb() {
  if (dbPromise) return dbPromise;
  dbPromise = (async () => {
    try {
      const raw = await invoke("structured_db_load");
      return raw ? normalizeDb(JSON.parse(raw)) : emptyDb();
    } catch (err) {
      console.warn("[DB] load failed", err);
      return emptyDb();
    }
  })();
  return dbPromise;
}

function persist(db) {
  const data = JSON.stringify(db);
  writeQueue = writeQueue
    .then(() => invoke("structured_db_save", { data }))
    .catch((err) => {
      console.warn("[DB] save failed", err);
    });
  return writeQueue;
}

function touch(db) {
  db.updated_at = Date.now();
  return persist(db);
}

function normalizeTrack(song, folder) {
  return {
    url: song.url || song.path || song.localPath || "",
    folder: folder || "",
    name: song.name || "",
    artist: song.artist || "本地音乐",
    album: song.album || "",
    year: Number(song.year) || 0,
    track: Number(song.track) || 0,
    pic: song.pic || "",
    lyric_format: song.lyric_format || "",
    size: Number(song.size) || 0,
    mtime_ms: Number(song.mtime_ms) || 0,
    has_lyric: !!(song.lrc_text || song.localLrcText),
    updated_at: Date.now(),
  };
}

export async function saveLibrary(folder, songs) {
  try {
    const db = await loadDb();
    const byUrl = new Map();
    for (const song of songs || []) {
      const row = normalizeTrack(song, folder);
      if (row.url) byUrl.set(row.url, row);
    }
    db.tracks = Array.from(byUrl.values());
    db.kv.library_folder = folder || "";
    db.kv.library_count = db.tracks.length;
    touch(db);
    return db.tracks.length;
  } catch (err) {
    console.warn("[DB] saveLibrary failed", err);
    return 0;
  }
}

export async function getTracks(folder) {
  try {
    const db = await loadDb();
    return folder ? db.tracks.filter((row) => row.folder === folder) : db.tracks.slice();
  } catch (err) {
    return [];
  }
}

export async function putLyric(key, payload) {
  try {
    if (!key) return;
    const db = await loadDb();
    db.lyrics[key] = {
      key,
      format: payload.format || "lrc",
      source: payload.source || "",
      raw: String(payload.raw || "").slice(0, 1024 * 1024),
      line_count: payload.lines ? payload.lines.length : 0,
      has_word_timing: !!payload.hasWordTiming,
      translation_count: payload.translationCount || 0,
      background_count: payload.backgroundCount || 0,
      staff_count: payload.staffCount || 0,
      updated_at: Date.now(),
    };
    touch(db);
  } catch (err) {
    console.warn("[DB] putLyric failed", err);
  }
}

export async function getLyric(key) {
  try {
    const db = await loadDb();
    return db.lyrics[key] || null;
  } catch (err) {
    return null;
  }
}

export async function logPlay(song, position) {
  try {
    if (!song) return;
    const db = await loadDb();
    db.plays.push({
      track_key: song.localPath || song.url || song.name || "",
      name: song.name || "",
      artist: song.artist || "",
      album: song.album || "",
      position: Number(position) || 0,
      at: Date.now(),
    });
    if (db.plays.length > 5000) db.plays.splice(0, db.plays.length - 5000);
    touch(db);
  } catch (err) {
    console.warn("[DB] logPlay failed", err);
  }
}

export async function recentPlays(limit = 20) {
  try {
    const db = await loadDb();
    return db.plays
      .slice()
      .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
      .slice(0, Math.max(0, Number(limit) || 0));
  } catch (err) {
    return [];
  }
}

export async function getStats() {
  try {
    const db = await loadDb();
    return {
      tracks: db.tracks.length,
      lyrics: Object.keys(db.lyrics).length,
      plays: db.plays.length,
    };
  } catch (err) {
    return { tracks: 0, lyrics: 0, plays: 0 };
  }
}

export async function migrateLocalLibrary(lib) {
  if (!lib || !lib.songs || !lib.songs.length) return 0;
  return saveLibrary(lib.folder || "", lib.songs);
}

export async function clearAll() {
  try {
    dbPromise = Promise.resolve(emptyDb());
    const db = await dbPromise;
    await touch(db);
  } catch (err) {
    console.warn("[DB] clearAll failed", err);
  }
}

export async function getDatabasePath() {
  try {
    return await invoke("structured_db_path");
  } catch (err) {
    console.warn("[DB] path failed", err);
    return "";
  }
}

export async function flushDatabase() {
  try {
    await writeQueue;
  } catch (err) {
    console.warn("[DB] flush failed", err);
  }
}

window.mlLibraryDb = {
  saveLibrary,
  getTracks,
  putLyric,
  getLyric,
  logPlay,
  recentPlays,
  getStats,
  migrateLocalLibrary,
  clearAll,
  getDatabasePath,
  flushDatabase,
  fileName: DB_FILE_NAME,
};

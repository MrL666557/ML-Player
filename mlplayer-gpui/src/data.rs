use std::collections::hash_map::DefaultHasher;
use std::collections::BTreeSet;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::tag::Accessor;
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

const AUDIO_EXTS: &[&str] = &[
    "mp3", "flac", "wav", "ogg", "opus", "m4a", "aac", "alac", "aiff", "aif",
];
const LYRIC_EXTS: &[&str] = &["lrc", "txt", "srt", "vtt"];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Song {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: f64,
    pub cover: Option<String>,
    pub lyric: String,
    pub added_at: i64,
}

impl Song {
    pub fn key(&self) -> &str {
        &self.path
    }

    pub fn duration_text(&self) -> String {
        format_time(self.duration)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub songs: Vec<String>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RecentPlay {
    pub path: String,
    pub at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Settings {
    pub library_folder: String,
    pub volume: f32,
    pub accent: usize,
    pub repeat_all: bool,
    pub search_history: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            library_folder: String::new(),
            volume: 0.72,
            accent: 0,
            repeat_all: true,
            search_history: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AppData {
    pub songs: Vec<Song>,
    pub playlists: Vec<Playlist>,
    pub liked: BTreeSet<String>,
    pub recent: Vec<RecentPlay>,
    pub settings: Settings,
}

impl Default for AppData {
    fn default() -> Self {
        Self {
            songs: Vec::new(),
            playlists: Vec::new(),
            liked: BTreeSet::new(),
            recent: Vec::new(),
            settings: Settings::default(),
        }
    }
}

impl AppData {
    pub fn load() -> Self {
        let path = state_path();
        let Ok(raw) = fs::read_to_string(&path) else {
            return Self::default();
        };
        let mut data = serde_json::from_str::<Self>(&raw).unwrap_or_default();
        data.settings.volume = data.settings.volume.clamp(0.0, 1.0);
        data
    }

    pub fn save(&self) {
        let path = state_path();
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string_pretty(self) {
            let _ = fs::write(path, text);
        }
    }

    pub fn song(&self, key: &str) -> Option<&Song> {
        self.songs.iter().find(|song| song.path == key)
    }

    pub fn song_mut(&mut self, key: &str) -> Option<&mut Song> {
        self.songs.iter_mut().find(|song| song.path == key)
    }

    pub fn playlist(&self, id: &str) -> Option<&Playlist> {
        self.playlists.iter().find(|playlist| playlist.id == id)
    }

    pub fn playlist_mut(&mut self, id: &str) -> Option<&mut Playlist> {
        self.playlists
            .iter_mut()
            .find(|playlist| playlist.id == id)
    }

    pub fn liked_songs(&self) -> Vec<&Song> {
        self.songs
            .iter()
            .filter(|song| self.liked.contains(&song.path))
            .collect()
    }

    pub fn recent_songs(&self, limit: usize) -> Vec<&Song> {
        let mut rows = self.recent.iter().collect::<Vec<_>>();
        rows.sort_by_key(|row| -row.at);
        rows.into_iter()
            .filter_map(|row| self.song(&row.path))
            .take(limit)
            .collect()
    }

    pub fn push_recent(&mut self, key: &str) {
        let now = now_secs();
        self.recent.retain(|row| row.path != key);
        self.recent.insert(0, RecentPlay { path: key.to_string(), at: now });
        if self.recent.len() > 200 {
            self.recent.truncate(200);
        }
    }

    pub fn toggle_like(&mut self, key: &str) -> bool {
        if self.liked.contains(key) {
            self.liked.remove(key);
            false
        } else {
            self.liked.insert(key.to_string());
            true
        }
    }

    pub fn create_playlist(&mut self, name: &str) -> String {
        let clean = if name.trim().is_empty() {
            "新建歌单".to_string()
        } else {
            name.trim().to_string()
        };
        let id = format!("pl-{}", now_millis());
        self.playlists.insert(
            0,
            Playlist {
                id: id.clone(),
                name: clean,
                songs: Vec::new(),
                created_at: now_secs(),
            },
        );
        id
    }

    pub fn add_to_playlist(&mut self, playlist_id: &str, song_key: &str) -> bool {
        let Some(playlist) = self.playlist_mut(playlist_id) else {
            return false;
        };
        if playlist.songs.iter().any(|key| key == song_key) {
            return false;
        }
        playlist.songs.push(song_key.to_string());
        true
    }

    pub fn remove_from_playlist(&mut self, playlist_id: &str, song_key: &str) {
        if let Some(playlist) = self.playlist_mut(playlist_id) {
            playlist.songs.retain(|key| key != song_key);
        }
    }

    pub fn delete_playlist(&mut self, playlist_id: &str) {
        self.playlists.retain(|playlist| playlist.id != playlist_id);
    }

    pub fn playlist_songs(&self, playlist_id: &str) -> Vec<&Song> {
        let Some(playlist) = self.playlist(playlist_id) else {
            return Vec::new();
        };
        playlist
            .songs
            .iter()
            .filter_map(|key| self.song(key))
            .collect()
    }

    pub fn search_songs(&self, query: &str) -> Vec<&Song> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return self.songs.iter().collect();
        }
        self.songs
            .iter()
            .filter(|song| {
                song.title.to_lowercase().contains(&q)
                    || song.artist.to_lowercase().contains(&q)
                    || song.album.to_lowercase().contains(&q)
            })
            .collect()
    }

    pub fn search_playlists(&self, query: &str) -> Vec<&Playlist> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return self.playlists.iter().collect();
        }
        self.playlists
            .iter()
            .filter(|playlist| playlist.name.to_lowercase().contains(&q))
            .collect()
    }

    pub fn artists(&self) -> Vec<(String, Vec<String>)> {
        let mut map = std::collections::BTreeMap::<String, Vec<String>>::new();
        for song in &self.songs {
            let artist = if song.artist.trim().is_empty() {
                "未知歌手".to_string()
            } else {
                song.artist.clone()
            };
            map.entry(artist).or_default().push(song.path.clone());
        }
        map.into_iter().collect()
    }

    pub fn albums(&self) -> Vec<(String, Vec<String>)> {
        let mut map = std::collections::BTreeMap::<String, Vec<String>>::new();
        for song in &self.songs {
            let album = if song.album.trim().is_empty() {
                "未知专辑".to_string()
            } else {
                song.album.clone()
            };
            map.entry(album).or_default().push(song.path.clone());
        }
        map.into_iter().collect()
    }

    pub fn total_minutes(&self) -> u64 {
        self.songs
            .iter()
            .map(|song| song.duration as u64)
            .sum::<u64>()
            / 60
    }

    pub fn add_search_history(&mut self, query: &str) {
        let clean = query.trim();
        if clean.is_empty() {
            return;
        }
        self.settings.search_history.retain(|item| item != clean);
        self.settings.search_history.insert(0, clean.to_string());
        self.settings.search_history.truncate(10);
    }
}

pub fn scan_library(folder: &str) -> anyhow::Result<Vec<Song>> {
    let root = Path::new(folder);
    if !root.is_dir() {
        anyhow::bail!("文件夹不存在：{folder}");
    }
    let mut songs = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !AUDIO_EXTS.contains(&ext.as_str()) {
            continue;
        }
        if let Some(song) = read_song(path) {
            songs.push(song);
        }
    }
    songs.sort_by(|a, b| {
        a.artist
            .to_lowercase()
            .cmp(&b.artist.to_lowercase())
            .then(a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });
    Ok(songs)
}

fn read_song(path: &Path) -> Option<Song> {
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("未知歌曲")
        .to_string();
    let mut title = stem.clone();
    let mut artist = "本地音乐".to_string();
    let mut album = String::new();
    let mut duration = 0.0;
    let mut embedded_cover = None;
    let mut tagged = lofty::read_from_path(path).ok();

    if let Some(file) = tagged.as_mut() {
        duration = file.properties().duration().as_secs_f64();
        if let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) {
            if let Some(value) = tag.title().filter(|value| !value.trim().is_empty()) {
                title = value.to_string();
            }
            if let Some(value) = tag.artist().filter(|value| !value.trim().is_empty()) {
                artist = value.to_string();
            }
            if let Some(value) = tag.album() {
                album = value.to_string();
            }
            if let Some(picture) = tag.pictures().first() {
                embedded_cover = Some((
                    picture.data().to_vec(),
                    picture.mime_type().map(|mime| mime.as_str().to_string()),
                ));
            }
        }
    }

    let parent = path.parent().unwrap_or(Path::new("."));
    let mut cover = find_sidecar_image(parent, &stem)
        .or_else(|| find_folder_image(parent))
        .map(|path| path.to_string_lossy().to_string());
    if cover.is_none() {
        if let Some((data, mime)) = embedded_cover {
            cover = write_cover_cache(path, &data, mime.as_deref());
        }
    }

    let lyric = find_lyric(parent, &stem).unwrap_or_default();
    let added_at = fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_else(now_secs);

    Some(Song {
        path: path.to_string_lossy().to_string(),
        title,
        artist,
        album,
        duration,
        cover,
        lyric,
        added_at,
    })
}

fn find_sidecar_image(parent: &Path, stem: &str) -> Option<PathBuf> {
    IMAGE_EXTS.iter().find_map(|ext| {
        let path = parent.join(format!("{stem}.{ext}"));
        path.is_file().then_some(path)
    })
}

fn find_folder_image(parent: &Path) -> Option<PathBuf> {
    ["cover", "folder", "front", "album"]
        .iter()
        .find_map(|stem| find_sidecar_image(parent, stem))
}

fn find_lyric(parent: &Path, stem: &str) -> Option<String> {
    LYRIC_EXTS.iter().find_map(|ext| {
        let path = parent.join(format!("{stem}.{ext}"));
        if !path.is_file() {
            return None;
        }
        fs::read_to_string(path).ok().filter(|text| !text.trim().is_empty())
    })
}

fn write_cover_cache(audio_path: &Path, data: &[u8], mime: Option<&str>) -> Option<String> {
    let mut hasher = DefaultHasher::new();
    audio_path.hash(&mut hasher);
    data.len().hash(&mut hasher);
    let name = format!("{:x}", hasher.finish());
    let ext = match mime {
        Some("image/png") => "png",
        Some("image/webp") => "webp",
        Some("image/gif") => "gif",
        _ => "jpg",
    };
    let cache = state_path().parent()?.join("covers");
    fs::create_dir_all(&cache).ok()?;
    let target = cache.join(format!("{name}.{ext}"));
    if !target.exists() {
        fs::write(&target, data).ok()?;
    }
    Some(target.to_string_lossy().to_string())
}

pub fn state_path() -> PathBuf {
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    base.join("MLPlayerGPUI").join("state.json")
}

pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub fn format_time(seconds: f64) -> String {
    if !seconds.is_finite() || seconds <= 0.0 {
        return "00:00".to_string();
    }
    let total = seconds as u64;
    format!("{:02}:{:02}", total / 60, total % 60)
}

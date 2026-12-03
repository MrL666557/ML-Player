use std::fs::File;
use std::io::BufReader;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use rodio::{Decoder, OutputStream, OutputStreamHandle, Sink};

#[derive(Clone, Debug, Default)]
pub struct PlaybackState {
    pub path: String,
    pub playing: bool,
    pub paused: bool,
    pub finished: bool,
    pub position: f64,
    pub duration: f64,
    pub volume: f32,
    pub generation: u64,
    pub error: String,
}

enum Command {
    Play(PathBuf),
    Pause,
    Resume,
    Seek(f64),
    Volume(f32),
    Stop,
}

pub struct AudioEngine {
    tx: Sender<Command>,
    state: Arc<Mutex<PlaybackState>>,
}

impl AudioEngine {
    pub fn new(volume: f32) -> Self {
        let (tx, rx) = channel();
        let state = Arc::new(Mutex::new(PlaybackState {
            volume,
            ..PlaybackState::default()
        }));
        let worker_state = state.clone();
        thread::spawn(move || run_audio_thread(rx, worker_state, volume));
        Self { tx, state }
    }

    pub fn play(&self, path: PathBuf) {
        let _ = self.tx.send(Command::Play(path));
    }

    pub fn pause(&self) {
        let _ = self.tx.send(Command::Pause);
    }

    pub fn resume(&self) {
        let _ = self.tx.send(Command::Resume);
    }

    pub fn seek(&self, seconds: f64) {
        let _ = self.tx.send(Command::Seek(seconds.max(0.0)));
    }

    pub fn set_volume(&self, volume: f32) {
        let _ = self.tx.send(Command::Volume(volume.clamp(0.0, 1.0)));
    }

    pub fn stop(&self) {
        let _ = self.tx.send(Command::Stop);
    }

    pub fn snapshot(&self) -> PlaybackState {
        self.state
            .lock()
            .map(|state| state.clone())
            .unwrap_or_default()
    }
}

impl Drop for AudioEngine {
    fn drop(&mut self) {
        let _ = self.tx.send(Command::Stop);
    }
}

fn run_audio_thread(rx: Receiver<Command>, state: Arc<Mutex<PlaybackState>>, volume: f32) {
    let mut stream: Option<OutputStream> = None;
    let mut handle: Option<OutputStreamHandle> = None;
    let mut sink: Option<Sink> = None;
    let mut base = 0.0;
    let mut anchor = Instant::now();
    let mut paused = false;
    let mut duration = 0.0;
    let mut generation = 0u64;
    let mut volume = volume;

    loop {
        let command = rx.recv_timeout(Duration::from_millis(40));
        match command {
            Ok(Command::Play(path)) => {
                if let Some(old) = sink.take() {
                    old.stop();
                }
                if stream.is_none() {
                    match OutputStream::try_default() {
                        Ok((new_stream, new_handle)) => {
                            stream = Some(new_stream);
                            handle = Some(new_handle);
                        }
                        Err(error) => {
                            set_error(&state, format!("音频设备初始化失败：{error}"));
                            continue;
                        }
                    }
                }
                let Some(handle) = handle.as_ref() else {
                    continue;
                };
                let file = match File::open(&path) {
                    Ok(file) => file,
                    Err(error) => {
                        set_error(&state, format!("打开音频失败：{error}"));
                        continue;
                    }
                };
                let decoder = match Decoder::new(BufReader::new(file)) {
                    Ok(decoder) => decoder,
                    Err(error) => {
                        set_error(&state, format!("解码失败：{error}"));
                        continue;
                    }
                };
                duration = decoder
                    .total_duration()
                    .map(|value| value.as_secs_f64())
                    .unwrap_or(0.0);
                let new_sink = match Sink::try_new(handle) {
                    Ok(sink) => sink,
                    Err(error) => {
                        set_error(&state, format!("创建播放器失败：{error}"));
                        continue;
                    }
                };
                new_sink.set_volume(volume);
                new_sink.append(decoder);
                new_sink.play();
                sink = Some(new_sink);
                base = 0.0;
                anchor = Instant::now();
                paused = false;
                generation += 1;
                if let Ok(mut state) = state.lock() {
                    *state = PlaybackState {
                        path: path.to_string_lossy().to_string(),
                        playing: true,
                        paused: false,
                        finished: false,
                        position: 0.0,
                        duration,
                        volume,
                        generation,
                        error: String::new(),
                    };
                }
            }
            Ok(Command::Pause) => {
                if let Some(current) = sink.as_ref() {
                    base = current_position(base, anchor, paused, duration);
                    anchor = Instant::now();
                    current.pause();
                    paused = true;
                    if let Ok(mut state) = state.lock() {
                        state.playing = false;
                        state.paused = true;
                        state.position = base;
                    }
                }
            }
            Ok(Command::Resume) => {
                if let Some(current) = sink.as_ref() {
                    current.play();
                    anchor = Instant::now();
                    paused = false;
                    if let Ok(mut state) = state.lock() {
                        state.playing = true;
                        state.paused = false;
                        state.finished = false;
                    }
                }
            }
            Ok(Command::Seek(seconds)) => {
                if let Some(current) = sink.as_ref() {
                    let target = seconds.min(duration.max(seconds));
                    if current.try_seek(Duration::from_secs_f64(target)).is_ok() {
                        base = target;
                        anchor = Instant::now();
                        if let Ok(mut state) = state.lock() {
                            state.position = target;
                            state.finished = false;
                        }
                    }
                }
            }
            Ok(Command::Volume(value)) => {
                volume = value.clamp(0.0, 1.0);
                if let Some(current) = sink.as_ref() {
                    current.set_volume(volume);
                }
                if let Ok(mut state) = state.lock() {
                    state.volume = volume;
                }
            }
            Ok(Command::Stop) => {
                if let Some(current) = sink.take() {
                    current.stop();
                }
                stream = None;
                handle = None;
                paused = false;
                base = 0.0;
                duration = 0.0;
                if let Ok(mut state) = state.lock() {
                    *state = PlaybackState {
                        volume,
                        generation,
                        ..PlaybackState::default()
                    };
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }

        let Some(current) = sink.as_ref() else {
            continue;
        };
        let position = current_position(base, anchor, paused, duration);
        let empty = current.empty();
        if let Ok(mut state) = state.lock() {
            if !state.path.is_empty() {
                state.position = position;
                state.duration = duration;
                if empty && !paused {
                    state.position = duration;
                    state.playing = false;
                    state.paused = false;
                    state.finished = true;
                } else {
                    state.playing = !paused;
                    state.paused = paused;
                    if state.finished && !empty {
                        state.finished = false;
                    }
                }
            }
        }
    }
}

fn current_position(base: f64, anchor: Instant, paused: bool, duration: f64) -> f64 {
    let value = if paused {
        base
    } else {
        base + anchor.elapsed().as_secs_f64()
    };
    if duration > 0.0 {
        value.min(duration)
    } else {
        value
    }
}

fn set_error(state: &Arc<Mutex<PlaybackState>>, error: String) {
    if let Ok(mut state) = state.lock() {
        state.error = error;
        state.playing = false;
        state.paused = false;
        state.finished = false;
    }
}

//! 用 symphonia 直接解码 mp4 / m4a 音轨。
//!
//! rodio 0.20 解码 mp4 时会把数据源包成内部的 `ReadSeekSource`，其 `byte_len()`
//! 返回 `None`，symphonia 的 isomp4 读取器定位 moov 失败后，rodio 会走到
//! `unreachable!()` 直接 panic。B 站和汽水下载的都是 mp4 容器，所以这里自己搭
//! `MediaSourceStream`（能给出文件长度），解出来的样本仍按 `rodio::Source` 输出，
//! 播放链路其它部分不用改。

use std::collections::VecDeque;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Duration;

use rodio::Source;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// 带长度的文件源：`byte_len` 有值，isomp4 才能正常定位 moov。
struct FileSource {
    file: File,
    len: u64,
}

impl Read for FileSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.file.read(buf)
    }
}

impl Seek for FileSource {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        self.file.seek(pos)
    }
}

impl MediaSource for FileSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        Some(self.len)
    }
}

pub struct Mp4Audio {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    channels: u16,
    sample_rate: u32,
    total_duration: Option<Duration>,
    sample_buffer: Option<SampleBuffer<i16>>,
    pending: VecDeque<i16>,
}

impl Mp4Audio {
    pub fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|error| format!("打开音频失败：{error}"))?;
        let len = file.metadata().map(|meta| meta.len()).unwrap_or(0);
        let stream = MediaSourceStream::new(Box::new(FileSource { file, len }), Default::default());

        let mut hint = Hint::new();
        hint.with_extension("m4a");

        let probed = symphonia::default::get_probe()
            .format(
                &hint,
                stream,
                &FormatOptions {
                    enable_gapless: true,
                    ..Default::default()
                },
                &MetadataOptions::default(),
            )
            .map_err(|error| format!("无法识别音频容器：{error}"))?;
        let track = probed
            .format
            .tracks()
            .iter()
            .find(|track| track.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| "音频里没有可解码的轨道".to_string())?;
        let track_id = track.id;
        let decoder = symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())
            .map_err(|error| format!("不支持的音频编码：{error}"))?;
        let total_duration = track
            .codec_params
            .time_base
            .zip(track.codec_params.n_frames)
            .map(|(base, frames)| {
                let time = base.calc_time(frames);
                Duration::from_secs_f64(time.seconds as f64 + time.frac)
            });
        let channels = track
            .codec_params
            .channels
            .map(|value| value.count() as u16)
            .unwrap_or(2);
        let sample_rate = track.codec_params.sample_rate.unwrap_or(44100);

        let mut audio = Self {
            format: probed.format,
            decoder,
            track_id,
            channels,
            sample_rate,
            total_duration,
            sample_buffer: None,
            pending: VecDeque::new(),
        };
        // 先解一帧：真实声道数与采样率以解码结果为准
        let _ = audio.fill();
        Ok(audio)
    }

    /// 解一个包，把交错的 i16 样本塞进 pending。读到结尾返回 Ok。
    fn fill(&mut self) -> Result<(), String> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(packet) => packet,
                Err(Error::IoError(_)) => return Ok(()),
                Err(error) => return Err(format!("读取音频包失败：{error}")),
            };
            if packet.track_id() != self.track_id {
                continue;
            }
            match self.decoder.decode(&packet) {
                Ok(decoded) => {
                    if self.sample_buffer.is_none() {
                        let spec = *decoded.spec();
                        self.channels = spec.channels.count() as u16;
                        self.sample_rate = spec.rate;
                        self.sample_buffer =
                            Some(SampleBuffer::<i16>::new(decoded.capacity() as u64, spec));
                    }
                    if let Some(buffer) = self.sample_buffer.as_mut() {
                        buffer.copy_interleaved_ref(decoded);
                        self.pending.extend(buffer.samples().iter().copied());
                        return Ok(());
                    }
                }
                // 单个坏包跳过，交给下一包
                Err(Error::DecodeError(_)) => continue,
                Err(error) => return Err(format!("解码音频失败：{error}")),
            }
        }
    }
}

impl Iterator for Mp4Audio {
    type Item = i16;

    fn next(&mut self) -> Option<i16> {
        loop {
            if let Some(sample) = self.pending.pop_front() {
                return Some(sample);
            }
            if self.fill().is_err() {
                return None;
            }
            if self.pending.is_empty() {
                // 读到结尾
                return None;
            }
        }
    }
}

impl Source for Mp4Audio {
    fn current_frame_len(&self) -> Option<usize> {
        None
    }

    fn channels(&self) -> u16 {
        self.channels
    }

    fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    fn total_duration(&self) -> Option<Duration> {
        self.total_duration
    }

    /// 定位到指定时间。视频页的进度条、±10s 和键盘跳转都靠它。
    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        let seek_to = SeekTo::Time {
            time: pos.into(),
            track_id: Some(self.track_id),
        };
        self.format
            .seek(SeekMode::Accurate, seek_to)
            .map_err(|_| rodio::source::SeekError::NotSupported {
                underlying_source: std::any::type_name::<Self>(),
            })?;
        self.decoder.reset();
        self.pending.clear();
        Ok(())
    }
}

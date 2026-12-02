use rodio::source::Source;
use rodio::{Sink, OutputStream};
use rodio::cpal::traits::{DeviceTrait, HostTrait};
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::sync::{Arc, Condvar, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};

const EQ_FREQS: [f32; 10] = [32.0, 64.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0];
const EQ_Q: f32 = 1.4;

const FFT_SIZE: usize = 1024;
const SPECTRUM_BANDS: usize = 32;
const WAVE_POINTS: usize = 48;

/// 实时音频电平快照（0~1），供歌词页「音频响应」与 PV 可视化使用
#[derive(Clone, Default)]
pub struct LevelSnapshot {
    pub level: f32,
    pub bass: f32,
    pub treble: f32,
    /// 左/右声道 RMS（0~1），单声道时与 level 同步
    pub left: f32,
    pub right: f32,
    /// 声像：-1 全左，0 居中，1 全右
    pub pan: f32,
    /// 32 个对数间隔频段能量（0~1，已做快速上升/慢速衰减平滑）
    pub spectrum: Vec<f32>,
    /// 48 点下采样波形峰值（0~1）
    pub wave: Vec<f32>,
}

/// 电平统计累加器：按 ~1024 个采样（约 23ms）刷新一次，同时做一次 FFT
struct MeterAcc {
    sum_sq: f64,
    bass_sq: f64,
    treble_sq: f64,
    left_sq: f64,
    right_sq: f64,
    left_n: usize,
    right_n: usize,
    count: usize,
    low_lp: f64,
    high_lp: f64,
    low_alpha: f64,
    high_alpha: f64,
    /// 环形采样窗，存最近 FFT_SIZE 个采样
    window: Vec<f32>,
    win_pos: usize,
    hann: Vec<f32>,
    fft_re: Vec<f32>,
    fft_im: Vec<f32>,
    band_lo: [usize; SPECTRUM_BANDS],
    band_hi: [usize; SPECTRUM_BANDS],
    spectrum: [f32; SPECTRUM_BANDS],
    wave: [f32; WAVE_POINTS],
}

/// 迭代式基 2 FFT（原地），n 必须是 2 的幂
fn fft_radix2(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * std::f32::consts::PI / len as f32;
        let (wr, wi) = (ang.cos(), ang.sin());
        let half = len / 2;
        let mut start = 0;
        while start < n {
            let mut cur_r = 1.0f32;
            let mut cur_i = 0.0f32;
            for k in 0..half {
                let a = start + k;
                let b = a + half;
                let vr = re[b] * cur_r - im[b] * cur_i;
                let vi = re[b] * cur_i + im[b] * cur_r;
                re[b] = re[a] - vr;
                im[b] = im[a] - vi;
                re[a] += vr;
                im[a] += vi;
                let nr = cur_r * wr - cur_i * wi;
                cur_i = cur_r * wi + cur_i * wr;
                cur_r = nr;
            }
            start += len;
        }
        len <<= 1;
    }
}

impl MeterAcc {
    fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0) as f64;
        // 约 200Hz 低通近似低频能量，约 3kHz 低通用于推算高频能量
        let low_alpha = 1.0 - (-2.0 * std::f64::consts::PI * 200.0 / sr).exp();
        let high_alpha = 1.0 - (-2.0 * std::f64::consts::PI * 3000.0 / sr).exp();

        // 汉宁窗，减少频谱泄漏
        let mut hann = vec![0.0f32; FFT_SIZE];
        for (i, w) in hann.iter_mut().enumerate() {
            let phase = 2.0 * std::f32::consts::PI * i as f32 / FFT_SIZE as f32;
            *w = 0.5 - 0.5 * phase.cos();
        }

        // 对数频段划分：40Hz ~ 16kHz
        let bin_hz = (sample_rate.max(8000.0) as f64) / FFT_SIZE as f64;
        let f_lo = 40.0f64.max(bin_hz);
        let f_hi = 16000.0f64;
        let ratio = f_hi / f_lo;
        let mut band_lo = [0usize; SPECTRUM_BANDS];
        let mut band_hi = [1usize; SPECTRUM_BANDS];
        for i in 0..SPECTRUM_BANDS {
            let f0 = f_lo * ratio.powf(i as f64 / SPECTRUM_BANDS as f64);
            let f1 = f_lo * ratio.powf((i + 1) as f64 / SPECTRUM_BANDS as f64);
            let lo = ((f0 / bin_hz).floor() as usize).max(1);
            let hi = ((f1 / bin_hz).ceil() as usize).max(lo + 1);
            band_lo[i] = lo.min(FFT_SIZE / 2 - 1);
            band_hi[i] = hi.min(FFT_SIZE / 2);
            if band_hi[i] <= band_lo[i] {
                band_hi[i] = band_lo[i] + 1;
            }
        }

        Self {
            sum_sq: 0.0,
            bass_sq: 0.0,
            treble_sq: 0.0,
            left_sq: 0.0,
            right_sq: 0.0,
            left_n: 0,
            right_n: 0,
            count: 0,
            low_lp: 0.0,
            high_lp: 0.0,
            low_alpha,
            high_alpha,
            window: vec![0.0f32; FFT_SIZE],
            win_pos: 0,
            hann,
            fft_re: vec![0.0f32; FFT_SIZE],
            fft_im: vec![0.0f32; FFT_SIZE],
            band_lo,
            band_hi,
            spectrum: [0.0; SPECTRUM_BANDS],
            wave: [0.0; WAVE_POINTS],
        }
    }

    fn reset(&mut self) {
        self.sum_sq = 0.0;
        self.bass_sq = 0.0;
        self.treble_sq = 0.0;
        self.left_sq = 0.0;
        self.right_sq = 0.0;
        self.left_n = 0;
        self.right_n = 0;
        self.count = 0;
        for v in self.spectrum.iter_mut() {
            *v *= 0.5;
        }
        for v in self.wave.iter_mut() {
            *v *= 0.5;
        }
    }

    /// 对最近 1024 个采样做 FFT，更新 32 频段频谱与 48 点波形
    fn compute_spectrum(&mut self) {
        for i in 0..FFT_SIZE {
            let idx = (self.win_pos + i) % FFT_SIZE;
            self.fft_re[i] = self.window[idx] * self.hann[i];
            self.fft_im[i] = 0.0;
        }
        fft_radix2(&mut self.fft_re, &mut self.fft_im);

        for b in 0..SPECTRUM_BANDS {
            let lo = self.band_lo[b];
            let hi = self.band_hi[b];
            let mut sum = 0.0f32;
            for k in lo..hi {
                let re = self.fft_re[k];
                let im = self.fft_im[k];
                sum += (re * re + im * im).sqrt();
            }
            let cnt = (hi.saturating_sub(lo)).max(1) as f32;
            // 归一化到 0~1（幅度除以 FFT 长度的一半）
            let mag = sum / cnt / (FFT_SIZE as f32 * 0.5);
            let db = 20.0 * (mag + 1e-7).log10();
            // -70dB ~ 0dB 映射到 0~1
            let mut v = ((db + 70.0) / 70.0).clamp(0.0, 1.0);
            // 高频天然偏弱，做倾斜补偿
            let tilt = 0.55 + 0.9 * (b as f32 / (SPECTRUM_BANDS - 1) as f32);
            v = (v * tilt * 1.6).min(1.0);
            let s = &mut self.spectrum[b];
            // 上升快、下降慢，视觉更接近真实频谱
            if v > *s {
                *s = *s * 0.35 + v * 0.65;
            } else {
                *s = *s * 0.82 + v * 0.18;
            }
        }

        let block = FFT_SIZE / WAVE_POINTS;
        for w in 0..WAVE_POINTS {
            let mut peak = 0.0f32;
            for k in 0..block {
                let idx = (self.win_pos + w * block + k) % FFT_SIZE;
                peak = peak.max(self.window[idx].abs());
            }
            self.wave[w] = self.wave[w] * 0.7 + (peak * 3.0).min(1.0) * 0.3;
        }
    }
}

#[derive(Clone)]
struct BiquadCoeffs {
    b0: f64, b1: f64, b2: f64,
    a1: f64, a2: f64,
}

struct BiquadState {
    coeffs: BiquadCoeffs,
    z1: f64, z2: f64,
}

impl BiquadState {
    fn new() -> Self {
        Self {
            coeffs: BiquadCoeffs { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 },
            z1: 0.0, z2: 0.0,
        }
    }

    fn set_peaking(&mut self, freq: f32, gain_db: f32, q: f32, sample_rate: f32) {
        let w0 = 2.0 * std::f64::consts::PI * (freq as f64) / (sample_rate as f64);
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let a = 10.0_f64.powf(gain_db as f64 / 40.0);
        let alpha = sin_w0 / (2.0 * q as f64);
        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a;
        self.coeffs = BiquadCoeffs {
            b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
            a1: a1 / a0, a2: a2 / a0,
        };
    }

    fn set_lowshelf(&mut self, freq: f32, gain_db: f32, sample_rate: f32) {
        let w0 = 2.0 * std::f64::consts::PI * (freq as f64) / (sample_rate as f64);
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let a = 10.0_f64.powf(gain_db as f64 / 40.0);
        let alpha = sin_w0 / 2.0 * (a + 1.0 / a).sqrt() * 0.5;
        let tmp = 2.0 * alpha * a.sqrt().sqrt();
        let b0 = a * ((a + 1.0) - (a - 1.0) * cos_w0 + tmp);
        let b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) - (a - 1.0) * cos_w0 - tmp);
        let a0 = (a + 1.0) + (a - 1.0) * cos_w0 + tmp;
        let a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) + (a - 1.0) * cos_w0 - tmp;
        self.coeffs = BiquadCoeffs {
            b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
            a1: a1 / a0, a2: a2 / a0,
        };
    }

    fn set_highshelf(&mut self, freq: f32, gain_db: f32, sample_rate: f32) {
        let w0 = 2.0 * std::f64::consts::PI * (freq as f64) / (sample_rate as f64);
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let a = 10.0_f64.powf(gain_db as f64 / 40.0);
        let alpha = sin_w0 / 2.0 * (a + 1.0 / a).sqrt() * 0.5;
        let tmp = 2.0 * alpha * a.sqrt().sqrt();
        let b0 = a * ((a + 1.0) + (a - 1.0) * cos_w0 + tmp);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos_w0 - tmp);
        let a0 = (a + 1.0) - (a - 1.0) * cos_w0 + tmp;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) - (a - 1.0) * cos_w0 - tmp;
        self.coeffs = BiquadCoeffs {
            b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
            a1: a1 / a0, a2: a2 / a0,
        };
    }

    fn set_lowpass(&mut self, freq: f32, q: f32, sample_rate: f32) {
        let w0 = 2.0 * std::f64::consts::PI * (freq as f64) / (sample_rate as f64);
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q as f64);
        let b0 = (1.0 - cos_w0) / 2.0;
        let b1 = 1.0 - cos_w0;
        let b2 = (1.0 - cos_w0) / 2.0;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        self.coeffs = BiquadCoeffs {
            b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
            a1: a1 / a0, a2: a2 / a0,
        };
    }

    fn set_highpass(&mut self, freq: f32, q: f32, sample_rate: f32) {
        let w0 = 2.0 * std::f64::consts::PI * (freq as f64) / (sample_rate as f64);
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q as f64);
        let b0 = (1.0 + cos_w0) / 2.0;
        let b1 = -(1.0 + cos_w0);
        let b2 = (1.0 + cos_w0) / 2.0;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        self.coeffs = BiquadCoeffs {
            b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
            a1: a1 / a0, a2: a2 / a0,
        };
    }

    fn process(&mut self, x: f64) -> f64 {
        let c = &self.coeffs;
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }
}

struct EqChain {
    bands: Vec<BiquadState>,
    low_shelf: BiquadState,
    mid_peak: BiquadState,
    high_shelf: BiquadState,
    sample_rate: f32,
}

#[derive(Clone, Copy, PartialEq)]
pub struct EffectParams {
    pub enabled: bool,
    pub highpass: f32,
    pub lowpass: f32,
    pub drive: f32,
    pub crush: f32,
    pub width: f32,
    pub space: f32,
    pub punch: f32,
    pub preamp: f32,
}

impl Default for EffectParams {
    fn default() -> Self {
        Self {
            enabled: false,
            highpass: 20.0,
            lowpass: 20000.0,
            drive: 0.0,
            crush: 0.0,
            width: 1.0,
            space: 0.0,
            punch: 0.0,
            preamp: 0.0,
        }
    }
}

struct FxChain {
    hp: BiquadState,
    lp: BiquadState,
    sample_rate: f32,
    params: EffectParams,
    comp_env: f64,
    last_left: f64,
    reverb: [Vec<f64>; 2],
    reverb_pos: [usize; 2],
}

impl FxChain {
    fn new(sample_rate: f32) -> Self {
        let mut hp = BiquadState::new();
        hp.set_highpass(20.0, 0.707, sample_rate);
        let mut lp = BiquadState::new();
        lp.set_lowpass(20000.0, 0.707, sample_rate);
        Self {
            hp,
            lp,
            sample_rate,
            params: EffectParams::default(),
            comp_env: 0.0,
            last_left: 0.0,
            reverb: [vec![0.0; 4096], vec![0.0; 4096]],
            reverb_pos: [0, 0],
        }
    }

    fn apply(&mut self, p: EffectParams) {
        self.params = p;
        self.hp.set_highpass(p.highpass.clamp(10.0, 2000.0), 0.707, self.sample_rate);
        self.lp.set_lowpass(p.lowpass.clamp(1200.0, 20000.0), 0.707, self.sample_rate);
    }

    fn process(&mut self, x: f64, ch: u16, channels: u16) -> f64 {
        let p = self.params;
        if !p.enabled {
            return x;
        }
        let mut y = x * 10.0_f64.powf(p.preamp as f64 / 20.0);
        y = self.hp.process(y);
        y = self.lp.process(y);

        let drive = p.drive.clamp(0.0, 1.0) as f64;
        if drive > 0.001 {
            let gain = 1.0 + drive * 9.0;
            y = (y * gain).tanh() / gain.tanh();
        }

        let crush = p.crush.clamp(0.0, 1.0) as f64;
        if crush > 0.001 {
            let steps = 2.0_f64.powf(16.0 - crush * 14.0);
            y = (y * steps).round() / steps;
        }

        let punch = p.punch.clamp(0.0, 1.0) as f64;
        if punch > 0.001 {
            let abs = y.abs();
            self.comp_env = if abs > self.comp_env {
                self.comp_env + (abs - self.comp_env) * 0.35
            } else {
                self.comp_env + (abs - self.comp_env) * 0.03
            };
            let threshold = 0.125;
            let env = self.comp_env.max(1e-6);
            let ratio = 1.0 + punch * 8.0;
            let gain = if env > threshold {
                (threshold + (env - threshold) / ratio) / env
            } else {
                1.0
            };
            y *= gain;
        }

        let width = p.width.clamp(0.25, 2.0) as f64;
        if channels >= 2 {
            let slot = ch.min(1) as usize;
            if slot == 0 {
                self.last_left = y;
            } else {
                let mid = (y + self.last_left) * 0.5;
                let side = (y - self.last_left) * 0.5 * (0.5 + width * 0.5);
                y = mid + side;
            }
        }

        let space = p.space.clamp(0.0, 1.0) as f64;
        if space > 0.001 {
            let slot = ch.min(1) as usize;
            let pos = self.reverb_pos[slot];
            let delayed = self.reverb[slot][pos];
            self.reverb[slot][pos] = y + delayed * 0.32;
            self.reverb_pos[slot] = (pos + 1) % self.reverb[slot].len();
            y += delayed * space * 0.7;
        }

        y.clamp(-4.0, 4.0)
    }
}

impl EqChain {
    fn new(sample_rate: f32) -> Self {
        let mut bands: Vec<BiquadState> = Vec::new();
        for &freq in &EQ_FREQS {
            let mut b = BiquadState::new();
            b.set_peaking(freq, 0.0, EQ_Q, sample_rate);
            bands.push(b);
        }
        let mut low_shelf = BiquadState::new();
        low_shelf.set_lowshelf(200.0, 0.0, sample_rate);
        let mut mid_peak = BiquadState::new();
        mid_peak.set_peaking(2500.0, 0.0, 0.8, sample_rate);
        let mut high_shelf = BiquadState::new();
        high_shelf.set_highshelf(5000.0, 0.0, sample_rate);
        Self { bands, low_shelf, mid_peak, high_shelf, sample_rate }
    }

    fn set_eq_gains(&mut self, gains: &[f32]) {
        for (i, &freq) in EQ_FREQS.iter().enumerate() {
            let g = gains.get(i).copied().unwrap_or(0.0);
            self.bands[i].set_peaking(freq, g, EQ_Q, self.sample_rate);
        }
    }

    fn set_quality(&mut self, low: f32, mid: f32, high: f32) {
        self.low_shelf.set_lowshelf(200.0, low, self.sample_rate);
        self.mid_peak.set_peaking(2500.0, mid, 0.8, self.sample_rate);
        self.high_shelf.set_highshelf(5000.0, high, self.sample_rate);
    }

    fn process(&mut self, x: f64) -> f64 {
        let mut y = x;
        for b in &mut self.bands {
            y = b.process(y);
        }
        y = self.low_shelf.process(y);
        y = self.mid_peak.process(y);
        y = self.high_shelf.process(y);
        y
    }
}

struct EqSource<S: Source<Item = f32>> {
    inner: S,
    eq: EqChain,
    eq_enabled: Arc<AtomicBool>,
    eq_gains: Arc<Mutex<[f32; 10]>>,
    quality: Arc<Mutex<(f32, f32, f32)>>,
    sample_counter: usize,
    cached_enabled: bool,
    cached_gains: [f32; 10],
    cached_quality: (f32, f32, f32),
    effects: Arc<Mutex<EffectParams>>,
    fx: FxChain,
    cached_effects: EffectParams,
    meter: Arc<Mutex<LevelSnapshot>>,
    meter_acc: MeterAcc,
    /// 当前采样在本帧内的声道序号（0 左 / 1 右）
    ch_index: u16,
}

impl<S: Source<Item = f32>> EqSource<S> {
    fn new(
        inner: S,
        sample_rate: f32,
        eq_enabled: Arc<AtomicBool>,
        eq_gains: Arc<Mutex<[f32; 10]>>,
        quality: Arc<Mutex<(f32, f32, f32)>>,
        effects: Arc<Mutex<EffectParams>>,
        meter: Arc<Mutex<LevelSnapshot>>,
    ) -> Self {
        let enabled = eq_enabled.load(Ordering::Relaxed);
        let gains = eq_gains.lock().map(|g| *g).unwrap_or([0.0; 10]);
        let qual = quality.lock().map(|q| *q).unwrap_or((0.0, 0.0, 0.0));
        let fx_params = effects.lock().map(|p| *p).unwrap_or_default();
        let mut eq = EqChain::new(sample_rate);
        if enabled {
            eq.set_eq_gains(&gains);
            eq.set_quality(qual.0, qual.1, qual.2);
        }
        let mut fx = FxChain::new(sample_rate);
        fx.apply(fx_params);
        Self {
            inner,
            eq,
            eq_enabled,
            eq_gains,
            quality,
            effects,
            fx,
            cached_effects: fx_params,
            sample_counter: 0,
            cached_enabled: enabled,
            cached_gains: gains,
            cached_quality: qual,
            meter,
            meter_acc: MeterAcc::new(sample_rate),
            ch_index: 0,
        }
    }

    fn refresh_if_needed(&mut self) {
        self.sample_counter += 1;
        if self.sample_counter < 1024 {
            return;
        }
        self.sample_counter = 0;
        let new_enabled = self.eq_enabled.load(Ordering::Relaxed);
        let new_gains = self.eq_gains.lock().map(|g| *g).unwrap_or(self.cached_gains);
        let new_quality = self.quality.lock().map(|q| *q).unwrap_or(self.cached_quality);
        let new_effects = self.effects.lock().map(|p| *p).unwrap_or(self.cached_effects);
        let changed = new_enabled != self.cached_enabled
            || new_gains != self.cached_gains
            || new_quality != self.cached_quality;
        if changed {
            self.cached_enabled = new_enabled;
            self.cached_gains = new_gains;
            self.cached_quality = new_quality;
            if new_enabled {
                self.eq.set_eq_gains(&new_gains);
                self.eq.set_quality(new_quality.0, new_quality.1, new_quality.2);
            }
        }
        if new_effects != self.cached_effects {
            self.cached_effects = new_effects;
            self.fx.apply(new_effects);
        }
    }

    /// 采集一个原始采样，累计约 1024 个后写入电平快照
    fn meter_sample(&mut self, sample: f32, ch_index: u16, channels: u16) {
        let x = sample as f64;
        let acc = &mut self.meter_acc;
        // 写入环形窗，供 FFT / 波形使用
        acc.window[acc.win_pos] = sample;
        acc.win_pos = (acc.win_pos + 1) % FFT_SIZE;
        acc.low_lp += (x - acc.low_lp) * acc.low_alpha;
        acc.high_lp += (x - acc.high_lp) * acc.high_alpha;
        let bass = acc.low_lp;
        let treble = x - acc.high_lp;
        acc.sum_sq += x * x;
        acc.bass_sq += bass * bass;
        acc.treble_sq += treble * treble;
        // 声道能量：0 记为左，1 记为右；单声道时左右同取
        if channels < 2 || ch_index == 0 {
            acc.left_sq += x * x;
            acc.left_n += 1;
        }
        if channels < 2 || ch_index == 1 {
            acc.right_sq += x * x;
            acc.right_n += 1;
        }
        acc.count += 1;
        if acc.count < 1024 {
            return;
        }
        let n = acc.count as f64;
        let level = (acc.sum_sq / n).sqrt();
        let bass = (acc.bass_sq / n).sqrt();
        let treble = (acc.treble_sq / n).sqrt();
        let left = if acc.left_n > 0 {
            (acc.left_sq / acc.left_n as f64).sqrt()
        } else {
            level
        };
        let right = if acc.right_n > 0 {
            (acc.right_sq / acc.right_n as f64).sqrt()
        } else {
            level
        };
        // 声像：左右能量差归一化，-1 全左 / 1 全右
        let pan = if left + right > 1e-6 {
            ((right - left) / (right + left)) as f32
        } else {
            0.0
        };
        acc.compute_spectrum();
        acc.reset();
        if let Ok(mut snapshot) = self.meter.lock() {
            // 轻度平滑，避免电平跳变导致画面抖动
            snapshot.level = snapshot.level * 0.65 + (level * 4.0).min(1.0) as f32 * 0.35;
            snapshot.bass = snapshot.bass * 0.6 + (bass * 5.0).min(1.0) as f32 * 0.4;
            snapshot.treble = snapshot.treble * 0.6 + (treble * 6.0).min(1.0) as f32 * 0.4;
            snapshot.left = snapshot.left * 0.65 + (left * 4.0).min(1.0) as f32 * 0.35;
            snapshot.right = snapshot.right * 0.65 + (right * 4.0).min(1.0) as f32 * 0.35;
            snapshot.pan = snapshot.pan * 0.7 + pan * 0.3;
            snapshot.spectrum.clear();
            snapshot.spectrum.extend_from_slice(&acc.spectrum);
            snapshot.wave.clear();
            snapshot.wave.extend_from_slice(&acc.wave);
        }
    }
}

impl<S: Source<Item = f32>> EqSource<S> {
    /// 取一个采样并完成 EQ / 电平计量
    fn pull_sample(&mut self) -> Option<f32> {
        let sample = self.inner.next()?;
        let channels = self.inner.channels().max(1);
        let ch_index = self.ch_index;
        self.ch_index = if ch_index + 1 >= channels { 0 } else { ch_index + 1 };
        self.meter_sample(sample, ch_index, channels);
        self.refresh_if_needed();
        let mut val = sample as f64;
        if self.cached_enabled {
            val = self.eq.process(val);
        }
        let processed = self.fx.process(val, ch_index, channels);
        Some(processed as f32)
    }
}

impl<S: Source<Item = f32>> Iterator for EqSource<S> {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        self.pull_sample()
    }
}

impl<S: Source<Item = f32>> Source for EqSource<S> {
    fn current_frame_len(&self) -> Option<usize> {
        self.inner.current_frame_len()
    }
    fn channels(&self) -> u16 {
        self.inner.channels()
    }
    fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }
    fn total_duration(&self) -> Option<std::time::Duration> {
        self.inner.total_duration()
    }
    fn try_seek(&mut self, pos: std::time::Duration) -> Result<(), rodio::source::SeekError> {
        self.inner.try_seek(pos)
    }
}

/// 渐进式下载共享缓冲区：下载线程持续 push，解码线程阻塞读取
pub struct ProgressiveState {
    inner: Mutex<ProgInner>,
    cv: Condvar,
}

struct ProgInner {
    data: Vec<u8>,
    total: Option<u64>,
    done: bool,
    closed: bool,
    error: Option<String>,
}

impl ProgressiveState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(ProgInner {
                data: Vec::new(),
                total: None,
                done: false,
                closed: false,
                error: None,
            }),
            cv: Condvar::new(),
        }
    }

    pub fn set_total(&self, total: Option<u64>) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.total = total;
        }
    }

    pub fn push(&self, chunk: &[u8]) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.data.extend_from_slice(chunk);
            self.cv.notify_all();
        }
    }

    pub fn finish(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.done = true;
            self.cv.notify_all();
        }
    }

    pub fn fail(&self, message: String) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.error = Some(message);
            inner.done = true;
            self.cv.notify_all();
        }
    }

    /// 播放被停止/切歌时调用：唤醒仍在阻塞等待的解码线程，避免卡住音频线程
    pub fn close(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.closed = true;
            self.cv.notify_all();
        }
    }

    pub fn available(&self) -> usize {
        self.inner.lock().map(|i| i.data.len()).unwrap_or(0)
    }

    pub fn is_done(&self) -> bool {
        self.inner.lock().map(|i| i.done).unwrap_or(true)
    }

    pub fn is_closed(&self) -> bool {
        self.inner.lock().map(|i| i.closed).unwrap_or(true)
    }

    pub fn error(&self) -> Option<String> {
        self.inner.lock().ok().and_then(|i| i.error.clone())
    }

    pub fn snapshot(&self) -> Vec<u8> {
        self.inner
            .lock()
            .map(|i| i.data.clone())
            .unwrap_or_default()
    }
}

/// 给 rodio 解码器用的渐进式读取器：数据未到就阻塞，下载完成前不支持下超前的 seek
pub struct ProgressiveReader {
    state: Arc<ProgressiveState>,
    pos: usize,
}

impl ProgressiveReader {
    pub fn new(state: Arc<ProgressiveState>) -> Self {
        Self { state, pos: 0 }
    }
}

impl Read for ProgressiveReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut inner = self
            .state
            .inner
            .lock()
            .map_err(|_| std::io::Error::new(ErrorKind::Other, "音频缓冲锁失败"))?;
        let mut stalled = std::time::Duration::ZERO;
        loop {
            if inner.closed {
                // 播放已被停止/切歌：立刻结束，别把音频线程一直挂在这里
                return Ok(0);
            }
            if self.pos < inner.data.len() {
                let end = (self.pos + buf.len()).min(inner.data.len());
                let n = end - self.pos;
                buf[..n].copy_from_slice(&inner.data[self.pos..end]);
                self.pos = end;
                return Ok(n);
            }
            if inner.done {
                // 已经播放到已下载的末尾：当作正常结束，避免底层解码器报致命错误
                return Ok(0);
            }
            let (guard, timeout) = self
                .state
                .cv
                .wait_timeout(inner, std::time::Duration::from_millis(500))
                .map_err(|_| std::io::Error::new(ErrorKind::Other, "音频缓冲等待失败"))?;
            inner = guard;
            if timeout.timed_out() {
                stalled += std::time::Duration::from_millis(500);
                // 长时间没有任何数据进来，说明网络已卡死，避免音乐永久卡住
                if stalled >= std::time::Duration::from_secs(30) {
                    return Err(std::io::Error::new(
                        ErrorKind::TimedOut,
                        "音频数据长时间没有到达",
                    ));
                }
            } else {
                stalled = std::time::Duration::ZERO;
            }
        }
    }
}

impl Seek for ProgressiveReader {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let inner = self
            .state
            .inner
            .lock()
            .map_err(|_| std::io::Error::new(ErrorKind::Other, "音频缓冲锁失败"))?;
        let target: i64 = match pos {
            SeekFrom::Start(n) => n as i64,
            SeekFrom::Current(n) => self.pos as i64 + n,
            SeekFrom::End(n) => {
                let end = match inner.total {
                    Some(total) => total as i64,
                    None if inner.done => inner.data.len() as i64,
                    None => {
                        return Err(std::io::Error::new(
                            ErrorKind::Other,
                            "AUDIO_NOT_READY",
                        ))
                    }
                };
                end + n
            }
        };
        if target < 0 {
            return Err(std::io::Error::new(ErrorKind::InvalidInput, "seek 位置无效"));
        }
        let target = target as usize;
        if target > inner.data.len() {
            // 目标位置还没下载到，交给上层做「全量下载后再 seek」的退化处理
            return Err(std::io::Error::new(ErrorKind::Other, "AUDIO_NOT_READY"));
        }
        self.pos = target;
        Ok(target as u64)
    }
}

pub struct AudioEngine {
    stream: Option<OutputStream>,
    sink: Option<Sink>,
    output_device_name: Option<String>,
    eq_gains: Arc<Mutex<[f32; 10]>>,
    quality: Arc<Mutex<(f32, f32, f32)>>,
    effects: Arc<Mutex<EffectParams>>,
    eq_enabled: Arc<AtomicBool>,
    is_playing: Arc<AtomicBool>,
    duration: Arc<Mutex<Option<f64>>>,
    progressive: Option<Arc<ProgressiveState>>,
    levels: Arc<Mutex<LevelSnapshot>>,
    /// 播放倍速，切歌后需要重新应用到新 Sink
    speed: f32,
    /// 媒体时间轴锚点：sink.get_pos() 是“播放墙钟”（倍速下比媒体时间慢），
    /// 这里按 (base_media, base_wall) + 倍速 换算出真正的媒体位置，seek / 改倍速时重设锚点
    pos_base_media: Mutex<f64>,
    pos_base_wall: Mutex<f64>,
    /// 音量（0~1），切歌后需要重新应用到新 Sink
    volume: f32,
}

impl AudioEngine {
    pub fn new() -> Self {
        Self {
            stream: None,
            sink: None,
            output_device_name: None,
            eq_gains: Arc::new(Mutex::new([0.0; 10])),
            quality: Arc::new(Mutex::new((0.0, 0.0, 0.0))),
            effects: Arc::new(Mutex::new(EffectParams::default())),
            eq_enabled: Arc::new(AtomicBool::new(false)),
            is_playing: Arc::new(AtomicBool::new(false)),
            duration: Arc::new(Mutex::new(None)),
            progressive: None,
            levels: Arc::new(Mutex::new(LevelSnapshot::default())),
            speed: 1.0,
            pos_base_media: Mutex::new(0.0),
            pos_base_wall: Mutex::new(0.0),
            volume: 1.0,
        }
    }

    fn open_output_stream(&self) -> Result<(OutputStream, rodio::OutputStreamHandle), String> {
        if let Some(name) = self.output_device_name.as_deref() {
            let host = rodio::cpal::default_host();
            if let Ok(devices) = host.output_devices() {
                for device in devices {
                    if device.name().ok().as_deref() == Some(name) {
                        return OutputStream::try_from_device(&device)
                            .map_err(|e| format!("打开音频设备失败：{e}"));
                    }
                }
            }
        }
        OutputStream::try_default().map_err(|e| format!("音频设备初始化失败：{e}"))
    }

    pub fn list_output_devices() -> Result<Vec<String>, String> {
        let host = rodio::cpal::default_host();
        let mut names = Vec::new();
        if let Some(default) = host.default_output_device() {
            if let Ok(name) = default.name() {
                names.push(format!("{name}（默认）"));
            }
        }
        if let Ok(devices) = host.output_devices() {
            for device in devices {
                if let Ok(name) = device.name() {
                    if !names.iter().any(|item| item.trim_end_matches("（默认）") == name) {
                        names.push(name);
                    }
                }
            }
        }
        if names.is_empty() {
            names.push("系统默认设备".to_string());
        }
        Ok(names)
    }

    pub fn default_output_name() -> String {
        rodio::cpal::default_host()
            .default_output_device()
            .and_then(|device| device.name().ok())
            .unwrap_or_default()
    }

    pub fn output_snapshot() -> Result<(String, Vec<String>), String> {
        let host = rodio::cpal::default_host();
        let default = host
            .default_output_device()
            .and_then(|device| device.name().ok())
            .unwrap_or_default();
        let mut devices = Vec::new();
        if let Ok(list) = host.output_devices() {
            for device in list {
                if let Ok(name) = device.name() {
                    if !name.trim().is_empty() && !devices.iter().any(|item| item == &name) {
                        devices.push(name);
                    }
                }
            }
        }
        Ok((default, devices))
    }

    pub fn set_output_device(&mut self, name: &str) -> Result<(), String> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed == "系统默认设备" {
            self.output_device_name = None;
            return Ok(());
        }
        self.output_device_name = Some(trimmed.trim_end_matches("（默认）").to_string());
        Ok(())
    }

    pub fn play_file(&mut self, path: &str) -> Result<(), String> {
        let data = std::fs::read(path).map_err(|e| format!("读取文件失败：{e}"))?;
        self.play_bytes(data)
    }

    /// 从 URL 下载音频数据（异步，供命令层在「不持有引擎锁」时调用）
    /// 关键点：不创建阻塞式 runtime、不在这里持锁，否则会阻塞主线程导致窗口“未响应”
    pub async fn fetch_bytes(url: &str) -> Result<Vec<u8>, String> {
        let client = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))?;
        let resp = client
            .get(url)
            .header("Referer", "https://music.163.com/")
            .send()
            .await
            .map_err(|e| format!("请求失败：{e}"))?;
        if !resp.status().is_success() {
            // 避免把 403/404 的错误页写进磁盘缓存，导致之后一直播放失败
            return Err(format!("请求失败，状态码：{}", resp.status()));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("读取数据失败：{e}"))?;
        Ok(bytes.to_vec())
    }

    pub fn play_bytes(&mut self, data: Vec<u8>) -> Result<(), String> {
        if let Some(old) = self.progressive.take() {
            old.close();
        }
        let (_stream, stream_handle) = self.open_output_stream()?;

        let cursor = std::io::Cursor::new(data);
        let decoder = rodio::Decoder::new(cursor)
            .map_err(|e| format!("解码失败：{e}"))?;

        // 在 decoder 被 convert_samples 消费前，提取总时长
        let total_dur = decoder.total_duration();

        let sample_rate = decoder.sample_rate() as f32;
        let converted = decoder.convert_samples();

        let eq_source = EqSource::new(
            converted,
            sample_rate,
            self.eq_enabled.clone(),
            self.eq_gains.clone(),
            self.quality.clone(),
            self.effects.clone(),
            self.levels.clone(),
        );

        let sink = Sink::try_new(&stream_handle)
            .map_err(|e| format!("Sink创建失败：{e}"))?;
        sink.append(eq_source);
        sink.set_speed(self.speed);
        sink.set_volume(self.volume);

        self.stream = Some(_stream);
        self.sink = Some(sink);
        self.is_playing.store(true, Ordering::Relaxed);
        self.reset_levels();
        self.reset_clock();
        if let Ok(mut d) = self.duration.lock() {
            *d = total_dur.map(|dur| dur.as_secs_f64());
        }

        Ok(())
    }

    /// 渐进式播放：下载线程持续写入 buffer，解码线程边下边播
    pub fn play_progressive(
        &mut self,
        reader: ProgressiveReader,
        state: Arc<ProgressiveState>,
    ) -> Result<(), String> {
        if let Some(old) = self.progressive.take() {
            old.close();
        }
        let (_stream, stream_handle) = self.open_output_stream()?;

        let decoder = rodio::Decoder::new(reader).map_err(|e| format!("解码失败：{e}"))?;
        let total_dur = decoder.total_duration();
        let sample_rate = decoder.sample_rate() as f32;
        let converted = decoder.convert_samples();

        let eq_source = EqSource::new(
            converted,
            sample_rate,
            self.eq_enabled.clone(),
            self.eq_gains.clone(),
            self.quality.clone(),
            self.effects.clone(),
            self.levels.clone(),
        );

        let sink = Sink::try_new(&stream_handle)
            .map_err(|e| format!("Sink创建失败：{e}"))?;
        sink.append(eq_source);
        sink.set_speed(self.speed);
        sink.set_volume(self.volume);

        self.stream = Some(_stream);
        self.sink = Some(sink);
        self.is_playing.store(true, Ordering::Relaxed);
        self.reset_levels();
        self.reset_clock();
        if let Ok(mut d) = self.duration.lock() {
            *d = total_dur.map(|dur| dur.as_secs_f64());
        }
        self.progressive = Some(state);

        Ok(())
    }

    pub fn progressive_state(&self) -> Option<Arc<ProgressiveState>> {
        self.progressive.clone()
    }

    /// 读取实时音频电平（0~1）
    pub fn levels(&self) -> LevelSnapshot {
        self.levels.lock().map(|l| l.clone()).unwrap_or_default()
    }

    fn reset_levels(&self) {
        if let Ok(mut l) = self.levels.lock() {
            *l = LevelSnapshot::default();
        }
    }

    fn reset_clock(&self) {
        *self.pos_base_media.lock().unwrap() = 0.0;
        *self.pos_base_wall.lock().unwrap() = 0.0;
    }

    pub fn pause(&self) {
        if let Some(sink) = &self.sink {
            sink.pause();
        }
        self.is_playing.store(false, Ordering::Relaxed);
    }

    pub fn resume(&self) {
        if let Some(sink) = &self.sink {
            sink.play();
        }
        self.is_playing.store(true, Ordering::Relaxed);
    }

    pub fn stop(&mut self) {
        // 先唤醒可能阻塞在 read() 的解码线程，再停 sink
        if let Some(state) = self.progressive.take() {
            state.close();
        }
        if let Some(sink) = &self.sink {
            sink.stop();
        }
        self.sink = None;
        self.stream = None;
        self.is_playing.store(false, Ordering::Relaxed);
        self.reset_levels();
        self.reset_clock();
    }

    pub fn get_position(&self) -> f64 {
        if let Some(sink) = &self.sink {
            self.media_from_wall(sink.get_pos().as_secs_f64())
        } else {
            0.0
        }
    }

    /// sink.get_pos() 只按输出样本计时（倍速下等于墙钟），换算成媒体时间
    fn media_from_wall(&self, wall: f64) -> f64 {
        let base_media = *self.pos_base_media.lock().unwrap();
        let base_wall = *self.pos_base_wall.lock().unwrap();
        (base_media + (wall - base_wall).max(0.0) * self.speed as f64).max(0.0)
    }

    pub fn get_duration(&self) -> Option<f64> {
        self.duration.lock().ok().and_then(|d| *d)
    }

    pub fn set_duration(&self, dur: f64) {
        if let Ok(mut d) = self.duration.lock() {
            *d = Some(dur);
        }
    }

    pub fn seek(&self, pos_secs: f64) -> Result<(), String> {
        if let Some(sink) = &self.sink {
            // rodio 的 Speed 层会把 seek 位置再乘一次倍速，所以这里先按倍速换算成“墙钟位置”，
            // 保证外部传入的 pos_secs 始终是媒体时间
            let wall_target = pos_secs.max(0.0) / self.speed as f64;
            let result = sink.try_seek(std::time::Duration::from_secs_f64(wall_target));
            println!("[SEEK] rust seek to {}s, result: {:?}", pos_secs, result);
            if result.is_ok() {
                // 跳转后媒体位置即目标，重新钉锚点
                *self.pos_base_media.lock().unwrap() = pos_secs.max(0.0);
                *self.pos_base_wall.lock().unwrap() = sink.get_pos().as_secs_f64();
            }
            result.map_err(|e| format!("{e:?}"))
        } else {
            Err("当前没有可跳转的音频".to_string())
        }
    }

    pub fn is_paused(&self) -> bool {
        if let Some(sink) = &self.sink {
            sink.is_paused()
        } else {
            true
        }
    }

    pub fn is_empty(&self) -> bool {
        if let Some(sink) = &self.sink {
            sink.empty()
        } else {
            true
        }
    }

    pub fn set_volume(&mut self, vol: f32) {
        self.volume = vol.clamp(0.0, 1.0);
        if let Some(sink) = &self.sink {
            sink.set_volume(self.volume);
        }
    }

    /// 设置播放倍速（0.25x ~ 4x），并立即作用到当前 Sink
    pub fn set_speed(&mut self, speed: f32) {
        let s = speed.clamp(0.25, 4.0);
        let wall = self
            .sink
            .as_ref()
            .map(|sink| sink.get_pos().as_secs_f64())
            .unwrap_or(0.0);
        // 先用旧倍速把当前位置换算成媒体时间，再切换倍速并重设锚点
        let media = self.media_from_wall(wall);
        self.speed = s;
        *self.pos_base_media.lock().unwrap() = media;
        *self.pos_base_wall.lock().unwrap() = wall;
        if let Some(sink) = &self.sink {
            sink.set_speed(s);
        }
    }

    pub fn set_eq_enabled(&self, enabled: bool) {
        self.eq_enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn set_eq_gains(&self, gains: [f32; 10]) {
        if let Ok(mut g) = self.eq_gains.lock() {
            *g = gains;
        }
    }

    pub fn set_quality(&self, low: f32, mid: f32, high: f32) {
        if let Ok(mut q) = self.quality.lock() {
            *q = (low, mid, high);
        }
    }

    pub fn set_effect_chain(&self, params: EffectParams) {
        if let Ok(mut p) = self.effects.lock() {
            *p = params;
        }
    }

}

unsafe impl Send for AudioEngine {}
unsafe impl Sync for AudioEngine {}

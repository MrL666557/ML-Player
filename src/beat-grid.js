// beat-grid.js — BPM 网格
// 用低音上升沿（onset）估计节拍间隔，输出 BPM 与节拍包络，供呼吸 / 缩放类动效对齐真实鼓点。

export function createBeatGrid() {
  const st = {
    t: 0,
    bassAvg: 0,
    lastOnset: -1,
    intervals: [],
    bpm: 0,
  };

  function update(dt, bass) {
    const step = Math.min(0.05, Math.max(0.001, dt || 0.016));
    st.t += step;
    const a = st.bassAvg + (bass - st.bassAvg) * Math.min(1, step * 9);
    const rising = bass > a + 0.06 && bass > 0.12;
    if (rising) {
      const gap = st.lastOnset >= 0 ? st.t - st.lastOnset : 1;
      if (gap > 0.24) {
        if (st.lastOnset >= 0 && gap > 0.28 && gap < 2.4) {
          st.intervals.push(gap);
          if (st.intervals.length > 14) st.intervals.shift();
        }
        st.lastOnset = st.t;
      }
    }
    st.bassAvg = a;

    if (st.intervals.length >= 3) {
      const sorted = [...st.intervals].sort((x, y) => x - y);
      let med = sorted[Math.floor(sorted.length / 2)];
      let bpm = 60 / med;
      while (bpm < 70) bpm *= 2;
      while (bpm > 170) bpm /= 2;
      st.bpm = Math.round(bpm);
    }
  }

  function envelope() {
    if (st.lastOnset < 0) return 0;
    const age = st.t - st.lastOnset;
    if (age < 0) return 0;
    return Math.exp(-age * 3.4);
  }

  function phase() {
    if (!st.bpm) return 0;
    const period = 60 / st.bpm;
    const age = st.lastOnset < 0 ? 0 : st.t - st.lastOnset;
    return (age % period) / period;
  }

  return {
    update,
    envelope,
    phase,
    get bpm() {
      return st.bpm;
    },
    get locked() {
      return st.bpm > 0 && st.intervals.length >= 4;
    },
    reset() {
      st.t = 0;
      st.bassAvg = 0;
      st.lastOnset = -1;
      st.intervals = [];
      st.bpm = 0;
    },
  };
}

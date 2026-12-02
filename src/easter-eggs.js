// easter-eggs.js — 十个小彩蛋，纯前端装饰，不改变播放状态与数据
// 由 renderer 在初始化末尾调用一次，依赖注入 toast / isPlaying，避免和主逻辑耦合。

export function initEasterEggs({ toast, isPlaying, hasStarted } = {}) {
  if (window.__mlEggsInit) return;
  window.__mlEggsInit = true;
  const say = typeof toast === "function" ? toast : () => {};
  const playing = typeof isPlaying === "function" ? isPlaying : () => false;
  const started = typeof hasStarted === "function" ? hasStarted : () => true;

  // 彩蛋常驻：只做冷却，不设“本会话一次”
  const eggAt = Object.create(null);
  const ready = (key, cooldownMs) => {
    const now = performance.now();
    if (now - (eggAt[key] ?? -1e9) < cooldownMs) return false;
    eggAt[key] = now;
    return true;
  };

  const rain = (chars = ["♪", "♫", "✨", "🎵", "✦"], count = 28) => {
    const layer = document.createElement("div");
    layer.className = "egg-rain-layer";
    for (let i = 0; i < count; i++) {
      const s = document.createElement("span");
      s.className = "egg-rain-item";
      s.textContent = chars[i % chars.length];
      s.style.left = `${Math.random() * 100}vw`;
      s.style.animationDelay = `${Math.random() * 0.9}s`;
      s.style.animationDuration = `${1.6 + Math.random() * 1.4}s`;
      s.style.fontSize = `${14 + Math.random() * 16}px`;
      s.style.setProperty("--drift", `${(Math.random() - 0.5) * 120}px`);
      layer.appendChild(s);
    }
    document.body.appendChild(layer);
    setTimeout(() => layer.remove(), 3200);
  };

  // 1. 标题图标 3 秒内连点 5 次：转一圈 + 吐槽
  const logo = document.querySelector(".tb-icon");
  if (logo) {
    let count = 0;
    let timer = 0;
    logo.addEventListener("click", () => {
      count += 1;
      clearTimeout(timer);
      timer = setTimeout(() => (count = 0), 3000);
      if (count >= 5) {
        count = 0;
        logo.classList.remove("tb-icon-spin");
        void logo.offsetWidth;
        logo.classList.add("tb-icon-spin");
        setTimeout(() => logo.classList.remove("tb-icon-spin"), 950);
        say("别戳了，痒！");
      }
    });
  }

  // 2. 科乐美秘技：↑↑↓↓←→←→BA
  const KONAMI = [
    "ArrowUp",
    "ArrowUp",
    "ArrowDown",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "ArrowLeft",
    "ArrowRight",
    "b",
    "a",
  ];
  let konamiIdx = 0;
  document.addEventListener("keydown", (e) => {
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === KONAMI[konamiIdx]) {
      konamiIdx += 1;
      if (konamiIdx === KONAMI.length) {
        konamiIdx = 0;
        rain(["♪", "♫", "✨", "🎉", "🎵"], 40);
        say("秘技生效：音质 +1（并没有）");
      }
    } else {
      konamiIdx = key === KONAMI[0] ? 1 : 0;
    }
  });

  // 3. 双击播放键：按钮弹一下心跳环
  const playBtn = document.getElementById("play");
  if (playBtn) {
    playBtn.addEventListener("dblclick", () => {
      playBtn.classList.remove("play-egg-pulse");
      void playBtn.offsetWidth;
      playBtn.classList.add("play-egg-pulse");
      setTimeout(() => playBtn.classList.remove("play-egg-pulse"), 800);
      say("别戳心脏，它也会跳");
    });
  }

  // 4 / 5. 音量拉到 0 或快满（只在跨过阈值时触发，避免拖动刷屏）
  const volume = document.getElementById("volume");
  if (volume) {
    let lastVol = Number(volume.value);
    volume.addEventListener("input", () => {
      const v = Number(volume.value);
      if (v === 0 && lastVol > 0 && ready("vol0", 30000)) {
        say("0%：世界安静了，耳朵松了口气");
      }
      if (v >= 96 && lastVol < 96 && ready("vol100", 30000)) {
        say("耳朵：你礼貌吗？");
      }
      lastVol = v;
    });
  }

  // 6 / 7. 2.5 秒内连点下一首 / 上一首 5 次
  const burst = (id, text) => {
    const el = document.getElementById(id);
    if (!el) return;
    let count = 0;
    let timer = 0;
    el.addEventListener("click", () => {
      count += 1;
      clearTimeout(timer);
      timer = setTimeout(() => (count = 0), 2500);
      if (count >= 5) {
        count = 0;
        say(text);
      }
    });
  };
  burst("next", "碟片：我晕了，让我缓一下 🥏");
  burst("prev", "已经穿越回三分钟前了");

  // 8. 把进度拖到 96% 以上松手
  const seek = document.getElementById("seek");
  if (seek) {
    seek.addEventListener("change", () => {
      if (Number(seek.value) >= 960 && ready("seekend", 15000)) {
        say("尾奏也想被听完呀");
      }
    });
  }

  // 9. 暂停超过 150 秒：每段暂停触发一次，恢复播放后重新计时
  let pausedSince = 0;
  let pausedTold = false;
  setInterval(() => {
    if (!started()) {
      pausedSince = 0;
      pausedTold = false;
      return;
    }
    if (playing()) {
      pausedSince = 0;
      pausedTold = false;
      return;
    }
    if (!pausedSince) pausedSince = performance.now();
    if (performance.now() - pausedSince >= 150000 && !pausedTold) {
      pausedTold = true;
      say("暂停中，房间突然安静了下来");
    }
  }, 5000);

  // 10. 每次从播放页进入歌词页（关闭状态 → 打开状态才触发）
  const cover = document.getElementById("cover");
  const lyricPage = document.getElementById("lyric-page");
  if (cover && lyricPage) {
    cover.addEventListener("click", () => {
      const wasOpen = lyricPage.classList.contains("open");
      setTimeout(() => {
        if (wasOpen || !lyricPage.classList.contains("open")) return;
        if (ready("lyric_first", 60000)) say("欢迎来到歌词宇宙，慢慢听");
      }, 260);
    });
  }
}

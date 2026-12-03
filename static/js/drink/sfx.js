/* 아리채 오락실 · 술게임관 효과음·진동 — 음원 파일 없이 Web Audio 로 합성
   - 소리 켬/끔·진동 켬/끔은 허브와 같은 설정 키(arichae_mute · arichae_vibe)를 그대로 써요
   - 첫 터치 때 unlock() (브라우저 자동 재생 규칙) */
(function () {
  'use strict';
  let ctx = null, master = null;
  let muted = false, vibeOn = true;
  try {
    muted = localStorage.getItem('arichae_mute') === '1';
    vibeOn = localStorage.getItem('arichae_vibe') !== '0';
  } catch (e) { /* 무시 */ }

  function unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.55;
        master.connect(ctx.destination);
      } catch (e) { ctx = null; return; }
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  function tone(freq, dur, opt) {
    if (muted || !ctx) return;
    opt = opt || {};
    const t0 = ctx.currentTime + (opt.at || 0);
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = opt.type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (opt.to) o.frequency.exponentialRampToValueAtTime(opt.to, t0 + dur);
    const v = opt.vol == null ? 0.3 : opt.vol;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + Math.min(0.012, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise(dur, opt) {
    if (muted || !ctx) return;
    opt = opt || {};
    const t0 = ctx.currentTime + (opt.at || 0);
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = opt.filter || 'bandpass';
    f.frequency.value = opt.freq || 1800;
    const g = ctx.createGain();
    g.gain.value = opt.vol == null ? 0.2 : opt.vol;
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t0);
  }

  const SFX = {
    tap() { tone(880, 0.05, { type: 'triangle', vol: 0.12 }); },
    lock() { tone(660, 0.07, { type: 'square', vol: 0.12 }); tone(990, 0.12, { type: 'triangle', vol: 0.18, at: 0.06 }); },
    bad() { tone(220, 0.16, { type: 'sawtooth', vol: 0.14, to: 160 }); },
    count() { tone(740, 0.12, { type: 'square', vol: 0.14 }); },
    go() { tone(988, 0.1, { type: 'square', vol: 0.16 }); tone(1318, 0.22, { type: 'square', vol: 0.16, at: 0.09 }); },
    other() { tone(520, 0.06, { type: 'triangle', vol: 0.08 }); },
    tick(speed) {   // 가로줄 통과 — 빨라질수록 음이 올라감
      const f = 1200 + Math.min(1, speed || 0) * 900;
      tone(f, 0.035, { type: 'square', vol: 0.07 });
    },
    whoosh() { noise(0.35, { filter: 'bandpass', freq: 900, vol: 0.18 }); tone(300, 0.35, { type: 'sine', vol: 0.08, to: 900 }); },
    drum() { tone(140, 0.12, { type: 'sine', vol: 0.35, to: 60 }); noise(0.05, { freq: 3000, vol: 0.05 }); },
    stop() { tone(110, 0.25, { type: 'sine', vol: 0.4, to: 50 }); noise(0.12, { filter: 'lowpass', freq: 600, vol: 0.25 }); },
    alarm() {   // 당첨(벌칙) 경고음 — 올라가는 사이렌 3번
      for (let i = 0; i < 3; i++) {
        tone(620, 0.22, { type: 'sawtooth', vol: 0.16, to: 1240, at: i * 0.26 });
      }
      tone(1480, 0.5, { type: 'square', vol: 0.12, at: 0.8 });
    },
    fanfare() {   // 통과 — 밝은 아르페지오
      [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.18, { type: 'triangle', vol: 0.2, at: i * 0.09 }));
      tone(1318, 0.45, { type: 'triangle', vol: 0.2, at: 0.38 });
    },
  };

  function vibrate(p) {
    if (!vibeOn) return;
    try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* 미지원 기기 무시 */ }
  }
  function setMuted(v) {
    muted = !!v;
    try { localStorage.setItem('arichae_mute', muted ? '1' : '0'); } catch (e) { /* 무시 */ }
  }
  function setVibe(v) {
    vibeOn = !!v;
    try { localStorage.setItem('arichae_vibe', vibeOn ? '1' : '0'); } catch (e) { /* 무시 */ }
  }

  window.DrinkSfx = { unlock, SFX, vibrate, setMuted, setVibe, isMuted: () => muted, isVibe: () => vibeOn };
})();

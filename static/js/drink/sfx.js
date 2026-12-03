/* 아리채 오락실 · 술게임관 효과음·배경음·진동 — 음원 파일 없이 Web Audio 로 합성
   - 효과음 설계도와 배경음 루프는 synth.js (공개 영상 도구와 같은 코드)
   - 설정 키: 배경음 drink_bgm · 효과음 drink_sfx (따로 끄기) · 진동 arichae_vibe(허브와 같음)
     예전 arichae_mute='1' 이면 첫 방문 기본값만 둘 다 끔, 그 뒤로는 새 키가 우선
   - 첫 터치 때 unlock() (아이폰·Safari 자동 재생 규칙) → AudioContext resume
   - 장면(setScene): home(꺼 둠) · lobby/pick(흐름) · reveal(1초 안팎으로 줄임 → 두구두구) · result(아주 작게)
   - 페이지가 숨으면 멈추고, 돌아오면(켜져 있으면) 다시 */
(function () {
  'use strict';
  const SY = window.DrinkSynth;
  let ctx = null, sfxBus = null, bgmBus = null, bgmSrc = null, bgmBuf = null;
  let sfxOn = true, bgmOn = true, vibeOn = true;
  let scene = 'home';
  const BGM_VOL = 0.32;      // 배경음 최대(효과음 버스 0.55 보다 낮게, 루프 자체 최대 0.6)
  const SCENE_LV = { home: 0, lobby: 1, pick: 1, reveal: 0.12, result: 0.3 };
  try {
    const b = localStorage.getItem('drink_bgm'), s = localStorage.getItem('drink_sfx');
    const oldMute = localStorage.getItem('arichae_mute') === '1';
    bgmOn = b == null ? !oldMute : b === '1';
    sfxOn = s == null ? !oldMute : s === '1';
    vibeOn = localStorage.getItem('arichae_vibe') !== '0';
  } catch (e) { /* 무시 */ }

  function unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        ctx = new AC();
        sfxBus = ctx.createGain();
        sfxBus.gain.value = 0.55;
        sfxBus.connect(ctx.destination);
        bgmBus = ctx.createGain();
        bgmBus.gain.value = 0;
        bgmBus.connect(ctx.destination);
      } catch (e) { ctx = null; return; }
    }
    if (ctx.state === 'suspended' && !document.hidden) ctx.resume().catch(() => {});
    applyBgm(0.05);
  }

  // ---------------------------------------------------------------- 배경음
  function ensureLoop() {
    if (bgmSrc || !ctx || !SY) return;
    try {
      if (!bgmBuf) {
        const data = SY.bgmLoop(ctx.sampleRate);
        bgmBuf = ctx.createBuffer(1, data.length, ctx.sampleRate);
        if (bgmBuf.copyToChannel) bgmBuf.copyToChannel(data, 0); else bgmBuf.getChannelData(0).set(data);
      }
      bgmSrc = ctx.createBufferSource();
      bgmSrc.buffer = bgmBuf;
      bgmSrc.loop = true;          // 버퍼 루프: 꼬리를 앞에 접어 둬서 이음매 소리 없음
      bgmSrc.connect(bgmBus);
      bgmSrc.start();
    } catch (e) { bgmSrc = null; }
  }
  function target() { return bgmOn && !document.hidden ? BGM_VOL * (SCENE_LV[scene] == null ? 0 : SCENE_LV[scene]) : 0; }
  function applyBgm(tau) {
    if (!ctx || !bgmBus) return;
    const v = target();
    if (v > 0) ensureLoop();
    const t = ctx.currentTime;
    try {
      bgmBus.gain.cancelScheduledValues(t);
      bgmBus.gain.setValueAtTime(bgmBus.gain.value, t);
      bgmBus.gain.setTargetAtTime(v, t, tau == null ? 0.3 : tau);
    } catch (e) { bgmBus.gain.value = v; }
  }
  function setScene(s) {
    if (s === scene) return;
    const prev = scene;
    scene = s;
    // 공개: 1초 안팎으로 줄임 · 결과: 천천히 아주 작게 · 나머지: 0.4초
    applyBgm(s === 'reveal' ? 0.28 : s === 'result' ? 0.8 : prev === 'home' ? 0.6 : 0.35);
  }
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) { try { bgmBus.gain.cancelScheduledValues(0); } catch (e) { /* 무시 */ } bgmBus.gain.value = 0; ctx.suspend().catch(() => {}); }
    else { ctx.resume().catch(() => {}); applyBgm(0.4); }
  });

  // ---------------------------------------------------------------- 효과음
  function tone(freq, dur, opt) {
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
    o.connect(g); g.connect(sfxBus);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise(dur, opt) {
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
    src.connect(f); f.connect(g); g.connect(sfxBus);
    src.start(t0);
  }
  function play(list) {
    if (!sfxOn || !ctx) return;
    try {
      for (const it of list) {
        if (it.k === 't') tone(it.f, it.d, it);
        else noise(it.d, it);
      }
    } catch (e) { /* 무시 */ }
  }
  const SFX = {};
  Object.keys(SY.RECIPE).forEach((k) => { SFX[k] = (arg) => play(SY.RECIPE[k](arg)); });

  function vibrate(p) {
    if (!vibeOn) return;
    try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* 미지원 기기 무시 */ }
  }
  function save(k, v) { try { localStorage.setItem(k, v ? '1' : '0'); } catch (e) { /* 무시 */ } }
  function setSfx(v) { sfxOn = !!v; save('drink_sfx', sfxOn); }
  function setBgm(v) { bgmOn = !!v; save('drink_bgm', bgmOn); unlock(); applyBgm(0.25); }
  function setVibe(v) { vibeOn = !!v; save('arichae_vibe', vibeOn); }

  window.DrinkSfx = {
    unlock, SFX, vibrate, setScene, scene: () => scene,
    setSfx, setBgm, setVibe,
    isSfx: () => sfxOn, isBgm: () => bgmOn, isVibe: () => vibeOn,
    bgmLevel: () => (bgmBus ? bgmBus.gain.value : 0), bgmPlaying: () => !!bgmSrc,
  };
})();

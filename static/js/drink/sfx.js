/* 아리채 오락실 · 술게임관 효과음·배경음·진동 (v3: 음원 파일 재생 · 코드 합성 없음)
   - 음원: static/audio/drink/bgm_party.mp3(30초 이음매 없는 루프) · static/audio/drink/sfx/*.mp3
     모두 CC0 — 출처·라이선스 LICENSES/audio_sources.md, 만드는 법 tools/drink_build_audio.py
   - 첫 터치(unlock) 뒤 fetch + decodeAudioData 로 모두 미리 풀어 둠(실패해도 앱은 그대로 동작 · 소리만 안 남)
   - 설정 키: 배경음 drink_bgm · 효과음 drink_sfx (따로 끄기) · 진동 arichae_vibe(허브와 같음)
     예전 arichae_mute='1' 이면 첫 방문 기본값만 둘 다 끔, 그 뒤로는 새 키가 우선
   - 첫 터치 때 unlock() (아이폰·Safari 자동 재생 규칙) → AudioContext resume + 무음 한 번
   - 장면(setScene): home(꺼 둠) · lobby/pick(흐름) · reveal(1초 안팎으로 줄임 → 두구두구) · result(아주 작게)
   - 효과음: 같은 소리를 연타하면 소리마다 정한 수만큼만 겹치고(넘치면 가장 오래된 것 끊음) · 전체 동시 8개
   - 페이지가 숨으면 멈추고, 돌아오면(켜져 있으면) 다시 */
(function () {
  'use strict';
  const BASE = '/static/audio/drink/';
  const NAMES = ['tap', 'lock', 'bad', 'count', 'go', 'other', 'tick', 'flip', 'whoosh', 'drum', 'stop', 'roll', 'bed', 'alarm', 'fanfare', 'cheer'];
  // 소리마다 기본 음량 · 같은 소리 겹침 한도(1 = 새로 나면 이전 것 끊음)
  const VOL = { tap: 0.7, lock: 0.8, bad: 0.7, count: 0.75, go: 0.8, other: 0.55, tick: 0.4, flip: 0.6, whoosh: 0.7, drum: 0.85, stop: 1.0, roll: 0.95, bed: 0.55, alarm: 0.7, fanfare: 0.75, cheer: 0.6 };
  const POLY = { tap: 2, lock: 1, bad: 1, count: 1, go: 1, other: 2, tick: 3, flip: 3, whoosh: 1, drum: 1, stop: 1, roll: 1, bed: 1, alarm: 2, fanfare: 1, cheer: 1 };
  const MAX_VOICES = 8;
  let ctx = null, sfxBus = null, bgmBus = null, bgmSrc = null;
  const buf = {};            // 이름 → AudioBuffer (bgm 포함)
  let loading = null, loadErr = 0;
  let voices = [];           // {name, src, g, t}
  let sfxOn = true, bgmOn = true, vibeOn = true;
  let scene = 'home';
  const BGM_VOL = 0.32;      // 배경음 최대(효과음 버스 0.8 보다 낮게)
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
        sfxBus.gain.value = 0.8;
        // 클리핑 방지(소리를 새로 만들지 않고 섞을 때만 누름)
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -8;
        comp.knee.value = 8;
        comp.ratio.value = 3.5;
        comp.attack.value = 0.003;
        comp.release.value = 0.18;
        sfxBus.connect(comp);
        comp.connect(ctx.destination);
        bgmBus = ctx.createGain();
        bgmBus.gain.value = 0;
        bgmBus.connect(ctx.destination);
        // 아이폰: 터치 안에서 짧은 무음 버퍼를 한 번 틀어야 소리가 풀림
        const s = ctx.createBufferSource();
        s.buffer = ctx.createBuffer(1, 1, 22050);
        s.connect(ctx.destination);
        s.start(0);
      } catch (e) { ctx = null; return; }
      preload();
    }
    if (ctx.state === 'suspended' && !document.hidden) ctx.resume().catch(() => {});
    applyBgm(0.05);
  }

  // ---------------------------------------------------------------- 음원 미리 풀기
  function decode(ab) {
    return new Promise((res, rej) => {
      try {
        const p = ctx.decodeAudioData(ab, res, rej);   // 옛 Safari 는 콜백만
        if (p && p.then) p.then(res, rej);
      } catch (e) { rej(e); }
    });
  }
  function loadOne(name, url) {
    return fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(decode).then((b) => { buf[name] = b; if (name === 'bgm') applyBgm(0.3); })
      .catch(() => { loadErr++; });
  }
  function preload() {
    if (loading || !ctx || !window.fetch) return loading;
    // 배경음을 먼저(가장 큼) · 효과음은 같이
    loading = Promise.all([loadOne('bgm', BASE + 'bgm_party.mp3')].concat(NAMES.map((n) => loadOne(n, BASE + 'sfx/' + n + '.mp3'))));
    return loading;
  }

  // ---------------------------------------------------------------- 배경음
  function ensureLoop() {
    if (bgmSrc || !ctx || !buf.bgm) return;
    try {
      bgmSrc = ctx.createBufferSource();
      bgmSrc.buffer = buf.bgm;
      bgmSrc.loop = true;          // 버퍼 루프: 파일 자체가 이음매 없이 잘려 있음(16마디 30초)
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
    if (s !== 'reveal') fadeOut(['bed', 'roll'], 0.3);
  }
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) {
      try { bgmBus.gain.cancelScheduledValues(0); } catch (e) { /* 무시 */ }
      bgmBus.gain.value = 0;
      fadeOut(null, 0.01);
      ctx.suspend().catch(() => {});
    } else { ctx.resume().catch(() => {}); applyBgm(0.4); }
  });

  // ---------------------------------------------------------------- 효과음
  function kill(v, tau) {
    try {
      const t = ctx.currentTime;
      v.g.gain.cancelScheduledValues(t);
      v.g.gain.setValueAtTime(v.g.gain.value, t);
      v.g.gain.setTargetAtTime(0, t, tau || 0.015);
      v.src.stop(t + (tau || 0.015) * 6);
    } catch (e) { /* 이미 끝남 */ }
    v.dead = true;
  }
  function fadeOut(names, tau) {
    if (!ctx) return;
    voices.forEach((v) => { if (!v.dead && (!names || names.indexOf(v.name) >= 0)) kill(v, tau); });
    voices = voices.filter((v) => !v.dead);
  }
  function play(name, opt) {
    if (!sfxOn || !ctx || !buf[name]) return false;
    opt = opt || {};
    try {
      voices = voices.filter((v) => !v.dead);
      const same = voices.filter((v) => v.name === name);
      while (same.length >= (POLY[name] || 2)) kill(same.shift());
      voices = voices.filter((v) => !v.dead);
      while (voices.length >= MAX_VOICES) kill(voices.shift());
      voices = voices.filter((v) => !v.dead);
      const src = ctx.createBufferSource();
      src.buffer = buf[name];
      if (opt.rate) src.playbackRate.value = opt.rate;
      const g = ctx.createGain();
      const vol = (VOL[name] == null ? 0.6 : VOL[name]) * (opt.vol == null ? 1 : opt.vol);
      const t0 = ctx.currentTime;
      if (opt.fadeIn && opt.fadeIn > 0) {
        const a0 = vol * (opt.startVol == null ? 0.12 : opt.startVol);
        g.gain.setValueAtTime(Math.max(0.0001, a0), t0);
        g.gain.linearRampToValueAtTime(vol, t0 + opt.fadeIn);
      } else {
        g.gain.value = vol;
      }
      src.connect(g); g.connect(sfxBus);
      const v = { name, src, g, t: ctx.currentTime, dead: false };
      src.onended = () => { v.dead = true; };
      voices.push(v);
      src.start();
      return true;
    } catch (e) { return false; }
  }
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const SFX = {};
  NAMES.forEach((n) => { SFX[n] = () => play(n); });
  SFX.tick = (speed) => play('tick', { rate: 0.9 + 0.7 * clamp(Number(speed) || 0, 0, 1) });   // 빠를수록 높고 짧게(0.9~1.6)
  // v3.1: 두구두구·깔림 북소리는 작게 시작해 점점 커짐(파일 게인만, 합성 없음). 도착 stop 은 짧게 비우고 확실히 터짐.
  SFX.roll = () => play('roll', { startVol: 0.12, fadeIn: 2.8 });
  SFX.bed = () => play('bed', { startVol: 0.18, fadeIn: 8.5 });
  SFX.stop = () => { fadeOut(['bed', 'roll', 'drum'], 0.06); return play('stop'); };

  function vibrate(p) {
    if (!vibeOn) return;
    try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* 미지원 기기 무시 */ }
  }
  function save(k, v) { try { localStorage.setItem(k, v ? '1' : '0'); } catch (e) { /* 무시 */ } }
  function setSfx(v) { sfxOn = !!v; save('drink_sfx', sfxOn); if (!sfxOn) fadeOut(null, 0.05); }
  function setBgm(v) { bgmOn = !!v; save('drink_bgm', bgmOn); unlock(); applyBgm(0.25); }
  function setVibe(v) { vibeOn = !!v; save('arichae_vibe', vibeOn); }

  window.DrinkSfx = {
    unlock, SFX, vibrate, setScene, scene: () => scene,
    setSfx, setBgm, setVibe,
    isSfx: () => sfxOn, isBgm: () => bgmOn, isVibe: () => vibeOn,
    bgmLevel: () => (bgmBus ? bgmBus.gain.value : 0), bgmPlaying: () => !!bgmSrc,
    // 점검용: 풀어 둔 음원 수(배경음 bgm · 효과음 sfx/전체) · 실패 수
    loaded: () => ({ bgm: !!buf.bgm, sfx: NAMES.filter((n) => buf[n]).length, total: NAMES.length, err: loadErr }),
    ready: () => loading || Promise.resolve(),
    voices: () => voices.filter((v) => !v.dead).map((v) => v.name),
  };
})();

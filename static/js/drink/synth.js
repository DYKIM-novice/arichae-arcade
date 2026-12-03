/* 아리채 오락실 · 술게임관 소리 합성 (음원 파일 없음 · 창작 루프)
   - 브라우저(sfx.js)와 공개 영상용 도구(tools/drink_render_audio.js, Node)가 같은 코드를 써요
   - bgmLoop(sr): 120BPM 4마디(8초) 술자리 루프 — 약한 킥·스냅 박수·하이햇·베이스·마림바 리프·짧은 밴드 스탭
     끝에서 울림이 넘치는 부분은 루프 앞쪽에 겹쳐 더해서(꼬리 접기) 이음매 '딱' 소리가 없어요
   - RECIPE.*: 효과음 설계도(톤·노이즈 목록). sfx.js 는 이걸 Web Audio 로 바로 울리고, 도구는 샘플로 그려요 */
(function (root) {
  'use strict';
  const BPM = 120;
  const BEAT = 60 / BPM;          // 0.5초
  const BARS = 4;
  const LOOP_SEC = BEAT * 4 * BARS;   // 8초

  // 고정 씨앗 난수(루프가 늘 같은 소리)
  function prng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // ---------------------------------------------------------------- 샘플 그리기 도구
  function osc(type, ph) {
    const x = ph - Math.floor(ph);
    if (type === 'sine') return Math.sin(2 * Math.PI * x);
    if (type === 'triangle') return 1 - 4 * Math.abs(x - 0.5);
    if (type === 'square') return x < 0.5 ? 0.7 : -0.7;
    return 2 * x - 1;   // sawtooth
  }
  // Web Audio 의 tone() 과 같은 모양: 12ms 안에 올라가 지수로 줄어듦, 주파수 지수 이동(to)
  function addTone(buf, sr, t0, freq, dur, opt) {
    opt = opt || {};
    const type = opt.type || 'sine';
    const vol = opt.vol == null ? 0.3 : opt.vol;
    const to = opt.to || freq;
    const att = Math.min(0.012, dur / 4);
    const i0 = Math.max(0, Math.floor(t0 * sr));
    const n = Math.floor((dur + 0.02) * sr);
    let ph = 0;
    const lp = opt.lp ? Math.exp(-2 * Math.PI * opt.lp / sr) : 0;
    let y = 0;
    for (let k = 0; k < n; k++) {
      const i = i0 + k;
      if (i >= buf.length) break;
      const t = k / sr;
      const f = to === freq ? freq : freq * Math.pow(to / freq, Math.min(1, t / dur));
      ph += f / sr;
      let env;
      if (t < att) env = 0.0001 * Math.pow(vol / 0.0001, t / att);
      else if (t < dur) env = vol * Math.pow(0.0001 / vol, (t - att) / (dur - att));
      else env = 0;
      let s = osc(type, ph) * env;
      if (lp) { y = (1 - lp) * s + lp * y; s = y; }
      buf[i] += s;
    }
  }
  // 노이즈: 줄어드는 하얀 잡음 → 간단한 대역 필터(bandpass/lowpass/highpass)
  function addNoise(buf, sr, t0, dur, opt, rnd) {
    opt = opt || {};
    rnd = rnd || Math.random;
    const vol = opt.vol == null ? 0.2 : opt.vol;
    const fq = opt.freq || 1800;
    const kind = opt.filter || 'bandpass';
    const i0 = Math.max(0, Math.floor(t0 * sr));
    const n = Math.max(1, Math.floor(sr * dur));
    // 상태 변수 필터(SVF)
    const f = 2 * Math.sin(Math.PI * Math.min(fq, sr / 6) / sr);
    const q = kind === 'bandpass' ? 0.7 : 1.2;
    let low = 0, band = 0;
    for (let k = 0; k < n; k++) {
      const i = i0 + k;
      if (i >= buf.length) break;
      const x = (rnd() * 2 - 1) * (1 - k / n);
      low += f * band;
      const high = x - low - q * band;
      band += f * high;
      const s = kind === 'lowpass' ? low : kind === 'highpass' ? high : band;
      buf[i] += s * vol;
    }
  }

  // ---------------------------------------------------------------- 효과음 설계도 (sfx.js 와 도구가 같이 씀)
  // 항목: {k:'t', f, d, type, vol, to, at} 또는 {k:'n', d, filter, freq, vol, at}
  const RECIPE = {
    tap: () => [{ k: 't', f: 880, d: 0.05, type: 'triangle', vol: 0.12 }],
    lock: () => [{ k: 't', f: 660, d: 0.07, type: 'square', vol: 0.12 }, { k: 't', f: 990, d: 0.12, type: 'triangle', vol: 0.18, at: 0.06 }],
    bad: () => [{ k: 't', f: 220, d: 0.16, type: 'sawtooth', vol: 0.14, to: 160 }],
    count: () => [{ k: 't', f: 740, d: 0.12, type: 'square', vol: 0.14 }],
    go: () => [{ k: 't', f: 988, d: 0.1, type: 'square', vol: 0.16 }, { k: 't', f: 1318, d: 0.22, type: 'square', vol: 0.16, at: 0.09 }],
    other: () => [{ k: 't', f: 520, d: 0.06, type: 'triangle', vol: 0.08 }],
    tick: (speed) => [{ k: 't', f: 1200 + Math.min(1, speed || 0) * 900, d: 0.035, type: 'square', vol: 0.07 }],
    whoosh: () => [{ k: 'n', d: 0.35, filter: 'bandpass', freq: 900, vol: 0.18 }, { k: 't', f: 300, d: 0.35, type: 'sine', vol: 0.08, to: 900 }],
    drum: () => [{ k: 't', f: 140, d: 0.12, type: 'sine', vol: 0.35, to: 60 }, { k: 'n', d: 0.05, freq: 3000, vol: 0.05 }],
    // 두구두구: 공개 시작 1.4초 동안 점점 빨라지는 북 굴림
    roll: () => {
      const out = [];
      let t = 0, gap = 0.16, k = 0;
      while (t < 1.35) {
        out.push({ k: 't', f: 150 - (k % 2) * 20, d: 0.1, type: 'sine', vol: 0.18 + 0.12 * (t / 1.35), to: 62, at: t });
        out.push({ k: 'n', d: 0.04, freq: 2600, vol: 0.03, at: t });
        t += gap; gap = Math.max(0.06, gap * 0.9); k++;
      }
      return out;
    },
    stop: () => [{ k: 't', f: 110, d: 0.25, type: 'sine', vol: 0.4, to: 50 }, { k: 'n', d: 0.12, filter: 'lowpass', freq: 600, vol: 0.25 }],
    alarm: () => {
      const out = [];
      for (let i = 0; i < 3; i++) out.push({ k: 't', f: 620, d: 0.22, type: 'sawtooth', vol: 0.16, to: 1240, at: i * 0.26 });
      out.push({ k: 't', f: 1480, d: 0.5, type: 'square', vol: 0.12, at: 0.8 });
      return out;
    },
    fanfare: () => {
      const out = [523, 659, 784, 1046].map((f, i) => ({ k: 't', f, d: 0.18, type: 'triangle', vol: 0.2, at: i * 0.09 }));
      out.push({ k: 't', f: 1318, d: 0.45, type: 'triangle', vol: 0.2, at: 0.38 });
      return out;
    },
  };
  function renderRecipe(buf, sr, t0, list, gain, rnd) {
    for (const it of list) {
      const at = t0 + (it.at || 0);
      if (it.k === 't') addTone(buf, sr, at, it.f, it.d, { type: it.type, vol: (it.vol == null ? 0.3 : it.vol) * gain, to: it.to });
      else addNoise(buf, sr, at, it.d, { filter: it.filter, freq: it.freq, vol: (it.vol == null ? 0.2 : it.vol) * gain }, rnd);
    }
  }

  // ---------------------------------------------------------------- 배경음 루프 (창작)
  // 화음 진행 Am – F – C – G (마디마다) · 베이스는 8분음 당김 · 마림바는 펜타토닉 짧은 응답 리프
  const CHORDS = [
    { root: 45, tones: [57, 60, 64] },   // Am
    { root: 41, tones: [57, 60, 65] },   // F
    { root: 48, tones: [55, 60, 64] },   // C
    { root: 43, tones: [55, 59, 62] },   // G
  ];
  // 베이스 8분음 자리(0~7)와 음(0 = 근음, 12 = 옥타브, 7 = 5도), null 은 쉼
  const BASS = [0, null, 12, 0, null, 7, 0, 12];
  // 마림바 리프: [마디, 16분 자리, 음 높이(midi)] — 마디마다 조금씩 다른 대답
  const RIFF = [
    [0, 2, 76], [0, 3, 79], [0, 6, 81], [0, 10, 79], [0, 11, 76], [0, 14, 74],
    [1, 2, 77], [1, 3, 81], [1, 6, 84], [1, 10, 81], [1, 13, 77],
    [2, 2, 76], [2, 3, 79], [2, 6, 84], [2, 9, 83], [2, 10, 79], [2, 14, 76],
    [3, 2, 74], [3, 3, 79], [3, 6, 83], [3, 8, 81], [3, 11, 79], [3, 12, 74], [3, 15, 71],
  ];

  function bgmLoop(sr) {
    sr = sr || 44100;
    const L = Math.round(LOOP_SEC * sr);
    const tail = Math.round(1.2 * sr);
    const buf = new Float32Array(L + tail);
    const rnd = prng(20261203);
    const S16 = BEAT / 4;
    for (let bar = 0; bar < BARS; bar++) {
      const b0 = bar * BEAT * 4;
      const ch = CHORDS[bar];
      // 킥: 1·3박 (+ 마지막 마디 3박 반에 하나 더)
      [0, 2].forEach((bt) => {
        addTone(buf, sr, b0 + bt * BEAT, 118, 0.2, { type: 'sine', vol: 0.5, to: 44 });
      });
      if (bar === 3) addTone(buf, sr, b0 + 2.5 * BEAT, 110, 0.16, { type: 'sine', vol: 0.32, to: 44 });
      // 스냅 박수: 2·4박 (짧은 잡음 3번 겹치기)
      [1, 3].forEach((bt) => {
        const t = b0 + bt * BEAT;
        addNoise(buf, sr, t, 0.012, { filter: 'bandpass', freq: 1900, vol: 0.28 }, rnd);
        addNoise(buf, sr, t + 0.011, 0.012, { filter: 'bandpass', freq: 2100, vol: 0.24 }, rnd);
        addNoise(buf, sr, t + 0.022, 0.11, { filter: 'bandpass', freq: 2000, vol: 0.32 }, rnd);
      });
      // 하이햇: 8분음 (뒷박은 조금 크게)
      for (let e = 0; e < 8; e++) {
        addNoise(buf, sr, b0 + e * BEAT / 2, e % 2 ? 0.045 : 0.025, { filter: 'highpass', freq: 7000, vol: e % 2 ? 0.07 : 0.04 }, rnd);
      }
      // 베이스
      BASS.forEach((iv, e) => {
        if (iv == null) return;
        addTone(buf, sr, b0 + e * BEAT / 2, midi(ch.root + iv), 0.26, { type: 'triangle', vol: 0.3, lp: 600 });
        addTone(buf, sr, b0 + e * BEAT / 2, midi(ch.root + iv) * 2, 0.12, { type: 'square', vol: 0.03, lp: 900 });
      });
      // 짧은 밴드 스탭: 2마디마다 4박 뒷박에 화음
      if (bar % 2 === 1) {
        ch.tones.forEach((m) => addTone(buf, sr, b0 + 3.5 * BEAT, midi(m), 0.16, { type: 'sawtooth', vol: 0.045, lp: 1800 }));
      }
      // 패드 느낌의 아주 작은 화음(1박에)
      ch.tones.forEach((m) => addTone(buf, sr, b0, midi(m - 12), 1.8, { type: 'triangle', vol: 0.025 }));
    }
    // 마림바: 기본음 + 4배음(짧게) · 빠른 감쇠
    RIFF.forEach(([bar, s, m]) => {
      const t = bar * BEAT * 4 + s * S16;
      addTone(buf, sr, t, midi(m), 0.32, { type: 'sine', vol: 0.15 });
      addTone(buf, sr, t, midi(m) * 4, 0.06, { type: 'sine', vol: 0.035 });
    });
    // 꼬리 접기: L 넘어 울리는 소리를 앞에 더해 이음매를 매끄럽게
    const out = new Float32Array(L);
    for (let i = 0; i < L; i++) out[i] = buf[i];
    for (let i = 0; i < tail; i++) out[i] += buf[L + i];
    // 정규화(최대 0.6)
    let pk = 0;
    for (let i = 0; i < L; i++) pk = Math.max(pk, Math.abs(out[i]));
    const g = pk > 0 ? 0.6 / pk : 1;
    for (let i = 0; i < L; i++) out[i] *= g;
    return out;
  }

  const API = { BPM, LOOP_SEC, RECIPE, bgmLoop, addTone, addNoise, renderRecipe, prng };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.DrinkSynth = API;
})(typeof window !== 'undefined' ? window : this);

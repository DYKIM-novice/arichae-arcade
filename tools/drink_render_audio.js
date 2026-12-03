/* 술게임관 공개 장면 소리를 WAV 로 뽑기 (공개 영상에 ffmpeg 로 붙일 용도 · 외부 음원 없음 · Node 만)
   node tools/drink_render_audio.js [출력.wav=/workspace/arichae-drinking-ladder/shots_v2/reveal_audio.wav] [--pass] [--seed=N]
   - 게임과 같은 합성 코드(static/js/drink/synth.js)와 같은 시간표(drink.py: 여유 1.5초 · 페이지 4.6초 · 넘김 1.1초)
   - 0초 = 모두 골라 공개가 시작된 순간: 배경음이 1초 안팎으로 줄고 두구두구 → 1페이지 가로줄 틱(점점 빨라짐)
     → '2페이지로!' 휙 → 2페이지 → 뚝 → 당첨 경고음(기본) 또는 --pass 면 통과 팡파르
   - 44.1kHz 16비트 모노 · 약 13초 */
'use strict';
const fs = require('fs');
const path = require('path');
const SY = require(path.join(__dirname, '..', 'static', 'js', 'drink', 'synth.js'));

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--')) || '/workspace/arichae-drinking-ladder/shots_v2/reveal_audio.wav';
const PASS = args.includes('--pass');
const seedArg = args.find((a) => a.startsWith('--seed='));
const SEED = seedArg ? Number(seedArg.slice(7)) : 7;

const SR = 44100;
const LEAD = 1.5, PAGE = 4.6, TURN = 1.1;
const END = LEAD + PAGE * 2 + TURN;      // 11.8초: 도착(뚝)
const DUR = END + 1.7;                    // 경고음·팡파르 꼬리까지
const SFX_BUS = 0.55;                     // sfx.js 와 같은 값
const BGM_VOL = 0.32, LV_PICK = 1, LV_REVEAL = 0.12;
const N = Math.round(DUR * SR);
const rnd = SY.prng(SEED);

// 배경음: 루프를 이어 붙이고, 0초부터 시간 상수 0.28초로 줄어듦(sfx.js setTargetAtTime 과 같음)
const loop = SY.bgmLoop(SR);
const bgm = new Float32Array(N);
const off = Math.round(3.0 * SR);   // 루프 중간부터(박자가 이미 흐르던 느낌)
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const lv = LV_REVEAL + (LV_PICK - LV_REVEAL) * Math.exp(-t / 0.28);
  bgm[i] = loop[(i + off) % loop.length] * BGM_VOL * lv;
}

const sfx = new Float32Array(N);
const put = (name, t, arg) => SY.renderRecipe(sfx, SR, t, SY.RECIPE[name](arg), SFX_BUS, rnd);

put('drum', 0);
put('roll', 0);
// 가로줄 틱: 페이지마다 내 구슬이 건너는 자리(0~1)를 고르게 흩어 뽑고, 게임과 같은 이징으로 시간에 맞춤
function crossings(k) {
  const xs = [];
  for (let j = 0; j < k; j++) xs.push(0.04 + rnd() * 0.92);
  return xs.sort((a, b) => a - b).filter((x, j, a) => j === 0 || x - a[j - 1] > 0.03);
}
const e1inv = (s) => Math.pow(s, 1 / 1.7);                                   // s = x^1.7
const e2inv = (s) => (-0.4 + Math.sqrt(0.16 + 2.4 * s)) / 1.2;               // s = .4x + .6x²
const e1d = (x) => 1.7 * Math.pow(Math.max(x, 1e-3), 0.7);
const e2d = (x) => 0.4 + 1.2 * x;
for (const s of crossings(8)) {
  const x = e1inv(s);
  put('tick', LEAD + x * PAGE, Math.min(1, e1d(x) * 16 / (PAGE * 1000) * 40));
}
put('whoosh', LEAD + PAGE);
for (const s of crossings(9)) {
  const x = e2inv(s);
  put('tick', LEAD + PAGE + TURN + x * PAGE, Math.min(1, e2d(x) * 16 / (PAGE * 1000) * 40));
}
put('stop', END);
put(PASS ? 'fanfare' : 'alarm', END + 0.12);

// 섞기 · 부드러운 한계(tanh) · 끝 0.3초 줄임
const pcm = Buffer.alloc(44 + N * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + N * 2, 4); pcm.write('WAVE', 8);
pcm.write('fmt ', 12); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
pcm.write('data', 36); pcm.writeUInt32LE(N * 2, 40);
let peak = 0;
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const fade = t > DUR - 0.3 ? (DUR - t) / 0.3 : 1;
  const v = Math.tanh((bgm[i] + sfx[i]) * 2.2) * fade;   // 영상용으로 조금 크게
  peak = Math.max(peak, Math.abs(v));
  pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, pcm);
console.log(`${out} · ${DUR.toFixed(1)}초 · ${PASS ? '통과' : '당첨'} · 최대 ${peak.toFixed(2)}`);

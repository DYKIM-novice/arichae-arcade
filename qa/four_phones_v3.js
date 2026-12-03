/* 술게임관 v3 · 4대 동시 + 12명 봇 검수
   node four_phones_v2.js [주소=http://127.0.0.1:8777]
   결과: /workspace/arichae-drinking-ladder/shots_v3/ */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const BASE = process.argv[2] || 'http://127.0.0.1:8777';
const CHROME = process.argv[3] || '/usr/bin/google-chrome';
const OUT = process.argv[4] || '/workspace/arichae-drinking-ladder/shots_v3';
fs.mkdirSync(OUT, { recursive: true });
const PORT = 9500 + Math.floor(Math.random() * 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, passes = 0;
const checks = [];
function check(c, label) {
  if (c) { passes++; checks.push({ ok: true, label }); console.log('  통과:', label); }
  else { fails++; checks.push({ ok: false, label }); console.log('  실패:', label); }
}

async function main() {
  const prof = fs.mkdtempSync('/tmp/drink4v3-');
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
    '--no-first-run', '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 50 && !ver; i++) {
    try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); }
    catch (e) { await sleep(200); }
  }
  if (!ver) throw new Error('크롬 디버깅 포트를 열지 못했어요');
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => bws.addEventListener('open', r));
  let mid = 0;
  const pend = new Map();
  const listeners = [];
  bws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) {
      const p = pend.get(m.id); pend.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else listeners.forEach((f) => f(m));
  });
  const cmd = (method, params, sessionId) => new Promise((res, rej) => {
    const id = ++mid; pend.set(id, { res, rej });
    bws.send(JSON.stringify({ id, method, params: params || {}, sessionId }));
  });

  async function phone(w, h, name) {
    const { browserContextId } = await cmd('Target.createBrowserContext');
    const { targetId } = await cmd('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cmd('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => cmd(m, p, sessionId);
    const frames = [];
    const errors = [];
    listeners.push((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Network.webSocketFrameReceived') frames.push(m.params.response.payloadData);
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        errors.push((d.exception && d.exception.description) || d.text);
      }
    });
    await s('Network.enable'); await s('Runtime.enable'); await s('Page.enable');
    const P = {
      name, frames, errors, s, w, h,
      async size(W, H) {
        await s('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
        await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      },
      async go(url) { await s('Page.navigate', { url }); await sleep(1000); },
      async ev(expr) {
        const r = await s('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(name + ': ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
      },
      async wait(expr, ms) {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          try { if (await P.ev(expr)) return true; } catch (e) { /* 대기 */ }
          await sleep(120);
        }
        return false;
      },
      async tap(sel) {
        const r = await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return {x: b.left + b.width/2, y: b.top + b.height/2};`);
        if (!r) throw new Error(name + ' 없음: ' + sel);
        await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
        await sleep(50);
        await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(140);
      },
      async shot(file) {
        const r = await s('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      },
      async type(sel, text) {
        await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', {bubbles:true}));`);
      },
    };
    await P.size(w, h);
    return P;
  }

  console.log('허브 로비 입구');
  const H = await phone(390, 844, '허브');
  await H.go(BASE + '/');
  await H.wait(`return !!document.querySelector('#enter-btn')`, 5000);
  await H.type('#name-input', '하루');
  await H.tap('#enter-btn');
  check(await H.wait(`return !document.querySelector('#s-lobby').hidden`, 5000), '허브 방 만들기');
  await H.ev(`const b = document.querySelector('#mode-seg [data-mode="drink"]'); if (b) b.scrollIntoView({block:'center'});`);
  await sleep(200);
  await H.tap('#mode-seg [data-mode="drink"]');
  await sleep(500);
  check(await H.ev(`return !!(document.querySelector('#drink-panel [data-drink="ladder"]'))`), '술게임관 입구 카드');
  await H.shot(path.join(OUT, '01_lobby_entrance.png'));

  console.log('4대 입장');
  const A = await phone(390, 844, '방장');
  const B = await phone(390, 844, '손님1');
  const C = await phone(360, 640, '손님2');
  const D = await phone(412, 915, '손님3');

  await A.go(BASE + '/static/drink.html');
  // 배경음·효과음 버튼
  check(await A.ev(`return !!document.querySelector('#btn-bgm') && !!document.querySelector('#btn-sfx') && !!document.querySelector('#btn-vibe')`), '배경음·효과음·진동 버튼');
  await A.type('#in-name', '방장님');
  await A.tap('#btn-create'); // first tap unlocks audio
  check(await A.wait(`return !document.querySelector('#s-lobby').hidden`, 4000), '방장 대기실 입장');
  const code = await A.ev(`return (document.querySelector('#lb-code').textContent || '').trim()`);
  check(/^\d{4}$/.test(code), '방 코드 4자리 ' + code);
  check(await A.ev(`return !!(document.querySelector('#qr-img') && document.querySelector('#qr-img').src.startsWith('data:image'))`), 'QR 그림');
  await A.shot(path.join(OUT, '02_room_settings.png'));

  await B.go(BASE + '/static/drink.html?room=' + code);
  check(await B.wait(`return !document.querySelector('#join-room-box').hidden`, 3000), '초대 링크 안내');
  await B.type('#in-name', '민수');
  await B.tap('#btn-join-link');
  await C.go(BASE + '/static/drink.html');
  await C.type('#in-name', '수아');
  await C.type('#in-code', code);
  await C.tap('#btn-join');
  await D.go(BASE + '/static/drink.html?room=' + code);
  await D.type('#in-name', '현우');
  await D.tap('#btn-join-link');
  check(await A.wait(`return document.querySelectorAll('#lb-players li:not(.empty)').length === 4`, 4000), '4명 실시간 동기화');
  await A.shot(path.join(OUT, '03_waiting.png'));

  // 토스트가 시작 버튼·설정과 겹치지 않는지 (입장 토스트가 아직 있을 수 있음)
  const toastHit = await A.ev(`
    const t = document.querySelector('#toast');
    const start = document.querySelector('#btn-start');
    const set = document.querySelector('#lb-settings');
    if (!t || !t.classList.contains('show')) return { showing: false, hit: false };
    const a = t.getBoundingClientRect(), b = start.getBoundingClientRect(), c = set.getBoundingClientRect();
    const over = (x,y) => !(x.right < y.left || x.left > y.right || x.bottom < y.top || x.top > y.bottom);
    return { showing: true, hit: over(a,b) || over(a,c), tTop: Math.round(a.top), sTop: Math.round(b.top) };
  `);
  check(!toastHit.hit, '대기실 토스트가 설정·시작 버튼을 안 가림 ' + JSON.stringify(toastHit));

  // 배경음 토글 기억
  const bgmBefore = await A.ev(`return document.querySelector('#btn-bgm').getAttribute('aria-pressed')`);
  await A.tap('#btn-bgm');
  await sleep(200);
  const bgmMid = await A.ev(`return { p: document.querySelector('#btn-bgm').getAttribute('aria-pressed'), v: localStorage.getItem('drink_bgm') }`);
  check(bgmMid.p !== bgmBefore && (bgmMid.v === '0' || bgmMid.v === '1'), '배경음 꺼짐/켜짐이 저장됨 ' + JSON.stringify(bgmMid));
  await A.tap('#btn-bgm'); // 다시 켜서 검수 중 재생
  await sleep(150);

  console.log('시작 · 불규칙 사다리');
  await A.tap('#btn-start');
  check(await B.wait(`return !document.querySelector('#s-game').hidden`, 4000), '게임 화면');
  await sleep(200);
  await B.shot(path.join(OUT, '04_countdown.png'));
  await sleep(3300);
  check(await A.ev(`return document.querySelector('#pg').textContent.trim() === '1/2'`), '1페이지 표시');

  // 서버가 보낸 y 좌표가 불규칙한지
  const geo = await A.ev(`
    const st = window.__DK_LAD || null;
    // pages from canvas/app: try several hooks
    const pages = (window.DrinkLadder && window.DrinkLadder._debug && window.DrinkLadder._debug.pages) || null;
    const raw = document.body.innerHTML;
    return { hasCv: !!document.querySelector('.lad-cv') };
  `);
  const ladInfo = await A.ev(`
    // 마지막 dkstate 를 네트워크에서 이미 받았음. 화면의 가로줄 y를 캔버스가 아니라
    // 앱 내부 데이터에서 읽기 어려우면 WebSocket 프레임을 검사.
    return true;
  `);
  const ladFromFrames = (() => {
    const all = [...A.frames, ...B.frames];
    for (let i = all.length - 1; i >= 0; i--) {
      try {
        const m = JSON.parse(all[i]);
        if (m.t === 'dkstate' && m.lad) return m.lad;
      } catch (e) { /* skip */ }
    }
    return null;
  })();
  check(!!ladFromFrames && Array.isArray(ladFromFrames) && ladFromFrames.length === 2, '사다리 2페이지 전송');
  if (ladFromFrames) {
    const page0 = ladFromFrames[0];
    const ys = page0.map((r) => (typeof r === 'object' ? r.y : null)).filter((y) => y != null);
    const uniq = new Set(ys.map((y) => Math.round(y * 200)));
    check(ys.length >= 18, '1페이지 가로줄 수 ' + ys.length);
    check(uniq.size >= Math.min(12, ys.length * 0.6), '가로줄 높이가 불규칙(서로 다른 y) unique=' + uniq.size + '/' + ys.length);
    // 격자 잔재: 같은 y에 여러 개가 몰리면 안 됨(인접만 금지, 먼 열은 가능하나 완전히 같은 y는 적어야)
    const same = {};
    ys.forEach((y) => { const k = Math.round(y * 500); same[k] = (same[k] || 0) + 1; });
    const maxSame = Math.max(...Object.values(same));
    check(maxSame <= 3, '같은 높이에 가로줄이 과도하게 겹치지 않음 maxSame=' + maxSame);
  }
  await A.shot(path.join(OUT, '04_page1.png'));
  await A.tap('#btn-next');
  await sleep(400);
  check(await A.ev(`return document.querySelector('#pg').textContent.trim() === '2/2'`), '버튼으로 2페이지');
  await A.shot(path.join(OUT, '05_page2.png'));
  await A.tap('#btn-prev');
  await sleep(300);

  // 사다리 본문 높이(340 포함은 12명 단계에서)
  const h390 = await A.ev(`const r = document.querySelector('#lad-wrap').getBoundingClientRect(); return Math.round(r.height);`);
  check(h390 >= 280, '390×844 사다리 영역 높이 ' + h390);

  console.log('동시 선택 · 묻지마 · 재접속');
  await Promise.all([B.tap('#pick-grid [data-col="1"]'), C.tap('#pick-grid [data-col="1"]')]);
  await sleep(200);
  const bOpen = await B.ev(`return !document.querySelector('#confirm').hidden`);
  const cOpen = await C.ev(`return !document.querySelector('#confirm').hidden`);
  check(bOpen || cOpen, '동시 탭 중 확인창');
  const confirmers = [];
  if (bOpen) confirmers.push(B.tap('#cf-yes'));
  if (cOpen) confirmers.push(C.tap('#cf-yes'));
  await Promise.all(confirmers);
  await sleep(500);
  const owners = await A.ev(`return document.querySelectorAll('#pick-grid .pk.taken').length`);
  check(owners === 1, '같은 칸은 한 사람만 n=' + owners);
  const bPicked = await B.ev(`return !document.querySelector('#pick-mine').hidden`);
  const cPicked = await C.ev(`return !document.querySelector('#pick-mine').hidden`);
  check(bPicked !== cPicked, '동시 선택 승자 1명 (민수=' + bPicked + ', 수아=' + cPicked + ')');
  await A.shot(path.join(OUT, '06_selecting.png'));
  const loser = bPicked ? C : B;
  await loser.tap('#btn-rand');
  await loser.tap('#cf-yes');
  await sleep(400);
  check(await loser.ev(`return !document.querySelector('#pick-mine').hidden`), loser.name + ' 묻지마 배정');

  const dFree = await D.ev(`return [...document.querySelectorAll('#pick-grid .pk')].find((b) => !b.classList.contains('taken'))?.getAttribute('data-col')`);
  if (dFree != null) { await D.tap(`#pick-grid [data-col="${dFree}"]`); await D.tap('#cf-yes'); }
  else { await D.tap('#btn-rand'); await D.tap('#cf-yes'); }
  await sleep(500);
  const dGot = await D.ev(`return !document.querySelector('#pick-mine').hidden`);
  if (!dGot) { await D.tap('#btn-rand'); await D.tap('#cf-yes'); await sleep(400); }
  const pidBefore = await D.ev(`return JSON.parse(sessionStorage.getItem('drink_seat_v1')||'{}').pid`);
  await D.s('Page.reload');
  await sleep(2500);
  check(await D.wait(`return !document.querySelector('#s-game').hidden && !document.querySelector('#pick-mine').hidden`, 4000), '새로고침 뒤 자리 복귀');
  check(await D.ev(`return JSON.parse(sessionStorage.getItem('drink_seat_v1')||'{}').pid`) === pidBefore, '같은 pid');
  await D.shot(path.join(OUT, '06b_reconnect.png'));

  const before = [...B.frames, ...C.frames, ...D.frames];
  check(before.every((f) => {
    try {
      const m = typeof f === 'string' ? JSON.parse(f) : f;
      if (m.t === 'dkstate' && m.phase !== 'reveal') {
        return !m.rv && !m.bottom && !m.res;
      }
      if (m.phase !== 'reveal' && m.t !== 'dkstate') return !/"rv"|"bottom"|"res"/.test(JSON.stringify(m));
      return true;
    } catch (e) { return !/"rv"|"bottom"|"res"/.test(String(f)); }
  }), '공개 전 결과에 라벨이 없음');

  // 소리 기록(공개 영상용): 앱이 실제로 부른 효과음·장면을 시각과 함께 저장
  await A.ev(`window.__aud = { sfx: [], scene: [] };
    const S_ = window.DrinkSfx.SFX;
    Object.keys(S_).forEach((k) => { const f = S_[k]; S_[k] = function (a) { window.__aud.sfx.push({ t: Date.now(), k, a: typeof a === 'number' ? a : undefined }); return f.apply(this, arguments); }; });
    const ss = window.DrinkSfx.setScene; window.DrinkSfx.setScene = function (s) { window.__aud.scene.push({ t: Date.now(), s }); return ss.apply(this, arguments); };
    window.__aud.scene.push({ t: Date.now(), s: window.DrinkSfx.scene() });
    window.__vib = []; const nv = navigator.vibrate ? navigator.vibrate.bind(navigator) : null;
    navigator.vibrate = function (p) { window.__vib.push({ t: Date.now(), p }); return nv ? nv(p) : true; };`);
  const free = await A.ev(`return [...document.querySelectorAll('#pick-grid .pk')].find((b) => !b.classList.contains('taken'))?.getAttribute('data-col')`);
  if (free != null) { await A.tap(`#pick-grid [data-col="${free}"]`); await A.tap('#cf-yes'); }
  else { await A.tap('#btn-rand'); await A.tap('#cf-yes'); }

  console.log('공개 연출 프레임');
  check(await A.wait(`return document.querySelector('#g-panel').hidden`, 2500), '공개 단계 시작');
  const frameDir = path.join(OUT, 'reveal_frames');
  fs.rmSync(frameDir, { recursive: true, force: true });
  fs.mkdirSync(frameDir, { recursive: true });
  await A.shot(path.join(OUT, '07_reveal.png'));
  const tStart = Date.now();
  let fi = 0;
  const stamps = [];
  let sheetSeen = 0;
  // 결과 표가 열릴 때까지(최대 24초) 약 8fps 로 저장
  while (Date.now() - tStart < 24000) {
    const r = await A.s('Page.captureScreenshot', { format: 'png' });
    stamps.push(Date.now());
    fs.writeFileSync(path.join(frameDir, `f${String(fi).padStart(4, '0')}.png`), Buffer.from(r.data, 'base64'));
    fi++;
    if (!sheetSeen && await A.ev(`return !document.querySelector('#sheet').hidden`)) sheetSeen = Date.now();
    if (sheetSeen && Date.now() - sheetSeen > 2500) break;
    await sleep(40);
  }
  check(fi >= 70, '공개 프레임 수 ' + fi);
  const aud = await A.ev(`return JSON.stringify({ aud: window.__aud, vib: window.__vib })`);
  const audObj = JSON.parse(aud);
  fs.writeFileSync(path.join(OUT, 'reveal_audio_log.json'), JSON.stringify({ t0: stamps[0], stamps, sfx: audObj.aud.sfx, scene: audObj.aud.scene, vib: audObj.vib }, null, 1));
  const flipEvents = audObj.aud.sfx.filter((e) => e.k === 'flip').length;
  check(flipEvents >= 4, '한 칸씩 뒤집는 소리 ' + flipEvents + '번');
  check(audObj.aud.sfx.some((e) => e.k === 'roll') && audObj.aud.sfx.some((e) => e.k === 'stop') && audObj.aud.sfx.some((e) => e.k === 'cheer'), '두구두구·도착·박수 소리 호출');
  check(await A.wait(`return !document.querySelector('#sheet').hidden`, 12000), '결과 표 공개');
  check(await A.ev(`return document.querySelectorAll('#res-body tr').length`) === 4, '결과 4줄');
  await A.shot(path.join(OUT, '08_result.png'));
  await B.shot(path.join(OUT, '08b_result_guest.png'));

  console.log('다시하기 후 대기실 → 12명');
  await A.tap('#btn-lobby');
  check(await B.wait(`return !document.querySelector('#s-lobby').hidden`, 4000), '대기실로');

  await A.size(390, 844);
  for (let i = 0; i < 8; i++) { await A.tap('[data-step="n"][data-d="1"]'); await sleep(80); }
  check(await A.ev(`return document.querySelector('#v-n').textContent.trim() === '12'`), '인원 12명으로');
  const names = ['김가나다라마', '박하루별님', '최민준이에요', '이서연입니다', '정하늘소리', '한겨울바다', '윤봄햇살아', '장여름밤에'];
  const bots = [];
  for (let i = 0; i < 8; i++) {
    const w = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws');
    await new Promise((r) => w.addEventListener('open', r));
    w.send(JSON.stringify({ t: 'dkjoin', g: 'ladder', room: code, name: names[i] }));
    bots.push(w);
  }
  check(await A.wait(`return document.querySelectorAll('#lb-players li:not(.empty)').length === 12`, 5000), '12명 입장(봇 8 + 사람 4)');
  await A.shot(path.join(OUT, '09_lobby_12.png'));
  await A.tap('#btn-start');
  await sleep(3800);
  // 닉네임이 시작 칸에서 잘리지 않았는지(말줄임표 남용)
  const nick = await A.ev(`
    const cv = document.querySelector('.lad-cv');
    // 번호 버튼 텍스트
    const btns = [...document.querySelectorAll('#pick-grid .pk')].map((b) => b.innerText.replace(/\\s+/g,' '));
    const cut = btns.filter((t) => t.includes('…') || t.includes('...'));
    return { btns: btns.slice(0,12), cut, n: btns.length };
  `);
  check(nick.n === 12, '12개 번호 버튼');
  check(nick.cut.length === 0, '번호 버튼 닉네임이 말줄임 없이 보임 ' + JSON.stringify(nick.cut));
  await A.shot(path.join(OUT, '10_page1_12.png'));
  await A.tap('#btn-next');
  await sleep(350);
  await A.shot(path.join(OUT, '11_page2_12.png'));
  await A.tap('#btn-prev');
  await sleep(200);

  for (const [W, Hsz] of [[340, 600], [360, 640], [390, 844], [412, 915]]) {
    await A.size(W, Hsz);
    await sleep(300);
    const r = await A.ev(`
      const lad = document.querySelector('#lad-wrap').getBoundingClientRect();
      const over = document.documentElement.scrollWidth - innerWidth;
      const vis = [...document.querySelectorAll('button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height > 0 && !b.closest('[hidden]'));
      const small = vis.filter((b) => b.getBoundingClientRect().height < 47.5 && !b.classList.contains('qr') && !b.classList.contains('icon-btn')).map((b) => b.id || b.className);
      return { over, ladH: Math.round(lad.height), small };
    `);
    check(r.over <= 0, `${W}x${Hsz} 가로 넘침 ${r.over}`);
    check(r.ladH >= 260, `${W}x${Hsz} 사다리 높이 ${r.ladH}`);
    check(r.small.length === 0, `${W}x${Hsz} 48px 미만 버튼 ${r.small.join(',')}`);
    if (W === 340) await A.shot(path.join(OUT, '12_game_340.png'));
  }
  await A.size(390, 844);
  await sleep(200);
  await A.tap('#btn-randall');
  await A.tap('#cf-yes');
  await sleep(2500);
  await A.shot(path.join(OUT, '13_reveal_12.png'));
  await sleep(11500);
  await A.shot(path.join(OUT, '13b_flip_12.png'));
  await sleep(1500);
  await A.shot(path.join(OUT, '13c_flip_12_later.png'));
  await sleep(1500);
  await A.wait(`return !document.querySelector('#sheet').hidden`, 8000);
  await A.shot(path.join(OUT, '14_result_12.png'));

  for (const P of [A, B, C, D]) {
    check(P.errors.length === 0, P.name + ' 자바스크립트 오류 ' + (P.errors.join(' | ') || '없음'));
  }
  bots.forEach((w) => { try { w.close(); } catch (e) { /* 무시 */ } });

  const report = { passes, fails, checks, code, frames: fi, base: BASE };
  fs.writeFileSync(path.join(OUT, 'qa_report.json'), JSON.stringify(report, null, 2));
  console.log(`\n통과 ${passes} · 실패 ${fails} · 공개 프레임 ${fi} · 방 ${code}`);
  chrome.kill();
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { /* 무시 */ }
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });

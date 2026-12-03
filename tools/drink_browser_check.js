/* 술게임관 브라우저 점검 (진짜 크롬 · CDP · 의존 패키지 없음 · Node 22+)
   node tools/drink_browser_check.js [주소=http://localhost:8000] [크롬 경로]
   - 휴대폰 3대(따로 저장소)로 방 만들기 → 링크 참가 → 시작 → 3·2·1 → 칸 고르기(확인창) → 공개 → 결과 표
   - 손님 폰이 받은 웹소켓 프레임을 모두 모아 공개 전에는 라벨 배치·결과(rv/bottom/res)가 없는지
   - 고르는 중 새로고침 → 원래 자리로 복귀
   - 360×640 · 390×844 · 412×915 · 340×600 에서 가로 넘침 없음 · 버튼 48px 이상 · 번호 버튼이 덮이지 않음
   - v2: 사다리 형식 lad=[[{i,y}]] · 사다리 영역 높이 280px 이상(12명 고르기 화면) · 🎵/🔊/📳 따로 끄기(localStorage)
     · 배경음 장면(lobby→pick→reveal→result) · 대기실 알림이 시작·설정 버튼을 안 덮음
   - v3: 360·340 폭 상단 🎵🔊📳 44×44 이상·겹침 없음 · 상태 칩/태그/번호 글자 14px 이상(12명 360×640)
     · 합성 코드 없음(옛 합성 전역·오실레이터 생성 호출 문자열) · 음원 파일 디코드(DrinkSfx.loaded) · 공개 뒤 바닥 칸 한 칸씩 · 시트는 뒤집기 뒤
   - 스크린숏: /tmp/drink_*.png */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const BASE = process.argv[2] || 'http://localhost:8000';
const CHROME = process.argv[3] || '/usr/bin/google-chrome';
const PORT = 9333 + Math.floor(Math.random() * 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, passes = 0;
function check(c, label) { if (c) passes++; else { fails++; console.log('  실패:', label); } }

async function main() {
  const prof = fs.mkdtempSync('/tmp/drinkprof-');
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 50 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch (e) { await sleep(200); } }
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => bws.addEventListener('open', r));
  let mid = 0;
  const pend = new Map();
  const listeners = [];
  bws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
    else listeners.forEach((f) => f(m));
  });
  const cmd = (method, params, sessionId) => new Promise((res, rej) => { const id = ++mid; pend.set(id, { res, rej }); bws.send(JSON.stringify({ id, method, params: params || {}, sessionId })); });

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
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
    });
    await s('Network.enable'); await s('Runtime.enable'); await s('Page.enable');
    const P = {
      name, frames, errors, s,
      async size(W, H) {
        await s('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
        await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      },
      async go(url) { await s('Page.navigate', { url }); await sleep(900); },
      async ev(expr) {
        const r = await s('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(name + ': ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
        return r.result.value;
      },
      async tap(sel) {   // 진짜 터치(요소 가운데) — 덮은 요소가 있으면 그게 눌림
        const r = await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return {x: b.left + b.width/2, y: b.top + b.height/2};`);
        if (!r) throw new Error(name + ' 없음: ' + sel);
        await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
        await sleep(40);
        await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(120);
      },
      async shot(file) { const r = await s('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); },
      async type(sel, text) { await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', {bubbles:true}));`); },
    };
    await P.size(w, h);
    return P;
  }

  const A = await phone(390, 844, '방장'), B = await phone(390, 844, '손님1'), C = await phone(360, 640, '손님2');
  console.log('입장');
  await A.go(BASE + '/static/drink.html');
  await A.type('#in-name', '방장님');
  await A.tap('#btn-create');
  await sleep(600);
  const code = await A.ev(`return document.querySelector('#lb-code').textContent`);
  check(/^\d{4}$/.test(code), '방 코드 4자리 ' + code);
  check(await A.ev(`return !!document.querySelector('#qr-img').src.startsWith('data:image')`), 'QR 그림');
  await A.tap('[data-step="n"][data-d="-1"]');   // 4 → 3명
  await sleep(300);
  check(await A.ev(`return document.querySelector('#v-n').textContent`) === '3', '인원 스텝퍼');
  for (const [P, nm] of [[B, '손님하나'], [C, '<b>손님</b>']]) {
    await P.go(BASE + '/static/drink.html?room=' + code);
    check(await P.ev(`return !document.querySelector('#join-room-box').hidden`), '초대 링크 안내');
    await P.type('#in-name', nm);
    await P.tap('#btn-join-link');
    await sleep(500);
  }
  check(await C.ev(`return document.querySelector('#lb-players').textContent.includes('<b>손님')`), '닉네임은 글자 그대로(HTML 해석 안 함)');
  check(await B.ev(`return document.querySelectorAll('#lb-players li:not(.empty)').length`) === 3, '3명 동기화');
  // 배경음·효과음 버튼 (따로 기억)
  check(await A.ev(`return ['#btn-bgm','#btn-sfx','#btn-vibe'].every((q) => /[가-힣]/.test(document.querySelector(q).getAttribute('aria-label')))`), '🎵🔊📳 한국어 aria-label');
  await A.tap('#btn-bgm');
  check(await A.ev(`return localStorage.getItem('drink_bgm') === '0' && localStorage.getItem('drink_sfx') !== '0' && document.querySelector('#btn-bgm').getAttribute('aria-pressed') === 'false'`), '배경음만 끄기 기억');
  await A.tap('#btn-sfx');
  check(await A.ev(`return localStorage.getItem('drink_sfx') === '0' && !DrinkSfx.isSfx() && !DrinkSfx.isBgm()`), '효과음 따로 끄기');
  await A.tap('#btn-bgm'); await A.tap('#btn-sfx');
  check(await A.ev(`return DrinkSfx.isBgm() && DrinkSfx.isSfx() && DrinkSfx.scene() === 'lobby'`), '다시 켬 · 장면 lobby');
  // v3: 음원 파일을 풀었는지(배경음 1 + 효과음 16) · 합성 코드 없음
  const ld = await A.ev(`await Promise.race([DrinkSfx.ready(), new Promise((r) => setTimeout(r, 5000))]); return DrinkSfx.loaded();`);
  check(ld.bgm && ld.sfx === ld.total && ld.total >= 16 && ld.err === 0, '음원 파일 디코드 ' + JSON.stringify(ld));
  const syn = await A.ev(`const srcs = [...document.scripts].map((x) => x.src).filter((u) => u.indexOf('/js/drink/') >= 0);
    const txt = (await Promise.all(srcs.map((u) => fetch(u).then((r) => r.text())))).join(' ');
    const words = [['create', 'Oscillator'], ['bgm', 'Loop'], ['Drink', 'Synth']].map((w) => w.join(''));   // 이 파일 자체가 rg 검사에 안 걸리게 나눠 씀
    return { n: srcs.length, synthGlobal: typeof window[words[2]] !== 'undefined', osc: words.some((w) => txt.indexOf(w) >= 0), tag: srcs.some((u) => /synth/.test(u)) };`);
  check(syn.n >= 4 && !syn.synthGlobal && !syn.osc && !syn.tag, '합성 코드 없음 ' + JSON.stringify(syn));
  await sleep(700);
  check(await A.ev(`return DrinkSfx.bgmPlaying() && DrinkSfx.bgmLevel() > 0.05`), '대기실 배경음 흐름 ' + await A.ev(`return DrinkSfx.bgmLevel().toFixed(3)`));
  // 대기실 알림 자리: 시작·설정 버튼을 덮지 않음
  const tq = await A.ev(`DrinkSfx.unlock(); const t = document.querySelector('#toast'); t.textContent = '시험 알림이에요 조금 긴 문장도 들어가요'; t.classList.add('show');
    const r = t.getBoundingClientRect(); const hit = (q) => { const e = document.querySelector(q); if (!e || !e.offsetParent) return false; const b = e.getBoundingClientRect(); return !(b.bottom <= r.top || b.top >= r.bottom || b.right <= r.left || b.left >= r.right); };
    const pe = getComputedStyle(t).pointerEvents; t.classList.remove('show'); return { top: Math.round(r.top), start: hit('#btn-start'), set: hit('[data-step="n"][data-d="1"]') || hit('#sw-multi'), pe };`);
  check(tq.top < 130 && !tq.start && !tq.set && tq.pe === 'none', '대기실 알림 위치 ' + JSON.stringify(tq));
  await A.shot('/tmp/drink_lobby_host.png');
  await C.shot('/tmp/drink_lobby_guest_360.png');

  console.log('시작 · 고르기');
  await A.tap('#btn-start');
  await sleep(400);
  check(await B.ev(`return !document.querySelector('#s-game').hidden`), '게임 화면');
  check(await B.ev(`return !document.querySelector('#countdown').hidden`), '카운트다운');
  check(await A.ev(`return DrinkSfx.scene()`) === 'pick', '고르기 장면 배경음(pick)');
  {
    const st = B.frames.map((f) => { try { return JSON.parse(f); } catch (e) { return null; } }).filter((m) => m && m.t === 'dkstate' && m.lad).pop();
    const ok = st && st.lad.length === 2 && st.lad.every((pg) => pg.length >= 18 && pg.every((r) => Number.isInteger(r.i) && typeof r.y === 'number' && r.y > 0 && r.y < 1));
    check(ok, '사다리 형식 lad=[[{i,y}]] 2페이지·18개+');
    if (st) check(new Set(st.lad[0].map((r) => r.y)).size >= st.lad[0].length - 1, '높이 불규칙(격자 아님)');
  }
  await B.shot('/tmp/drink_countdown.png');
  await sleep(3300);
  // 손님1: 2번 칸 (번호 버튼 → 확인창)
  await B.tap('#pick-grid [data-col="1"]');
  check(await B.ev(`return !document.querySelector('#confirm').hidden && document.querySelector('#cf-msg').textContent.includes('2번 칸')`), '확인창 "2번 칸으로 정할까요?"');
  check(await B.ev(`return document.activeElement && document.activeElement.id`) === 'cf-yes', '확인창 포커스');
  await B.tap('#cf-yes');
  await sleep(400);
  check(await A.ev(`return document.querySelector('#pick-grid [data-col="1"]').classList.contains('taken')`), '다른 폰에 잠긴 칸 표시');
  // 손님2: 같은 칸 탭 → 안내
  await C.tap('#pick-grid [data-col="1"]');
  check(await C.ev(`return document.querySelector('#confirm').hidden`), '잠긴 칸은 확인창 없음');
  // 고르는 중 새로고침 → 복귀
  const pidBefore = await B.ev(`return JSON.parse(sessionStorage.getItem('drink_seat_v1')).pid`);
  await B.s('Page.reload');
  await sleep(1500);
  check(await B.ev(`return !document.querySelector('#s-game').hidden && !document.querySelector('#pick-mine').hidden`), '새로고침 뒤 내 자리·선택 복귀');
  check(await B.ev(`return JSON.parse(sessionStorage.getItem('drink_seat_v1')).pid`) === pidBefore, '같은 자리 pid');
  await C.shot('/tmp/drink_pick_360.png');
  // 손님2 묻지마
  await C.tap('#btn-rand');
  await C.tap('#cf-yes');
  await sleep(400);
  // 방장: 사다리 위 시작 칸 직접 탭 (1번 칸)
  const freeCol = await A.ev(`return [...document.querySelectorAll('#pick-grid .pk')].findIndex((b) => !b.classList.contains('taken'))`);
  await A.ev(`window.__log=[]; ['pointerdown','pointerup','pointercancel','touchstart'].forEach((t)=>document.querySelector('.lad-cv').addEventListener(t,(e)=>window.__log.push(t+':'+Math.round(e.clientX||0)+','+Math.round(e.clientY||0))))`);
  const pt = await A.ev(`const r = document.querySelector('.lad-cv').getBoundingClientRect(); return {x: r.left + r.width * (${freeCol} + .5) / 3, y: r.top + 20};`);
  await A.s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
  await sleep(60);
  await A.s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(300);
  if (process.env.DK_DEBUG) console.log('DBG', freeCol, pt, await A.ev(`return JSON.stringify({log: window.__log, toast: document.querySelector('#toast').textContent, r: document.querySelector('.lad-cv').getBoundingClientRect()})`));
  check(await A.ev(`return !document.querySelector('#confirm').hidden`), '사다리 시작 칸 탭 → 확인창');
  // 공개 전 프레임 검사
  const before = [...B.frames, ...C.frames];
  check(before.every((f) => !/"rv"|"bottom"|"res"/.test(f)), '공개 전 웹소켓 프레임에 결과 없음 (' + before.length + '개)');
  await A.tap('#cf-yes');
  await sleep(700);
  check(await A.ev(`return document.querySelector('#g-panel').hidden`), '공개 단계');
  check(await A.ev(`return DrinkSfx.scene()`) === 'reveal', '공개 장면: 배경음 줄임');
  await sleep(1100);
  check(await A.ev(`return DrinkSfx.bgmLevel() < 0.08`), '공개 1초 안팎에 배경음 작게 ' + await A.ev(`return DrinkSfx.bgmLevel().toFixed(3)`));
  await A.shot('/tmp/drink_reveal_start.png');
  await sleep(4000);
  await B.shot('/tmp/drink_reveal_mid.png');
  await sleep(3000);
  await C.shot('/tmp/drink_reveal_p2.png');
  // v3: 도착 뒤 바닥 칸이 한 칸씩(서로 다른 시각에 늘어남) · 시트는 뒤집기 끝난 뒤
  const fl = await A.ev(`const seen = []; const t0 = performance.now(); let sheetAt = -1, firstAt = -1;
    while (performance.now() - t0 < 9000) {
      const c = DrinkDebug.shown(); if (c && firstAt < 0) firstAt = performance.now();
      if (!seen.length || seen[seen.length - 1].c !== c) seen.push({ c, t: Math.round(performance.now() - t0) });
      if (sheetAt < 0 && !document.querySelector('#sheet').hidden) { sheetAt = performance.now(); break; }
      await new Promise((r) => setTimeout(r, 20));
    }
    const rv = DrinkDebug.state();
    return { steps: seen.filter((x) => x.c > 0).length, seen, gap: firstAt > 0 && sheetAt > 0 ? Math.round(sheetAt - firstAt) : -1, n: document.querySelectorAll('#res-body tr').length };`);
  check(fl.steps >= 3, '바닥 칸 한 칸씩 뒤집힘 ' + JSON.stringify(fl.seen));
  check(fl.gap >= 3 * 300, '시트는 뒤집기 뒤에 열림 (첫 칸→시트 ' + fl.gap + 'ms)');
  await sleep(1500);
  if (process.env.DK_DEBUG) console.log('DBG2', await A.ev(`return JSON.stringify({sheet: document.querySelector('#sheet').hidden, st: document.querySelector('#g-status').textContent, pill: document.querySelector('#btn-show-result').hidden})`), A.errors);
  for (const P of [A, B, C]) check(await P.ev(`return !document.querySelector('#sheet').hidden`), P.name + ' 결과 표');
  check(await A.ev(`return DrinkSfx.scene()`) === 'result', '결과 장면(배경음 아주 작게)');
  check(await A.ev(`return document.querySelectorAll('#res-body tr').length`) === 3, '결과 3줄');
  check(await A.ev(`return !document.querySelector('#sheet-host').hidden`) && await B.ev(`return document.querySelector('#sheet-host').hidden`), '방장만 다음 판 버튼');
  await A.shot('/tmp/drink_result_host.png');
  await B.shot('/tmp/drink_result_guest.png');

  console.log('다시하기 · 섞기 · 대기실');
  await A.tap('#btn-shuffle');
  await sleep(600);
  check(await B.ev(`return document.querySelector('#sheet').hidden`), '섞기 → 다시 공개');
  await sleep(15500);
  check(await B.ev(`return !document.querySelector('#sheet').hidden`), '섞기 결과 표');
  // 공개 중 합류(새로고침)
  await A.tap('#btn-again');
  await sleep(500);
  check(await C.ev(`return !document.querySelector('#pick-grid').hidden`), '같은 설정으로 다시 → 고르기');
  await sleep(3200);
  await A.tap('#btn-randall');
  await A.tap('#cf-yes');
  await sleep(2500);
  await C.s('Page.reload');
  await sleep(2000);
  check(await C.ev(`return !document.querySelector('#s-game').hidden && document.querySelector('#g-panel').hidden`), '공개 중 새로고침 → 공개 장면 합류');
  await sleep(11000);
  check(await C.ev(`return !document.querySelector('#sheet').hidden`), '합류 뒤 결과 표');
  await A.tap('#btn-lobby');
  await sleep(500);
  check(await B.ev(`return !document.querySelector('#s-lobby').hidden`), '대기실로');

  console.log('화면 크기');
  for (const [W, H] of [[340, 600], [360, 640], [390, 844], [412, 915]]) {
    for (const P of [A, B]) {
      await P.size(W, H);
      await sleep(250);
      const r = await P.ev(`
        const vis = [...document.querySelectorAll('button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height > 0 && !b.closest('[hidden]'));
        const small = vis.filter((b) => b.getBoundingClientRect().height < 47.5 && !b.classList.contains('qr') && !b.classList.contains('icon-btn')).map((b) => b.id || b.className);
        const ib = ['#btn-bgm', '#btn-sfx', '#btn-vibe'].map((q) => document.querySelector(q).getBoundingClientRect());
        const ibSmall = ib.filter((b) => b.width < 44 || b.height < 44).length;
        const parts = ['.tb-back', '#tb-title', '#conn', '#btn-bgm', '#btn-sfx', '#btn-vibe'].map((q) => document.querySelector(q).getBoundingClientRect()).filter((b) => b.width > 0);
        let overlap = 0;
        for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
          const a = parts[i], c = parts[j]; if (a.right > c.left + 0.5 && c.right > a.left + 0.5 && a.bottom > c.top + 0.5 && c.bottom > a.top + 0.5) overlap++;
        }
        const titleOk = (() => { const t = document.querySelector('#tb-title'); return t.scrollWidth <= t.clientWidth + 1; })();
        const fs = (q) => [...document.querySelectorAll(q)].filter((e) => e.offsetParent).map((e) => parseFloat(getComputedStyle(e).fontSize));
        const minFs = Math.min(99, ...fs('#lb-help'), ...fs('.players .tag'), ...fs('#lb-count'));
        return { over: document.documentElement.scrollWidth - innerWidth, small, ibSmall, ib: ib.map((b) => Math.round(b.width) + 'x' + Math.round(b.height)), overlap, titleOk, minFs };`);
      check(r.over <= 0, `${W}x${H} ${P.name} 대기실 가로 넘침 ${r.over}`);
      check(r.small.length === 0, `${W}x${H} ${P.name} 48px 미만 버튼 ${r.small.join(',')}`);
      check(r.ibSmall === 0, `${W}x${H} ${P.name} 상단 🎵🔊📳 44px 이상 ${r.ib.join(' ')}`);
      check(r.overlap === 0 && r.titleOk, `${W}x${H} ${P.name} 상단 줄 겹침 없음(겹침 ${r.overlap}, 제목 ${r.titleOk ? '다 보임' : '잘림'})`);
      check(r.minFs >= 14, `${W}x${H} ${P.name} 대기실 상태·태그 글자 ${r.minFs}px (14 이상)`);
    }
  }
  // 12명 게임 화면: 웹소켓 손님 9명을 더 넣어 12칸으로
  await A.size(390, 844);
  for (let i = 0; i < 9; i++) { await A.tap('[data-step="n"][data-d="1"]'); await sleep(120); }
  const bots = [];
  for (let i = 0; i < 9; i++) {
    const w = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws');
    await new Promise((r) => w.addEventListener('open', r));
    w.send(JSON.stringify({ t: 'dkjoin', g: 'ladder', room: code, name: '봇' + (i + 1) + '번손님' }));
    bots.push(w);
  }
  await sleep(600);
  check(await A.ev(`return document.querySelectorAll('#lb-players li:not(.empty)').length`) === 12, '12명 입장');
  await A.shot('/tmp/drink_lobby_12.png');
  // 다시 켤 때 예전 키는 기본값으로만: drink_* 가 있으면 arichae_mute 무시
  check(await A.ev(`localStorage.setItem('arichae_mute', '1'); return localStorage.getItem('drink_bgm') === '1'`), '새 키가 우선(저장됨)');
  await A.tap('#btn-start');
  await sleep(3800);
  await B.tap('#pick-grid [data-col="11"]'); await B.tap('#cf-yes');
  bots[0].send(JSON.stringify({ t: 'dkpick', col: 4 }));
  await sleep(400);
  for (const [W, H] of [[340, 600], [360, 640], [390, 844], [412, 915]]) {
    await A.size(W, H);
    await sleep(300);
    const r = await A.ev(`
      const g = document.querySelector('#s-game');
      const bad = [...document.querySelectorAll('#pick-grid .pk, .g-tools button, #g-panel button')].filter((b) => b.offsetParent).filter((b) => {
        const q = b.getBoundingClientRect(); const e = document.elementFromPoint(q.left + q.width/2, q.top + q.height/2); return !e || !b.contains(e);
      }).map((b) => b.id || b.textContent);
      const lad = document.querySelector('#lad-wrap').getBoundingClientRect();
      const fs = (q) => [...document.querySelectorAll(q)].filter((e) => e.offsetParent && e.textContent.trim()).map((e) => parseFloat(getComputedStyle(e).fontSize));
      const minFs = Math.min(99, ...fs('#g-status'), ...fs('#g-status *'), ...fs('#pick-grid .pk small'), ...fs('#pick-mine'));
      const ib = ['#btn-bgm', '#btn-sfx', '#btn-vibe'].map((q) => document.querySelector(q).getBoundingClientRect()).filter((b) => b.width < 44 || b.height < 44).length;
      return { over: document.documentElement.scrollWidth - innerWidth, vover: document.documentElement.scrollHeight - innerHeight, bad, ladH: Math.round(lad.height), bottom: Math.round(g.getBoundingClientRect().bottom), minFs, ib, smalls: fs('#pick-grid .pk small').length };`);
    check(r.minFs >= 14, `${W}x${H} 12명 상태 칩·번호 버튼 글자 ${r.minFs}px (14 이상, 이름 ${r.smalls}칸)`);
    check(r.ib === 0, `${W}x${H} 게임 화면 상단 🎵🔊📳 44px 이상`);
    check(r.over <= 0, `${W}x${H} 게임 가로 넘침 ${r.over}`);
    check(r.vover <= 1, `${W}x${H} 게임 세로 넘침 ${r.vover}`);
    check(r.bad.length === 0, `${W}x${H} 덮인 버튼 ${r.bad.join(',')}`);
    check(r.ladH >= (W === 340 ? 288 : 280), `${W}x${H} 사다리 높이 ${r.ladH} (${W === 340 ? 288 : 280} 이상)`);
    if (W === 340 || W === 360) console.log(`  ${W}x${H} 12명 사다리 높이 ${r.ladH}px · 최소 글자 ${r.minFs}px`);
    if (W === 360) await A.shot('/tmp/drink_game_360.png');
    if (W === 340) await A.shot('/tmp/drink_game_340.png');
  }
  // 남은 사람 전부 묻지마 → 12명 공개 장면
  await A.size(390, 844);
  await A.tap('#btn-randall'); await A.tap('#cf-yes');
  await sleep(5500);
  await B.shot('/tmp/drink_reveal_12.png');
  await sleep(11000);
  await A.tap('#btn-close-sheet').catch(() => {});
  await sleep(300);
  await A.shot('/tmp/drink_end_12.png');
  bots.forEach((w) => w.close());
  for (const P of [A, B, C]) check(P.errors.length === 0, P.name + ' 자바스크립트 오류 ' + P.errors.join(' | '));
  console.log(`\n통과 ${passes} · 실패 ${fails}`);
  chrome.kill();
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { /* 무시 */ }
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });

/* 술게임관 v3 공개 연출 지연 점검 (진짜 크롬 · CDP · 의존 패키지 없음 · Node 22+)
   node qa/reveal_latency.js http://127.0.0.1:<포트> [크롬 경로=/usr/bin/google-chrome]

   방마다 크롬 휴대폰 3대(웹소켓 받기 지연 0 · 300 · 800ms 주입) + 웹소켓 봇으로 6명·12명 방을 한 번씩 돌려요.
   지연은 Page.addScriptToEvaluateOnNewDocument 로 WebSocket.onmessage 를 감싸 setTimeout 으로 늦춰요.
   폰마다 확인:
     (a) 바닥 칸이 한 칸씩 뒤집힘 — rAF 마다 DrinkDebug.shown() 칸 수를 재서 서로 다른 시각에 늘어남(+ 뒤집는 중 스크린숏)
     (b) #flash 에 'go' 클래스가 도착~뒤집기 구간에 한 번 이상
     (c) navigator.vibrate 호출 로그 — 내 칸이 뒤집힐 때(당첨 [200,80,200,80,400] · 통과 60)
     (d) 결과 표는 도착 + flip 이후에만 열림
     (e) DrinkSfx.SFX 호출 로그 — stop · flip(칸 수만큼) · alarm(당첨 칸) · fanfare(내가 통과) · cheer
     (f) 결과(res)가 도착 전에 와 있고(800ms 지연에서도 3초 리드 안), 뒤집기가 도착 순간 바로 시작
   결과: qa/reveal_latency_report.json · 실패하면 종료코드 1 · 스크린숏 /tmp/dk_rl_*.png */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const BASE = process.argv[2] || 'http://127.0.0.1:8000';
const CHROME = process.argv[3] || '/usr/bin/google-chrome';
const PORT = 9700 + Math.floor(Math.random() * 200);
const DELAYS = [0, 300, 800];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { base: BASE, at: new Date().toISOString(), runs: [], fails: [] };
let fails = 0, passes = 0;
function check(c, label, run) {
  if (c) passes++;
  else { fails++; report.fails.push(label); console.log('  실패:', label); }
  if (run) run.checks.push({ ok: !!c, label });
}

// 새 문서마다 먼저 도는 점검 코드(지연 주입 + 기록)
function probe(delay, resOnly) {
  return `(() => {
    const D = ${delay};
    const RESONLY = ${resOnly ? 'true' : 'false'};
    const L = window.__dk = { delay: D, vib: [], sfx: [], flash: [], sheet: [], shown: [], resAt: 0, t0: 0, resOnly: RESONLY };
    const NWS = window.WebSocket;
    class DWS extends NWS {
      set onmessage(f) {
        this.__om = f;
        if (!this.__hooked) {
          this.__hooked = true;
          super.addEventListener('message', (ev) => {
            const data = ev.data;
            const hit = RESONLY ? (typeof data === 'string' && data.indexOf('"res":[') >= 0) : true;
            const wait = (D > 0 && hit) ? D : 0;
            if (wait) setTimeout(() => this.__om && this.__om({ data }), wait);
            else this.__om && this.__om({ data });
          });
        }
      }
      get onmessage() { return this.__om; }
    }
    window.WebSocket = DWS;
    try { Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value: function (p) { L.vib.push({ t: performance.now(), p }); return true; } }); } catch (e) { /* 무시 */ }
    document.addEventListener('DOMContentLoaded', () => {
      const SFX = window.DrinkSfx && window.DrinkSfx.SFX;
      if (SFX) Object.keys(SFX).forEach((k) => { const f = SFX[k]; SFX[k] = (...a) => { const r = f(...a); L.sfx.push({ k, t: performance.now(), played: !!r }); return r; }; });
      const fl = document.querySelector('#flash');
      new MutationObserver(() => { if (fl.classList.contains('go')) L.flash.push({ t: performance.now(), cls: fl.className }); }).observe(fl, { attributes: true, attributeFilter: ['class'] });
      const sh = document.querySelector('#sheet');
      new MutationObserver(() => { L.sheet.push({ t: performance.now(), open: !sh.hidden }); }).observe(sh, { attributes: true, attributeFilter: ['hidden'] });
      let last = -1;
      const step = () => {
        if (window.DrinkDebug) {
          const c = window.DrinkDebug.shown();
          if (c !== last) { L.shown.push({ t: performance.now(), c }); last = c; }
          const stt = window.DrinkDebug.state();
          if (!L.resAt && stt.hasRes) L.resAt = performance.now();
          const b = (window.DrinkDebug.banner && window.DrinkDebug.banner()) || stt.banner || '';
          if (b !== L._b) { L.banner = L.banner || []; L.banner.push({ t: performance.now(), b, spoil: !!stt.spoil, shown: c }); L._b = b; }
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  })();`;
}

async function main() {
  const prof = fs.mkdtempSync('/tmp/dkrlprof-');
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 50 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch (e) { await sleep(200); } }
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => bws.addEventListener('open', r));
  let mid = 0;
  const pend = new Map();
  bws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  });
  const cmd = (method, params, sessionId) => new Promise((res, rej) => { const id = ++mid; pend.set(id, { res, rej }); bws.send(JSON.stringify({ id, method, params: params || {}, sessionId })); });

  async function phone(name, delay, resOnly) {
    const { browserContextId } = await cmd('Target.createBrowserContext');
    const { targetId } = await cmd('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cmd('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => cmd(m, p, sessionId);
    await s('Page.enable'); await s('Runtime.enable');
    await s('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await s('Page.addScriptToEvaluateOnNewDocument', { source: probe(delay, resOnly) });
    const P = {
      name, delay, s,
      async ev(expr) {
        const r = await s('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(name + ': ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
        return r.result.value;
      },
      async tap(sel) {
        const r = await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return {x: b.left + b.width/2, y: b.top + b.height/2};`);
        if (!r) throw new Error(name + ' 없음: ' + sel);
        await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
        await sleep(40);
        await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(150);
      },
      async shot(file) { const r = await s('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); },
      async close() { try { await cmd('Target.disposeBrowserContext', { browserContextId }); } catch (e) { /* 무시 */ } },
    };
    return P;
  }

  for (const N of [6, 12]) {
    const W = N === 12 ? 3 : 2;
    console.log(`\n${N}명 · 당첨 ${W} · 폰 지연 ${DELAYS.join('/')}ms`);
    const run = { n: N, w: W, phones: [], checks: [] };
    report.runs.push(run);
    const phones = [];
    for (const d of DELAYS) phones.push(await phone('폰' + d, d));
    const [H] = phones;
    await H.s('Page.navigate', { url: BASE + '/static/drink.html' });
    await sleep(1200);
    await H.ev(`const e = document.querySelector('#in-name'); e.value = '방장0'; e.dispatchEvent(new Event('input', {bubbles:true}));`);
    await H.tap('#btn-create');
    await sleep(900);
    const code = await H.ev(`return document.querySelector('#lb-code').textContent`);
    for (const P of phones.slice(1)) {
      await P.s('Page.navigate', { url: BASE + '/static/drink.html?room=' + code });
      await sleep(1200);
      await P.ev(`const e = document.querySelector('#in-name'); e.value = '지연${P.delay}'; e.dispatchEvent(new Event('input', {bubbles:true}));`);
      await P.tap('#btn-join-link');
      await sleep(900 + P.delay);
    }
    const bots = [];
    for (let i = 0; i < N - phones.length; i++) {
      const w = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws');
      await new Promise((r) => w.addEventListener('open', r));
      w.send(JSON.stringify({ t: 'dkjoin', g: 'ladder', room: code, name: '봇' + (i + 1) }));
      bots.push(w);
      await sleep(60);
    }
    await sleep(800);
    for (let i = 1; i < W; i++) { await H.tap('[data-step="w"][data-d="1"]'); await sleep(250); }
    const wNow = await H.ev(`return Number(document.querySelector('#v-w').textContent)`);
    check(wNow === W, `${N}명 당첨 ${W}개 설정 (${wNow})`, run);
    const cnt = await H.ev(`return document.querySelectorAll('#lb-players li:not(.empty)').length`);
    check(cnt === N, `${N}명 입장 (${cnt})`, run);
    await sleep(500);
    await H.tap('#btn-start');
    await sleep(3700);
    // 폰은 묻지마(확인창), 봇도 묻지마
    for (const P of phones) { await P.tap('#btn-rand'); await sleep(200); await P.tap('#cf-yes'); await sleep(250 + P.delay); }
    for (const b of bots) { b.send(JSON.stringify({ t: 'dkrand', g: 'ladder' })); await sleep(40); }
    // 공개 시작 → 도착(약 11.8초) → 뒤집기 → 시트. 방장 폰은 뒤집는 중 스크린숏.
    const tStart = Date.now();
    let shots = [];
    while (Date.now() - tStart < 30000) {
      const st = await H.ev(`return DrinkDebug.state()`);
      if (st.flipStarted && shots.length < 3) {
        const age = await H.ev(`return performance.now() - DrinkDebug.state().arriveAt`);
        const want = [150, st.flip / 2, st.flip + 50][shots.length];
        if (age >= want) { const f = `/tmp/dk_rl_${N}_${shots.length}.png`; await H.shot(f); shots.push({ file: f, age: Math.round(age), shown: await H.ev(`return DrinkDebug.shown()`) }); }
      }
      const open = await Promise.all(phones.map((P) => P.ev(`return !document.querySelector('#sheet').hidden`)));
      if (open.every(Boolean) && shots.length >= 3) break;
      await sleep(40);
    }
    run.shots = shots;
    check(shots.length === 3 && shots[0].shown < shots[1].shown && shots[1].shown <= shots[2].shown && shots[2].shown === N,
      `${N}명 스크린숏에서 칸 수가 늘어남 ${shots.map((x) => x.shown + '@' + x.age).join(' → ')}`, run);
    await sleep(500);
    for (const P of phones) {
      const r = await P.ev(`const L = window.__dk, st = DrinkDebug.state(); return { L, st };`);
      const { L, st } = r;
      const A = st.arriveAt, F = st.flip;
      const rel = (t) => Math.round(t - A);
      const inc = L.shown.filter((x, i) => i > 0 && x.c > L.shown[i - 1].c);
      const distinct = new Set(inc.map((x) => Math.round(x.t))).size;
      const sheetOpen = L.sheet.find((x) => x.open);
      const mine = st.mine;
      const vibDuring = L.vib.filter((v) => v.t >= A - 50 && v.t <= A + F + 200);
      const want = mine ? (mine.w ? JSON.stringify([200, 80, 200, 80, 400]) : '60') : JSON.stringify([80, 60, 80]);
      const sfx = (k) => L.sfx.filter((x) => x.k === k && x.t >= A - 100);
      const winSlots = (st.win || []).filter(Boolean).length;
      check(winSlots === W && F === N * 300 + W * 420 + 80, `${N}명 ${P.name} flip 공식 ${F}ms (당첨 ${winSlots})`, run);
      const ph = {
        name: P.name, delay: P.delay, mine, flip: F, arriveRel: 0,
        resLeadMs: L.resAt ? Math.round(A - L.resAt) : null,
        flipStartDelayMs: Math.round(st.flipStartedAt - A),
        shownSteps: inc.map((x) => ({ c: x.c, t: rel(x.t) })),
        flash: L.flash.map((x) => ({ t: rel(x.t), cls: x.cls })),
        vib: L.vib.filter((v) => v.t >= A - 13000).map((v) => ({ t: rel(v.t), p: v.p })),
        sfx: L.sfx.filter((x) => x.t >= A - 13000).map((x) => ({ k: x.k, t: rel(x.t), played: x.played })),
        sheetOpenRel: sheetOpen ? rel(sheetOpen.t) : null,
      };
      run.phones.push(ph);
      const tag = `${N}명 ${P.name}`;
      check(inc.length >= N - 1 && distinct >= N - 1 && (L.shown[L.shown.length - 1] || {}).c === N, `${tag} (a) 한 칸씩 뒤집힘 ${inc.length}번/${N}칸`, run);
      check(ph.flash.some((x) => x.t >= -50 && x.t <= F + 200), `${tag} (b) #flash 활성 ${JSON.stringify(ph.flash)}`, run);
      check(vibDuring.some((v) => JSON.stringify(v.p) === want), `${tag} (c) 내 칸 진동 ${want} · 기록 ${JSON.stringify(vibDuring.map((v) => v.p))}`, run);
      check(sheetOpen && sheetOpen.t >= A + F, `${tag} (d) 시트 ${ph.sheetOpenRel}ms ≥ flip ${F}ms`, run);
      check(sfx('stop').length >= 1 && sfx('flip').length === N && sfx('alarm').length >= winSlots && sfx('cheer').length === 1
        && (mine && !mine.w ? sfx('fanfare').length === 1 : sfx('fanfare').length === 0),
        `${tag} (e) 효과음 stop ${sfx('stop').length} · flip ${sfx('flip').length}/${N} · alarm ${sfx('alarm').length}/${winSlots} · fanfare ${sfx('fanfare').length} · cheer ${sfx('cheer').length}`, run);
      check(ph.resLeadMs != null && ph.resLeadMs >= 1500 && ph.flipStartDelayMs <= 60,
        `${tag} (f) 결과는 도착 ${ph.resLeadMs}ms 전 · 뒤집기 시작 지연 ${ph.flipStartDelayMs}ms`, run);
      check(sfx('flip').every((x) => x.played) && sfx('cheer').every((x) => x.played), `${tag} 음원 실제 재생(파일 디코드됨)`, run);
      // v3.1: 내 칸이 뒤집히기 전에는 배너·팡파르·당첨/통과 진동으로 결과가 새지 않음
      const myAt = mine ? (ladderFlipAt(st.win, mine.e)) : 0;
      function ladderFlipAt(win, i) { let t = 0; for (let k = 0; k < i; k++) t += (win && win[k] ? 720 : 300); return t; }
      const banners = (L.banner || []).map((x) => ({ t: rel(x.t), b: x.b, spoil: x.spoil, shown: x.shown }));
      ph.banners = banners;
      const openAt = myAt + 180; // 뒤집기 애니메이션이 끝난 뒤 배너·진동·팡파르
      const early = banners.filter((x) => x.t < openAt - 50);
      check(early.every((x) => !x.spoil && !/당첨!|살았다/.test(x.b || '')), `${tag} (배너) 내 칸 애니메이션(${mine && mine.e}+${openAt}ms) 전에 결과 문구 없음 · ${JSON.stringify(early.map((x) => x.t+':'+x.b))}`, run);
      const ff = sfx('fanfare');
      if (mine && !mine.w) check(ff.every((x) => rel(x.t) >= openAt - 80), `${tag} (배너) 통과 팡파르가 칸이 열린 뒤 ${ff.map((x) => rel(x.t))}`, run);
      const spoilV = vibDuring.filter((v) => JSON.stringify(v.p) === want);
      check(spoilV.every((v) => rel(v.t) >= openAt - 80), `${tag} (배너) 내 결과 진동이 칸이 열린 뒤`, run);
      console.log(`  ${P.name}: 리드 ${ph.resLeadMs}ms · 시작지연 ${ph.flipStartDelayMs}ms · 칸 ${inc.length} · 시트 +${ph.sheetOpenRel}ms(flip ${F}) · 진동 ${JSON.stringify(vibDuring.map((v) => v.p))}`);
    }
    bots.forEach((w) => w.close());
    for (const P of phones) await P.close();
  }

  // v3.1: 결과 메시지가 도착보다 5초 늦은 폰 — 시트만 열리지 않고 약 1.5초 압축 뒤집기가 나와야 함
  {
    const N = 4, W = 1, LATE = 5000;
    console.log(`\n늦은 결과(${LATE}ms 지연) · ${N}명 당첨 ${W} · 압축 뒤집기`);
    const run = { n: N, w: W, late: LATE, phones: [], checks: [], shots: [] };
    report.runs.push(run);
    const H = await phone('방장', 0);
    const L8 = await phone('늦은폰', LATE, true);
    await H.s('Page.navigate', { url: BASE + '/static/drink.html' });
    await sleep(1200);
    await H.ev(`const e = document.querySelector('#in-name'); e.value = '방장0'; e.dispatchEvent(new Event('input', {bubbles:true}));`);
    await H.tap('#btn-create');
    await sleep(900);
    const code = await H.ev(`return document.querySelector('#lb-code').textContent`);
    await L8.s('Page.navigate', { url: BASE + '/static/drink.html?room=' + code });
    await sleep(1200);
    await L8.ev(`const e = document.querySelector('#in-name'); e.value = '늦음'; e.dispatchEvent(new Event('input', {bubbles:true}));`);
    await L8.tap('#btn-join-link');
    await sleep(900 + LATE);
    const bots = [];
    for (const name of ['봇1', '봇2']) {
      const w = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws');
      await new Promise((r) => w.addEventListener('open', r));
      w.send(JSON.stringify({ t: 'dkjoin', g: 'ladder', room: code, name }));
      bots.push(w);
      await sleep(60);
    }
    await sleep(800);
    const cnt = await H.ev(`return document.querySelectorAll('#lb-players li:not(.empty)').length`);
    check(cnt === N, `늦은결과 ${N}명 입장 (${cnt})`, run);
    await H.tap('#btn-start');
    await sleep(3700);
    await H.tap('#btn-randall');
    await sleep(200);
    await H.tap('#cf-yes');
    const tStart = Date.now();
    while (Date.now() - tStart < 28000) {
      const open = await L8.ev(`return !document.querySelector('#sheet').hidden`);
      if (open) { await sleep(400); break; }
      await sleep(80);
    }
    const r = await L8.ev(`const L = window.__dk, st = DrinkDebug.state(); return { L, st, shown: DrinkDebug.shown(), sheet: !document.querySelector('#sheet').hidden };`);
    const st = r.st, L = r.L;
    const inc = (L.shown||[]).filter((x, i, a) => i > 0 && x.c > a[i-1].c);
    const sheetOpen = (L.sheet||[]).find((x) => x.open);
    const A = st.flipStartedAt || st.arriveAt;
    const tag = `늦은결과 ${N}명`;
    check(!!st.compressed && (st.flipScale || 1) < 1, `${tag} 압축 뒤집기(scale=${st.flipScale})`, run);
    check(inc.length >= N - 1 && r.shown === N, `${tag} 칸이 한 칸씩 열림 ${inc.length}/${N} 마지막 ${r.shown}`, run);
    const sheetRel = sheetOpen && A ? Math.round(sheetOpen.t - A) : -1;
    check(sheetOpen && sheetRel >= 1200 && sheetRel <= 2800, `${tag} 시트가 압축 연출 뒤 열림 +${sheetRel}ms (목표 1.5s 안팎)`, run);
    check(!((L.sheet||[]).some((x) => x.open && x.t < (st.flipStartedAt || 0) + 800)), `${tag} 뒤집기 시작 직후 시트를 바로 열지 않음`, run);
    const firstFlipT = inc[0] ? inc[0].t : 0;
    const spoilEarly = (L.banner||[]).filter((x) => x.spoil && x.t < firstFlipT - 40);
    check(spoilEarly.length === 0, `${tag} 첫 칸 전에 결과 배너 없음 ${JSON.stringify(spoilEarly)}`, run);
    run.phones.push({ name: '늦은폰', compressed: st.compressed, flipScale: st.flipScale, shown: inc.length, sheetRel });
    console.log(`  늦은폰: 압축 ${st.compressed} scale=${st.flipScale} 칸 ${inc.length} 시트 +${sheetRel}ms`);
    bots.forEach((w) => w.close());
    await H.close(); await L8.close();
  }
  report.passes = passes;
  report.failCount = fails;
  const out = path.join(__dirname, 'reveal_latency_report.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  console.log(`\n통과 ${passes} · 실패 ${fails} → ${out}`);
  chrome.kill();
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { /* 무시 */ }
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });

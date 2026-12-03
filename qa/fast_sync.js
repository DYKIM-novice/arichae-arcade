/* 술게임관 v3.2 빠르게 동기·건너뛰기 회귀
   node qa/fast_sync.js http://127.0.0.1:<포트> [크롬=/usr/bin/google-chrome]
   (A) pong 차단 뒤 방장 '빠르게' — 착지·첫 flip·시트 기기 간 편차 ≤50ms
   (B) flip 도중 건너뛰기 — 시트 뒤 효과 없음, 배너는 최종 결과
   (C) 빠르게 직후 건너뛰기 — 건너뛰기가 무시되지 않음
   결과: qa/fast_sync_report.json · 실패 시 종료코드 1 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const BASE = process.argv[2] || 'http://127.0.0.1:8000';
const CHROME = process.argv[3] || '/usr/bin/google-chrome';
const PORT = 9800 + Math.floor(Math.random() * 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { base: BASE, at: new Date().toISOString(), runs: [], fails: [], measures: {} };
let fails = 0, passes = 0;
function check(c, label, run) {
  if (c) { passes++; console.log('  통과:', label); }
  else { fails++; report.fails.push(label); console.log('  실패:', label); }
  if (run) run.checks.push({ ok: !!c, label });
}
function probe() {
  return `(() => {
    const L = window.__dk = { vib: [], sfx: [], flash: [], sheet: [], banner: [], blockPong: false, pongDrop: 0 };
    const NWS = window.WebSocket;
    class DWS extends NWS {
      set onmessage(f) {
        this.__om = f;
        if (!this.__hooked) {
          this.__hooked = true;
          super.addEventListener('message', (ev) => {
            const data = ev.data;
            if (L.blockPong && typeof data === 'string' && (data.indexOf('"t":"pong"') >= 0 || data.indexOf('"t": "pong"') >= 0)) { L.pongDrop++; return; }
            this.__om && this.__om({ data });
          });
        }
      }
      get onmessage() { return this.__om; }
    }
    window.WebSocket = DWS;
    try { Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value: function (p) { L.vib.push({ t: Date.now(), p }); return true; } }); } catch (e) { /* 무시 */ }
    document.addEventListener('DOMContentLoaded', () => {
      const SFX = window.DrinkSfx && window.DrinkSfx.SFX;
      if (SFX) Object.keys(SFX).forEach((k) => { const f = SFX[k]; SFX[k] = (...a) => { const r = f(...a); L.sfx.push({ k, t: Date.now(), played: !!r }); return r; }; });
      const fl = document.querySelector('#flash');
      if (fl) new MutationObserver(() => { if (fl.classList.contains('go')) L.flash.push({ t: Date.now(), cls: fl.className }); }).observe(fl, { attributes: true, attributeFilter: ['class'] });
      const sh = document.querySelector('#sheet');
      if (sh) new MutationObserver(() => { L.sheet.push({ t: Date.now(), open: !sh.hidden }); }).observe(sh, { attributes: true, attributeFilter: ['hidden'] });
      let lastB = '';
      const step = () => {
        const b = (window.DrinkDebug && window.DrinkDebug.banner && window.DrinkDebug.banner()) || '';
        if (b && b !== lastB) { L.banner.push({ t: Date.now(), b, spoil: !!(window.DrinkDebug.spoil && window.DrinkDebug.spoil()) }); lastB = b; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  })();`;
}

async function main() {
  const prof = fs.mkdtempSync('/tmp/dkfsprof-');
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

  async function phone(name) {
    const { browserContextId } = await cmd('Target.createBrowserContext');
    const { targetId } = await cmd('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cmd('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => cmd(m, p, sessionId);
    await s('Page.enable'); await s('Runtime.enable');
    await s('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await s('Page.addScriptToEvaluateOnNewDocument', { source: probe() });
    const P = {
      name, s,
      async ev(expr) {
        const r = await s('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(name + ': ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
      },
      async tap(sel) {
        const r = await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.hidden) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return {x: b.left + b.width/2, y: b.top + b.height/2};`);
        if (!r) throw new Error(name + ' 없음: ' + sel);
        await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
        await sleep(40);
        await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(120);
      },
      async close() { try { await cmd('Target.disposeBrowserContext', { browserContextId }); } catch (e) { /* 무시 */ } },
    };
    return P;
  }

  async function makeGame() {
    const phones = [];
    for (let i = 0; i < 4; i++) phones.push(await phone('P' + i));
    const [H, ...rest] = phones;
    await H.s('Page.navigate', { url: BASE + '/static/drink.html' });
    await sleep(1200);
    await H.ev(`const e = document.querySelector('#in-name'); e.value = '가인'; e.dispatchEvent(new Event('input', {bubbles:true}));`);
    await H.tap('#btn-create');
    await sleep(900);
    const code = await H.ev(`return (document.querySelector('#lb-code').textContent||'').trim()`);
    const names = ['라온', '나리', '다미'];
    for (let i = 0; i < rest.length; i++) {
      const P = rest[i];
      await P.s('Page.navigate', { url: BASE + '/static/drink.html?room=' + code });
      await sleep(1100);
      await P.ev(`const e = document.querySelector('#in-name'); e.value = ${JSON.stringify(names[i])}; e.dispatchEvent(new Event('input', {bubbles:true}));`);
      await P.tap('#btn-join-link');
      await sleep(800);
    }
    await sleep(600);
    const cnt = await H.ev(`return document.querySelectorAll('#lb-players li:not(.empty)').length`);
    await H.tap('#btn-start');
    await sleep(3700);
    await H.tap('#btn-randall');
    await sleep(200);
    await H.tap('#cf-yes');
    // wait reveal
    const t0 = Date.now();
    while (Date.now() - t0 < 5000) {
      const ph = await H.ev(`return !!(document.querySelector('#s-game') && !document.querySelector('#s-game').hidden && DrinkDebug && DrinkDebug.state && DrinkDebug.state().phase === 'reveal')`);
      if (ph) break;
      await sleep(80);
    }
    return { phones, H, code };
  }

  function spread(vals) {
    const v = vals.filter((x) => x != null);
    return v.length ? (Math.max(...v) - Math.min(...v)) : null;
  }

  // ---- A: 빠르게 + pong 차단 ----
  {
    console.log('\n(A) pong 차단 뒤 빠르게 — 기기 간 착지·flip·시트');
    const run = { name: 'A-fast-nopong', checks: [] };
    report.runs.push(run);
    const { phones, H } = await makeGame();
    for (const P of phones) await P.ev(`if (window.__dk) window.__dk.blockPong = true`);
    await sleep(2800);
    const vis = await H.ev(`const b=document.querySelector('#btn-fast-reveal'); return !!(b && !b.hidden)`);
    check(vis, 'A 방장 빠르게 버튼 보임', run);
    await H.tap('#btn-fast-reveal');
    const tStart = Date.now();
    while (Date.now() - tStart < 20000) {
      const open = await Promise.all(phones.map((P) => P.ev(`return !document.querySelector('#sheet').hidden`)));
      if (open.every(Boolean)) { await sleep(400); break; }
      await sleep(40);
    }
    const rows = [];
    for (const P of phones) {
      const r = await P.ev(`const L=window.__dk, st=DrinkDebug.state(); return { L, st, banner: DrinkDebug.banner(), pongDrop: L.pongDrop };`);
      const stop = (r.L.sfx || []).find((x) => x.k === 'stop');
      const flips = (r.L.sfx || []).filter((x) => x.k === 'flip');
      const sheet = (r.L.sheet || []).find((x) => x.open);
      rows.push({ name: P.name, stop: stop && stop.t, flip: flips[0] && flips[0].t, sheet: sheet && sheet.t, pongDrop: r.pongDrop, nFlip: flips.length, banner: r.banner, elapsed: r.st.elapsed, rate: r.st.rate });
    }
    const ds = spread(rows.map((x) => x.stop));
    const df = spread(rows.map((x) => x.flip));
    const dh = spread(rows.map((x) => x.sheet));
    report.measures.A = { stopSpread: ds, flipSpread: df, sheetSpread: dh, rows };
    check(rows.every((x) => (x.pongDrop || 0) > 0), `A pong 이 차단됨 (${rows.map((x) => x.pongDrop).join(',')})`, run);
    check(rows.every((x) => x.rate >= 2), `A 모든 기기 rate=2 (${rows.map((x) => x.rate).join(',')})`, run);
    check(ds != null && ds <= 50, `A 착지(stop) 편차 ${ds}ms ≤50`, run);
    check(df != null && df <= 50, `A 첫 flip 편차 ${df}ms ≤50`, run);
    check(dh != null && dh <= 50, `A 시트 편차 ${dh}ms ≤50`, run);
    console.log(`  실측 편차 stop ${ds}ms · flip ${df}ms · 시트 ${dh}ms`);
    for (const P of phones) await P.close();
  }

  // ---- B: flip 도중 건너뛰기 ----
  {
    console.log('\n(B) flip 도중 건너뛰기 — 타이머 정리·최종 배너');
    const run = { name: 'B-skip-midflip', checks: [] };
    report.runs.push(run);
    const { phones, H } = await makeGame();
    // 도착(10.3s)+첫 칸 직후까지 기다림
    const tStart = Date.now();
    let flipped = false;
    while (Date.now() - tStart < 20000) {
      const n = await H.ev(`return (window.__dk && window.__dk.sfx || []).filter((x)=>x.k==='flip').length`);
      if (n >= 1) { flipped = true; break; }
      await sleep(30);
    }
    check(flipped, 'B 첫 칸이 뒤집힌 뒤 건너뛰기', run);
    await sleep(80);
    await H.tap('#btn-skip');
    const t2 = Date.now();
    while (Date.now() - t2 < 8000) {
      const open = await Promise.all(phones.map((P) => P.ev(`return !document.querySelector('#sheet').hidden`)));
      if (open.every(Boolean)) { await sleep(500); break; }
      await sleep(40);
    }
    const rows = [];
    for (const P of phones) {
      const r = await P.ev(`const L=window.__dk, st=DrinkDebug.state(); const sh=(L.sheet||[]).find((x)=>x.open); const after=sh? (L.sfx||[]).filter((x)=>x.t>sh.t+30 && /^(flip|alarm|fanfare)$/.test(x.k)).map((x)=>({k:x.k,dt:x.t-sh.t})) : []; const vibA=sh?(L.vib||[]).filter((x)=>x.t>sh.t+30):[]; const flA=sh?(L.flash||[]).filter((x)=>x.t>sh.t+30):[]; return { banner: DrinkDebug.banner(), skip: !!(st.skip||st.skipped), sheet: !!(sh), after, vibA: vibA.length, flA: flA.length, sh: sh && sh.t };`);
      rows.push(Object.assign({ name: P.name }, r));
    }
    report.measures.B = { rows };
    check(rows.every((x) => x.sheet && x.skip), 'B 모든 기기가 건너뛰어 시트를 염', run);
    check(rows.every((x) => x.banner && !/나머지 칸을 여는 중/.test(x.banner)), `B 배너가 최종 결과 (${rows.map((x) => x.banner).join(' | ')})`, run);
    check(rows.every((x) => x.after.length === 0 && x.vibA === 0 && x.flA === 0), `B 시트 뒤 뒤집기·진동·번쩍임 없음 ${JSON.stringify(rows.map((x) => ({a:x.after,v:x.vibA,f:x.flA})))}`, run);
    const dh = spread(rows.map((x) => x.sh));
    check(dh != null && dh <= 80, `B 시트 편차 ${dh}ms`, run);
    console.log(`  시트 편차 ${dh}ms · 배너 ${rows.map((x) => x.banner).join(' / ')}`);
    for (const P of phones) await P.close();
  }

  // ---- C: 빠르게 직후 건너뛰기 ----
  {
    console.log('\n(C) 빠르게 직후 건너뛰기 — 무시되지 않음');
    const run = { name: 'C-fast-then-skip', checks: [] };
    report.runs.push(run);
    const { phones, H } = await makeGame();
    await sleep(2500);
    await H.tap('#btn-fast-reveal');
    await sleep(50);
    await H.tap('#btn-skip');
    const tStart = Date.now();
    while (Date.now() - tStart < 8000) {
      const open = await Promise.all(phones.map((P) => P.ev(`return !document.querySelector('#sheet').hidden`)));
      if (open.every(Boolean)) { await sleep(300); break; }
      await sleep(40);
    }
    const rows = [];
    for (const P of phones) {
      const r = await P.ev(`const L=window.__dk, st=DrinkDebug.state(); const sh=(L.sheet||[]).find((x)=>x.open); return { skip: !!(st.skip||st.skipped), sheet: !!(sh), sh: sh && sh.t, banner: DrinkDebug.banner(), elapsed: st.elapsed };`);
      rows.push(Object.assign({ name: P.name }, r));
    }
    report.measures.C = { rows, waitMs: Date.now() - tStart };
    check(rows.every((x) => x.sheet && x.skip), `C 빠르게 직후 건너뛰기가 모든 기기에 적용 ${JSON.stringify(rows.map((x)=>({n:x.name,skip:x.skip,sheet:x.sheet})))}`, run);
    check(rows.every((x) => x.banner && !/나머지 칸을 여는 중/.test(x.banner)), 'C 최종 배너', run);
    const dh = spread(rows.map((x) => x.sh));
    check(dh != null && dh <= 80, `C 시트 편차 ${dh}ms`, run);
    console.log(`  시트 편차 ${dh}ms`);
    for (const P of phones) await P.close();
  }

  report.passes = passes;
  report.failCount = fails;
  const out = path.join(__dirname, 'fast_sync_report.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(`\n통과 ${passes} · 실패 ${fails} → ${out}`);
  chrome.kill();
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { /* 무시 */ }
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });

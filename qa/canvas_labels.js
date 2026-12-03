/* 술게임관 v3.3 캔버스 라벨·이름 회귀
   node qa/canvas_labels.js http://127.0.0.1:<포트> [크롬=/usr/bin/google-chrome]
   - 360·390 × 2/4/8/12인: 결과 라벨(당첨🍺·통과 등)이 원문 그대로 fillText 됨(말줄임·한글자 쪼개기 없음, 14px+)
   - 12인·360px 긴 이름(술자리친구들2 / 술자리친구12 등): 칸마다 보이는 문자열이 서로 다름(중복 0)
   결과: qa/canvas_labels_report.json · 360 12인 크롭은 인자 --shots=DIR 또는 ../shots_v3_3
*/
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const BASE = (process.argv[2] && !process.argv[2].startsWith('--')) ? process.argv[2] : 'http://127.0.0.1:8000';
const CHROME = (process.argv[3] && !process.argv[3].startsWith('--')) ? process.argv[3] : '/usr/bin/google-chrome';
const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith('--' + k + '='));
  return hit ? hit.slice(k.length + 3) : d;
};
const SHOTS = arg('shots', path.resolve(__dirname, '../../shots_v3_3'));
const PORT = 9900 + Math.floor(Math.random() * 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LONG = ['술자리친구들1', '술자리친구들2', '술자리친구들3', '술자리친구들4', '술자리친구들5', '술자리친구들6', '술자리친구들7', '술자리친구들8', '술자리친구들9', '술자리친구10', '술자리친구11', '술자리친구12'];
const SHORT = ['가인', '나리', '다미', '라온', '마루', '바다', '사랑', '아름', '자두', '하늘', '카이', '타오'];

const HOOK = `(() => {
  window.__ft = [];
  window.__ftFrame = 0;
  const tick = () => { window.__ftFrame++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const f = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (t, x, y, m) {
    try {
      const px = parseFloat(String(this.font).match(/([\\d.]+)px/)[1]);
      const ch = this.canvas.clientHeight || (this.canvas.height / (window.devicePixelRatio || 1));
      window.__ft.push([String(t), px, Math.round(x), Math.round(y), m == null ? 0 : Math.round(m), this.canvas.clientWidth || this.canvas.width, Math.round(ch), window.__ftFrame]);
    } catch (e) {}
    return f.apply(this, arguments);
  };
})();`;

const report = { base: BASE, at: new Date().toISOString(), runs: [], fails: [] };
let fails = 0, passes = 0;
function check(c, label) {
  if (c) { passes++; console.log('  통과:', label); }
  else { fails++; report.fails.push(label); console.log('  실패:', label); }
  return !!c;
}

function snapExpr() {
  return `return (() => { const r = (window.__ft || []).slice(); window.__ft.length = 0; return r; })()`;
}
function collectExpr() {
  return `return (window.__ft || []).slice()`;
}

// 번호·'N번'·'나'·'?' 등을 빼고 칸(x)별 보이는 이름 줄
function lastFrame(ft) {
  if (!ft.length) return ft;
  const max = Math.max(...ft.map((r) => r[7] || 0));
  return ft.filter((r) => (r[7] || 0) === max);
}
function nameVisibles(ft, n) {
  ft = lastFrame(ft);
  const ignore = (t) => /^\d+$/.test(t) || /번$/.test(t) || t === '나' || t === '빈칸' || t === '?' || t === '' || t === '🎲';
  const mid = {};
  for (const row of ft) {
    const [t, px, x, y, , cw, ch] = row;
    if (ignore(t)) continue;
    if (ch && y > ch * 0.45) continue; // 아래 칸 아님(고르기 화면 시작 칸만)
    (mid[x] = mid[x] || []).push({ t, y, px });
  }
  const cols = Object.keys(mid).map(Number).sort((a, b) => a - b);
  const vis = cols.map((x) => mid[x].sort((a, b) => a.y - b.y).map((e) => e.t).join(''));
  return { cols, vis, minPx: ft.filter((r) => !ignore(r[0]) && r[0] !== '…').reduce((m, r) => Math.min(m, r[1]), 99) };
}

function labelVisibles(ft, bottoms) {
  ft = lastFrame(ft);
  const out = { byX: {}, texts: [], minPx: 99 };
  for (const row of ft) {
    const [t, px, x, y, , , ch] = row;
    if (t === '?' || /^\d+$/.test(t) || /번$/.test(t) || t === '나') continue;
    if (ch && y < ch * 0.45) continue;
    if (px < out.minPx && t !== '…') out.minPx = px;
    (out.byX[x] = out.byX[x] || []).push({ t, y, px });
    out.texts.push(t);
  }
  const cols = Object.keys(out.byX).map(Number).sort((a, b) => a - b);
  const vis = cols.map((x) => out.byX[x].sort((a, b) => a.y - b.y).map((e) => e.t).join(''));
  return { vis, texts: out.texts, minPx: out.minPx, cols };
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const prof = fs.mkdtempSync('/tmp/dkclprof-');
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', 'about:blank'], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch (e) { await sleep(250); } }
  if (!ver) { console.error('크롬 디버그 포트 실패'); process.exit(2); }
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => bws.addEventListener('open', r));
  let mid = 0;
  const pend = new Map();
  bws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  });
  const cmd = (method, params, sessionId) => new Promise((res, rej) => { const id = ++mid; pend.set(id, { res, rej }); bws.send(JSON.stringify({ id, method, params: params || {}, sessionId })); });

  async function phone(w, h, name) {
    const { browserContextId } = await cmd('Target.createBrowserContext');
    const { targetId } = await cmd('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cmd('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => cmd(m, p, sessionId);
    await s('Runtime.enable'); await s('Page.enable');
    await s('Page.addScriptToEvaluateOnNewDocument', { source: HOOK });
    await s('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const P = {
      name, w, h, s,
      async ev(expr) {
        const r = await s('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(name + ': ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
      },
      async tap(sel) {
        const r = await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return {x: b.left + b.width/2, y: b.top + b.height/2, hidden: !!e.hidden};`);
        if (!r) throw new Error(name + ' 없음: ' + sel);
        await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
        await sleep(40);
        await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(120);
      },
      async go(url) { await s('Page.navigate', { url }); await sleep(900); },
      async type(sel, text) { await P.ev(`const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', {bubbles:true}));`); },
      async canvasPng() {
        return P.ev(`const cv = document.querySelector('#lad-wrap canvas'); if (!cv) return null; return { data: cv.toDataURL('image/png'), w: cv.width, h: cv.height, cssW: cv.clientWidth, cssH: cv.clientHeight };`);
      },
    };
    return P;
  }

  async function joinBots(code, names) {
    const bots = [];
    for (const nm of names) {
      const w = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws');
      await new Promise((r, j) => { w.addEventListener('open', r); w.addEventListener('error', () => j(new Error('봇 접속 실패 ' + nm))); });
      w.send(JSON.stringify({ t: 'dkjoin', g: 'ladder', room: code, name: nm }));
      bots.push(w);
    }
    return bots;
  }

  const combos = [];
  for (const w of [360, 390]) {
    for (const n of [2, 4, 8, 12]) combos.push({ w, n, names: LONG.slice(0, n), kind: 'long' });
  }
  // 12인 짧은 이름(회귀 범위 안, 라벨만 확인 + 이름 중복 없음)
  combos.push({ w: 360, n: 12, names: SHORT, kind: 'short' });

  for (const job of combos) {
    const key = `${job.w}_${job.n}_${job.kind}`;
    const h = job.w === 360 ? 640 : 844;
    console.log('\n[' + key + ']');
    const run = { key, labels: {}, names: {} };
    const A = await phone(job.w, h, '방장');
    const bots = [];
    try {
      await A.go(BASE + '/static/drink.html');
      await A.type('#in-name', job.names[0]);
      await A.tap('#btn-create');
      await sleep(500);
      const code = await A.ev(`return document.querySelector('#lb-code').textContent`);
      const curN = parseInt(await A.ev(`return document.querySelector('#v-n').textContent`), 10);
      const d = job.n > curN ? 1 : -1;
      for (let k = 0; k < 14 && parseInt(await A.ev(`return document.querySelector('#v-n').textContent`), 10) !== job.n; k++) {
        await A.tap(`[data-step="n"][data-d="${d}"]`);
        await sleep(80);
      }
      const gotN = parseInt(await A.ev(`return document.querySelector('#v-n').textContent`), 10);
      check(gotN === job.n, key + ' 인원 ' + gotN);
      if (job.names.length > 1) {
        bots.push(...await joinBots(code, job.names.slice(1)));
        let ok = false;
        for (let t = 0; t < 25; t++) {
          const c = await A.ev(`return document.querySelectorAll('#lb-players li:not(.empty)').length`);
          if (c === job.n) { ok = true; break; }
          await sleep(200);
        }
        check(ok, key + ' ' + job.n + '명 입장');
      }
      await A.tap('#btn-start');
      await A.ev(`await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('카운트다운 시작 안 함')), 7000); const iv = setInterval(() => { const c = document.querySelector('#countdown'); if (c && !c.hidden) { clearInterval(iv); clearTimeout(t); res(true); } }, 50); })`).catch(() => null);
      await A.ev(`await new Promise((res) => { const t = setTimeout(res, 9000); const iv = setInterval(() => { const c = document.querySelector('#countdown'); if (!c || c.hidden) { clearInterval(iv); clearTimeout(t); res(true); } }, 50); })`);
      await sleep(300);

      // 전부 묻지마 → 시작 칸에 이름이 채워진 뒤 한 프레임 수집(고르기 전에는 빈칸)
      const hasAll = await A.ev(`return !!document.querySelector('#btn-randall') && !document.querySelector('#btn-randall').hidden`);
      if (hasAll) {
        await A.tap('#btn-randall');
        await sleep(200);
        const cf = await A.ev(`return !!document.querySelector('#cf-yes') && !document.querySelector('#confirm').hidden`);
        if (cf) await A.tap('#cf-yes');
      } else {
        await A.tap('#pick-grid [data-col="0"]').catch(() => {});
        await sleep(200);
        if (await A.ev(`return !!document.querySelector('#cf-yes') && !document.querySelector('#confirm').hidden`)) await A.tap('#cf-yes');
      }
      await sleep(400);
      await A.ev(`window.__ft.length = 0; window.dispatchEvent(new Event('resize'));`);
      await sleep(300);
      const pickFt = await A.ev(collectExpr());
      const nv = nameVisibles(pickFt, job.n);
      const uniq = new Set(nv.vis);
      run.names = { vis: nv.vis, unique: uniq.size, minPx: nv.minPx };
      check(nv.vis.length === job.n, key + ' 시작 칸 이름 ' + nv.vis.length + '/' + job.n + ' ' + JSON.stringify(nv.vis));
      check(nv.minPx >= 14, key + ' 이름 최소 글자 ' + nv.minPx + 'px');
      const dups = nv.vis.filter((v, i) => nv.vis.indexOf(v) !== i);
      check(dups.length === 0 && nv.vis.length === job.n, key + ' 보이는 이름 중복 0 (중복=' + JSON.stringify([...new Set(dups)]) + ') 목록=' + JSON.stringify(nv.vis));
      if (job.n === 12 && job.kind === 'long') {
        check(uniq.size === nv.vis.length && nv.vis.length === 12, key + ' 12인 긴 이름 집합 크기 ' + uniq.size + '/' + nv.vis.length);
        check(nv.vis.length > 0 && !nv.vis.every((v) => v === nv.vis[0]) && nv.vis.filter((v) => v === '…2').length === 0, key + ' …2 같은 접미 중복 없음 ' + JSON.stringify(nv.vis));
      }
      if (job.w === 360 && job.n === 12 && job.kind === 'long') {
        const png = await A.canvasPng();
        if (png && png.data) {
          const raw = Buffer.from(png.data.replace(/^data:image\/png;base64,/, ''), 'base64');
          const pickPath = path.join(SHOTS, 'canvas_360_12_names.png');
          fs.writeFileSync(pickPath, raw);
          run.shotNames = pickPath;
        }
      }

      // 공개 중 방장 건너뛰기 → 결과 라벨
      let skipped = false;
      for (let t = 0; t < 40; t++) {
        const vis = await A.ev(`const b = document.querySelector('#btn-skip'); return !!(b && !b.hidden && b.offsetParent);`);
        if (vis) { await A.tap('#btn-skip'); skipped = true; break; }
        await sleep(200);
      }
      check(skipped, key + ' 건너뛰기 버튼');
      for (let t = 0; t < 20; t++) {
        const st = await A.ev(`return window.DrinkDebug ? window.DrinkDebug.state() : null`);
        if (st && (st.skipped || st.skip || st.hasRes)) break;
        await sleep(150);
      }
      // 결과 표가 캔버스를 가리면 잠시 숨기고 다시 그림
      await A.ev(`const sh = document.querySelector('#sheet'); if (sh) sh.hidden = true; const cv = document.querySelector('#lad-wrap canvas'); if (cv) cv.dispatchEvent(new Event('resize'));`);
      await sleep(250);
      await A.ev(`window.__ft.length = 0`);
      await sleep(400);
      const rvFt = await A.ev(collectExpr());
      const st = await A.ev(`return window.DrinkDebug ? window.DrinkDebug.state() : {}`);
      const bottoms = st.bottom || [];
      const lv = labelVisibles(rvFt, bottoms);
      run.labels = { vis: lv.vis, texts: [...new Set(lv.texts)], minPx: lv.minPx, bottoms };
      const texts = lv.texts;
      const hasDang = texts.some((t) => t === '당첨' || t === '당첨🍺' || t.indexOf('당첨') >= 0);
      const hasTong = texts.some((t) => t === '통과');
      const splitTong = texts.includes('통') && texts.includes('과') && !texts.includes('통과');
      const onlyEll = texts.includes('…') && !hasDang;
      check(hasDang, key + " 라벨에 '당첨' 있음 " + JSON.stringify([...new Set(texts)]));
      check(hasTong, key + " 라벨에 '통과' 원문 있음");
      check(!splitTong, key + ' 통과가 통/과로만 쪼개지지 않음');
      check(!onlyEll, key + " 당첨 칸이 '…'만 그리지 않음");
      check(lv.minPx >= 14, key + ' 결과 라벨 최소 글자 ' + lv.minPx + 'px');
      if (bottoms.length) {
        const joined = lv.vis.slice();
        const allOk = bottoms.every((lab) => {
          const core = lab;
          return texts.some((t) => t === lab || t === core) || joined.some((v) => v.replace(/\s/g, '') === lab.replace(/\s/g, '') || v.indexOf(lab.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').trim()) >= 0);
        });
        // 각 원문 라벨의 핵심 글자가 캔버스에 나타남
        const ok2 = bottoms.every((lab) => {
          const core = lab.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').trim();
          if (!core) return true;
          if (texts.includes(lab) || texts.includes(core)) return true;
          // 여러 줄로 나눠 그려져 이어 붙이면 원문
          return joined.some((v) => v.indexOf(core) >= 0 || v === lab);
        });
        check(ok2, key + ' 결과 라벨 원문 그대로 bottoms=' + JSON.stringify(bottoms) + ' vis=' + JSON.stringify(lv.vis) + ' texts=' + JSON.stringify([...new Set(texts)]));
      }
      if (job.w === 360 && job.n === 12 && job.kind === 'long') {
        const png = await A.canvasPng();
        if (png && png.data) {
          const raw = Buffer.from(png.data.replace(/^data:image\/png;base64,/, ''), 'base64');
          fs.writeFileSync(path.join(SHOTS, 'canvas_360_12_labels.png'), raw);
          run.shotLabels = path.join(SHOTS, 'canvas_360_12_labels.png');
        }
      }
      report.runs.push(run);
    } catch (e) {
      check(false, key + ' 예외 ' + (e.message || e).toString().slice(0, 240));
      report.runs.push(run);
    } finally {
      bots.forEach((w) => { try { w.close(); } catch (e) {} });
      try { await cmd('Target.closeTarget', { targetId: (await A.s('Target.getTargetInfo')).targetInfo.targetId }); } catch (e) {}
    }
  }

  report.passes = passes;
  report.failsN = fails;
  const out = path.join(__dirname, 'canvas_labels_report.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log('\n결과', passes + '/' + (passes + fails), '실패', fails, '보고서', out, '크롭', SHOTS);
  try { chrome.kill('SIGKILL'); } catch (e) {}
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });

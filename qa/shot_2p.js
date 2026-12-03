/* 2명 여분 세로줄 화면 저장 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const BASE = process.argv[2] || 'http://127.0.0.1:8777';
const CHROME = process.argv[3] || '/usr/bin/google-chrome';
const OUT = process.argv[4] || '/workspace/arichae-drinking-ladder/shots_v2';
const PORT = 9700 + Math.floor(Math.random() * 100);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const prof = fs.mkdtempSync('/tmp/drink2p-');
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
    '--no-first-run', '--window-size=390,844', 'about:blank',
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 50 && !ver; i++) {
    try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); }
    catch (e) { await sleep(200); }
  }
  if (!ver) throw new Error('크롬 디버깅 포트를 열지 못했어요');
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r, j) => { bws.addEventListener('open', r); bws.addEventListener('error', j); });
  let mid = 0; const pend = new Map();
  bws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  });
  const cmd = (method, params, sessionId) => new Promise((res, rej) => {
    const id = ++mid; pend.set(id, { res, rej });
    bws.send(JSON.stringify({ id, method, params: params || {}, sessionId }));
  });
  const { targetId } = await cmd('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cmd('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cmd(m, p, sessionId);
  await s('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s('Page.enable');
  await s('Page.navigate', { url: BASE + '/static/drink.html' });
  await sleep(1200);
  await sleep(800);
  const ev = async (expr) => {
    const r = await s('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    return r.result.value;
  };
  const tap = async (sel) => {
    const b = await ev(`const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};`);
    if (!b) throw new Error('no ' + sel);
    await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: b.x, y: b.y, button: 'left', clickCount: 1 });
    await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
  };
  const shot = async (name) => {
    const r = await s('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
    console.log('shot', name);
  };
  // 이미 인원 기본이 6일 수 있어 2로 낮춤
  await ev(`const e=document.querySelector('#in-name'); e.focus(); e.value='현우님'; e.dispatchEvent(new Event('input',{bubbles:true}));`);
  await tap('#btn-create');
  for (let i = 0; i < 20; i++) {
    if (await ev(`return !document.querySelector('#s-lobby').hidden`)) break;
    await sleep(200);
  }
  const n = await ev(`return document.querySelector('#v-n') && document.querySelector('#v-n').textContent`);
  // 내리기
  for (let i = 0; i < 12; i++) {
    const cur = await ev(`return document.querySelector('#v-n').textContent.trim()`);
    if (cur === '2') break;
    await tap('[data-step="n"][data-d="-1"]');
    await sleep(60);
  }
  await ev(`return document.querySelector('#v-n').textContent.trim()`).then((v) => console.log('n=', v));
  const code = await ev(`return (document.querySelector('#lb-code')||document.querySelector('.code')||{}).textContent`);
  console.log('code raw', code);
  const room = await ev(`return document.body.innerText.match(/\\b\\d{4}\\b/)?.[0]`);
  const w = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws');
  await new Promise((r) => w.addEventListener('open', r));
  w.send(JSON.stringify({ t: 'dkjoin', g: 'ladder', room, name: '민수' }));
  await sleep(400);
  await tap('#btn-start-now');
  await sleep(400);
  // maybe btn-start with now
  const hidden = await ev(`return document.querySelector('#s-lobby').hidden`);
  if (!hidden) {
    // try start now checkbox/button
    const has = await ev(`return !!document.querySelector('#btn-start')`);
    if (has) await tap('#btn-start');
    await sleep(200);
    const nowBtn = await ev(`return !!document.querySelector('#cf-yes') && !document.querySelector('#cf-yes').closest('[hidden]');`);
    if (nowBtn) await tap('#cf-yes');
    await sleep(200);
    // if need_players, start with now=1 via evaluate
    await ev(`if (window.DrinkNet) DrinkNet.send({t:'dkstart', now:1});`);
  }
  await sleep(4000); // countdown
  const cols = await ev(`return window.__lad || (function(){ try { return {cols: document.querySelector('.lad-cv') && 'ok'}; } catch(e){ return String(e);} })()`);
  const info = await ev(`
    const cv = document.querySelector('.lad-cv');
    return {
      game: !document.querySelector('#s-game').hidden,
      nPk: document.querySelectorAll('#pick-grid .pk').length,
      status: document.querySelector('#g-status') && document.querySelector('#g-status').textContent,
    };
  `);
  console.log('info', info, 'room', room);
  await shot('15_page1_2p.png');
  const next = await ev(`return !!document.querySelector('#btn-next') && !document.querySelector('#btn-next').hidden`);
  if (next) { await tap('#btn-next'); await sleep(300); await shot('16_page2_2p.png'); }
  chrome.kill();
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) {}
  w.close();
  bws.close();
}
main().catch((e) => { console.error(e); process.exit(1); });

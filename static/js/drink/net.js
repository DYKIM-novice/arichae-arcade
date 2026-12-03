/* 아리채 오락실 · 술게임관 웹소켓 (서버 /ws, 메시지 접두사 dk)
   - 2초마다 ping(서버가 pong 에 서버 시각을 실어 줌 → 왕복 시간 rtt 계산)
   - 끊기면 점점 길게 기다렸다 다시 연결(0.5 → 1 → 2 → 4 → 8초, 조금씩 흔들어서)
   - 다시 연결되면 이 탭의 자리(sessionStorage 우선 · 없으면 localStorage 3시간)로 dkrejoin
   - 온라인/오프라인 이벤트도 알려 줌 (_status) */
(function () {
  'use strict';
  const KEY = 'drink_seat_v1';
  const KEEP_MS = 3 * 3600 * 1000;
  const handlers = {};
  let ws = null, pingT = 0, retryT = 0, tries = 0, wanted = false, queue = [];
  let seat = null, rtt = 120, clockOff = 0, clockReady = false, state = 'idle';

  function load(code) {
    let s = null;
    try { s = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { s = null; }
    if (!s) {
      try {
        const r = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (r && typeof r.at === 'number' && Date.now() - r.at < KEEP_MS) s = r;
        else if (r) localStorage.removeItem(KEY);
      } catch (e) { s = null; }
    }
    if (s && s.code && s.pid && s.token && (!code || code === s.code)) return s;
    return null;
  }
  function save() {
    if (!seat) return;
    const v = JSON.stringify(Object.assign({}, seat, { at: Date.now() }));
    try { sessionStorage.setItem(KEY, v); } catch (e) { /* 무시 */ }
    try { localStorage.setItem(KEY, v); } catch (e) { /* 무시 */ }
  }
  function forget() {
    seat = null;
    try { sessionStorage.removeItem(KEY); } catch (e) { /* 무시 */ }
    try { localStorage.removeItem(KEY); } catch (e) { /* 무시 */ }
  }

  function url() { return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'; }
  function emit(type, msg) { (handlers[type] || []).forEach((f) => { try { f(msg); } catch (e) { console.error(e); } }); }
  function on(type, f) { (handlers[type] = handlers[type] || []).push(f); }
  function setState(s) { if (s !== state) { state = s; emit('_status', s); } }

  function connect() {
    wanted = true;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
      if (ws.readyState === 1 && (state === 'offline' || state === 'retry' || state === 'closed')) setState('open');
      return;
    }
    clearTimeout(retryT);
    setState(tries ? 'retry' : 'connecting');
    try { ws = new WebSocket(url()); } catch (e) { retry(); return; }
    ws.onopen = () => {
      tries = 0;
      setState('open');
      clearInterval(pingT);
      raw({ t: 'ping', c: Date.now() });
      pingT = setInterval(() => raw({ t: 'ping', c: Date.now() }), 2000);
      if (seat && seat.pid) raw({ t: 'dkrejoin', room: seat.code, pid: seat.pid, token: seat.token });
      const q = queue; queue = [];
      q.forEach(raw);
      emit('_open');
    };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || !m.t) return;
      if (m.t === 'pong') {
        const d = Date.now() - Number(m.c);
        if (d >= 0 && d < 10000) rtt = rtt * 0.7 + d * 0.3;
        if (typeof m.s === 'number') { clockOff = m.s + Math.max(0, d) / 2 - Date.now(); clockReady = true; }
        if (state === 'offline' || state === 'retry' || state === 'closed') setState('open');
        emit('pong', m);
        return;
      }
      if (m.t === 'dkjoined') {
        seat = { code: m.code, pid: m.pid, token: m.token, name: m.name || '' };
        save();
      } else if (m.t === 'dkerr' && m.code === 'no_seat') {
        forget();
      } else if (m.t === 'dkkicked' || m.t === 'dkleft') {
        forget();
      }
      emit(m.t, m);
    };
    ws.onclose = () => {
      clearInterval(pingT);
      setState('closed');
      emit('_close');
      if (wanted) retry();
    };
    ws.onerror = () => { /* onclose 에서 처리 */ };
  }
  function retry() {
    clearTimeout(retryT);
    tries++;
    const base = Math.min(8000, 500 * Math.pow(2, tries - 1));
    setState(navigator.onLine === false ? 'offline' : 'retry');
    retryT = setTimeout(connect, base * (0.8 + Math.random() * 0.4));
  }
  function raw(m) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; } return false; }
  function send(m) { if (!raw(m)) { if (m.t !== 'dkpick' && m.t !== 'dkrand') queue.push(m); connect(); return false; } return true; }

  window.addEventListener('online', () => { tries = 0; if (ws && ws.readyState === 1) { setState('open'); raw({ t: 'ping', c: Date.now() }); return; } connect(); });
  window.addEventListener('offline', () => setState('offline'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wanted && (!ws || ws.readyState > 1)) { tries = 0; connect(); }
  });

  function stop() { wanted = false; clearTimeout(retryT); clearInterval(pingT); try { if (ws) ws.close(); } catch (e) { /* 무시 */ } setState('closed'); }

  window.DrinkNet = {
    connect, send, on, forget, stop, load: (code) => { seat = load(code); return seat; },
    seat: () => seat, rtt: () => rtt, clockOff: () => clockOff, clockReady: () => clockReady, status: () => state, isOpen: () => !!ws && ws.readyState === 1,
  };
})();

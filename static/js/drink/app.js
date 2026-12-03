/* 아리채 오락실 · 술게임관 화면 흐름 (게임 id 'ladder')
   입장(방 만들기/코드·링크·QR 참가) → 대기실(설정·빼기) → 3·2·1 → 고르기(먼저 확정한 사람이 먼저) → 공개 → 결과
   - 글자는 모두 textContent 로 넣어요(사용자 글자를 HTML 로 해석하지 않음)
   - 탭하면 100ms 안에 반응: pointerdown 에 .pressed + 짧은 진동 */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const NET = window.DrinkNet, SND = window.DrinkSfx, SFX = SND.SFX;
  const GAME = 'ladder';
  const params = new URLSearchParams(location.search);
  const urlRoom = /^\d{4}$/.test(params.get('room') || '') ? params.get('room') : '';

  const S = {
    pid: null, room: null, spec: false,
    cdRound: -1, openAt: 0, open: false, cdTimer: 0,
    pending: -1, pendT: 0,
    revealKey: null, ended: false, endInfo: null,
    // v3 공개 연출: 도착 시각(performance.now 기준) · 결과를 아직 못 받아 기다리는 중 · 뒤집기 시작 · 결과 표 열 때
    arriveAt: 0, arriveSkipped: false, pendingEnd: 0, flipStarted: false, sheetDue: false, fxTimers: [],
    practice: false, penSel: 0,
    lastPicks: 0, qrFor: '',
    confirmCol: -1, rejoining: false,
  };

  // ---------------------------------------------------------------- 공통 UI
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function who(name) {
    const n = String(name || '방장').trim() || '방장';
    return /님$/.test(n) ? n : n + '님';
  }
  function serverNow() {
    // pong 한 번으로 잡은 오프셋이면 이후 pong 없이도 서버 벽시계를 추정
    return Date.now() + (NET.clockOff ? NET.clockOff() : 0);
  }
  function revealElapsed(rv) {
    if (!rv) return 0;
    if (rv.skip) return (rv.dur || Number(rv.el) || 0);
    const rate = Number(rv.rate) || 1;
    if (typeof rv.at === 'number') {
      const wall = serverNow();
      if (rate > 1 && typeof rv.rateFrom === 'number') {
        // 서버가 준 전환 시각·전환 시 경과(rateFromEl) 이후만 배속. pong 으로 점프하지 않음.
        const pre = (typeof rv.rateFromEl === 'number') ? rv.rateFromEl : (rv.rateFrom - rv.at);
        if (wall <= rv.rateFrom) return wall - rv.at;
        return pre + (wall - rv.rateFrom) * rate;
      }
      return wall - rv.at;
    }
    let raw = Number(rv.el) || 0;
    if (rate > 1) return raw * rate;
    return raw;
  }
  let toastT = 0;
  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('show'), ms || 2400);
  }
  function show(id) {
    ['#s-home', '#s-lobby', '#s-game'].forEach((k) => { $(k).hidden = k !== id; });
    document.body.classList.toggle('in-game', id === '#s-game');
    document.body.classList.toggle('in-lobby', id === '#s-lobby');
    if (id === '#s-home') SND.setScene('home');
    else if (id === '#s-lobby') SND.setScene('lobby');
    if (id !== '#s-game') { $('#sheet').hidden = true; $('#btn-show-result').hidden = true; }
    if (id === '#s-game') requestAnimationFrame(() => ladder.resize());
  }
  function setAppH() {
    const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    document.documentElement.style.setProperty('--app-h', Math.round(h) + 'px');
  }
  setAppH();
  window.addEventListener('resize', setAppH);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', setAppH);

  // 눌림 반응 (100ms 안에)
  let pressedEl = null;
  document.addEventListener('pointerdown', (e) => {
    SND.unlock();
    const b = e.target.closest('button, .tap');
    if (!b || b.disabled) return;
    if (pressedEl) pressedEl.classList.remove('pressed');
    pressedEl = b;
    b.classList.add('pressed');
    SND.vibrate(12);
  }, { passive: true });
  const unpress = () => { if (pressedEl) { pressedEl.classList.remove('pressed'); pressedEl = null; } };
  ['pointerup', 'pointercancel', 'pointerleave', 'blur'].forEach((ev) => document.addEventListener(ev, unpress, { passive: true }));
  document.addEventListener('dblclick', (e) => e.preventDefault());

  // 확인창
  let cfResolve = null, cfPrevFocus = null, cfOpenedAt = 0;
  function confirmBox(msg, sub, yes) {
    if (cfResolve) closeConfirm(false);
    $('#cf-msg').textContent = msg;
    $('#cf-sub').textContent = sub || '';
    $('#cf-yes').textContent = yes || '확인';
    $('#confirm').hidden = false;
    cfOpenedAt = performance.now();
    cfPrevFocus = document.activeElement;
    setTimeout(() => $('#cf-yes').focus(), 0);
    return new Promise((res) => { cfResolve = res; });
  }
  function closeConfirm(v) {
    $('#confirm').hidden = true;
    const r = cfResolve;
    cfResolve = null;
    S.confirmCol = -1;
    if (cfPrevFocus && cfPrevFocus.focus) try { cfPrevFocus.focus(); } catch (e) { /* 무시 */ }
    if (r) r(v);
  }
  $('#cf-yes').addEventListener('click', () => { SFX.tap(); closeConfirm(true); });
  $('#cf-no').addEventListener('click', () => { SFX.tap(); closeConfirm(false); });
  // 바깥 톡하면 닫힘 · 단, 연 직후(손가락을 뗄 때 따라오는 click)는 무시 — 사다리 칸 탭으로 연 확인창이 바로 닫히던 문제
  $('#confirm').addEventListener('click', (e) => { if (e.target.id === 'confirm' && performance.now() - cfOpenedAt > 450) closeConfirm(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#confirm').hidden) closeConfirm(false);
      else if (!$('#qr-big').hidden) $('#qr-big').hidden = true;
    }
    if (e.key === 'Tab' && !$('#confirm').hidden) {   // 확인창 안에서만 포커스 돌기
      const a = $('#cf-no'), b = $('#cf-yes');
      if (document.activeElement !== a && document.activeElement !== b) { e.preventDefault(); b.focus(); }
    }
  });

  // 배경음·효과음·진동 토글 (따로 기억: drink_bgm · drink_sfx · arichae_vibe)
  function renderToggles() {
    const bg = $('#btn-bgm'), sf = $('#btn-sfx'), vb = $('#btn-vibe');
    bg.classList.toggle('off', !SND.isBgm());
    bg.setAttribute('aria-pressed', String(SND.isBgm()));
    bg.setAttribute('aria-label', SND.isBgm() ? '배경음 끄기' : '배경음 켜기');
    sf.textContent = SND.isSfx() ? '🔊' : '🔇';
    sf.classList.toggle('off', !SND.isSfx());
    sf.setAttribute('aria-pressed', String(SND.isSfx()));
    sf.setAttribute('aria-label', SND.isSfx() ? '효과음 끄기' : '효과음 켜기');
    vb.classList.toggle('off', !SND.isVibe());
    vb.setAttribute('aria-pressed', String(SND.isVibe()));
    vb.setAttribute('aria-label', SND.isVibe() ? '진동 끄기' : '진동 켜기');
  }
  $('#btn-bgm').addEventListener('click', () => { SND.setBgm(!SND.isBgm()); SFX.tap(); renderToggles(); toast(SND.isBgm() ? '배경음을 켰어요' : '배경음을 껐어요', 1200); });
  $('#btn-sfx').addEventListener('click', () => { SND.setSfx(!SND.isSfx()); SND.unlock(); SFX.tap(); renderToggles(); toast(SND.isSfx() ? '효과음을 켰어요' : '효과음을 껐어요', 1200); });
  $('#btn-vibe').addEventListener('click', () => { SND.setVibe(!SND.isVibe()); SND.vibrate(40); renderToggles(); toast(SND.isVibe() ? '진동을 켰어요' : '진동을 껐어요', 1200); });
  renderToggles();

  // 연결 상태
  let offT = 0;
  NET.on('_status', (st) => {
    const c = $('#conn');
    c.className = 'conn ' + st;
    $('#conn-txt').textContent = st === 'open' ? '연결됨' : st === 'offline' ? '오프라인' : st === 'connecting' ? '연결 중' : '다시 연결 중';
    clearTimeout(offT);
    if (st === 'open') $('#offline').hidden = true;
    else offT = setTimeout(() => {
      $('#offline').hidden = false;
      $('#offline').textContent = navigator.onLine === false ? '인터넷 연결이 끊겼어요 · 연결되면 저절로 다시 들어가요' : '서버와 연결이 끊겼어요 · 다시 연결하는 중…';
    }, st === 'offline' ? 0 : 2500);
  });

  // ---------------------------------------------------------------- 공개 연출 상태 정리
  function clearFx() {
    S.fxTimers.forEach(clearTimeout);
    S.fxTimers = [];
    if (S.flipRaf) { cancelAnimationFrame(S.flipRaf); S.flipRaf = 0; }
    if (S.turnT) { clearTimeout(S.turnT); S.turnT = 0; }
  }
  function resetReveal() {
    clearFx();
    S.ended = false; S.arriveAt = 0; S.arriveSkipped = false; S.pendingEnd = 0;
    S.flipStarted = false; S.sheetDue = false; S.skipped = false; S.compressed = false;
  }
  function later(fn, ms) { S.fxTimers.push(setTimeout(fn, Math.max(0, ms))); }

  // ---------------------------------------------------------------- 연출(번쩍임·파티클)
  const fxCv = $('#fx'), fx = fxCv.getContext('2d');
  let parts = [], fxRaf = 0;
  function fxSize() { const d = Math.min(2, window.devicePixelRatio || 1); fxCv.width = innerWidth * d; fxCv.height = innerHeight * d; fx.setTransform(d, 0, 0, d, 0, 0); }
  fxSize();
  window.addEventListener('resize', fxSize);
  function burst(x, y, colors, n, power) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = (2 + Math.random() * 6) * (power || 1);
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 4 * (power || 1), life: 60 + Math.random() * 50, c: colors[i % colors.length], s: 4 + Math.random() * 6, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4 });
    }
    if (!fxRaf) fxRaf = requestAnimationFrame(fxStep);
  }
  function fxStep() {
    fxRaf = 0;
    fx.clearRect(0, 0, innerWidth, innerHeight);
    parts = parts.filter((p) => p.life > 0 && p.y < innerHeight + 40);
    for (const p of parts) {
      p.vy += 0.22; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life--;
      fx.save(); fx.globalAlpha = Math.min(1, p.life / 30); fx.translate(p.x, p.y); fx.rotate(p.r);
      fx.fillStyle = p.c; fx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); fx.restore();
    }
    if (parts.length) fxRaf = requestAnimationFrame(fxStep);
  }
  function flash(orange) {
    const f = $('#flash');
    f.classList.remove('go', 'orange');
    void f.offsetWidth;
    if (orange) f.classList.add('orange');
    f.classList.add('go');
  }

  // ---------------------------------------------------------------- 사다리
  const ladder = window.DrinkLadder.create($('#lad-wrap'), {
    onCellTap: (col) => tryPick(col),
    onPage: (p) => renderPageNav(p),
    onTick: (sp) => SFX.tick(sp),
    onTurn: () => {
      const b = $('#turn-banner');
      b.hidden = true; void b.offsetWidth; b.hidden = false;
      SFX.whoosh();
      SND.vibrate(25);
      if (S.turnT) clearTimeout(S.turnT);
      S.turnT = setTimeout(() => { b.hidden = true; S.turnT = 0; }, 1000);
    },
    onEnd: (skipped) => revealEnd(skipped),
    elapsed: () => {
      const rv = (S.room && S.room.rv) ? S.room.rv : S.rv;
      return revealElapsed(rv);
    },
    flipElapsed: () => {
      if (S.skipped) return 1e9;
      if (!S.flipStarted) return -1e9;
      if (S.compressed) return performance.now() - (S.flipStartedAt || performance.now());
      const rv = curRv();
      if (!rv) return -1e9;
      return revealElapsed(rv) - arriveMs(rv);
    },
  });
  const COLORS = window.DrinkLadder.COLORS;
  function renderPageNav(p) {
    $('#pg').textContent = (p + 1) + '/2';
    const lock = ladder.revealing();
    $('#btn-prev').disabled = lock || p === 0;
    $('#btn-next').disabled = lock || p === 1;
  }
  $('#btn-prev').addEventListener('click', () => { SFX.tap(); ladder.setPage(0, true); });
  $('#btn-next').addEventListener('click', () => { SFX.tap(); ladder.setPage(1, true); });
  $('#btn-practice').addEventListener('click', () => {
    S.practice = !S.practice;
    ladder.setPractice(S.practice);
    $('#btn-practice').setAttribute('aria-pressed', String(S.practice));
    $('#btn-practice').textContent = S.practice ? '✏️ 연습선 켬' : '✏️ 연습선';
    toast(S.practice ? '손가락으로 길을 따라 그려 보세요 (내 화면에만 보여요)' : '좌우로 쓸어 페이지를 넘겨요', 1800);
  });
  $('#btn-erase').addEventListener('click', () => { SFX.tap(); ladder.clearPractice(); });

  // ---------------------------------------------------------------- 입장
  const inName = $('#in-name'), inCode = $('#in-code');
  try { inName.value = localStorage.getItem('drink_name') || ''; } catch (e) { /* 무시 */ }
  if (urlRoom) {
    inCode.value = urlRoom;
    $('#join-room-box').hidden = false;
    $('#join-room-msg').textContent = urlRoom + '번 방에 초대받았어요';
    $('#btn-create').className = 'btn btn-sub tap';
  }
  function nameOk() {
    const n = inName.value.trim();
    if (!n) { toast('닉네임을 넣어 주세요'); inName.focus(); SFX.bad(); return null; }
    try { localStorage.setItem('drink_name', n); } catch (e) { /* 무시 */ }
    return n;
  }
  function join(code) {
    const name = nameOk();
    if (!name) return;
    if (code != null && !/^\d{4}$/.test(code)) { toast('방 코드 4자리를 넣어 주세요'); inCode.focus(); SFX.bad(); return; }
    SFX.go();
    NET.forget();
    NET.send(code ? { t: 'dkjoin', g: GAME, room: code, name } : { t: 'dkjoin', g: GAME, name });
  }
  $('#btn-create').addEventListener('click', () => join(null));
  $('#btn-join').addEventListener('click', () => join(inCode.value.trim()));
  $('#btn-join-link').addEventListener('click', () => join(urlRoom));
  inCode.addEventListener('input', () => { inCode.value = inCode.value.replace(/\D/g, '').slice(0, 4); });
  inCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(inCode.value.trim()); });
  inName.addEventListener('keydown', (e) => { if (e.key === 'Enter') inName.blur(); });

  // ---------------------------------------------------------------- 대기실
  function inviteUrl(code) { return location.origin + '/static/drink.html?room=' + code; }
  function makeQr(code) {
    if (S.qrFor === code || !window.qrcode) return;
    S.qrFor = code;
    try {
      const q = window.qrcode(0, 'M');
      q.addData(inviteUrl(code));
      q.make();
      const src = q.createDataURL(6, 2);
      $('#qr-img').src = src;
      $('#qr-big-img').src = src;
      $('#qr-big-code').textContent = code;
    } catch (e) { /* QR 실패해도 코드·링크로 참가 가능 */ }
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) {
      const ta = el('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (x) { ok = false; }
      ta.remove(); return ok;
    }
  }
  $('#btn-copy').addEventListener('click', async () => {
    if (!S.room) return;
    toast((await copyText(inviteUrl(S.room.code))) ? '초대 링크를 복사했어요' : '복사가 안 돼요. 방 코드 ' + S.room.code + '를 알려 주세요');
  });
  $('#btn-share').addEventListener('click', async () => {
    if (!S.room) return;
    const url = inviteUrl(S.room.code);
    if (navigator.share) {
      try { await navigator.share({ title: '술자리 사다리게임', text: '방 코드 ' + S.room.code + ' · 같이 사다리 타요!', url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    toast((await copyText(url)) ? '초대 링크를 복사했어요' : '방 코드 ' + S.room.code + '를 알려 주세요');
  });
  $('#btn-qr').addEventListener('click', () => { $('#qr-big').hidden = false; $('#qr-close').focus(); });
  $('#qr-close').addEventListener('click', () => { $('#qr-big').hidden = true; });
  $('#qr-big').addEventListener('click', (e) => { if (e.target.id === 'qr-big') $('#qr-big').hidden = true; });

  const isHost = () => !!(S.room && S.room.host === S.pid);
  function playerById(id) { return S.room ? S.room.players.find((p) => p.id === id) : null; }

  function renderLobby(st) {
    $('#tb-title').textContent = '사다리 · 대기실';
    $('#lb-code').textContent = st.code;
    makeQr(st.code);
    const host = isHost();
    const n = st.set.n, cnt = st.players.length;
    $('#lb-count').textContent = cnt + ' / ' + n + '명';
    // 참가자
    const ul = $('#lb-players');
    ul.textContent = '';
    st.players.forEach((p) => {
      const li = el('li', p.on ? '' : 'off');
      const dot = el('span', 'dot'); dot.style.background = COLORS[p.c % 12];
      li.append(dot, el('span', 'nm', p.n));
      if (p.id === st.host) li.appendChild(el('span', 'tag host', '👑 방장'));
      if (p.id === S.pid) li.appendChild(el('span', 'tag me', '나'));
      if (!p.on) li.appendChild(el('span', 'tag off', '연결 끊김'));
      if (host && p.id !== S.pid) {
        const k = el('button', 'kick tap', '빼기');
        k.type = 'button';
        k.dataset.kick = p.id;
        k.setAttribute('aria-label', p.n + '님 빼기');
        li.appendChild(k);
      }
      ul.appendChild(li);
    });
    for (let i = cnt; i < n; i++) ul.appendChild(el('li', 'empty', '빈자리 · 기다리는 중'));
    // 설정
    $('#set-host').hidden = !host;
    $('#set-guest').hidden = host;
    $('#set-note').textContent = host ? '방장만 바꿀 수 있어요' : '방장이 정해요';
    const s = st.set;
    if (host) {
      $('#v-n').textContent = s.n;
      $('#v-w').textContent = s.w;
      document.querySelector('[data-step="n"][data-d="-1"]').disabled = s.n <= Math.max(2, cnt);
      document.querySelector('[data-step="n"][data-d="1"]').disabled = s.n >= st.max;
      document.querySelector('[data-step="w"][data-d="-1"]').disabled = s.w <= 1;
      document.querySelector('[data-step="w"][data-d="1"]').disabled = s.w >= s.n - 1;
      if (document.activeElement !== $('#in-wl')) $('#in-wl').value = s.wl;
      if (document.activeElement !== $('#in-ll')) $('#in-ll').value = s.ll;
      $('#sw-multi').setAttribute('aria-checked', String(!!s.multi));
      $('#pens-box').hidden = !s.multi;
      if (s.multi) renderPens(s, st.presets || []);
    } else {
      $('#set-sum').textContent = `${s.n}명 · 당첨 ${s.w}개 · 당첨 칸 「${s.multi ? '칸마다 다른 벌칙' : s.wl}」 · 꽝 칸 「${s.ll}」`;
      const sp = $('#set-sum-pens');
      sp.textContent = '';
      if (s.multi) s.pens.forEach((p, i) => sp.appendChild(el('li', '', `당첨 ${i + 1}: ${p}`)));
    }
    // 시작 버튼
    const bs = $('#btn-start'), bn = $('#btn-start-now');
    if (host) {
      bs.hidden = false;
      const full = cnt >= n;
      bs.classList.toggle('wait', !full);
      bs.textContent = full ? `게임 시작 (${cnt}명)` : `${cnt}/${n}명 모이는 중…`;
      bn.hidden = full || cnt < 2;
      bn.textContent = `지금 인원(${cnt}명)으로 시작`;
      $('#lb-help').textContent = full ? '모두 모였어요! 시작하면 3·2·1 뒤에 칸을 골라요' : cnt < 2 ? '방 코드·링크·QR로 친구를 불러 주세요' : '덜 모여도 지금 인원으로 시작할 수 있어요';
    } else {
      bs.hidden = true; bn.hidden = true;
      const h = playerById(st.host);
      $('#lb-help').textContent = `${who(h ? h.n : '방장')}이 시작하길 기다려요 (${cnt}/${n}명)`;
    }
  }
  function renderPens(s, presets) {
    const box = $('#pens');
    const inputs = box.querySelectorAll('input');
    if (inputs.length !== s.pens.length) {
      box.textContent = '';
      s.pens.forEach((p, i) => {
        const row = el('label', 'pen');
        row.appendChild(el('span', '', '당첨 ' + (i + 1)));
        const inp = el('input', 'inp');
        inp.maxLength = 12;
        inp.dataset.i = i;
        inp.setAttribute('aria-label', '당첨 ' + (i + 1) + ' 벌칙');
        row.appendChild(inp);
        box.appendChild(row);
      });
    }
    S.penSel = Math.min(S.penSel, s.pens.length - 1);
    box.querySelectorAll('input').forEach((inp, i) => {
      if (document.activeElement !== inp) inp.value = s.pens[i];
      inp.classList.toggle('sel', i === S.penSel);
    });
    const chips = $('#chips');
    if (chips.childElementCount !== presets.length) {
      chips.textContent = '';
      presets.forEach((p) => {
        const c = el('button', 'chip tap', p);
        c.type = 'button';
        c.dataset.chip = p;
        chips.appendChild(c);
      });
    }
  }
  function sendSet(extra) {
    const s = S.room.set;
    NET.send(Object.assign({ t: 'dkset', n: s.n, w: s.w }, extra || {}));
  }
  document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
    if (!S.room || !isHost()) return;
    SFX.tap();
    const s = S.room.set, d = Number(b.dataset.d);
    if (b.dataset.step === 'n') sendSet({ n: s.n + d, w: Math.min(s.w, s.n + d - 1) });
    else sendSet({ w: s.w + d });
  }));
  let txtT = 0;
  function textSend(key, inp) {
    clearTimeout(txtT);
    txtT = setTimeout(() => { if (S.room && isHost()) sendSet({ [key]: inp.value }); }, 500);
  }
  $('#in-wl').addEventListener('input', () => textSend('wl', $('#in-wl')));
  $('#in-ll').addEventListener('input', () => textSend('ll', $('#in-ll')));
  $('#in-wl').addEventListener('change', () => { clearTimeout(txtT); sendSet({ wl: $('#in-wl').value }); });
  $('#in-ll').addEventListener('change', () => { clearTimeout(txtT); sendSet({ ll: $('#in-ll').value }); });
  $('#sw-multi').addEventListener('click', () => { if (!S.room || !isHost()) return; SFX.tap(); sendSet({ multi: !S.room.set.multi }); });
  function pensNow() { return Array.from($('#pens').querySelectorAll('input')).map((i) => i.value); }
  $('#pens').addEventListener('focusin', (e) => {
    if (e.target.dataset.i == null) return;
    S.penSel = Number(e.target.dataset.i);
    $('#pens').querySelectorAll('input').forEach((x, i) => x.classList.toggle('sel', i === S.penSel));
  });
  $('#pens').addEventListener('input', () => { clearTimeout(txtT); txtT = setTimeout(() => sendSet({ pens: pensNow() }), 500); });
  $('#pens').addEventListener('change', () => { clearTimeout(txtT); sendSet({ pens: pensNow() }); });
  $('#chips').addEventListener('click', (e) => {
    const c = e.target.closest('[data-chip]');
    if (!c || !S.room) return;
    SFX.tap();
    const inputs = $('#pens').querySelectorAll('input');
    if (!inputs.length) return;
    const i = Math.min(S.penSel, inputs.length - 1);
    inputs[i].value = c.dataset.chip;
    sendSet({ pens: pensNow() });
    S.penSel = (i + 1) % inputs.length;
    inputs.forEach((x, j) => x.classList.toggle('sel', j === S.penSel));
  });
  $('#lb-players').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-kick]');
    if (!b) return;
    const p = playerById(b.dataset.kick);
    if (!p) return;
    if (await confirmBox(`${p.n}님을 뺄까요?`, '멈춘 분 때문에 시작을 못 할 때 써요', '빼기')) NET.send({ t: 'dkkick', pid: p.id });
  });
  $('#btn-start').addEventListener('click', () => {
    if (!S.room || !isHost()) return;
    if (S.room.players.length < S.room.set.n) {
      SFX.bad();
      toast(S.room.players.length >= 2 ? '아직 다 안 모였어요 · 아래 「지금 인원으로 시작」도 돼요' : '2명 이상 있어야 시작할 수 있어요');
      return;
    }
    SFX.go();
    NET.send({ t: 'dkstart', g: GAME });
  });
  $('#btn-start-now').addEventListener('click', async () => {
    if (!S.room || !isHost()) return;
    const cnt = S.room.players.length;
    const w = Math.min(S.room.set.w, cnt - 1);
    if (await confirmBox(`지금 ${cnt}명으로 시작할까요?`, `인원수는 ${cnt}명, 당첨은 ${w}개로 맞춰요`, '시작')) {
      SFX.go();
      NET.send({ t: 'dkstart', g: GAME, now: 1 });
    }
  });

  // ---------------------------------------------------------------- 게임
  function me() { return S.room ? S.room.players.find((p) => p.id === S.pid) : null; }
  function takenBy(col) { return S.room.players.find((p) => p.pk === col) || null; }

  async function tryPick(col) {
    const st = S.room;
    if (!st || st.phase !== 'pick') return;
    const m = me();
    if (!m) { toast('이번 판은 구경 중이에요'); return; }
    if (m.pk != null) { toast(`이미 ${m.pk + 1}번 칸을 골랐어요`); return; }
    if (!S.open) { toast('3·2·1 뒤에 열려요'); return; }
    if (S.pending >= 0) return;
    const t = takenBy(col);
    if (t) { SFX.bad(); toast(`${col + 1}번 칸은 ${who(t.n)}이 골랐어요`); return; }
    SFX.tap();
    S.confirmCol = col;
    const ok = await confirmBox(`${col + 1}번 칸으로 정할까요?`, '한 번 정하면 바꿀 수 없어요', '정하기');
    if (!ok || !S.room || S.room.phase !== 'pick') return;
    if (takenBy(col)) { lostRace(); return; }
    S.pending = col;
    ladder.setPending(col);
    NET.send({ t: 'dkpick', g: GAME, col, r: S.room.round });
    clearTimeout(S.pendT);
    S.pendT = setTimeout(() => { if (S.pending >= 0) { clearPending(); toast('응답이 늦어요 · 다시 눌러 주세요'); } }, 5000);
    renderPick(S.room);
  }
  function clearPending() { S.pending = -1; clearTimeout(S.pendT); ladder.setPending(-1); if (S.room) renderPick(S.room); }
  function lostRace() {
    clearPending();
    SFX.bad();
    SND.vibrate([30, 40, 30]);
    toast('방금 다른 분이 먼저 골랐어요');
  }
  $('#pick-grid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-col]');
    if (b) tryPick(Number(b.dataset.col));
  });
  $('#btn-rand').addEventListener('click', async () => {
    const m = me();
    if (!S.room || !m || m.pk != null) return;
    if (!S.open) { toast('3·2·1 뒤에 열려요'); return; }
    if (await confirmBox('묻지마로 정할까요?', '남은 칸 중 아무 데나 정해져요', '묻지마!')) {
      S.pending = 99;
      NET.send({ t: 'dkrand', g: GAME });
      clearTimeout(S.pendT);
      S.pendT = setTimeout(() => { if (S.pending >= 0) clearPending(); }, 5000);
    }
  });
  $('#btn-randall').addEventListener('click', async () => {
    if (!S.room || !isHost()) return;
    const rest = S.room.players.filter((p) => p.pk == null).length;
    if (!rest) return;
    if (await confirmBox(`아직 안 고른 ${rest}명을 모두 묻지마로 정할까요?`, '남은 칸에 무작위로 넣어요 · 되돌릴 수 없어요', '모두 정하기')) NET.send({ t: 'dkrandall', g: GAME });
  });

  function runCountdown(st) {
    S.cdRound = st.round;
    S.openAt = performance.now() + st.openIn;
    S.open = st.openIn <= 0;
    ladder.setOpen(S.open);
    clearInterval(S.cdTimer);
    const cd = $('#countdown');
    if (S.open) { cd.hidden = true; return; }
    let last = -1;
    cd.hidden = false;
    cd.classList.remove('go');
    const step = () => {
      const left = S.openAt - performance.now();
      if (left <= 0) {
        clearInterval(S.cdTimer);
        S.open = true;
        ladder.setOpen(true);
        cd.textContent = '';
        cd.classList.add('go');
        const sp = el('span', '', '고르세요!');
        cd.appendChild(sp);
        SFX.go();
        SND.vibrate(40);
        setTimeout(() => { cd.hidden = true; }, 700);
        if (S.room) renderPick(S.room);
        return;
      }
      const sec = Math.ceil(left / 1000);
      if (sec !== last) {
        last = sec;
        cd.textContent = '';
        cd.appendChild(el('span', '', String(sec)));
        SFX.count();
        SND.vibrate(15);
      }
    };
    step();
    S.cdTimer = setInterval(step, 50);
  }

  function renderPick(st) {
    const m = me();
    const host = isHost();
    const n = st.set.n;
    const picked = st.players.filter((p) => p.pk != null).length;
    const grid = $('#pick-grid');
    const mine = m && m.pk != null;
    grid.hidden = !!mine || st.phase !== 'pick';
    grid.classList.toggle('many', n > 8);
    $('#pick-mine').hidden = !mine || st.phase !== 'pick';
    if (!grid.hidden) {
      if (grid.childElementCount !== n) {
        grid.textContent = '';
        for (let i = 0; i < n; i++) {
          const b = el('button', 'pk tap');
          b.type = 'button';
          b.dataset.col = i;
          b.appendChild(el('span', 'num', String(i + 1)));
          b.appendChild(el('small', 'who', ''));
          grid.appendChild(b);
        }
      }
      grid.querySelectorAll('.pk').forEach((b, i) => {
        const t = takenBy(i);
        b.className = 'pk tap ' + (t ? 'taken' : 'free') + (S.open ? ' open' : '') + (S.pending === i ? ' pending' : '');
        b.style.background = t ? COLORS[t.c % 12] : '';
        // 12명(6열)은 칸이 좁아 이름만(몇 번째는 사다리 시작 칸에 보임) · 글자 14px 유지
        b.querySelector('.who').textContent = t ? (n > 8 ? t.n : `${t.n} · ${t.po}번째`) : S.pending === i ? (n > 8 ? '…' : '보내는 중') : '';
        b.disabled = !!t || !m || !S.open;
        b.setAttribute('aria-label', t ? `${i + 1}번 칸 · ${who(t.n)}이 ${t.po}번째로 골랐어요` : `${i + 1}번 칸 고르기`);
      });
    }
    if (mine) {
      const box = $('#pick-mine');
      box.textContent = '';
      const sw = el('span', 'sw'); sw.style.background = COLORS[m.c % 12];
      box.append(sw, el('span', '', `내 칸 ${m.pk + 1}번 (${m.po}번째${m.rnd ? ' · 묻지마' : ''})`), el('span', '', `· ${picked}/${n}명 골랐어요`));
    }
    const rand = $('#btn-rand');
    rand.hidden = !m || mine || st.phase !== 'pick';
    rand.disabled = !S.open;
    const ra = $('#btn-randall');
    ra.hidden = !(host && st.phase === 'pick' && S.open && picked < n);
    $('.g-btns').classList.toggle('two', !rand.hidden && !ra.hidden);
    // 안내
    const g = $('#g-status');
    g.textContent = '';
    if (st.phase === 'pick') {
      if (!S.open) g.append('곧 열려요! 시작 칸을 미리 봐 두세요');
      else if (!m) g.append(`구경 중이에요 · ${picked}/${n}명 골랐어요`);
      else if (!mine) { g.append(el('b', '', '시작 칸'), `을 골라 주세요 · ${picked}/${n}명 골랐어요`); }
      else g.append(`다른 분을 기다리는 중 · ${picked}/${n}명`);
      const off = st.players.filter((p) => p.pk == null && !p.on).map((p) => p.n);
      if (off.length && S.open) g.append(el('span', 'off-note', ` · 연결 끊김: ${off.join(', ')}${host ? ' (남은 사람 전부 묻지마로 정할 수 있어요)' : ''}`));
    }
  }

  function renderGame(st) {
    $('#tb-title').textContent = '사다리 ' + st.code;
    ladder.setData({ n: st.set.n, cols: st.cols || st.set.n, slots: st.slots || null, pages: st.lad, players: st.players, me: S.pid, round: st.round });
    const m = me();
    if (st.phase === 'pick') {
      if (S.revealKey !== null) {   // 다시하기: 공개 상태 정리
        S.revealKey = null; resetReveal();
        ladder.stopReveal(); ladder.hideBottom(); ladder.setPage(0, false);
        $('#sheet').hidden = true; $('#btn-show-result').hidden = true;
      }
      if (S.cdRound !== st.round) { runCountdown(st); ladder.setPage(0, false); S.lastPicks = 0; }
      // 내 선택 결과
      if (S.pending >= 0 && m && m.pk != null) {
        clearPending();
        SFX.lock();
        SND.vibrate([20, 30, 20]);
      } else if (S.pending >= 0 && S.pending !== 99) {
        const t = takenBy(S.pending);
        if (t && t.id !== S.pid) lostRace();
      }
      if (S.confirmCol >= 0 && takenBy(S.confirmCol)) { closeConfirm(false); lostRace(); }
      const picked = st.players.filter((p) => p.pk != null).length;
      if (picked > S.lastPicks && S.lastPicks > 0 && !(m && m.pk != null && S.lastPicks === picked - 1 && m.po === picked)) SFX.other();
      S.lastPicks = picked;
      $('#g-panel').hidden = false;
      SND.setScene('pick');
      renderPick(st);
    } else if (st.phase === 'reveal' && st.rv) {
      clearInterval(S.cdTimer); $('#countdown').hidden = true;
      if (!$('#confirm').hidden) closeConfirm(false);
      if (S.pending >= 0) clearPending();
      $('#g-panel').hidden = true;
      const key = String(st.round);
      const elMs = revealElapsed(st.rv);
      if (st.rv.skip && st.rv.res) { applySkip(st.rv, key); renderPageNav(ladder.page()); renderFastBtn(st); return; }
      if (st.rv.res) S.rv = st.rv;
      else if (S.revealKey !== key) S.rv = st.rv;
      else if (S.rv) { st.rv = Object.assign({}, st.rv, S.rv.res ? { bottom: S.rv.bottom, win: S.rv.win, res: S.rv.res } : {}); S.rv = st.rv; }
      if (S.revealKey !== key) {
        S.revealKey = key;
        resetReveal();
        $('#sheet').hidden = true; $('#btn-show-result').hidden = true;
        ladder.hideBottom();
        SND.setScene('reveal');   // 배경음은 1초 안팎으로 줄이고 두구두구로
        // 공개 시작: 두구두구(3초) → 구슬이 내려가는 동안 낮은 북소리 깔림(bed) → 넘김 whoosh → 도착 stop(bed 페이드아웃)
        if (elMs < 0) { SFX.drum(); SFX.roll(); SND.vibrate(30); }
        if (elMs < 2000) later(() => { if (S.revealKey === key && !S.ended) SFX.bed(); }, -elMs);
        ladder.startReveal(st.rv, elMs);
        const g = $('#g-status');
        if (!S.ended) {   // (도착 뒤 합류면 revealEnd 가 이미 결과 안내를 씀)
          g.textContent = '';
          g.append(el('b', '', '모두 골랐어요!'), ' 두구두구… 길을 따라 내려가요');
          if (elMs < 0) setTimeout(() => { if (S.revealKey === key && !S.ended) { g.textContent = ''; g.append('두구두구… 내 구슬을 따라가 보세요'); } }, -elMs);
        }
      } else {
        // 재접속·퐁 보정: 같은 공개의 경과 시간을 다시 맞춤
        if (!S.ended) ladder.startReveal(S.rv || st.rv, elMs);
        if (S.ended) renderSheet();
      }
      // 도착했는데 결과를 늦게 받음 → 이제 뒤집기 시작(지난 만큼 앞서서)
      if (S.ended && S.pendingEnd && st.rv && st.rv.res) beginFlip(st.rv);
      // 시트는 한 칸씩 뒤집기가 끝난 뒤에만(sheetDue) — 그 전에는 절대 열지 않음
      if (S.sheetDue && st.rv && st.rv.res && $('#sheet').hidden && $('#btn-show-result').hidden) openSheet();
    }
    renderPageNav(ladder.page());
    renderFastBtn(st);
  }

  // 구슬 도착(또는 도착 뒤 합류). 결과(res)는 서버가 도착 3초 전에 보내 줌 → 보통 바로 뒤집기 시작.
  // 결과가 아직 없으면 도착 시각만 기억(pendingEnd)했다가 결과가 오면 지난 만큼 앞서서 시작.
  const SHEET_AFTER_LAST = 700;   // 마지막 칸이 뒤집힌 뒤 결과 표까지
  const FLIP_VIS_MS = 180;        // 바닥 칸이 납작했다가 펴지는 시간(ladder.js 와 같음)
  function applySkip(rv, key) {
    // 방장이 건너뛰기: 예약된 뒤집기 타이머·소리를 모두 끊고 배너를 최종 결과로
    if (S.skipped && S.sheetDue && S.revealKey === key) return;
    clearFx();
    S.skipped = true;
    S.revealKey = key;
    S.ended = true;
    S.pendingEnd = 0;
    S.flipStarted = true;
    S.flipStartedAt = performance.now();
    S.arriveAt = performance.now();
    S.compressed = false;
    S.sheetDue = true;
    S.rv = rv;
    if (S.room) S.room.rv = Object.assign({}, S.room.rv || {}, rv);
    SFX.stop();
    try { ladder.stopReveal(); } catch (e) { /* 없음 */ }
    ladder.setPage(1, false);
    ladder.showBottom(rv.bottom, rv.win, true, 0, 1);
    setResultStatus(rv);   // onlyMine 아님 · '나머지 칸을 여는 중' 없음
    SND.setScene('result');
    SFX.cheer();
    if ($('#sheet').hidden) openSheet();
  }
  function curRv() { const st = S.room; return (st && st.rv && st.rv.res) ? st.rv : (S.rv || (st && st.rv)); }
  function arriveMs(rv) { return (rv && rv.arrive) || (rv ? 2 * rv.page + rv.turn : 0); }
  function revealEnd(skipped) {
    if (S.ended) return;
    S.ended = true;
    const rv = curRv();
    const late = skipped && rv ? Math.max(0, revealElapsed(rv) - arriveMs(rv)) : 0;
    S.arriveAt = performance.now() - late;
    S.arriveSkipped = !!skipped;
    if (late < 1000) SFX.stop();   // 도착 '탁' + 북소리 깔림 페이드아웃
    renderPageNav(1);
    if (!rv || !rv.res) {
      S.pendingEnd = S.arriveAt;
      const g = $('#g-status');
      g.textContent = '';
      setNeutralStatus(' 잠시만요');
      return;
    }
    beginFlip(rv);
  }
  function setNeutralStatus(sub) {
    const g = $('#g-status');
    g.textContent = '';
    g.dataset.spoil = '0';
    g.append(el('b', '', '결과 공개 중…'), sub || ' 칸을 한 칸씩 열어요');
  }
  function setResultStatus(rv, onlyMine) {
    const mineRes = rv.res.find((r) => r.id === S.pid);
    const g = $('#g-status');
    g.textContent = '';
    g.dataset.spoil = '1';
    if (onlyMine && mineRes) {   // 내 칸이 뒤집힌 뒤에만 호출
      g.append(mineRes.w ? el('b', '', `당첨! ${mineRes.l}`) : `${mineRes.l} · 살았다!`, ' · 나머지 칸을 여는 중…');
      return;
    }
    const winners = rv.res.filter((r) => r.w).map((r) => (playerById(r.id) || { n: '?' }).n);
    if (mineRes) g.append(mineRes.w ? el('b', '', `당첨! ${mineRes.l}`) : `${mineRes.l} · 살았다!`, ` · 당첨 ${winners.join(', ')}`);
    else g.append('결과 · 당첨 ', el('b', '', winners.join(', ')));
  }
  const COMPRESS_FLIP_MS = 1500;   // v3.1: 결과를 늦게 받거나 재접속해 연출을 놓쳤을 때 짧게 압축한 뒤집기
  function beginFlip(rv) {
    if (S.flipStarted) return;
    S.pendingEnd = 0;
    S.flipStarted = true;
    S.rv = rv;
    const st = S.room;
    if (st) st.rv = Object.assign({}, st.rv || {}, rv);
    const key = S.revealKey;
    const tot0 = rv.flip || ladder.flipTotal(rv.win, 1);
    const n = rv.win.length;
    let off = performance.now() - S.arriveAt;              // 도착 뒤 이미 지난 ms
    let scale = 1;
    // 이미 뒤집기가 끝났을 시각이면(늦은 결과·재접속) 시트를 바로 열지 않고 1.5초 안팎으로 다시 뒤집음
    if (off >= tot0 - 40) {
      scale = Math.min(1, COMPRESS_FLIP_MS / Math.max(400, tot0));
      off = 0;
      S.arriveAt = performance.now();
      S.compressed = true;
    } else {
      S.compressed = false;
    }
    S.flipStartedAt = performance.now();
    S.flipScale = scale;
    const tot = tot0 * scale;
    const lastAt = ladder.slotFlipAt(rv.win, n - 1, scale);
    const sheetAt = Math.max(tot + 80, lastAt + Math.max(280, SHEET_AFTER_LAST * scale));
    const mineRes = rv.res.find((r) => r.id === S.pid);
    ladder.showBottom(rv.bottom, rv.win, false, off, scale);
    setNeutralStatus(S.compressed ? ' 짧게 다시 보여 드려요' : ' 칸을 한 칸씩 열어요');
    const fired = new Array(n).fill(false);
    let firstWin = true;
    function fireCell(i, isFirstWin) {
      if (S.revealKey !== key || S.skipped) return;
      SFX.flip();
      const mine = mineRes && mineRes.e === i;
      if (rv.win[i]) {
        const p = ladder.cellCenter(1, i);
        burst(p.x, p.y, mine ? ['#ff8a3d', '#ffd43b', '#fff', '#ff6b6b'] : ['#ff8a3d', '#ffd43b', '#fff'], mine ? 90 : 36, mine ? 1.4 : 0.9);
        SFX.alarm();
      }
      later(() => {
        if (S.revealKey !== key || S.skipped) return;
        if (mine) {
          setResultStatus(rv, true);
          if (mineRes.w) { flash(true); SND.vibrate([200, 80, 200, 80, 400]); }
          else { flash(false); SND.vibrate(60); SFX.fanfare(); }
        } else if (!mineRes && isFirstWin) {
          flash(true); SND.vibrate([80, 60, 80]);
        }
      }, FLIP_VIS_MS);
    }
    function openFlipSheet() {
      if (S.revealKey !== key || S.sheetDue) return;
      S.sheetDue = true;
      if (S.skipped) return;
      setResultStatus(rv);
      if (S.room && S.room.phase === 'reveal') {
        SND.setScene('result');
        SFX.cheer();
        if ($('#sheet').hidden && $('#btn-show-result').hidden) openSheet();
      }
    }
    function flipNow() {
      if (S.compressed) return performance.now() - S.flipStartedAt;
      return revealElapsed(rv) - arriveMs(rv);
    }
    // 중간 합류: 이미 열린 칸은 표시만, 내 칸이 이미 180ms 지났으면 배너만 맞춤
    const nowV = flipNow();
    for (let i = 0; i < n; i++) {
      const at = ladder.slotFlipAt(rv.win, i, scale);
      if (nowV >= at + FLIP_VIS_MS + 40) {
        fired[i] = true;
        if (rv.win[i] && firstWin) firstWin = false;
        if (mineRes && mineRes.e === i) setResultStatus(rv, true);
      } else if (nowV >= at + 40) {
        fired[i] = true;
        if (rv.win[i] && firstWin) firstWin = false;
        if (mineRes && mineRes.e === i) later(() => { if (!S.skipped && S.revealKey === key) { setResultStatus(rv, true); } }, Math.max(0, at + FLIP_VIS_MS - nowV));
      }
    }
    function tickFlip() {
      S.flipRaf = 0;
      if (S.revealKey !== key || S.skipped || S.sheetDue) return;
      const v = flipNow();
      for (let i = 0; i < n; i++) {
        const at = ladder.slotFlipAt(rv.win, i, scale);
        if (fired[i] || v < at) continue;
        const isFirstWin = rv.win[i] && firstWin;
        if (rv.win[i]) firstWin = false;
        fired[i] = true;
        fireCell(i, isFirstWin);
      }
      if (v >= sheetAt) { openFlipSheet(); return; }
      S.flipRaf = requestAnimationFrame(tickFlip);
    }
    S.flipRaf = requestAnimationFrame(tickFlip);
  }

  function renderSheet() {
    const st = S.room;
    const rv = (st && st.rv && st.rv.res) ? st.rv : S.rv;
    if (!st || !rv || !rv.res) return;
    const mineRes = rv.res.find((r) => r.id === S.pid);
    const my = $('#my-result');
    my.textContent = '';
    my.className = 'my-result' + (mineRes && mineRes.w ? ' win' : '');
    if (mineRes) {
      my.append(el('span', 'small', mineRes.w ? '🍺 당첨이에요!' : '🎉 살았다!'), el('span', 'big disp', mineRes.l), el('span', 'small', `${mineRes.s + 1}번 칸에서 출발했어요`));
    } else {
      my.append(el('span', 'small', '이번 판은 구경했어요'), el('span', 'big disp', '결과'));
    }
    const body = $('#res-body');
    body.textContent = '';
    const rows = rv.res.slice().sort((a, b) => (b.w - a.w) || (a.s - b.s));
    rows.forEach((r) => {
      const p = playerById(r.id) || { n: '?', c: 0 };
      const tr = el('tr', (r.w ? 'win' : '') + (r.id === S.pid ? ' me' : ''));
      const td1 = el('td');
      const sw = el('span', 'sw'); sw.style.background = COLORS[p.c % 12];
      td1.append(sw, p.n);
      tr.append(td1, el('td', '', String(r.s + 1)), el('td', '', r.l));
      body.appendChild(tr);
    });
    const host = isHost();
    // 다시하기·섞기·대기실은 서버 연출 끝(rv.dur) 뒤에만 — 그 전이면 남은 시간 뒤 다시 그림
    const left = st.rv && st.rv.dur ? st.rv.dur - revealElapsed(st.rv) : 0;
    const canNext = !!(st.rv && st.rv.res && S.sheetDue && left <= 0);
    clearTimeout(S.nextT);
    if (S.sheetDue && left > 0) S.nextT = setTimeout(() => { if (!$('#sheet').hidden) renderSheet(); }, left + 30);
    $('#sheet-host').hidden = !host;
    $('#sheet-wait').hidden = host;
    if (host) {
      $('#btn-again').disabled = !canNext;
      $('#btn-shuffle').disabled = !canNext;
      $('#btn-lobby').disabled = !canNext;
    }
    renderFastBtn(st);
    const h = playerById(st.host);
    $('#sheet-wait').textContent = `${who(h ? h.n : '방장')}이 다음 판을 고르고 있어요…`;
  }
  function openSheet() {
    renderSheet();
    $('#sheet').hidden = false;
    $('#btn-show-result').hidden = true;
    setTimeout(() => { const b = isHost() ? $('#btn-again') : $('#btn-close-sheet'); try { b.focus({ preventScroll: true }); } catch (e) { /* 무시 */ } }, 50);
  }
  $('#btn-close-sheet').addEventListener('click', () => { $('#sheet').hidden = true; $('#btn-show-result').hidden = false; });
  $('#btn-show-result').addEventListener('click', openSheet);
  $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') { $('#sheet').hidden = true; $('#btn-show-result').hidden = false; } });
  let hostBusy = 0;
  function hostAct(t) {
    if (!isHost() || Date.now() - hostBusy < 800) return;
    if (!S.sheetDue || !S.room || S.room.phase !== 'reveal') return;   // 결과가 나온 뒤에만(대기실로 포함)
    hostBusy = Date.now();
    SFX.go();
    NET.send({ t, g: GAME });
  }
  $('#btn-again').addEventListener('click', () => hostAct('dkagain'));
  $('#btn-shuffle').addEventListener('click', () => hostAct('dkshuffle'));
  $('#btn-lobby').addEventListener('click', () => hostAct('dklobby'));

  // ---------------------------------------------------------------- 서버 메시지
  NET.on('pong', () => {
    // 배속 시계는 서버 벽시계 오프셋으로 매 프레임 계산. pong 으로 사다리를 다시 시작하지 않음.
  });
  document.addEventListener('visibilitychange', () => {
    const st = S.room;
    if (document.visibilityState === 'visible' && st && st.phase === 'reveal' && st.rv && !S.ended) {
      ladder.startReveal(S.rv || st.rv, revealElapsed(st.rv));
    }
  });
  NET.on('dkjoined', (m) => {
    S.pid = m.pid;
    S.rejoining = false;
    if (!m.re) toast(m.code + '번 방에 들어왔어요', 1500);
    try { history.replaceState(null, '', location.pathname + '?room=' + m.code); } catch (e) { /* 무시 */ }
  });
  NET.on('dkstate', (st) => {
    S.room = st;
    S.spec = !st.players.some((p) => p.id === S.pid);
    if (st.notice) toast(st.notice);
    if (st.phase === 'lobby') {
      if (S.revealKey !== null || S.cdRound !== -1) {
        S.revealKey = null; resetReveal(); S.cdRound = -1;
        ladder.stopReveal(); ladder.hideBottom();
        clearInterval(S.cdTimer); $('#countdown').hidden = true;
      }
      show('#s-lobby');
      renderLobby(st);
    } else {
      show('#s-game');
      renderGame(st);
    }
  });
  function toHome(msg) {
    S.pid = null; S.room = null; S.revealKey = null; S.cdRound = -1; resetReveal();
    ladder.stopReveal();
    clearInterval(S.cdTimer); $('#countdown').hidden = true;
    $('#tb-title').textContent = '술게임관';
    show('#s-home');
    if (msg) toast(msg, 3000);
  }
  NET.on('dkerr', (m) => {
    if (m.code === 'taken') { lostRace(); return; }
    if (m.code === 'no_seat') { toHome(S.rejoining || S.pid ? m.msg : ''); S.rejoining = false; return; }
    if (m.code === 'moved') { NET.stop(); toHome('다른 화면에서 같은 자리로 들어왔어요 · 이 화면은 멈췄어요'); return; }
    if (m.code === 'already' || m.code === 'bad_phase' || m.code === 'not_open' || m.code === 'stale') clearPending();
    if (m.msg) { toast(m.msg); if (m.code !== 'started') SFX.bad(); }
  });
  NET.on('dkkicked', (m) => toHome(m.msg || '방에서 나왔어요'));
  NET.on('dkleft', () => toHome(''));
  NET.on('_open', () => { if (!NET.seat() && S.pid) toHome('자리가 정리됐어요. 다시 들어와 주세요'); });

  $('#btn-leave').addEventListener('click', async () => {
    if (await confirmBox('방에서 나갈까요?', '나가면 이 방 자리가 없어져요', '나가기')) {
      NET.send({ t: 'dkleave' });
      NET.forget();
      try { history.replaceState(null, '', location.pathname); } catch (e) { /* 무시 */ }
      toHome('');
    }
  });

  function askFast() {
    const st = S.room;
    if (!isHost()) { toast('방장만 빠르게 볼 수 있어요', 1600); return; }
    if (!st || !st.canFast) { toast('공개가 시작된 뒤에 빠르게 볼 수 있어요', 1600); return; }
    if (st.rv && st.rv.skip) { toast('이미 결과로 건너뛰었어요', 1200); return; }
    if (st.rv && (st.rv.rate || 1) >= 2) { toast('이미 빠르게 보기예요', 1200); return; }
    if (Date.now() - hostBusy < 400) return;
    hostBusy = Date.now();
    SFX.tap();
    NET.send({ t: 'dkfast', g: GAME });
  }
  function askSkip() {
    const st = S.room;
    if (!isHost()) { toast('방장만 건너뛸 수 있어요', 1600); return; }
    if (!st || st.phase !== 'reveal' || S.sheetDue || (st.rv && st.rv.skip) || S.skipped) return;
    if (Date.now() - (S.skipBusy || 0) < 400) return;
    S.skipBusy = Date.now();
    SFX.tap();
    NET.send({ t: 'dkskip', g: GAME });
  }
  function renderFastBtn(st) {
    st = st || S.room;
    const host = isHost();
    const br = $('#btn-fast-reveal');
    const bk = $('#btn-skip');
    const bs = $('#btn-fast');
    const on = !!(st && ((st.rv && st.rv.rate >= 2) || st.fast));
    const skipped = !!(st && st.rv && st.rv.skip);
    const live = !!(st && st.phase === 'reveal' && host && !S.sheetDue && !skipped);
    const box = $('#host-reveal-btns');
    if (box) box.hidden = !live;
    if (br) {
      br.hidden = !live;
      br.setAttribute('aria-pressed', String(on));
      br.textContent = on ? '빠르게 켜짐' : '빠르게 ▶▶';
    }
    if (bk) bk.hidden = !live;
    if (bs) {
      bs.hidden = !(st && host && st.canFast);
      bs.disabled = on;
      bs.textContent = on ? '다음 판도 빠르게' : '다음 판 빠르게 ▶▶';
    }
  }
  if ($('#btn-fast')) $('#btn-fast').addEventListener('click', (e) => { e.stopPropagation(); askFast(); });
  if ($('#btn-fast-reveal')) $('#btn-fast-reveal').addEventListener('click', (e) => { e.stopPropagation(); askFast(); });
  if ($('#btn-skip')) $('#btn-skip').addEventListener('click', (e) => { e.stopPropagation(); askSkip(); });

  // 점검용(qa/reveal_latency.js · tools/drink_browser_check.js): 읽기만
  window.DrinkDebug = {
    shown: () => ladder.shownCount(),
    banner: () => (($('#g-status') && $('#g-status').textContent) || '').replace(/\s+/g, ' ').trim(),
    spoil: () => $('#g-status') && $('#g-status').dataset.spoil === '1',
    state: () => {
      const rv = S.room && S.room.rv;
      return { ended: S.ended, pendingEnd: !!S.pendingEnd, flipStarted: S.flipStarted, flipStartedAt: S.flipStartedAt || 0, sheetDue: S.sheetDue, arriveAt: S.arriveAt,
        compressed: !!S.compressed, flipScale: S.flipScale || 1,
        phase: S.room && S.room.phase, round: S.room && S.room.round, hasRes: !!(rv && rv.res), flip: rv ? rv.flip : 0, arrive: rv ? rv.arrive : 0,
        rate: rv ? (rv.rate || 1) : 1, skip: !!(rv && rv.skip), skipped: !!S.skipped,
        canFast: !!(S.room && S.room.canFast), elapsed: rv ? revealElapsed(rv) : 0,
        rateFromEl: rv ? rv.rateFromEl : null, rateFrom: rv ? rv.rateFrom : null,
        mine: rv && rv.res ? (rv.res.find((r) => r.id === S.pid) || null) : null, win: rv && rv.win ? rv.win : null,
        bottom: rv && rv.bottom ? rv.bottom : null,
        names: (S.room && S.room.players) ? S.room.players.map((p) => ({ id: p.id, n: p.n, pk: p.pk })) : [],
        banner: (($('#g-status') && $('#g-status').textContent) || '').replace(/\s+/g, ' ').trim(), spoil: $('#g-status') && $('#g-status').dataset.spoil === '1' };
    },
  };

  // 시작
  const had = NET.load(urlRoom);
  if (had) {
    S.rejoining = true;
    $('#join-room-box').hidden = false;
    $('#join-room-msg').textContent = had.code + '번 방으로 다시 들어가는 중…';
  }
  show('#s-home');
  NET.connect();
})();

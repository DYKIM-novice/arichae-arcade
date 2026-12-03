/* 아리채 오락실 · 술게임관 사다리 그리기·애니메이션 (canvas 하나)
   - 페이지 2장: 1페이지 맨 위 = 시작 칸(번호·고른 사람), 2페이지 맨 아래 = 결과 칸('?'로 가림 → 공개)
   - 연습선 끔: 좌우로 쓸어 페이지 넘김 · 켬: 손가락으로 길 그리기(내 화면에만, 서버로 안 보냄)
   - v2: 가로줄은 서버가 정한 불규칙 높이 lad[p] = [{i, y}] (y 0=페이지 위, 1=아래) 그대로 그림 — 격자 없음
   - 공개: 모든 구슬이 같은 시간에 페이지를 내려감(천천히 → 점점 빨라짐 → 마지막에 뚝) · 길이에 맞춰 각자 속도
     1페이지 끝 → '2페이지로!' 넘김 → 2페이지. 경과 시간(el)만큼 건너뛰어 합류 가능.
   - v3: 도착 뒤 바닥 칸을 한 칸씩 뒤집음(칸 300ms · 당첨 720ms 멈춤 · +80, 서버 flip_total_ms 와 같은 공식)
     showBottom(…, offsetMs) 로 늦게 받은 만큼 앞서 시작 · shownCount() 는 점검용
   - 화면 흔들림(translate)은 쓰지 않아요 */
(function () {
  'use strict';
  const COLORS = ['#ff6b6b', '#ffa94d', '#ffe066', '#8ce99a', '#20c997', '#4dabf7', '#91a7ff', '#da77f2', '#f783ac', '#e9ecef', '#d8a878', '#66d9e8'];
  const FONT = '"Jua", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
  const FLIP_SLOT = 300, FLIP_WIN = 720, FLIP_PAD = 80;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (x) => x * x * (3 - 2 * x);
  const e1 = (x) => Math.pow(clamp(x, 0, 1), 1.7);                 // 1페이지: 천천히 시작해 빨라짐
  const e2 = (x) => { x = clamp(x, 0, 1); return 1 - Math.pow(1 - x, 2); };   // 2페이지: 1페이지 끝 속도를 이어 받아 마지막에 뚝

  function create(wrap, hooks) {
    hooks = hooks || {};
    const cv = document.createElement('canvas');
    cv.className = 'lad-cv';
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', '사다리');
    wrap.appendChild(cv);
    const g = cv.getContext('2d');
    let W = 300, H = 400, dpr = 1;
    let D = null;              // {n, pages, players, me, round}
    let paths = null;          // pid → 경로(줄마다)
    let page = 0, pv = 0, pvAnim = null;
    let practice = false;
    const strokes = [[], []];
    let bottom = null, win = null, showBottom = false, flipAt = 0;
    let pending = -1, openNow = false;
    let rv = null;             // 공개 진행 {start, data, ended, lastSeg, turnShown}
    let raf = 0, dirty = true;
    let drag = null;

    // ---------------- 기하
    function geo(p) {
      const big = D && D.n > 9;
      const head = p === 0 ? clamp(Math.round(H * 0.15), big ? 64 : 58, 78) : 20;
      const foot = p === 1 ? clamp(Math.round(H * 0.12), 50, 64) : 20;
      const top = head + 6, bot = H - foot - 6;
      return { head, foot, top, bot, bodyH: bot - top };
    }
    const colN = () => (D && D.cols) || D.n;
    const slotsOf = () => (D && D.slots && D.slots.length) ? D.slots : [...Array(D.n).keys()];
    const colX = (i) => W * (i + 0.5) / colN();
    const yPx = (G, y) => G.top + y * G.bodyH;
    const sorted = (rungs) => rungs.slice().sort((a, b) => a.y - b.y);

    function buildPaths() {
      paths = {};
      if (!D) return;
      D.sorted = D.pages.map(sorted);
      for (const pl of D.players) {
        if (pl.pk == null) continue;
        paths[pl.id] = trace(pl.pk);
      }
    }
    // 길: 페이지마다 꺾은선(열 번호·정규화 높이) + 가중 길이(가로는 0.55/n 로 짧게 쳐서 세로 흐름이 보이게)
    function trace(start) {
      const HX = 0.55 / colN();
      let c = slotsOf()[start];
      const pages = D.sorted.map((rungs) => {
        const pts = [{ c, y: 0 }];
        const cross = [];
        for (const r of rungs) {
          let c1 = c;
          if (r.i === c) c1 = c + 1; else if (r.i === c - 1) c1 = c - 1; else continue;
          pts.push({ c, y: r.y });
          pts.push({ c: c1, y: r.y, h: 1 });
          c = c1;
        }
        pts.push({ c, y: 1 });
        const cum = [0];
        for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + (pts[k].h ? HX : pts[k].y - pts[k - 1].y));
        const L = cum[cum.length - 1];
        for (let k = 1; k < pts.length; k++) if (pts[k].h) cross.push(cum[k - 1] / L);
        return { pts, cum, L, cross };
      });
      return { pages, end: slotsOf().indexOf(c), start };
    }
    // s: 0~1 (그 페이지 안 진행) → 화면 좌표
    function posAt(path, p, s) {
      const P = path.pages[p], G = geo(p);
      const d = clamp(s, 0, 1) * P.L;
      let k = 1;
      while (k < P.pts.length - 1 && P.cum[k] < d) k++;
      const a = P.pts[k - 1], b = P.pts[k];
      const seg = P.cum[k] - P.cum[k - 1];
      let f = seg > 0 ? clamp((d - P.cum[k - 1]) / seg, 0, 1) : 1;
      if (b.h) f = smooth(f);
      const ca = a.c + (b.c - a.c) * f, y = a.y + (b.y - a.y) * f;
      return { x: W * (ca + 0.5) / colN(), y: yPx(G, y), k };
    }

    // ---------------- 그리기
    function size() {
      const r = wrap.getBoundingClientRect();
      dpr = Math.min(2.5, window.devicePixelRatio || 1);
      W = Math.max(200, Math.floor(r.width));
      H = Math.max(200, Math.floor(r.height));
      cv.width = Math.floor(W * dpr);
      cv.height = Math.floor(H * dpr);
      cv.style.width = W + 'px';
      cv.style.height = H + 'px';
      dirty = true;
      loop();
    }
    // 큰 글씨부터: 한 줄에 들어가면 한 줄, 아니면 같은 크기로 maxLines 줄까지 접기 → 안 되면 한 단계 작게
    function fitText(txt, maxW, maxLines, big, small) {
      small = Math.max(8, small || 8);
      const chars = Array.from(txt);
      for (let fs = big; fs >= small; fs--) {
        g.font = `${fs}px ${FONT}`;
        if (g.measureText(txt).width <= maxW) return { lines: [txt], fs };
        const lines = [];
        let cur = '';
        for (const ch of chars) {
          if (g.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch; } else cur += ch;
        }
        if (cur) lines.push(cur);
        if (lines.length <= maxLines) {
          // 고르게 나누기('손님하/나' → '손님/하나')
          const per = Math.ceil(chars.length / lines.length);
          const even = [];
          for (let k = 0; k < chars.length; k += per) even.push(chars.slice(k, k + per).join(''));
          if (even.length === lines.length && even.every((ln) => g.measureText(ln).width <= maxW)) return { lines: even, fs };
          return { lines, fs };
        }
      }
      g.font = `${small}px ${FONT}`;
      let cut = '';
      for (const ch of chars) { if (g.measureText(cut + ch + '…').width > maxW) break; cut += ch; }
      return { lines: [cut + '…'], fs: small };
    }
    function rr(x, y, w, h, r) {
      g.beginPath();
      g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    }


    // 바닥 칸 한 칸씩 뒤집기(v3): 칸마다 300ms, 당첨 칸은 720ms 멈춤, +80 — 서버 drink.py flip_total_ms 와 같은 공식
    function slotFlipW(wv, i) {
      let t = 0;
      for (let k = 0; k < i; k++) t += (wv && wv[k] ? FLIP_WIN : FLIP_SLOT);
      return t;
    }
    function flipTotalW(wv, n) { return slotFlipW(wv, n) + FLIP_PAD; }
    function slotFlip(i) { return slotFlipW(win, i); }
    function flipTotal() { return D ? flipTotalW(win, D.n) : 0; }
    function shownCount() {
      if (!showBottom || !bottom || !D) return 0;
      const t = performance.now();
      let c = 0;
      for (let i = 0; i < D.n; i++) if (t >= flipAt + slotFlip(i)) c++;
      return c;
    }

    function drawPage(p, ox) {
      if (!D) return;
      const G = geo(p);
      const n = D.n, cn = colN();
      const cw = W / n;
      g.save();
      g.translate(ox, 0);
      // 바탕
      g.fillStyle = '#1b1724';
      g.fillRect(0, 0, W, H);
      // 세로줄
      g.lineCap = 'round';
      g.strokeStyle = '#6d6380';
      g.lineWidth = n > 9 ? 2.5 : 3;
      for (let i = 0; i < cn; i++) {
        g.beginPath(); g.moveTo(colX(i), p === 0 ? G.head : 0); g.lineTo(colX(i), p === 1 ? H - G.foot : H); g.stroke();
      }
      // 가로줄
      g.strokeStyle = '#a99cbc';
      for (const r of D.pages[p]) {
        const y = yPx(G, r.y);
        g.beginPath(); g.moveTo(colX(r.i), y); g.lineTo(colX(r.i + 1), y); g.stroke();
      }
      // 공개 뒤: 모든 사람 길(흐리게) · 내 길 진하게
      if (rv && rv.ended) {
        for (const pl of D.players) {
          const path = paths[pl.id];
          if (!path) continue;
          drawTrail(path, p, 0, 1, COLORS[pl.c % 12], pl.id === D.me ? 0.95 : 0.5, pl.id === D.me ? 5 : 4);
        }
      }
      // 연습선
      g.strokeStyle = 'rgba(255, 224, 102, .85)';
      g.lineWidth = 4;
      g.lineJoin = 'round';
      for (const st of strokes[p]) {
        if (st.length < 2) continue;
        g.beginPath();
        g.moveTo(st[0][0] * W, st[0][1] * H);
        for (let i = 1; i < st.length; i++) g.lineTo(st[i][0] * W, st[i][1] * H);
        g.stroke();
      }
      if (p === 0) drawStartCells(G, cw);
      else drawContinue(G, true);
      if (p === 0) drawContinue(G, false);
      else drawBottomCells(G, cw);
      g.restore();
    }
    function drawContinue(G, top) {
      // 페이지 경계 표시: ▼ 이 줄은 다음(또는 이전) 페이지로 이어져요
      g.fillStyle = 'rgba(241,236,228,.45)';
      g.font = `11px ${FONT}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const y = top ? 11 : H - 11;
      for (let i = 0; i < colN(); i++) {
        g.beginPath();
        const x = colX(i);
        g.moveTo(x - 4, y - 3); g.lineTo(x + 4, y - 3); g.lineTo(x, y + 4); g.closePath(); g.fill();
      }
    }
    function playerAt(col) { return D.players.find((pl) => pl.pk === col) || null; }
    function drawStartCells(G, cw) {
      const pad = D.n > 9 ? 1.5 : 3;
      const sl = slotsOf();
      const cn = colN();
      const sw = W / cn;
      for (let i = 0; i < D.n; i++) {
        const mid = colX(sl[i]);
        const w = Math.min(cw, sw) - pad * 2, x = mid - w / 2, y = 4, h = G.head - 6;
        const pl = playerAt(i);
        const mine = pl && pl.id === D.me;
        rr(x, y, w, h, 8);
        if (pl) {
          g.fillStyle = COLORS[pl.c % 12];
          g.fill();
          if (mine) { g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke(); }
        } else {
          g.fillStyle = openNow ? '#2f2840' : '#241f30';
          g.fill();
          g.lineWidth = i === pending ? 3 : 1.5;
          g.strokeStyle = i === pending ? '#ffb347' : openNow ? '#8d7fae' : '#4a4160';
          g.stroke();
        }
        const ink = pl ? '#1a1520' : '#f1ece4';
        const big = D.n > 9;
        g.fillStyle = ink;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = `${big ? 12 : D.n > 6 ? 15 : 17}px ${FONT}`;
        g.fillText(String(i + 1), x + w / 2, y + (big ? 8 : 11));
        if (pl) {
          // 닉네임은 2줄까지 접어 씀(12열에서도 8자 한글이 보이게) · 그래도 안 되면 3줄
          const nameTop = y + (big ? 16 : 22), nameBot = y + h - (big ? 10 : 14);
          // 12명: 10px 이상 2줄을 먼저 · 안 되면 9px 3줄(하한 9px) · 그래도 길면 말줄임(탭하면 크게 보임)
          let t = fitText(pl.n, w - 2, 2, big ? 12 : 15, big ? 10 : 9);
          if (t.lines[t.lines.length - 1].endsWith('…')) t = fitText(pl.n, w - 2, 3, 9, 9);
          g.font = `${t.fs}px ${FONT}`;
          const lh = t.fs + 1;
          const cy = (nameTop + nameBot) / 2;
          t.lines.forEach((ln, j) => g.fillText(ln, x + w / 2, cy + (j - (t.lines.length - 1) / 2) * lh));
          g.font = `${big ? 9 : 11}px ${FONT}`;
          g.fillText((pl.rnd ? '🎲' : '') + pl.po + (big ? '' : '번째'), x + w / 2, y + h - (big ? 5 : 7));
        } else {
          g.font = `${D.n > 9 ? 11 : 13}px ${FONT}`;
          g.fillStyle = 'rgba(241,236,228,.55)';
          g.fillText(i === pending ? '…' : openNow ? '빈칸' : '', x + w / 2, y + h / 2 + 8);
        }
      }
    }
    function drawBottomCells(G, cw) {
      const pad = D.n > 9 ? 1.5 : 3;
      const now = performance.now();
      for (let i = 0; i < D.n; i++) {
        const sl = slotsOf();
        const mid = colX(sl[i]);
        const sw = W / colN();
        const w = Math.min(cw, sw) - pad * 2, x = mid - w / 2, h = G.foot - 6, y = H - h - 4;
        const shown = showBottom && bottom && now >= flipAt + slotFlip(i);
        const isWin = shown && win && win[i];
        // 뒤집히는 순간: 세로로 납작했다가 펴짐(카드 뒤집기) · 당첨 칸은 하얗게 번쩍했다가 주황 (화면 흔들림 없음)
        const age = shown ? now - (flipAt + slotFlip(i)) : 1e9;
        g.save();
        if (age < 180) {
          const k = 0.15 + 0.85 * (age / 180);
          g.translate(0, (y + h / 2) * (1 - k));
          g.scale(1, k);
        }
        rr(x, y, w, h, 8);
        g.fillStyle = shown ? (isWin ? '#ff8a3d' : '#2e3a33') : '#2a2436';
        g.fill();
        g.lineWidth = isWin ? 3 : 1.5;
        g.strokeStyle = isWin ? '#ffd8a8' : '#4a4160';
        g.stroke();
        g.textAlign = 'center'; g.textBaseline = 'middle';
        if (!shown) {
          g.fillStyle = '#b8aecb';
          g.font = `${D.n > 9 ? 18 : 22}px ${FONT}`;
          g.fillText('?', x + w / 2, y + h / 2 + 1);
        } else {
          g.fillStyle = isWin ? '#2a1400' : '#cfe8d6';
          const t = fitText(bottom[i], w - 4, 3, D.n > 9 ? 12 : 16, 9);
          g.font = `${t.fs}px ${FONT}`;
          const lh = t.fs + 1;
          t.lines.forEach((ln, j) => g.fillText(ln, x + w / 2, y + h / 2 + (j - (t.lines.length - 1) / 2) * lh));
          if (isWin && age < FLIP_WIN) {
            g.globalAlpha = 0.85 * (1 - age / FLIP_WIN);
            rr(x - 3, y - 3, w + 6, h + 6, 10);
            g.fillStyle = '#fff';
            g.fill();
            g.globalAlpha = 1;
          }
        }
        g.restore();
      }
    }
    function drawTrail(path, p, s0, s1, color, alpha, width) {
      if (s1 <= s0) return;
      const P = path.pages[p];
      g.save();
      g.globalAlpha = alpha;
      g.strokeStyle = color;
      g.lineWidth = width;
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      const q0 = posAt(path, p, s0);
      g.moveTo(q0.x, q0.y);
      const d0 = s0 * P.L, d1 = s1 * P.L;
      for (let k = 1; k < P.pts.length - 1; k++) {
        if (P.cum[k] <= d0) continue;
        if (P.cum[k] >= d1) break;
        const q = posAt(path, p, P.cum[k] / P.L);
        g.lineTo(q.x, q.y);
      }
      const q1 = posAt(path, p, s1);
      g.lineTo(q1.x, q1.y);
      g.stroke();
      g.restore();
    }
    function drawMarbles(sp, pageNow, ox) {
      g.save();
      g.translate(ox, 0);
      const t = performance.now();
      const list = D.players.filter((pl) => paths[pl.id]).sort((a, b) => (a.id === D.me) - (b.id === D.me));
      for (const pl of list) {
        const path = paths[pl.id];
        const q = posAt(path, pageNow, sp);
        const mine = pl.id === D.me;
        const col = COLORS[pl.c % 12];
        drawTrail(path, pageNow, mine ? 0 : Math.max(0, sp - 0.28), sp, col, mine ? 0.85 : 0.65, mine ? 6 : 4.5);
        const r = mine ? 11 + Math.sin(t / 120) * 1.5 : 8;
        if (mine) {
          g.shadowColor = col; g.shadowBlur = 18;
        }
        g.beginPath(); g.arc(q.x, q.y, r, 0, Math.PI * 2);
        g.fillStyle = col; g.fill();
        g.shadowBlur = 0;
        g.lineWidth = mine ? 3 : 1.5;
        g.strokeStyle = mine ? '#fff' : 'rgba(0,0,0,.5)';
        g.stroke();
        if (mine) {
          g.fillStyle = '#fff';
          g.font = `12px ${FONT}`;
          g.textAlign = 'center'; g.textBaseline = 'bottom';
          g.fillText('나', q.x, q.y - r - 3);
        }
      }
      g.restore();
    }

    // ---------------- 공개 진행
    // 경과 ms → {page, sp(그 페이지 안 진행 0~1), pv, stage, v(속도)}
    function revealU(s) {
      const P = rv.data.page, T = rv.data.turn;
      if (s < 0) return { sp: 0, page: 0, pv: 0, stage: 'lead' };
      if (s < P) return { sp: e1(s / P), page: 0, pv: 0, stage: 'p1', v: e1((s + 16) / P) - e1(s / P) };
      if (s < P + T) return { sp: 1, page: 0, pv: smooth((s - P) / T), stage: 'turn' };
      if (s < 2 * P + T) {
        const x = (s - P - T) / P;
        return { sp: e2(x), page: 1, pv: 1, stage: 'p2', v: e2(x + 16 / P) - e2(x) };
      }
      return { sp: 1, page: 1, pv: 1, stage: 'end' };
    }

    function frame() {
      raf = 0;
      let again = false;
      const tnow = performance.now();
      if (pvAnim) {
        const k = clamp((tnow - pvAnim.t0) / pvAnim.dur, 0, 1);
        pv = pvAnim.from + (pvAnim.to - pvAnim.from) * smooth(k);
        if (k >= 1) pvAnim = null; else again = true;
      }
      let st = null;
      if (rv && !rv.ended) {
        st = revealU(tnow - rv.start);
        pv = st.pv;
        if (st.stage === 'turn' && !rv.turnShown) { rv.turnShown = true; if (hooks.onTurn) hooks.onTurn(); }
        if (st.stage !== 'end') {
          // 내 구슬이 가로줄을 건널 때 틱
          const me = D.me && paths[D.me] ? paths[D.me] : paths[Object.keys(paths)[0]];
          if (me && (st.stage === 'p1' || st.stage === 'p2')) {
            const cr = me.pages[st.page].cross;
            const key = st.page * 1000;
            if (rv.tickPage !== st.page) { rv.tickPage = st.page; rv.lastSeg = key - 1; while (rv.lastSeg + 1 - key < cr.length && cr[rv.lastSeg + 1 - key] < st.sp - 0.02) rv.lastSeg++; }
            let n = 0;
            while (rv.lastSeg + 1 - key < cr.length && cr[rv.lastSeg + 1 - key] <= st.sp) { rv.lastSeg++; n++; }
            if (n && hooks.onTick) hooks.onTick(clamp((st.v || 0) * 40, 0, 1));
          }
          again = true;
        } else {
          rv.ended = true;
          page = 1; pv = 1;
          if (hooks.onEnd) hooks.onEnd(false);
        }
        if (page !== st.page) { page = st.page; if (hooks.onPage) hooks.onPage(page); }
      }
      if (showBottom && tnow < flipAt + flipTotal()) again = true;
      if (dirty || again || drag) {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        if (D) {
          const off = -pv * W;
          if (pv < 0.999) drawPage(0, off);
          if (pv > 0.001) drawPage(1, off + W);
          if (rv && !rv.ended && st) drawMarbles(st.sp, st.page, st.page === 0 ? off : off + W);
        }
        dirty = false;
      }
      if (again) loop();
    }
    function loop() { if (!raf) raf = requestAnimationFrame(frame); }
    function redraw() { dirty = true; loop(); }

    // ---------------- 손가락
    function local(e) {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    cv.addEventListener('pointerdown', (e) => {
      if (!D) return;
      const p = local(e);
      try { cv.setPointerCapture(e.pointerId); } catch (x) { /* 무시 */ }
      drag = { id: e.pointerId, x0: p.x, y0: p.y, x: p.x, y: p.y, t0: performance.now(), moved: false, draw: null, pv0: pv };
      if (practice && !(rv && !rv.ended)) {
        const pg = Math.round(pv);
        drag.draw = { pg, pts: [[p.x / W, p.y / H]] };
        strokes[pg].push(drag.draw.pts);
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const p = local(e);
      drag.x = p.x; drag.y = p.y;
      if (Math.hypot(p.x - drag.x0, p.y - drag.y0) > 8) drag.moved = true;
      if (drag.draw) {
        drag.draw.pts.push([p.x / W, p.y / H]);
        redraw();
      } else if (drag.moved && !(rv && !rv.ended)) {
        const dx = p.x - drag.x0;
        let v = drag.pv0 - dx / W;
        if (v < 0) v *= 0.3; if (v > 1) v = 1 + (v - 1) * 0.3;
        pvAnim = null;
        pv = v;
        redraw();
      }
    });
    function up(e) {
      if (!drag || drag.id !== e.pointerId) return;
      const d = drag;
      drag = null;
      if (!d.moved) {
        if (d.draw) { strokes[d.draw.pg].pop(); }
        // 시작 칸 탭
        if (Math.round(pv) === 0 && D && d.y0 <= geo(0).head + 2 && hooks.onCellTap) {
          const sl = slotsOf();
          const raw = d.x0 / (W / colN());
          let best = 0, bd = 99;
          sl.forEach((c, i) => { const dd = Math.abs(c + 0.5 - raw); if (dd < bd) { bd = dd; best = i; } });
          hooks.onCellTap(best);
        }
        redraw();
        return;
      }
      if (d.draw) { redraw(); return; }
      if (rv && !rv.ended) return;
      const dx = d.x - d.x0;
      const vel = dx / Math.max(1, performance.now() - d.t0);
      let target = page;
      if (dx < -W * 0.18 || vel < -0.5) target = 1;
      else if (dx > W * 0.18 || vel > 0.5) target = 0;
      setPage(target, true);
    }
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);

    function setPage(p, animate) {
      p = clamp(p | 0, 0, 1);
      const changed = p !== page;
      page = p;
      if (animate) pvAnim = { from: pv, to: p, t0: performance.now(), dur: 280 };
      else { pv = p; pvAnim = null; }
      if (changed && hooks.onPage) hooks.onPage(page);
      redraw();
    }

    if (window.ResizeObserver) new ResizeObserver(size).observe(wrap);
    window.addEventListener('resize', size);
    size();

    return {
      setData(d) {
        const newLad = !D || D.round !== d.round || D.n !== d.n;
        D = d;
        if (newLad) { strokes[0].length = 0; strokes[1].length = 0; }
        buildPaths();
        redraw();
      },
      setOpen(v) { openNow = !!v; redraw(); },
      setPending(c) { pending = c; redraw(); },
      setPage, page: () => page,
      setPractice(v) { practice = !!v; },
      clearPractice() { strokes[0].length = 0; strokes[1].length = 0; redraw(); },
      hideBottom() { showBottom = false; bottom = null; win = null; redraw(); },
      // offsetMs: 도착 뒤 이미 지난 시간(결과를 늦게 받았거나 늦게 합류) → 그만큼 앞서 뒤집힌 상태로 시작
      showBottom(b, w, instant, offsetMs) { bottom = b; win = w; showBottom = true; flipAt = instant ? -1e9 : performance.now() - Math.max(0, offsetMs || 0); redraw(); },
      shownCount,
      slotFlipAt: (w, i) => slotFlipW(w, i),
      flipTotal: (w) => flipTotalW(w, w ? w.length : (D ? D.n : 0)),
      startReveal(data, elMs) {
        rv = { data, start: performance.now() - elMs, ended: false, lastSeg: -1, tickPage: -1, turnShown: elMs > data.page };
        if (elMs >= 2 * data.page + data.turn) {
          rv.ended = true;
          page = 1; pv = 1;
          if (hooks.onPage) hooks.onPage(1);
          if (hooks.onEnd) hooks.onEnd(true);
        } else {
          const s = revealU(elMs);
          page = s.page; pv = s.pv;
          if (hooks.onPage) hooks.onPage(page);
        }
        redraw();
      },
      stopReveal() { rv = null; redraw(); },
      revealing: () => !!(rv && !rv.ended),
      cellCenter(p, col) {
        const r = cv.getBoundingClientRect();
        const G = geo(p);
        const y = p === 0 ? G.head / 2 : H - G.foot / 2;
        const c = (slotsOf()[col] != null) ? slotsOf()[col] : col;
        return { x: r.left + colX(c), y: r.top + y };
      },
      resize: size,
      colors: COLORS,
    };
  }

  window.DrinkLadder = { create, COLORS };
})();

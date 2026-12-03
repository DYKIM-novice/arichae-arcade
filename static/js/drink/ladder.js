/* 아리채 오락실 · 술게임관 사다리 그리기·애니메이션 (canvas 하나)
   - 페이지 2장: 1페이지 맨 위 = 시작 칸(번호·고른 사람), 2페이지 맨 아래 = 결과 칸('?'로 가림 → 공개)
   - 연습선 끔: 좌우로 쓸어 페이지 넘김 · 켬: 손가락으로 길 그리기(내 화면에만, 서버로 안 보냄)
   - 공개: 모든 구슬이 같은 박자로 한 줄씩 내려감(천천히 → 점점 빨라짐 → 마지막에 뚝)
     1페이지 끝 → '2페이지로!' 넘김 → 2페이지. 경과 시간(el)만큼 건너뛰어 합류 가능.
   - 화면 흔들림(translate)은 쓰지 않아요 */
(function () {
  'use strict';
  const COLORS = ['#ff6b6b', '#ffa94d', '#ffe066', '#8ce99a', '#20c997', '#4dabf7', '#91a7ff', '#da77f2', '#f783ac', '#e9ecef', '#d8a878', '#66d9e8'];
  const FONT = '"Jua", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
  const H2 = 0.2;   // 가로줄 건너는 데 쓰는 줄 시간(앞뒤 0.2)

  function hash(a, b, c) {
    let h = (a * 73856093) ^ (b * 19349663) ^ (c * 83492791);
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (x) => x * x * (3 - 2 * x);
  const e1 = (x) => Math.pow(clamp(x, 0, 1), 1.7);                 // 1페이지: 천천히 시작해 빨라짐
  const e2 = (x) => { x = clamp(x, 0, 1); return 0.4 * x + 0.6 * x * x; };   // 2페이지: 더 빨라지다 뚝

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
      const head = p === 0 ? clamp(Math.round(H * 0.13), 50, 66) : 22;
      const foot = p === 1 ? clamp(Math.round(H * 0.13), 50, 66) : 22;
      const top = head + 6, bot = H - foot - 6;
      const rows = D ? D.pages[p].length : 12;
      return { head, foot, top, bot, rowH: (bot - top) / rows, rows };
    }
    const colX = (i) => W * (i + 0.5) / D.n;
    function rungFrac(p, k, i) { return 0.5 + (hash(p + 1, k + 1, i + 1) - 0.5) * 0.44; }

    function buildPaths() {
      paths = {};
      if (!D) return;
      for (const pl of D.players) {
        if (pl.pk == null) continue;
        paths[pl.id] = trace(pl.pk);
      }
    }
    function trace(start) {
      const segs = [];
      let c = start;
      D.pages.forEach((rows, p) => {
        rows.forEach((row, k) => {
          let c1 = c, fr = null;
          if (row.indexOf(c) >= 0) { c1 = c + 1; fr = rungFrac(p, k, c); } else if (row.indexOf(c - 1) >= 0) { c1 = c - 1; fr = rungFrac(p, k, c - 1); }
          segs.push({ p, k, c0: c, c1, fr });
          c = c1;
        });
      });
      return { segs, end: c, start };
    }
    function totalRows() { return D.pages[0].length + D.pages[1].length; }
    function pos(path, u) {
      const segs = path.segs;
      let gi = Math.floor(u);
      let f = u - gi;
      if (gi >= segs.length) { gi = segs.length - 1; f = 1; }
      if (gi < 0) { gi = 0; f = 0; }
      const s = segs[gi];
      const G = geo(s.p);
      let x = colX(s.c0), yf = f;
      if (s.fr != null) {
        const a = s.fr - H2, b = s.fr + H2;
        if (f < a) yf = s.fr * (f / a);
        else if (f < b) { yf = s.fr; x = colX(s.c0) + (colX(s.c1) - colX(s.c0)) * smooth((f - a) / (b - a)); } else { yf = s.fr + (1 - s.fr) * ((f - b) / (1 - b)); x = colX(s.c1); }
      }
      return { p: s.p, x, y: G.top + (s.k + yf) * G.rowH, gi, f, s };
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
    function fitText(txt, maxW, maxLines, big, small) {
      for (let fs = big; fs >= small; fs--) {
        g.font = `${fs}px ${FONT}`;
        if (g.measureText(txt).width <= maxW) return { lines: [txt], fs };
      }
      // 여러 줄로
      const chars = Array.from(txt);
      for (let fs = big; fs >= small; fs--) {
        g.font = `${fs}px ${FONT}`;
        const lines = [];
        let cur = '';
        for (const ch of chars) {
          if (g.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch; } else cur += ch;
        }
        if (cur) lines.push(cur);
        if (lines.length <= maxLines) return { lines, fs };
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

    function drawPage(p, ox) {
      if (!D) return;
      const G = geo(p);
      const n = D.n;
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
      for (let i = 0; i < n; i++) {
        g.beginPath(); g.moveTo(colX(i), p === 0 ? G.head : 0); g.lineTo(colX(i), p === 1 ? H - G.foot : H); g.stroke();
      }
      // 가로줄
      g.strokeStyle = '#a99cbc';
      D.pages[p].forEach((row, k) => {
        row.forEach((i) => {
          const y = G.top + (k + rungFrac(p, k, i)) * G.rowH;
          g.beginPath(); g.moveTo(colX(i), y); g.lineTo(colX(i + 1), y); g.stroke();
        });
      });
      // 공개 뒤: 모든 사람 길(흐리게) · 내 길 진하게
      if (rv && rv.ended) {
        for (const pl of D.players) {
          const path = paths[pl.id];
          if (!path) continue;
          drawTrail(path, 0, totalRows(), p, COLORS[pl.c % 12], pl.id === D.me ? 0.95 : 0.4, pl.id === D.me ? 5 : 3);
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
      for (let i = 0; i < D.n; i++) {
        g.beginPath();
        const x = colX(i);
        g.moveTo(x - 4, y - 3); g.lineTo(x + 4, y - 3); g.lineTo(x, y + 4); g.closePath(); g.fill();
      }
    }
    function playerAt(col) { return D.players.find((pl) => pl.pk === col) || null; }
    function drawStartCells(G, cw) {
      const pad = D.n > 9 ? 1.5 : 3;
      for (let i = 0; i < D.n; i++) {
        const x = i * cw + pad, w = cw - pad * 2, y = 4, h = G.head - 6;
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
        g.fillStyle = ink;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = `${D.n > 9 ? 14 : 17}px ${FONT}`;
        g.fillText(String(i + 1), x + w / 2, y + 12);
        if (pl) {
          const t = fitText(pl.n, w - 4, 1, D.n > 9 ? 12 : 15, 8);
          g.font = `${t.fs}px ${FONT}`;
          g.fillText(t.lines[0], x + w / 2, y + h / 2 + 3);
          g.font = `${D.n > 9 ? 9 : 11}px ${FONT}`;
          g.fillText((pl.rnd ? '🎲' : '') + pl.po + (D.n > 9 ? '' : '번째'), x + w / 2, y + h - 8);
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
        const x = i * cw + pad, w = cw - pad * 2, h = G.foot - 6, y = H - h - 4;
        const shown = showBottom && bottom && now >= flipAt + i * 60;
        const isWin = shown && win && win[i];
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
          const t = fitText(bottom[i], w - 4, 3, D.n > 9 ? 12 : 16, 8);
          g.font = `${t.fs}px ${FONT}`;
          const lh = t.fs + 1;
          t.lines.forEach((ln, j) => g.fillText(ln, x + w / 2, y + h / 2 + (j - (t.lines.length - 1) / 2) * lh));
        }
      }
    }
    function drawTrail(path, u0, u1, p, color, alpha, width) {
      g.save();
      g.globalAlpha = alpha;
      g.strokeStyle = color;
      g.lineWidth = width;
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      let started = false;
      const step = 0.04;
      for (let u = u0; u <= u1 + 1e-9; u += step) {
        const q = pos(path, Math.min(u, u1 - 1e-6));
        if (q.p !== p) { if (started) break; continue; }
        if (!started) { g.moveTo(q.x, q.y); started = true; } else g.lineTo(q.x, q.y);
      }
      g.stroke();
      g.restore();
    }
    function drawMarbles(u, pageNow, ox) {
      g.save();
      g.translate(ox, 0);
      const t = performance.now();
      const list = D.players.filter((pl) => paths[pl.id]).sort((a, b) => (a.id === D.me) - (b.id === D.me));
      for (const pl of list) {
        const path = paths[pl.id];
        const q = pos(path, u);
        if (q.p !== pageNow) continue;
        const mine = pl.id === D.me;
        const col = COLORS[pl.c % 12];
        const startU = pageNow === 0 ? 0 : D.pages[0].length;
        drawTrail(path, Math.max(startU, u - 1.6), u, pageNow, col, mine ? 0.85 : 0.55, mine ? 6 : 3);
        const r = mine ? 10 + Math.sin(t / 120) * 1.5 : 5.5;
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
    function revealU(s) {
      const P = rv.data.page, T = rv.data.turn;
      const R0 = D.pages[0].length, R1 = D.pages[1].length;
      if (s < 0) return { u: 0, page: 0, pv: 0, stage: 'lead' };
      if (s < P) return { u: R0 * e1(s / P) * 0.999999, page: 0, pv: 0, stage: 'p1', v: e1((s + 16) / P) - e1(s / P) };
      if (s < P + T) return { u: R0 - 1e-6, page: 0, pv: smooth((s - P) / T), stage: 'turn' };
      if (s < 2 * P + T) {
        const x = (s - P - T) / P;
        return { u: R0 + R1 * e2(x), page: 1, pv: 1, stage: 'p2', v: e2(x + 16 / P) - e2(x) };
      }
      return { u: R0 + R1, page: 1, pv: 1, stage: 'end' };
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
            const q = pos(me, st.u);
            if (q.s.fr != null && q.f >= q.s.fr - H2 && rv.lastSeg !== q.gi) {
              rv.lastSeg = q.gi;
              if (hooks.onTick) hooks.onTick(clamp((st.v || 0) * 40, 0, 1));
            }
          }
          again = true;
        } else {
          rv.ended = true;
          page = 1; pv = 1;
          if (hooks.onEnd) hooks.onEnd(false);
        }
        if (page !== st.page) { page = st.page; if (hooks.onPage) hooks.onPage(page); }
      }
      if (showBottom && tnow < flipAt + D.n * 60 + 50) again = true;
      if (dirty || again || drag) {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        if (D) {
          const off = -pv * W;
          if (pv < 0.999) drawPage(0, off);
          if (pv > 0.001) drawPage(1, off + W);
          if (rv && !rv.ended && st) {
            const pg = pos(paths[Object.keys(paths)[0]] || trace(0), st.u).p;
            drawMarbles(st.u, pg, pg === 0 ? off : off + W);
          }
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
          const col = clamp(Math.floor(d.x0 / (W / D.n)), 0, D.n - 1);
          hooks.onCellTap(col);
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
      showBottom(b, w, instant) { bottom = b; win = w; showBottom = true; flipAt = instant ? -1e9 : performance.now(); redraw(); },
      startReveal(data, elMs) {
        rv = { data, start: performance.now() - elMs, ended: false, lastSeg: -1, turnShown: elMs > data.page };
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
        return { x: r.left + colX(col), y: r.top + y };
      },
      resize: size,
      colors: COLORS,
    };
  }

  window.DrinkLadder = { create, COLORS };
})();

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
    let bottom = null, win = null, showBottom = false, flipAt = 0, flipScale = 1;
    let pending = -1, openNow = false;
    let rv = null;             // 공개 진행 {start, data, ended, lastSeg, turnShown}
    let raf = 0, dirty = true;
    let drag = null;

    // ---------------- 기하
    function geo(p) {
      const big = D && D.n > 9;
      // v3.1: 번호·이름·라벨·N번째 모두 14px 이상이라 시작/결과 칸을 더 높임
      const head = p === 0 ? clamp(Math.round(H * (big ? 0.24 : 0.17)), big ? 96 : 70, big ? 128 : 92) : 20;
      const foot = p === 1 ? clamp(Math.round(H * (big ? 0.18 : 0.14)), big ? 66 : 56, big ? 90 : 74) : 20;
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
    // v3.3: 결과 라벨은 말줄임·한글자 쪼개기 금지. 긴 이름은 앞 보존 + 보이는 문자열 중복 없음. 글자 하한 14px.
    const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
    function measureFs(fs, s) {
      g.font = `${fs}px ${FONT}`;
      return g.measureText(s).width;
    }
    function scaleToFit(fs, s, maxW, minSx) {
      const w = measureFs(fs, s);
      if (w <= maxW) return 1;
      const sx = maxW / Math.max(1, w);
      return sx >= (minSx == null ? 0.62 : minSx) ? sx : 0;
    }
    function fillFitted(txt, x, y, fs, scaleX) {
      g.font = `${fs}px ${FONT}`;
      g.save();
      if (scaleX && scaleX < 0.999) {
        g.translate(x, y);
        g.scale(scaleX, 1);
        g.translate(-x, -y);
      }
      g.fillText(txt, x, y);
      g.restore();
    }
    function coreLen(s) {
      return Array.from(String(s || '').replace(EMOJI_RE, '').replace(/\s+/g, '')).length;
    }
    // 짧은 결과 라벨(당첨🍺·통과 등): 원문 유지, 말줄임/한글자 줄바꿈 없음. 좁으면 가로로만 살짝 줄임.
    function fitLabel(txt, maxW, maxLines, bigFs) {
      txt = String(txt || '');
      const fsHi = Math.max(14, bigFs || 16);
      const minSx = 0.62;
      const nLmax = Math.max(1, maxLines || 3);
      for (let fs = fsHi; fs >= 14; fs--) {
        if (measureFs(fs, txt) <= maxW) return { lines: [txt], fs, scaleX: 1 };
      }
      const short = coreLen(txt) <= 4;
      if (short) {
        const m = txt.match(/^(.*?)([\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]+)$/u);
        if (m && m[1].trim()) {
          const core = m[1], emo = m[2];
          for (let fs = Math.min(fsHi, 16); fs >= 14; fs--) {
            const sx = scaleToFit(fs, core, maxW, minSx);
            if (sx > 0) return { lines: [core, emo], fs, scaleX: sx };
          }
        }
        const sx = Math.max(0.55, Math.min(1, maxW / Math.max(1, measureFs(14, txt))));
        return { lines: [txt], fs: 14, scaleX: sx };
      }
      const chars = Array.from(txt);
      for (let nL = 1; nL <= nLmax; nL++) {
        const per = Math.ceil(chars.length / nL);
        if (per === 1 && chars.length > 1) continue;
        const lines = [];
        for (let i = 0; i < chars.length; i += per) lines.push(chars.slice(i, i + per).join(''));
        if (lines.length > nLmax) continue;
        if (lines.some((ln) => Array.from(ln).length === 1) && chars.length > nL) continue;
        const need = Math.max(...lines.map((ln) => measureFs(14, ln)));
        const sx = Math.min(1, maxW / Math.max(1, need));
        if (sx >= minSx) return { lines, fs: 14, scaleX: sx };
      }
      return { lines: [txt], fs: 14, scaleX: Math.max(0.5, Math.min(1, maxW / Math.max(1, measureFs(14, txt)))) };
    }
    // 앞을 우선 남기는 말줄임(같은 폭이면 접두가 더 긴 쪽)
    function ellipsisPrefixFirst(txt, maxW, fs, minSx) {
      const chars = Array.from(txt);
      if (!chars.length) return { s: '', scaleX: 1 };
      if (measureFs(fs, txt) <= maxW) return { s: txt, scaleX: 1 };
      let best = null, bestScore = -1;
      for (let a = chars.length; a >= 0; a--) {
        for (let b = 0; a + b < chars.length; b++) {
          const s = chars.slice(0, a).join('') + '…' + chars.slice(chars.length - b).join('');
          const w = measureFs(fs, s);
          let sx = 1;
          if (w > maxW) {
            sx = maxW / w;
            if (sx < minSx) continue;
          }
          const score = a * 10000 + b * 100 + sx * 10;
          if (score > bestScore) { bestScore = score; best = { s, scaleX: sx }; }
        }
      }
      return best || { s: '…', scaleX: 1 };
    }
    function packName(txt, maxW, maxLines, fsHi) {
      txt = String(txt || '');
      const chars = Array.from(txt);
      const top = Math.max(14, fsHi || 14);
      const minSx = 0.58;
      for (let fs = top; fs >= 14; fs--) {
        if (measureFs(fs, txt) <= maxW) return { lines: [txt], fs, scaleX: 1, full: true };
      }
      // 줄 나누기: 앞은 접두, 마지막 줄에 남은 접미(숫자 포함)를 모음. 한 글자 줄 금지.
      function splitName(nL) {
        if (nL <= 1) return [chars.join('')];
        if (chars.length < nL * 2 && chars.length > nL) return null;
        const base = Math.floor(chars.length / nL), extra = chars.length % nL;
        const lines = [];
        let i = 0;
        for (let k = 0; k < nL; k++) {
          const take = base + (k === nL - 1 ? extra : 0);
          if (take <= 0) return null;
          lines.push(chars.slice(i, i + take).join(''));
          i += take;
        }
        if (lines.some((ln) => Array.from(ln).length === 1) && chars.length > nL) return null;
        return lines;
      }
      let best = null;
      for (let nL = 1; nL <= maxLines; nL++) {
        const lines = splitName(nL);
        if (!lines) continue;
        if (lines.length > maxLines) continue;
        const need = Math.max(...lines.map((ln) => measureFs(14, ln)));
        const sx = Math.min(1, maxW / Math.max(1, need));
        if (sx >= minSx) {
          const score = sx * 200 + (nL === 1 ? 40 : 0) + (Math.min(...lines.map((ln) => Array.from(ln).length)) >= 2 ? 20 : 0) - nL;
          if (!best || score > best.score) best = { lines, fs: 14, scaleX: sx, full: true, score };
        }
      }
      if (best) return best;
      // 다 못 넣으면 앞줄은 접두, 마지막 줄만 앞 우선 말줄임
      for (let nL = maxLines; nL >= 1; nL--) {
        for (let per = 3; per >= 2; per--) {
          const headN = per * (nL - 1);
          if (nL === 1 || headN <= 0 || headN >= chars.length) continue;
          const head = [];
          for (let i = 0; i < headN; i += per) head.push(chars.slice(i, i + per).join(''));
          const need = Math.max(...head.map((ln) => measureFs(14, ln)));
          let sx = need <= maxW ? 1 : maxW / Math.max(1, need);
          if (sx < minSx) continue;
          const ell = ellipsisPrefixFirst(chars.slice(headN).join(''), maxW, 14, minSx);
          sx = Math.min(sx, ell.scaleX);
          return { lines: head.concat([ell.s]), fs: 14, scaleX: sx, full: false };
        }
      }
      const ell = ellipsisPrefixFirst(txt, maxW, 14, minSx);
      return { lines: [ell.s], fs: 14, scaleX: ell.scaleX, full: false };
    }
    function withBadge(fit, slot, maxW) {
      const badge = String(slot);
      const lines = fit.lines.slice();
      const last = (lines[lines.length - 1] || '') + '·' + badge;
      const sx = scaleToFit(14, last, maxW, 0.5);
      if (sx > 0) return { lines: lines.slice(0, -1).concat([last]), fs: 14, scaleX: Math.min(fit.scaleX || 1, sx), full: false, badge };
      if (lines.length < 4) return { lines: lines.concat([badge]), fs: 14, scaleX: fit.scaleX || 1, full: false, badge };
      return { lines: lines.slice(0, -1).concat([badge]), fs: 14, scaleX: fit.scaleX || 1, full: false, badge };
    }
    // 칸마다 보이는 문자열(줄 이어붙임)이 서로 다르게. 앞 보존 우선, 안 되면 앞뒤 조합, 그래도 같으면 자리 번호 배지.
    function layoutUniqueNames(items, maxW, maxLines, fsHi) {
      const packed = items.map((it) => packName(it.name, maxW, maxLines, fsHi));
      if (new Set(packed.map((f) => f.lines.join(''))).size === packed.length) return packed;
      const taken = new Set();
      return items.map((it, i) => {
        const cands = [packed[i]];
        const chars = Array.from(it.name);
        for (let a = chars.length; a >= 1; a--) {
          for (let b = 0; a + b < chars.length; b++) {
            const s = chars.slice(0, a).join('') + '…' + chars.slice(chars.length - b).join('');
            const sx = scaleToFit(14, s, maxW, 0.55);
            if (sx > 0) cands.push({ lines: [s], fs: 14, scaleX: sx, full: false });
          }
        }
        for (const c of cands.slice()) cands.push(withBadge(c, it.slot, maxW));
        let best = null, bs = -1e12;
        for (const c of cands) {
          const v = c.lines.join('');
          if (taken.has(v)) continue;
          let sc = (c.full ? 50000 : 0) + (c.badge ? 0 : 2000) + (c.scaleX || 1) * 100;
          const first = c.lines[0] || '';
          sc += first.split('…')[0].length * 80;
          if (sc > bs) { bs = sc; best = c; }
        }
        if (!best) best = withBadge(packed[i], it.slot, maxW);
        taken.add(best.lines.join(''));
        return best;
      });
    }
    function rr(x, y, w, h, r) {
      g.beginPath();
      g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    }


    // 바닥 칸 한 칸씩 뒤집기(v3): 칸마다 300ms, 당첨 칸은 720ms 멈춤, +80 — 서버 drink.py flip_total_ms 와 같은 공식
    function slotFlipW(wv, i, sc) {
      const s = sc == null ? flipScale : sc;
      let t = 0;
      for (let k = 0; k < i; k++) t += (wv && wv[k] ? FLIP_WIN : FLIP_SLOT);
      return t * s;
    }
    function flipTotalW(wv, n, sc) {
      const s = sc == null ? flipScale : sc;
      return slotFlipW(wv, n, 1) * s + FLIP_PAD * s;
    }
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
      const pad = D.n > 9 ? 0.5 : 3;
      const sl = slotsOf();
      const cn = colN();
      const sw = W / cn;
      const cellW = Math.min(cw, sw) - pad * 2;
      const bigN = D.n > 9;
      const nameMax = bigN ? 4 : 2;
      const named = [];
      for (let i = 0; i < D.n; i++) {
        const pl = playerAt(i);
        if (pl) named.push({ i, name: pl.n, slot: i + 1 });
      }
      const uniq = layoutUniqueNames(named, Math.max(8, cellW), nameMax, bigN ? 14 : 16);
      const nameFit = {};
      named.forEach((it, k) => { nameFit[it.i] = uniq[k]; });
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
        const numFs = big ? 14 : (D.n > 6 ? 15 : 17);
        g.font = `${numFs}px ${FONT}`;
        g.fillText(String(i + 1), x + w / 2, y + (big ? 11 : 12));
        if (pl) {
          const poH = 16;
          const nameTop = y + (big ? 22 : 24), nameBot = y + h - 4 - poH;
          const tn = nameFit[i] || packName(pl.n, w, big ? 4 : 2, big ? 14 : 16);
          const lh = tn.fs + 1;
          const cy = (nameTop + nameBot) / 2;
          tn.lines.forEach((ln, j) => fillFitted(ln, x + w / 2, cy + (j - (tn.lines.length - 1) / 2) * lh, tn.fs, tn.scaleX));
          // N번째: 8·4인은 '3번째', 12인은 칸이 좁아 두 줄('3' / '번째') 또는 '3번'
          g.font = `14px ${FONT}`;
          g.fillStyle = pl ? 'rgba(26,21,32,.8)' : ink;
          const poY = y + h - 9;
          const poFull = (pl.rnd ? '🎲' : '') + pl.po + '번째';
          if (!big && g.measureText(poFull).width <= w - 2) g.fillText(poFull, x + w / 2, poY);
          else {
            const poShort = String(pl.po) + '번';
            g.fillText(g.measureText(poShort).width <= w - 2 ? poShort : String(pl.po), x + w / 2, poY);
          }
        } else {
          g.font = `14px ${FONT}`;
          g.fillStyle = 'rgba(241,236,228,.55)';
          g.fillText(i === pending ? '…' : openNow ? '빈칸' : '', x + w / 2, y + h / 2 + 8);
        }
      }
    }
    function drawBottomCells(G, cw) {
      const pad = D.n > 9 ? 0.5 : 3;
      const now = performance.now();
      for (let i = 0; i < D.n; i++) {
        const sl = slotsOf();
        const mid = colX(sl[i]);
        const sw = W / colN();
        const w = Math.min(cw, sw) - pad * 2, x = mid - w / 2, h = G.foot - 6, y = H - h - 4;
        const age0 = (hooks.flipElapsed ? hooks.flipElapsed() : (now - flipAt)) - slotFlip(i);
        const shown = showBottom && bottom && age0 >= 0;
        const isWin = shown && win && win[i];
        // 뒤집히는 순간: 세로로 납작했다가 펴짐(카드 뒤집기) · 당첨 칸은 하얗게 번쩍했다가 주황 (화면 흔들림 없음)
        const age = shown ? age0 : 1e9;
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
          const t = fitLabel(bottom[i], w, D.n > 9 ? 2 : 3, D.n > 9 ? 14 : 16);
          const lh = t.fs + 1;
          t.lines.forEach((ln, j) => fillFitted(ln, x + w / 2, y + h / 2 + (j - (t.lines.length - 1) / 2) * lh, t.fs, t.scaleX));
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
    // 직접 그린 캐릭터 구슬(단색 원 대신). 에셋 파일 없음 · LICENSES/visual_sources.md
    function lighten(hex, k) {
      const n = parseInt(hex.slice(1), 16);
      const r = (n >> 16) & 255, gv = (n >> 8) & 255, b = n & 255;
      const m = (c) => Math.round(c + (255 - c) * k);
      return `rgb(${m(r)},${m(gv)},${m(b)})`;
    }
    function darken(hex, k) {
      const n = parseInt(hex.slice(1), 16);
      const r = (n >> 16) & 255, gv = (n >> 8) & 255, b = n & 255;
      const m = (c) => Math.round(c * (1 - k));
      return `rgb(${m(r)},${m(gv)},${m(b)})`;
    }
    function drawChar(x, y, r, col, pl, tnow, pose) {
      const id = (pl && typeof pl.c === 'number') ? pl.c : 0;
      const ph = id * 1.73 + 0.4;
      const breath = pose && pose.breath != null ? pose.breath : 1 + 0.07 * Math.sin(tnow / 430 + ph);
      const by = (pose && pose.bounceY) || 0;
      const sq = (pose && pose.squash) || 1;
      const sx = 1 / Math.sqrt(Math.max(0.55, sq));
      const blink = Math.sin(tnow / 240 + ph * 2) > 0.94;
      g.save();
      g.translate(x, y + by);
      g.scale(breath * sx, breath * sq);
      // 그림자
      g.beginPath();
      g.ellipse(0, r * 0.92, r * 0.85, r * 0.28, 0, 0, Math.PI * 2);
      g.fillStyle = 'rgba(0,0,0,.28)';
      g.fill();
      // 몸
      const grd = g.createRadialGradient(-r * 0.35, -r * 0.42, r * 0.12, 0, 0, r);
      grd.addColorStop(0, lighten(col, 0.72));
      grd.addColorStop(0.45, col);
      grd.addColorStop(1, darken(col, 0.22));
      g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2);
      g.fillStyle = grd; g.fill();
      g.lineWidth = (pose && pose.mine) ? 2.5 : 1.4;
      g.strokeStyle = (pose && pose.mine) ? '#fff' : 'rgba(0,0,0,.4)';
      g.stroke();
      // 광택
      g.beginPath(); g.ellipse(-r * 0.32, -r * 0.38, r * 0.28, r * 0.16, -0.5, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,255,255,.55)'; g.fill();
      // 볼
      g.fillStyle = 'rgba(255,110,110,.35)';
      g.beginPath(); g.arc(-r * 0.42, r * 0.12, r * 0.16, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(r * 0.42, r * 0.12, r * 0.16, 0, Math.PI * 2); g.fill();
      // 눈
      g.fillStyle = '#1a1520';
      if (blink) {
        g.lineWidth = Math.max(1.2, r * 0.1); g.strokeStyle = '#1a1520'; g.lineCap = 'round';
        g.beginPath(); g.moveTo(-r * 0.32, -r * 0.04); g.lineTo(-r * 0.12, -r * 0.04); g.stroke();
        g.beginPath(); g.moveTo(r * 0.12, -r * 0.04); g.lineTo(r * 0.32, -r * 0.04); g.stroke();
      } else {
        g.beginPath(); g.ellipse(-r * 0.22, -r * 0.06, r * 0.1, r * 0.14, 0, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.ellipse(r * 0.22, -r * 0.06, r * 0.1, r * 0.14, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff';
        g.beginPath(); g.arc(-r * 0.18, -r * 0.12, r * 0.045, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(r * 0.26, -r * 0.12, r * 0.045, 0, Math.PI * 2); g.fill();
      }
      // 웃음
      g.strokeStyle = '#1a1520'; g.lineWidth = Math.max(1.1, r * 0.09); g.lineCap = 'round';
      g.beginPath(); g.arc(0, r * 0.16, r * 0.28, 0.2, Math.PI - 0.2); g.stroke();
      // 장식(색마다 조금씩 다르게 — 리본·별·잎·머리띠·점·초승달)
      const acc = id % 6;
      if (acc === 0) { // 리본
        g.fillStyle = darken(col, 0.15);
        g.beginPath(); g.moveTo(0, -r * 0.82); g.lineTo(-r * 0.38, -r * 1.15); g.lineTo(-r * 0.08, -r * 0.78); g.closePath(); g.fill();
        g.beginPath(); g.moveTo(0, -r * 0.82); g.lineTo(r * 0.38, -r * 1.15); g.lineTo(r * 0.08, -r * 0.78); g.closePath(); g.fill();
        g.beginPath(); g.arc(0, -r * 0.8, r * 0.12, 0, Math.PI * 2); g.fill();
      } else if (acc === 1) { // 별
        g.fillStyle = '#ffe066';
        g.beginPath();
        for (let k = 0; k < 5; k++) {
          const a = -Math.PI / 2 + k * Math.PI * 2 / 5, b = a + Math.PI / 5;
          const cmd = k ? 'lineTo' : 'moveTo';
          g[cmd](Math.cos(a) * r * 0.28, -r * 0.95 + Math.sin(a) * r * 0.28);
          g.lineTo(Math.cos(b) * r * 0.12, -r * 0.95 + Math.sin(b) * r * 0.12);
        }
        g.closePath(); g.fill();
      } else if (acc === 2) { // 잎
        g.fillStyle = '#69db7c';
        g.beginPath(); g.ellipse(r * 0.15, -r * 0.95, r * 0.2, r * 0.32, 0.5, 0, Math.PI * 2); g.fill();
      } else if (acc === 3) { // 머리띠
        g.strokeStyle = lighten(col, 0.5); g.lineWidth = r * 0.16;
        g.beginPath(); g.arc(0, 0, r * 0.92, -Math.PI * 0.85, -Math.PI * 0.15); g.stroke();
      } else if (acc === 4) { // 점 세 개
        g.fillStyle = 'rgba(255,255,255,.7)';
        for (const dx of [-0.55, 0, 0.55]) { g.beginPath(); g.arc(dx * r, r * 0.55, r * 0.08, 0, Math.PI * 2); g.fill(); }
      } else { // 작은 초승달(원 두 개로 그림, 본체를 뚫지 않음)
        g.fillStyle = '#fff3bf';
        g.beginPath(); g.arc(-r * 0.62, -r * 0.78, r * 0.2, 0, Math.PI * 2); g.fill();
        g.fillStyle = col;
        g.beginPath(); g.arc(-r * 0.52, -r * 0.8, r * 0.16, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    }
    function landPose(tLand, r) {
      const d = 480;
      if (tLand == null || tLand < 0) return { bounceY: 0, squash: 1, breath: 1 };
      const k = clamp(tLand / d, 0, 1);
      const hop = Math.abs(Math.sin(k * Math.PI * 2.15)) * (1 - k) * (1 - k);
      return { bounceY: -r * 1.7 * hop, squash: 1 - 0.25 * Math.sin(k * Math.PI * 2.15) * (1 - k), breath: 1 };
    }
    function drawMarbles(sp, pageNow, ox, stage) {
      g.save();
      g.translate(ox, 0);
      const t = performance.now();
      const list = D.players.filter((pl) => paths[pl.id]).sort((a, b) => (a.id === D.me) - (b.id === D.me));
      const landing = stage === 'end' || stage === 'land';
      const tLand = (rv && rv.landAt) ? (t - rv.landAt) : (landing ? 0 : -1);
      for (const pl of list) {
        const path = paths[pl.id];
        const q = posAt(path, pageNow, sp);
        const mine = pl.id === D.me;
        const col = COLORS[pl.c % 12];
        drawTrail(path, pageNow, mine ? 0 : Math.max(0, sp - 0.28), sp, col, mine ? 0.85 : 0.65, mine ? 6 : 4.5);
        const r = mine ? 13 : 10;
        let pose;
        if (landing) pose = Object.assign(landPose(tLand, r), { mine });
        else if (stage === 'lead' || stage === 'wait') pose = { breath: 1 + 0.08 * Math.sin(t / 430 + (pl.c || 0) * 1.73), mine };
        else pose = { breath: 1 + 0.03 * Math.sin(t / 500 + (pl.c || 0)), mine };
        if (mine) { g.shadowColor = col; g.shadowBlur = 16; }
        drawChar(q.x, q.y, r, col, pl, t, pose);
        g.shadowBlur = 0;
        if (mine) {
          // 위가 아니라 옆에 써서 시작 칸의 'N번째'와 안 겹치게
          const sideX = q.x + r * (pose.breath || 1) + 10;
          const sideY = q.y + (pose.bounceY || 0);
          g.fillStyle = '#fff';
          g.font = `14px ${FONT}`;
          g.textAlign = 'left'; g.textBaseline = 'middle';
          g.fillText('나', sideX, sideY);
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
        const el = (hooks.elapsed ? hooks.elapsed() : (tnow - (rv.start || tnow)));
        st = revealU(el);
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
        } else if (!rv.ended) {
          rv.ended = true;
          rv.landAt = tnow;
          page = 1; pv = 1;
          st = { sp: 1, page: 1, pv: 1, stage: 'land' };
          if (hooks.onEnd) hooks.onEnd(false);
        } else {
          st = { sp: 1, page: 1, pv: 1, stage: 'land' };
        }
        if (page !== st.page) { page = st.page; if (hooks.onPage) hooks.onPage(page); }
      }
      if (showBottom && tnow < flipAt + flipTotal()) again = true;
      if (rv && rv.landAt && tnow < rv.landAt + 520) again = true;
      if (D && !rv && D.players && D.players.some((pl) => pl.pk != null)) again = true; // 대기 숨쉬기는 고른 뒤부터
      if (dirty || again || drag) {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        if (D) {
          const off = -pv * W;
          if (pv < 0.999) drawPage(0, off);
          if (pv > 0.001) drawPage(1, off + W);
          const bouncing = rv && rv.landAt && tnow < rv.landAt + 520;
          if (rv && st && (!rv.ended || bouncing)) {
            const stg = (rv.ended || (st && st.stage === 'end')) ? 'land' : st.stage;
            const sp = rv.ended ? 1 : st.sp;
            const pg = rv.ended ? 1 : st.page;
            drawMarbles(sp, pg, pg === 0 ? off : off + W, stg);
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
      showBottom(b, w, instant, offsetMs, scale) {
        bottom = b; win = w; showBottom = true;
        flipScale = (scale && scale > 0) ? scale : 1;
        flipAt = instant ? -1e9 : performance.now() - Math.max(0, offsetMs || 0);
        redraw();
      },
      shownCount,
      slotFlipAt: (w, i, sc) => slotFlipW(w, i, sc),
      flipTotal: (w, sc) => flipTotalW(w, w ? w.length : (D ? D.n : 0), sc),
      flipScale: () => flipScale,
      startReveal(data, elMs) {
        const el = (hooks.elapsed ? hooks.elapsed() : elMs);
        const arrive = (data && data.arrive) || (2 * data.page + data.turn);
        if (rv && !rv.ended) {
          // 배속·경과만 바뀌면 로컬 start 를 다시 잡지 않음(공유 시계를 그대로 씀)
          rv.data = data;
          redraw();
          return;
        }
        rv = { data, start: performance.now() - el, ended: false, lastSeg: -1, tickPage: -1, turnShown: el > data.page };
        if (el >= arrive) {
          rv.ended = true;
          page = 1; pv = 1;
          if (hooks.onPage) hooks.onPage(1);
          if (hooks.onEnd) hooks.onEnd(true);
        } else {
          const s = revealU(el);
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

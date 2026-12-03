/* 아리채 오락실 · 대기실 '술게임관' 판 (허브 연결만)
   - 플레이는 전용 페이지 static/drink.html (방·인원은 술게임관 서버 모듈 drink.py 가 따로 관리, 최대 12명)
   - 게임 카드 목록: 지금은 '술자리 사다리게임' 하나 · 카드를 누르면 drink.html?g=<게임 id> 로 가요 */
(function () {
  'use strict';
  const App = window.App;
  if (!App) return;
  const { $, SND } = App;

  let ROOT = 'static/';
  try {
    const me = document.currentScript && document.currentScript.src;
    if (me) ROOT = me.replace(/js\/drink\/hall\.js(\?.*)?$/, '');
  } catch (e) { /* 기본값 */ }

  const GAMES = [
    { id: 'ladder', name: '술자리 사다리게임', desc: '2~12명 · 가로줄 가득한 2페이지 사다리 · 먼저 고른 사람이 먼저 · 당첨 칸은 끝까지 비밀' },
  ];
  const open = (g) => { location.href = ROOT + 'drink.html?g=' + encodeURIComponent(g || 'ladder'); };

  function renderLobby() {
    const box = $('#drink-panel');
    if (!box) return;
    box.textContent = '';
    GAMES.forEach((g) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.drink = g.id;
      b.setAttribute('aria-label', g.name + ' 입장');
      b.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%;margin-top:10px;padding:14px;border:0;border-radius:18px;'
        + 'background:linear-gradient(135deg,#2b2140,#5a2d58 55%,#b4632e);color:#fff;text-align:left;font-family:inherit;box-shadow:0 4px 0 rgba(0,0,0,.25);min-height:56px';
      const t = document.createElement('b'); t.className = 'disp'; t.style.fontSize = '22px'; t.textContent = '🍺 ' + g.name;
      const d = document.createElement('span'); d.style.fontSize = '16px'; d.textContent = g.desc;
      const go = document.createElement('span');
      go.style.cssText = 'align-self:flex-start;margin-top:4px;padding:8px 16px;border-radius:12px;background:#FFD23F;color:#3a2400;font-size:16px';
      go.textContent = '입장 ›';
      b.append(t, d, go);
      box.appendChild(b);
    });
    const more = document.createElement('div');
    more.className = 'mg-how'; more.style.wordBreak = 'keep-all';
    more.textContent = '곧 더 많은 술게임이 와요 · 술게임관은 전용 방에서 새 방 코드(또는 QR)로 모여요';
    box.appendChild(more);
  }

  function setup() {
    const box = $('#drink-panel');
    if (!box) return;
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-drink]');
      if (!b) return;
      SND.unlock(); SND.SFX.go(); open(b.dataset.drink);
    });
  }

  function lobbyMain() { return { label: '술게임관 입장', help: '전용 방으로 이동해요 · 2~12명 · 방 코드·링크·QR로 모여요', wait: false }; }

  setup();
  window.DrinkHall = { renderLobby, lobbyMain, onMain: () => { SND.unlock(); SND.SFX.go(); open('ladder'); } };
})();

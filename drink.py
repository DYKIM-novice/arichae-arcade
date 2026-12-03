"""아리채 오락실 · 술게임관 (메시지 접두사 dk) — 첫 게임 '술자리 사다리게임'(g = "ladder")

서버 권위: 방·자리·사다리·결과는 모두 여기서 정해요. 클라이언트는 보여 주기만 해요.
- 방 코드 4자리(허브 방·포트리스관 방과 겹치지 않음, server.py 가 bind 로 기존 코드 목록을 넘겨줌)
- 사다리 가로줄(rungs)은 선택 단계부터 보내도 되지만, 아래 칸 라벨 배치(bottom)와 결과(res)는
  모두 고른 뒤 '공개(reveal)' 때만 보내요. 상태 메시지 어디에도 미리 들어가지 않아요(tools/drink_test.py 가 검사).
- 재접속: 자리마다 토큰(dkrejoin) · 끊긴 자리는 대기실에서 SEAT_KEEP_MS 뒤 정리, 판 중에는 유지
- 방장이 끊기면 HOST_HANDOVER_MS 뒤 연결된 다음 사람에게 넘김
- 시간은 서버 시계 기준 '경과 ms(el)'로 보내 기기 시계가 달라도 같은 장면(재접속하면 건너뛰어 합류)
"""
import asyncio
import json
import logging
import random
import secrets
import time
import unicodedata
from collections import deque
from typing import Callable, Dict, List, Optional

log = logging.getLogger("arichae")

GAMES = ("ladder",)
MIN_N = 2
MAX_N = 12
LABEL_MAX = 12
NAME_MAX = 8
PAGES = 2
ROWS_MIN, ROWS_MAX = 12, 14
MIN_PER_GAP = 2            # 페이지마다 열 사이 가로줄 최소 개수
RUNG_P = 0.6               # 가로줄 놓을 확률(겹침 규칙 적용 전)
COUNTDOWN_MS = 3000        # 선택 열리기 전 3·2·1
REVEAL_LEAD_MS = 1500      # 공개 전 '모두 골랐어요!' 여유
REVEAL_PAGE_MS = 4600      # 한 페이지 내려가는 시간
REVEAL_TURN_MS = 1100      # '2페이지로!' 넘김
REVEAL_TAIL_MS = 900       # 도착 뒤 결과 표까지
SEAT_KEEP_MS = 120_000     # 대기실에서 끊긴 자리 유지(60초 이상)
ROOM_EMPTY_MS = 600_000    # 아무도 연결 안 된 방 정리
HOST_HANDOVER_MS = 15_000
SPEC_MAX = 8               # 시작 뒤 들어온 관전자 상한
DEFAULT_WIN = "당첨🍺"
DEFAULT_LOSE = "통과"
PRESETS = ("원샷", "러브샷", "한 잔 쏘기", "폭탄주 제조", "벌주 두 잔", "노래 한 곡", "건배사", "흑기사 지목")

_rng = random.SystemRandom()


def now() -> float:
    return time.monotonic() * 1000.0


# ---------------------------------------------------------------- 연결
_clean_name: Callable[[object], str] = lambda raw: (" ".join(str(raw or "").split()) or "플레이어")[:NAME_MAX]
_codes_taken: Callable[[], object] = lambda: ()
ROOMS: Dict[str, "DRoom"] = {}
CONN: Dict[object, tuple] = {}       # ws → (code, pid)
_loop_task: Optional[asyncio.Task] = None


def bind(clean_name=None, codes_taken=None) -> None:
    """server.py 가 clean_name()과 다른 관의 방 코드 목록을 넘겨줘요 (순환 import 방지)."""
    global _clean_name, _codes_taken
    if clean_name:
        _clean_name = clean_name
    if codes_taken:
        _codes_taken = codes_taken


def new_code() -> str:
    taken = _codes_taken()
    for _ in range(200):
        c = f"{_rng.randint(1000, 9999)}"
        if c not in ROOMS and c not in taken:
            return c
    free = [f"{i}" for i in range(1000, 10000) if f"{i}" not in ROOMS and f"{i}" not in taken]
    if free:   # 방이 아주 많을 때: 남은 코드 중에서
        return _rng.choice(free)
    raise RuntimeError("방 코드를 만들 수 없어요")


class _SendState:
    def __init__(self):
        self.q: deque = deque()
        self.task: Optional[asyncio.Task] = None


_SEND: Dict[object, _SendState] = {}


async def _pump(ws, st: _SendState) -> None:
    try:
        while st.q and not getattr(ws, "closed", False):
            text = st.q.popleft()
            try:
                await ws.send_text(text)
            except Exception:
                break
    finally:
        st.task = None


def send(ws, payload) -> None:
    """연결별 송신 큐: 느린 폰 하나가 다른 사람 처리를 막지 않게 (순서는 지켜요)."""
    if ws is None or getattr(ws, "closed", False):
        return
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    st = _SEND.get(ws)
    if st is None:
        st = _SEND[ws] = _SendState()
    # 상태(dkstate)는 최신 것만 의미 있음 → 쌓인 옛 상태는 버림
    if text.startswith('{"t":"dkstate"'):
        st.q = deque(x for x in st.q if not x.startswith('{"t":"dkstate"'))
    st.q.append(text)
    if len(st.q) > 64:
        st.q.popleft()
    if st.task is None or st.task.done():
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        st.task = loop.create_task(_pump(ws, st))


class _Bucket:
    def __init__(self, rate: float, cap: float, t: float):
        self.rate, self.cap, self.tokens, self.last = rate, cap, cap, t

    def take(self, t: float) -> bool:
        self.tokens = min(self.cap, self.tokens + max(0.0, t - self.last) * self.rate)
        self.last = t
        if self.tokens >= 1.0:
            self.tokens -= 1.0
            return True
        return False


_RATE: Dict[object, _Bucket] = {}


def allow_rate(ws, t_s: Optional[float] = None) -> bool:
    """메시지 속도 제한: 초당 8개(순간 20개까지). 넘치면 조용히 버림."""
    t_s = time.monotonic() if t_s is None else t_s
    b = _RATE.get(ws)
    if b is None:
        b = _RATE[ws] = _Bucket(8.0, 20.0, t_s)
    return b.take(t_s)


# ---------------------------------------------------------------- 글자 다듬기
def clean_label(raw, default: str) -> str:
    """라벨: 문자열만 · 제어문자 제거 · 공백 정리 · 12자(코드포인트) 제한 · 비면 기본값.
    화면은 textContent 로만 넣어요(HTML 해석 안 함)."""
    if not isinstance(raw, str):
        return default
    s = "".join(" " if ch.isspace() else ch for ch in raw)
    s = "".join(ch for ch in s if unicodedata.category(ch)[0] != "C" or ch == "‍")
    s = " ".join(s.split())
    s = s[:LABEL_MAX].strip()
    return s or default


def _int(val, default=None):
    if isinstance(val, bool) or val is None:
        return default
    if isinstance(val, int):
        return val
    if isinstance(val, float) and val.is_integer():
        return int(val)
    if isinstance(val, str) and val.strip().lstrip("-").isdigit() and len(val) < 6:
        return int(val)
    return default


# ---------------------------------------------------------------- 사다리
def make_ladder(n: int, rng=None) -> List[List[List[int]]]:
    """페이지 2장 · 페이지마다 가로줄 12~14줄.
    줄마다 [i, ...] = i열과 i+1열을 잇는 가로줄. 같은 줄에서 겹치지 않음(i, i+1 동시 금지),
    줄마다 최소 1개, 페이지마다 모든 열 사이에 최소 2개."""
    rng = rng or _rng
    n = max(MIN_N, min(MAX_N, int(n)))
    pages = []
    for _ in range(PAGES):
        rows_n = rng.randint(ROWS_MIN, ROWS_MAX)
        for _try in range(500):
            rows = []
            for _r in range(rows_n):
                row = []
                prev = -2
                order = list(range(n - 1))
                for i in order:
                    if i - prev > 1 and rng.random() < RUNG_P:
                        row.append(i)
                        prev = i
                if not row:
                    row.append(rng.randrange(n - 1))
                rows.append(row)
            cnt = [0] * (n - 1)
            for row in rows:
                for i in row:
                    cnt[i] += 1
            if min(cnt) >= MIN_PER_GAP:
                break
        else:   # 거의 안 생기지만, 모자란 열 사이를 빈 자리에 채워 넣어 규칙을 보장
            for i in range(n - 1):
                for row in rows:
                    if cnt[i] >= MIN_PER_GAP:
                        break
                    if i not in row and (i - 1) not in row and (i + 1) not in row:
                        row.append(i)
                        row.sort()
                        cnt[i] += 1
        pages.append(rows)
    return pages


def trace(pages, start: int) -> int:
    c = start
    for rows in pages:
        for row in rows:
            if c in row:
                c += 1
            elif (c - 1) in row:
                c -= 1
    return c


def check_ladder(pages, n: int) -> bool:
    if len(pages) != PAGES:
        return False
    for rows in pages:
        if not (ROWS_MIN <= len(rows) <= ROWS_MAX):
            return False
        cnt = [0] * (n - 1)
        for row in rows:
            if not row:
                return False
            s = set(row)
            if len(s) != len(row):
                return False
            for i in row:
                if not (0 <= i < n - 1) or (i + 1) in s:
                    return False
                cnt[i] += 1
        if n > 1 and min(cnt) < MIN_PER_GAP:
            return False
    return sorted(trace(pages, c) for c in range(n)) == list(range(n))


# ---------------------------------------------------------------- 상태
COLORS = 12


class Seat:
    def __init__(self, pid: str, name: str, order: int, color: int):
        self.pid = pid
        self.token = secrets.token_hex(12)
        self.name = name
        self.order = order
        self.color = color
        self.ws = None
        self.on = False
        self.disc_at = 0.0
        self.spec = False          # 시작 뒤 들어온 관전자
        self.pick: Optional[int] = None
        self.po = 0                # 몇 번째로 골랐나
        self.rnd = False           # 묻지마로 정해졌나

    def row(self) -> dict:
        d = {"id": self.pid, "n": self.name, "c": self.color, "on": 1 if self.on else 0}
        if self.spec:
            d["sp"] = 1
        if self.pick is not None:
            d["pk"] = self.pick
            d["po"] = self.po
            if self.rnd:
                d["rnd"] = 1
        return d


class DRoom:
    def __init__(self, code: str, game: str = "ladder"):
        self.code = code
        self.game = game
        self.seats: Dict[str, Seat] = {}
        self.host = ""
        self.counter = 0
        self.phase = "lobby"       # lobby / pick / reveal
        self.n = 4
        self.w = 1
        self.wl = DEFAULT_WIN
        self.ll = DEFAULT_LOSE
        self.multi = False
        self.pens: List[str] = [DEFAULT_WIN]
        self.ladder = None
        self.open_at = 0.0
        self.picks = 0
        self.round = 0
        # 비밀(공개 전 절대 밖으로 안 나감)
        self._bottom: Optional[List[str]] = None
        self._win: Optional[List[bool]] = None
        self.reveal_at = 0.0
        self.reveal = None         # 공개 뒤에만 채움
        self.empty_since = now()
        self.host_lost_at = 0.0
        self.notice = ""

    # ---- 명단
    def players(self) -> List[Seat]:
        return sorted([s for s in self.seats.values() if not s.spec], key=lambda s: s.order)

    def specs(self) -> List[Seat]:
        return [s for s in self.seats.values() if s.spec]

    def free_color(self) -> int:
        used = {s.color for s in self.seats.values() if not s.spec}
        for c in range(COLORS):
            if c not in used:
                return c
        return len(self.seats) % COLORS

    # ---- 설정
    def fix_settings(self) -> None:
        self.n = max(MIN_N, min(MAX_N, self.n))
        self.w = max(1, min(self.n - 1, self.w))
        pens = [clean_label(p, self.wl) for p in self.pens[:self.w]]
        while len(pens) < self.w:
            pens.append(PRESETS[len(pens) % len(PRESETS)] if self.multi else self.wl)
        self.pens = pens

    def win_labels(self) -> List[str]:
        return list(self.pens) if self.multi else [self.wl] * self.w

    def settings(self) -> dict:
        return {"n": self.n, "w": self.w, "wl": self.wl, "ll": self.ll, "multi": 1 if self.multi else 0, "pens": list(self.pens)}

    # ---- 판
    def deal(self) -> None:
        """새 사다리 + 새 라벨 배치(비밀)."""
        self.ladder = make_ladder(self.n)
        labels = [(lab, True) for lab in self.win_labels()] + [(self.ll, False)] * (self.n - self.w)
        _rng.shuffle(labels)
        self._bottom = [x[0] for x in labels]
        self._win = [x[1] for x in labels]
        self.reveal = None
        self.round += 1

    def start_pick(self) -> None:
        self.deal()
        for s in self.seats.values():
            s.pick = None
            s.po = 0
            s.rnd = False
        self.picks = 0
        self.phase = "pick"
        self.open_at = now() + COUNTDOWN_MS

    def all_picked(self) -> bool:
        ps = self.players()
        return bool(ps) and all(s.pick is not None for s in ps)

    def do_reveal(self, lead: float = REVEAL_LEAD_MS) -> None:
        res = []
        for s in self.players():
            end = trace(self.ladder, s.pick)
            res.append({"id": s.pid, "s": s.pick, "e": end, "l": self._bottom[end], "w": 1 if self._win[end] else 0})
        self.reveal = {"bottom": list(self._bottom), "win": [1 if x else 0 for x in self._win], "res": res}
        self.phase = "reveal"
        self.reveal_at = now() + lead

    def reveal_dur(self) -> int:
        return REVEAL_PAGE_MS * PAGES + REVEAL_TURN_MS + REVEAL_TAIL_MS

    def state_msg(self) -> dict:
        t = now()
        d = {"t": "dkstate", "g": self.game, "code": self.code, "host": self.host, "phase": self.phase,
             "set": self.settings(), "round": self.round,
             "players": [s.row() for s in self.players()],
             "specs": len(self.specs()), "max": MAX_N, "presets": list(PRESETS)}
        if self.notice:
            d["notice"] = self.notice
        if self.phase in ("pick", "reveal") and self.ladder is not None:
            d["lad"] = self.ladder
        if self.phase == "pick":
            d["openIn"] = int(self.open_at - t)
        if self.phase == "reveal" and self.reveal is not None:
            d["rv"] = dict(self.reveal, el=int(t - self.reveal_at), dur=self.reveal_dur(),
                           page=REVEAL_PAGE_MS, turn=REVEAL_TURN_MS)
        return d

    def push(self) -> None:
        msg = json.dumps(self.state_msg(), ensure_ascii=False, separators=(",", ":"))
        for s in self.seats.values():
            if s.ws is not None:
                send(s.ws, msg)
        self.notice = ""


# ---------------------------------------------------------------- 메시지 처리
def err(ws, code: str, msg: str = "", **kw) -> None:
    d = {"t": "dkerr", "code": code, "msg": msg}
    d.update(kw)
    send(ws, d)


def _ensure_loop() -> None:
    global _loop_task
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return
    if _loop_task is None or _loop_task.done():
        _loop_task = asyncio.ensure_future(main_loop())


def _attach(ws, room: DRoom, seat: Seat) -> None:
    old = seat.ws
    if old is not None and old is not ws:
        CONN.pop(old, None)
        send(old, {"t": "dkerr", "code": "moved", "msg": "다른 화면에서 같은 자리로 들어왔어요"})
    seat.ws = ws
    seat.on = True
    seat.disc_at = 0.0
    CONN[ws] = (room.code, seat.pid)
    if room.host == seat.pid:
        room.host_lost_at = 0.0


def _pick_host(room: DRoom) -> str:
    on = [s for s in room.players() if s.on] or [s for s in room.seats.values() if s.on]
    if on:
        return on[0].pid
    ps = room.players()
    return ps[0].pid if ps else ""


def _remove(room: DRoom, seat: Seat) -> None:
    room.seats.pop(seat.pid, None)
    if seat.ws is not None:
        CONN.pop(seat.ws, None)
    seat.ws = None
    if room.host == seat.pid:
        room.host = _pick_host(room)
        room.host_lost_at = 0.0
    if not room.seats:
        ROOMS.pop(room.code, None)
        log.info("[술게임관 %s] 방 정리 (모두 나감)", room.code)


def _rand_pick(room: DRoom, seat: Seat) -> bool:
    taken = {s.pick for s in room.players() if s.pick is not None}
    free = [c for c in range(room.n) if c not in taken]
    if not free:
        return False
    _set_pick(room, seat, _rng.choice(free), True)
    return True


def _set_pick(room: DRoom, seat: Seat, col: int, rnd: bool) -> None:
    room.picks += 1
    seat.pick = col
    seat.po = room.picks
    seat.rnd = rnd


def _after_pick(room: DRoom) -> None:
    if room.all_picked():
        room.do_reveal()
        log.info("[술게임관 %s] 공개 (%d명)", room.code, len(room.players()))
    room.push()


async def handle(ws, msg: dict) -> None:
    _ensure_loop()
    handle_sync(ws, msg)


def handle_sync(ws, msg: dict) -> None:
    """모든 처리는 await 없이 한 번에 끝나요 → 같은 칸을 동시에 골라도 먼저 처리된 쪽만 잡아요."""
    t = msg.get("t")
    if not isinstance(t, str):
        return
    if not allow_rate(ws):
        return
    cur = CONN.get(ws)
    room = ROOMS.get(cur[0]) if cur else None
    seat = room.seats.get(cur[1]) if (room and cur) else None

    if t == "dkjoin":
        g = msg.get("g") or "ladder"
        if g not in GAMES:
            return err(ws, "bad_game", "아직 없는 게임이에요")
        if seat is not None:
            _remove(room, seat)
            CONN.pop(ws, None)
        code = msg.get("room")
        code = code.strip() if isinstance(code, str) else ""
        name = _clean_name(msg.get("name"))[:NAME_MAX]
        if code:
            room = ROOMS.get(code)
            if room is None:
                return err(ws, "no_room", "방을 찾을 수 없어요. 방 코드를 다시 확인해 주세요")
        else:
            room = DRoom(new_code(), g)
            ROOMS[room.code] = room
            log.info("[술게임관 %s] 새 방 (%s)", room.code, g)
        late = room.phase != "lobby"
        if late:
            if len(room.specs()) >= SPEC_MAX:
                return err(ws, "started", "이미 시작됐어요. 이번 판이 끝나고 대기실로 돌아오면 들어올 수 있어요")
        elif len(room.players()) >= MAX_N:
            return err(ws, "full", f"방이 꽉 찼어요 (최대 {MAX_N}명)")
        used = {s.name for s in room.seats.values()}
        base, k = name, 2
        while name in used:
            name = (base[:NAME_MAX - len(str(k))] + str(k))
            k += 1
        room.counter += 1
        seat = Seat(secrets.token_hex(5), name, room.counter, room.free_color())
        seat.spec = late
        room.seats[seat.pid] = seat
        if not late and len(room.players()) > room.n:
            room.n = min(MAX_N, len(room.players()))
            room.fix_settings()
        if not room.host or room.host not in room.seats:
            room.host = seat.pid
        _attach(ws, room, seat)
        send(ws, {"t": "dkjoined", "pid": seat.pid, "token": seat.token, "code": room.code, "name": seat.name, "g": room.game})
        if late:
            send(ws, {"t": "dkerr", "code": "started", "msg": "이미 시작됐어요. 이번 판은 구경하고, 대기실로 돌아오면 함께해요"})
        room.notice = f"{seat.name}님이 들어왔어요"
        room.push()
        return

    if t == "dkrejoin":
        code, pid, tok = msg.get("room"), msg.get("pid"), msg.get("token")
        room = ROOMS.get(code) if isinstance(code, str) else None
        seat = room.seats.get(pid) if (room and isinstance(pid, str)) else None
        ok = (seat is not None and isinstance(tok, str) and len(tok) == len(seat.token)
              and tok.isascii() and secrets.compare_digest(seat.token, tok))
        if not ok:
            return err(ws, "no_seat", "방이 없어졌거나 자리가 정리됐어요. 다시 들어와 주세요")
        _attach(ws, room, seat)
        send(ws, {"t": "dkjoined", "pid": seat.pid, "token": seat.token, "code": room.code, "name": seat.name, "g": room.game, "re": 1})
        room.push()
        return

    if room is None or seat is None:
        return err(ws, "no_room", "먼저 방에 들어와 주세요")
    is_host = room.host == seat.pid

    if t == "dkset":
        if not is_host:
            return err(ws, "not_host", "방장만 바꿀 수 있어요")
        if room.phase != "lobby":
            return err(ws, "bad_phase", "게임 중에는 설정을 바꿀 수 없어요")
        n = _int(msg.get("n"), room.n)
        w = _int(msg.get("w"), room.w)
        if not isinstance(n, int) or not isinstance(w, int):
            return err(ws, "bad_input")
        n = max(MIN_N, min(MAX_N, n))
        if n < len(room.players()):
            n = len(room.players())
            room.notice = f"이미 {n}명이 있어서 인원수를 {n}명보다 줄일 수 없어요"
        room.n = n
        room.w = w
        if "wl" in msg:
            room.wl = clean_label(msg.get("wl"), DEFAULT_WIN)
        if "ll" in msg:
            room.ll = clean_label(msg.get("ll"), DEFAULT_LOSE)
        if "multi" in msg:
            room.multi = bool(msg.get("multi"))
        pens = msg.get("pens")
        if isinstance(pens, list):
            room.pens = [clean_label(p, room.wl) for p in pens[:MAX_N]]
        room.fix_settings()
        room.push()
    elif t == "dkkick":
        if not is_host:
            return err(ws, "not_host", "방장만 뺄 수 있어요")
        if room.phase != "lobby":
            return err(ws, "bad_phase", "게임이 시작된 뒤에는 뺄 수 없어요")
        target = room.seats.get(msg.get("pid")) if isinstance(msg.get("pid"), str) else None
        if target is None or target is seat:
            return err(ws, "bad_input")
        tw = target.ws
        _remove(room, target)
        if tw is not None:
            send(tw, {"t": "dkkicked", "msg": "방장이 자리를 정리했어요"})
        room.notice = f"{target.name}님을 뺐어요"
        room.push()
    elif t == "dkstart":
        if not is_host:
            return err(ws, "not_host", "방장만 시작할 수 있어요")
        if room.phase != "lobby":
            return err(ws, "bad_phase", "이미 시작했어요")
        cnt = len(room.players())
        if cnt < MIN_N:
            return err(ws, "need_players", "2명 이상 있어야 시작할 수 있어요")
        if cnt < room.n:
            if not msg.get("now"):
                return err(ws, "need_players", f"아직 {cnt}/{room.n}명이에요")
            room.n = cnt
            room.fix_settings()
        room.start_pick()
        log.info("[술게임관 %s] 시작 %d명 · 당첨 %d", room.code, room.n, room.w)
        room.push()
    elif t == "dkpick":
        if room.phase != "pick" or seat.spec:
            return err(ws, "bad_phase", "지금은 고를 수 없어요")
        if now() < room.open_at - 150:
            return err(ws, "not_open", "아직 열리지 않았어요")
        if seat.pick is not None:
            return err(ws, "already", "이미 골랐어요")
        col = _int(msg.get("col"))
        if not isinstance(col, int) or not 0 <= col < room.n:
            return err(ws, "bad_input")
        if msg.get("r") is not None and msg.get("r") != room.round:
            return err(ws, "stale", "판이 바뀌었어요")
        if any(s.pick == col for s in room.players()):
            send(ws, {"t": "dkerr", "code": "taken", "msg": "방금 다른 분이 먼저 골랐어요", "col": col})
            room.push()
            return
        _set_pick(room, seat, col, False)
        _after_pick(room)
    elif t == "dkrand":
        if room.phase != "pick" or seat.spec:
            return err(ws, "bad_phase", "지금은 고를 수 없어요")
        if now() < room.open_at - 150:
            return err(ws, "not_open", "아직 열리지 않았어요")
        if seat.pick is not None:
            return err(ws, "already", "이미 골랐어요")
        _rand_pick(room, seat)
        _after_pick(room)
    elif t == "dkrandall":
        if not is_host:
            return err(ws, "not_host", "방장만 할 수 있어요")
        if room.phase != "pick":
            return err(ws, "bad_phase", "지금은 할 수 없어요")
        if now() < room.open_at - 150:
            return err(ws, "not_open", "아직 열리지 않았어요")
        rest = [s for s in room.players() if s.pick is None]
        _rng.shuffle(rest)
        for s in rest:
            _rand_pick(room, s)
        room.notice = "남은 분은 묻지마로 정했어요"
        _after_pick(room)
    elif t in ("dkagain", "dkshuffle", "dklobby"):
        if not is_host:
            return err(ws, "not_host", "방장만 할 수 있어요")
        if t != "dklobby" and room.phase != "reveal":
            return err(ws, "bad_phase", "결과가 나온 뒤에 할 수 있어요")
        if t == "dkagain":
            room.start_pick()
        elif t == "dkshuffle":
            room.deal()
            room.do_reveal(lead=1200)
        else:
            room.phase = "lobby"
            room.ladder = None
            room._bottom = room._win = None
            room.reveal = None
            for s in list(room.seats.values()):
                s.pick = None
                s.po = 0
                s.rnd = False
            # 관전자는 자리가 있으면 참가자로
            for s in sorted(room.specs(), key=lambda x: x.order):
                if len(room.players()) < MAX_N:
                    s.spec = False
                    s.color = room.free_color()
            if len(room.players()) > room.n:
                room.n = len(room.players())
            room.fix_settings()
        room.push()
    elif t == "dkleave":
        CONN.pop(ws, None)
        if room.phase == "lobby" or seat.spec:
            _remove(room, seat)
        else:   # 판 중에는 자리를 남김(방장이 묻지마로 정리 가능)
            seat.ws = None
            seat.on = False
            seat.disc_at = now()
            if room.host == seat.pid:
                room.host = _pick_host(room)
        send(ws, {"t": "dkleft"})
        if room.code in ROOMS:
            room.push()
    else:
        err(ws, "bad_input")


def on_close(ws) -> None:
    _RATE.pop(ws, None)
    st = _SEND.pop(ws, None)
    if st is not None:
        st.q.clear()
        if st.task is not None and not st.task.done():
            st.task.cancel()
    cur = CONN.pop(ws, None)
    if not cur:
        return
    room = ROOMS.get(cur[0])
    seat = room.seats.get(cur[1]) if room else None
    if seat is None or seat.ws is not ws:
        return
    seat.ws = None
    seat.on = False
    seat.disc_at = now()
    if room.host == seat.pid:
        room.host_lost_at = now()
    log.info("[술게임관 %s] 연결 끊김: %s", room.code, seat.name)
    room.push()


def housekeeping(t: float) -> None:
    for code in list(ROOMS):
        room = ROOMS.get(code)
        if room is None:
            continue
        changed = False
        if room.host_lost_at and t - room.host_lost_at >= HOST_HANDOVER_MS:
            h = room.seats.get(room.host)
            if h is None or not h.on:
                nh = _pick_host(room)
                if nh and nh != room.host and room.seats[nh].on:
                    room.host = nh
                    room.notice = f"{room.seats[nh].name}님이 방장이 됐어요"
                    room.host_lost_at = 0.0
                    changed = True
            else:
                room.host_lost_at = 0.0
        for s in list(room.seats.values()):
            if not s.on and s.disc_at and t - s.disc_at > SEAT_KEEP_MS and (room.phase == "lobby" or s.spec):
                _remove(room, s)
                changed = True
        if code not in ROOMS:
            continue
        if any(s.on for s in room.seats.values()):
            room.empty_since = t
        elif t - room.empty_since > ROOM_EMPTY_MS:
            ROOMS.pop(code, None)
            log.info("[술게임관 %s] 방 정리 (접속 0명)", code)
            continue
        if changed:
            room.push()


async def main_loop() -> None:
    while True:
        await asyncio.sleep(1.0)
        if not ROOMS:
            continue
        try:
            housekeeping(now())
        except Exception:
            log.exception("[술게임관] 정리 오류")

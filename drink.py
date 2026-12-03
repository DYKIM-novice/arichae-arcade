"""아리채 오락실 · 술게임관 (메시지 접두사 dk) — 첫 게임 '술자리 사다리게임'(g = "ladder")

서버 권위: 방·자리·사다리·결과는 모두 여기서 정해요. 클라이언트는 보여 주기만 해요.
- 방 코드 4자리(허브 방·포트리스관 방과 겹치지 않음, server.py 가 bind 로 기존 코드 목록을 넘겨줌)
- 사다리 가로줄(lad = 페이지마다 [{i, y}], v2 불규칙 높이)은 선택 단계부터 보내도 되지만, 아래 칸 라벨 배치(bottom)와 결과(res)는
  모두 고른 뒤 공개 중 '구슬 도착 3초 전'(v3 REVEAL_RES_LEAD_MS)에만 보내요. 그 전 상태 메시지 어디에도 들어가지 않아요(tools/drink_test.py 가 검사).
- v3 공개 시간표(reveal_at 기준): 1페이지 4.6초 → 넘김 1.1초 → 2페이지 4.6초 = 도착(arrive) → 바닥 칸 한 칸씩 뒤집기(flip_total_ms)
  → 결과 표 여유 1.2초 = reveal_dur. rv 에 arrive·flip 을 실어 클라가 같은 값을 써요.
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
MIN_PER_GAP = 4            # 페이지마다 열 사이 가로줄 최소 개수
MIN_DY = 0.036             # 같은/붙은 열 사이 가로줄의 최소 세로 간격(페이지 높이 비율)
Y_MARGIN = 0.03            # 페이지 위·아래 끝은 비움(경계 이음이 헷갈리지 않게)
Y_ROUND = 0.0001           # 소수 4자리 반올림 여유
COUNTDOWN_MS = 3000        # 선택 열리기 전 3·2·1
REVEAL_LEAD_MS = 1500      # 공개 전 '모두 골랐어요!' 여유
REVEAL_PAGE_MS = 4600      # 한 페이지 내려가는 시간
REVEAL_TURN_MS = 1100      # '2페이지로!' 넘김
REVEAL_RES_LEAD_MS = 3000  # v3: 라벨 배치·결과는 구슬 도착 3초 전에 보냄(늦은 폰도 도착 순간 바로 뒤집기 시작)
FLIP_SLOT_MS = 300         # v3: 바닥 칸 하나 뒤집는 시간(클라 ladder.js slotFlip 과 같은 공식)
FLIP_WIN_MS = 720          #     당첨 칸은 멈춰서 번쩍(경고음)
FLIP_PAD_MS = 80
REVEAL_SHEET_MS = 1200     # v3: 마지막 칸이 뒤집힌 뒤 결과 표·다시하기까지 여유(표는 약 0.5초 뒤 열림)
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


def wall_ms() -> float:
    """pong·공개 시각과 같은 벽시계(초 단위 밀리초). 기기 시계 보정용."""
    return time.time() * 1000.0


def who(name: object) -> str:
    """'님'이 이미 붙은 닉네임에 '님'을 한 번만 붙임."""
    n = " ".join(str(name or "").split()) or "방장"
    return n if n.endswith("님") else n + "님"


def flip_total_ms(win) -> int:
    """바닥 칸을 한 칸씩 뒤집는 총 시간: 칸마다 300ms, 당첨 칸은 720ms, +80 (클라 ladder.js flipTotal 과 같음).
    win 은 칸별 당첨 목록 또는 (n, w) 튜플."""
    if isinstance(win, tuple):
        n, w = win
        return n * FLIP_SLOT_MS + w * (FLIP_WIN_MS - FLIP_SLOT_MS) + FLIP_PAD_MS
    return sum(FLIP_WIN_MS if x else FLIP_SLOT_MS for x in win) + FLIP_PAD_MS


def arrive_ms() -> int:
    """공개 시작(reveal_at)부터 구슬이 바닥에 닿기까지: 1페이지 + 넘김 + 2페이지."""
    return PAGES * REVEAL_PAGE_MS + REVEAL_TURN_MS


def col_count(n: int) -> int:
    """2명은 가운데 여분 세로줄 2개를 둬서, 가로줄 개수의 홀짝만으로 결과가 정해지지 않게 함."""
    n = max(MIN_N, min(MAX_N, int(n)))
    return 4 if n == 2 else n


def start_slots(n: int) -> List[int]:
    n = max(MIN_N, min(MAX_N, int(n)))
    return [0, 3] if n == 2 else list(range(n))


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


# ---------------------------------------------------------------- 사다리 (v2: 불규칙 높이)
# 페이지마다 가로줄 목록 [{"i": 열 사이, "y": 0~1}] · y=0 페이지 위(시작/이음), y=1 페이지 아래.
# 격자(줄 번호)가 없어요: 서버가 높이를 정하고, 클라이언트는 그 y 로만 그려요.
# 최소 세로 간격 MIN_DY: 같은 열 사이끼리, 붙은 열 사이(i 와 i±1)끼리 이만큼 떨어짐 → T자·십자 없음.
#   340×600 고르기 화면 사다리 영역(약 280px)·12열에서도 가로줄 사이가 약 10px 안팎이 되게 정함.
def rung_range(n: int):
    """페이지마다 가로줄 개수 범위: n=2 → 18~21, n=6 → 30~34, n=12 → 49~53."""
    n = max(MIN_N, min(MAX_N, int(n)))
    lo = max(18, int(14 + 3.2 * (n - 1)))
    return lo, lo + (3 if n == 2 else 4)


def _page_rungs(n: int, rng) -> Optional[List[dict]]:
    """한 페이지. 순서를 섞어 '빽빽한 최소 배치'를 만든 뒤 남는 높이를 난수로 나눠 줌(실패하면 None)."""
    lo, hi = rung_range(n)
    k = rng.randint(lo, hi)
    gaps = col_count(n) - 1
    seq = [i for i in range(gaps) for _ in range(MIN_PER_GAP)]
    while len(seq) < k:
        seq.append(rng.randrange(gaps))
    rng.shuffle(seq)
    span = 1.0 - 2 * Y_MARGIN
    # 빽빽한 배치: 충돌(같은·붙은 열 사이)하는 앞 가로줄보다 MIN_DY 아래
    last = [-1e9] * gaps
    tight = []
    for i in seq:
        t = 0.0
        for j in (i - 1, i, i + 1):
            if 0 <= j < gaps and last[j] > -1e8:
                t = max(t, last[j] + MIN_DY + 2 * Y_ROUND)
        if tight:   # 순서만 지킴(안 붙은 열 사이는 비슷한 높이도 괜찮음)
            t = max(t, tight[-1])
        tight.append(t)
        last[i] = t
    slack = span - max(tight) - 2 * Y_ROUND
    if slack < span * 0.12:
        return None
    # 남는 높이를 나눔: 순서대로 커지는 난수 → 규칙을 깨지 않음
    offs = sorted(rng.random() * slack for _ in seq)
    rungs = [{"i": i, "y": round(Y_MARGIN + Y_ROUND + t + o, 4)} for i, t, o in zip(seq, tight, offs)]
    rungs.sort(key=lambda r: (r["y"], r["i"]))
    return rungs


def _spacing_ok(rungs: List[dict], n: int) -> bool:
    """같은 열 사이·붙은 열 사이 가로줄끼리 세로로 MIN_DY 이상(같은 높이에서 양옆이 동시에 갈리지 않음)."""
    for a in range(len(rungs)):
        ra = rungs[a]
        for b in range(a + 1, len(rungs)):
            rb = rungs[b]
            if abs(ra["i"] - rb["i"]) <= 1 and abs(ra["y"] - rb["y"]) < MIN_DY - 1e-9:
                return False
    return True


def ladder_map(pages, n: int) -> List[int]:
    return [trace(pages, c, n) for c in range(n)]


def fixed_ok(pages, n: int) -> bool:
    """'가짜 사다리' 막기: 시작 칸 그대로 내려가는 칸이 n//3 개 이하(n>=3)."""
    if n < 3:
        return True
    m = ladder_map(pages, n)
    return sum(1 for c in range(n) if m[c] == c) <= n // 3


def make_ladder(n: int, rng=None) -> List[List[dict]]:
    """페이지 2장 · 페이지마다 불규칙 높이 가로줄(rung_range) · 간격 규칙·순열·가짜 사다리 아님."""
    rng = rng or _rng
    n = max(MIN_N, min(MAX_N, int(n)))
    for _try in range(400):
        pages = []
        for _p in range(PAGES):
            page = None
            for _t in range(200):
                page = _page_rungs(n, rng)
                if page is not None and _spacing_ok(page, n):
                    break
                page = None
            if page is None:
                break
            pages.append(page)
        if len(pages) == PAGES and check_ladder(pages, n) and fixed_ok(pages, n):
            return pages
    raise RuntimeError("사다리를 만들 수 없어요")


def trace(pages, start: int, n: int = None) -> int:
    """start 는 사람 칸(0..n-1). 내부 세로줄은 col_count/start_slots 를 따름."""
    if n is None:
        # 옛 호출 호환: 세로줄 수를 가로줄 i 로 추정
        mx = 0
        for rungs in pages:
            for r in rungs:
                mx = max(mx, int(r["i"]) + 1)
        n = 2 if mx >= 3 else mx + 1
    slots = start_slots(n)
    c = slots[start]
    for rungs in pages:
        for r in sorted(rungs, key=lambda r: r["y"]):
            if r["i"] == c:
                c += 1
            elif r["i"] == c - 1:
                c -= 1
    if c not in slots:
        raise ValueError("사다리가 시작 칸이 아닌 줄에서 끝났어요")
    return slots.index(c)


def check_ladder(pages, n: int) -> bool:
    if not isinstance(pages, list) or len(pages) != PAGES:
        return False
    lo, _hi = rung_range(n)
    gaps = col_count(n) - 1
    for rungs in pages:
        if len(rungs) < lo:
            return False
        cnt = [0] * gaps
        for r in rungs:
            i, y = r.get("i"), r.get("y")
            if not isinstance(i, int) or not 0 <= i < gaps or not isinstance(y, (int, float)) or not 0.0 < float(y) < 1.0:
                return False
            cnt[i] += 1
        if min(cnt) < MIN_PER_GAP:
            return False
        if not _spacing_ok(rungs, n):
            return False
    try:
        ends = [trace(pages, c, n) for c in range(n)]
    except ValueError:
        return False
    return sorted(ends) == list(range(n))


def win_block(win: List[bool]) -> bool:
    """당첨 칸이 모두 한 덩어리로 붙어 있나(당첨 2개 이상일 때만 의미)."""
    pos = [k for k, w in enumerate(win) if w]
    return len(pos) >= 2 and pos[-1] - pos[0] + 1 == len(pos)


def min_win_gap(win: List[bool]) -> int:
    pos = [k for k, w in enumerate(win) if w]
    return min((b - a for a, b in zip(pos, pos[1:])), default=len(win))


def cyclic_arc(win: List[bool]) -> bool:
    """당첨 칸이 '원형으로 이어 봤을 때' 한 덩어리인가(0 과 n-1 도 이웃으로 봄)."""
    n, pos = len(win), [k for k, w in enumerate(win) if w]
    if len(pos) < 2:
        return False
    if len(pos) >= n - 1:
        return True
    # 원형 덩어리 = 당첨→꽝으로 바뀌는 곳이 정확히 한 번
    return sum(1 for k in range(n) if win[k] and not win[(k + 1) % n]) == 1


def cyclic_adjacent(win: List[bool]) -> bool:
    n = len(win)
    return any(win[k] and win[(k + 1) % n] for k in range(n))


def spread_ok(win: List[bool]) -> bool:
    """편중 방지 조건(v3). 조건이 모두 '돌려도 같은' 성질이라, 통과한 배치 중 무작위로 뽑으면 모든 칸의 당첨 확률이 똑같아요(w/n).
    - 당첨 2개 이상: 원형으로 봐도 한 덩어리가 아님(→ 일렬 한 덩어리도 당연히 아님)
    - 당첨이 칸의 1/3 이하이고 6칸 이상: 원형으로 이웃한 당첨도 없음(더 흩어지게)"""
    pos = sum(1 for w in win if w)
    if pos < 2:
        return True
    if cyclic_arc(win):
        return False
    if len(win) >= 6 and pos * 3 <= len(win) and cyclic_adjacent(win):
        return False
    return True


def spread_labels(labels: List[tuple], rng=None) -> List[tuple]:
    """편중 방지 섞기(서버에서만, v3): 조건(spread_ok)을 통과할 때까지 다시 섞기(거절 표본).
    v2 는 '최소 간격이 가장 큰 후보'를 골라 양 끝 칸(0, n-1)이 과대 선택됐어요.
    당첨이 n-1 개(꽝 1개)면 원형 조건을 만족할 수 없어 '일렬 한 덩어리 금지'만 → 양 끝은 늘 당첨(피할 수 없음)."""
    rng = rng or _rng
    cur = list(labels)
    w = sum(1 for x in cur if x[1])
    if 2 <= w <= len(cur) - 2:
        for _ in range(2000):
            rng.shuffle(cur)
            if spread_ok([x[1] for x in cur]):
                return cur
    for _ in range(2000):
        rng.shuffle(cur)
        if not win_block([x[1] for x in cur]):
            return cur
    return cur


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
        self.rate = 1              # v3.1: 공개 배속(1 또는 2). 같은 방 두 번째 판부터
        self.rate_from = None      # 배속이 바뀐 서버 시각(now). None 이면 공개 시작부터 rate
        self.rate_from_wall = None
        self.fast_pref = False     # 다음 공개를 빨리 보기로
        self.games_done = 0        # 연출이 한 번이라도 끝난 판 수(로비에서도 canFast 유지)
        self.skipped = False       # 방장이 결과로 건너뜀(모든 기기가 같은 시각에 표로)
        self.skip_el = None
        # 비밀(공개 전 절대 밖으로 안 나감)
        self._bottom: Optional[List[str]] = None
        self._win: Optional[List[bool]] = None
        self.reveal_at = 0.0
        self.reveal_at_wall = 0.0
        self._pushed_res = False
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
        labels = spread_labels(labels)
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
            end = trace(self.ladder, s.pick, self.n)
            res.append({"id": s.pid, "s": s.pick, "e": end, "l": self._bottom[end], "w": 1 if self._win[end] else 0})
        self.reveal = {"bottom": list(self._bottom), "win": [1 if x else 0 for x in self._win], "res": res}
        self.phase = "reveal"
        self.reveal_at = now() + lead
        self.reveal_at_wall = wall_ms() + lead
        # 두 번째 판부터, 방장이 켜 두었으면 처음부터 2배속(모든 기기가 같은 rate 를 씀)
        self.skipped = False
        self.skip_el = None
        self.rate = 2 if (self.fast_pref and self.round >= 2) else 1
        if self.rate > 1:
            self.rate_from = self.reveal_at
            self.rate_from_wall = self.reveal_at_wall
        else:
            self.rate_from = None
            self.rate_from_wall = None
        self._pushed_res = False
        _arm_result_push(self)

    def flip_ms(self) -> int:
        """한 칸씩 뒤집는 시간(당첨 개수만 쓰므로 공개 전에 보내도 배치는 안 샘)."""
        if self._win is not None:
            return flip_total_ms(self._win)
        return flip_total_ms((self.n, self.w))

    def reveal_dur(self) -> int:
        """공개 전체: 구슬 도착 + 한 칸씩 뒤집기 + 결과 표 여유. 이 뒤에만 다시하기·섞기·대기실."""
        return arrive_ms() + self.flip_ms() + REVEAL_SHEET_MS

    def visual_el(self, t: Optional[float] = None) -> float:
        """공개 연출이 본 경과 ms. 배속 2는 rate_from 이후부터 두 배로 흐른다(그 순간은 점프 없음).
        rate_from 이 공개 시작(reveal_at)보다 앞이어도(대기 구간에서 켠 경우) 같은 공식이다.
        방장이 건너뛰면 skip_el(연출 끝)로 맞추어 모든 기기가 같은 결과 표를 본다."""
        t = now() if t is None else t
        rate = getattr(self, "rate", 1) or 1
        rf = getattr(self, "rate_from", None)
        if rate <= 1 or rf is None:
            el = t - self.reveal_at
        else:
            pre = rf - self.reveal_at
            el = (t - self.reveal_at) if t <= rf else pre + (t - rf) * rate
        if getattr(self, "skipped", False) and self.skip_el is not None:
            return max(el, self.skip_el)
        return el

    def real_when(self, visual: float) -> float:
        """연출 경과가 visual 이 되는 서버 시각. 배속이 바뀌면 그만큼 앞당겨진다."""
        rate = getattr(self, "rate", 1) or 1
        rf = getattr(self, "rate_from", None)
        if rate <= 1 or rf is None:
            return self.reveal_at + visual
        pre = rf - self.reveal_at
        if visual <= pre:
            return self.reveal_at + visual
        return rf + (visual - pre) / rate

    def allows_fast(self) -> bool:
        """방장은 공개 중(첫 판 포함) 빠르게/건너뛰기, 한 판이 끝난 뒤에는 다음 판 빠르게 선호."""
        if self.phase == "reveal" and self.reveal is not None:
            return True
        if self.round >= 2 or getattr(self, "games_done", 0) >= 1:
            return True
        return self.reveal_ended()

    def reveal_ended(self, t: Optional[float] = None) -> bool:
        t = now() if t is None else t
        return self.phase == "reveal" and self.visual_el(t) >= self.reveal_dur() - 20

    def results_at(self) -> float:
        """결과를 보내는 실제 시각: 구슬 도착(연출 기준) REVEAL_RES_LEAD_MS(3초) 전."""
        return self.real_when(arrive_ms() - REVEAL_RES_LEAD_MS)

    def results_due(self, t: Optional[float] = None) -> bool:
        t = now() if t is None else t
        return self.phase == "reveal" and self.reveal is not None and self.visual_el(t) >= arrive_ms() - REVEAL_RES_LEAD_MS - 20

    def state_msg(self) -> dict:
        t = now()
        d = {"t": "dkstate", "g": self.game, "code": self.code, "host": self.host, "phase": self.phase,
             "set": self.settings(), "round": self.round,
             "fast": 1 if getattr(self, "fast_pref", False) or getattr(self, "rate", 1) > 1 else 0,
             "canFast": 1 if self.allows_fast() else 0,
             "players": [s.row() for s in self.players()],
             "specs": len(self.specs()), "max": MAX_N, "presets": list(PRESETS)}
        if self.notice:
            d["notice"] = self.notice
        if self.phase in ("pick", "reveal") and self.ladder is not None:
            d["lad"] = self.ladder
            d["cols"] = col_count(self.n)
            d["slots"] = start_slots(self.n)
        if self.phase == "pick":
            d["openIn"] = int(self.open_at - t)
        if self.phase == "reveal" and self.reveal is not None:
            rv = {"el": int(t - self.reveal_at), "at": int(self.reveal_at_wall),
                  "dur": self.reveal_dur(), "page": REVEAL_PAGE_MS, "turn": REVEAL_TURN_MS,
                  "arrive": arrive_ms(), "flip": self.flip_ms(),
                  "rate": int(getattr(self, "rate", 1) or 1)}
            if getattr(self, "rate_from_wall", None) is not None and rv["rate"] > 1:
                rv["rateFrom"] = int(self.rate_from_wall)
                # 전환 순간의 연출 경과(점프 없음). 클라는 서버 벽시계 오프셋으로 이후 경과를 계산(pong 불필요).
                rv["rateFromEl"] = int(round(self.rate_from - self.reveal_at))
            if getattr(self, "skipped", False):
                rv["skip"] = 1
                rv["el"] = int(self.visual_el(t))
            if self.results_due(t):
                rv.update(self.reveal)
            d["rv"] = rv
        return d

    def push(self) -> None:
        msg = json.dumps(self.state_msg(), ensure_ascii=False, separators=(",", ":"))
        for s in self.seats.values():
            if s.ws is not None:
                send(s.ws, msg)
        self.notice = ""


def _arm_result_push(room: "DRoom") -> None:
    """구슬 도착 3초 전에 결과 메시지를 한 번 밀어 줌(테스트는 시계만 앞서면 state_msg 로 확인).
    섞기로 공개가 다시 시작되면 옛 타이머는 round 가 달라 아무것도 안 함."""
    when = room.results_at()
    delay = (when - now()) / 1000.0
    rnd = room.round
    async def later():
        await asyncio.sleep(max(0.0, delay) + 0.02)
        if room.round == rnd and room.phase == "reveal" and room.reveal and not getattr(room, "_pushed_res", False) and room.results_due():
            room._pushed_res = True
            room.push()
    try:
        asyncio.get_running_loop().create_task(later())
    except RuntimeError:
        pass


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
        room.notice = f"{who(seat.name)}이 들어왔어요"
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
    elif t == "dkfast":
        # v3.1: 방장만. 공개 중이면 모든 기기가 같은 시각부터 2배속(결과 시각은 visual_el 로 맞춤).
        if not is_host:
            return err(ws, "not_host", "방장만 할 수 있어요")
        if not room.allows_fast():
            return err(ws, "too_soon", "공개가 시작된 뒤에 빠르게 볼 수 있어요")
        if getattr(room, "skipped", False) or room.reveal_ended():
            room.fast_pref = True
            room.notice = "다음 공개는 빠르게 보기예요"
            room.push()
            return
        room.fast_pref = True
        if room.phase == "reveal" and (getattr(room, "rate", 1) or 1) < 2:
            room.rate = 2
            room.rate_from = now()
            room.rate_from_wall = wall_ms()
            room.notice = "빠르게 보기로 바꿨어요"
            _arm_result_push(room)
        elif room.phase != "reveal":
            room.notice = "다음 공개는 빠르게 보기예요"
        room.push()
    elif t == "dkskip":
        # 방장이 결과 표로 바로 이동. 모든 기기가 같은 skip/visual_el 을 받아 결과가 어긋나지 않음.
        if not is_host:
            return err(ws, "not_host", "방장만 할 수 있어요")
        if room.phase != "reveal" or room.reveal is None:
            return err(ws, "bad_phase", "공개 중에만 건너뛸 수 있어요")
        if room.reveal_ended():
            return err(ws, "already", "이미 결과가 나왔어요")
        room.skipped = True
        room.skip_el = float(room.reveal_dur())
        room.notice = "방장이 결과로 건너뛰었어요"
        room._pushed_res = True
        room.push()
    elif t in ("dkagain", "dkshuffle", "dklobby"):
        if not is_host:
            return err(ws, "not_host", "방장만 할 수 있어요")
        if room.phase != "reveal":   # v3: 대기실로도 결과가 나온 뒤에만(고르는 중·공개 중에는 거절)
            return err(ws, "bad_phase", "결과가 나온 뒤에 할 수 있어요")
        if not room.reveal_ended():
            return err(ws, "not_ended", "연출이 끝난 뒤에 할 수 있어요")
        room.games_done = max(getattr(room, "games_done", 0), room.round)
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
                    room.notice = f"{who(room.seats[nh].name)}이 방장이 됐어요"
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
        if room.phase == "reveal" and room.reveal and not getattr(room, "_pushed_res", False) and room.results_due(t):
            room._pushed_res = True
            changed = True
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

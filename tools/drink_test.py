"""술게임관(drink.py) 서버 모듈 단위 시험 — 실행: python tools/drink_test.py

- 사다리 v2 불변식(페이지 2장·가로줄 수 하한·{i,y} 형식·같은/붙은 열 사이 최소 간격·열 사이 4개+·순열·가짜 사다리 아님)
- 편중 방지(당첨 칸이 한 덩어리로 안 붙음·배치는 다양)
- 선택 충돌(같은 칸 동시 → 먼저 처리된 쪽만), 카운트다운 전 선택 거절, 한 사람 1칸
- 묻지마 · 방장 '남은 사람 전부 묻지마'
- 공개 전 정보 비노출(공개 전 받은 모든 메시지에 라벨 배치·결과가 없음)
- 재접속(토큰) · 잘못된 토큰 거절 · 공개 중 재접속하면 경과 시간(el) 합류
- 다시하기(같은 설정으로 다시 / 사다리만 새로 섞기 / 대기실로)
- 설정 검증(범위·라벨 길이·제어문자), 늦은 입장 관전, 빼기, 방장 승계, 방 코드 겹침 없음
- v3: 결과는 구슬 도착 3초 전에만(푸시·재접속) · flip 시간 공식(ladder.js 와 같음) · 연출 중 다시하기/섞기/대기실 거절
  · 편중 방지 균등 시뮬레이션(n=3~12 × 당첨 1..n-1 × 5000판, 끝 칸 빈도 평균 ±20%)
- v3.1: 방장만 빠르게(2배속·점프 없음)·건너뛰기(모든 기기에 rv.skip·같은 결과) · 다음 판 선호
"""
import asyncio
import json
import os
import random
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import drink as DK  # noqa: E402

CLOCK = [1_000_000.0]
DK.now = lambda: CLOCK[0]


def advance(ms):
    CLOCK[0] += ms


class FakeWS:
    def __init__(self, name):
        self.name = name
        self.closed = False
        self.inbox = []

    async def send_text(self, text):
        self.inbox.append(json.loads(text))

    def last(self, t):
        for m in reversed(self.inbox):
            if m.get("t") == t:
                return m
        return None

    def all(self, t):
        return [m for m in self.inbox if m.get("t") == t]


FAILS = []
PASSES = [0]


def check(cond, label):
    if cond:
        PASSES[0] += 1
    else:
        FAILS.append(label)
        print("  실패:", label)


async def flush():
    for _ in range(6):
        await asyncio.sleep(0)


async def call(ws, msg):
    DK._RATE.pop(ws, None)      # 시험은 속도 제한과 무관하게(속도 제한은 따로 시험)
    DK.handle_sync(ws, msg)
    await flush()


def reset():
    DK.ROOMS.clear()
    DK.CONN.clear()
    DK._SEND.clear()
    DK._RATE.clear()


async def make_room(n_people, n_set=None, w=1, **kw):
    reset()
    host = FakeWS("host")
    await call(host, {"t": "dkjoin", "g": "ladder", "name": "방장"})
    code = host.last("dkjoined")["code"]
    if n_set is None:
        n_set = n_people
    await call(host, dict({"t": "dkset", "n": n_set, "w": w}, **kw))
    wss = [host]
    for i in range(1, n_people):
        ws = FakeWS(f"p{i}")
        await call(ws, {"t": "dkjoin", "g": "ladder", "room": code, "name": f"사람{i}"})
        wss.append(ws)
    return code, wss


def secret_strings(room):
    """공개 전에 절대 새면 안 되는 것: 라벨 배치 목록(JSON)·당첨 위치 목록."""
    out = [json.dumps(room._bottom, ensure_ascii=False, separators=(",", ":")),
           json.dumps([1 if x else 0 for x in room._win], separators=(",", ":"))]
    return out


# ---------------------------------------------------------------- 시험들
def test_ladder_invariants():
    print("사다리 불변식 (v2: 불규칙 높이)")
    rng = random.Random(7)
    for n in range(2, 13):
        lo, hi = DK.rung_range(n)
        min_cnt = {2: 18, 6: 28, 12: 40}.get(n, 18)
        check(lo >= min_cnt, f"가로줄 하한 n={n} lo={lo}")
        for _ in range(120):
            pages = DK.make_ladder(n, rng)
            check(DK.check_ladder(pages, n), f"check_ladder n={n}")
            check(len(pages) == 2, "페이지 2장")
            gaps = DK.col_count(n) - 1
            for rungs in pages:
                check(lo <= len(rungs) <= hi, f"페이지 가로줄 수 {lo}~{hi} (n={n}, {len(rungs)})")
                cnt = [0] * gaps
                for r in rungs:
                    check(set(r) == {"i", "y"} and isinstance(r["i"], int) and isinstance(r["y"], float), "형식 {i, y}")
                    check(0.0 < r["y"] < 1.0 and 0 <= r["i"] < gaps, "범위")
                    cnt[r["i"]] += 1
                check(min(cnt) >= 4, f"열 사이마다 페이지당 4개+ (n={n}, {min(cnt)})")
                # 같은 열 사이·붙은 열 사이 최소 |Δy| (= 같은 높이 양옆 동시 갈림 없음)
                worst = 1.0
                for x in range(len(rungs)):
                    for z in range(x + 1, len(rungs)):
                        a_, b_ = rungs[x], rungs[z]
                        if abs(a_["i"] - b_["i"]) <= 1:
                            worst = min(worst, abs(a_["y"] - b_["y"]))
                check(worst >= DK.MIN_DY - 1e-9, f"최소 간격 n={n} ({worst:.4f})")
                ys = sorted(r["y"] for r in rungs)
                check(ys[0] >= 0.02 and ys[-1] <= 0.98, "페이지 끝(이음 자리)은 비움")
            m = DK.ladder_map(pages, n)
            check(sorted(m) == list(range(n)), "결과는 순열")
            if n >= 3:
                check(sum(1 for c in range(n) if m[c] == c) <= n // 3, f"항등 매핑 과다 아님 n={n}")
                check(m != list(range(n)), "가짜 사다리(그대로 내려감) 아님")
    # 2명: 가운데 여분 세로줄이 있어 가로줄 개수의 홀짝만으로 결과가 정해지지 않음
    par = {(0, 0): 0, (0, 1): 0, (1, 0): 0, (1, 1): 0}
    for _ in range(80):
        pages = DK.make_ladder(2, rng)
        check(DK.col_count(2) == 4 and DK.start_slots(2) == [0, 3], "2명 여분 세로줄")
        total = sum(len(p) for p in pages)
        m0 = DK.trace(pages, 0, 2)
        par[(total % 2, m0)] += 1
    check(sum(1 for v in par.values() if v) >= 3, f"2명 결과가 홀짝만으로 정해지지 않음 {par}")
    check(par[(0, 0)] + par[(1, 0)] > 0 and par[(0, 1)] + par[(1, 1)] > 0, "2명 두 결과 모두 나옴")
    # 격자가 아님: 서로 다른 높이 값이 거의 가로줄 수만큼
    pages = DK.make_ladder(12, rng)
    ys = [r["y"] for r in pages[0]]
    check(len(set(ys)) >= len(ys) - 2, f"높이가 불규칙(같은 높이 묶음 없음) {len(set(ys))}/{len(ys)}")
    # 휴대폰 간격: 340×600 사다리 영역 약 280px 에서 약 10px
    check(DK.MIN_DY * 280 >= 9.9, f"280px 에서 최소 간격 {DK.MIN_DY * 280:.1f}px")
    # 잘못된 사다리 거절
    bad = DK.make_ladder(4, rng)
    bad[0] = bad[0] + [{"i": bad[0][0]["i"], "y": bad[0][0]["y"] + 0.001}]
    check(not DK.check_ladder(bad, 4), "간격 깨진 사다리 거절")
    check(not DK.check_ladder(DK.make_ladder(4, rng)[:1], 4), "페이지 1장 거절")


def test_who():
    print("호칭 님 중복 방지")
    check(DK.who("현우") == "현우님", "님 붙임")
    check(DK.who("현우님") == "현우님", "이미 님")
    check(DK.who("  민수님  ") == "민수님", "공백·이미 님")
    check(DK.who("") == "방장님", "빈 이름")


def test_spread():
    print("편중 방지 섞기")
    rng = random.Random(11)
    for n in range(3, 13):
        for w in range(2, n):
            for _ in range(40):
                labels = [("당첨", True)] * w + [("통과", False)] * (n - w)
                out = DK.spread_labels(labels, rng)
                win = [x[1] for x in out]
                check(sum(win) == w and len(win) == n, "라벨 개수 그대로")
                check(not DK.win_block(win), f"당첨 칸이 한 덩어리 아님 n={n} w={w} {win}")
    # 양 끝 고정처럼 예측 가능하지 않음: n=12·w=2 에서 여러 배치가 나옴
    seen = set()
    for _ in range(200):
        out = DK.spread_labels([("당첨", True)] * 2 + [("통과", False)] * 10, rng)
        seen.add(tuple(k for k, x in enumerate(out) if x[1]))
    check(len(seen) >= 15, f"당첨 배치가 다양함 ({len(seen)}가지)")
    # 방에서 실제로 쓰임
    room = DK.DRoom("9999")
    room.n, room.w = 8, 3
    room.fix_settings()
    for _ in range(30):
        room.deal()
        check(not DK.win_block(room._win), "deal() 편중 방지")


async def test_flow_and_secrecy():
    print("흐름 · 공개 전 비노출 · 선택 충돌 · 묻지마")
    code, wss = await make_room(5, w=2, wl="당첨🍺", ll="통과")
    host = wss[0]
    room = DK.ROOMS[code]
    st = host.last("dkstate")
    check(st["set"]["n"] == 5 and st["set"]["w"] == 2, "설정 반영")
    check(len(st["players"]) == 5, "5명 입장")

    # 방장 아닌 사람은 시작·설정 불가
    await call(wss[1], {"t": "dkstart"})
    check(wss[1].last("dkerr")["code"] == "not_host", "방장만 시작")
    await call(wss[1], {"t": "dkset", "n": 3})
    check(room.n == 5, "방장만 설정")

    await call(host, {"t": "dkstart"})
    check(room.phase == "pick", "선택 단계로")
    st = host.last("dkstate")
    check("lad" in st and st["openIn"] > 0, "사다리 구조와 카운트다운")

    # 카운트다운 전 선택 거절
    await call(wss[1], {"t": "dkpick", "col": 0})
    check(wss[1].last("dkerr")["code"] == "not_open", "열리기 전 거절")
    advance(DK.COUNTDOWN_MS + 10)

    # 같은 칸 동시: 먼저 처리된 쪽만
    DK.handle_sync(wss[1], {"t": "dkpick", "col": 2})
    DK.handle_sync(wss[2], {"t": "dkpick", "col": 2})
    await flush()
    check(room.seats[DK.CONN[wss[1]][1]].pick == 2, "먼저 온 사람이 2번 칸")
    check(room.seats[DK.CONN[wss[2]][1]].pick is None, "진 쪽은 선택 없음")
    e = wss[2].last("dkerr")
    check(e and e["code"] == "taken" and "먼저" in e["msg"], "진 쪽 안내 '방금 다른 분이 먼저 골랐어요'")

    # 이미 고른 사람 변경 불가
    await call(wss[1], {"t": "dkpick", "col": 3})
    check(room.seats[DK.CONN[wss[1]][1]].pick == 2, "변경 불가")
    # 범위 밖·이상한 값
    for bad in (-1, 5, 99, "x", None, 1.5, [1], {"a": 1}, True):
        await call(wss[2], {"t": "dkpick", "col": bad})
    check(room.seats[DK.CONN[wss[2]][1]].pick is None, "잘못된 칸 거절")

    await call(wss[2], {"t": "dkpick", "col": 0})
    await call(wss[3], {"t": "dkrand"})
    p3 = room.seats[DK.CONN[wss[3]][1]]
    check(p3.pick is not None and p3.rnd and p3.pick not in (0, 2), "묻지마는 남은 칸")
    check(room.phase == "pick", "아직 남은 사람 있음")

    # 공개 전 모든 메시지에 비밀 없음
    secrets_ = secret_strings(room)
    for ws in wss:
        for m in ws.inbox:
            s = json.dumps(m, ensure_ascii=False, separators=(",", ":"))
            for sec in secrets_:
                check(sec not in s, f"비밀 비노출 ({ws.name}, {m.get('t')})")
            check("rv" not in m and "bottom" not in m and "res" not in m, "공개 전 rv/bottom/res 없음")

    # 방장: 남은 사람 전부 묻지마
    await call(wss[1], {"t": "dkrandall"})
    check(room.phase == "pick", "방장 아니면 전부 묻지마 불가")
    await call(host, {"t": "dkrandall"})
    check(room.phase == "reveal", "모두 골라 공개")
    picks = [s.pick for s in room.players()]
    check(sorted(picks) == list(range(5)), "모든 칸 한 명씩")
    orders = sorted(s.po for s in room.players())
    check(orders == [1, 2, 3, 4, 5], "선택 순서 1..5")
    st = host.last("dkstate")
    rv = st.get("rv")
    check(rv is not None and rv["el"] < 0 and rv["dur"] > 5000, "공개 시작 시각(el<0)과 길이")
    check("at" in rv, "벽시계 공개 시각")
    check("res" not in rv and "bottom" not in rv, "공개 초반에는 결과 라벨을 보내지 않음")
    # 연출 끝나기 전 다시하기·섞기 거절
    await call(host, {"t": "dkshuffle"})
    check(host.last("dkerr")["code"] == "not_ended", "연출 전 섞기 거절")
    await call(host, {"t": "dkagain"})
    check(host.last("dkerr")["code"] == "not_ended", "연출 전 다시하기 거절")
    # 구슬 도착 직전(꼬리)에 결과 공개
    advance(room.results_at() + 50 - DK.now())
    st = room.state_msg()
    rv = st.get("rv")
    check(rv is not None and len(rv.get("res") or []) == 5, "도착 직전 공개 결과 5명")
    check(sum(r["w"] for r in rv["res"]) == 2, "당첨 2명")
    for r in rv["res"]:
        check(DK.trace(room.ladder, r["s"], room.n) == r["e"], "결과가 사다리 경로와 같음")
        check(rv["bottom"][r["e"]] == r["l"], "결과 라벨 = 도착 칸 라벨")

    # 공개 중 재접속: 경과 시간 합류(결과 공개 직전의 시각에서)
    p4ws = wss[4]
    pid4 = DK.CONN[p4ws][1]
    tok4 = room.seats[pid4].token
    DK.on_close(p4ws)
    await flush()
    check(not room.seats[pid4].on, "끊김 표시")
    check(any(p["id"] == pid4 and p["on"] == 0 for p in host.last("dkstate")["players"]), "다른 폰에 연결 끊김")
    nw = FakeWS("p4b")
    await call(nw, {"t": "dkrejoin", "room": code, "pid": pid4, "token": tok4})
    j = nw.last("dkjoined")
    check(j and j.get("re") == 1 and j["pid"] == pid4, "토큰 재접속 성공")
    st = nw.last("dkstate")
    el = st["rv"]["el"]
    check(st["phase"] == "reveal" and el >= DK.arrive_ms() - DK.REVEAL_RES_LEAD_MS - 200, f"공개 중 합류 el={el}")
    check(st["rv"].get("res"), "재접속 시점에 결과가 함께 옴(도착 3초 전부터)")
    # 잘못된 토큰
    bad = FakeWS("bad")
    await call(bad, {"t": "dkrejoin", "room": code, "pid": pid4, "token": "0" * 24})
    check(bad.last("dkerr")["code"] == "no_seat", "잘못된 토큰 거절")
    await call(bad, {"t": "dkrejoin", "room": code, "pid": pid4, "token": ["x"]})
    check(bad.last("dkerr")["code"] == "no_seat", "토큰 자료형 검사")

    # 연출이 아직 끝나기 전(꼬리 구간)이면 섞기 거절은 이미 위에서 확인. 끝까지 보낸 뒤 섞기.
    advance(room.reveal_at + room.reveal_dur() + 80 - DK.now())
    check(room.reveal_ended(), "연출 종료")
    # 사다리만 새로 섞기: 선택 유지 · 새 사다리 · 바로 공개
    before = {s.pid: s.pick for s in room.players()}
    r0 = room.round
    await call(host, {"t": "dkshuffle"})
    check(room.phase == "reveal" and room.round == r0 + 1, "섞기 → 바로 공개")
    check({s.pid: s.pick for s in room.players()} == before, "섞기: 선택 그대로")
    # 섞기 직후(리드 중)에는 결과가 아직 없음 · 꼬리까지 보내야 보임
    rv_early = nw.last("dkstate").get("rv") or {}
    check("res" not in rv_early, "섞기 직후 결과 비노출")
    advance(room.results_at() + 50 - DK.now())
    st = room.state_msg()
    rv = st["rv"]
    for r in rv["res"]:
        check(DK.trace(room.ladder, r["s"], room.n) == r["e"], "섞기 결과 일치")

    # 같은 설정으로 다시: 선택 초기화 · 선택 단계
    advance(room.reveal_at + room.reveal_dur() + 80 - DK.now())
    for ws in wss[:4] + [nw]:
        ws.inbox.clear()
    await call(host, {"t": "dkagain"})
    check(room.phase == "pick" and all(s.pick is None for s in room.players()), "다시: 선택 초기화")
    check(room.n == 5 and room.w == 2, "다시: 같은 설정")
    secrets_ = secret_strings(room)
    for ws in wss[:4] + [nw]:
        for m in ws.inbox:
            s = json.dumps(m, ensure_ascii=False, separators=(",", ":"))
            check("rv" not in m, "다시 뒤 공개 전 rv 없음")
            for sec in secrets_:
                check(sec not in s, "다시 뒤 비밀 비노출")

    # 대기실로: 고르는 중·공개(연출) 중에는 거절, 결과 단계에서만(v3)
    await call(host, {"t": "dklobby"})
    check(room.phase == "pick" and host.last("dkerr")["code"] == "bad_phase", "고르는 중 대기실로 거절")
    advance(DK.COUNTDOWN_MS + 10)
    await call(host, {"t": "dkrandall"})
    check(room.phase == "reveal", "다시: 공개")
    await call(host, {"t": "dklobby"})
    check(room.phase == "reveal" and host.last("dkerr")["code"] == "not_ended", "공개 중 대기실로 거절")
    advance(room.reveal_at + room.reveal_dur() + 80 - DK.now())
    await call(host, {"t": "dklobby"})
    check(room.phase == "lobby" and room.ladder is None and room._bottom is None, "대기실로")
    check("lad" not in host.last("dkstate"), "대기실 상태엔 사다리 없음")


async def test_settings_and_labels():
    print("설정 검증 · 라벨")
    code, wss = await make_room(2, n_set=6)
    host = wss[0]
    room = DK.ROOMS[code]
    await call(host, {"t": "dkset", "n": 99, "w": 50})
    check(room.n == 12 and room.w == 11, "인원 12·당첨 n-1 상한")
    await call(host, {"t": "dkset", "n": 1, "w": 0})
    check(room.n == 2 and room.w == 1, "최소 인원 2·당첨 1")
    await call(host, {"t": "dkset", "n": 6, "w": 3, "wl": "<img src=x onerror=alert(1)>아주아주긴문구입니다", "ll": "\x00\x07통\n과  "})
    check(len(room.wl) <= DK.LABEL_MAX, "라벨 12자 제한")
    check(room.ll == "통 과", f"제어문자 제거·공백 정리 ({room.ll!r})")
    await call(host, {"t": "dkset", "wl": "", "ll": 123})
    check(room.wl == DK.DEFAULT_WIN and room.ll == DK.DEFAULT_LOSE, "빈 값·자료형 → 기본값")
    await call(host, {"t": "dkset", "multi": True, "pens": ["원샷", "러브샷", "가" * 40, "넘침", "넘침2"]})
    check(room.multi and len(room.pens) == 3, "벌칙 개수 = 당첨 개수")
    check(all(len(p) <= DK.LABEL_MAX for p in room.pens), "벌칙 길이 제한")
    await call(host, {"t": "dkset", "pens": "not a list"})
    check(len(room.pens) == 3, "벌칙 자료형 검사")
    await call(host, {"t": "dkset", "w": 5})
    check(len(room.pens) == 5, "당첨 늘리면 벌칙 칸도")
    # '지금 인원으로 시작' 자동 보정
    await call(host, {"t": "dkstart"})
    check(room.phase == "lobby" and host.last("dkerr")["code"] == "need_players", "인원 덜 참: 그냥 시작은 안내")
    await call(host, {"t": "dkstart", "now": 1})
    check(room.phase == "pick" and room.n == 2 and room.w == 1 and len(room.pens) == 1, "지금 인원으로 시작: 자동 보정")
    advance(DK.COUNTDOWN_MS + 1)
    await call(host, {"t": "dkpick", "col": 0})
    await call(wss[1], {"t": "dkpick", "col": 1})
    check("res" not in (host.last("dkstate").get("rv") or {}), "설정 시험도 공개 초반 결과 비노출")
    advance(room.results_at() + 50 - DK.now())
    rv = room.state_msg()["rv"]
    check(sorted(rv["bottom"]) == sorted([room.pens[0], room.ll]), "칸마다 벌칙 라벨 배치")
    check(rv["bottom"][rv["win"].index(1)] == room.pens[0], "당첨 칸 = 벌칙")
    # 게임 중 설정 변경 거절
    await call(host, {"t": "dkset", "n": 5})
    check(room.n == 2, "게임 중 설정 거절")


async def test_late_join_kick_host():
    print("늦은 입장 · 빼기 · 방장 승계 · 정리")
    code, wss = await make_room(3)
    host = wss[0]
    room = DK.ROOMS[code]
    # 빼기(시작 전)
    victim = DK.CONN[wss[2]][1]
    await call(wss[1], {"t": "dkkick", "pid": victim})
    check(victim in room.seats, "방장만 빼기")
    await call(host, {"t": "dkkick", "pid": victim})
    check(victim not in room.seats and wss[2].last("dkkicked"), "빼기 + 본인 안내")
    await call(wss[2], {"t": "dkpick", "col": 0})
    check(wss[2].last("dkerr")["code"] == "no_room", "뺀 사람은 조작 불가")
    # 꽉 찬 방
    await call(host, {"t": "dkset", "n": 12})
    extra = []
    for i in range(10):
        ws = FakeWS(f"x{i}")
        await call(ws, {"t": "dkjoin", "room": code, "name": "같은이름"})
        extra.append(ws)
    names = [s.name for s in room.players()]
    check(len(set(names)) == len(names), "같은 이름은 번호를 붙여 구분")
    check(len(room.players()) == 12, "12명 꽉 참")
    over = FakeWS("over")
    await call(over, {"t": "dkjoin", "room": code, "name": "넘침"})
    check(over.last("dkerr")["code"] == "full", "13번째 거절")
    # 늦은 입장 → 관전
    await call(host, {"t": "dkkick", "pid": DK.CONN[extra[-1]][1]})
    await call(host, {"t": "dkstart", "now": 1})
    check(room.phase == "pick" and room.n == 11, "11명 시작")
    late = FakeWS("late")
    await call(late, {"t": "dkjoin", "room": code, "name": "늦음"})
    check(any(m.get("code") == "started" for m in late.all("dkerr")), "늦은 입장 '이미 시작됐어요'")
    advance(DK.COUNTDOWN_MS + 1)
    await call(late, {"t": "dkpick", "col": 0})
    check(all(s.pick is None for s in room.players()), "관전자는 못 고름")
    check(len(late.last("dkstate")["players"]) == 11, "관전자는 명단에 없음")
    # 판 중 빼기 불가
    await call(host, {"t": "dkkick", "pid": DK.CONN[wss[1]][1]})
    check(DK.CONN[wss[1]][1] in room.seats, "판 중 빼기 불가")
    # 방장 승계
    host_pid = room.host
    DK.on_close(host)
    await flush()
    advance(DK.HOST_HANDOVER_MS - 1000)
    DK.housekeeping(DK.now())
    check(room.host == host_pid, "승계 전엔 그대로")
    advance(2000)
    DK.housekeeping(DK.now())
    check(room.host != host_pid and room.seats[room.host].on, "방장 승계")
    # 판 중 끊긴 자리는 오래 지나도 유지
    advance(DK.SEAT_KEEP_MS + 1000)
    DK.housekeeping(DK.now())
    check(host_pid in room.seats, "판 중 끊긴 자리 유지")
    # 대기실로 → 관전자 참가자로, 끊긴 자리는 시간 지나면 정리 (v3: 결과 단계에서만)
    hws = DK.ROOMS[code].seats[room.host].ws
    await call(hws, {"t": "dkrandall"})
    advance(room.reveal_at + room.reveal_dur() + 80 - DK.now())
    await call(hws, {"t": "dklobby"})
    check(not any(s.spec for s in room.seats.values()), "대기실: 관전자 → 참가자")
    for s in room.seats.values():
        if not s.on and s.disc_at:
            s.disc_at = DK.now() - DK.SEAT_KEEP_MS - 10
    DK.housekeeping(DK.now())
    check(host_pid not in room.seats, "대기실: 오래 끊긴 자리 정리")
    # 모두 끊김 → 일정 시간 뒤 방 정리
    for s in list(room.seats.values()):
        if s.ws is not None:
            DK.on_close(s.ws)
    await flush()
    DK.housekeeping(DK.now())
    advance(DK.ROOM_EMPTY_MS + 1000)
    DK.housekeeping(DK.now())
    check(code not in DK.ROOMS, "빈 방 정리")


async def test_misc():
    print("기타 · 코드 겹침 · 속도 제한 · 가짜 메시지")
    reset()
    taken = {str(c) for c in range(1000, 10000)}
    taken.discard("4321")
    DK.bind(codes_taken=lambda: taken)
    ws = FakeWS("a")
    await call(ws, {"t": "dkjoin", "name": "가"})
    check(ws.last("dkjoined")["code"] == "4321", "다른 관 방 코드와 겹치지 않음")
    DK.bind(codes_taken=lambda: ())
    # 없는 방·없는 게임
    w2 = FakeWS("b")
    await call(w2, {"t": "dkjoin", "room": "0000", "name": "나"})
    check(w2.last("dkerr")["code"] == "no_room", "없는 방")
    await call(w2, {"t": "dkjoin", "g": "poker", "name": "나"})
    check(w2.last("dkerr")["code"] == "bad_game", "없는 게임")
    # 방에 없는데 조작
    for t in ("dkpick", "dkstart", "dkset", "dkrandall", "dkagain", "dkshuffle"):
        await call(w2, {"t": t, "col": 0})
        check(w2.last("dkerr")["code"] == "no_room", f"방 밖 {t} 거절")
    # 결과 전 다시하기 거절
    await call(ws, {"t": "dkagain"})
    check(ws.last("dkerr")["code"] == "bad_phase", "결과 전 다시 거절")
    await call(ws, {"t": "dkwhat"})
    check(ws.last("dkerr")["code"] == "bad_input", "모르는 메시지")
    # 속도 제한
    w3 = FakeWS("c")
    ok = sum(1 for _ in range(100) if DK.allow_rate(w3, 5.0))
    check(15 <= ok <= 25, f"속도 제한 순간 상한 ({ok})")
    check(DK.allow_rate(w3, 6.0), "시간 지나면 다시 허용")
    # 닉네임 8자
    w4 = FakeWS("d")
    await call(w4, {"t": "dkjoin", "room": ws.last("dkjoined")["code"], "name": "가나다라마바사아자차"})
    check(len(w4.last("dkjoined")["name"]) <= 8, "닉네임 8자")
    # 1명이면 시작 불가
    reset()
    solo = FakeWS("solo")
    await call(solo, {"t": "dkjoin", "name": "혼자"})
    await call(solo, {"t": "dkstart", "now": 1})
    check(solo.last("dkerr")["code"] == "need_players", "1명 시작 불가")
    # 판 중 나가기: 자리 유지 → 방장이 묻지마로 정리 가능
    code, wss = await make_room(3)
    room = DK.ROOMS[code]
    await call(wss[0], {"t": "dkstart"})
    advance(DK.COUNTDOWN_MS + 1)
    await call(wss[2], {"t": "dkleave"})
    check(len(room.players()) == 3, "판 중 나가도 자리 유지")
    await call(wss[0], {"t": "dkrandall"})
    check(room.phase == "reveal", "남은 사람 전부 묻지마로 공개")


def test_spread_uniform():
    """v3: 당첨 칸이 양 끝으로 치우치지 않음 — n=3~12, 당첨 1..n-1, 각 5000판, 칸별 당첨 빈도.
    끝 칸(0, n-1) 빈도가 평균 ±20% 안 · 한 덩어리 붙음 금지 유지.
    예외: 당첨 n-1 개(꽝 1개)는 '한 덩어리 금지' 때문에 양 끝이 늘 당첨(피할 수 없음) → 그 사실만 확인."""
    print("편중 방지 균등 시뮬레이션 (5000판씩)")
    rng = random.Random(2026)
    worst = (0.0, None)
    for n in range(3, 13):
        for w in range(1, n):
            cnt = [0] * n
            T = 5000
            for _ in range(T):
                out = DK.spread_labels([("당첨", True)] * w + [("통과", False)] * (n - w), rng)
                win = [x[1] for x in out]
                if w >= 2 and DK.win_block(win):
                    check(False, f"한 덩어리 n={n} w={w}")
                for k, x in enumerate(win):
                    if x:
                        cnt[k] += 1
            mean = sum(cnt) / n
            if w == n - 1:
                check(cnt[0] == T and cnt[-1] == T, f"꽝 1개면 양 끝은 늘 당첨 n={n}")
                continue
            dev = max(abs(cnt[0] - mean), abs(cnt[-1] - mean)) / mean
            if dev > worst[0]:
                worst = (dev, (n, w))
            check(dev <= 0.20, f"끝 칸 빈도 평균 ±20% n={n} w={w} ({dev:.3f}) {cnt}")
    print(f"  끝 칸 최대 편차 {worst[0] * 100:.1f}% (n,w={worst[1]})")


async def test_reveal_timing():
    print("공개 시간표 v3 (결과 3초 전 · 한 칸씩 뒤집기 · 연출 중 거절)")
    # 뒤집기 공식: 칸마다 300 · 당첨 720 · +80 (ladder.js 와 같음)
    check(DK.flip_total_ms([True, False, False]) == 720 + 300 + 300 + 80, "flip 공식(목록)")
    check(DK.flip_total_ms((12, 3)) == 12 * 300 + 3 * 720 - 3 * 300 + 80 == 4940, f"12명·당첨3 flip 4940ms ({DK.flip_total_ms((12, 3))})")
    check(DK.arrive_ms() == 2 * DK.REVEAL_PAGE_MS + DK.REVEAL_TURN_MS, "도착 = 2페이지 + 넘김")
    ladder_js = open(os.path.join(ROOT, "static", "js", "drink", "ladder.js"), encoding="utf-8").read()
    check("FLIP_SLOT = 300, FLIP_WIN = 720, FLIP_PAD = 80" in ladder_js, "클라 ladder.js 와 같은 상수")
    code, wss = await make_room(12, w=3)
    host = wss[0]
    room = DK.ROOMS[code]
    await call(host, {"t": "dkstart"})
    advance(DK.COUNTDOWN_MS + 10)
    await call(host, {"t": "dkrandall"})
    check(room.phase == "reveal", "12명 공개")
    flip = DK.flip_total_ms(room._win)
    check(flip == 4940, f"12명 실제 flip {flip}")
    check(room.reveal_dur() == DK.arrive_ms() + flip + DK.REVEAL_SHEET_MS, "reveal_dur = 도착 + flip + 표 여유")
    rv = host.last("dkstate")["rv"]
    check(rv.get("arrive") == DK.arrive_ms() and rv.get("flip") == flip and rv.get("dur") == room.reveal_dur(), f"rv 에 arrive·flip·dur {rv}")
    arrive_t = room.reveal_at + DK.arrive_ms()
    check(room.results_at() == arrive_t - DK.REVEAL_RES_LEAD_MS == arrive_t - 3000, "결과 = 도착 3초 전")
    advance(arrive_t - 3000 - 200 - DK.now())
    check("res" not in room.state_msg()["rv"], "도착 3.2초 전엔 결과 없음")
    DK.housekeeping(DK.now())
    await flush()
    check(all("res" not in (ws.last("dkstate").get("rv") or {}) for ws in wss), "도착 3.2초 전 푸시 없음")
    advance(250)
    DK.housekeeping(DK.now())
    await flush()
    check(all((ws.last("dkstate").get("rv") or {}).get("res") for ws in wss), "도착 3초 전 결과 푸시(모두)")
    el = host.last("dkstate")["rv"]["el"]
    check(DK.arrive_ms() - el >= 2900, f"결과는 도착보다 2.9초 이상 앞섬 (남은 {DK.arrive_ms() - el}ms)")
    p5 = wss[5]
    pid5 = DK.CONN[p5][1]
    tok5 = room.seats[pid5].token
    DK.on_close(p5)
    await flush()
    nw = FakeWS("p5b")
    await call(nw, {"t": "dkrejoin", "room": code, "pid": pid5, "token": tok5})
    check((nw.last("dkstate").get("rv") or {}).get("res"), "재접속(도착 3초 전 구간) 결과 포함")
    advance(arrive_t + flip / 2 - DK.now())
    for t in ("dkagain", "dkshuffle", "dklobby"):
        await call(host, {"t": t})
        check(host.last("dkerr")["code"] == "not_ended" and room.phase == "reveal", f"뒤집기 중 {t} 거절")
    advance(arrive_t + flip + DK.REVEAL_SHEET_MS - 100 - DK.now())
    await call(host, {"t": "dkagain"})
    check(host.last("dkerr")["code"] == "not_ended", "표 여유 중 다시하기 거절")
    advance(200)
    await call(host, {"t": "dkshuffle"})
    check(room.phase == "reveal" and room.round == 2, "연출 끝 뒤 섞기 허용")
    check("res" not in (host.last("dkstate").get("rv") or {}), "섞기 직후 결과 없음")
    # v3.1: 두 번째 판(섞기로 바로 공개)부터 빨리 보기 — 같은 visual_el 로 결과 시각을 맞춤
    st = host.last("dkstate")
    check(st.get("canFast") == 1 and st.get("round") == 2, "두 번째 판 canFast")
    check((st.get("rv") or {}).get("rate", 1) == 1, "섞기 직후는 아직 1배")
    mid = wss[1]
    el0 = room.visual_el()
    old_res = room.results_at()
    old_end = room.real_when(room.reveal_dur())
    await call(mid, {"t": "dkfast"})
    check(mid.last("dkerr")["code"] == "not_host" and room.rate == 1, "참가자 dkfast 는 방장만")
    await call(host, {"t": "dkfast"})
    check(room.rate == 2 and room.fast_pref is True, "공개 중 방장 dkfast → rate=2")
    check(abs(room.visual_el() - el0) < 1, f"배속 바꾸는 순간 경과 점프 없음 ({el0} → {room.visual_el()})")
    rvfast = host.last("dkstate").get("rv") or {}
    check(rvfast.get("rate") == 2 and "rateFrom" in rvfast and "rateFromEl" in rvfast, "rv.rate·rateFrom·rateFromEl 푸시")
    check(abs(rvfast["rateFromEl"] - el0) < 2, f"rateFromEl 은 전환 시 경과({rvfast.get('rateFromEl')} ≈ {el0})")
    check(room.results_at() < old_res and room.real_when(room.reveal_dur()) < old_end, "결과·종료 시각이 앞당겨짐")
    advance(room.results_at() - DK.now() - 80)
    check(not room.results_due(), "앞당겨진 결과 시각 직전에는 없음")
    advance(120)
    check(room.results_due() and "res" in room.state_msg()["rv"], "앞당겨진 시각에 결과")
    arrive_real = room.real_when(DK.arrive_ms())
    check(arrive_real - room.reveal_at < DK.arrive_ms(), "2배속이므로 실제 도착이 더 이름")
    advance(room.real_when(room.reveal_dur()) - DK.now() + 5)
    check(room.reveal_ended(), "visual_el 기준으로 연출 종료")


async def test_fast_pref():
    """방장만 빠르게/건너뛰기. 첫 공개부터 가능. 선호는 다음 판에 이어짐."""
    print("빠르게·건너뛰기(방장만 · 동기 시계 · 다음 판 선호)")
    reset()
    code, wss = await make_room(4, w=1)
    host, other = wss[0], wss[1]
    room = DK.ROOMS[code]
    await call(host, {"t": "dkstart"})
    advance(DK.COUNTDOWN_MS + 10)
    await call(host, {"t": "dkrandall"})
    check(room.round == 1 and room.phase == "reveal", "첫 판 공개")
    check(host.last("dkstate").get("canFast") == 1, "공개 중 방장 canFast")
    await call(other, {"t": "dkfast"})
    check(other.last("dkerr")["code"] == "not_host" and room.rate == 1, "참가자 빠르게 거절")
    await call(other, {"t": "dkskip"})
    check(other.last("dkerr")["code"] == "not_host" and not room.skipped, "참가자 건너뛰기 거절")
    el0 = room.visual_el()
    await call(host, {"t": "dkfast"})
    check(room.rate == 2 and abs(room.visual_el() - el0) < 1, "첫 판도 방장 빠르게(점프 없음)")
    # 건너뛰기는 새 방에서 따로(이미 2배가 된 방에서도 skip 은 끝을 맞춤)
    reset()
    code, wss = await make_room(4, w=1)
    host, other = wss[0], wss[1]
    room = DK.ROOMS[code]
    await call(host, {"t": "dkstart"})
    advance(DK.COUNTDOWN_MS + 10)
    await call(host, {"t": "dkrandall"})
    advance(800)  # 하강 도중
    check(not room.results_due() and not room.reveal_ended(), "건너뛰기 전엔 결과·종료 아님")
    await call(host, {"t": "dkskip"})
    rv = host.last("dkstate")["rv"]
    rv2 = other.last("dkstate")["rv"]
    check(room.skipped and rv.get("skip") == 1 and rv2.get("skip") == 1, "모든 기기에 rv.skip")
    check(room.results_due() and "res" in rv and "res" in rv2, "건너뛰면 결과가 같이 옴")
    check(room.reveal_ended() and rv["res"] == rv2["res"], "종료와 결과가 기기마다 같음")
    await call(host, {"t": "dkfast"})
    check(room.fast_pref is True, "끝난 뒤 빠르게는 다음 판 선호")
    await call(host, {"t": "dkagain"})
    advance(DK.COUNTDOWN_MS + 10)
    await call(host, {"t": "dkrandall"})
    check(room.round == 2 and room.rate == 2 and not room.skipped, "다음 공개는 처음부터 rate=2")
    rv = host.last("dkstate")["rv"]
    check(rv.get("rate") == 2 and rv.get("rateFrom") is not None and not rv.get("skip"), "다음 공개 rv.rate=2 · skip 없음")
    wait = room.results_at() - room.reveal_at
    check(wait <= (DK.arrive_ms() - DK.REVEAL_RES_LEAD_MS) / 2 + 5, f"처음부터 2배면 결과 대기가 절반({wait}ms)")
    advance(room.results_at() - DK.now() + 5)
    check(room.results_due(), "2배 공개에서도 결과 시각이 맞음")


async def main():
    test_ladder_invariants()
    test_who()
    test_spread()
    test_spread_uniform()
    await test_reveal_timing()
    await test_fast_pref()
    await test_flow_and_secrecy()
    await test_settings_and_labels()
    await test_late_join_kick_host()
    await test_misc()
    print(f"\n통과 {PASSES[0]} · 실패 {len(FAILS)}")
    if FAILS:
        sys.exit(1)
    print("술게임관 시험 모두 통과")


if __name__ == "__main__":
    asyncio.run(main())

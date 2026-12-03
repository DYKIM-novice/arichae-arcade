#!/usr/bin/env python3
"""공개 영상용 소리 섞기: 앱이 실제로 부른 효과음/장면 기록(JSON)을 같은 음원 파일로 겹쳐 WAV 로 만듦
사용: mix_reveal_audio.py log.json out.wav   (log = {"dur": ms, "sfx": [{"t":ms,"k":"tick","a":0.5}], "scene": [{"t":ms,"s":"reveal"}]})
음량·장면 게인은 static/js/drink/sfx.js 의 표와 같게 맞춰요(아래 상수)."""
import json, subprocess, sys, os, wave
import numpy as np
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "static", "audio", "drink")
SR = 44100
BGM_VOL = 0.32
SCENE_LV = {"home": 0, "lobby": 1, "pick": 1, "reveal": 0.12, "result": 0.3}
SFX_BUS = 0.55
VOL = {}  # 기본 1.0, 필요하면 sfx.js 의 표와 맞춰 아래에서 덮어씀
def load(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32)
def main():
    log = json.load(open(sys.argv[1]))
    n = int(log["dur"] / 1000 * SR) + SR
    out = np.zeros(n, dtype=np.float32)
    # 배경음: 장면 게인(지수 접근 근사)
    bgm = load(os.path.join(ROOT, "bgm_party.mp3"))
    t0 = log.get("bgm_start_ms", 0)
    idx = (np.arange(n) - int(t0 / 1000 * SR)) % len(bgm)
    sig = bgm[idx] * (np.arange(n) >= int(t0 / 1000 * SR))
    scenes = sorted(log["scene"], key=lambda e: e["t"])
    gain = np.zeros(n, dtype=np.float32)
    level = 0.0
    si = 0
    tgt = 0.0
    tau = 0.35
    for i in range(n):
        t = i / SR * 1000
        while si < len(scenes) and scenes[si]["t"] <= t:
            s = scenes[si]["s"]
            tgt = BGM_VOL * SCENE_LV.get(s, 0)
            tau = 0.28 if s == "reveal" else 0.8 if s == "result" else 0.35
            si += 1
        level += (tgt - level) * (1 - np.exp(-1 / (tau * SR)))
        gain[i] = level
    out += sig * gain
    cache = {}
    for e in log["sfx"]:
        k = e["k"]
        if k not in cache:
            p = os.path.join(ROOT, "sfx", k + ".mp3")
            cache[k] = load(p) if os.path.exists(p) else None
        w = cache[k]
        if w is None:
            continue
        a = e.get("a")
        if k == "tick" and a is not None:
            rate = 0.9 + 0.7 * min(1, max(0, a))
            w = np.interp(np.arange(0, len(w), rate), np.arange(len(w)), w).astype(np.float32)
        v = e.get("v", VOL.get(k, 1.0)) * SFX_BUS
        i0 = int(e["t"] / 1000 * SR)
        if i0 < 0 or i0 >= n:
            continue
        m = min(len(w), n - i0)
        out[i0:i0 + m] += w[:m] * v
    pk = float(np.abs(out).max()) or 1.0
    if pk > 0.95:
        out *= 0.95 / pk
    wv = wave.open(sys.argv[2], "wb")
    wv.setnchannels(1); wv.setsampwidth(2); wv.setframerate(SR)
    wv.writeframes((out[: int(log["dur"] / 1000 * SR)] * 32767).astype(np.int16).tobytes())
    wv.close()
    print("wrote", sys.argv[2], "dur", log["dur"] / 1000)
main()

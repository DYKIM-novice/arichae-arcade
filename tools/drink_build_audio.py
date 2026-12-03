#!/usr/bin/env python3
"""술게임관 음원 만들기 (한 번만 돌리면 됨 · 결과물은 저장소에 이미 들어 있어요)

모든 원본은 CC0(퍼블릭 도메인) 음원이에요. 코드로 소리를 만들지 않고, 받은 파일을 자르고(ffmpeg)
크기를 맞추고 mp3 로 줄이기만 해요. 출처·라이선스는 LICENSES/audio_sources.md.

사용: python3 tools/drink_build_audio.py [원본 내려받을 폴더=/tmp/drink_audio_src]
필요: ffmpeg, numpy (스네어 롤을 이을 때만)
"""
import os
import subprocess
import sys
import urllib.request
import zipfile
import wave

import numpy as np

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "static", "audio", "drink")
SRC = sys.argv[1] if len(sys.argv) > 1 else "/tmp/drink_audio_src"
OGA = "https://opengameart.org/sites/default/files/"

FILES = {
    "funkyhouse.mp3": OGA + "Of%20Far%20Different%20Nature%20-%20Funky%20House%20%28CC0%29_0.mp3",
    "kenney_if.zip": OGA + "kenney_interfaceSounds.zip",
    "snare.wav": OGA + "best_snare_0.wav",
    "drums.wav": OGA + "horde_war_drums_by_william_hector.wav",
    "fanfare.wav": OGA + "sboe.wav",
    "alarm.ogg": OGA + "alarm_0.ogg",
    "whoosh.wav": OGA + "whoosh2_0.wav",
    "applause.wav": OGA + "applause-clapping-church-crowd-immersive.wav",
}


def fetch():
    os.makedirs(SRC, exist_ok=True)
    for name, url in FILES.items():
        p = os.path.join(SRC, name)
        if not os.path.exists(p) or os.path.getsize(p) < 1000:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=90) as r, open(p, "wb") as f:
                f.write(r.read())
    kz = os.path.join(SRC, "kenney_if")
    if not os.path.isdir(kz):
        zipfile.ZipFile(os.path.join(SRC, "kenney_if.zip")).extractall(kz)


def ff(args):
    subprocess.run(["ffmpeg", "-y", "-v", "error"] + args, check=True)


def sfx(name, src, ss=0.0, dur=None, gain_db=0.0, fade=0.02, rate=None):
    out = os.path.join(OUT, "sfx", name + ".mp3")
    af = []
    if ss or dur:
        pass
    flt = []
    if gain_db:
        flt.append("volume=%gdB" % gain_db)
    if dur:
        flt.append("afade=t=out:st=%g:d=%g" % (max(0, dur - fade), fade))
    flt.append("alimiter=limit=0.89")
    cmd = ["-ss", str(ss)]
    if dur:
        cmd += ["-t", str(dur)]
    cmd += ["-i", src, "-ac", "1", "-ar", "44100", "-af", ",".join(flt), "-c:a", "libmp3lame", "-b:a", "80k", out]
    ff(cmd)
    return out


def snare_roll(path_out):
    """CC0 스네어 한 방을 점점 빠르고 크게 이어 붙인 두구두구(롤) — 샘플 편집이라 새로 합성하지 않음"""
    snare = os.path.join(SRC, "snare.wav")
    tmp = os.path.join(SRC, "snare_m.wav")
    ff(["-i", snare, "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", tmp])
    w = wave.open(tmp)
    s = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    sr = w.getframerate()
    s = s[: int(0.22 * sr)] * np.linspace(1, 0, int(0.22 * sr)) ** 0.7  # 짧게 끊어서 롤 소리
    total = 3.0
    buf = np.zeros(int((total + 0.3) * sr), dtype=np.float32)
    t = 0.0
    k = 0
    while t < total - 0.05:
        prog = t / total
        amp = 0.22 + 0.78 * prog ** 1.2
        i = int(t * sr)
        seg = s * amp * (1.0 if k % 2 == 0 else 0.86)
        buf[i:i + len(seg)] += seg[: len(buf) - i]
        t += 0.17 - 0.12 * prog ** 0.8  # 0.17s → 0.05s 간격
        k += 1
    pk = float(np.abs(buf).max()) or 1.0
    buf *= 0.9 / pk
    raw = path_out + ".wav"
    wv = wave.open(raw, "wb")
    wv.setnchannels(1); wv.setsampwidth(2); wv.setframerate(sr)
    wv.writeframes((buf * 32767).astype(np.int16).tobytes())
    wv.close()
    ff(["-i", raw, "-c:a", "libmp3lame", "-b:a", "80k", path_out])
    os.remove(raw)


def main():
    os.makedirs(os.path.join(OUT, "sfx"), exist_ok=True)
    fetch()
    K = os.path.join(SRC, "kenney_if", "Audio")
    k = lambda n: os.path.join(K, n + ".ogg")
    # --- 배경음: 128BPM, 마디 맞춰 30초(16마디) 잘라 끝을 앞에 0.25초 겹쳐 이음매 없는 루프로
    fh = os.path.join(SRC, "funkyhouse.mp3")
    s0, L, X = 5.53, 30.0, 0.25
    full = os.path.join(SRC, "fh_full.wav")
    ff(["-i", fh, "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", full])
    w = wave.open(full)
    sr = w.getframerate()
    a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32).reshape(-1, 2)
    i0, n, nx = int(s0 * sr), int(L * sr), int(X * sr)
    loop = a[i0:i0 + n].copy()
    post = a[i0 + n:i0 + n + nx]
    ramp = np.linspace(0, 1, nx)[:, None]
    loop[:nx] = loop[:nx] * np.sqrt(ramp) + post * np.sqrt(1 - ramp)
    loop *= 0.92 * 32767 / max(1.0, float(np.abs(loop).max()))
    lw = os.path.join(SRC, "bgm_loop.wav")
    wv = wave.open(lw, "wb")
    wv.setnchannels(2); wv.setsampwidth(2); wv.setframerate(sr)
    wv.writeframes(loop.astype(np.int16).tobytes()); wv.close()
    ff(["-i", lw, "-af", "loudnorm=I=-16:TP=-1.5:LRA=7", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "112k", os.path.join(OUT, "bgm_party.mp3")])
    # --- 효과음 (Kenney 인터페이스 사운드 CC0 + 다른 CC0 몇 개)
    sfx("tap", k("toggle_002"), gain_db=-1)
    sfx("lock", k("confirmation_002"))
    sfx("bad", k("error_004"))
    sfx("count", k("bong_001"))
    sfx("go", k("maximize_006"))
    sfx("other", k("pluck_001"), gain_db=-6)
    sfx("tick", k("tick_004"), gain_db=-2)
    sfx("flip", k("drop_003"), gain_db=-3)
    sfx("whoosh", os.path.join(SRC, "whoosh.wav"), ss=0.15, dur=0.9, gain_db=6, fade=0.4)
    sfx("drum", os.path.join(SRC, "snare.wav"), dur=0.45, fade=0.15)
    sfx("stop", os.path.join(SRC, "snare.wav"), dur=0.5, gain_db=0, fade=0.2)
    sfx("bed", os.path.join(SRC, "drums.wav"), dur=12.0, gain_db=-2, fade=1.2)
    sfx("alarm", os.path.join(SRC, "alarm.ogg"), dur=1.7, gain_db=-5, fade=0.2)
    sfx("fanfare", os.path.join(SRC, "fanfare.wav"), dur=3.2, gain_db=-4, fade=0.6)
    sfx("cheer", os.path.join(SRC, "applause.wav"), ss=1.0, dur=2.6, gain_db=5, fade=0.8)
    snare_roll(os.path.join(OUT, "sfx", "roll.mp3"))
    for root, _, fs in os.walk(OUT):
        for f in sorted(fs):
            p = os.path.join(root, f)
            print("%7.1f KB  %s" % (os.path.getsize(p) / 1024, os.path.relpath(p, HERE)))


if __name__ == "__main__":
    main()

# 술게임관 음원 출처와 라이선스

술게임관(술자리 사다리게임)의 배경음과 효과음은 **모두 CC0 1.0(퍼블릭 도메인 헌정)** 음원이에요.
상업 이용·수정·앱 안 포함 모두 허용, 출처 표기 의무 없음 (그래도 아래에 적어 둬요).
코드로 합성한 소리·MIDI는 쓰지 않아요 (COMMON_TRAINING 5-1). 받은 파일을 ffmpeg 로 자르고 크기·음량만 맞춰 mp3 로 줄였어요.
만드는 방법: `python3 tools/drink_build_audio.py` (원본을 아래 주소에서 내려받아 `static/audio/drink/` 에 씀)

라이선스 전문: https://creativecommons.org/publicdomain/zero/1.0/ (CC0 1.0 Universal)
받은 날: 2026-12-03 · 모두 로그인·가입 없이 받음 · 확인한 곳: 각 작품 페이지의 "License(s): CC0"

## 배경음

| 파일 | 원본 | 만든 사람 | 라이선스 | 출처 | 손 본 것 |
| --- | --- | --- | --- | --- | --- |
| `static/audio/drink/bgm_party.mp3` (30초 루프, 약 410KB) | "Funky House" (비치 파티 하우스, 128BPM) | Of Far Different Nature | CC0 | https://opengameart.org/content/funky-house | 5.53초부터 정확히 16마디(30초)만 잘라 끝 0.25초를 앞에 겹쳐 이음매 없는 루프로, -16 LUFS 로 음량 맞춤 |

## 효과음 (`static/audio/drink/sfx/*.mp3`)

| 파일 | 쓰임 | 원본 | 만든 사람 | 라이선스 | 출처 |
| --- | --- | --- | --- | --- | --- |
| `tap` `lock` `bad` `count` `go` `other` `tick` `flip` | 버튼·확정·거절·카운트다운·시작·다른 사람 선택·가로줄 틱·칸 뒤집기 | Interface Sounds 1.0 (toggle_002, confirmation_002, error_004, bong_001, maximize_006, pluck_001, tick_004, drop_003) | Kenney (www.kenney.nl) | CC0 | https://opengameart.org/content/interface-sounds (같은 팩: https://kenney.nl/assets/interface-sounds) |
| `drum` `stop` | 공개 시작 북소리·도착 순간 | "An Interesting Snare Drum Sound" (스네어 한 방) | Pixel Level Beginner (업로더) | CC0 | https://opengameart.org/content/an-interesting-snare-drum-sound |
| `roll` | 두구두구(3초, 점점 빠르고 커짐) | 위 스네어 한 방을 같은 파일로 점점 촘촘히 이어 붙인 것(샘플 편집, 새로 합성 안 함) | 〃 | CC0 | 〃 |
| `bed` | 구슬이 내려가는 동안 깔리는 북소리(12초) | "Horde War Drums loop" | William Hector (업로드 kptemreu) | CC0 | https://opengameart.org/content/horde-war-drums-loop |
| `whoosh` | 2페이지로 넘길 때 | "Air whoosh" | pyranostudios | CC0 | https://opengameart.org/content/air-whoosh |
| `alarm` | 당첨 경고음(1.7초) | "Short alarm" | yd (업로드 qubodup) | CC0 | https://opengameart.org/content/short-alarm |
| `fanfare` | 통과(살았다!) 팡파르(3.2초) | "Hyper-Ultra-Fanfare" | Zane Little Music | CC0 | https://opengameart.org/content/hyper-ultra-fanfare |
| `cheer` | 결과 표가 열릴 때 박수(2.6초) | "Applause in a large hall or church" | eXpl0it3r | CC0 | https://opengameart.org/content/applause-in-a-large-hall-or-church |

## 참고
- 예전(v2 이전) 코드 합성 배경음·효과음(`static/js/drink/synth.js`)은 삭제했어요.
- Mixkit 음악은 약관에 '게임 제외'가 있어 쓰지 않았고, Pixabay 는 이 상자에서 내려받을 수 없어 쓰지 않았어요.
- 글꼴은 `static/fonts` (SIL OFL 1.1), QR 은 qrcode-generator (MIT).

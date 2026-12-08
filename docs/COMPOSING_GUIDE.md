# ACID-309 작곡 가이드

두 TB-303으로 베이스와 응답 리프를 만들고, TR-909로 킥과 백비트를 잡는다. 6음 폴리 신스 `pad`에는 레이브 코드나 멜로디를 얹을 수 있다. v3에서도 JSON의 `version`은 `acid309.song.v1`이다.

## 곡 JSON

| 경로 | 형식과 범위 |
| --- | --- |
| version, title | `acid309.song.v1`, 제목 문자열 |
| bpm, swing | 60–200 BPM, 0.50–0.70. Swing 0.54는 16분음표 두 개의 길이를 54:46으로 나누어 짝수 번째 스텝을 늦춘다. |
| key, scale | 루트 `C`, `F`, `Bb` 등의 음이름. 스케일 `minor`, `major`, `phrygian`, `dorian`, `mixolydian`, `harmonicMinor`, `minorPentatonic`, `chromatic`. 기본값은 C minor다. |
| tb303A, tb303B | 선택 사항. `waveform`은 saw/square, `cutoff`는 20–12000 Hz, `decay`는 0.15–2초. `resonance`, `envMod`, `accent`, `drive`, `delayMix`, `level`은 0–1, `pan`은 −1–1. `delayTimeSteps`는 16분음표 단위 1–16, `delayFeedback`은 0–0.85. |
| drums | 선택 사항. `level`, `punch` 0–1과 `bd`, `sd`, `ch`, `oh`, `cp`, `rs`의 설정. 각 음색은 `level`, `tone`, `snappy` 0–1, `tune` −24–24 반음, `decay` 0.015–2초, `pan` −1–1과 `mute`를 받는다. |
| mix | 선택 사항. `sidechain` 0–1(기본 0.42)은 킥에 맞춰 패드와 두 303의 음량을 낮춘다. `width` 0.5–1.6(기본 1.15)은 135 Hz 하이패스를 거친 Side 신호의 폭을, `glue` 0–1(기본 0.45)은 마스터 버스 압축의 혼합량을 조절한다. |
| patterns.tb303.<ID>.steps | 쉼표로 구분하지 않은 16개 토큰 문자열, 16개 토큰 배열 또는 16개 스텝 객체 배열. 예시 `C2!~ Eb2 . G2 ...`. |
| patterns.drums.<ID>.tracks | 각 드럼에 16글자 문자열 또는 16개 0–1 벨로시티 배열. `X` 1.00, `x` 0.78, `o` 0.42, `g` 0.24, `.` 또는 `-` 0. 빠진 트랙은 쉼표다. |
| patterns.pad.<ID>.steps | 공백으로 구분한 16개 토큰 문자열 또는 16개 토큰·객체 배열. |
| arrangement[] | `name`, `bars`를 넣고, `tb303A`, `tb303B`, `drums`, `pad`에 패턴 ID 또는 null을 넣는다. 모든 섹션을 합해 1–128마디다. |

`!`는 악센트, `~`는 표시한 음에서 바로 다음 음으로 슬라이드, `.` 또는 `-`는 쉼표다. `C2!~`는 악센트와 슬라이드를 함께 쓴다. 다음 스텝이 쉼표면 슬라이드가 끊긴다. 객체 형식은 `{"note":"Bb2","accent":true,"slide":true,"gate":0.75}`이며, `note`에 MIDI 정수 0–127이나 null도 쓸 수 있다. `gate`는 스텝 길이의 0–1 비율이며 기본값은 0.75다. 슬라이드가 이어지면 다음 스텝까지 게이트를 유지한다.

섹션의 두 303을 각각 `tb303AMute`, `tb303BMute`로 끌 수 있다. `drumMute`는 모든 드럼에 적용할 boolean, 음소거할 드럼 ID 배열, 또는 `{"bd":true}` 같은 객체를 받는다.

## 303 오버드라이브, 퍼즈와 래칫

- `driveMode` 기본값은 `classic`이다. `overdrive`는 180 Hz 부근의 저역을 살리면서 중고역을 포화시키고, `fuzz`는 비대칭 하드 클리핑으로 배음을 더 강하게 낸다. `overdrive`, `fuzz` 또는 LFO를 켠 상태에서는 `resonance`가 0.82를 넘으면 피드백이 더 가파르게 증가한다.
- `lfoRate`는 0.1–32 Hz(기본 6), `lfoDepth`는 0–1(기본 0)이다. 깊이 1에서 컷오프에 최대 ±2.2옥타브의 진동을 주며 레조넌스와 진폭도 함께 움직인다. 퍼즈가 필요한 Drop에서 `driveMode: "fuzz"`, `resonance: 0.94`, `drive: 0.85`, `lfoRate: 12`, `lfoDepth: 0.42`부터 조정해 볼 수 있다.
- `*2`, `*3`, `*4`는 16분음표 한 스텝을 2·3·4번으로 나눈다. `F3!*2`, `Gb3!~*3`, `C2*4`처럼 맨 끝에 붙인다. 객체에서는 `ratchet`에 1–4를 넣는다. 각 타격이 엔벌로프를 다시 시작하며, 게이트는 분할 길이의 68%다. 다음 음까지 이어지는 슬라이드는 마지막 타격에 적용한다.

## 폴리 레이브 패드와 멜로디

- 최상위 `pad.preset`은 `ravePad`(기본), `junoStrings`, `acidOrgan`, `hypnoLead`, `raveStab` 중 하나다. `raveStab`은 7개 디튠 톱니파와 빠르게 닫히는 필터로 짧은 레이브 코드에 어울린다. `cutoff` 120–12000 Hz, `resonance` 0–0.85, `attack` 0.004–1.5초, `release` 0.04–2.5초, `detune`, `chorusMix`, `reverbMix`, `level` 0–1, `pan` −1–1을 받는다.
- `F4`, `Ab5`는 단음이다. `Fm`은 기본 4옥타브의 F minor이고, `Fm3`과 `Gbmaj4`는 옥타브를 지정한다. `m`, `min`, `maj`(또는 `M`), `dim`, `aug`, `sus2`, `sus4`, `5`, `7`, `m7`, `maj7`, `M7`, `add9`, `m9`를 쓸 수 있다. 숫자로 끝나는 코드 유형의 옥타브는 `Fm7@3`, `C5@3`처럼 `@` 뒤에 적는다. `Fm7_3`도 허용한다. `C5`와 `C7`을 단독으로 쓰면 단음이다.
- `F4+Ab4+C5`처럼 음을 직접 묶거나 `{"notes":["F4","Ab4","C5"],"velocity":0.74}`로 적는다. 한 스텝은 최대 6음이며, `!`가 붙으면 벨로시티는 0.74에서 0.95가 된다. `-` 또는 `=`는 직전 음이나 코드를 이어 주고, `.`는 릴리스를 시작한다. `{"hold":true}`도 유지 스텝이다.
- 패턴의 16스텝 예시는 `Fm7@3! - - - Dbmaj4 - - . F4+Ab4+C5 - - - Eb4 - = .`이다. 섹션의 `pad`에 패턴 ID를 넣으면 재생되고, `padMute`에 `true`를 넣으면 부드럽게 음소거된다. 패드가 편곡에 포함되면 MIDI에 채널 2(0부터 셈)의 패드 트랙이 추가된다.

## 909 브레이크비트

`drums.kit`은 기본값 `909-detroit`(API/Neve를 거친 TR-909 샘플), `909-sp1200`(12비트 질감), `synth`(기존 합성 음색)를 받는다. 샘플 킥은 중앙에 놓인다. `drums.reverb`는 킥을 제외한 드럼에 스테레오 플레이트를 더한다. 범위는 0–1, 기본값은 0.18이며 `synth`에 0을 지정하면 기존 드라이 합성 킷으로 재생된다.

스네어 트랙 `....x..g....XrfR`처럼 16글자 안에 장식음을 넣을 수 있다. `r`은 스텝 시작과 중간에 두 번(0.56, 0.84), `R`은 스텝을 3등분해 세 번(0.65, 0.82, 1.00) 타격한다. `f`는 0.46의 장식음 뒤 최대 12 ms(또는 스텝의 16%가 더 짧으면 그 길이)에 0.90의 본 타격을 낸다. `g`는 0.24의 고스트 히트다. 정규화된 JSON에서는 `tracks`에 첫 히트의 벨로시티가 남고, `rolls`에 `r`, `R`, `f` 또는 `null`의 배열이 저장된다. `drums.punch`는 0(기본)에서 1까지 드럼 버스 압축과 포화를 더한다.

## 303 모티프와 909 그루브

- TB-303 A는 C1–C3에서 루트, 단3도, 5도, 단7도 등 3–5개 음으로 시작한다. 킥이 가장 무거운 자리에 아주 낮은 음을 반복하는 대신 쉼표를 두거나 한 옥타브 위 음을 둔다.
- 16스텝 중 8–12개에 음을 배치한다. 주제에 옥타브 도약을 한 번 넣고 도약 직전 음에 `~`를 붙인다. 강박은 기준점으로 남기고 뒤쪽 16분음표에 `!`를 옮겨 당김을 만든다. 연속 악센트는 필터를 점점 더 연다.
- TB-303 B는 C2–C4에서 A의 쉼표에 짧게 응답한다. A가 saw면 B는 square부터 시작하고, B의 레벨을 A의 약 절반으로 둔다. `delayTimeSteps: 3`은 점8분음표 딜레이다.
- 909의 기본 박은 킥 `X...x...X...x...`, 클랩 `....x.......x...`로 잡는다. D1에서 닫힌 햇 `..x...o...x...o.`을 넣는다.
- D2에서 오픈 햇 `......o.......x.`과 림 고스트 `.......o.......o`를 추가한다. D3에서 오픈 햇을 `..x...x...x...X.`로 넓히고 닫힌 햇이 다음 16분음표에서 꼬리를 자르게 한다. D4에서 킥 `X...x...X...x..o`와 스네어 `....o.......x..o`로 작은 변형을 만든다.

## 16–64마디 편곡

| 섹션 | 길이 | 에너지와 파라미터 |
| --- | --- | --- |
| Intro | 4–8마디 | A1+D1, A 컷오프 175→310 Hz, 드럼 0.61→0.78 |
| Build | 4–16마디 | A2+D2, 컷오프 310→1550 Hz exp, 레조넌스 0.57→0.86, 드라이브 0.17→0.46 |
| Acid Drop | 4–16마디 | A3+D3, B1 응답 진입. A 컷오프 1230→585 Hz로 닫으며 B 레벨 0.31→0.50 |
| Break | 2–8마디 | A4와 공간계. 킥을 끄고, A 레벨 0.25→0.48과 딜레이 믹스 0.32→0.43 |
| Peak | 4–16마디 | A3+D4+B2. 컷오프 730→3550 Hz exp, 레조넌스 0.75→0.90, 드라이브 0.36→0.63 |
| Outro | 선택, 2–8마디 | A1+D1, 새 프레이즈를 더하기보다 컷오프와 레벨을 닫아 전환 공간 확보 |

`automation`은 섹션의 첫 스텝부터 마지막 스텝까지 적용된다. `{"target":"tb303A.cutoff","from":310,"to":1550,"curve":"exp"}`처럼 작성한다. `linear`는 선형, `exp`는 같은 부호의 두 값 사이에서 지수 변화, 0이 포함되면 제곱 곡선, `step`은 마지막 스텝에서 전환이다. 연속된 섹션을 부드럽게 연결하려면 이전 `to`와 다음 `from`을 맞춘다. 자동화 대상은 두 303의 `cutoff`, `resonance`, `envMod`, `decay`, `accent`, `drive`, `delayMix`, `level`, `lfoRate`, `lfoDepth`와 `drums.level`, `drums.punch`, `drums.reverb`, `mix.sidechain`, `pad.cutoff`, `pad.resonance`, `pad.level`, `pad.reverbMix`, `swing`이다. Swing 자동화는 두 스텝씩 묶어서 적용된다.

## 검증과 반복

1. `get_composing_guide`로 문법과 예시를 읽고 곡 객체를 만든다.
2. `validate_song`을 호출한다. `errors[].path`와 `hint`에 따라 모두 고치고 `warnings`의 패턴 사용과 슬라이드를 확인한다.
3. `analyze_song`으로 실제 오디오를 렌더링한다. 편곡만 빠르게 볼 때 `renderAudio: false`를 지정한다. `outOfScaleSteps`에서 의도한 긴장과 오기를 가려내고, `loopVarietyScore`로 패턴 복제에 그친 섹션을 찾는다.
4. `sectionEnergies`에서 Break가 Drop보다 3 dB 이상 낮고 Build 후반이 전반보다 약해지지 않는지 본다. `integratedLufs`, `truePeakDb`, `spectralBalance`와 `suggestions`를 같이 읽는다. 클럽용 초안은 대략 -16~−6 LUFS에 들어오도록 드럼과 303 레벨로 균형을 잡는다.
5. 해당 JSON 경로의 한두 값만 바꿔 다시 분석한다. 완성곡은 `render_song`으로 WAV/MIDI를 저장하거나 `load_song_to_studio`로 브라우저에 연결한다.

## 32마디 예시


```json
{
  "version": "acid309.song.v1",
  "title": "Acid Warehouse 134",
  "bpm": 134,
  "swing": 0.54,
  "key": "C",
  "scale": "minor",
  "tb303A": {
    "resonance": 0.78,
    "envMod": 0.67,
    "drive": 0.41,
    "delayMix": 0.13,
    "delayFeedback": 0.36,
    "level": 0.86,
    "pan": -0.12
  },
  "tb303B": {
    "waveform": "square",
    "cutoff": 820,
    "resonance": 0.68,
    "decay": 0.22,
    "envMod": 0.49,
    "level": 0.48,
    "delayMix": 0.26,
    "pan": 0.32
  },
  "drums": {
    "level": 0.94,
    "bd": {
      "decay": 0.23
    },
    "ch": {
      "tone": 0.59
    },
    "oh": {
      "decay": 0.28
    },
    "cp": {
      "level": 0.64
    }
  },
  "patterns": {
    "tb303": {
      "A1": {
        "steps": "C2! . C2 . . G1 C2~ Eb2 . C2 . . Bb1 . G1 ."
      },
      "A2": {
        "steps": "C2! . C2~ Eb2 G1 . C2! . C3~ Bb2 . G2 C2 . Bb1 C2"
      },
      "A3": {
        "steps": "C2! C2 . G1 C2~ Eb2! . G2 C2 . Bb1~ C2! . C3!~ G2 ."
      },
      "A4": {
        "steps": "C2 . . . Eb2~ G2 . . C3! . . . Bb2~ G2 . ."
      },
      "B1": {
        "steps": ". . G3! . . C4~ Bb3 . . G3 . Eb3! . . F3 ."
      },
      "B2": {
        "steps": ". Eb3 . G3!~ Bb3 . . C4! . . G3~ Eb3 . F3! . ."
      }
    },
    "drums": {
      "D1": {
        "tracks": {
          "bd": "X...x...x...x...",
          "ch": "..x...o...x...o.",
          "rs": "...........o...."
        }
      },
      "D2": {
        "tracks": {
          "bd": "X...x...X...x...",
          "ch": "..x..ox...x..ox.",
          "oh": "......o.......x.",
          "cp": "....x.......x...",
          "rs": ".......o.......o"
        }
      },
      "D3": {
        "tracks": {
          "bd": "X...x...X...x...",
          "sd": "............o..o",
          "ch": ".o.x.o...o.x.o..",
          "oh": "..x...x...x...X.",
          "cp": "....X.......X...",
          "rs": ".......o...o...x"
        }
      },
      "D4": {
        "tracks": {
          "bd": "X...x...X...x..o",
          "sd": "....o.......x..o",
          "ch": ".o.x.o.x.o.x.o.x",
          "oh": "..x...X...x...X.",
          "cp": "....X.......X...",
          "rs": "...o...x...o...x"
        }
      }
    }
  },
  "arrangement": [
    {
      "name": "Intro",
      "bars": 4,
      "tb303A": "A1",
      "tb303B": null,
      "drums": "D1",
      "automation": [
        {
          "target": "tb303A.cutoff",
          "from": 175,
          "to": 310,
          "curve": "exp"
        },
        {
          "target": "drums.level",
          "from": 0.61,
          "to": 0.78,
          "curve": "linear"
        }
      ]
    },
    {
      "name": "Build",
      "bars": 8,
      "tb303A": "A2",
      "tb303B": null,
      "drums": "D2",
      "automation": [
        {
          "target": "tb303A.cutoff",
          "from": 310,
          "to": 1550,
          "curve": "exp"
        },
        {
          "target": "tb303A.resonance",
          "from": 0.57,
          "to": 0.86,
          "curve": "linear"
        },
        {
          "target": "tb303A.drive",
          "from": 0.17,
          "to": 0.46,
          "curve": "linear"
        },
        {
          "target": "drums.level",
          "from": 0.74,
          "to": 0.92,
          "curve": "linear"
        }
      ]
    },
    {
      "name": "Acid Drop",
      "bars": 8,
      "tb303A": "A3",
      "tb303B": "B1",
      "drums": "D3",
      "automation": [
        {
          "target": "tb303A.cutoff",
          "from": 1230,
          "to": 585,
          "curve": "exp"
        },
        {
          "target": "tb303A.resonance",
          "from": 0.86,
          "to": 0.72,
          "curve": "linear"
        },
        {
          "target": "tb303B.level",
          "from": 0.31,
          "to": 0.5,
          "curve": "linear"
        },
        {
          "target": "tb303B.cutoff",
          "from": 640,
          "to": 1260,
          "curve": "exp"
        }
      ]
    },
    {
      "name": "Break",
      "bars": 4,
      "tb303A": "A4",
      "tb303B": null,
      "drums": null,
      "automation": [
        {
          "target": "tb303A.cutoff",
          "from": 240,
          "to": 750,
          "curve": "exp"
        },
        {
          "target": "tb303A.level",
          "from": 0.25,
          "to": 0.48,
          "curve": "linear"
        },
        {
          "target": "tb303A.delayMix",
          "from": 0.32,
          "to": 0.43,
          "curve": "linear"
        },
        {
          "target": "tb303A.drive",
          "from": 0.17,
          "to": 0.25,
          "curve": "linear"
        }
      ]
    },
    {
      "name": "Peak",
      "bars": 8,
      "tb303A": "A3",
      "tb303B": "B2",
      "drums": "D4",
      "automation": [
        {
          "target": "tb303A.cutoff",
          "from": 730,
          "to": 3550,
          "curve": "exp"
        },
        {
          "target": "tb303A.resonance",
          "from": 0.75,
          "to": 0.9,
          "curve": "linear"
        },
        {
          "target": "tb303A.drive",
          "from": 0.36,
          "to": 0.63,
          "curve": "linear"
        },
        {
          "target": "tb303B.cutoff",
          "from": 920,
          "to": 1780,
          "curve": "exp"
        }
      ]
    }
  ]
}
```

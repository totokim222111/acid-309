# ACID-309 v4 — JSON LLM Composition Studio

> **길이만 지정하고 자연어로 설명하면, 어떤 LLM이 만든 JSON 곡이든 브라우저 안에서 즉시 48kHz 스튜디오 사운드로 렌더링·재생·WAV 다운로드하는 오픈소스 웹 작곡 스튜디오**

- **정적 웹 데모 (Cloudflare Pages · 서버 CPU 0)**: https://acid309.pages.dev/
- **블라인드 A/B/C/D 청음실 (R1·R2·R3)**: https://acid309.pages.dev/ab-test/
- **라이선스**: [GNU AGPL-3.0](LICENSE) · [서드파티 라이선스 고지](THIRD_PARTY_LICENSES.md)

---

## 핵심 특징

### 1. 듀얼 고품질 브라우저 오디오 엔진 (48kHz 스테레오 · 서버 불필요)
- **[openDAW](https://github.com/andremichelle/openDAW) Rust/WASM (`AGPL-3.0`)**: `Cubed`(TB-303), `Vaporisateur`(5유니즌 슈퍼쏘우), `Tubular`(6-OP FM), `Neon`(CZ 위상 왜곡), `Guitar`/`Korpus`(물리 모델), `OpenDrum*` 10종, `DattorroReverb`, `Delay`, `Waveshaper`, `Maximizer`
- **[SpessaSynth](https://github.com/spessasus/spessasynth_core) (`Apache-2.0`) + `GeneralUser-GS.sf2` (287 스튜디오 멀티샘플 프리셋)**: 나일론/일렉/클린 기타, 그랜드 피아노, 로즈, 콘서트 콰이어, 슬로우 스트링, 플루트, 알토 색소폰, 슬랩 베이스, 오케스트라 히트, 재즈/파워/808·909 드럼 킷 + 사용자 `.sf2` 교체 지원
- **기준 게인 매칭 + 마스터 리미터**: openDAW(`-5.0 dB`)와 SF2(`+8.5 dB`)의 버스 기준 게인을 통일하고, 4x 오버샘플 True-Peak 룩어헤드 리미터(`-0.8 dBTP`)와 ITU-R BS.1770 LUFS 계측을 브라우저에서 직접 수행합니다.

### 2. 전면 JSON 기반 LLM 작곡 워크플로
1. **곡 길이 지정 + 자연어 서술 → `LLM 요청문 복사`**: `마디(2~128)` 또는 `초(시간)`만 정하고 나머지는 자유롭게 자연어로 입력하면, 자가 완결형 `acid309.v4` JSON 규격·전체 음원 카탈로그·유효한 8마디 하이브리드 예제가 조립되어 복사됩니다.
2. **LLM 응답 붙여넣기 → 자동 추출·검증·즉시 재생**: 마크다운 설명이나 ```` ```json ```` 코드 블록이 섞인 응답을 그대로 붙여넣어도 자동 추출·검증합니다. 문법 오류나 클리핑/음역 경고 시 **`수정 피드백 복사`**로 LLM에 바로 재요청할 수 있습니다.
3. **48kHz WAV / MIDI / `.od` 원클릭 다운로드**: 실시간 스템 밸런스(`openDAW` / `SF2` 볼륨·뮤트·솔로)를 반영한 48kHz 스테레오 WAV, SMF Format 1 MIDI, openDAW 네이티브 `.od` 프로젝트를 브라우저에서 즉시 내보냅니다.

### 3. 내장 대표 샘플 & 브라우저 로컬 작업 내역
- **대표 샘플 A / B / C** (16마디 하이브리드 JSON):
  - **샘플 A** (`92 BPM · D Minor`) — 재즈힙합·로파이 붐뱁
  - **샘플 B** (`138 BPM · A Minor`) — 유포릭 업리프팅 트랜스
  - **샘플 C** (`124 BPM · F Minor`) — 펑크·디스코 EDM
- **브라우저 로컬 저장 (서버 전송 없음)**:
  - **작업 내역 (`IndexedDB`)**: 렌더링한 커스텀 LLM JSON과 프롬프트를 브라우저에 자동 저장(최대 50곡)하며 언제든 다시 불러와 재생·편집·백업할 수 있습니다.
  - **프롬프트 임시저장 (`localStorage`)**: 작성 중인 프롬프트와 길이 설정을 자동 복원합니다.
  - **SF2 영구 캐시 (`Cache API`)**: 최초 1회 수신한 `GeneralUser-GS.sf2`를 브라우저 캐시에 저장해 재방문 시 즉시 로드합니다.

---

## 로컬 실행 & 정적 빌드

Node.js 22+ 환경에서 별도 런타임 의존성 없이 바로 실행됩니다.

```bash
# 로컬 스튜디오 서버 실행 (V4 메인 /, V3 303·909 라이브 /live/, A/B 청음실 /ab-test/)
npm start

# 단위·통합 테스트 실행
npm test

# Cloudflare Pages 정적 배포용 dist-pages/ 빌드
# (COOP/COEP _headers 생성 + GeneralUser-GS.sf2 무손실 2분할)
npm run build:pages
```

> **참고**: openDAW Rust/WASM 오프라인 엔진은 `SharedArrayBuffer`를 사용하므로 정적 호스팅 시 `Cross-Origin-Opener-Policy: same-origin`과 `Cross-Origin-Embedder-Policy: require-corp` 헤더가 필요합니다(`npm run build:pages`가 `_headers` 파일을 자동 생성합니다).

---

## 디렉터리 구조

- `src/v4/` — `acid309.v4` 카탈로그, 스키마·검증기, LLM 프롬프트 생성기, 대표 샘플·프리셋, 듀얼 엔진 컴파일러, WAV/MIDI 내보내기
- `public/` — V4 메인 UI (`index.html`, `v4/`), V3 303·909 라이브 편집기 (`live/`), 블라인드 청음실 (`ab-test/`)
- `scripts/build-pages-dist.mjs` — Cloudflare Pages 정적 배포 번들 생성기 (SF2 16 MiB 무손실 분할 + `_headers`)
- `src/server/` — 로컬/Docker 실행용 무의존 HTTP 서버 (`COOP`/`COEP`, V3 API, MCP)
- `tests/` — 스키마·컴파일러·WAV·MIDI·HTTP·V3 DSP 자동 테스트

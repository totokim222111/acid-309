# ACID-309 v4 — JSON LLM Composition Studio

> **길이만 지정하고 자연어로 설명하면, 어떤 LLM이 만든 JSON 곡이든 브라우저 안에서 즉시 48kHz 스튜디오 사운드로 렌더링·재생·WAV/MP3 다운로드하는 오픈소스 웹 작곡 스튜디오**

- **정적 웹 데모 (Cloudflare Pages · 서버 CPU 0)**: https://acid309.pages.dev/
- **라이선스**: [GNU AGPL-3.0](LICENSE) · [서드파티 라이선스 고지](THIRD_PARTY_LICENSES.md)

---

## 핵심 특징

### 1. 듀얼 고품질 브라우저 오디오 엔진 (48kHz 스테레오 · 서버 불필요)
- **[openDAW](https://github.com/andremichelle/openDAW) Rust/WASM (`AGPL-3.0`)**: `Cubed`(TB-303), `Vaporisateur`(5유니즌 슈퍼쏘우), `Tubular`(6-OP FM), `Neon`(CZ 위상 왜곡), `Guitar`/`Korpus`(물리 모델), `OpenDrum*` 10종, `DattorroReverb`, `Delay`, `Waveshaper`, `Maximizer`
- **[SpessaSynth](https://github.com/spessasus/spessasynth_core) (`Apache-2.0`) + `GeneralUser-GS.sf2` (287 스튜디오 멀티샘플 프리셋)**: 나일론/일렉/클린 기타, 그랜드 피아노, 로즈, 콘서트 콰이어, 슬로우 스트링, 플루트, 알토 색소폰, 슬랩 베이스, 오케스트라 히트, 재즈/파워/808·909 드럼 킷 + 사용자 `.sf2` 교체 지원
- **기준 게인 매칭 + 마스터 리미터**: openDAW(`-5.0 dB`)와 SF2(`+8.5 dB`)의 버스 기준 게인을 통일하고, 4x 오버샘플 True-Peak 룩어헤드 리미터(`-0.8 dBTP`)와 ITU-R BS.1770 LUFS 계측을 브라우저에서 직접 수행합니다.

### 2. 전면 JSON 기반 LLM 작곡 워크플로 (`간편 작곡` · `고급 스튜디오` 탭 전환)
1. **간편 작곡(기본) / 고급 스튜디오 2모드**: 작곡 지식이 없는 사용자는 **`간편 작곡`**에서 `길이 선택 + 자연어 설명 → LLM 요청문 복사 → 응답 붙여넣기 → 재생·다운로드`만 깔끔하게 사용하고, 세부 조절이 필요하면 상단 **`고급 스튜디오`** 탭으로 전환해 마디/초 정밀 제어, LUFS/dBTP 미터, 실시간 `openDAW`/`SF2` 스템 밸런스(M/S), 커스텀 `.sf2` 교체, MIDI/`.od` 내보내기, 트랙별 실시간 오토메이션을 바로 쓸 수 있습니다.
2. **자연어로 곡 수정하기 (반복 다듬기)**: 방금 들은 곡에 *"드롭을 더 강렬하게"*, *"길이를 2배로"* 같은 자연어 수정 요청을 적어 **`수정 요청문 복사`**를 누르면 현재 곡 JSON과 수정 지시가 합쳐진 프롬프트가 복사됩니다. AI의 새 응답을 다시 붙여넣어 바로 재생하고 작업 내역에서 이전 버전과 비교할 수 있습니다.
3. **48kHz WAV / 192kbps MP3 / MIDI / `.od` 원클릭 다운로드**: 실시간 스템 밸런스(`openDAW` / `SF2` 볼륨·뮤트·솔로)를 반영한 48kHz 스테레오 WAV, LAME WASM 192kbps 스테레오 MP3, SMF Format 1 MIDI, openDAW 네이티브 `.od` 프로젝트를 브라우저에서 즉시 내보냅니다.
4. **로컬 오프라인 stdio MCP 서버 (`bin/acid309-v4-mcp.mjs`)**: `acid309_spec`, `acid309_validate`, `acid309_render` 3개 툴로 AI 에이전트가 웹 접속 없이 로컬 `dist-pages`에서 직접 MP3/WAV/MIDI를 생성할 수 있습니다.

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
# 로컬 스튜디오 서버 실행 (V4 메인 /, V3 303·909 라이브 /live/)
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

- `src/v4/` — `acid309.v4` 카탈로그, 스키마·검증기, LLM 프롬프트 생성기, 대표 샘플·프리셋, 듀얼 엔진 컴파일러, WAV/MP3/MIDI 내보내기
- `public/` — V4 메인 UI (`index.html`, `v4/`), V3 303·909 라이브 편집기 (`live/`)
- `scripts/build-pages-dist.mjs` — Cloudflare Pages 정적 배포 번들 생성기 (SF2 16 MiB 무손실 분할 + `_headers`)
- `src/server/` — 로컬/Docker 실행용 무의존 HTTP 서버 (`COOP`/`COEP`, V3 API, MCP)
- `tests/` — 스키마·컴파일러·WAV·MIDI·HTTP·V3 DSP 자동 테스트

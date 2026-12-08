import {
  AUTOMATION_PARAMS, DELAY_PARAMS, DRUMS, MASTER_PARAMS, OPENDAW_INSTRUMENTS,
  REVERB_PARAMS, SCALES, SF2_PRESETS, TRACK_PARAMS,
} from './v4-catalog.js';

const golden = {
  version: 'acid309.v4', title: '저녁 파도', bpm: 128, key: 'A', scale: 'minor', swing: .53,
  tracks: [
    { id: 'beat', engine: 'opendaw', instrument: 'drumkit', params: { kitStyle: 'trance' }, volume: -3 },
    { id: 'saw', engine: 'opendaw', instrument: 'supersaw', params: { role: 'pad', unison: 5 }, volume: -10, reverbSend: .4 },
    { id: 'acid', engine: 'opendaw', instrument: 'acid303', params: { waveform: 'saw', resonance: .7, drive: .25 }, volume: -8 },
    { id: 'guitar', engine: 'sf2', preset: 'nylon_guitar', volume: -4, pan: -.25, reverbSend: .25 },
    { id: 'choir', engine: 'sf2', preset: 'concert_choir', volume: -9, pan: .18, reverbSend: .4 },
  ],
  patterns: {
    intro: { bars: 1, tracks: {
      guitar: 'A4 . C5 . E5 - . G4 A4 . E5 . D5 - C5 .',
      saw: 'Am7 - - - - - - - . . . . . . . .',
    } },
    chorus: { bars: 1, tracks: {
      beat: { bd: 'X...x...X...x...', cp: '....x.......X...', oh: '..x...x...x...x.' },
      saw: '[A3,C4,E4,G4] - - - - - - - . . . . . . . .',
      acid: 'A2! . A2 C3~ E3 . A2? . A2! . G2~ E2 A2 . C3 A2',
      guitar: [{ step: .4, notes: ['A3', 'E4', 'A4'], len: 5, vel: .86, strum: { seconds: .014 } },
        { step: 8.2, note: 'E5', len: 3, vel: .78 }],
      choir: 'Am7 - - - - - - - - - - - - - - .',
    } },
    variation: { bars: 1, tracks: {
      beat: { bd: 'X...x...X.......', cp: '....x.......r...' },
      saw: 'Fmaj7 - - - - - - - . . . . . . . .',
      acid: 'F2! . C3~ . E3 . A2? . F2! . G2~ E2 F2 . . .',
      guitar: 'C5 . E5 F5 . E5 - . C5 . A4 . G4 . A4 .',
    } },
    outro: { bars: 1, tracks: {
      choir: 'Am - - - - - - - - - - - - . . .',
      guitar: 'E5 - - . C5 - . . A4 - - - . . . .',
    } },
  },
  arrangement: [
    { name: 'Intro', bars: 2, pattern: 'intro' },
    { name: 'Chorus', bars: 3, pattern: 'chorus', automation: [{ track: 'acid', param: 'cutoff', from: .22, to: .69 }] },
    { name: 'Variation', bars: 2, pattern: 'variation', automation: [{ track: 'saw', param: 'cutoff', from: .66, to: .47 }] },
    { name: 'Outro', bars: 1, pattern: 'outro' },
  ],
};

const formatParams = (rules) => Object.entries(rules).map(([key, rule]) =>
  `${key} ${rule.values ? rule.values.join('|') : `${rule.min}..${rule.max}`} (기본 ${rule.default})`).join(', ');

export function buildLlmPrompt({ bars = 16, lengthMode = 'bars', targetSeconds = null, description = '', includeExample = true } = {}) {
  if (lengthMode !== 'bars' && lengthMode !== 'seconds') throw new RangeError('lengthMode는 bars 또는 seconds입니다.');
  if (lengthMode === 'bars' && (!Number.isInteger(bars) || bars < 2 || bars > 128)) throw new RangeError('bars는 2–128 정수입니다.');
  if (lengthMode === 'seconds' && (!Number.isFinite(targetSeconds) || targetSeconds < 480 / 220 || targetSeconds > 768)) {
    throw new RangeError('targetSeconds는 2마디·220 BPM부터 128마디·40 BPM까지의 초 단위 길이입니다.');
  }
  if (typeof description !== 'string' || typeof includeExample !== 'boolean') throw new TypeError('description은 문자열, includeExample은 불리언입니다.');
  const length = lengthMode === 'seconds'
    ? `목표 연주 시간은 ${targetSeconds}초입니다. 설명에 어울리는 BPM과 정수 마디 수를 고르세요. 4/4에서 (arrangement의 bars 합) * 4 * 60 / bpm이 목표에 최대한 가까워야 합니다. JSON에는 bpm과 각 구간의 bars만 씁니다.`
    : `요청 길이는 정확히 ${bars}마디입니다. arrangement의 bars 합을 ${bars}로 맞추세요.`;
  const groups = Object.groupBy(Object.entries(SF2_PRESETS), ([, patch]) => patch.category);
  const sfCatalog = Object.entries(groups).map(([category, entries]) =>
    `- **${category}** ${entries.map(([id, p]) => `${id}(${p.bank}:${p.program} ${p.koName})`).join(', ')}. ${entries[0][1].tips}.`);
  return [
    '당신은 ACID-309 v4 작곡 프로듀서입니다. 아래 사용자의 설명으로 재생 가능한 한 곡을 작성하세요.',
    length, '', '## 사용자의 설명', description, '',
    '## JSON 구조',
    '- 최상위에 version "acid309.v4", title(1–160자), bpm(40–220), key(C, F#, Eb 등), scale, swing(0.50–0.72, 기본 0.50), tracks, patterns, arrangement를 씁니다. 박자는 4/4입니다.',
    `- scale은 ${Object.keys(SCALES).join(', ')} 중 하나입니다. key 기본 C, scale 기본 minor입니다.`,
    `- 선택 효과 객체 reverb에 ${formatParams(REVERB_PARAMS)}를 쓸 수 있습니다.`,
    `- 선택 효과 객체 delay에 ${formatParams(DELAY_PARAMS)}를 쓸 수 있습니다. beats의 단위는 4분음표입니다.`,
    `- 선택 master 객체에 ${formatParams(MASTER_PARAMS)}를 쓸 수 있습니다. 세 gain의 단위는 dB입니다.`,
    '- tracks에 1–12개를 넣으세요. 각 트랙에 고유 id(영숫자로 시작, 이후 영숫자·_·-, 최대 64자), 선택 label, engine, 믹서 필드를 씁니다.',
    `- 트랙 믹서 필드 ${formatParams(TRACK_PARAMS)}는 선택입니다. volume은 dB, pan은 -1 왼쪽과 +1 오른쪽, sidechain은 킥에 맞춘 덕킹의 양입니다. chorusSend는 SF2에서 사용합니다.`,
    '- engine "opendaw" 트랙에는 instrument와 선택 params 객체를 씁니다. 열린 필터나 짧은 엔벌로프는 악기 역할에 맞추세요.',
    ...Object.entries(OPENDAW_INSTRUMENTS).map(([id, item]) => `  - **${id}** (${item.device}, ${item.role}) — ${formatParams(item.params)}.`),
    '- supersaw의 attack, decay, release는 초, detune은 센트입니다. acid303은 모노포닉이므로 한 스텝에 음 하나만 씁니다.',
    '- engine "sf2" 트랙에는 preset을 씁니다. 아래 키를 그대로 쓰세요. 괄호는 bank:program이며 드럼 그룹은 drum bank입니다.',
    ...sfCatalog,
    '- preset "custom"에는 bank(0–127, 드럼은 128도 가능), program(0–127), isDrum(true/false)을 track에 추가해 SF2의 다른 패치를 선택할 수 있습니다.',
    '- patterns는 이름을 키로 갖는 객체입니다. 값은 {"bars":1,"tracks":{"트랙ID":패턴}}입니다. bars는 1–128 정수이고 생략 시 패턴에서 추론합니다. 생략한 트랙은 해당 구간에서 쉽니다.',
    '- arrangement는 순서대로 연주할 1–32개 객체 배열입니다. 각 객체는 {"name":"Intro","bars":4,"pattern":"패턴이름","automation":[]} 형태입니다. 구간이 패턴보다 길면 반복하고 전체 길이는 2–128마디입니다.',
    `- automation은 선택입니다. {"track":"트랙ID","param":"cutoff","from":0.2,"to":0.7}은 해당 구간의 시작에서 끝까지 램프입니다. ${formatParams(AUTOMATION_PARAMS)}를 쓸 수 있습니다. 같은 구간에서 같은 트랙·파라미터는 한 번만 씁니다.`,
    '', '## 패턴 표기',
    '- 멜로디 문자열은 공백으로 나눈 16개(1마디) 또는 32개(2마디) 토큰입니다. . 쉼, - 직전 음 연장, ! 강세(0.98), ~ 슬라이드(음가 × 1.15), ? 고스트(0.45). ! ~ ?는 음표 또는 코드 뒤에 붙입니다.',
    '- C4, F#3, Eb2, Bb5는 음이름입니다. [F#3,A3,C#4] 또는 [D3,F#3,A3]!는 동시 연주입니다. F#m7, Dmaj7, E, Dm, Eb5, Cm9, G7, Asus2, Bbdim도 쓸 수 있습니다. 파워 코드는 D:5처럼 쓰면 옥타브와 구분됩니다. Eb5는 파워 코드, [Eb5]는 높은 미♭입니다.',
    '- 정밀한 패턴은 [{"step":0.25,"notes":["C4","E4"],"len":3.5,"vel":0.86,"slide":false,"strum":{"seconds":0.015}}]처럼 씁니다. step은 0부터 시작하는 16분음표 인덱스이며 소수 허용, len도 스텝 단위입니다. note(음 하나) 또는 notes(1–16음)를 쓰고 MIDI 번호 0–127도 가능합니다. vel은 0.01–1입니다. strum 숫자나 {"beats":0.05}는 박 단위, {"seconds":0.015}는 초 단위입니다.',
    `- 드럼 레인에는 ${Object.keys(DRUMS).join(', ')}를 씁니다. 각 레인은 16/32자의 ASCII 문자열입니다. . 쉼, g 고스트(0.38), x 히트(0.82), X 강세(1.0), r 플램입니다. 또는 [{"step":4,"vel":0.9}]처럼 해당 드럼의 이벤트 배열을 쓰세요.`,
    '', '## 편곡과 믹스',
    '- 요청 길이에 맞춰 인트로/빌드 → 드롭/코러스 → 변주/브리지 → 아웃트로의 에너지 곡선을 만드세요. 짧은 곡은 이 흐름을 압축하세요.',
    '- 장르에 맞으면 openDAW 신스/드럼과 SF2 실제 악기를 겹치세요. 킥과 베이스의 역할, 음역, 타이밍을 나누고 볼륨은 보통 -12..+1 dB에서 균형을 잡으세요.',
    '- 컷오프, 센드, 드라이브, 볼륨 램프로 에너지를 움직이세요. 중요한 훅은 반복하고 필, 악기 출입, 보이싱으로 변주하세요.',
    '- 결과는 유효한 JSON 객체 하나만 ```json 코드 블록으로 반환하세요. 설명, 주석, 후행 쉼표는 생략하세요.',
    ...(includeExample ? ['', '## 유효한 8마디 예제', '아래 예제는 형식 참고용입니다. 실제 곡의 길이와 음악은 사용자 요청에 맞추세요.',
      '```json', JSON.stringify(golden), '```'] : []),
  ].join('\n');
}

export function buildRevisionPrompt(currentSong, revisionRequest, { includeCatalog = true } = {}) {
  if (!currentSong || typeof currentSong !== 'object') {
    throw new TypeError('수정할 현재 곡 JSON 객체가 필요합니다.');
  }
  const reqText = String(revisionRequest || '').trim();
  if (!reqText) {
    throw new RangeError('수정 요청 내용을 입력하세요.');
  }
  const sfKeys = Object.keys(SF2_PRESETS).join(', ');
  const odKeys = Object.entries(OPENDAW_INSTRUMENTS)
    .map(([id, item]) => `${id}(${formatParams(item.params)})`).join('; ');
  const lines = [
    '당신은 ACID-309 v4 작곡 프로듀서입니다. 아래 [현재 곡 JSON]을 기반으로 사용자의 [수정 요청]만 정확히 반영해 완성된 새 `acid309.v4` JSON 전체를 반환하세요.',
    '',
    '## 수정 요청',
    reqText,
    '',
    '## 수정 원칙',
    '- 요청에서 바꾸라고 한 부분(분위기·BPM·길이·악기·리듬·드롭·멜로디·볼륨·오토메이션 등)은 과감하고 음악적으로 확실히 개선하세요.',
    '- 언급되지 않은 기존 곡의 좋은 요소(조성·핵심 모티프·전체 밸런스)는 자연스럽게 유지하세요.',
    '- 수정된 부분만 일부 조각으로 주지 말고, ACID-309에 바로 붙여넣어 재생할 수 있는 **완전한 전체 JSON 객체 하나**만 ```json 코드 블록으로 반환하세요.',
    '- 설명, 주석, 후행 쉼표는 넣지 마세요. 특정 실존 가수나 아티스트 이름은 제목·구간명에 넣지 마세요.',
  ];
  if (includeCatalog) {
    lines.push(
      '',
      '## 스키마 요약',
      `- version: "acid309.v4", bpm: 40–220, scale: ${Object.keys(SCALES).join(', ')}, swing: 0.50–0.72, 전체 arrangement bars 합: 2–128마디`,
      `- openDAW 악기: ${odKeys}`,
      `- SF2 프리셋 키: ${sfKeys} (또는 preset:"custom" + bank/program/isDrum)`,
      `- 드럼 레인: ${Object.keys(DRUMS).join(', ')} (16/32자 . g x X r 또는 이벤트 배열)`,
      `- 오토메이션 param: ${Object.keys(AUTOMATION_PARAMS).join(', ')}`,
    );
  }
  lines.push(
    '',
    '## 현재 곡 JSON',
    '```json',
    JSON.stringify(currentSong),
    '```',
  );
  return lines.join('\n');
}

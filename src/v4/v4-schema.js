import {
  AUTOMATION_PARAMS, DELAY_PARAMS, DRUMS, MASTER_PARAMS, OPENDAW_INSTRUMENTS,
  PITCH_CLASSES, REVERB_PARAMS, SCALES, SF2_PRESETS, TRACK_PARAMS, isDrumTrack,
} from './v4-catalog.js';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const numberIn = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const integerIn = (value, min, max) => Number.isInteger(value) && numberIn(value, min, max);
const pitchClass = (name) => (PITCH_CLASSES[name[0]] + (name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0) + 12) % 12;
const notePattern = /^([A-G][#b]?)(-?[0-9])$/;
const chordIntervals = {
  '': [0, 4, 7], m: [0, 3, 7], '5': [0, 7], '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10],
  '9': [0, 4, 7, 10, 14], m9: [0, 3, 7, 10, 14], maj9: [0, 4, 7, 11, 14], sus2: [0, 2, 7],
  sus4: [0, 5, 7], dim: [0, 3, 6], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], aug: [0, 4, 8],
  '6': [0, 4, 7, 9], m6: [0, 3, 7, 9], add9: [0, 4, 7, 14],
};

function literalPitch(value) {
  if (integerIn(value, 0, 127)) return value;
  const match = typeof value === 'string' && value.match(notePattern);
  if (match) {
    const [, root, octave] = match;
    const natural = PITCH_CLASSES[root[0]];
    const midi = 12 * (Number(octave) + 1) + natural + (root[1] === '#' ? 1 : root[1] === 'b' ? -1 : 0);
    if (integerIn(midi, 0, 127)) return midi;
  }
  throw new RangeError(`음이름 또는 MIDI 번호가 올바르지 않습니다 (${String(value)}).`);
}

function tokenPitches(token) {
  if (token.startsWith('[') && token.endsWith(']')) return token.slice(1, -1).split(',').map(literalPitch);
  // Bare Eb5 is the brief's power chord. Explicit pitches such as [Eb5] always mean a single note.
  if (token !== 'Eb5' && notePattern.test(token)) return [literalPitch(token)];
  const match = token.match(/^([A-G][b#]?)(:?)([a-zA-Z0-9]*)$/);
  if (!match || !Object.hasOwn(chordIntervals, match[3])) throw new SyntaxError(`코드 기호가 올바르지 않습니다 (${token}).`);
  const root = 48 + pitchClass(match[1]);
  return chordIntervals[match[3]].map((interval) => root + interval);
}

function removeTrailingCommas(text) {
  let quoted = false;
  let escaped = false;
  let previous = '';
  return text.replace(/./gs, (char, index) => {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') {
        quoted = false;
        previous = char;
      }
    } else {
      if (char === '"') quoted = true;
      else if (char === ',' && previous && !'[{,'.includes(previous)) {
        let next = index + 1;
        while (next < text.length && /\s/.test(text[next])) next++;
        if (text[next] === ']' || text[next] === '}') return ' ';
      }
      if (!/\s/.test(char)) previous = char;
    }
    return char;
  });
}

function balancedSpan(text, start) {
  const stack = [];
  let quoted = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') stack.push(char);
    else if (char === '}' || char === ']') {
      if (stack.pop() !== (char === '}' ? '{' : '[')) return -1;
      if (!stack.length) return i + 1;
    }
  }
  return -1;
}

export function extractJsonFromText(rawText) {
  if (typeof rawText !== 'string') throw new TypeError('JSON 텍스트를 입력하세요.');
  const raw = rawText.trim();
  try { return JSON.parse(raw); } catch {}
  const fence = /(?:^|\n)[ \t]*```(?:json)?[ \t]*\r?\n/i.exec(rawText);
  const fencedStart = fence ? fence.index + fence[0].length : 0;
  const closingFence = fence && /\r?\n[ \t]*```/.exec(rawText.slice(fencedStart));
  const source = closingFence ? rawText.slice(fencedStart, fencedStart + closingFence.index) : rawText.slice(fencedStart);
  let start = source.search(/\S/);
  let end = source.length;
  if (!fence && !/^[\s\uFEFF]*[\[{]/.test(source)) {
    const objectStart = source.search(/\{\s*(?:"|\}|$)|\[\s*(?:["{\[\]\d-]|true\b|false\b|null\b)/);
    start = objectStart === -1 ? Math.max(0, start) : objectStart;
    if (objectStart !== -1) {
      const span = balancedSpan(source, start);
      if (span !== -1) end = span;
    }
  } else if (!fence && start !== -1) {
    const span = balancedSpan(source, start);
    if (span !== -1 && /^\s*[^\s"'\[\]{},:0-9+.-]/.test(source.slice(span))) end = span;
  }
  start = Math.max(0, start);
  const candidate = removeTrailingCommas(source.slice(start, end));
  try { return JSON.parse(candidate); }
  catch (error) {
    const offset = /\bposition (\d+)/i.exec(error.message)?.[1];
    const location = /\bline (\d+) column (\d+)/i.exec(error.message);
    const localIndex = offset !== undefined ? Number(offset) : location
      ? candidate.split('\n').slice(0, Number(location[1]) - 1).reduce((sum, line) => sum + line.length + 1, 0) + Number(location[2]) - 1
      : /end|unterminated/i.test(error.message) ? candidate.length : 0;
    const lines = rawText.slice(0, fencedStart + start + localIndex).split('\n');
    throw new SyntaxError(`JSON 문법 오류 (${lines.length}행, ${lines.at(-1).length + 1}열). 따옴표, 쉼표, 괄호를 확인하세요.`);
  }
}

function explicitEvents(input, limit, defaultPitch) {
  return input.map((event, index) => {
    if (!object(event) || !numberIn(event.step, 0, limit - .000001)) throw new RangeError(`이벤트 ${index + 1}의 step 범위가 올바르지 않습니다.`);
    const values = event.notes ?? (event.note === undefined ? [defaultPitch] : [event.note]);
    if (event.notes !== undefined && event.note !== undefined) throw new TypeError('이벤트에 note 또는 notes 하나만 쓰세요.');
    if (!Array.isArray(values) || !integerIn(values.length, 1, 16)) throw new TypeError('notes에는 1–16개의 음을 입력하세요.');
    const notes = [...new Set(values.map(literalPitch))];
    const len = event.len ?? Math.min(defaultPitch === undefined ? 1 : .8, limit - event.step);
    const vel = event.vel ?? .82;
    if (!numberIn(len, .000001, limit) || event.step + len > limit + 1e-7 || !numberIn(vel, .01, 1)) throw new RangeError('이벤트의 len 또는 vel 범위가 올바르지 않습니다.');
    if (event.slide !== undefined && typeof event.slide !== 'boolean') throw new TypeError('slide는 true 또는 false입니다.');
    const strum = event.strum;
    if (strum !== undefined && !numberIn(strum, 0, 4)
      && !(object(strum) && ((numberIn(strum.beats, 0, 4) && strum.seconds === undefined)
      || (numberIn(strum.seconds, 0, 2) && strum.beats === undefined)))) throw new RangeError('strum은 박 단위 숫자, {beats} 또는 {seconds}입니다.');
    return { step: event.step, notes, len, vel, ...(event.slide && { slide: true }), ...(strum !== undefined && { strum }) };
  });
}

export function parseStepPattern(input, { bars, drum = false } = {}) {
  const ASCII_LENGTHS = [16, 32];
  if (Array.isArray(input)) return explicitEvents(input, (bars ?? 2) * 16);
  if (typeof input === 'string') {
    const tokens = input.trim().split(/\s+/);
    if (!ASCII_LENGTHS.includes(tokens.length) || (bars && tokens.length > bars * 16)) throw new RangeError('멜로디 패턴은 16 또는 32개의 토큰이어야 합니다.');
    const events = [];
    let previous = null;
    for (const [step, token] of tokens.entries()) {
      if (token === '-') {
        if (!previous) throw new SyntaxError(`${step + 1}번째 스텝에서 이을 음표가 없습니다.`);
        previous.len++;
      } else if (token === '.') previous = null;
      else {
        const modifier = token.at(-1);
        const marked = Object.hasOwn({ '!': 1, '~': 1, '?': 1 }, modifier);
        const slide = modifier === '~';
        previous = { step, notes: tokenPitches(marked ? token.slice(0, -1) : token), len: 1,
          vel: modifier === '!' ? .98 : modifier === '?' ? .45 : .82, ...(slide && { slide: true }) };
        events.push(previous);
      }
    }
    return events;
  }
  if (!object(input)) throw new TypeError('패턴은 문자열, 이벤트 배열 또는 드럼 레인 객체여야 합니다.');
  const events = [];
  for (const [lane, hits] of Object.entries(input)) {
    if (!Object.hasOwn(DRUMS, lane)) throw new RangeError(`알 수 없는 드럼 레인 (${lane}).`);
    const { note } = DRUMS[lane];
    if (Array.isArray(hits)) events.push(...explicitEvents(hits, (bars ?? 2) * 16, note));
    else {
      if (typeof hits !== 'string' || !ASCII_LENGTHS.includes(hits.length) || /[^.gxXr]/.test(hits)
        || (bars && hits.length > bars * 16)) throw new SyntaxError(`${lane} 레인은 .gxXr 문자 16개 또는 32개로 입력하세요.`);
      for (let step = 0; step < hits.length; step++) {
        if (hits[step] === '.') continue;
        if (hits[step] === 'r') events.push({ step, notes: [note], len: .22, vel: .38 });
        events.push({ step: step + (hits[step] === 'r' ? .25 : 0), notes: [note], len: .7,
          vel: ({ g: .38, x: .82, X: 1, r: .91 })[hits[step]] });
      }
    }
  }
  if (!Object.keys(input).length && !drum) throw new TypeError('빈 패턴입니다.');
  return events.sort((a, b) => a.step - b.step);
}

function inferredBars(lane) {
  if (typeof lane === 'string') return lane.trim().split(/\s+/).length > 16 ? 2 : 1;
  if (Array.isArray(lane)) return lane.reduce((bars, event) => {
    const end = Number(event?.step) + Number(event?.len ?? 1);
    return Number.isFinite(end) ? Math.max(bars, Math.ceil(end / 16)) : bars;
  }, 1);
  if (object(lane)) return Math.max(1, ...Object.values(lane).map((hits) => typeof hits === 'string'
    ? (hits.length > 16 ? 2 : 1) : Array.isArray(hits) ? inferredBars(hits) : 1));
  return 1;
}

export function validateAndNormalizeV4Song(input) {
  const errors = [];
  const warnings = [];
  const stats = {
    totalBars: 0, durationSec: 0, trackCount: 0, opendawTrackCount: 0, sf2TrackCount: 0,
    totalNotes: 0, sectionCount: 0, outOfScaleRatio: 0, dynamicVariety: 0,
  };
  if (!object(input)) return { valid: false, song: null, errors: ['곡은 JSON 객체여야 합니다.'], warnings, stats };
  function parameters(source, rules, path, ignoreUnknown = false) {
    if (source !== undefined && !object(source)) errors.push(`${path} 객체가 필요합니다.`);
    if (object(source) && !ignoreUnknown) {
      for (const key of Object.keys(source)) if (!Object.hasOwn(rules, key)) errors.push(`${path}.${key} 항목을 사용할 수 없습니다.`);
    }
    return Object.fromEntries(Object.entries(rules).map(([key, rule]) => {
      const value = object(source) && Object.hasOwn(source, key) ? source[key] : rule.default;
      if (rule.values ? !rule.values.includes(value) : !numberIn(value, rule.min, rule.max)) {
        errors.push(`${path}.${key} 범위는 ${rule.values?.join(', ') ?? `${rule.min}–${rule.max}`}입니다.`);
        return [key, rule.default];
      }
      return [key, value];
    }));
  }
  const version = 'acid309.v4';
  if (input.version !== undefined && input.version !== version) errors.push(`version은 ${version}이어야 합니다.`);
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > 160) errors.push('title은 1–160자입니다.');
  const bpm = input.bpm;
  if (!numberIn(bpm, 40, 220)) errors.push('bpm은 40–220입니다.');
  const { key = 'C', scale = 'minor', swing = .5 } = input;
  if (typeof key !== 'string' || !/^[A-G][b#]?$/.test(key)) errors.push('key는 C, F#, Eb 같은 음이름입니다.');
  if (typeof scale !== 'string' || !Object.hasOwn(SCALES, scale)) errors.push(`scale은 ${Object.keys(SCALES).join(', ')} 중 하나입니다.`);
  if (!numberIn(swing, .5, .72)) errors.push('swing은 0.50–0.72입니다.');
  const reverb = parameters(input.reverb, REVERB_PARAMS, 'reverb');
  const delay = parameters(input.delay, DELAY_PARAMS, 'delay');
  const master = parameters(input.master, MASTER_PARAMS, 'master');
  const trackById = new Map();
  const tracks = [];
  if (!Array.isArray(input.tracks) || !integerIn(input.tracks.length, 1, 12)) errors.push('tracks는 1–12개입니다.');
  else for (const entry of input.tracks) {
    if (!object(entry) || typeof entry.id !== 'string' || !idPattern.test(entry.id) || trackById.has(entry.id)) {
      errors.push('tracks의 id는 영문자/숫자로 시작하는 고유한 영문자, 숫자, -, _ 이름이어야 합니다.');
      continue;
    }
    const { id, engine, instrument, preset } = entry;
    const path = `tracks.${id}`;
    const track = { id, label: entry.label ?? id, engine, ...parameters(entry, TRACK_PARAMS, path, true) };
    if (typeof track.label !== 'string' || !track.label.trim() || track.label.length > 160) errors.push(`${path}.label은 1–160자입니다.`);
    if (engine === 'opendaw' && Object.hasOwn(OPENDAW_INSTRUMENTS, instrument)) {
      track.instrument = instrument;
      track.params = parameters(entry.params, OPENDAW_INSTRUMENTS[instrument].params, `${path}.params`);
    } else if (engine === 'sf2' && (preset === 'custom' || Object.hasOwn(SF2_PRESETS, preset))) {
      track.preset = preset;
      if (preset === 'custom') {
        const { bank, program, isDrum } = entry.patch ?? entry;
        if (!integerIn(bank, 0, 128) || !integerIn(program, 0, 127) || typeof isDrum !== 'boolean'
          || (bank === 128 && !isDrum)) errors.push(`${path}의 custom 프리셋에는 bank 0–127 (드럼은 128도 허용), program 0–127, isDrum이 필요합니다.`);
        Object.assign(track, { bank, program, isDrum });
      }
    } else errors.push(`${path}의 engine과 instrument/preset 조합이 올바르지 않습니다.`);
    tracks.push(track);
    trackById.set(id, track);
  }
  const patterns = Object.create(null);
  if (!object(input.patterns) || !Object.keys(input.patterns).length) errors.push('patterns에 이름이 붙은 패턴을 하나 이상 입력하세요.');
  else for (const [id, value] of Object.entries(input.patterns)) {
    if (!idPattern.test(id) || !object(value) || !object(value.tracks)) {
      errors.push(`patterns.${id}에 유효한 이름과 tracks 객체가 필요합니다.`);
      continue;
    }
    const bars = value.bars ?? Math.max(1, ...Object.values(value.tracks).map(inferredBars));
    if (!integerIn(bars, 1, 128)) {
      errors.push(`patterns.${id}.bars는 1–128입니다.`);
      continue;
    }
    const lanes = Object.create(null);
    for (const [trackId, lane] of Object.entries(value.tracks)) {
      const path = `patterns.${id}.tracks.${trackId}`;
      if (!trackById.has(trackId)) {
        errors.push(`${path}의 트랙이 존재하지 않습니다.`);
        continue;
      }
      const track = trackById.get(trackId);
      const drum = isDrumTrack(track);
      try {
        if (object(lane) && !drum) throw new TypeError('드럼 레인 객체는 드럼 트랙에서만 사용할 수 있습니다.');
        const events = parseStepPattern(lane, { bars, drum });
        if (track.instrument === 'acid303' && events.some(({ notes }) => notes.length > 1)) throw new TypeError('acid303은 한 스텝에 한 음만 연주합니다.');
        lanes[trackId] = events;
      } catch (error) { errors.push(`${path}: ${error.message}`); }
    }
    patterns[id] = { bars, tracks: lanes };
  }
  const arrangement = [];
  if (!Array.isArray(input.arrangement) || !integerIn(input.arrangement.length, 1, 32)) errors.push('arrangement는 1–32개 구간입니다.');
  else for (const [index, section] of input.arrangement.entries()) {
    const path = `arrangement[${index}]`;
    if (!object(section) || !integerIn(section.bars, 1, 128) || typeof section.pattern !== 'string' || !Object.hasOwn(patterns, section.pattern)) {
      errors.push(`${path}의 bars 또는 pattern 참조가 올바르지 않습니다.`);
      continue;
    }
    const name = section.name ?? `Section ${index + 1}`;
    if (typeof name !== 'string' || !name.trim() || name.length > 160) errors.push(`${path}.name은 1–160자입니다.`);
    const automation = [];
    const automated = new Set();
    if (section.automation !== undefined && !Array.isArray(section.automation)) errors.push(`${path}.automation은 배열입니다.`);
    else for (const ramp of section.automation ?? []) {
      const spec = object(ramp) && Object.hasOwn(AUTOMATION_PARAMS, ramp.param) && AUTOMATION_PARAMS[ramp.param];
      const lane = spec && `${ramp.track}:${ramp.param}`;
      if (!spec || !trackById.has(ramp.track) || automated.has(lane)
        || !numberIn(ramp.from, spec.min, spec.max) || !numberIn(ramp.to, spec.min, spec.max)) {
        errors.push(`${path}.automation에 잘못된 트랙, 파라미터, 범위 또는 중복 램프가 있습니다.`);
        continue;
      }
      automated.add(lane);
      automation.push({ track: ramp.track, param: ramp.param, from: ramp.from, to: ramp.to });
    }
    arrangement.push({ name, bars: section.bars, pattern: section.pattern, automation });
  }
  stats.totalBars = arrangement.reduce((sum, section) => sum + section.bars, 0);
  if (!integerIn(stats.totalBars, 2, 128)) errors.push('전체 arrangement 길이는 2–128마디입니다.');
  stats.durationSec = numberIn(bpm, 40, 220) ? stats.totalBars * 240 / bpm : 0;
  stats.trackCount = tracks.length;
  stats.opendawTrackCount = tracks.filter(({ engine }) => engine === 'opendaw').length;
  stats.sf2TrackCount = tracks.filter(({ engine }) => engine === 'sf2').length;
  stats.sectionCount = arrangement.length;
  if (errors.length) return { valid: false, song: null, errors, warnings, stats };

  const allowed = new Set(SCALES[scale].map((interval) => (pitchClass(key) + interval) % 12));
  let melodic = 0;
  let outside = 0;
  let quietest = 1;
  let loudest = 0;
  const textures = new Set();
  for (const section of arrangement) {
    const pattern = patterns[section.pattern];
    const counts = [];
    for (const [id, events] of Object.entries(pattern.tracks)) {
      const drum = isDrumTrack(trackById.get(id));
      let count = 0;
      for (let bar = 0; bar < section.bars; bar += pattern.bars) {
        for (const event of events) {
          if (event.step >= (section.bars - bar) * 16) continue;
          count += event.notes.length;
          for (const note of event.notes) {
            if (drum) continue;
            melodic++;
            if (!allowed.has(note % 12)) outside++;
          }
          quietest = Math.min(quietest, event.vel);
          loudest = Math.max(loudest, event.vel);
        }
      }
      stats.totalNotes += count;
      if (count) counts.push(id);
    }
    textures.add(counts.sort().join(','));
  }
  stats.outOfScaleRatio = melodic ? outside / melodic : 0;
  stats.dynamicVariety = Math.max(0, loudest - quietest);
  if (!stats.totalNotes) warnings.push('편곡 구간에 연주되는 음이 없습니다.');
  if (stats.outOfScaleRatio > .2) warnings.push('멜로디 음의 20% 이상이 지정한 음계 밖에 있습니다.');
  if (stats.totalBars >= 8 && stats.totalNotes && textures.size === 1
    && new Set(arrangement.map(({ pattern }) => pattern)).size === 1 && !arrangement.some(({ automation }) => automation.some(({ from, to }) => from !== to))) {
    warnings.push('8마디 이상 같은 편곡이 반복됩니다. 새 레이어, 패턴 또는 오토메이션을 추가하세요.');
  }
  const song = { version, title, bpm, key, scale, swing, reverb, delay, master, tracks, patterns, arrangement };
  return { valid: true, song, errors, warnings, stats };
}

export function buildFeedbackPrompt(rawText, validationResult, audioMetrics) {
  const issues = [...(validationResult?.errors ?? []), ...(validationResult?.warnings ?? [])];
  if (audioMetrics) {
    if (audioMetrics.clipped || audioMetrics.peakDbfs >= 0) issues.push('클리핑이 감지되었습니다. 트랙과 마스터 게인을 내려 주세요.');
    if (audioMetrics.lufs === null || audioMetrics.lufs < -40) issues.push('무음 또는 지나치게 작은 레벨입니다. 패턴과 트랙 레벨을 확인하세요.');
    else if (audioMetrics.lufs > -6.5) issues.push('마스터 라우드니스가 높습니다. 피크와 다이내믹을 확인하세요.');
  }
  if (!issues.length) return '';
  return [
    '다음 ACID-309 v4 작곡 JSON을 수정해 주세요. 곡의 의도와 요청 길이를 유지하고 아래 문제를 해결해 주세요.',
    ...issues.map((issue) => `- ${issue}`),
    '설명 없이 완성된 JSON 객체 하나를 ```json 코드 블록으로 반환하세요.',
    '', '원본 입력', typeof rawText === 'string' ? rawText : JSON.stringify(rawText ?? null),
  ].join('\n');
}

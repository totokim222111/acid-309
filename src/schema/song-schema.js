import { noteToMidi, NOTE_PATTERN } from '../dsp/math.js';
import {
  AUTOMATION_RANGES, BPM_RANGE, DRIVE_MODES, DRUMS, DRUM_DEFAULTS, DRUM_RANGES, DRUM_ROLLS, DRUM_VELOCITY,
  DRUM_KITS, DRUM_KIT_DEFAULT, DRUM_REVERB_DEFAULT, MIX_DEFAULTS, MIX_RANGES, PARAM_RANGES,
  normalizePadStep, normalizeStep, PAD_DEFAULTS, PAD_PRESETS, PAD_RANGES, PAD_STEP_TOKEN_PATTERN,
  PAD_STEP_TOKEN_SOURCE, STEP_TOKEN_PATTERN, STEP_TOKEN_SOURCE, SWING_RANGE, SYNTHS, SYNTH_DEFAULTS, SYNTH_RANGES,
} from '../dsp/settings.js';

export const SONG_VERSION = 'acid309.song.v1';
export const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10], harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  minorPentatonic: [0, 3, 5, 7, 10], chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

const number = ([minimum, maximum], type = 'number') => ({ type, minimum, maximum });
const bool = { type: 'boolean' };
const text = (maxLength) => ({ type: 'string', minLength: 1, maxLength, pattern: '\\S' });
const object = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const array = (items, minItems, maxItems) => ({ type: 'array', items, minItems, maxItems });
const alternatives = (...anyOf) => ({ anyOf });
const nil = { type: 'null' };
const idPattern = '^[A-Za-z0-9_-]{1,48}(?![\\s\\S])';
const id = { type: 'string', pattern: idPattern };
const ranges = (table) => Object.fromEntries(Object.entries(table).map(([key, range]) => [key, number(range)]));
const drumKeys = (schema) => Object.fromEntries(DRUMS.map((key) => [key, schema]));
const patternBank = (pattern) => ({ type: 'object', maxProperties: 128, propertyNames: id, additionalProperties: pattern });
const stepSequence = (source, maxLength, examples) => ({
  type: 'string', minLength: 31, maxLength,
  pattern: String.raw`^\s*${source}(?:\s+${source}){15}\s*(?![\s\S])`,
  description: `${examples} 같은 토큰 16개를 공백으로 구분하세요.`,
});
const noteName = { type: 'string', pattern: NOTE_PATTERN.source, maxLength: 7 };
const stepObject = object({
  note: alternatives(noteName, number([0, 127], 'integer'), nil),
  accent: bool, slide: bool, gate: number([0, 1]), ratchet: number([1, 4], 'integer'),
}, ['note']);
const padStepObject = object({ notes: array(noteName, 0, 6), velocity: number([0, 1]), hold: bool });
const drumTrack = alternatives({ type: 'string', minLength: 16, maxLength: 16, pattern: '^[Xxo.rgfR\\-]{16}$' }, array(number([0, 1]), 16, 16));
const drumRolls = object(drumKeys(array({ enum: [...Object.keys(DRUM_ROLLS), null] }, 16, 16)));
const synthParams = object({ waveform: { enum: ['saw', 'square'] }, driveMode: { enum: DRIVE_MODES }, ...ranges(SYNTH_RANGES) });
const drumParams = object({ ...ranges(DRUM_RANGES), mute: bool });
const automation = {
  ...object({
    target: { enum: Object.keys(AUTOMATION_RANGES) },
    from: { type: 'number' }, to: { type: 'number' }, curve: { enum: ['linear', 'exp', 'step'] },
  }, ['target', 'from', 'to']),
  allOf: Object.entries(AUTOMATION_RANGES).map(([target, range]) => ({
    if: { properties: { target: { const: target } }, required: ['target'] },
    then: { properties: { from: number(range), to: number(range) } },
  })),
};

export const SONG_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'acid309://schema',
  title: 'ACID-309 Song',
  ...object({
    version: { const: SONG_VERSION },
    title: text(120),
    bpm: number(BPM_RANGE),
    swing: { ...number(SWING_RANGE), default: 0.5 },
    key: { type: 'string', pattern: '^[A-G][#b]?(?![\\s\\S])', default: 'C' },
    scale: { enum: Object.keys(SCALES), default: 'minor' },
    tb303A: synthParams,
    tb303B: synthParams,
    pad: object({ preset: { enum: PAD_PRESETS }, ...ranges(PAD_RANGES) }),
    drums: object({
      kit: { enum: DRUM_KITS, default: DRUM_KIT_DEFAULT },
      reverb: { ...number(PARAM_RANGES['drums.reverb']), default: DRUM_REVERB_DEFAULT },
      level: number([0, 1]), punch: number([0, 1]), seed: number([0, 4294967295], 'integer'), ...drumKeys(drumParams),
    }),
    mix: object(Object.fromEntries(Object.entries(MIX_RANGES).map(([key, range]) => [key, {
      ...number(range), default: MIX_DEFAULTS[key],
    }]))),
    patterns: object({
      tb303: patternBank(object({
        steps: alternatives(
          array(alternatives(stepObject, { type: 'string', pattern: STEP_TOKEN_PATTERN.source, maxLength: 11 }), 16, 16),
          stepSequence(STEP_TOKEN_SOURCE, 232, 'C2!*2, Eb2~ 또는 .'),
        ),
      }, ['steps'])),
      pad: patternBank(object({
        steps: alternatives(
          array(alternatives(padStepObject, { type: 'string', pattern: PAD_STEP_TOKEN_PATTERN.source, maxLength: 48 }), 16, 16),
          stepSequence(PAD_STEP_TOKEN_SOURCE, 800, 'Fm7@3, C4+G4, - 또는 .'),
        ),
      }, ['steps'])),
      drums: patternBank(object({ tracks: object(drumKeys(drumTrack)), rolls: drumRolls }, ['tracks'])),
    }, ['tb303', 'drums']),
    arrangement: array(object({
      name: text(80), bars: number([1, 128], 'integer'),
      tb303A: alternatives(id, nil), tb303B: alternatives(id, nil), drums: alternatives(id, nil), pad: alternatives(id, nil),
      tb303AMute: bool, tb303BMute: bool, padMute: bool,
      tb303ADriveMode: alternatives({ enum: DRIVE_MODES }, nil),
      tb303BDriveMode: alternatives({ enum: DRIVE_MODES }, nil),
      padPreset: alternatives({ enum: PAD_PRESETS }, nil),
      drumKit: alternatives({ enum: DRUM_KITS }, nil),
      drumMute: alternatives(bool, array({ enum: DRUMS }, 0, 6), object(drumKeys(bool))),
      automation: array(automation, 0, Object.keys(AUTOMATION_RANGES).length),
    }, ['name', 'bars']), 1, 128),
  }, ['version', 'title', 'bpm', 'patterns', 'arrangement']),
  $comment: 'Runtime also checks MIDI octave range, arrangement references, unique automation targets, and summed bars (1–128).',
};

const isObject = (value) => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const types = {
  object: isObject, array: Array.isArray, null: (value) => value === null,
  string: (value) => typeof value === 'string', boolean: (value) => typeof value === 'boolean',
  number: Number.isFinite, integer: Number.isInteger,
};
const issue = (path, message, hint) => ({ path, message, hint });
const at = (path, key) => /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
const matchesType = (value, schema) => !schema.type || types[schema.type](value);

function inspect(value, schema, path, errors) {
  if (errors.length >= 100) return;
  const add = (message, hint) => errors.push(issue(path, message, hint));
  if (schema.anyOf) {
    const candidates = schema.anyOf.filter((entry) => matchesType(value, entry));
    let best;
    for (const candidate of candidates) {
      const branch = [];
      inspect(value, candidate, path, branch);
      if (!branch.length) return;
      if (!best || branch.length < best.length) best = branch;
    }
    if (best) errors.push(...best.slice(0, 100 - errors.length));
    else add('허용된 JSON 형식과 일치하지 않습니다.', `형식: ${schema.anyOf.map(({ type, enum: values }) => type ?? values?.join(', ')).join(' | ')}`);
    return;
  }
  if (!matchesType(value, schema)) {
    add('값의 형식이 올바르지 않습니다.', `JSON type: ${schema.type}${schema.minimum !== undefined ? ` (${schema.minimum}–${schema.maximum})` : ''}`);
    return;
  }
  if (schema.const !== undefined && value !== schema.const) add('지원하지 않는 값입니다.', `정확한 값: ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value)) add('지원 목록에 없는 값입니다.', `허용 값: ${schema.enum.join(', ')}`);
  if (schema.minimum !== undefined && (value < schema.minimum || value > schema.maximum)) {
    add('숫자가 허용 범위를 벗어났습니다.', `${schema.minimum}–${schema.maximum} 범위의 ${schema.type} 값을 입력하세요.`);
  }
  if (schema.type === 'string') {
    if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity)) {
      add('문자열 길이가 올바르지 않습니다.', `${schema.minLength ?? 0}–${schema.maxLength}자를 입력하세요.`);
    } else if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      add('문자열 문법이 올바르지 않습니다.', schema.description ?? `패턴: ${schema.pattern}`);
    }
  }
  if (schema.type === 'array') {
    if (value.length < schema.minItems || value.length > schema.maxItems) {
      add('배열 항목 수가 올바르지 않습니다.', schema.minItems === schema.maxItems
        ? `정확히 ${schema.minItems}개 항목을 입력하세요.` : `${schema.minItems}–${schema.maxItems}개 항목을 입력하세요.`);
    } else {
      for (let i = 0; i < value.length; i++) inspect(value[i], schema.items, `${path}[${i}]`, errors);
    }
  }
  if (schema.type === 'object') {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(issue(at(path, key), '필수 속성이 없습니다.', `${key} 속성을 추가하세요.`));
    }
    const entries = Object.entries(value);
    if (entries.length > (schema.maxProperties ?? Infinity)) {
      add('패턴 개수가 너무 많습니다.', `최대 ${schema.maxProperties}개를 사용할 수 있습니다.`);
      return;
    }
    for (const [key, entry] of entries) {
      if (errors.length >= 100) break;
      const entryPath = at(path, key);
      if (schema.propertyNames) inspect(key, schema.propertyNames, entryPath, errors);
      if (schema.properties && Object.hasOwn(schema.properties, key)) inspect(entry, schema.properties[key], entryPath, errors);
      else if (schema.additionalProperties === false) errors.push(issue(entryPath, '정의되지 않은 속성입니다.', `허용 속성: ${Object.keys(schema.properties).join(', ')}`));
      else inspect(entry, schema.additionalProperties, entryPath, errors);
    }
  }
}

export function validateAndNormalizeSong(input) {
  const errors = [];
  const warnings = [];
  const fail = () => ({ valid: false, errors, warnings, song: null });
  inspect(input, SONG_JSON_SCHEMA, '$', errors);
  if (errors.length) return fail();

  const used = { tb303: new Set(), drums: new Set(), pad: new Set() };
  const stepBank = (bank, normalize, hint) => Object.fromEntries(Object.entries(input.patterns[bank] ?? {}).map(([id, { steps }]) => {
    const path = `${at(at('$.patterns', bank), id)}.steps`;
    const tokens = typeof steps === 'string' ? steps.trim().split(/\s+/) : steps;
    const normalized = tokens.map((token, i) => {
      const step = normalize(token);
      if (!step) errors.push(issue(`${path}[${i}]`, '음표 또는 스텝 표기가 올바르지 않습니다.', hint));
      return step;
    });
    return [id, { steps: normalized }];
  }));
  const tb303 = stepBank('tb303', normalizeStep, 'MIDI 0–127 또는 C-1–G9 범위의 음표(예: Bb2!~*2)와 . 또는 -를 사용하세요.');
  const pad = stepBank('pad', normalizePadStep, 'C-1–G9 범위의 음표를 최대 6개 입력하세요. 코드 Fm7@3, 유지 - 또는 =, 쉼표 .도 사용할 수 있습니다.');
  const drums = Object.fromEntries(Object.entries(input.patterns.drums).map(([id, { tracks, rolls }]) => {
    const pattern = { tracks: {} };
    for (const voice of DRUMS) {
      const track = tracks[voice];
      const shorthand = typeof track === 'string' ? [...track] : null;
      const markers = Array.from({ length: 16 }, (_, i) => Object.hasOwn(DRUM_ROLLS, shorthand?.[i])
        ? shorthand[i] : rolls?.[voice]?.[i] ?? null);
      pattern.tracks[voice] = shorthand?.map((hit) => DRUM_VELOCITY[hit]) ?? track?.slice()
        ?? markers.map((marker) => DRUM_ROLLS[marker]?.primary ?? 0);
      if (markers.some(Boolean)) (pattern.rolls ??= {})[voice] = markers;
    }
    return [id, pattern];
  }));

  let totalBars = 0;
  const arrangement = input.arrangement.map((section, index) => {
    const path = `$.arrangement[${index}]`;
    totalBars += section.bars;
    for (const lane of [...SYNTHS, 'drums', 'pad']) {
      const reference = section[lane];
      const bank = SYNTHS.includes(lane) ? 'tb303' : lane;
      if (reference == null) continue;
      if (!Object.hasOwn(input.patterns[bank] ?? {}, reference)) {
        errors.push(issue(`${path}.${lane}`, `패턴 "${reference}"이(가) 없습니다.`, `patterns.${bank}에 해당 ID를 추가하거나 참조를 null로 설정하세요.`));
      } else used[bank].add(reference);
    }
    const targets = new Set();
    const automation = (section.automation ?? []).map((entry, i) => {
      const targetPath = `${path}.automation[${i}]`;
      const range = AUTOMATION_RANGES[entry.target];
      if (targets.has(entry.target)) errors.push(issue(`${targetPath}.target`, '같은 섹션에 자동화 대상이 중복됩니다.', '대상마다 자동화 항목 하나를 사용하세요.'));
      targets.add(entry.target);
      for (const edge of ['from', 'to']) inspect(entry[edge], number(range), `${targetPath}.${edge}`, errors);
      return { ...entry, curve: entry.curve ?? 'linear' };
    });
    return {
      name: section.name.trim(), bars: section.bars,
      tb303A: section.tb303A ?? null, tb303B: section.tb303B ?? null, drums: section.drums ?? null,
      tb303AMute: section.tb303AMute ?? false, tb303BMute: section.tb303BMute ?? false,
      pad: section.pad ?? null, padMute: section.padMute ?? false,
      ...(section.tb303ADriveMode ? { tb303ADriveMode: section.tb303ADriveMode } : {}),
      ...(section.tb303BDriveMode ? { tb303BDriveMode: section.tb303BDriveMode } : {}),
      ...(section.padPreset ? { padPreset: section.padPreset } : {}),
      ...(section.drumKit ? { drumKit: section.drumKit } : {}),
      drumMute: Object.fromEntries(DRUMS.map((voice) => [voice, Array.isArray(section.drumMute)
        ? section.drumMute.includes(voice) : typeof section.drumMute === 'boolean' ? section.drumMute : section.drumMute?.[voice] ?? false])),
      automation,
    };
  });
  if (totalBars > 128) errors.push(issue('$.arrangement', `전체 길이가 ${totalBars}마디입니다.`, 'arrangement[].bars의 합을 1–128로 조정하세요.'));
  if (errors.length) return fail();
  for (const bank of ['tb303', 'drums', 'pad']) {
    for (const id of Object.keys(input.patterns[bank] ?? {})) {
      if (!used[bank].has(id)) warnings.push(issue(at(`$.patterns.${bank}`, id), '편곡에서 사용하지 않는 패턴입니다.', '섹션에서 이 ID를 참조하면 재생됩니다.'));
    }
  }
  for (const [id, { steps }] of Object.entries(tb303)) {
    for (let i = 0; i < 15; i++) {
      if (steps[i].slide && steps[i + 1].note === null) {
        warnings.push(issue(`${at('$.patterns.tb303', id)}.steps[${i}].slide`, '다음 스텝이 쉼표여서 슬라이드하지 않습니다.', '다음 스텝에 음표를 입력하거나 ~를 지우세요.'));
      }
    }
  }
  return {
    valid: true, errors, warnings,
    song: {
      version: SONG_VERSION, title: input.title.trim(), bpm: input.bpm, swing: input.swing ?? 0.5,
      key: input.key ?? 'C', scale: input.scale ?? 'minor',
      tb303A: { ...SYNTH_DEFAULTS, ...input.tb303A },
      tb303B: { ...SYNTH_DEFAULTS, waveform: 'square', level: 0.49, pan: 0.21, ...input.tb303B },
      pad: { ...PAD_DEFAULTS, ...input.pad },
      mix: { ...MIX_DEFAULTS, ...input.mix },
      drums: {
        level: input.drums?.level ?? 0.88, seed: input.drums?.seed ?? 309, punch: input.drums?.punch ?? 0,
        kit: input.drums?.kit ?? DRUM_KIT_DEFAULT, reverb: input.drums?.reverb ?? DRUM_REVERB_DEFAULT,
        ...Object.fromEntries(DRUMS.map((voice) => [voice, { ...DRUM_DEFAULTS[voice], ...input.drums?.[voice] }])),
      },
      patterns: { tb303, drums, pad }, arrangement,
    },
  };
}

export function requireSong(input) {
  const result = validateAndNormalizeSong(input);
  if (!result.valid) throw Object.assign(new TypeError('유효한 ACID-309 곡이 필요합니다.'), { statusCode: 422, validation: result });
  return result.song;
}

export const tonicMidi = (key) => noteToMidi(`${key}4`);

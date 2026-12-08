import { interpolate, midiToNote, noteToMidi } from './math.js';

export const SYNTHS = ['tb303A', 'tb303B'];
export const DRUMS = ['bd', 'sd', 'ch', 'oh', 'cp', 'rs'];
export const BPM_RANGE = [60, 200];
export const SWING_RANGE = [0.5, 0.7];
export const SAMPLE_RATE_RANGE = [8000, 96000];
export const SYNTH_RANGES = {
  cutoff: [20, 12000], resonance: [0, 1], envMod: [0, 1], decay: [0.15, 2],
  accent: [0, 1], drive: [0, 1], delayMix: [0, 1], delayTimeSteps: [1, 16],
  delayFeedback: [0, 0.85], level: [0, 1], pan: [-1, 1],
  lfoRate: [0.1, 32], lfoDepth: [0, 1],
};
export const DRIVE_MODES = ['classic', 'overdrive', 'fuzz'];
export const SYNTH_DEFAULTS = {
  waveform: 'saw', cutoff: 460, resonance: 0.62, envMod: 0.61, decay: 0.31, accent: 0.63,
  drive: 0.33, delayMix: 0.12, delayTimeSteps: 3, delayFeedback: 0.32, level: 0.77, pan: 0,
  driveMode: 'classic', lfoRate: 6, lfoDepth: 0,
};
export const PAD_PRESETS = ['ravePad', 'junoStrings', 'acidOrgan', 'hypnoLead', 'raveStab'];
export const PAD_RANGES = {
  cutoff: [120, 12000], resonance: [0, 0.85], attack: [0.004, 1.5], release: [0.04, 2.5],
  detune: [0, 1], chorusMix: [0, 1], reverbMix: [0, 1], level: [0, 1], pan: [-1, 1],
};
export const PAD_DEFAULTS = {
  preset: 'ravePad', cutoff: 2200, resonance: 0.22, attack: 0.08, release: 0.55,
  detune: 0.38, chorusMix: 0.55, reverbMix: 0.42, level: 0.44, pan: 0,
};
export const DRUM_KITS = ['909-detroit', '909-sp1200', 'synth'];
export const DRUM_KIT_DEFAULT = DRUM_KITS[0];
export const DRUM_REVERB_DEFAULT = 0.18;
export const DRUM_RANGES = { level: [0, 1], tune: [-24, 24], decay: [0.015, 2], tone: [0, 1], snappy: [0, 1], pan: [-1, 1] };
const drum = (level, decay, pan, tone = 0.5) => ({ level, decay, pan, tone, tune: 0, snappy: 0.62, mute: false });
export const DRUM_DEFAULTS = {
  bd: drum(0.95, 0.24, 0, 0.52), sd: drum(0.53, 0.13, 0.04), ch: drum(0.44, 0.045, -0.29),
  oh: drum(0.51, 0.23, 0.3), cp: drum(0.57, 0.17, -0.11), rs: drum(0.47, 0.085, 0.36),
};
export const MIX_RANGES = { sidechain: [0, 1], width: [0.5, 1.6], glue: [0, 1] };
export const MIX_DEFAULTS = { sidechain: 0.42, width: 1.15, glue: 0.45 };
export const PARAM_RANGES = {
  bpm: BPM_RANGE, swing: SWING_RANGE, 'drums.level': [0, 1], 'drums.punch': [0, 1], 'drums.reverb': [0, 1],
  ...Object.fromEntries(Object.entries(MIX_RANGES).map(([key, range]) => ['mix.' + key, range])),
  ...Object.fromEntries(Object.entries(PAD_RANGES).map(([key, range]) => ['pad.' + key, range])),
  ...Object.fromEntries(SYNTHS.flatMap((voice) => Object.entries(SYNTH_RANGES).map(([key, range]) => [`${voice}.${key}`, range]))),
  ...Object.fromEntries(DRUMS.flatMap((voice) => Object.entries(DRUM_RANGES).map(([key, range]) => [`drums.${voice}.${key}`, range]))),
};
const automatedKeys = ['cutoff', 'resonance', 'envMod', 'decay', 'accent', 'drive', 'delayMix', 'level', 'lfoRate', 'lfoDepth'];
export const AUTOMATION_RANGES = Object.fromEntries(
  ['swing', 'drums.level', 'drums.punch', 'drums.reverb', 'mix.sidechain', 'pad.cutoff', 'pad.resonance', 'pad.level', 'pad.reverbMix',
    ...SYNTHS.flatMap((voice) => automatedKeys.map((key) => `${voice}.${key}`))]
    .map((target) => [target, PARAM_RANGES[target]]),
);

export const automationValue = ({ from, to, curve }, position) => interpolate(from, to, position, curve);
export const sectionProgress = (stepPosition, totalSteps) => stepPosition / (totalSteps - 1);
export const sixteenthUnits = (step, swing) => step % 2 === 0 ? 2 * swing : 2 * (1 - swing);

export const STEP_TOKEN_SOURCE = String.raw`(?:[.-]|[A-Ga-g][#b]?-?\d+(?:!~?|~!?)?(?:\*[234])?)`;
export const STEP_TOKEN_PATTERN = new RegExp(String.raw`^${STEP_TOKEN_SOURCE}(?![\s\S])`);
export const DRUM_ROLLS = {
  r: { primary: 0.56, extras: [[1 / 2, 0.84]] },
  R: { primary: 0.65, extras: [[1 / 3, 0.82], [2 / 3, 1]] },
  f: { primary: 0.46, extras: [[0.16, 0.90, 0.012]] },
};
export const DRUM_VELOCITY = {
  X: 1, x: 0.78, o: 0.42, g: 0.24, '.': 0, '-': 0,
  ...Object.fromEntries(Object.entries(DRUM_ROLLS).map(([marker, { primary }]) => [marker, primary])),
};
export const RATCHET_GATE = 0.68;

export function normalizeStep(input) {
  let note, accent, slide, gate, ratchet;
  if (typeof input === 'string') {
    if (!STEP_TOKEN_PATTERN.test(input)) return null;
    note = /^[.-]$/.test(input) ? null : input.replace(/[!~]|\*[234]$/g, '');
    accent = input.includes('!');
    slide = input.includes('~');
    if (input.includes('*')) ratchet = Number(input.at(-1));
  } else if (input && typeof input === 'object') {
    ({ note, accent, slide, gate, ratchet } = input);
  } else return null;
  if (note !== null && !Number.isFinite(noteToMidi(note))) return null;
  if (accent !== undefined && typeof accent !== 'boolean') return null;
  if (slide !== undefined && typeof slide !== 'boolean') return null;
  if (gate !== undefined && (!Number.isFinite(gate) || gate < 0 || gate > 1)) return null;
  if (ratchet !== undefined && (!Number.isInteger(ratchet) || ratchet < 1 || ratchet > 4)) return null;
  if (note === null) return { note: null, accent: false, slide: false, gate: 0, ratchet: 1 };
  return { note: midiToNote(noteToMidi(note)), accent: accent ?? false, slide: slide ?? false, gate: gate ?? 0.75, ratchet: ratchet ?? 1 };
}

const CHORD_INTERVALS = {
  m: [0, 3, 7], maj: [0, 4, 7], min: [0, 3, 7], M: [0, 4, 7], dim: [0, 3, 6],
  aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7], 5: [0, 7],
  7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], M7: [0, 4, 7, 11],
  add9: [0, 4, 7, 14], m9: [0, 3, 7, 10, 14],
};
const PAD_ROOT = String.raw`[A-Ga-g][#b]?`;
const PAD_NOTE = String.raw`${PAD_ROOT}-?\d+`;
const PAD_CHORD = String.raw`(${PAD_ROOT})(?:(sus2|sus4|maj7|m7|M7|add9|m9|5|7)(?:[@_](-?\d+))?|(maj|min|dim|aug|m|M)(?:@?(-?\d+))?)`;
const PAD_CHORD_PATTERN = new RegExp(String.raw`^${PAD_CHORD}(?![\s\S])`);
export const PAD_STEP_TOKEN_SOURCE = String.raw`(?:[.=-]|(?:${PAD_NOTE}(?:\+${PAD_NOTE}){0,5}|${PAD_CHORD})!?)`;
export const PAD_STEP_TOKEN_PATTERN = new RegExp(String.raw`^${PAD_STEP_TOKEN_SOURCE}(?![\s\S])`);

export function normalizePadStep(input) {
  let notes, velocity, hold;
  if (typeof input === 'string') {
    if (!PAD_STEP_TOKEN_PATTERN.test(input)) return null;
    if (input === '.' || input === '-' || input === '=') return { notes: [], velocity: 0, hold: input !== '.' };
    const token = input.replace(/!$/, '');
    velocity = input.endsWith('!') ? 0.95 : 0.74;
    const chord = PAD_CHORD_PATTERN.exec(token);
    // C5 and C7 are single notes. Use C5@4 or C7@4 for the chord qualities.
    if (!Number.isFinite(noteToMidi(token)) && chord) {
      const [, root, numberedQuality, numberedOctave, namedQuality, namedOctave] = chord;
      const base = noteToMidi(root + (namedOctave ?? numberedOctave ?? '4'));
      notes = CHORD_INTERVALS[namedQuality ?? numberedQuality].map((interval) => base + interval);
    } else notes = token.split('+');
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    ({ notes, velocity, hold } = input);
    if (notes === undefined && hold === true) notes = [];
    if (!Array.isArray(notes) || notes.some((note) => typeof note !== 'string')) return null;
  } else return null;
  if (hold !== undefined && typeof hold !== 'boolean') return null;
  if (velocity !== undefined && (!Number.isFinite(velocity) || velocity < 0 || velocity > 1)) return null;
  if (notes.length > 6 || (hold && notes.length > 0)) return null;
  const pitches = Array.from(notes, noteToMidi);
  if (!pitches.every(Number.isFinite)) return null;
  const canonical = [...new Set(pitches)].sort((a, b) => a - b).map(midiToNote);
  return { notes: canonical, velocity: canonical.length ? velocity ?? 0.74 : 0, hold: hold ?? false };
}

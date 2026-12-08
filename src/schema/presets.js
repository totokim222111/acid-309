import { readFileSync } from 'node:fs';
import { requireSong, SONG_VERSION } from './song-schema.js';

const loadSongPreset = (filename) => JSON.parse(readFileSync(new URL(`./presets/${filename}`, import.meta.url), 'utf8'));
const acid = (steps) => ({ steps });
const rhythm = (tracks) => ({ tracks });
const sweep = (target, from, to, curve = 'linear') => ({ target, from, to, curve });
const part = (name, bars, tb303A, drums, tb303B = null, automation = [], extra = {}) => ({
  name, bars, tb303A, tb303B, drums, automation, ...extra,
});

const warehouse = {
  version: SONG_VERSION, title: 'Acid Warehouse 134', bpm: 134, swing: 0.54, key: 'C', scale: 'minor',
  tb303A: { resonance: 0.78, envMod: 0.67, drive: 0.41, delayMix: 0.13, delayFeedback: 0.36, level: 0.86, pan: -0.12 },
  tb303B: { waveform: 'square', cutoff: 820, resonance: 0.68, decay: 0.22, envMod: 0.49, level: 0.48, delayMix: 0.26, pan: 0.32 },
  drums: { level: 0.94, bd: { decay: 0.23 }, ch: { tone: 0.59 }, oh: { decay: 0.28 }, cp: { level: 0.64 } },
  patterns: {
    tb303: {
      A1: acid('C2! . C2 . . G1 C2~ Eb2 . C2 . . Bb1 . G1 .'),
      A2: acid('C2! . C2~ Eb2 G1 . C2! . C3~ Bb2 . G2 C2 . Bb1 C2'),
      A3: acid('C2! C2 . G1 C2~ Eb2! . G2 C2 . Bb1~ C2! . C3!~ G2 .'),
      A4: acid('C2 . . . Eb2~ G2 . . C3! . . . Bb2~ G2 . .'),
      B1: acid('. . G3! . . C4~ Bb3 . . G3 . Eb3! . . F3 .'),
      B2: acid('. Eb3 . G3!~ Bb3 . . C4! . . G3~ Eb3 . F3! . .'),
    },
    drums: {
      D1: rhythm({ bd: 'X...x...x...x...', ch: '..x...o...x...o.', rs: '...........o....' }),
      D2: rhythm({ bd: 'X...x...X...x...', ch: '..x..ox...x..ox.', oh: '......o.......x.', cp: '....x.......x...', rs: '.......o.......o' }),
      D3: rhythm({ bd: 'X...x...X...x...', sd: '............o..o', ch: '.o.x.o...o.x.o..', oh: '..x...x...x...X.', cp: '....X.......X...', rs: '.......o...o...x' }),
      D4: rhythm({ bd: 'X...x...X...x..o', sd: '....o.......x..o', ch: '.o.x.o.x.o.x.o.x', oh: '..x...X...x...X.', cp: '....X.......X...', rs: '...o...x...o...x' }),
    },
  },
  arrangement: [
    part('Intro', 4, 'A1', 'D1', null, [sweep('tb303A.cutoff', 175, 310, 'exp'), sweep('drums.level', 0.61, 0.78)]),
    part('Build', 8, 'A2', 'D2', null, [
      sweep('tb303A.cutoff', 310, 1550, 'exp'), sweep('tb303A.resonance', 0.57, 0.86),
      sweep('tb303A.drive', 0.17, 0.46), sweep('drums.level', 0.74, 0.92),
    ]),
    part('Acid Drop', 8, 'A3', 'D3', 'B1', [
      sweep('tb303A.cutoff', 1230, 585, 'exp'), sweep('tb303A.resonance', 0.86, 0.72),
      sweep('tb303B.level', 0.31, 0.50), sweep('tb303B.cutoff', 640, 1260, 'exp'),
    ]),
    part('Break', 4, 'A4', null, null, [
      sweep('tb303A.cutoff', 240, 750, 'exp'), sweep('tb303A.level', 0.25, 0.48),
      sweep('tb303A.delayMix', 0.32, 0.43), sweep('tb303A.drive', 0.17, 0.25),
    ]),
    part('Peak', 8, 'A3', 'D4', 'B2', [
      sweep('tb303A.cutoff', 730, 3550, 'exp'), sweep('tb303A.resonance', 0.75, 0.9),
      sweep('tb303A.drive', 0.36, 0.63), sweep('tb303B.cutoff', 920, 1780, 'exp'),
    ]),
  ],
};

const hypnotic = {
  version: SONG_VERSION, title: 'Hypnotic Phrygian 138', bpm: 138, swing: 0.52, key: 'F', scale: 'phrygian',
  tb303A: { waveform: 'square', cutoff: 290, resonance: 0.83, envMod: 0.71, decay: 0.23, drive: 0.49, level: 0.81 },
  tb303B: { waveform: 'saw', pan: 0.35, delayMix: 0.31, delayFeedback: 0.46 },
  drums: { level: 0.94, bd: { tune: -2, decay: 0.28 }, rs: { tone: 0.68 } },
  patterns: {
    tb303: {
      F1: acid('F2! . F2 Gb2! . . Ab2! F2 . F2! . F2 Gb2! C3 . F2!'),
      F2: acid('. F2! F2~ Gb2 Ab2! . F2 C3! . F2 F2! . Gb2 F2!~ C3 .'),
      F3: acid('F2! . . Gb2!~ Ab2 Eb3 Ab2! . F2 C3! . F2 Gb2! . C3 F2!'),
      F4: acid('F2 . . . Gb2 . . . C3!~ Eb3 . . . Ab2 . .'),
      H1: acid('. . Db3 . . C3! . . Gb3~ Ab3 . . . Eb3! . .'),
      H2: acid('Ab3! . . . . C4~ Gb3! . . F3 . . Eb3! . Gb3 .'),
    },
    drums: {
      D1: rhythm({ bd: 'X...x...X...x...', ch: '..o...x...o...x.', rs: '.......o........' }),
      D2: rhythm({ bd: 'X...x...X...x...', ch: '.o..ox..o...ox..', oh: '..x...o...x...o.', cp: '....x.......x...', rs: '...o.....o.....o' }),
      D3: rhythm({ bd: 'X...X...X...x...', sd: '....o.......o..x', oh: '..x...X...x...X.', ch: '...x.o.x...x.o.x', cp: '....x.......X...', rs: '...x..o..o..x...' }),
      D4: rhythm({ bd: 'X...x...X...x..o', sd: '....o..o....x...', oh: '..X...x...X...x.', ch: '...x.o.x.o.x.o.x', cp: '....X.......X...', rs: '...x..o..x..x..o' }),
    },
  },
  arrangement: [
    part('Entry', 4, 'F1', 'D1', null, [
      sweep('tb303A.cutoff', 130, 280, 'exp'), sweep('tb303A.level', 0.58, 0.68),
      sweep('drums.level', 0.68, 0.81),
    ]),
    part('Build', 8, 'F2', 'D2', 'H1', [
      sweep('tb303A.cutoff', 280, 1190, 'exp'), sweep('tb303B.level', 0.02, 0.31),
      sweep('tb303A.level', 0.62, 0.75), sweep('drums.level', 0.72, 0.85),
    ]),
    part('Acid Drop', 8, 'F3', 'D3', 'H1', [sweep('tb303A.cutoff', 1140, 420, 'exp'), sweep('tb303A.drive', 0.46, 0.57)]),
    part('Filter Break', 4, 'F4', null, 'H2', [
      sweep('tb303A.cutoff', 100, 4100, 'exp'), sweep('tb303A.resonance', 0.72, 0.94),
      sweep('tb303A.level', 0.31, 0.59), sweep('tb303B.level', 0.23, 0.39),
    ]),
    part('Peak', 8, 'F3', 'D4', 'H2', [
      sweep('tb303A.cutoff', 1500, 2900, 'exp'), sweep('tb303B.resonance', 0.61, 0.82),
      sweep('tb303A.level', 0.78, 0.9), sweep('drums.level', 0.95, 1),
    ]),
  ],
};

const chicago = {
  version: SONG_VERSION, title: 'Chicago Acid House 126', bpm: 126, swing: 0.62, key: 'A', scale: 'minor',
  tb303A: { waveform: 'saw', cutoff: 440, resonance: 0.71, envMod: 0.58, decay: 0.43, drive: 0.29, delayMix: 0.18, pan: -0.13 },
  tb303B: { cutoff: 800, resonance: 0.53, level: 0.39, delayMix: 0.28, delayTimeSteps: 4 },
  drums: { bd: { tune: 1, decay: 0.19 }, cp: { level: 0.72 }, ch: { pan: -0.36 } },
  patterns: {
    tb303: {
      A1: acid('A1! . A2~ C3 . E2 . G2 . A2! . . C3~ A2 . E2'),
      A2: acid('A1! . A2~ C3 E3! . G2 . A2 . E2 A2!~ C3 . G2 .'),
      A3: acid('A1! C2~ E2 . A2!~ C3 E3 . A2 . G2~ E2 A2! . C3 G2'),
      A4: acid('A2 . . C3~ E3 . . . G2 . A2!~ C3 . . . .'),
      B1: acid('. . E3! . . G3~ A3 . . . C4! . . E3~ G3 .'),
      B2: acid('. G3 . . E3!~ G3 . . C4 . . A3! . . E3 .'),
    },
    drums: {
      D1: rhythm({ bd: 'X...x...x...x...', ch: '..x..o....x..o..', cp: '....x.......x...' }),
      D2: rhythm({ bd: 'X...x...X...x...', ch: '.o.x...x.o.x...x', oh: '..x...o...x...o.', cp: '....X.......x...', rs: '.......o.......o' }),
      D3: rhythm({ bd: 'X...x...X...x...', ch: '.o.x.o.x.o.x.o.x', oh: '..X...x...x...X.', cp: '....X.......X...', rs: '...o...x...o...x' }),
      D4: rhythm({ bd: 'X...x...X...x..o', ch: '.o.x.o.x.o.x.o.x', oh: '..x...X...x...X.', sd: '............o..o', cp: '....X.......X...', rs: '...x...o...x...o' }),
    },
  },
  arrangement: [
    part('Intro', 4, 'A1', 'D1', null, [sweep('tb303A.cutoff', 190, 410, 'exp')]),
    part('Build', 4, 'A2', 'D2', null, [sweep('tb303A.cutoff', 410, 1050, 'exp'), sweep('swing', 0.59, 0.62)]),
    part('Acid Drop', 4, 'A3', 'D3', 'B1', [sweep('tb303A.cutoff', 1050, 680, 'exp')]),
    part('Break', 4, 'A4', 'D1', null, [sweep('tb303A.level', 0.34, 0.48), sweep('tb303A.delayMix', 0.28, 0.39)], { drumMute: ['bd', 'ch'] }),
    part('Peak', 4, 'A3', 'D4', 'B2', [
      sweep('tb303A.cutoff', 930, 2120, 'exp'), sweep('tb303A.resonance', 0.56, 0.83),
      sweep('drums.level', 0.96, 1), sweep('tb303B.level', 0.39, 0.52),
    ]),
    part('Outro', 4, 'A1', 'D1', null, [sweep('tb303A.cutoff', 600, 145, 'exp'), sweep('drums.level', 0.84, 0.46)]),
  ],
};

const bloodRave = loadSongPreset('blood-rave-140.json');
const prodigyBigBeat = loadSongPreset('prodigy-big-beat-136.json');
const joshWinkAcid = loadSongPreset('josh-wink-acid-140.json');
const saltwaterHorizon = loadSongPreset('saltwater-horizon-132.json');

const rawPresets = {
  'acid-warehouse-134': warehouse,
  'hypnotic-phrygian-138': hypnotic,
  'chicago-acid-house-126': chicago,
  'blood-rave-140': bloodRave,
  'prodigy-big-beat-136': prodigyBigBeat,
  'josh-wink-acid-140': joshWinkAcid,
  'saltwater-horizon-132': saltwaterHorizon,
};
export const DEFAULT_PRESET_ID = 'acid-warehouse-134';
const presets = Object.fromEntries(Object.entries(rawPresets).map(([id, song]) => [id, requireSong(song)]));

export function listPresets() {
  return Object.entries(presets).map(([id, { title, bpm, swing, key, scale, arrangement }]) => ({
    id, title, bpm, swing, key, scale, bars: arrangement.reduce((sum, section) => sum + section.bars, 0),
  }));
}

export function getPreset(id = DEFAULT_PRESET_ID, { shorthand = false } = {}) {
  return Object.hasOwn(presets, id) ? structuredClone(shorthand ? rawPresets[id] : presets[id]) : null;
}

const od = (id, instrument, volume, params = {}, mix = {}) => ({ id, engine: 'opendaw', instrument, volume, params, ...mix });
const sf = (id, preset, volume, mix = {}) => ({ id, engine: 'sf2', preset, volume, ...mix });
const section = (name, pattern, automation = []) => ({ name, pattern, bars: 4, automation });
const ramp = (track, param, from, to) => ({ track, param, from, to });
const pattern = (tracks) => ({ bars: 4, tracks });
const groove = (lanes) => Object.fromEntries(Object.entries(lanes).map(([lane, hits]) =>
  [lane, hits.map((hit) => typeof hit === 'number' ? { step: hit, len: .65, vel: .85 } : { step: hit[0], len: .65, vel: hit[1] })]));
const everyBar = (phrase) => [0, 1, 2, 3].flatMap((bar) => phrase(bar).map((event) => ({ ...event, step: 16 * bar + event.step })));
const four = (phrase) => Object.fromEntries(Object.keys(phrase(0)).map((lane) =>
  [lane, everyBar((bar) => groove(phrase(bar))[lane])]));
const note = (step, notes, len = 1, vel = .82, extra = {}) =>
  ({ step, ...(Array.isArray(notes) ? { notes } : { note: notes }), len: Math.max(.1, Math.min(len, 16 - step)), vel: Math.max(.05, Math.min(1, vel)), ...extra });

// Sample A: Jazz-Hop / Lo-Fi Boom-Bap (92 BPM, D minor, 16 bars)
const jazzChords = [
  ['D3', 'F3', 'A3', 'C4', 'E4'], ['G3', 'Bb3', 'D4', 'F4', 'A4'],
  ['Bb2', 'D3', 'F3', 'A3', 'C4'], ['A2', 'C3', 'E3', 'G3', 'D4'],
];
const jazzRoots = ['D2', 'G2', 'Bb1', 'A1'];
const jazzFifths = ['A2', 'D3', 'F2', 'E2'];
const jazzFlute = [
  [[0, 'A5', 2.5, .82], [3, 'C6', 1.5, .74], [5, 'D6', 3.5, .86], [10, 'C6', 2, .76], [13, 'A5', 2.5, .72]],
  [[0, 'G5', 2.5, .80], [3, 'A5', 1.5, .75], [5, 'Bb5', 3.2, .85], [9.5, 'A5', 2, .74], [12.5, 'F5', 3, .70]],
  [[0, 'F5', 2.5, .78], [3.5, 'G5', 1.5, .74], [6, 'A5', 3.5, .84], [11, 'C6', 2.5, .80], [14, 'A5', 1.8, .72]],
  [[0, 'E5', 3, .78], [4, 'G5', 2, .76], [7, 'A5', 3.5, .82], [11.5, 'G5', 2, .72], [14, 'F5', 1.8, .68]],
];
const jazzArp = [
  ['D4', 'A4', 'C5', 'E5', 'D5', 'C5', 'A4', 'F4'], ['G4', 'Bb4', 'D5', 'F5', 'D5', 'C5', 'Bb4', 'A4'],
  ['Bb3', 'F4', 'A4', 'C5', 'A4', 'G4', 'F4', 'D4'], ['A3', 'E4', 'G4', 'C5', 'A4', 'G4', 'E4', 'D4'],
];

function sampleAPart(p) {
  const drop = p >= 1;
  const peak = p === 2;
  const outro = p === 3;
  const keys = everyBar((bar) => [
    note(0, jazzChords[bar], 6.5, drop ? .78 : .70, { strum: { seconds: .022 } }),
    note(7.5, jazzChords[bar].slice(1), 4.2, drop ? .64 : .56, { strum: { seconds: .018 } }),
    ...(drop ? [note(13, jazzChords[bar].slice(1), 2.6, .58, { strum: { seconds: .016 } })] : []),
  ]);
  return pattern({
    drums: four((bar) => ({
      bd: drop ? [[0, .92], [7, .62], [10, .86], ...(bar % 2 === 1 ? [[14, .52]] : [])]
        : (bar === 3 ? [[0, .70], [10, .68], [14, .58]] : [[0, .62]]),
      sd: drop ? [[4, .88], [12, .90], ...(peak ? [[9, .36], [15, .44]] : [])]
        : (bar === 3 ? [[4, .65], [12, .74], [14, .54], [15, .72]] : []),
      rm: !drop ? [[4, .58], [12, .62]] : [[2, .34], [15, .38]],
      ch: drop ? [[0, .58], [2, .66], [4, .54], [6, .68], [8, .58], [10, .66], [12, .54], [14, .70]]
        : [[2, .42], [6, .46], [10, .42], [14, .48]],
      oh: drop && (peak || bar % 2 === 1) ? [[14, .52]] : [],
      sh: [[0, .35], [2, .46], [4, .36], [6, .48], [8, .35], [10, .46], [12, .36], [14, .48]],
    })),
    keys,
    piano: everyBar((bar) => (peak ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 3, 6, 10, 13])
      .map((s, i) => note(s, jazzArp[bar][i % 8], 2.2, (peak ? .74 : .64) - (i % 2) * .08))),
    guitar: everyBar((bar) => [0, 2, 4, 6, 8, 10, 12, 14]
      .map((s, i) => note(s, jazzArp[bar][i], 1.75, (drop ? .74 : .68) + (i % 2 ? -.08 : .05)))),
    bass: everyBar((bar) => [
      note(0, jazzRoots[bar], 4.5, drop ? .88 : .66),
      ...(drop ? [note(7, jazzFifths[bar], 2.5, .74), note(10, jazzRoots[bar], 4.2, .84), note(14.5, jazzFifths[bar], 1.4, .68)]
        : [note(8, jazzFifths[bar], 5.5, .58)]),
    ]),
    lead: everyBar((bar) => (p === 0 && bar < 2) ? [] : jazzFlute[bar].map(([s, n, l, v]) => note(s, n, l, outro ? v * .88 : v))),
    chime: p >= 2 ? keys : [],
  });
}

const sampleA = {
  title: '샘플 A', bpm: 92, key: 'D', scale: 'minor', swing: .61,
  reverb: { decay: .64, damping: .48, gain: -5 }, delay: { beats: .75, feedback: .28, gain: -11 },
  master: { opendawGain: -1, sf2Gain: 1, gain: 1 },
  tracks: [
    od('drums', 'drumkit', 0, { kitStyle: 'lofi' }, { reverbSend: .16 }),
    sf('keys', 'rhodes', -1, { pan: -.18, reverbSend: .30, chorusSend: .22 }),
    sf('piano', 'grand_piano', -4, { pan: .16, reverbSend: .34 }),
    sf('guitar', 'nylon_guitar', -3, { pan: -.28, reverbSend: .28, delaySend: .16 }),
    sf('bass', 'acoustic_bass', 1, { pan: 0, reverbSend: .08 }),
    sf('lead', 'flute', -2, { pan: .22, reverbSend: .42, delaySend: .22 }),
    od('chime', 'fm', -10, { preset: 'epiano', brightness: .48, decay: .55 }, { pan: .26, reverbSend: .46, delaySend: .24 }),
  ],
  patterns: Object.fromEntries(['intro', 'groove', 'peak', 'outro'].map((id, i) => [id, sampleAPart(i)])),
  arrangement: [
    section('인트로', 'intro', [ramp('lead', 'volume', -7, -2)]),
    section('붐뱁 그루브', 'groove'),
    section('소울 피크', 'peak', [ramp('chime', 'cutoff', .45, .75)]),
    section('여운 아웃트로', 'outro', [ramp('lead', 'reverbSend', .42, .62)]),
  ],
};

// Sample B: Euphoric Uplifting Trance (138 BPM, A minor, 16 bars)
const tranceChords = [['A3', 'C4', 'E4', 'A4'], ['F3', 'A3', 'C4', 'F4'], ['C3', 'E3', 'G3', 'C4'], ['G3', 'B3', 'D4', 'G4']];
const tranceRoots = ['A2', 'F2', 'C2', 'G2'];
const tranceOcts = ['A3', 'F3', 'C3', 'G3'];
const tranceAnthem = [
  [[0, 'E5', 2.8, .92], [3, 'A5', 2.8, .96], [6, 'G5', 2, .88], [8, 'E5', 2.8, .90], [11, 'C5', 2.5, .86], [14, 'E5', 1.8, .88]],
  [[0, 'F5', 2.8, .92], [3, 'A5', 2.8, .96], [6, 'G5', 2, .88], [8, 'F5', 2.8, .90], [11, 'E5', 2.5, .86], [14, 'D5', 1.8, .84]],
  [[0, 'G5', 2.8, .94], [3, 'C6', 2.8, .98], [6, 'B5', 2, .92], [8, 'A5', 2.5, .92], [11, 'G5', 2.5, .88], [14, 'E5', 1.8, .86]],
  [[0, 'D5', 2.8, .90], [3, 'G5', 2.8, .94], [6, 'B5', 2.2, .96], [8.5, 'A5', 2.5, .92], [11.5, 'G5', 4, .90]],
];
const tranceArp = [
  ['A4', 'C5', 'E5', 'A5', 'E5', 'C5', 'E5', 'A5'], ['F4', 'A4', 'C5', 'F5', 'C5', 'A4', 'C5', 'F5'],
  ['C4', 'E4', 'G4', 'C5', 'G4', 'E4', 'G4', 'C5'], ['G4', 'B4', 'D5', 'G5', 'D5', 'B4', 'D5', 'G5'],
];

function sampleBPart(p) {
  const drop = p >= 1;
  const peak = p >= 2;
  const pad = everyBar((bar) => [note(0, tranceChords[bar], 15.6, drop ? .84 : .72)]);
  return pattern({
    drums: four((bar) => ({
      bd: drop ? [[0, 1.0], [4, .95], [8, .98], [12, .95]] : (bar < 3 ? [[0, .62], [8, .58]] : []),
      cp: drop ? [[4, .82], [12, .86]] : [],
      sd: !drop && bar === 3 ? [[0, .52], [2, .56], [4, .62], [6, .68], [8, .74], [9, .78], [10, .82], [11, .86], [12, .90], [13, .94], [14, .97], [15, 1.0]] : [],
      oh: drop ? [[2, .84], [6, .80], [10, .84], [14, .82]] : [],
      ch: drop ? [[0, .42], [1, .35], [3, .52], [4, .42], [5, .35], [7, .52], [8, .42], [9, .35], [11, .52], [12, .42], [13, .35], [15, .56]] : [],
      sh: peak ? [[0, .48], [2, .62], [4, .48], [6, .62], [8, .48], [10, .62], [12, .48], [14, .64]] : [],
      cr: (drop && bar === 0) ? [[0, .92]] : [],
    })),
    lead: everyBar((bar) => (p === 0 && bar < 2) ? [] : tranceAnthem[bar].map(([s, n, l, v]) => note(s, n, l, drop ? v : v * .74))),
    pad,
    bass: everyBar((bar) => !drop
      ? [0, 4, 8, 12].map((s) => note(s, tranceRoots[bar], 1.5, .64))
      : Array.from({ length: 16 }, (_, s) => note(s, s % 4 === 2 ? tranceOcts[bar] : tranceRoots[bar], .75, s % 4 === 0 ? .55 : (s % 4 === 2 ? .95 : .80)))),
    choir: pad,
    strings: pad,
    piano: (p === 0 || p === 3)
      ? everyBar((bar) => [0, 4, 8, 12].map((s) => note(s, tranceChords[bar], 3.6, drop ? .72 : .80)))
      : everyBar((bar) => [0, 2, 4, 6, 8, 10, 12, 14].map((s, i) => note(s, tranceArp[bar][i], 1.2, peak ? .80 : .64))),
  });
}

const sampleB = {
  title: '샘플 B', bpm: 138, key: 'A', scale: 'minor', swing: .50,
  reverb: { decay: .84, damping: .32, gain: -2 }, delay: { beats: .75, feedback: .44, gain: -5 },
  master: { opendawGain: -1, sf2Gain: 1, gain: 0 },
  tracks: [
    od('drums', 'drumkit', -1, { kitStyle: 'trance' }, { reverbSend: .14 }),
    od('lead', 'supersaw', 1, { role: 'lead', unison: 5, detune: 30, cutoff: .86, resonance: .20, attack: .012, decay: .32, sustain: .82, release: .45 }, { reverbSend: .48, delaySend: .42, sidechain: .32 }),
    od('pad', 'supersaw', -7, { role: 'pad', unison: 5, detune: 26, cutoff: .58, resonance: .16, attack: .12, decay: .5, sustain: .76, release: .6 }, { reverbSend: .55, sidechain: .55 }),
    od('bass', 'acid303', -5, { waveform: 'saw', cutoff: .46, resonance: .42, envMod: .62, decay: .34, accent: .78, drive: .18 }, { sidechain: .48 }),
    sf('choir', 'concert_choir', -3, { pan: .14, reverbSend: .58, chorusSend: .24, sidechain: .42 }),
    sf('strings', 'slow_strings', -4, { pan: -.16, reverbSend: .48, chorusSend: .26, sidechain: .42 }),
    sf('piano', 'grand_piano', -4, { pan: .06, reverbSend: .44, delaySend: .24 }),
  ],
  patterns: Object.fromEntries(['build', 'drop', 'peak', 'anthem'].map((id, i) => [id, sampleBPart(i)])),
  arrangement: [
    section('감성 빌드', 'build', [ramp('lead', 'cutoff', .28, .86), ramp('bass', 'cutoff', .24, .65)]),
    section('업리프팅 드롭', 'drop', [ramp('pad', 'cutoff', .55, .80)]),
    section('앤섬 피크', 'peak', [ramp('lead', 'cutoff', .82, .96), ramp('bass', 'cutoff', .55, .74)]),
    section('클라이맥스', 'anthem', [ramp('pad', 'cutoff', .78, .92)]),
  ],
};

// Sample C: Funk-Disco EDM Pop (124 BPM, F minor, 16 bars)
const funkChords = [['F3', 'Ab3', 'C4', 'Eb4'], ['Db3', 'F3', 'Ab3', 'C4'], ['Bb2', 'Db3', 'F3', 'Ab3'], ['Eb3', 'G3', 'Bb3', 'Db4']];
const funkSlap = [
  [[0, 'F2', 1.4, .95], [3, 'F2', .9, .78], [4, 'F3', 1.1, .92], [6, 'Eb3', 1.2, .86], [8, 'F2', 1.4, .94], [10, 'Ab2', 1.2, .86], [12, 'C3', 1.2, .90], [14, 'Eb3', 1.5, .88]],
  [[0, 'Db2', 1.4, .95], [3, 'Db2', .9, .78], [4, 'Db3', 1.1, .92], [6, 'C3', 1.2, .86], [8, 'Db2', 1.4, .94], [10, 'F2', 1.2, .86], [12, 'Ab2', 1.2, .90], [14, 'C3', 1.5, .88]],
  [[0, 'Bb1', 1.4, .95], [3, 'Bb1', .9, .78], [4, 'Bb2', 1.1, .92], [6, 'Ab2', 1.2, .86], [8, 'Bb1', 1.4, .94], [10, 'Db2', 1.2, .86], [12, 'F2', 1.2, .90], [14, 'Ab2', 1.5, .88]],
  [[0, 'Eb2', 1.4, .95], [3, 'Eb2', .9, .78], [4, 'Eb3', 1.1, .92], [6, 'Db3', 1.2, .86], [8, 'Eb2', 1.4, .94], [10, 'G2', 1.2, .86], [12, 'Bb2', 1.2, .90], [14, 'C3', 1.5, .90]],
];
const funkLead = [
  [[0, 'C5', 1.8, .92], [2, 'Eb5', 1.8, .94], [4, 'F5', 2.5, .98], [7, 'Eb5', 1.5, .88], [9, 'C5', 2, .90], [12, 'Ab4', 2, .86], [14, 'Bb4', 1.8, .88]],
  [[0, 'C5', 2, .92], [3, 'Ab4', 1.8, .88], [6, 'F5', 2.5, .96], [9, 'Eb5', 2, .92], [12, 'C5', 3.2, .90]],
  [[0, 'Bb4', 1.8, .90], [2, 'C5', 1.8, .92], [4, 'Db5', 2.5, .96], [7, 'C5', 1.5, .88], [9, 'Bb4', 2, .88], [12, 'Ab4', 2, .86], [14, 'F4', 1.8, .86]],
  [[0, 'G4', 2, .90], [3, 'Bb4', 1.8, .92], [6, 'Eb5', 2.5, .98], [9, 'Db5', 2, .94], [12, 'C5', 3.4, .95]],
];

function sampleCPart(p) {
  const drop = p >= 1;
  const peak = p >= 2;
  return pattern({
    drums: four((bar) => ({
      bd: drop ? [[0, 1.0], [4, .96], [8, .98], [12, .96]] : (bar < 3 ? [[0, .74], [8, .72]] : [[0, .80], [4, .82], [8, .86], [12, .90]]),
      cp: drop ? [[4, .92], [12, .96]] : (bar === 3 ? [[4, .72], [8, .78], [10, .82], [12, .88], [14, .94], [15, .98]] : [[4, .64], [12, .68]]),
      sd: drop && bar === 3 ? [[14, .76], [15, .88]] : [],
      ch: drop ? Array.from({ length: 16 }, (_, s) => [s, s % 4 === 2 ? .72 : (s % 2 === 0 ? .52 : .38)]) : [2, 6, 10, 14].map((s) => [s, .54]),
      oh: drop ? [[2, .78], [6, .74], [10, .78], [14, .76]] : [],
      sh: peak ? [0, 2, 4, 6, 8, 10, 12, 14].map((s) => [s, s % 4 === 2 ? .60 : .42]) : [],
      cr: (drop && bar === 0) ? [[0, .88]] : [],
    })),
    stab: everyBar((bar) => !drop ? [] : [note(0, funkChords[bar], 3.2, .94), note(6, funkChords[bar], 2.6, .90), note(10, funkChords[bar], 2.4, .88), note(14, funkChords[bar], 1.8, .92)]),
    lead: everyBar((bar) => !drop ? [] : funkLead[bar].map(([s, n, l, v]) => note(s, n, l, peak ? v : v * .88))),
    slap: everyBar((bar) => (!drop && bar < 2)
      ? [note(0, funkSlap[bar][0][1], 3.5, .74), note(8, funkSlap[bar][0][1], 3.5, .72)]
      : funkSlap[bar].map(([s, n, l, v]) => note(s, n, l, drop ? v : v * .82))),
    guitar: everyBar((bar) => [
      note(0, funkChords[bar], 1.3, .82, { strum: { seconds: .012 } }), note(3, funkChords[bar], .9, .70),
      note(6, funkChords[bar], 1.3, .84, { strum: { seconds: .012 } }), note(10, funkChords[bar], 1.2, .78),
      note(12, funkChords[bar], 1.1, .74), note(14, funkChords[bar], 1.2, .86, { strum: { seconds: .012 } }),
    ]),
    rhodes: everyBar((bar) => [
      note(0, funkChords[bar], 6.5, drop ? .72 : .80, { strum: { seconds: .018 } }),
      note(8, funkChords[bar], 6.5, drop ? .70 : .78, { strum: { seconds: .018 } }),
    ]),
  });
}

const sampleC = {
  title: '샘플 C', bpm: 124, key: 'F', scale: 'minor', swing: .53,
  reverb: { decay: .56, damping: .42, gain: -5 }, delay: { beats: .75, feedback: .34, gain: -7 },
  master: { opendawGain: -1, sf2Gain: 1, gain: 0 },
  tracks: [
    od('drums', 'drumkit', -1, { kitStyle: '909' }, { reverbSend: .14 }),
    od('stab', 'supersaw', -4, { role: 'stab', unison: 5, detune: 24, cutoff: .74, resonance: .18, attack: .006, decay: .28, sustain: .62, release: .22 }, { reverbSend: .34, sidechain: .72 }),
    od('lead', 'supersaw', 1, { role: 'lead', unison: 5, detune: 20, cutoff: .88, resonance: .20, attack: .008, decay: .24, sustain: .74, release: .25 }, { pan: .12, reverbSend: .36, delaySend: .30, sidechain: .36 }),
    sf('slap', 'slap_bass', 2, { pan: 0, reverbSend: .08, sidechain: .35 }),
    sf('guitar', 'clean_guitar', -1, { pan: -.28, reverbSend: .22, chorusSend: .26, sidechain: .28 }),
    sf('rhodes', 'rhodes', -3, { pan: .24, reverbSend: .28, chorusSend: .22, sidechain: .40 }),
  ],
  patterns: Object.fromEntries(['pre', 'drop', 'peak', 'outro'].map((id, i) => [id, sampleCPart(i)])),
  arrangement: [
    section('펑크 프리코러스', 'pre', [ramp('guitar', 'cutoff', .60, .92)]),
    section('페스티벌 드롭', 'drop', [ramp('stab', 'cutoff', .64, .88)]),
    section('피크 코러스', 'peak', [ramp('lead', 'cutoff', .78, .96)]),
    section('그루브 아웃트로', 'outro', [ramp('stab', 'cutoff', .86, .66)]),
  ],
};

export const V4_PRESETS = [
  ['sample-a', sampleA, '샘플 A'],
  ['sample-b', sampleB, '샘플 B'],
  ['sample-c', sampleC, '샘플 C'],
].map(([id, song, badge]) => ({
  id, title: song.title, badge, bpm: song.bpm, key: song.key, scale: song.scale, bars: 16,
  song: { version: 'acid309.v4', ...song },
}));

export function getV4Preset(id) {
  return V4_PRESETS.find((preset) => preset.id === id);
}

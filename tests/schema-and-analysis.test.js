import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSong } from '../src/analysis/feedback.js';
import { exportMidi, MIDI_PPQ } from '../src/audio/midi-exporter.js';
import { getComposingGuide } from '../src/docs/composing-guide.js';
import { getPreset, listPresets } from '../src/schema/presets.js';
import { SONG_JSON_SCHEMA, validateAndNormalizeSong } from '../src/schema/song-schema.js';

const raw = () => getPreset(undefined, { shorthand: true });

test('string, token array and full object formats normalize identically', () => {
  const shorthand = raw();
  const normalized = validateAndNormalizeSong(shorthand);
  assert.ok(normalized.valid);
  const tokenArrays = raw();
  for (const pattern of Object.values(tokenArrays.patterns.tb303)) pattern.steps = pattern.steps.split(' ');
  assert.deepEqual(validateAndNormalizeSong(tokenArrays).song, normalized.song);
  assert.deepEqual(validateAndNormalizeSong(normalized.song), normalized);
  assert.equal(normalized.song.patterns.tb303.A1.steps[7].note, 'D#2');
  assert.equal(normalized.song.patterns.drums.D1.tracks.bd[0], 1);
  assert.equal(normalized.song.patterns.drums.D1.tracks.bd[4], 0.78);
  assert.equal(normalized.song.patterns.drums.D1.tracks.ch[6], 0.42);
  assert.deepEqual(normalized.song.patterns.drums.D1.tracks.sd, Array(16).fill(0));
  const example = raw();
  example.patterns.tb303.A1.steps = normalized.song.patterns.tb303.A1.steps.map((step, index) => index === 0 ? { note: 36, accent: true } : step);
  assert.deepEqual(validateAndNormalizeSong(example).song, normalized.song);
});

test('v3 settings normalize with defaults and validate values and automation idempotently', () => {
  const input = raw();
  const defaults = validateAndNormalizeSong(input).song;
  assert.equal(defaults.drums.kit, '909-detroit');
  assert.equal(defaults.drums.reverb, 0.18);
  assert.deepEqual(defaults.mix, { sidechain: 0.42, width: 1.15, glue: 0.45 });
  Object.assign(input.drums, { kit: '909-sp1200', reverb: 0 });
  input.pad = { preset: 'raveStab' };
  input.mix = { width: 1.6, glue: 0 };
  input.arrangement[0].automation.push({ target: 'drums.reverb', from: 0, to: 1 }, { target: 'mix.sidechain', from: 1, to: 0 });
  const updated = validateAndNormalizeSong(input);
  assert.equal(updated.valid, true);
  assert.equal(updated.song.pad.preset, 'raveStab');
  assert.equal(updated.song.drums.kit, '909-sp1200');
  assert.equal(updated.song.drums.reverb, 0);
  assert.deepEqual(updated.song.mix, { sidechain: 0.42, width: 1.6, glue: 0 });
  assert.deepEqual(validateAndNormalizeSong(updated.song), updated);
  const automation = input.arrangement[0].automation;
  automation.at(-1).to = 1.1;
  assert.equal(validateAndNormalizeSong(input).errors[0].path, `$.arrangement[0].automation[${automation.length - 1}].to`);
  automation.at(-1).to = 0;
  input.drums.kit = '909';
  input.drums.reverb = -0.1;
  input.mix.width = 1.601;
  input.mix.glue = 1.1;
  const paths = validateAndNormalizeSong(input).errors.map(({ path }) => path);
  for (const path of ['$.drums.kit', '$.drums.reverb', '$.mix.width', '$.mix.glue']) {
    assert.ok(paths.includes(path), `${path}: ${paths.join(', ')}`);
  }
});

test('invalid shape, non-finite values and timing constraints return Korean diagnostics with actionable paths', () => {
  const input = raw();
  input.bpm = Infinity;
  input.swing = 0.78;
  input.tb303A.extra = 1;
  input.patterns.drums.D1.tracks.ch = 'invalid';
  input.patterns.tb303.A1.steps = Array(16).fill({ note: 'C2', gate: NaN });
  const malformed = validateAndNormalizeSong(input);
  assert.equal(malformed.song, null);
  for (const path of ['$.bpm', '$.swing', '$.tb303A.extra', '$.patterns.drums.D1.tracks.ch', '$.patterns.tb303.A1.steps[0].gate']) {
    assert.ok(malformed.errors.some((error) => error.path === path && /[가-힣]/.test(error.message) && error.hint.length > 5), path);
  }
  const arrangement = raw();
  arrangement.arrangement[0].bars = 128;
  arrangement.arrangement[0].tb303A = 'missing';
  arrangement.arrangement[0].automation[0].to = 30000;
  arrangement.arrangement[0].automation[1].target = 'tb303A.cutoff';
  arrangement.patterns.tb303.A1.steps = Array(16).fill('C20');
  const broken = validateAndNormalizeSong(arrangement);
  for (const path of ['$.arrangement', '$.arrangement[0].tb303A', '$.arrangement[0].automation[0].to',
    '$.arrangement[0].automation[1].target', '$.patterns.tb303.A1.steps[0]']) {
    assert.ok(broken.errors.some((error) => error.path === path), path);
  }
  const target = raw();
  target.arrangement[0].automation[0].target = 'tb303A.foo';
  assert.equal(validateAndNormalizeSong(target).errors[0].path, '$.arrangement[0].automation[0].target');
  const trailingWhitespace = raw();
  trailingWhitespace.key += '\n';
  trailingWhitespace.patterns.drums.D1.tracks.bd += '\n';
  trailingWhitespace.patterns.tb303.A1.steps = trailingWhitespace.patterns.tb303.A1.steps.split(' ');
  trailingWhitespace.patterns.tb303.A1.steps[0] += '\n';
  assert.equal(validateAndNormalizeSong(trailingWhitespace).errors.length, 3);
});

test('guide example matches the featured 32-bar preset and every preset stays in its declared scale', () => {
  const guide = getComposingGuide();
  assert.deepEqual(guide.schema, SONG_JSON_SCHEMA);
  assert.deepEqual(JSON.parse(guide.markdown.match(/\x60\x60\x60json\r?\n([\s\S]+?)\r?\n\x60\x60\x60/)[1]), guide.exampleSong);
  assert.deepEqual(listPresets().map(({ bpm, bars }) => [bpm, bars]), [[134, 32], [138, 32], [126, 24], [140, 100], [136, 104], [140, 106], [132, 100]]);
  for (const { id, bars } of listPresets()) {
    const song = getPreset(id);
    const metrics = analyzeSong(song, { renderAudio: false });
    assert.equal(metrics.totalBars, bars);
    assert.equal(metrics.scaleAdherencePct, 100, id);
    assert.ok(metrics.loopVarietyScore > 0.5 && metrics.loopVarietyScore <= 1);
    assert.ok(metrics.grooveDiagnostics.offbeatSyncopationRatio > 0.5);
    assert.ok(metrics.automationActivity.cutoffSweepRangeHz > 500);
    assert.equal(metrics.integratedLufs, undefined);
  }
});

test('feedback measures rendered audio and points to an offending note and low variety', () => {
  const song = raw();
  song.arrangement = [{ ...song.arrangement[2], bars: 2 }];
  song.patterns.tb303.A3.steps = song.patterns.tb303.A3.steps.replace('C2!', 'C#2!');
  const result = analyzeSong(song, { sampleRate: 16000 });
  assert.ok(result.scaleAdherencePct > 0 && result.scaleAdherencePct < 100);
  assert.equal(result.outOfScaleSteps[0].occurrences, 2);
  assert.equal(result.outOfScaleSteps[0].path, '$.patterns.tb303["A3"].steps[0].note');
  assert.ok(result.suggestions.some((entry) => entry.path === result.outOfScaleSteps[0].path));
  assert.ok(result.suggestions.some(({ code }) => code === 'loop-variety'));
  for (const key of ['durationSec', 'integratedLufs', 'truePeakDb', 'rmsDb', 'crestFactorDb']) assert.ok(Number.isFinite(result[key]), key);
  assert.ok(result.truePeakDb <= -0.1 && result.integratedLufs < 0 && result.crestFactorDb > 0);
  assert.equal(result.clippingSamples, 0);
  assert.equal(result.sectionEnergies[0].name, 'Acid Drop');
  assert.equal(result.oscilloscopePreview.length, 128);
  assert.ok(result.oscilloscopePreview.some((sample) => sample !== 0));
  const bands = Object.values(result.spectralBalance);
  assert.ok(bands.every((value) => value > 0));
  assert.ok(Math.abs(bands.reduce((a, b) => a + b, 0) - 100) < 1e-8);
  assert.ok(['good', 'warning'].includes(result.lowEndSeparation.status));
});

function readTrack(bytes, begin, end) {
  const events = [];
  let cursor = begin;
  let tick = 0;
  const vlq = () => {
    let byte, value = 0;
    do {
      assert.ok(cursor < end);
      byte = bytes[cursor++];
      value = value * 128 + (byte & 127);
    } while (byte & 128);
    return value;
  };
  while (cursor < end) {
    tick += vlq();
    const status = bytes[cursor++];
    if (status === 0xff) {
      const type = bytes[cursor++];
      const length = vlq();
      events.push({ tick, status, type, data: [...bytes.subarray(cursor, cursor + length)] });
      cursor += length;
    } else events.push({ tick, status, data: [bytes[cursor++], bytes[cursor++]] });
  }
  assert.equal(cursor, end);
  assert.equal(events.at(-1).type, 0x2f);
  return events;
}

test('MIDI Format 1 has four correctly bounded tracks, swung legato, CC ramps and GM percussion', () => {
  const song = raw();
  song.bpm = 125;
  song.swing = 0.6;
  song.arrangement = [{ ...song.arrangement[2], bars: 1 }];
  song.patterns.tb303.A3.steps = 'C2~ D#2! . . . . . . . . . . . . . .';
  const midi = exportMidi(song);
  assert.equal(midi.toString('ascii', 0, 4), 'MThd');
  assert.equal(midi.readUInt32BE(4), 6);
  assert.equal(midi.readUInt16BE(8), 1);
  assert.equal(midi.readUInt16BE(10), 4);
  assert.equal(midi.readUInt16BE(12), MIDI_PPQ);
  let offset = 14;
  const tracks = [];
  for (let i = 0; i < 4; i++) {
    assert.equal(midi.toString('ascii', offset, offset + 4), 'MTrk');
    const end = offset + 8 + midi.readUInt32BE(offset + 4);
    tracks.push(readTrack(midi, offset + 8, end));
    offset = end;
  }
  assert.equal(offset, midi.length);
  const [meta, a, b, drums] = tracks;
  assert.ok(meta.some(({ type, data }) => type === 0x51 && Buffer.from(data).readUIntBE(0, 3) === 480000));
  assert.ok(meta.some(({ type, data }) => type === 0x58 && data[0] === 4 && data[1] === 2));
  assert.ok(a.some(({ tick, status, data }) => tick === 144 && status === 0x90 && data[0] === 39 && data[1] === 127));
  assert.ok(a.some(({ tick, status, data }) => tick > 144 && status === 0x80 && data[0] === 36));
  assert.ok(new Set(a.filter(({ status, data }) => status === 0xb0 && data[0] === 74).map(({ data }) => data[1])).size > 3);
  assert.ok(b.some(({ status, data }) => status === 0xb1 && data[0] === 71));
  assert.ok(drums.some(({ tick, status, data }) => tick === 0 && status === 0x99 && data[0] === 36));
  for (const track of tracks) assert.equal(track.at(-1).tick, 1920);
});

function v2Song() {
  return {
    version: 'acid309.song.v1', title: 'Beast and Pad', bpm: 120, swing: 0.6,
    key: 'F', scale: 'minor',
    tb303A: { driveMode: 'fuzz', lfoRate: 13, lfoDepth: 0.55 },
    pad: { preset: 'junoStrings' },
    drums: { punch: 0.62 },
    patterns: {
      tb303: { A: { steps: 'F3!*2 Gb3!~*3 C2*4 F2~!*2 . . . . . . . . . . . .' } },
      drums: { D: { tracks: { sd: 'rRgf............', ch: 'Xxo-............' } } },
      pad: { P: { steps: 'Fm7@3 - = . C#4! F4+Ab4+C5 . GbM4 Fm7 Fm7_3 C5 C5@3 Dadd9@2 . . .' } },
    },
    arrangement: [{ name: 'Drop', bars: 1, tb303A: 'A', drums: 'D', pad: 'P', automation: [
      { target: 'tb303A.lfoRate', from: 8, to: 16 }, { target: 'tb303A.lfoDepth', from: 0.2, to: 0.8 },
      { target: 'tb303B.lfoRate', from: 2, to: 4 }, { target: 'tb303B.lfoDepth', from: 0, to: 1 },
      { target: 'pad.cutoff', from: 2200, to: 5800 }, { target: 'pad.resonance', from: 0.2, to: 0.8 },
      { target: 'pad.level', from: 0.3, to: 0.5 }, { target: 'pad.reverbMix', from: 0.1, to: 0.9 },
      { target: 'drums.punch', from: 0.2, to: 0.7 },
    ] }],
  };
}

test('v2 pattern strings, numeric drum tracks and canonical step objects round-trip identically', () => {
  const input = v2Song();
  const normalized = validateAndNormalizeSong(input);
  assert.ok(normalized.valid, JSON.stringify(normalized.errors));
  const { song } = normalized;
  assert.equal(song.version, 'acid309.song.v1');
  assert.deepEqual(song.patterns.tb303.A.steps.slice(0, 5), [
    { note: 'F3', accent: true, slide: false, gate: 0.75, ratchet: 2 },
    { note: 'F#3', accent: true, slide: true, gate: 0.75, ratchet: 3 },
    { note: 'C2', accent: false, slide: false, gate: 0.75, ratchet: 4 },
    { note: 'F2', accent: true, slide: true, gate: 0.75, ratchet: 2 },
    { note: null, accent: false, slide: false, gate: 0, ratchet: 1 },
  ]);
  assert.deepEqual(song.patterns.drums.D.tracks.sd, [0.56, 0.65, 0.24, 0.46, ...Array(12).fill(0)]);
  assert.deepEqual(song.patterns.drums.D.rolls, { sd: ['r', 'R', null, 'f', ...Array(12).fill(null)] });
  const { steps } = song.patterns.pad.P;
  assert.deepEqual(steps.slice(0, 5), [
    { notes: ['F3', 'G#3', 'C4', 'D#4'], velocity: 0.74, hold: false },
    { notes: [], velocity: 0, hold: true }, { notes: [], velocity: 0, hold: true },
    { notes: [], velocity: 0, hold: false }, { notes: ['C#4'], velocity: 0.95, hold: false },
  ]);
  assert.deepEqual(steps[5].notes, ['F4', 'G#4', 'C5']);
  assert.deepEqual(steps[7].notes, ['F#4', 'A#4', 'C#5']);
  assert.deepEqual(steps[8].notes, ['F4', 'G#4', 'C5', 'D#5']);
  assert.deepEqual(steps[9], steps[0]);
  assert.deepEqual(steps[10].notes, ['C5']);
  assert.deepEqual(steps[11].notes, ['C3', 'G3']);
  assert.deepEqual(steps[12].notes, ['D2', 'F#2', 'A2', 'E3']);
  const mixed = structuredClone(input);
  mixed.patterns.tb303.A.steps = input.patterns.tb303.A.steps.split(' ');
  mixed.patterns.tb303.A.steps[1] = { note: 'Gb3', accent: true, slide: true, ratchet: 3 };
  mixed.patterns.pad.P.steps = input.patterns.pad.P.steps.split(' ');
  mixed.patterns.pad.P.steps[1] = { hold: true };
  mixed.patterns.pad.P.steps[5] = { notes: ['C5', 'Ab4', 'F4', 'G#4'] };
  mixed.patterns.drums.D = song.patterns.drums.D;
  assert.deepEqual(validateAndNormalizeSong(mixed), normalized);
  assert.deepEqual(validateAndNormalizeSong(song), normalized);
});

test('v2 validation rejects out-of-range edits and reports invalid pad pattern references', () => {
  const malformed = v2Song();
  malformed.tb303A = { driveMode: 'broken', lfoRate: 32.1, lfoDepth: -0.1 };
  malformed.pad = { preset: 'invalid', cutoff: 119 };
  malformed.drums.punch = 1.1;
  malformed.patterns.drums.D.rolls = { sd: ['x', ...Array(15).fill(null)] };
  malformed.patterns.tb303.A.steps = malformed.patterns.tb303.A.steps.split(' ');
  malformed.patterns.tb303.A.steps[0] = { note: 'F3', ratchet: 2.5 };
  malformed.patterns.pad.P.steps = malformed.patterns.pad.P.steps.split(' ');
  malformed.patterns.pad.P.steps[0] = { notes: Array(7).fill('C4') };
  const paths = validateAndNormalizeSong(malformed).errors.map(({ path }) => path);
  for (const path of ['$.tb303A.driveMode', '$.tb303A.lfoRate', '$.tb303A.lfoDepth', '$.pad.preset', '$.pad.cutoff',
    '$.drums.punch', '$.patterns.drums.D.rolls.sd[0]', '$.patterns.tb303.A.steps[0].ratchet', '$.patterns.pad.P.steps[0].notes']) {
    assert.ok(paths.includes(path), path);
  }
  const badPad = v2Song();
  badPad.arrangement[0].pad = 'missing';
  badPad.patterns.pad.P.steps = badPad.patterns.pad.P.steps.split(' ');
  badPad.patterns.pad.P.steps[0] = 'G9+G#9';
  badPad.patterns.pad.P.steps[1] = { hold: true, notes: ['C4'] };
  assert.deepEqual(validateAndNormalizeSong(badPad).errors.map(({ path }) => path),
    ['$.patterns.pad.P.steps[0]', '$.patterns.pad.P.steps[1]', '$.arrangement[0].pad']);
});

test('v2 MIDI carries ratchets, drum sub-hits and tied pad chords at their swung ticks', () => {
  const input = v2Song();
  const midi = exportMidi(input);
  assert.equal(midi.readUInt16BE(10), 5);
  const tracks = [];
  let offset = 14;
  for (let i = 0; i < 5; i++) {
    assert.equal(midi.toString('ascii', offset, offset + 4), 'MTrk');
    const end = offset + 8 + midi.readUInt32BE(offset + 4);
    tracks.push(readTrack(midi, offset + 8, end));
    offset = end;
  }
  assert.equal(offset, midi.length);
  const [, acid, , drums, pad] = tracks;
  assert.deepEqual(acid.filter(({ status }) => status === 0x90).map(({ tick }) => tick),
    [0, 72, 144, 176, 208, 240, 276, 312, 348, 384, 432]);
  const slide = acid.filter(({ status, data }) => status === 0x80 && data[0] === 54);
  assert.deepEqual(slide.map(({ tick }) => tick), [166, 198, 280]);
  assert.deepEqual(drums.filter(({ status, data }) => status === 0x99 && data[0] === 38).map(({ tick, data }) => [tick, data[1]]),
    [[0, 71], [72, 107], [144, 83], [176, 104], [208, 127], [240, 30], [384, 58], [396, 114]]);
  assert.equal(Buffer.from(pad[0].data).toString('utf8'), 'Poly Rave / Pad');
  assert.deepEqual(pad.filter(({ status, tick }) => status === 0x92 && tick < 480).map(({ tick, data }) => [tick, ...data]),
    [[0, 53, 94], [0, 56, 94], [0, 60, 94], [0, 63, 94]]);
  assert.deepEqual(pad.filter(({ status, tick }) => status === 0x82 && tick < 480).map(({ tick, data }) => [tick, data[0]]),
    [[384, 53], [384, 56], [384, 60], [384, 63]]);
  for (const cc of [74, 71]) assert.ok(new Set(pad.filter(({ status, data }) => status === 0xb2 && data[0] === cc)
    .map(({ data }) => data[1])).size > 12);
  assert.ok(tracks.every((track) => track.at(-1).tick === 1920));
  input.arrangement[0].pad = null;
  assert.equal(exportMidi(input).readUInt16BE(10), 4);
});

test('feedback includes unmuted pad notes and patterns, and ignores unreferenced pads', () => {
  const input = v2Song();
  input.arrangement = [{ name: 'A', bars: 2, pad: 'P' }, { name: 'B', bars: 1, pad: 'Q' }];
  input.patterns.pad.P.steps = 'C4 B4 - . . . . . . . . . . . . .';
  input.patterns.pad.Q = { steps: 'Fm . . . . . . . . . . . . . . .' };
  const music = analyzeSong(input, { renderAudio: false });
  assert.equal(music.scaleAdherencePct, 100 * (1 - 2 / 7));
  assert.deepEqual(music.outOfScaleSteps, [
    { path: '$.patterns.pad["P"].steps[1]', note: 'B4', occurrences: 2, patternId: 'P', step: 2 },
  ]);
  assert.ok(music.loopVarietyScore > 0.4);
  input.arrangement[0].padMute = true;
  const muted = analyzeSong(input, { renderAudio: false });
  assert.equal(muted.scaleAdherencePct, 100);
  assert.ok(muted.loopVarietyScore < music.loopVarietyScore);
  input.arrangement = [{ name: 'A', bars: 1 }];
  const unused = analyzeSong(input, { renderAudio: false });
  delete input.patterns.pad;
  delete input.pad;
  assert.deepEqual(analyzeSong(input, { renderAudio: false }), unused);
});

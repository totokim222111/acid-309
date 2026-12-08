import { clamp, noteToMidi } from '../dsp/math.js';
import { buildTimeline, drumHit, drumOffset, drumRoll, padStep, stepUnits, synthStep } from '../dsp/sequencing.js';
import { automationValue, DRUMS, RATCHET_GATE, sectionProgress, SYNTHS } from '../dsp/settings.js';
import { requireSong } from '../schema/song-schema.js';

export const MIDI_PPQ = 480;
export const GM_DRUM_MAP = { bd: 36, sd: 38, ch: 42, oh: 46, cp: 39, rs: 37 };

function vlq(value) {
  const bytes = [value & 0x7f];
  while ((value >>>= 7)) bytes.unshift((value & 0x7f) | 0x80);
  return bytes;
}

function meta(type, data) {
  return [0xff, type, ...vlq(data.length), ...data];
}

function chunk(name, bytes) {
  const header = Buffer.alloc(8);
  header.write(name);
  header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, Buffer.from(bytes)]);
}

function makeTrack(title, events, endTick) {
  const bytes = meta(3, Buffer.from(title, 'utf8')).slice();
  bytes.unshift(0);
  let lastTick = 0;
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  for (const { tick, data } of events) {
    bytes.push(...vlq(tick - lastTick), ...data);
    lastTick = tick;
  }
  bytes.push(...vlq(Math.max(0, endTick - lastTick)), 0xff, 0x2f, 0);
  return chunk('MTrk', bytes);
}

const event = (tick, data, order = 0) => ({ tick, data, order });

function ccValue(knob, value) {
  return knob === 'cutoff' ? Math.round(clamp(Math.log(value / 20) / Math.log(600), 0, 1) * 127) : Math.round(value * 127);
}

function filterControls(song, slots, ticks, lane, channel) {
  const events = [];
  const controls = [['cutoff', 74], ['resonance', 71]];
  const lastCC = new Map();
  let settings = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const start = ticks[i];
    const length = ticks[i + 1] - start;
    if (slot.offset === 0) settings = controls.map(([knob, cc]) => ({
      knob, cc, envelope: slot.section.automation.find(({ target }) => target === `${lane}.${knob}`),
    }));
    for (const { knob, cc, envelope } of settings) {
      for (const fraction of envelope ? [0, 0.25, 0.5, 0.75] : [0]) {
        const progress = sectionProgress(slot.offset + fraction, slot.totalSteps);
        const value = ccValue(knob, envelope ? automationValue(envelope, progress) : song[lane][knob]);
        if (lastCC.get(cc) !== value) {
          events.push(event(start + Math.round(length * fraction), [0xb0 | channel, cc, value], -3));
          lastCC.set(cc, value);
        }
      }
    }
  }
  return events;
}

function synthTrack(song, slots, ticks, lane, channel) {
  const events = filterControls(song, slots, ticks, lane, channel);
  let active = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const length = ticks[i + 1] - ticks[i];
    const step = synthStep(song, slot, lane);
    if (step?.note == null) continue;
    const note = noteToMidi(step.note);
    const next = synthStep(song, slots[i + 1], lane);
    const duration = length / step.ratchet;
    for (let hit = 0; hit < step.ratchet; hit++) {
      const position = ticks[i] + hit * duration;
      const start = Math.round(position);
      const slide = hit === step.ratchet - 1 && step.slide && next?.note != null;
      const tie = slide && next.note === step.note;
      const gate = step.ratchet === 1 ? step.gate : RATCHET_GATE;
      const end = slide
        ? ticks[i + 1] + (tie ? 0 : Math.max(1, Math.floor((ticks[i + 2] - ticks[i + 1]) * 0.28)))
        : Math.max(start + 1, Math.round(position + duration * gate));
      // Keep same-pitch ties unless the destination explicitly retriggers.
      active = active.filter((entry) => entry.end >= start);
      const previous = active.find((entry) => entry.note === note);
      if (step.ratchet === 1 && previous?.tie && previous.end === start) {
        previous.end = previous.off.tick = end;
        previous.tie = tie;
      } else {
        if (previous && previous.end > start) previous.end = previous.off.tick = start;
        events.push(event(start, [0x90 | channel, note, step.accent ? 127 : 90], 1));
        const off = event(end, [0x80 | channel, note, 0]);
        events.push(off);
        active.push({ note, end, off, tie });
      }
    }
  }
  return makeTrack(channel === 0 ? 'TB-303 A' : 'TB-303 B', events, ticks.at(-1));
}

function padTrack(song, slots, ticks) {
  const events = filterControls(song, slots, ticks, 'pad', 2);
  let active = [];
  for (let i = 0; i <= slots.length; i++) {
    const step = i < slots.length ? padStep(song, slots[i]) : null;
    if (step?.hold) continue;
    for (const note of active) events.push(event(ticks[i], [0x82, note, 0]));
    active = step?.velocity > 0 ? step.notes.map(noteToMidi) : [];
    for (const note of active) events.push(event(ticks[i], [0x92, note, Math.max(1, Math.round(step.velocity * 127))], 1));
  }
  return makeTrack('Poly Rave / Pad', events, ticks.at(-1));
}

export function exportMidi(input) {
  const song = requireSong(input);
  const { slots } = buildTimeline(song);
  let tick = 0;
  const ticks = slots.map((slot) => {
    const start = Math.round(tick);
    tick += stepUnits(slot, song.swing) * MIDI_PPQ / 4;
    return start;
  });
  const endTick = Math.round(tick);
  ticks.push(endTick);
  const tempo = Math.round(60_000_000 / song.bpm);
  const master = makeTrack(song.title, [
    event(0, meta(0x51, [tempo >> 16, (tempo >> 8) & 255, tempo & 255])),
    event(0, meta(0x58, [4, 2, 24, 8])),
  ], endTick);
  const drumEvents = [];
  for (let i = 0; i < slots.length; i++) {
    const length = ticks[i + 1] - ticks[i];
    for (const voice of DRUMS) {
      const velocity = drumHit(song, slots[i], voice);
      if (!velocity) continue;
      const note = GM_DRUM_MAP[voice];
      const hits = [[0, velocity]];
      const roll = drumRoll(song, slots[i], voice);
      if (roll) for (const [fraction, extraVelocity, maxSeconds] of roll.extras) {
        hits.push([drumOffset(fraction, maxSeconds, length, MIDI_PPQ * song.bpm / 60), extraVelocity]);
      }
      for (const [hit, [offset, strength]] of hits.entries()) {
        const next = hits[hit + 1]?.[0] ?? length;
        const start = ticks[i] + Math.round(offset);
        const end = ticks[i] + Math.round(offset + (next - offset) * 0.46);
        drumEvents.push(event(start, [0x99, note, Math.max(1, Math.round(strength * 127))], 1));
        drumEvents.push(event(Math.max(start + 1, end), [0x89, note, 0]));
      }
    }
  }
  const tracks = [
    master, ...SYNTHS.map((lane, channel) => synthTrack(song, slots, ticks, lane, channel)),
    makeTrack('TR-909', drumEvents, endTick),
  ];
  if (song.arrangement.some(({ pad }) => pad != null)) tracks.push(padTrack(song, slots, ticks));
  const header = [0, 1, 0, tracks.length, MIDI_PPQ >> 8, MIDI_PPQ & 255];
  return Buffer.concat([chunk('MThd', header), ...tracks]);
}

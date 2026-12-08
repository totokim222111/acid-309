import { isDrumTrack, sf2Patch } from './v4-catalog.js';
import { GS_RESET, compileToTimeline, slideSources, trackControls, withNoteOffs } from './v4-compiler.js';

const textEncoder = new TextEncoder();
const be32 = (value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const be16 = (value) => [(value >>> 8) & 255, value & 255];

function vlq(value) {
  const bytes = [value & 127];
  while ((value >>>= 7)) bytes.unshift((value & 127) | 128);
  return bytes;
}

function meta(type, bytes) {
  return [255, type, ...vlq(bytes.length), ...bytes];
}

function chunk(bytes, name) {
  const data = new Uint8Array(8 + bytes.length);
  data.set(textEncoder.encode(name));
  data.set(be32(bytes.length), 4);
  data.set(bytes, 8);
  return data;
}

function makeTrack(name, events, totalPpqn) {
  const bytes = [0, ...meta(3, textEncoder.encode(name))];
  let last = 0;
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  for (const event of events) {
    bytes.push(...vlq(event.tick - last), ...event.data);
    last = event.tick;
  }
  bytes.push(...vlq(Math.max(0, totalPpqn - last)), ...meta(47, []));
  return chunk(bytes, 'MTrk');
}

export function exportV4Midi(song) {
  const timeline = compileToTimeline(song);
  const { totalPpqn } = timeline;
  const tempo = Math.round(60_000_000 / song.bpm);
  const conductor = makeTrack(song.title, [
    { tick: 0, data: [0xf0, GS_RESET.length, ...GS_RESET], order: -1 },
    { tick: 0, data: meta(81, be32(tempo).slice(1)), order: 0 },
    { tick: 0, data: meta(88, [4, 2, 24, 8]), order: 1 },
    ...timeline.sections.map(({ name, start }) => ({ tick: start.ppqn, data: meta(6, textEncoder.encode(name)), order: 2 })),
  ], totalPpqn);
  const tracks = [conductor];
  let melodicChannel = 0;
  let extraDrumChannel = 1;
  let mainDrums = false;
  const melodic = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
  const drumGsPart = (channel) => channel === 9 ? 0 : channel < 9 ? channel + 1 : channel;
  for (const [index, track] of song.tracks.entries()) {
    const drum = isDrumTrack(track);
    const channel = drum ? (mainDrums ? melodic.at(-extraDrumChannel++) : 9) : melodic[melodicChannel++];
    const events = [];
    const add = (tick, data, order = 0) => events.push({ tick, data, order });
    const cc = (num, value) => [0xb0 | channel, num, value];
    const patch = track.engine === 'sf2' ? sf2Patch(track) : null;
    if (drum && mainDrums) {
      const address = 0x10 + drumGsPart(channel);
      const bytes = [0x41, 0x10, 0x42, 0x12, 0x40, address, 0x15, 2, (128 - ((0x40 + address + 0x15 + 2) % 128)) % 128, 0xf7];
      add(0, [0xf0, bytes.length, ...bytes], -5);
    }
    if (drum) mainDrums = true;
    if (patch) {
      add(0, cc(0, patch.bank === 128 ? 0 : patch.bank), -4);
      add(0, cc(32, 0), -3);
      add(0, [0xc0 | channel, patch.program], -2);
    } else if (!drum) {
      const gm = { acid303: 38, supersaw: 81, fm: 5, phase: 80, guitar: 24, korpus: 12 };
      add(0, [0xc0 | channel, gm[track.instrument]], -2);
    }
    add(0, cc(10, Math.round((track.pan + 1) * 63.5)), -1);
    add(0, cc(93, Math.round(track.chorusSend * 127)), -1);
    const lane = timeline.tracks[index];
    const glides = drum ? new Map() : slideSources(lane.notes);
    if (glides.size) add(0, cc(5, 29), -1);
    for (const control of trackControls(track, lane, timeline)) {
      if (control.cc === undefined) continue;
      const value = control.param === 'volume' ? Math.min(127, Math.round(control.value * 10 ** (6 / 20))) : control.value;
      add(control.ppqn, cc(control.cc, value));
    }
    for (const { position, note, on } of withNoteOffs(lane.notes, ({ ppqn }) => ppqn)) {
      if (on && glides.has(note)) add(position, cc(84, glides.get(note)), 1);
      add(position, [(on ? 0x90 : 0x80) | channel, note.pitch, on ? Math.max(1, Math.round(note.velocity * 127)) : 0], on ? 2 : 0);
    }
    tracks.push(makeTrack(track.label, events, totalPpqn));
  }
  const header = chunk([...be16(1), ...be16(tracks.length), ...be16(timeline.ppqnPerBeat)], 'MThd');
  const file = new Uint8Array(header.length + tracks.reduce((size, track) => size + track.length, 0));
  file.set(header);
  let cursor = header.length;
  for (const track of tracks) {
    file.set(track, cursor);
    cursor += track.length;
  }
  return file;
}

export const TAU = 2 * Math.PI;
export const NOTE_PATTERN = /^([A-Ga-g])([#b]?)(-?\d+)(?![\s\S])/;
const pitchClasses = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const sharpNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const db = (amplitude) => 20 * Math.log10(Math.max(amplitude, 1e-6));
export const midiToHz = (midi) => 440 * 2 ** ((midi - 69) / 12);
export const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / 440);
export const hzToNote = (hz) => midiToNote(Math.round(hzToMidi(hz)));

export function noteToMidi(note) {
  if (typeof note === 'number') return Number.isInteger(note) && note >= 0 && note <= 127 ? note : NaN;
  const match = typeof note === 'string' ? NOTE_PATTERN.exec(note) : null;
  if (!match) return NaN;
  const [, letter, accidental, octave] = match;
  return noteToMidi(12 * (Number(octave) + 1) + pitchClasses[letter.toUpperCase()] + (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0));
}

export function midiToNote(midi) {
  return typeof midi === 'number' && Number.isFinite(noteToMidi(midi)) ? sharpNames[midi % 12] + (Math.floor(midi / 12) - 1) : null;
}

export const noteToHz = (note) => midiToHz(noteToMidi(note));

export function interpolate(from, to, position, curve = 'linear') {
  const t = clamp(position, 0, 1);
  if (curve === 'step') return t === 1 ? to : from;
  if (curve === 'exp' && from * to > 0) return from * (to / from) ** t;
  if (curve === 'exp') return from + (to - from) * t * t;
  return from + (to - from) * t;
}

export function softClip(x) {
  if (x <= -3) return -1;
  if (x >= 3) return 1;
  const square = x * x;
  return x * (27 + square) / (27 + 9 * square);
}

export function diodeClip(x) {
  return x >= 0 ? softClip(x * 1.22) / 1.22 : softClip(x * 0.78) / 0.78;
}

export function seededNoise(seed = 1) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2147483648 - 1;
  };
}

export const onePole = (hz, sampleRate) => 1 - Math.exp(-TAU * hz / sampleRate);
export const decayFactor = (seconds, sampleRate) => Math.exp(-1 / (seconds * sampleRate));

export function polyBlep(phase, increment) {
  if (phase < increment) {
    const t = phase / increment;
    return t * (2 - t) - 1;
  }
  if (phase > 1 - increment) {
    const t = (phase - 1) / increment;
    return t * (t + 2) + 1;
  }
  return 0;
}

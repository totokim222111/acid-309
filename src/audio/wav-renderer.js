import { Acid309SongEngine } from '../dsp/song-engine.js';
import { SAMPLE_RATE_RANGE } from '../dsp/settings.js';
import { requireSong } from '../schema/song-schema.js';

function badOption(message) {
  return Object.assign(new RangeError(message), { statusCode: 400 });
}

export function checkSampleRate(sampleRate) {
  if (!Number.isInteger(sampleRate) || sampleRate < SAMPLE_RATE_RANGE[0] || sampleRate > SAMPLE_RATE_RANGE[1]) {
    throw badOption(`sampleRate는 ${SAMPLE_RATE_RANGE.join('–')} Hz 범위의 정수여야 합니다.`);
  }
  return sampleRate;
}

export function renderSong(input, options = {}) {
  const { sampleRate = 44100, startBar = 1 } = options;
  checkSampleRate(sampleRate);
  const song = requireSong(input);
  const engine = new Acid309SongEngine(sampleRate, { song, loop: false });
  const totalBars = engine.timeline.totalBars;
  const endBar = options.endBar === undefined ? totalBars : options.endBar;
  if (!Number.isInteger(startBar) || !Number.isInteger(endBar) || startBar < 1 || endBar < startBar || endBar > totalBars) {
    throw badOption(`startBar/endBar는 1–${totalBars} 범위의 마디 번호입니다. 양쪽 마디를 포함합니다.`);
  }
  const framesPerBar = sampleRate * 240 / song.bpm;
  const startFrame = Math.round((startBar - 1) * framesPerBar);
  const endFrame = Math.round(endBar * framesPerBar);
  const left = new Float32Array(endFrame - startFrame);
  const right = new Float32Array(left.length);
  const preRoll = startFrame + engine.latencyFrames;
  for (let i = 0; i < preRoll; i++) engine.processFrame();
  engine.renderBlock(left, right);
  return { left, right, sampleRate, startBar, endBar, startFrame, frames: left.length, durationSec: left.length / sampleRate };
}

export function encodeWav({ left, right, sampleRate }, bitDepth = 16) {
  if (bitDepth !== 16 && bitDepth !== 24) throw badOption('bitDepth는 16 또는 24여야 합니다.');
  checkSampleRate(sampleRate);
  if (!left || !right || left.length !== right.length) throw badOption('WAV에는 길이가 같은 좌우 채널이 필요합니다.');
  const stride = 2 * (bitDepth / 8);
  const dataSize = left.length * stride;
  const wav = Buffer.allocUnsafe(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * stride, 28);
  wav.writeUInt16LE(stride, 32);
  wav.writeUInt16LE(bitDepth, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);
  let offset = 44;
  const bytes = bitDepth / 8;
  const scale = 2 ** (bitDepth - 1);
  for (let i = 0; i < left.length; i++) {
    const l = Math.max(-scale, Math.min(scale - 1, Math.round(left[i] * scale)));
    const r = Math.max(-scale, Math.min(scale - 1, Math.round(right[i] * scale)));
    wav.writeIntLE(Number.isFinite(l) ? l : 0, offset, bytes);
    wav.writeIntLE(Number.isFinite(r) ? r : 0, offset + bytes, bytes);
    offset += stride;
  }
  return wav;
}

export function renderWav(input, options = {}) {
  const { bitDepth = 16 } = options;
  if (bitDepth !== 16 && bitDepth !== 24) throw badOption('bitDepth는 16 또는 24여야 합니다.');
  const audio = renderSong(input, options);
  return { ...audio, wav: encodeWav(audio, bitDepth) };
}

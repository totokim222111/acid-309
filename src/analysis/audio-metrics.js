import { db, TAU } from '../dsp/math.js';
import { TruePeakMeter } from '../dsp/master.js';

class Biquad {
  constructor(b0, b1, b2, a1, a2) {
    Object.assign(this, { b0, b1, b2, a1, a2, z1: 0, z2: 0 });
  }

  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

function kWeighting(rate) {
  const k = Math.tan(Math.PI * 1681.974450955533 / rate);
  const q = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  const a0 = 1 + k / q + k * k;
  const shelf = new Biquad((vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0,
    (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0);
  const h = Math.tan(Math.PI * 38.13547087602444 / rate);
  const hq = 0.5003270373238773;
  const h0 = 1 + h / hq + h * h;
  const highpass = new Biquad(1, -2, 1, 2 * (h * h - 1) / h0, (1 - h / hq + h * h) / h0);
  return (x) => highpass.process(shelf.process(x));
}

const lufs = (energy) => energy > 0 ? Math.max(-120, -0.691 + 10 * Math.log10(energy)) : -120;

function gatedLoudness(blocks) {
  const absolute = blocks.filter((block) => lufs(block) >= -70);
  if (!absolute.length) return -120;
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const relative = mean(absolute) / 10;
  return lufs(mean(absolute.filter((block) => block >= relative)));
}

class Spectrum {
  constructor(rate) {
    this.size = rate > 50000 ? 4096 : 2048;
    const bits = Math.log2(this.size);
    this.window = Float64Array.from({ length: this.size }, (_, i) => 0.5 - 0.5 * Math.cos(TAU * i / this.size));
    this.reversed = Uint16Array.from({ length: this.size }, (_, i) => {
      let reversed = 0;
      for (let bit = 0; bit < bits; bit++) reversed = (reversed << 1) | ((i >> bit) & 1);
      return reversed;
    });
    this.cos = Float64Array.from({ length: this.size / 2 }, (_, i) => Math.cos(-TAU * i / this.size));
    this.sin = Float64Array.from({ length: this.size / 2 }, (_, i) => Math.sin(-TAU * i / this.size));
    this.real = new Float64Array(this.size);
    this.imag = new Float64Array(this.size);
    this.bands = new Uint8Array(this.size / 2 + 1);
    this.energy = new Float64Array(4);
    for (let k = 0; k < this.bands.length; k++) {
      const hz = k * rate / this.size;
      this.bands[k] = hz < 60 ? 0 : hz < 250 ? 1 : hz < 4000 ? 2 : 3;
    }
  }

  add(left, right, offset) {
    const { real, imag, size } = this;
    for (let i = 0; i < size; i++) {
      const index = this.reversed[i];
      real[index] = (left[offset + i] ?? 0) * this.window[i];
      imag[index] = (right[offset + i] ?? 0) * this.window[i];
    }
    for (let width = 2; width <= size; width *= 2) {
      const half = width / 2;
      const stride = size / width;
      for (let base = 0; base < size; base += width) {
        for (let k = 0; k < half; k++) {
          const a = base + k;
          const b = a + half;
          const c = this.cos[k * stride];
          const s = this.sin[k * stride];
          const r = c * real[b] - s * imag[b];
          const j = s * real[b] + c * imag[b];
          real[b] = real[a] - r;
          imag[b] = imag[a] - j;
          real[a] += r;
          imag[a] += j;
        }
      }
    }
    for (let k = 1; k < size; k++) {
      this.energy[this.bands[Math.min(k, size - k)]] += real[k] ** 2 + imag[k] ** 2;
    }
  }

  percentages() {
    const sum = this.energy.reduce((a, b) => a + b);
    const [subPct, bassPct, midPct, highPct] = this.energy.map((value) => sum ? value * 100 / sum : 0);
    return { subPct, bassPct, midPct, highPct };
  }
}

function measureSections(audio, sections, framesPerBar) {
  return sections.flatMap(({ name, sectionIndex, startBar, endBar }) => {
    const start = Math.max(0, Math.round((startBar - 1) * framesPerBar) - audio.startFrame);
    const end = Math.min(audio.frames, Math.round(endBar * framesPerBar) - audio.startFrame);
    if (end <= start) return [];
    let sum = 0;
    let first = 0;
    let last = 0;
    let peak = 0;
    const quarter = Math.max(1, Math.floor((end - start) / 4));
    for (let i = start; i < end; i++) {
      const left = audio.left[i];
      const right = audio.right[i];
      const energy = (left * left + right * right) / 2;
      sum += energy;
      if (i < start + quarter) first += energy;
      if (i >= end - quarter) last += energy;
      peak = Math.max(peak, Math.abs(left), Math.abs(right));
    }
    return [{
      name, sectionIndex, startBar: Math.max(startBar, audio.startBar), endBar: Math.min(endBar, audio.endBar),
      rmsDb: db(Math.sqrt(sum / (end - start))), peakDb: db(peak),
      firstQuarterRmsDb: db(Math.sqrt(first / quarter)), lastQuarterRmsDb: db(Math.sqrt(last / quarter)),
    }];
  });
}

function waveform(audio, sections, framesPerBar) {
  const target = sections.filter(({ name }) => /drop|peak|드롭|피크/i.test(name)).sort((a, b) => b.peakDb - a.peakDb)[0];
  const first = target ? Math.max(0, Math.round((target.startBar - 1) * framesPerBar) - audio.startFrame) : 0;
  const last = target ? Math.min(audio.frames, Math.round(target.endBar * framesPerBar) - audio.startFrame) : audio.frames;
  let best = -1;
  let bestStart = first;
  for (let start = first; start + 128 <= last; start += 128) {
    let score = 0;
    let previous = audio.left[start] + audio.right[start];
    for (let i = start + 1; i < start + 128; i++) {
      const value = audio.left[i] + audio.right[i];
      score += (value - previous) ** 2;
      previous = value;
    }
    if (score > best) {
      best = score;
      bestStart = start;
    }
  }
  return Array.from({ length: 128 }, (_, i) => ((audio.left[bestStart + i] ?? 0) + (audio.right[bestStart + i] ?? 0)) / 2);
}

export function measureAudio(audio, timeline, bpm) {
  const { left, right, sampleRate } = audio;
  const meter = new TruePeakMeter();
  const filterL = kWeighting(sampleRate);
  const filterR = kWeighting(sampleRate);
  const spectrum = new Spectrum(sampleRate);
  const blockSize = Math.round(sampleRate / 10);
  const lastBlocks = [0, 0, 0, 0];
  const windows = [];
  let energy = 0;
  let weighted = 0;
  let segment = 0;
  let segmentIndex = 0;
  let clippingSamples = 0;
  for (let i = 0; i < left.length; i++) {
    const l = left[i];
    const r = right[i];
    energy += (l * l + r * r) / 2;
    const w = filterL(l) ** 2 + filterR(r) ** 2;
    weighted += w;
    segment += w;
    if ((i + 1) % blockSize === 0) {
      lastBlocks[segmentIndex % 4] = segment;
      segmentIndex++;
      if (segmentIndex >= 4) windows.push(lastBlocks.reduce((sum, value) => sum + value) / (blockSize * 4));
      segment = 0;
    }
    meter.process(l, r);
    if (Math.abs(l) >= 1) clippingSamples++;
    if (Math.abs(r) >= 1) clippingSamples++;
  }
  for (let i = 0; i < left.length; i += spectrum.size) spectrum.add(left, right, i);
  const truePeakDb = meter.finish();
  const rmsDb = db(Math.sqrt(energy / Math.max(1, left.length)));
  const framesPerBar = sampleRate * 240 / bpm;
  const sectionEnergies = measureSections(audio, timeline.sections, framesPerBar);
  return {
    durationSec: audio.durationSec, sampleRate, integratedLufs: gatedLoudness(windows.length ? windows : [weighted / Math.max(1, left.length)]),
    truePeakDb, rmsDb, crestFactorDb: truePeakDb - rmsDb, clippingSamples,
    spectralBalance: spectrum.percentages(), sectionEnergies,
    oscilloscopePreview: waveform(audio, sectionEnergies, framesPerBar),
  };
}

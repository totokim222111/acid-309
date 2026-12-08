import { decayFactor, midiToHz, noteToMidi, onePole, polyBlep, softClip, TAU } from './math.js';
import { PAD_DEFAULTS } from './settings.js';

const JP_OFFSETS = [-0.11, -0.0604, -0.0195, 0, 0.0195, 0.0604, 0.11];
const JP_PANS = [-0.88, 0.70, -0.35, 0, 0.35, -0.70, 0.88];
const JP_WEIGHTS = [0.10, 0.11, 0.13, 0.32, 0.13, 0.11, 0.10];
const FIVE_VOICE_OFFSETS = [0, 1, 3, 5, 6].map((index) => JP_OFFSETS[index]);
const FIVE_VOICE_PANS = [0, 1, 3, 5, 6].map((index) => JP_PANS[index]);
const FIVE_VOICE_WEIGHTS = [0.14, 0.16, 0.4, 0.16, 0.14];

function unison(offsets, pans, weights) {
  return offsets.map((offset, i) => ({
    offset: offset / 0.11,
    left: weights[i] * Math.sqrt(1 - pans[i]),
    right: weights[i] * Math.sqrt(1 + pans[i]),
  }));
}

const sevenSaws = unison(JP_OFFSETS, JP_PANS, JP_WEIGHTS);
const fiveOscillators = unison(FIVE_VOICE_OFFSETS, FIVE_VOICE_PANS, FIVE_VOICE_WEIGHTS);
const PRESETS = {
  ravePad: { attack: 1, decay: 0.85, sustain: 0.76, sweep: 0.66, cents: 45, oscillators: sevenSaws, sub: 0.16, drive: 1.15 },
  junoStrings: { attack: 1.65, decay: 1.1, sustain: 0.83, sweep: 0.48, cents: 25, oscillators: fiveOscillators, sub: 0.13, drive: 1.06, pwm: 0.53 },
  acidOrgan: { attack: 0.14, decay: 0.13, sustain: 0.55, sweep: 0.28, drive: 1.08 },
  hypnoLead: { attack: 0.19, decay: 0.19, sustain: 0.58, sweep: 1.52, cents: 28, oscillators: fiveOscillators, sub: 0.09, drive: 1.45, pwm: 0.23, gain: 1.5 },
  raveStab: { attack: 0.1, decay: 0.22, sustain: 0.2, sweep: 2.4, cents: 45, oscillators: sevenSaws, sub: 0.05, drive: 1.55, gain: 1.16 },
};

const wrap = (phase) => phase - Math.floor(phase);
const saw = (phase, increment) => 2 * phase - 1 - polyBlep(phase, increment);
const pulse = (phase, increment, width) => (phase < width ? 1 : -1)
  + polyBlep(phase, increment) - polyBlep(wrap(phase - width), increment);
const triangle = (phase) => 1 - 4 * Math.abs(phase - 0.5);

class VoiceLowpass {
  constructor() {
    this.band1 = this.low1 = this.band2 = this.low2 = 0;
  }

  process(input, g, a1, a2) {
    const band1 = (this.band1 + g * (input - this.low1)) * a1;
    const low1 = this.low1 + g * band1;
    this.band1 = 2 * band1 - this.band1;
    this.low1 = 2 * low1 - this.low1;
    const band2 = (this.band2 + g * (low1 - this.low2)) * a2;
    const low2 = this.low2 + g * band2;
    this.band2 = 2 * band2 - this.band2;
    this.low2 = 2 * low2 - this.low2;
    return low2;
  }

  reset() {
    this.band1 = this.low1 = this.band2 = this.low2 = 0;
  }
}

class PadVoice {
  constructor(rate) {
    this.rate = rate;
    this.stage = 'idle';
    this.envelope = this.velocity = this.left = this.right = 0;
    this.phases = new Float64Array(7);
    this.increments = new Float64Array(7);
    this.filterL = new VoiceLowpass();
    this.filterR = new VoiceLowpass();
  }

  start(note, velocity, serial, preset) {
    this.note = note;
    this.velocity = velocity;
    this.serial = serial;
    this.preset = preset;
    this.shape = PRESETS[preset];
    this.outputGain = velocity * (this.shape.gain ?? 1) / this.shape.drive;
    this.increment = Math.min(0.45, midiToHz(note) / this.rate);
    this.decay = decayFactor(this.shape.decay, this.rate);
    this.pluck = 1;
    this.stage = 'attack';
    this.age = this.phaseSub = this.phaseFifth = this.phaseOctave = this.envelope = this.left = this.right = 0;
    for (let i = 0; i < this.phases.length; i++) {
      this.phases[i] = wrap(0.13 + i * 0.381966 + (note + serial % 7) * 0.071);
    }
    this.detune = this.attack = this.releaseTime = undefined;
    this.filterL.reset();
    this.filterR.reset();
  }

  release() {
    if (this.stage !== 'idle') this.stage = 'release';
  }

  updateOscillators(detune) {
    this.detune = detune;
    const { oscillators, cents } = this.shape;
    for (let i = 0; i < oscillators.length; i++) {
      this.increments[i] = Math.min(0.45, this.increment * 2 ** (oscillators[i].offset * cents * detune / 1200));
    }
  }

  process(params, pwm) {
    if (this.stage === 'idle') return;
    const shape = this.shape;
    if (this.stage === 'attack') {
      if (this.attack !== params.attack) {
        this.attack = params.attack;
        this.attackAlpha = 1 - decayFactor(params.attack * shape.attack / 3, this.rate);
      }
      this.envelope += (1 - this.envelope) * this.attackAlpha;
      if (this.envelope >= 0.95) this.stage = 'decay';
    } else if (this.stage === 'decay') {
      this.envelope = shape.sustain + (this.envelope - shape.sustain) * this.decay;
    } else {
      if (this.releaseTime !== params.release) {
        this.releaseTime = params.release;
        this.releaseFactor = decayFactor(params.release / 4, this.rate);
      }
      this.envelope *= this.releaseFactor;
      if (this.envelope < 0.00005) {
        this.stage = 'idle';
        this.left = this.right = 0;
        return;
      }
    }

    let left = 0;
    let right = 0;
    if (shape.oscillators) {
      if (this.detune !== params.detune) this.updateOscillators(params.detune);
      const width = 0.48 + 0.15 * pwm;
      for (let i = 0; i < shape.oscillators.length; i++) {
        const phase = this.phases[i];
        const increment = this.increments[i];
        const wave = saw(phase, increment);
        const sample = shape.pwm ? wave + shape.pwm * (pulse(phase, increment, width) - wave) : wave;
        this.phases[i] = wrap(phase + increment);
        left += sample * shape.oscillators[i].left;
        right += sample * shape.oscillators[i].right;
      }
      let center = shape.sub * triangle(this.phaseSub);
      this.phaseSub = wrap(this.phaseSub + this.increment * 0.5);
      if (this.preset === 'raveStab') {
        const fifth = this.increment * 1.498307;
        const octave = this.increment * 2;
        if (fifth < 0.45) center += 0.14 * saw(this.phaseFifth, fifth);
        if (octave < 0.45) center += 0.09 * saw(this.phaseOctave, octave);
        this.phaseFifth = wrap(this.phaseFifth + fifth);
        this.phaseOctave = wrap(this.phaseOctave + octave);
      }
      left = left * 0.93 + center;
      right = right * 0.93 + center;
    } else {
      const phase = this.phases[0];
      const phase2 = this.phases[1];
      const fundamental = 0.61 * Math.sin(TAU * phase);
      const second = this.increment < 0.225 ? 0.31 * Math.sin(2 * TAU * phase) : 0;
      const third = this.increment < 0.15 ? (0.18 + 0.23 * this.pluck) * Math.sin(3 * TAU * phase2) : 0;
      const fourth = this.increment < 0.1125 ? 0.16 * Math.sin(4 * TAU * phase2) : 0;
      const click = this.age < this.rate * 0.012 ? 0.075 * (1 - this.age / (this.rate * 0.012)) * saw(phase2, this.increment) : 0;
      left = fundamental + 1.19 * second + 0.66 * third + fourth + click;
      right = fundamental + 0.76 * second + 1.2 * third + 0.55 * fourth - click;
      this.phases[0] = wrap(phase + this.increment);
      this.phases[1] = wrap(phase2 + this.increment * (1 + 0.0023 * params.detune));
    }

    // Control-rate coefficients, audio-rate cascaded TPT filters on each channel.
    if ((this.age++ & 15) === 0 || this.cutoff !== params.cutoff || this.resonance !== params.resonance) {
      this.cutoff = params.cutoff;
      this.resonance = params.resonance;
      const contour = this.preset === 'raveStab' || this.preset === 'hypnoLead' ? this.pluck : this.envelope;
      const cutoff = Math.min(params.cutoff * 2 ** (shape.sweep * contour * this.velocity), this.rate * 0.42);
      this.g = Math.tan(Math.PI * cutoff / this.rate);
      this.a1 = 1 / (1 + this.g * (this.g + 1.38 - 0.9 * params.resonance));
      this.a2 = 1 / (1 + this.g * (this.g + 1.75 - 0.35 * params.resonance));
    }
    this.pluck *= this.decay;
    const gain = this.envelope * this.outputGain;
    this.left = softClip(this.filterL.process(left, this.g, this.a1, this.a2) * shape.drive) * gain;
    this.right = softClip(this.filterR.process(right, this.g, this.a1, this.a2) * shape.drive) * gain;
  }
}

class Chorus {
  constructor(rate) {
    const size = Math.ceil(0.032 * rate) + 2;
    this.bufferL = new Float32Array(size);
    this.bufferR = new Float32Array(size);
    this.center = 0.017 * rate;
    this.depth = 0.0034 * rate;
    this.width = 0.003 * rate;
    this.coefficient = onePole(Math.min(5700, rate * 0.45), rate);
    this.index = this.left = this.right = 0;
  }

  read(buffer, delay) {
    let position = this.index - delay;
    if (position < 0) position += buffer.length;
    const index = Math.floor(position);
    const next = index + 1 === buffer.length ? 0 : index + 1;
    return buffer[index] + (position - index) * (buffer[next] - buffer[index]);
  }

  process(left, right, sine, cosine) {
    // A little crossfeed feeds the two BBD taps without collapsing the dry unison.
    this.bufferL[this.index] = 0.8 * left + 0.2 * right;
    this.bufferR[this.index] = 0.8 * right + 0.2 * left;
    this.left += this.coefficient * (this.read(this.bufferL, this.center - this.width + this.depth * sine) - this.left);
    this.right += this.coefficient * (this.read(this.bufferR, this.center + this.width + this.depth * cosine) - this.right);
    if (++this.index === this.bufferL.length) this.index = 0;
  }
}

function primeDelay(frames) {
  let length = Math.max(3, Math.round(frames) | 1);
  candidates: for (;; length += 2) {
    for (let divisor = 3; divisor * divisor <= length; divisor += 2) {
      if (length % divisor === 0) continue candidates;
    }
    return length;
  }
}

const HALL_DELAYS = [0.029, 0.034, 0.039, 0.044, 0.051, 0.057, 0.064, 0.073];
const HALL_LFOS = [0.25, 0.31, 0.37, 0.43, 0.49, 0.56, 0.63, 0.70];
const HALL_SCALE = Math.SQRT1_2 * 0.5;
const MODULATION_BLOCK = 32;

class HallLine {
  constructor(rate, seconds, index) {
    this.delay = primeDelay(rate * seconds);
    this.depth = 0.0004 * rate;
    this.buffer = new Float32Array(this.delay + Math.ceil(this.depth) + 2);
    // Allow for the losses from interpolation and damping to yield a ~2.8 s broadband RT60.
    this.feedback = 10 ** (-3 * this.delay / (rate * 3.35));
    this.damping = onePole(Math.min(4500 + index * (1700 / 7), rate * 0.45), rate);
    this.phase = index / 8;
    this.phaseStep = MODULATION_BLOCK * HALL_LFOS[index] / rate;
    this.offset = this.depth * Math.sin(TAU * this.phase);
    this.index = this.low = 0;
  }

  updateModulation() {
    const start = this.depth * Math.sin(TAU * this.phase);
    this.phase = wrap(this.phase + this.phaseStep);
    this.offset = start;
    this.offsetStep = (this.depth * Math.sin(TAU * this.phase) - start) / MODULATION_BLOCK;
  }

  read() {
    let position = this.index - this.delay - this.offset;
    this.offset += this.offsetStep;
    if (position < 0) position += this.buffer.length;
    const index = Math.floor(position);
    const next = index + 1 === this.buffer.length ? 0 : index + 1;
    const value = this.buffer[index] + (position - index) * (this.buffer[next] - this.buffer[index]);
    this.low += this.damping * (value - this.low);
    return this.low;
  }

  write(input) {
    this.buffer[this.index] = input;
    if (++this.index === this.buffer.length) this.index = 0;
  }
}

class HallReverb {
  constructor(rate) {
    this.lines = HALL_DELAYS.map((seconds, i) => new HallLine(rate, seconds, i));
    this.taps = new Float64Array(8);
    this.highpass = onePole(220, rate);
    this.lowL = this.lowR = this.left = this.right = this.frame = 0;
  }

  process(left, right) {
    this.lowL += this.highpass * (left - this.lowL);
    this.lowR += this.highpass * (right - this.lowR);
    const sendL = (left - this.lowL) * HALL_SCALE;
    const sendR = (right - this.lowR) * HALL_SCALE;
    const tap = this.taps;
    if ((this.frame++ & (MODULATION_BLOCK - 1)) === 0) {
      for (const line of this.lines) line.updateModulation();
    }
    for (let i = 0; i < 8; i++) tap[i] = this.lines[i].read();
    this.left = HALL_SCALE * (tap[0] + tap[1] - tap[2] - tap[3] + tap[4] + tap[5] - tap[6] - tap[7]);
    this.right = HALL_SCALE * (tap[0] - tap[1] + tap[2] - tap[3] - tap[4] + tap[5] - tap[6] + tap[7]);

    // In-place Walsh-Hadamard butterflies, normalized once before feedback.
    for (let stride = 1; stride < 8; stride *= 2) {
      for (let block = 0; block < 8; block += stride * 2) {
        for (let i = block; i < block + stride; i++) {
          const a = tap[i];
          const b = tap[i + stride];
          tap[i] = a + b;
          tap[i + stride] = a - b;
        }
      }
    }
    for (let i = 0; i < 8; i++) {
      const line = this.lines[i];
      const input = (i & 1 ? sendR : sendL) * (i & 2 ? -1 : 1);
      line.write(input + HALL_SCALE * line.feedback * tap[i]);
    }
  }
}

export class PolySynth {
  constructor(sampleRate, params = {}) {
    this.params = { ...PAD_DEFAULTS, ...params };
    this.voices = Array.from({ length: 6 }, () => new PadVoice(sampleRate));
    this.chorus = new Chorus(sampleRate);
    this.hall = new HallReverb(sampleRate);
    this.highpass = onePole(150, sampleRate);
    this.stealDecay = decayFactor(0.0025, sampleRate);
    this.lfoIncrement = 0.64 / sampleRate;
    this.serial = this.phase = this.stolenL = this.stolenR = this.lowL = this.lowR = this.outL = this.outR = 0;
    this.level = this.params.level;
  }

  noteOn(note, velocity = 0.74) {
    const midi = noteToMidi(note);
    if (!Number.isFinite(midi) || !Number.isFinite(velocity) || velocity <= 0 || velocity > 1) return;
    let voice = this.voices.find((entry) => entry.stage === 'idle');
    if (!voice) {
      // Prefer release tails, then steal the quietest voice, breaking ties by age.
      const score = (entry) => {
        if (entry.stage === 'release') return entry.envelope * entry.velocity;
        if (entry.envelope === 0) return 3;
        return 1 + entry.envelope * entry.velocity;
      };
      voice = this.voices.reduce((best, entry) => score(entry) < score(best)
        || (score(entry) === score(best) && entry.serial < best.serial) ? entry : best);
      this.stolenL += voice.left;
      this.stolenR += voice.right;
    }
    voice.start(midi, velocity, this.serial++, this.params.preset);
  }

  noteOff(note) {
    const midi = noteToMidi(note);
    for (const voice of this.voices) if (voice.note === midi) voice.release();
  }

  releaseAll() {
    for (const voice of this.voices) voice.release();
  }

  process() {
    const p = this.params;
    const angle = TAU * this.phase;
    const lfo = Math.sin(angle);
    this.phase = wrap(this.phase + this.lfoIncrement);
    let sumL = this.stolenL;
    let sumR = this.stolenR;
    this.stolenL *= this.stealDecay;
    this.stolenR *= this.stealDecay;
    for (const voice of this.voices) {
      voice.process(p, lfo);
      sumL += voice.left;
      sumR += voice.right;
    }
    this.lowL += this.highpass * (sumL - this.lowL);
    this.lowR += this.highpass * (sumR - this.lowR);
    const dryL = 0.64 * (sumL - this.lowL);
    const dryR = 0.64 * (sumR - this.lowR);
    this.chorus.process(dryL, dryR, lfo, Math.cos(angle));
    const left = dryL + p.chorusMix * (0.8 * this.chorus.left - 0.35 * dryL);
    const right = dryR + p.chorusMix * (0.8 * this.chorus.right - 0.35 * dryR);
    this.hall.process(left, right);
    this.level += (p.level - this.level) * (1 - this.stealDecay);
    if (this.pan !== p.pan) {
      this.pan = p.pan;
      const pan = (p.pan + 1) * Math.PI / 4;
      this.panL = Math.cos(pan);
      this.panR = Math.sin(pan);
    }
    this.outL = (left + p.reverbMix * (0.8 * this.hall.left - 0.18 * left)) * this.level * this.panL;
    this.outR = (right + p.reverbMix * (0.8 * this.hall.right - 0.18 * right)) * this.level * this.panR;
  }
}

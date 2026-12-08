import { db, decayFactor, onePole, softClip } from './math.js';
import { MIX_DEFAULTS } from './settings.js';

const TAPS = 12;
const CENTER_OFFSET = 6;
const PHASES = [0.25, 0.5, 0.75].map((phase) => {
  const taps = Array.from({ length: TAPS }, (_, i) => {
    const x = i - (TAPS - 1 - CENTER_OFFSET) - phase;
    const window = 0.42 + 0.5 * Math.cos(Math.PI * x / 6) + 0.08 * Math.cos(2 * Math.PI * x / 6);
    return Math.sin(Math.PI * x) / (Math.PI * x) * window;
  });
  const sum = taps.reduce((a, b) => a + b);
  return taps.map((tap) => tap / sum);
});

export class TruePeakMeter {
  constructor() {
    this.left = new Float64Array(TAPS * 2);
    this.right = new Float64Array(TAPS * 2);
    this.cursor = 0;
    this.peakL = this.peakR = this.max = 0;
  }

  process(left, right) {
    const l = this.left;
    const r = this.right;
    const cursor = this.cursor;
    l[cursor] = l[cursor + TAPS] = left;
    r[cursor] = r[cursor + TAPS] = right;
    const start = cursor + 1;
    this.cursor = start === TAPS ? 0 : start;
    let peakL = Math.abs(l[start + TAPS - 1 - CENTER_OFFSET]);
    let peakR = Math.abs(r[start + TAPS - 1 - CENTER_OFFSET]);
    for (const taps of PHASES) {
      let sumL = 0;
      let sumR = 0;
      for (let i = 0; i < TAPS; i++) {
        sumL += taps[i] * l[start + i];
        sumR += taps[i] * r[start + i];
      }
      peakL = Math.max(peakL, Math.abs(sumL));
      peakR = Math.max(peakR, Math.abs(sumR));
    }
    this.peakL = peakL;
    this.peakR = peakR;
    const peak = Math.max(peakL, peakR);
    this.max = Math.max(this.max, peak);
    return peak;
  }

  finish() {
    for (let i = 0; i < CENTER_OFFSET + 1; i++) this.process(0, 0);
    return db(this.max);
  }
}

export class TruePeakLimiter {
  constructor(sampleRate, ceilingDb = -0.8) {
    this.latencyFrames = Math.ceil(sampleRate * 0.003) + CENTER_OFFSET;
    this.ceiling = 10 ** ((ceilingDb - 0.08) / 20);
    this.release = decayFactor(0.064, sampleRate);
    this.meter = new TruePeakMeter();
    this.left = new Float64Array(this.latencyFrames + 1);
    this.right = new Float64Array(this.left.length);
    this.indices = new Float64Array(this.left.length + 2);
    this.peaks = new Float64Array(this.indices.length);
    this.frame = this.cursor = this.head = this.tail = 0;
    this.attackWindow = new Float64Array(Math.max(1, Math.ceil(sampleRate * 0.001)));
    this.attackWindow.fill(1);
    this.attackIndex = 0;
    this.attackSum = this.attackWindow.length;
    this.outL = this.outR = 0;
    this.gain = 1;
  }

  process(left, right) {
    const capacity = this.peaks.length;
    const peak = this.meter.process(left, right);
    const outputFrame = this.frame - this.latencyFrames;
    while (this.head !== this.tail && this.indices[this.head] < outputFrame - 1) {
      this.head = (this.head + 1) % capacity;
    }
    while (this.head !== this.tail) {
      const previous = (this.tail + capacity - 1) % capacity;
      if (this.peaks[previous] > peak) break;
      this.tail = previous;
    }
    this.indices[this.tail] = this.frame - CENTER_OFFSET;
    this.peaks[this.tail] = peak;
    this.tail = (this.tail + 1) % capacity;
    const limit = Math.min(1, this.ceiling / this.peaks[this.head]);
    // Every window used by this attack ramp still contains the output frame.
    this.attackSum += limit - this.attackWindow[this.attackIndex];
    this.attackWindow[this.attackIndex] = limit;
    this.attackIndex = (this.attackIndex + 1) % this.attackWindow.length;
    const target = this.attackSum / this.attackWindow.length;
    this.gain = target < this.gain ? target : target + (this.gain - target) * this.release;
    this.left[this.cursor] = left;
    this.right[this.cursor] = right;
    this.cursor = (this.cursor + 1) % this.left.length;
    this.outL = this.left[this.cursor] * this.gain;
    this.outR = this.right[this.cursor] * this.gain;
    this.frame++;
  }
}

class SideHighpass {
  constructor(rate, hz, q) {
    const angle = 2 * Math.PI * hz / rate;
    const cosine = Math.cos(angle);
    const a0 = 1 + Math.sin(angle) / (2 * q);
    this.b = (1 + cosine) / (2 * a0);
    this.a1 = -2 * cosine / a0;
    this.a2 = (2 - a0) / a0;
    this.z1 = this.z2 = 0;
  }

  process(input) {
    const output = this.b * input + this.z1;
    this.z1 = this.z2 - 2 * this.b * input - this.a1 * output;
    this.z2 = this.b * input - this.a2 * output;
    return output;
  }
}

const GLUE_THRESHOLD_DB = -10;
const GLUE_HALF_KNEE_DB = 3;
const GLUE_KNEE_POWER = 10 ** ((GLUE_THRESHOLD_DB - GLUE_HALF_KNEE_DB) / 10);
const GLUE_MAKEUP = 10 ** (1.25 / 20);

export class MasterBus {
  constructor(sampleRate, { width = MIX_DEFAULTS.width, glue = MIX_DEFAULTS.glue } = {}) {
    this.dc = onePole(22, sampleRate);
    this.lowL = this.lowR = 0;
    // Fourth-order Butterworth: preserve upper Side content while steeply rejecting the sub.
    this.sideHighpass1 = new SideHighpass(sampleRate, 135, 0.541196100146197);
    this.sideHighpass2 = new SideHighpass(sampleRate, 135, 1.306562964876377);
    this.attack = decayFactor(0.010, sampleRate);
    this.release = decayFactor(0.085, sampleRate);
    this.detector = 0;
    this.setParams({ width, glue });
    this.limiter = new TruePeakLimiter(sampleRate);
  }

  setParams({ width = this.width, glue = this.glue }) {
    this.width = width;
    this.glue = glue;
  }

  process(left, right) {
    this.lowL += this.dc * (left - this.lowL);
    this.lowR += this.dc * (right - this.lowR);
    left -= this.lowL;
    right -= this.lowR;
    const mid = (left + right) * 0.5;
    const side = this.sideHighpass2.process(this.sideHighpass1.process((left - right) * 0.5)) * this.width;
    left = mid + side;
    right = mid - side;

    const l2 = left * left;
    const r2 = right * right;
    const power = 0.35 * (l2 + r2) + 0.3 * Math.max(l2, r2);
    const speed = power > this.detector ? this.attack : this.release;
    this.detector = power + (this.detector - power) * speed;
    let gain = 1;
    if (this.glue > 0) {
      let gainReduction = 0;
      if (this.detector > GLUE_KNEE_POWER) {
        const aboveThreshold = 10 * Math.log10(this.detector) - GLUE_THRESHOLD_DB;
        const knee = (aboveThreshold + GLUE_HALF_KNEE_DB) ** 2 / (4 * GLUE_HALF_KNEE_DB);
        gainReduction = (2 / 3) * (aboveThreshold < GLUE_HALF_KNEE_DB ? knee : aboveThreshold);
      }
      gain += this.glue * (GLUE_MAKEUP * 10 ** (-gainReduction / 20) - 1);
    }
    this.limiter.process(softClip(left * gain * 1.64) * 1.12, softClip(right * gain * 1.64) * 1.12);
  }
}

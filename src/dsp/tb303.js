import { clamp, decayFactor, diodeClip, midiToHz, noteToMidi, onePole, polyBlep, softClip, TAU } from './math.js';
import { SYNTH_DEFAULTS } from './settings.js';

const SAT_HEADROOM = 1.95;

// A diode-loaded ladder couples each capacitor to the one above it.
// Solve the trapezoidal stage equations backwards, then close the nonlinear feedback loop.
export class DiodeLadderFilter {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.states = new Float64Array(4);
    this.voltages = new Float64Array(4);
    this.setCutoff(SYNTH_DEFAULTS.cutoff);
  }

  setCutoff(cutoff) {
    if (cutoff === this.cutoff) return;
    this.cutoff = cutoff;
    this.g = Math.tan(Math.PI * Math.min(cutoff * 1.47, this.sampleRate * 0.24) / this.sampleRate);
  }

  process(input, resonance, extended = true) {
    const s = this.states;
    const v = this.voltages;
    const g1 = this.g * 1.9 * diodeConductance(v[0] - v[1]);
    const g2 = this.g * diodeConductance(v[0] - v[1]);
    const g3 = this.g * diodeConductance(v[1] - v[2]);
    const g4 = this.g * diodeConductance(v[2] - v[3]);
    const denominator4 = 1 + g4;
    const a4 = s[3] / denominator4;
    const b4 = g4 / denominator4;
    const denominator3 = 1 + g3 * (1.5 - 0.5 * b4);
    const a3 = (s[2] + 0.5 * g3 * a4) / denominator3;
    const b3 = g3 / denominator3;
    const denominator2 = 1 + g2 * (1.5 - 0.5 * b3);
    const a2 = (s[1] + 0.5 * g2 * a3) / denominator2;
    const b2 = g2 / denominator2;
    const denominator1 = 1 + g1 * (1.5 - 0.5 * b2);
    const a1 = (s[0] + 0.5 * g1 * a2) / denominator1;
    const b1 = g1 / denominator1;
    const slope = b4 * b3 * b2 * b1;
    const offset = a4 + b4 * (a3 + b3 * (a2 + b2 * a1));
    let feedback = 12.6 * resonance * resonance;
    // Keep the driven resonant peak intact below the final rise to oscillation.
    if (extended && resonance > 0.72) feedback += 8.5 * ((resonance - 0.72) / 0.28) ** 5;
    const drive = input * (1 + feedback * (extended ? 0.38 : 0.47)) - feedback * offset;
    const loop = feedback * slope;
    let x;
    if (extended) {
      x = SAT_HEADROOM * softClip(drive / SAT_HEADROOM);
      for (let i = 0; i < 2; i++) {
        const normalized = (drive - loop * x) / SAT_HEADROOM;
        const saturated = SAT_HEADROOM * softClip(normalized);
        const square = Math.min(normalized * normalized, 9);
        // The headroom multiplier cancels in the derivative of softClip(u / H).
        const derivative = ((9 - square) / (9 + 3 * square)) ** 2;
        x -= (x - saturated) / (1 + loop * derivative);
      }
    } else {
      x = softClip(drive);
      for (let i = 0; i < 2; i++) {
        const feedbackVoltage = drive - loop * x;
        const saturated = softClip(feedbackVoltage);
        x -= (x - saturated) / (1 + loop * (1 - saturated * saturated));
      }
    }
    v[0] = a1 + b1 * x;
    v[1] = a2 + b2 * v[0];
    v[2] = a3 + b3 * v[1];
    v[3] = a4 + b4 * v[2];
    for (let i = 0; i < 4; i++) s[i] = 2 * v[i] - s[i];
    return v[3];
  }
}

function diodeConductance(voltage) {
  const square = voltage * voltage * 1.8;
  return (27 + square) / (27 + 9 * square);
}

class PedalDrive {
  constructor(sampleRate, mode) {
    this.fuzz = mode === 'fuzz';
    this.sampleRate = sampleRate;
    const rate = sampleRate * 4;
    this.inputAlpha = onePole(this.fuzz ? 52 : 42, rate);
    this.preAlpha = onePole(this.fuzz ? 950 : 650, rate);
    this.couplingAlpha = onePole(165, rate);
    this.bodyAlpha = onePole(130, rate);
    this.presenceLowAlpha = onePole(this.fuzz ? 1200 : 850, rate);
    this.presenceHighAlpha = onePole(this.fuzz ? 4200 : 2300, rate);
    this.dcAlpha = onePole(this.fuzz ? 35 : 32, rate);
    this.biasRelease = decayFactor(0.006, rate);
    this.previousInput = this.previousWet = this.inputLow = this.preLow = this.couplingLow = this.fastEnv = 0;
    this.body = this.presenceLow = this.presenceHigh = this.dc = this.s1 = this.s2 = 0;
  }

  setDrive(drive) {
    if (drive === this.drive) return;
    this.drive = drive;
    this.wetMix = clamp(drive / 0.15, 0, 1);
    this.gain = this.fuzz ? 14 + 145 * drive * drive : 3.2 + 38 * drive * drive;
    this.secondGain = 5.5 + 22 * drive;
    this.bias = 0.34 * drive;
    this.octave = 0.52 * drive;
    const cutoff = this.fuzz ? 4800 + 2800 * drive : 3600 + 3600 * drive;
    const damping = this.fuzz ? 0.82 : Math.SQRT2;
    const g = Math.tan(Math.PI * Math.min(cutoff, this.sampleRate * 0.44) / (4 * this.sampleRate));
    this.a1 = 1 / (1 + g * (g + damping));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  process(input, drive) {
    const midpoint = (this.previousInput + input) * 0.5;
    this.previousInput = input;
    this.setDrive(drive);
    const middleWet = this.step(midpoint);
    const endWet = this.step(input);
    // Smooth the 4x return before reducing to the filter's 2x rate.
    const wet = (this.previousWet + 2 * middleWet + endWet) * 0.25;
    this.previousWet = endWet;
    if (drive === 0) return input;
    if (this.wetMix === 1) return wet;
    return input + this.wetMix * (wet - input);
  }

  step(input) {
    this.inputLow += this.inputAlpha * (input - this.inputLow);
    const ac = input - this.inputLow;
    this.preLow += this.preAlpha * (ac - this.preLow);
    const tilted = ac + (this.fuzz ? 2.25 : 0.9) * (ac - this.preLow);
    const boosted = tilted * this.gain;
    let clipped;
    if (this.fuzz) {
      // Stage 1: Extreme bias-shifted octave + wavefold fuzz tear
      this.fastEnv = Math.max(Math.abs(boosted), this.fastEnv * this.biasRelease);
      const biased = boosted + this.bias * Math.min(1.8, this.fastEnv);
      const rail = biased >= 0 ? 0.50 : 0.88;
      const first = 0.86 * clamp(biased, -0.88, 0.50) + 0.14 * rail * softClip(1.9 * biased / rail);
      const folded = first + this.octave * Math.abs(first) + 0.28 * this.drive * Math.sin(first * 3.8);
      this.couplingLow += this.couplingAlpha * (folded - this.couplingLow);
      const coupled = folded - this.couplingLow;
      // Inter-stage resonant 1.2–4.2 kHz screamer focus (matching 2.8 kHz ear-tearing peak) AFTER full-band IMD Stage 1
      this.presenceLow += this.presenceLowAlpha * (coupled - this.presenceLow);
      this.presenceHigh += this.presenceHighAlpha * (coupled - this.presenceHigh);
      const chainsaw = coupled + 2.8 * (this.presenceHigh - this.presenceLow) + 0.18 * (coupled - this.presenceHigh);
      // Stage 2: Razor-blade square/saw wall clipper crushes chainsaw peaks into ear-tearing fuzz
      const second = chainsaw * this.secondGain;
      clipped = 0.94 * clamp(second, -0.88, 0.96) + 0.06 * Math.tanh(second * 2.8);
    } else {
      const rail = boosted >= 0 ? 0.62 : 0.88;
      clipped = rail * softClip(1.5 * boosted / rail);
      clipped = this.blockDc(clipped);
      this.presenceLow += this.presenceLowAlpha * (clipped - this.presenceLow);
      this.presenceHigh += this.presenceHighAlpha * (clipped - this.presenceHigh);
      clipped += 0.18 * (this.presenceHigh - this.presenceLow);
    }

    const v = clipped - this.s2;
    const band = this.a1 * this.s1 + this.a2 * v;
    const low = this.s2 + this.a2 * this.s1 + this.a3 * v;
    this.s1 = 2 * band - this.s1;
    this.s2 = 2 * low - this.s2;
    if (this.fuzz) {
      const raw = this.blockDc(low);
      // Final direct-in razor hard-limiter: zero sub mud, scorching 1.5–7 kHz scream wall
      return 0.76 * (0.88 * clamp(raw * 1.32, -0.94, 0.94) + 0.12 * Math.tanh(raw * 1.6));
    }
    return 0.79 * low;
  }

  blockDc(input) {
    this.dc += this.dcAlpha * (input - this.dc);
    return input - this.dc;
  }
}

class PingPongDelay {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.left = new Float32Array(Math.ceil(sampleRate * 4) + 2);
    this.right = new Float32Array(this.left.length);
    this.cursor = 0;
    this.lowL = this.lowR = this.dcL = this.dcR = 0;
    this.outL = this.outR = 0;
    this.lowpass = onePole(3500, sampleRate);
    this.highpass = onePole(150, sampleRate);
  }

  process(input, samples, feedback) {
    const size = this.left.length;
    const read = (this.cursor + size - samples) % size;
    const index = Math.floor(read);
    const next = (index + 1) % size;
    const fraction = read - index;
    this.outL = this.left[index] + fraction * (this.left[next] - this.left[index]);
    this.outR = this.right[index] + fraction * (this.right[next] - this.right[index]);
    this.lowL += this.lowpass * (this.outL - this.lowL);
    this.lowR += this.lowpass * (this.outR - this.lowR);
    this.dcL += this.highpass * (this.lowL - this.dcL);
    this.dcR += this.highpass * (this.lowR - this.dcR);
    this.left[this.cursor] = input + (this.lowR - this.dcR) * feedback;
    this.right[this.cursor] = (this.lowL - this.dcL) * feedback;
    this.cursor = (this.cursor + 1) % size;
  }
}

export class TB303Voice {
  constructor(sampleRate, params = {}) {
    this.sampleRate = sampleRate;
    this.params = { ...SYNTH_DEFAULTS, ...params };
    this.filter = new DiodeLadderFilter(sampleRate * 2);
    this.delay = new PingPongDelay(sampleRate);
    this.phase = 0;
    this.pitch = this.targetPitch = 36;
    this.frequency = midiToHz(this.pitch);
    this.envelope = this.vca = this.accentCharge = this.vcaTarget = 0;
    this.envelopeAttacking = this.gate = this.accented = false;
    this.pitchSlew = onePole(1 / (2 * Math.PI * 0.060), sampleRate);
    this.filterAttack = decayFactor(0.001, sampleRate);
    this.filterAccentDecay = decayFactor(0.20, sampleRate);
    this.ampAttack = decayFactor(0.0013, sampleRate);
    this.ampRelease = decayFactor(0.012, sampleRate);
    this.ratchetRelease = decayFactor(0.0032, sampleRate);
    this.chargeAttack = decayFactor(0.075, sampleRate);
    this.chargeRelease = decayFactor(0.32, sampleRate);
    this.preAlpha = onePole(680, sampleRate);
    this.cabAlpha = onePole(4900, sampleRate);
    this.preLow = this.cab = 0;
    this.pedals = {
      overdrive: new PedalDrive(sampleRate, 'overdrive'),
      fuzz: new PedalDrive(sampleRate, 'fuzz'),
    };
    this.lfoPhase = 0;
    this.outL = this.outR = 0;
  }

  noteOn(note, { accent = false, legato = false, retrigger = false } = {}) {
    const pitch = noteToMidi(note);
    if (!Number.isFinite(pitch)) return;
    this.targetPitch = pitch;
    if (!(legato && this.gate)) {
      this.pitch = pitch;
      this.frequency = midiToHz(pitch);
    }
    if (!(legato && this.gate) || retrigger) {
      this.envelope = 0;
      this.envelopeAttacking = true;
    }
    this.accented = accent;
    this.ratcheting = retrigger;
    this.gate = true;
  }

  noteOff() {
    this.gate = false;
    this.accented = false;
  }

  oscillator(increment, waveform) {
    const saw = 2 * this.phase - 1 - polyBlep(this.phase, increment);
    this.phase += increment;
    if (this.phase >= 1) this.phase -= 1;
    return waveform === 'square' ? softClip((saw - 0.15) * 5.4) * 0.84 + saw * 0.16 + 0.12 : saw;
  }

  process(bpm = 134) {
    const p = this.params;
    if (this.pitch !== this.targetPitch) {
      this.pitch += (this.targetPitch - this.pitch) * this.pitchSlew;
      if (Math.abs(this.targetPitch - this.pitch) < 0.0001) this.pitch = this.targetPitch;
      this.frequency = midiToHz(this.pitch);
    }
    if (this.envelopeAttacking) {
      this.envelope = 1 + (this.envelope - 1) * this.filterAttack;
      if (this.envelope >= 0.95) this.envelopeAttacking = false;
    } else {
      if (this.decayTime !== p.decay) {
        this.decayTime = p.decay;
        this.filterDecay = decayFactor(p.decay, this.sampleRate);
      }
      this.envelope *= this.accented ? this.filterAccentDecay : this.filterDecay;
    }
    const chargeTarget = this.accented ? 1 : 0;
    const chargeDecay = this.accented ? this.chargeAttack : this.chargeRelease;
    this.accentCharge = chargeTarget + (this.accentCharge - chargeTarget) * chargeDecay;
    this.vcaTarget = this.gate ? (this.accented ? 1 + p.accent * (0.62 + 0.26 * this.accentCharge) : 1) : 0;
    const vcaRate = this.gate ? this.ampAttack : this.ratcheting ? this.ratchetRelease : this.ampRelease;
    this.vca = this.vcaTarget + (this.vca - this.vcaTarget) * vcaRate;
    let sweepOctaves = this.envelope * p.envMod * 4.25 + p.accent * this.accentCharge * (0.4 + this.envelope * 2.1);
    let resonance = p.resonance;
    let vca = this.vca;
    if (p.lfoDepth > 0) {
      const wobble = Math.sin(TAU * this.lfoPhase) * p.lfoDepth;
      this.lfoPhase += p.lfoRate / this.sampleRate;
      this.lfoPhase -= Math.floor(this.lfoPhase);
      sweepOctaves += 2.2 * wobble;
      resonance = clamp(resonance + 0.14 * wobble, 0, 1);
      vca *= 1 + 0.14 * wobble;
    }
    const extended = p.driveMode !== 'classic' || p.lfoDepth > 0;
    const ceiling = extended ? Math.min(15500, this.sampleRate * 0.43) : 12000;
    const cutoff = clamp(p.cutoff * 2 ** sweepOctaves, 20, ceiling);
    this.filter.setCutoff(cutoff);
    const increment = Math.min(0.24, this.frequency / (2 * this.sampleRate));
    const first = this.filter.process(this.oscillator(increment, p.waveform) * 0.79, resonance, extended);
    const second = this.filter.process(this.oscillator(increment, p.waveform) * 0.79, resonance, extended);
    let mono;
    if (p.driveMode === 'classic') {
      const dry = (first + second) * 0.5 * vca;
      this.preLow += this.preAlpha * (dry - this.preLow);
      const distorted = diodeClip((dry + (dry - this.preLow) * 0.74) * (1 + 4 * p.drive));
      this.cab += this.cabAlpha * (distorted - this.cab);
      mono = (dry + (this.cab * 0.75 - dry) * p.drive) * p.level;
    } else {
      const pedal = this.pedals[p.driveMode];
      mono = (pedal.process(first * vca, p.drive) + pedal.process(second * vca, p.drive)) * 0.5 * p.level;
    }
    const delaySamples = clamp(this.sampleRate * 15 * p.delayTimeSteps / bpm, 1, this.delay.left.length - 1);
    this.delay.process(mono, delaySamples, p.delayFeedback);
    if (this.pan !== p.pan) {
      this.pan = p.pan;
      const angle = (p.pan + 1) * Math.PI / 4;
      this.panL = Math.cos(angle);
      this.panR = Math.sin(angle);
    }
    this.outL = mono * this.panL * (1 - p.delayMix * 0.45) + this.delay.outL * p.delayMix;
    this.outR = mono * this.panR * (1 - p.delayMix * 0.45) + this.delay.outR * p.delayMix;
    return mono;
  }
}

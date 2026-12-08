import { decayFactor, diodeClip, onePole, seededNoise, softClip, TAU } from './math.js';
import { DRUMS, DRUM_DEFAULTS, DRUM_KITS, DRUM_KIT_DEFAULT, DRUM_REVERB_DEFAULT } from './settings.js';
import { getDrumSampleKit } from './tr909-samples.js';

class Bandpass {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.z1 = this.z2 = 0;
  }

  configure(hz, q) {
    const angle = TAU * Math.min(hz, this.sampleRate * 0.43) / this.sampleRate;
    const alpha = Math.sin(angle) / (2 * q);
    this.b = alpha / (1 + alpha);
    this.a1 = -2 * Math.cos(angle) / (1 + alpha);
    this.a2 = (1 - alpha) / (1 + alpha);
    this.z1 = this.z2 = 0;
  }

  process(input) {
    const out = this.b * input + this.z1;
    this.z1 = this.z2 - this.a1 * out;
    this.z2 = -this.b * input - this.a2 * out;
    return out;
  }
}

const HAT_FREQUENCIES = [205, 304, 369, 522, 540, 800];

class DrumVoice {
  constructor(id, sampleRate, params, seed) {
    this.id = id;
    this.rate = sampleRate;
    this.params = { ...DRUM_DEFAULTS[id], ...params };
    this.noise = seededNoise(seed);
    this.band = new Bandpass(sampleRate);
    this.band2 = new Bandpass(sampleRate);
    this.hatPhases = HAT_FREQUENCIES.map((_, index) => index / 7);
    this.hatIncrements = new Float64Array(6);
    this.age = this.phase = this.phase2 = this.low = 0;
    this.active = this.choked = false;
    this.chokeFactor = decayFactor(0.0017, sampleRate);
  }

  trigger(velocity) {
    const { decay, tone, tune } = this.params;
    const pitch = 2 ** (tune / 12);
    this.sampleData = this.sample?.data;
    if (this.sampleData) {
      this.triggerSample(velocity, pitch, decay, tone);
      return;
    }
    this.pitch = pitch;
    this.active = true;
    this.choked = false;
    this.velocity = velocity;
    this.age = this.phase = this.phase2 = this.low = 0;
    this.chokeGain = this.body = this.transient = this.sweep = 1;
    this.bodyDecay = decayFactor(decay * 0.39, this.rate);
    this.transientDecay = decayFactor(this.id === 'bd' ? 0.0025 : 0.013, this.rate);
    this.sweepDecay = decayFactor(0.016, this.rate);
    this.clickAlpha = onePole(2200 + tone * 3400, this.rate);
    switch (this.id) {
      case 'sd':
        this.band.configure((1350 + tone * 1800) * pitch, 0.78);
        break;
      case 'ch':
      case 'oh':
        this.band.configure((5700 + tone * 3200) * pitch, 0.66);
        this.clickAlpha = onePole(3200 + tone * 2800, this.rate);
        for (let i = 0; i < 6; i++) this.hatIncrements[i] = HAT_FREQUENCIES[i] * pitch / this.rate;
        break;
      case 'cp':
        this.band.configure((930 + tone * 720) * pitch, 1.15);
        this.band2.configure((1460 + tone * 1250) * pitch, 0.65);
        break;
      case 'rs':
        this.band.configure(460 * pitch, 2.8 + tone * 1.4);
        this.band2.configure(1680 * pitch, 5 + tone * 2);
        this.bodyDecay = decayFactor(decay * 0.24, this.rate);
        this.rimBurst = Math.ceil(this.rate * 0.0012);
        break;
    }
  }

  triggerSample(velocity, pitch, decay, tone) {
    this.pos = this.age = this.low = 0;
    this.active = true;
    this.choked = false;
    this.velocity = velocity;
    this.chokeGain = this.body = this.transient = 1;
    this.inc = (this.sample.rate / this.rate) * pitch;
    this.attackFrames = Math.round(0.014 * this.rate);
    const naturalTime = (this.sampleData.length - 1) / (this.inc * this.rate);
    const fullDecay = Math.min(naturalTime, DRUM_DEFAULTS[this.id].decay * 1.45);
    // Add damping relative to the recorded tail, with unity gain on its transient.
    const extraDamping = Math.max(0, 1 / (decay - 0.014) - 1 / Math.max(0.001, fullDecay - 0.014));
    this.bodyDecay = Math.exp(-6.908 * extraDamping / this.rate);
    this.transientDecay = decayFactor(0.008, this.rate);
    this.toneAlpha = onePole(tone < 0.5 ? 1200 * 12 ** (tone * 2) : 2800, this.rate);
    this.toneMix = tone < 0.5 ? 2 * tone - 1
      : (10 ** (4.5 * (2 * tone - 1) / 20) - 1) * (2 - this.toneAlpha) / (2 * (1 - this.toneAlpha));
  }

  processSample() {
    const data = this.sampleData;
    const index = Math.floor(this.pos);
    const sample = data[index] + (this.pos - index) * (data[index + 1] - data[index]);
    this.pos += this.inc;
    this.low += this.toneAlpha * (sample - this.low);
    const { snappy, level, mute } = this.params;
    const value = (sample + this.toneMix * (sample - this.low)) * (1 + snappy * 0.35 * this.transient);
    this.transient *= this.transientDecay;
    if (this.age++ >= this.attackFrames) this.body *= this.bodyDecay;
    if (this.choked) this.chokeGain *= this.chokeFactor;
    if (this.pos >= data.length - 1 || this.body < 0.00007 || this.chokeGain < 0.0003) this.active = false;
    return mute ? 0 : value * (this.velocity * 0.78 + this.velocity ** 2 * 0.22) * level * this.body * this.chokeGain;
  }

  kick(tone) {
    const hz = (48 + 132 * this.sweep) * this.pitch;
    this.phase += hz / this.rate;
    this.phase -= Math.floor(this.phase);
    this.sweep *= this.sweepDecay;
    const sine = Math.sin(TAU * this.phase);
    const triangle = 1 - 4 * Math.abs(((this.phase + 0.25) % 1) - 0.5);
    const noise = this.noise() * 0.77 + sine * 0.23;
    this.low += this.clickAlpha * (noise - this.low);
    return softClip((sine * 0.92 + triangle * 0.08) * this.body * 1.44) + (noise - this.low) * this.transient * (0.12 + tone * 0.35);
  }

  snare(tone, snappy) {
    this.phase += TAU * 185 * this.pitch / this.rate;
    this.phase2 += TAU * 330 * this.pitch / this.rate;
    const shell = (Math.sin(this.phase) * 0.65 + Math.sin(this.phase2) * 0.35) * (0.41 + tone * 0.19);
    const noise = this.noise();
    this.low += this.clickAlpha * (noise - this.low);
    const wires = this.band.process(noise) * 1.22 + (noise - this.low) * 0.36;
    return shell * this.body ** 1.8 + wires * (0.16 + snappy * 0.94) * (this.body * 0.69 + this.transient * 0.31);
  }

  hat(snappy) {
    let metal = 0;
    for (let i = 0; i < 6; i++) {
      const phase = this.hatPhases[i] + this.hatIncrements[i];
      this.hatPhases[i] = phase - Math.floor(phase);
      metal += this.hatPhases[i] < 0.5 ? 1 : -1;
    }
    metal = softClip(metal * 0.5) + this.noise() * (0.08 + snappy * 0.18);
    this.low += this.clickAlpha * (metal - this.low);
    return this.band.process(metal - this.low) * this.body * 2.2;
  }

  clap(snappy) {
    const time = this.age / this.rate;
    const burst = time < 0.030 ? Math.exp(-((time % 0.010) / 0.0024)) : 0;
    const tail = time > 0.023 ? Math.min(1, (time - 0.023) * 290) * this.body : 0;
    return this.band.process(this.noise() * burst) * (0.92 + snappy * 0.64) + this.band2.process(this.noise()) * tail * 0.89;
  }

  rim(tone) {
    const impulse = this.age === 0 ? 1 : 0;
    const click = this.age < this.rimBurst ? this.noise() * this.transient * (0.08 + tone * 0.13) : 0;
    return (this.band.process(impulse) * 2 + this.band2.process(impulse) * 3.6) * this.body + click;
  }

  process() {
    if (!this.active) return 0;
    if (this.sampleData) return this.processSample();
    const { tone, snappy, level, mute } = this.params;
    let value;
    switch (this.id) {
      case 'bd': value = this.kick(tone); break;
      case 'sd': value = this.snare(tone, snappy); break;
      case 'ch':
      case 'oh': value = this.hat(snappy); break;
      case 'cp': value = this.clap(snappy); break;
      case 'rs': value = this.rim(tone); break;
    }
    this.body *= this.bodyDecay;
    this.transient *= this.transientDecay;
    if (this.choked) this.chokeGain *= this.chokeFactor;
    this.age++;
    if ((this.body < 0.00007 && this.age > this.rate * 0.04) || this.chokeGain < 0.0003) this.active = false;
    return mute ? 0 : value * (this.velocity * 0.78 + this.velocity ** 2 * 0.22) * level * this.chokeGain;
  }
}

const PLATE_SEND = { bd: 0, sd: 1, ch: 0.18, oh: 0.55, cp: 1, rs: 0.75 };

function plateLength(rate, lengthAt44100) {
  let length = Math.max(3, Math.round(rate * lengthAt44100 / 44100) | 1);
  candidates: for (;; length += 2) {
    for (let divisor = 3; divisor * divisor <= length; divisor += 2) {
      if (length % divisor === 0) continue candidates;
    }
    return length;
  }
}

class PlateDelay {
  constructor(rate, lengthAt44100) {
    this.buffer = new Float32Array(plateLength(rate, lengthAt44100));
    this.index = this.low = 0;
    this.feedback = 10 ** (-3 * this.buffer.length / (rate * 0.65));
  }

  write(input) {
    this.buffer[this.index] = input;
    if (++this.index === this.buffer.length) this.index = 0;
  }

  diffuse(input) {
    const output = this.buffer[this.index] - 0.67 * input;
    this.write(input + 0.67 * output);
    return output;
  }

  comb(input, damping) {
    const output = this.buffer[this.index];
    this.low += damping * (output - this.low);
    this.write(input + this.feedback * this.low);
    return output;
  }
}

class DrumPlateReverb {
  constructor(rate) {
    this.highpass = onePole(260, rate);
    this.damping = onePole(Math.min(6800, rate * 0.45), rate);
    this.diffusers = [113, 173].map((length) => new PlateDelay(rate, length));
    this.combsL = [523, 653, 787, 941].map((length) => new PlateDelay(rate, length));
    this.combsR = [557, 691, 839, 991].map((length) => new PlateDelay(rate, length));
    this.low = this.left = this.right = 0;
  }

  process(input) {
    this.low += this.highpass * (input - this.low);
    const diffused = this.diffusers[1].diffuse(this.diffusers[0].diffuse(input - this.low));
    let left = 0;
    let right = 0;
    for (let i = 0; i < 4; i++) {
      const l = this.combsL[i].comb(diffused, this.damping);
      const r = this.combsR[i].comb(diffused, this.damping);
      left += l;
      right += 0.88 * r + (i % 2 === 0 ? -0.16 : 0.16) * l;
    }
    this.left = 0.25 * left;
    this.right = 0.25 * right;
  }
}

export class TR909Kit {
  constructor(sampleRate, { level = 0.88, seed = 309, punch = 0, kit = DRUM_KIT_DEFAULT, reverb = DRUM_REVERB_DEFAULT, ...params } = {}) {
    this.level = level;
    this.punch = punch;
    this.reverb = reverb;
    this.voices = Object.fromEntries(DRUMS.map((id, index) => [
      id, new DrumVoice(id, sampleRate, params[id], (seed + 1 + index) * 0x9e3779b1),
    ]));
    this.voiceList = Object.values(this.voices);
    if (!this.setKit(kit)) throw new RangeError(`Unknown drum kit: ${kit}`);
    this.plate = new DrumPlateReverb(sampleRate);
    this.kickRiseFrames = Math.max(1, Math.round(sampleRate * 0.004));
    this.kickAttack = decayFactor(0.001, sampleRate);
    this.kickRelease = decayFactor(0.14, sampleRate);
    this.kickEnv = this.kickTarget = this.kickRise = 0;
    this.busAttack = decayFactor(0.0038, sampleRate);
    this.busRelease = decayFactor(0.07, sampleRate);
    this.presence = onePole(1700, sampleRate);
    this.busDC = onePole(24, sampleRate);
    this.envelope = this.lowL = this.lowR = this.dcL = this.dcR = 0;
    this.outL = this.outR = 0;
  }

  setKit(kitId) {
    if (!DRUM_KITS.includes(kitId)) return false;
    this.kit = kitId;
    const samples = getDrumSampleKit(kitId);
    // Voices already sounding finish on their original source.
    for (const voice of this.voiceList) voice.sample = samples?.[voice.id];
    return true;
  }

  trigger(id, velocity = 0.78) {
    const voice = this.voices[id];
    if (!Object.hasOwn(this.voices, id) || !Number.isFinite(velocity) || velocity <= 0 || voice.params.mute) return;
    if (id === 'ch' && this.voices.oh.active) this.voices.oh.choked = true;
    const vel = Math.min(1, velocity);
    voice.trigger(vel);
    if (id === 'bd') {
      this.kickTarget = Math.max(vel, this.kickEnv);
      this.kickRise = this.kickRiseFrames;
    }
  }

  process() {
    if (this.kickRise > 0) {
      this.kickEnv = this.kickTarget + (this.kickEnv - this.kickTarget) * this.kickAttack;
      this.kickRise--;
    } else {
      this.kickEnv *= this.kickRelease;
    }
    let left = 0;
    let right = 0;
    let send = 0;
    for (const voice of this.voiceList) {
      const value = voice.process();
      if (voice.id === 'bd' && voice.sampleData) {
        const center = value * Math.SQRT1_2;
        left += center;
        right += center;
        continue;
      }
      if (voice.pan !== voice.params.pan) {
        voice.pan = voice.params.pan;
        const angle = (voice.pan + 1) * Math.PI / 4;
        voice.panL = Math.cos(angle);
        voice.panR = Math.sin(angle);
      }
      left += value * voice.panL;
      right += value * voice.panR;
      send += value * PLATE_SEND[voice.id];
    }
    this.plate.process(send);
    if (this.reverb > 0) {
      left += this.reverb * this.plate.left;
      right += this.reverb * this.plate.right;
    }
    if (this.punch > 0) {
      const peak = Math.max(Math.abs(left), Math.abs(right));
      const speed = peak > this.envelope ? this.busAttack : this.busRelease;
      this.envelope = peak + (this.envelope - peak) * speed;
      const gain = (1 + 1.8 * this.punch) / (1 + 2.9 * this.punch * Math.max(0, this.envelope - 0.16));
      this.lowL += this.presence * (left - this.lowL);
      this.lowR += this.presence * (right - this.lowR);
      const wetL = diodeClip(gain * (left + 0.32 * (left - this.lowL)));
      const wetR = diodeClip(gain * (right + 0.32 * (right - this.lowR)));
      this.dcL += this.busDC * (wetL - this.dcL);
      this.dcR += this.busDC * (wetR - this.dcR);
      left += this.punch * (0.9 * (wetL - this.dcL) - left);
      right += this.punch * (0.9 * (wetR - this.dcR) - right);
    }
    this.outL = left * this.level;
    this.outR = right * this.level;
  }
}

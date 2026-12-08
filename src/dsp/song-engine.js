import { db, onePole } from './math.js';
import { MasterBus } from './master.js';
import { PolySynth } from './polysynth.js';
import { buildTimeline, drumHit, drumOffset, drumRoll, padStep, stepUnits, synthStep } from './sequencing.js';
import {
  automationValue, DRIVE_MODES, DRUMS, DRUM_KITS, DRUM_REVERB_DEFAULT, DRUM_ROLLS, DRUM_VELOCITY, MIX_DEFAULTS, normalizePadStep, normalizeStep, PAD_PRESETS,
  PARAM_RANGES, RATCHET_GATE, sectionProgress, SYNTHS,
} from './settings.js';
import { TB303Voice } from './tb303.js';
import { TR909Kit } from './tr909.js';

const TRIGGER_ORDER = ['bd', 'sd', 'cp', 'rs', 'oh', 'ch'];
const SYNTH_CHOICES = { waveform: ['saw', 'square'], driveMode: DRIVE_MODES };
const PARAM_CHOICES = { 'drums.kit': DRUM_KITS, 'pad.preset': PAD_PRESETS };

export class Acid309SongEngine {
  constructor(sampleRate, { song, loop = true } = {}) {
    if (!Number.isFinite(sampleRate) || sampleRate < 1000) throw new RangeError('A valid DSP sample rate is required.');
    this.sampleRate = sampleRate;
    this.loop = loop;
    this.scope = new Float32Array(128);
    this.overrides = new Map();
    this.playMode = 'song';
    this.channelMutes = { tb303A: false, tb303B: false, pad: false };
    this.loopPatterns = { tb303A: null, tb303B: null, pad: null, drums: null };
    this.loopStep = 0;
    this.resetSignal();
    if (song) this.loadSong(song);
  }

  loadSong(song) {
    this.song = JSON.parse(JSON.stringify(song));
    this.timeline = buildTimeline(this.song);
    this.overrides.clear();
    this.channelMutes = { tb303A: false, tb303B: false, pad: false };
    const first = this.song.arrangement[0] ?? {};
    const firstAcid = Object.keys(this.song.patterns.tb303 ?? {})[0] ?? null;
    const firstPad = Object.keys(this.song.patterns.pad ?? {})[0] ?? null;
    const firstDrum = Object.keys(this.song.patterns.drums ?? {})[0] ?? null;
    this.loopPatterns = {
      tb303A: first.tb303A ?? firstAcid,
      tb303B: first.tb303B ?? null,
      pad: first.pad ?? firstPad,
      drums: first.drums ?? firstDrum,
    };
    this.loopStep = 0;
    this.jumpToBar(1);
  }

  resetSignal() {
    const song = this.song;
    this.voices = SYNTHS.map((key) => new TB303Voice(this.sampleRate, song?.[key]));
    this.drums = new TR909Kit(this.sampleRate, song?.drums);
    this.pad = new PolySynth(this.sampleRate, song?.pad);
    this.mix = { ...MIX_DEFAULTS, ...song?.mix };
    this.master = new MasterBus(this.sampleRate, this.mix);
    this.scope.fill(0);
    this.scopeIndex = 0;
    this.peakL = this.peakR = this.outL = this.outR = 0;
    this.frame = this.nextStepFrame = 0;
    this.slot = null;
    this.ended = false;
    this.noteOffFrames = [Infinity, Infinity];
    this.legato = [false, false];
    this.synthGains = [1, 1];
    this.padActive = false;
    this.padGain = 1;
    this.padFade = onePole(62, this.sampleRate);
    this.subTriggers = [];
    this.subTriggerIndex = 0;
    this.automationLanes = [];
    this.automationTick = 0;
    this.peakRelease = Math.exp(-1 / (this.sampleRate * 0.24));
  }

  get latencyFrames() {
    return this.master.limiter.latencyFrames;
  }

  jumpToBar(bar) {
    if (!Number.isInteger(bar) || bar < 1 || bar > (this.timeline?.totalBars ?? 0)) return false;
    this.resetSignal();
    this.nextIndex = (bar - 1) * 16;
    this.currentBar = bar;
    this.currentStep = 0;
    this.sectionName = this.timeline.slots[this.nextIndex].section.name;
    for (const [path, value] of this.overrides) this.applyParam(path, value);
    return true;
  }

  setBpm(bpm) {
    return this.setParam('bpm', bpm);
  }

  setSwing(swing) {
    return this.setParam('swing', swing);
  }

  setPlayMode(mode, patterns) {
    if (!this.song || (mode !== 'song' && mode !== 'loop')) return false;
    this.playMode = mode;
    if (patterns && typeof patterns === 'object') {
      for (const lane of ['tb303A', 'tb303B', 'pad', 'drums']) {
        if (Object.hasOwn(patterns, lane)) this.setLoopPattern(lane, patterns[lane]);
      }
    }
    if (mode === 'loop') {
      this.loopStep = this.currentStep ?? 0;
      this.automationLanes = [];
    } else {
      this.overrides.clear();
      this.slot = null;
      this.nextIndex = Math.max(0, Math.min((this.timeline?.slots.length ?? 1) - 1, ((this.currentBar ?? 1) - 1) * 16 + (this.currentStep ?? 0)));
    }
    return true;
  }

  setLoopPattern(lane, patternId) {
    if (!this.song || !['tb303A', 'tb303B', 'pad', 'drums'].includes(lane)) return false;
    if (patternId === null) {
      this.loopPatterns[lane] = null;
      return true;
    }
    const bank = lane === 'tb303A' || lane === 'tb303B' ? 'tb303' : lane;
    if (!Object.hasOwn(this.song.patterns[bank] ?? {}, patternId)) return false;
    this.loopPatterns[lane] = patternId;
    return true;
  }

  setParam(path, value) {
    if (!this.song || typeof path !== 'string') return false;
    const range = Object.hasOwn(PARAM_RANGES, path) ? PARAM_RANGES[path] : null;
    const [lane, key] = path.split('.');
    const choices = Object.hasOwn(PARAM_CHOICES, path) ? PARAM_CHOICES[path]
      : SYNTHS.includes(lane) && Object.hasOwn(SYNTH_CHOICES, key) && path === `${lane}.${key}` ? SYNTH_CHOICES[key] : null;
    if (choices ? !choices.includes(value) : !range || !Number.isFinite(value) || value < range[0] || value > range[1]) return false;
    this.overrides.set(path, value);
    this.applyParam(path, value);
    return true;
  }

  applyParam(path, value) {
    const [lane, key, drumKey] = path.split('.');
    if (lane === 'drums') {
      if (key === 'kit') this.drums.setKit(value);
      else if (key === 'level' || key === 'punch' || key === 'reverb') this.drums[key] = value;
      else this.drums.voices[key].params[drumKey] = value;
    } else if (lane === 'mix') {
      this.mix[key] = value;
      if (key !== 'sidechain') this.master.setParams(this.mix);
    } else if (lane === 'pad') this.pad.params[key] = value;
    else if (lane !== 'swing' && lane !== 'bpm') this.voices[lane === 'tb303A' ? 0 : 1].params[key] = value;
  }

  setStep(patternId, stepIndex, input) {
    const pool = this.song?.patterns.tb303;
    const step = normalizeStep(input);
    if (!pool || !Object.hasOwn(pool, patternId) || !validStepIndex(stepIndex) || !step) return false;
    pool[patternId].steps[stepIndex] = step;
    return true;
  }

  setDrumStep(patternId, voice, stepIndex, input) {
    const pool = this.song?.patterns.drums;
    const velocity = typeof input === 'string' ? DRUM_VELOCITY[input] : input;
    if (!pool || !Object.hasOwn(pool, patternId) || !DRUMS.includes(voice) || !validStepIndex(stepIndex)
      || !Number.isFinite(velocity) || velocity < 0 || velocity > 1) return false;
    const pattern = pool[patternId];
    pattern.tracks[voice][stepIndex] = velocity;
    if (Object.hasOwn(DRUM_ROLLS, input)) {
      const rolls = pattern.rolls ??= {};
      (rolls[voice] ??= Array(16).fill(null))[stepIndex] = input;
    } else if (pattern.rolls?.[voice]) {
      pattern.rolls[voice][stepIndex] = null;
      if (!pattern.rolls[voice].some(Boolean)) delete pattern.rolls[voice];
      if (!Object.keys(pattern.rolls).length) delete pattern.rolls;
    }
    return true;
  }

  setPadStep(patternId, stepIndex, input) {
    const pool = this.song?.patterns.pad;
    const step = normalizePadStep(input);
    if (!pool || !Object.hasOwn(pool, patternId) || !validStepIndex(stepIndex) || !step) return false;
    pool[patternId].steps[stepIndex] = step;
    return true;
  }

  setPadMute(mute, sectionIndex) {
    if (!this.song || typeof mute !== 'boolean') return false;
    if (sectionIndex === undefined) {
      for (const section of this.song.arrangement) section.padMute = mute;
    } else {
      if (!Number.isInteger(sectionIndex) || !this.song.arrangement[sectionIndex]) return false;
      this.song.arrangement[sectionIndex].padMute = mute;
    }
    if (this.slot?.section.padMute) this.pad.releaseAll();
    return true;
  }

  setChannelMute(channel, mute) {
    if (!this.song || !['tb303A', 'tb303B', 'pad'].includes(channel) || typeof mute !== 'boolean') return false;
    this.channelMutes[channel] = mute;
    if (channel === 'pad' && mute) this.pad.releaseAll();
    return true;
  }

  setDrumMute(voice, mute, sectionIndex) {
    if (!this.song || !DRUMS.includes(voice) || typeof mute !== 'boolean') return false;
    if (sectionIndex !== undefined) {
      const section = this.song.arrangement[sectionIndex];
      if (!Number.isInteger(sectionIndex) || !section) return false;
      section.drumMute[voice] = mute;
    } else this.song.drums[voice].mute = mute;
    this.updateDrumMutes();
    return true;
  }

  updateDrumMutes() {
    for (const voice of DRUMS) {
      this.drums.voices[voice].params.mute = this.song.drums[voice].mute || Boolean(this.slot?.section.drumMute[voice]);
    }
  }

  updateAutomation(progress) {
    for (const entry of this.automationLanes) {
      if (!this.overrides.has(entry.target)) this.applyParam(entry.target, automationValue(entry, progress));
    }
  }

  triggerAcid(lane, step, start, duration, outgoingSlide, incomingSlide = false) {
    this.voices[lane].noteOn(step.note, { accent: step.accent, legato: incomingSlide, retrigger: step.ratchet > 1 });
    this.legato[lane] = outgoingSlide;
    const gate = step.ratchet > 1 ? RATCHET_GATE : step.gate;
    this.noteOffFrames[lane] = outgoingSlide ? Infinity : Math.round(start + duration * gate);
  }

  advanceStep() {
    let slot;
    let next;
    if (this.playMode === 'loop') {
      const step = this.loopStep;
      const section = {
        name: 'LOOP', bars: 1,
        tb303A: this.loopPatterns.tb303A, tb303B: this.loopPatterns.tb303B,
        pad: this.loopPatterns.pad, drums: this.loopPatterns.drums,
        tb303AMute: false, tb303BMute: false, padMute: false,
        drumMute: {}, automation: [],
      };
      slot = { bar: 1, step, offset: step, totalSteps: 16, progress: step / 15, sectionIndex: 0, section };
      next = { ...slot, step: (step + 1) % 16, offset: (step + 1) % 16 };
      this.loopStep = (step + 1) % 16;
      this.automationLanes = [];
    } else {
      const { slots } = this.timeline;
      const index = this.nextIndex;
      slot = slots[index];
      if (!slot) {
        this.ended = true;
        return;
      }
      next = slots[index + 1] ?? (this.loop ? slots[0] : null);
      const sectionChanged = this.slot?.sectionIndex !== slot.sectionIndex || (index === 0 && this.frame > 0);
      if (sectionChanged) {
        for (const { target } of this.automationLanes) {
          if (this.overrides.has(target)) continue;
          const [lane, key] = target.split('.');
          const fallback = lane === 'mix' ? MIX_DEFAULTS[key] : target === 'drums.reverb' ? DRUM_REVERB_DEFAULT : undefined;
          this.applyParam(target, this.song[lane]?.[key] ?? fallback);
        }
        if (!this.overrides.has('tb303A.driveMode')) this.applyParam('tb303A.driveMode', slot.section.tb303ADriveMode ?? this.song.tb303A.driveMode);
        if (!this.overrides.has('tb303B.driveMode')) this.applyParam('tb303B.driveMode', slot.section.tb303BDriveMode ?? this.song.tb303B.driveMode);
        if (!this.overrides.has('pad.preset')) this.applyParam('pad.preset', slot.section.padPreset ?? this.song.pad.preset);
        if (!this.overrides.has('drums.kit')) this.applyParam('drums.kit', slot.section.drumKit ?? this.song.drums.kit);
        this.automationLanes = slot.section.automation.filter(({ target }) => target !== 'swing');
      }
      this.nextIndex = index + 1 === slots.length && this.loop ? 0 : index + 1;
    }
    this.slot = slot;
    this.currentBar = slot.bar;
    this.currentStep = slot.step;
    this.sectionName = slot.section.name;
    if (this.playMode !== 'loop') this.updateAutomation(slot.progress);
    this.updateDrumMutes();
    this.stepStart = this.nextStepFrame;
    this.stepBpm = this.overrides.get('bpm') ?? this.song.bpm;
    const firstInPair = slot.step % 2 === 0;
    if (firstInPair) this.pairFirstUnits = stepUnits(slot, this.song.swing, this.overrides.get('swing'));
    const units = firstInPair ? this.pairFirstUnits : 2 - this.pairFirstUnits;
    this.stepDuration = units * 15 * this.sampleRate / this.stepBpm;
    this.nextStepFrame += this.stepDuration;
    this.automationTick = this.frame + 16;
    this.subTriggers.length = this.subTriggerIndex = 0;
    for (const [i, lane] of SYNTHS.entries()) {
      const step = synthStep(this.song, slot, lane);
      if (step?.note != null) {
        const count = step.ratchet ?? 1;
        const duration = this.stepDuration / count;
        const slide = step.slide && synthStep(this.song, next, lane)?.note != null;
        this.triggerAcid(i, step, this.stepStart, duration, count === 1 && slide, this.legato[i]);
        for (let hit = 1; hit < count; hit++) {
          const start = this.stepStart + hit * duration;
          this.subTriggers.push({ frame: Math.round(start), lane: i, step, start, duration, slide: hit === count - 1 && slide });
        }
      } else {
        this.legato[i] = false;
        this.noteOffFrames[i] = Infinity;
        this.voices[i].noteOff();
      }
    }
    for (const voice of TRIGGER_ORDER) {
      const velocity = drumHit(this.song, slot, voice);
      this.drums.trigger(voice, velocity);
      const roll = velocity && drumRoll(this.song, slot, voice);
      if (!roll) continue;
      for (const [fraction, extraVelocity, maxSeconds] of roll.extras) {
        const start = this.stepStart + drumOffset(fraction, maxSeconds, this.stepDuration, this.sampleRate);
        this.subTriggers.push({ frame: Math.round(start), voice, velocity: extraVelocity });
      }
    }
    if (this.subTriggers.length > 1) this.subTriggers.sort((a, b) => a.frame - b.frame);
    const chord = padStep(this.song, slot);
    if (!chord?.hold) {
      if (this.padActive) this.pad.releaseAll();
      if (chord?.velocity > 0) {
        this.padActive = true;
        for (const note of chord.notes) this.pad.noteOn(note, chord.velocity);
      }
    }
  }

  processFrame() {
    if (this.song && !this.ended && this.frame >= Math.round(this.nextStepFrame)) this.advanceStep();
    let left = 0;
    let right = 0;
    if (this.slot && !this.ended) {
      if (this.automationLanes.length && this.frame === this.automationTick) {
        const slot = this.slot;
        const position = slot.offset + (this.frame - this.stepStart) / this.stepDuration;
        this.updateAutomation(sectionProgress(position, slot.totalSteps));
        this.automationTick += 16;
      }
      while (this.subTriggerIndex < this.subTriggers.length && this.subTriggers[this.subTriggerIndex].frame <= this.frame) {
        const hit = this.subTriggers[this.subTriggerIndex++];
        if (hit.voice) this.drums.trigger(hit.voice, hit.velocity);
        else this.triggerAcid(hit.lane, hit.step, hit.start, hit.duration, hit.slide);
      }
      this.drums.process();
      const duck = this.mix.sidechain * this.drums.kickEnv;
      const acidDuck = 1 - 0.36 * duck;
      const padDuck = 1 - 0.72 * duck;
      for (let i = 0; i < SYNTHS.length; i++) {
        const voice = this.voices[i];
        if (this.frame >= this.noteOffFrames[i]) {
          voice.noteOff();
          this.noteOffFrames[i] = Infinity;
        }
        voice.process(this.stepBpm);
        const targetGain = (this.channelMutes[SYNTHS[i]] || this.slot.section[`${SYNTHS[i]}Mute`]) ? 0 : 1;
        this.synthGains[i] += (targetGain - this.synthGains[i]) * 0.012;
        const gain = this.synthGains[i] * acidDuck;
        left += voice.outL * gain;
        right += voice.outR * gain;
      }
      left += this.drums.outL;
      right += this.drums.outR;
      if (this.padActive) {
        this.pad.process();
        const gain = (this.channelMutes.pad || this.slot.section.padMute) ? 0 : 1;
        this.padGain += (gain - this.padGain) * this.padFade;
        const padGain = this.padGain * padDuck;
        left += this.pad.outL * padGain;
        right += this.pad.outR * padGain;
      }
      if (!this.loop && this.nextIndex === this.timeline.slots.length) {
        const fade = Math.min(1, (this.nextStepFrame - this.frame) / (this.sampleRate * 0.005));
        left *= fade;
        right *= fade;
      }
    }
    this.master.process(left, right);
    this.outL = this.master.limiter.outL;
    this.outR = this.master.limiter.outR;
    this.peakL = Math.max(Math.abs(this.outL), this.peakL * this.peakRelease);
    this.peakR = Math.max(Math.abs(this.outR), this.peakR * this.peakRelease);
    if (this.frame % 4 === 0) {
      this.scope[this.scopeIndex] = (this.outL + this.outR) * 0.5;
      this.scopeIndex = (this.scopeIndex + 1) % this.scope.length;
    }
    this.frame++;
  }

  renderBlock(left, right, offset = 0, frames = left.length - offset) {
    for (let i = offset; i < offset + frames; i++) {
      this.processFrame();
      left[i] = this.outL;
      if (right) right[i] = this.outR;
      else left[i] = (this.outL + this.outR) * 0.5;
    }
  }

  getTelemetry() {
    const fallbackSlot = this.timeline?.slots?.[this.nextIndex];
    const sec = this.slot?.section ?? fallbackSlot?.section ?? this.song?.arrangement?.[0];
    return {
      currentBar: this.currentBar ?? 1, totalBars: this.timeline?.totalBars ?? 0,
      currentStep: this.currentStep ?? 0, sectionName: this.sectionName ?? '',
      sectionIndex: this.slot?.sectionIndex ?? fallbackSlot?.sectionIndex ?? 0,
      playMode: this.playMode,
      peakL: this.peakL, peakR: this.peakR, peakDb: [db(this.peakL), db(this.peakR)],
      live: {
        tb303A: { ...this.voices[0].params },
        tb303B: { ...this.voices[1].params },
        pad: { ...this.pad.params },
        drums: { kit: this.drums.kit, reverb: this.drums.reverb, punch: this.drums.punch, level: this.drums.level },
        mix: { ...this.mix },
        patterns: sec ? { tb303A: sec.tb303A, tb303B: sec.tb303B, pad: sec.pad, drums: sec.drums } : null,
      },
      oscilloscopeBuffer: Float32Array.from(this.scope, (_, index) => this.scope[(index + this.scopeIndex) % this.scope.length]),
    };
  }
}

const validStepIndex = (index) => Number.isInteger(index) && index >= 0 && index < 16;

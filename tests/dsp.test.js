import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { analyzeRenderedSong } from '../src/analysis/feedback.js';
import { encodeWav, renderSong } from '../src/audio/wav-renderer.js';
import { db, midiToNote, noteToHz, noteToMidi } from '../src/dsp/math.js';
import { MasterBus, TruePeakLimiter, TruePeakMeter } from '../src/dsp/master.js';
import { PolySynth } from '../src/dsp/polysynth.js';
import { SYNTH_DEFAULTS, DRUMS, DRUM_KITS, PAD_PRESETS } from '../src/dsp/settings.js';
import { Acid309SongEngine } from '../src/dsp/song-engine.js';
import { DiodeLadderFilter, TB303Voice } from '../src/dsp/tb303.js';
import { TR909Kit } from '../src/dsp/tr909.js';
import { getPreset, listPresets } from '../src/schema/presets.js';
import { requireSong } from '../src/schema/song-schema.js';

const rms = (samples) => Math.sqrt(samples.reduce((total, x) => total + x * x, 0) / samples.length);
const peak = (samples) => samples.reduce((value, x) => Math.max(value, Math.abs(x)), 0);
const voiceSamples = (voice, frames) => Float32Array.from({ length: frames }, () => voice.process());

function filteredTone(frequency, cutoff, resonance) {
  const filter = new DiodeLadderFilter(96000);
  filter.setCutoff(cutoff);
  const signal = Float64Array.from({ length: 12000 }, (_, i) => filter.process(0.075 * Math.sin(i * frequency * 2 * Math.PI / 96000), resonance));
  return rms(signal.subarray(6000));
}

test('TB-303 ladder attenuates highs, has a resonant peak, and retains low frequencies', () => {
  assert.equal(noteToMidi('Bb1'), 34);
  assert.equal(noteToHz('A4'), 440);
  assert.equal(midiToNote(127), 'G9');
  assert.ok(filteredTone(6000, 420, 0) < filteredTone(6000, 6500, 0) / 100);
  assert.ok(filteredTone(700, 420, 0.9) > filteredTone(700, 420, 0) * 4);
  assert.ok(filteredTone(700, 420, 0.9) > filteredTone(300, 420, 0.9) * 1.4);
  assert.ok(filteredTone(100, 420, 0.9) > filteredTone(100, 420, 0) * 0.5);
});

test('TB-303 extremes stay finite in saw and square at low and high sample rates', () => {
  for (const rate of [8000, 48000, 96000]) {
    const voice = new TB303Voice(rate);
    for (const cutoff of [20, 1000, 12000]) {
      for (const resonance of [0, 0.7, 1]) {
        for (const drive of [0, 0.5, 1]) {
          for (const waveform of ['saw', 'square']) {
            Object.assign(voice.params, {
              cutoff, resonance, drive, waveform, accent: 1, envMod: 1, decay: 0.15,
              delayMix: 1, delayFeedback: 0.85, delayTimeSteps: 1,
            });
            voice.noteOn(waveform === 'saw' ? 0 : 127, { accent: true });
            for (let i = 0; i < 1024; i++) {
              assert.ok(Number.isFinite(voice.process(200)));
              assert.ok(Number.isFinite(voice.outL) && Number.isFinite(voice.outR));
            }
          }
        }
      }
    }
  }
});

test('accent raises amplitude and brightness, charges across hits, and decays after release', () => {
  const params = { cutoff: 160, resonance: 0.58, drive: 0, envMod: 0.48, level: 1, delayMix: 0, accent: 1 };
  const normal = new TB303Voice(44100, params);
  const accent = new TB303Voice(44100, params);
  normal.noteOn('C2');
  accent.noteOn('C2', { accent: true });
  const a = voiceSamples(normal, 2800);
  const b = voiceSamples(accent, 2800);
  const brightness = (x) => rms(x.slice(1).map((value, i) => value - x[i])) / rms(x);
  assert.ok(peak(b) > peak(a) * 1.35);
  assert.ok(brightness(b) > brightness(a) * 1.15);
  const first = accent.accentCharge;
  accent.noteOff();
  voiceSamples(accent, 700);
  assert.ok(accent.accentCharge < first);
  accent.noteOn('C2', { accent: true });
  voiceSamples(accent, 2800);
  assert.ok(accent.accentCharge > first);
});

test('slide has a 60 ms RC pitch transition and leaves the filter envelope running', () => {
  const source = new TB303Voice(48000, { cutoff: 650, drive: 0, delayMix: 0 });
  source.noteOn('C2');
  const before = voiceSamples(source, 6000);
  const envelope = source.envelope;
  source.noteOn('C3', { legato: true });
  assert.equal(source.pitch, 36);
  assert.equal(source.envelope, envelope);
  assert.equal(source.envelopeAttacking, false);
  const next = source.process();
  assert.ok(Math.abs(next - before.at(-1)) < 0.08, 'legato boundary must not create a discontinuity');
  const transition = voiceSamples(source, 2879);
  assert.ok(Math.abs(source.pitch - (36 + 12 * (1 - Math.exp(-1)))) < 0.01);
  assert.ok(transition.every(Number.isFinite));
  assert.ok(source.envelope < envelope);
  source.noteOn('G2');
  assert.ok(source.envelopeAttacking);
  assert.equal(source.pitch, 43);
});

function drumSignal(id, settings = {}, rate = 24000) {
  const kit = new TR909Kit(rate, settings);
  kit.trigger(id, 1);
  return Float32Array.from({ length: 12000 }, () => {
    kit.process();
    return kit.outL + kit.outR;
  });
}

test('six deterministic TR-909 voices are distinct, audible, and finite', () => {
  const signals = DRUMS.map((id) => drumSignal(id));
  for (const signal of signals) {
    assert.ok(signal.every(Number.isFinite));
    assert.ok(peak(signal) > 0.03);
  }
  for (let i = 0; i < signals.length; i++) {
    for (let j = 0; j < i; j++) assert.ok(rms(signals[i].map((value, k) => value - signals[j][k])) > 0.003);
  }
  assert.deepEqual(drumSignal('cp'), signals[DRUMS.indexOf('cp')]);
  assert.deepEqual(drumSignal('cp', { seed: 999 }), signals[DRUMS.indexOf('cp')]);
  assert.equal(peak(drumSignal('sd', { sd: { mute: true } })), 0);
});

test('closed hat chokes open hat and no other drum voice', () => {
  for (const kit of DRUM_KITS) {
    const choked = new TR909Kit(48000, { kit });
    const ringing = new TR909Kit(48000, { kit });
    for (const drums of [choked, ringing]) {
      drums.trigger('oh');
      drums.trigger('sd');
      for (let i = 0; i < 1000; i++) drums.process();
    }
    choked.trigger('ch');
    assert.equal(choked.voices.oh.choked, true);
    assert.equal(choked.voices.sd.choked, false);
    for (let i = 0; i < 1000; i++) {
      choked.process();
      ringing.process();
    }
    assert.equal(choked.voices.oh.active, false);
    assert.equal(ringing.voices.oh.active, true);
    assert.equal(choked.voices.sd.body, ringing.voices.sd.body);
  }
});

test('swing preserves bar time, section automation reaches its endpoint, and transport edits are applied', () => {
  const song = getPreset();
  song.bpm = 120;
  song.swing = 0.6;
  const engine = new Acid309SongEngine(8000, { song, loop: false });
  engine.processFrame();
  assert.equal(engine.nextStepFrame, 1200);
  for (let i = 1; i <= 1200; i++) engine.processFrame();
  assert.equal(engine.currentStep, 1);
  assert.equal(engine.nextStepFrame, 2000);
  assert.equal(engine.setParam('tb303A.cutoff', 999), true);
  assert.equal(engine.setStep('A1', 1, 'F2!'), true);
  assert.equal(engine.setDrumStep('D1', 'ch', 2, 'o'), true);
  assert.equal(engine.setDrumMute('bd', true), true);
  assert.equal(engine.jumpToBar(5), true);
  engine.processFrame();
  assert.equal(engine.getTelemetry().sectionName, 'Build');
  assert.equal(engine.voices[0].params.cutoff, 999);
  assert.equal(engine.drums.voices.bd.params.mute, true);
  assert.equal(engine.setBpm(0), false);
  assert.equal(engine.jumpToBar(0), false);

  const linear = new Acid309SongEngine(8000, { song: {
    ...song, arrangement: [{
      ...song.arrangement[0], bars: 1, automation: [
        { target: 'tb303A.cutoff', from: 100, to: 900, curve: 'linear' },
        { target: 'swing', from: 0.6, to: 0.7, curve: 'step' },
      ],
    }],
    tb303B: SYNTH_DEFAULTS,
  }, loop: false });
  linear.renderBlock(new Float32Array(8001));
  assert.ok(linear.voices[0].params.cutoff > 485 && linear.voices[0].params.cutoff < 550);
  linear.renderBlock(new Float32Array(7400));
  assert.equal(linear.getTelemetry().currentStep, 15);
  assert.equal(linear.voices[0].params.cutoff, 900);
  assert.equal(linear.pairFirstUnits, 1.4);
  assert.equal(linear.nextStepFrame, 16000);
});

test('true-peak interpolation detects intersample peaks and the lookahead limiter controls them', () => {
  const inMeter = new TruePeakMeter();
  const outMeter = new TruePeakMeter();
  const limiter = new TruePeakLimiter(48000);
  let samplePeak = 0;
  for (let i = 0; i < 5000; i++) {
    const amplitude = i < 4860 ? Math.min(i / 96, (4860 - i) / 96, 1.24) : 0;
    const value = amplitude * Math.sin(i * Math.PI / 2 + Math.PI / 4);
    samplePeak = Math.max(samplePeak, Math.abs(value));
    inMeter.process(value, -value);
    limiter.process(value, -value);
    outMeter.process(limiter.outL, limiter.outR);
  }
  assert.ok(inMeter.finish() > db(samplePeak) + 2);
  assert.ok(outMeter.finish() <= -0.8, `limited peak was ${db(outMeter.max)} dBTP`);
});

test('full warehouse song is stereo, unclipped and dynamic, and 24-bit preview matches the full render', () => {
  const song = getPreset();
  const audio = renderSong(song);
  const report = analyzeRenderedSong(song, audio);
  assert.equal(audio.sampleRate, 44100);
  assert.equal(audio.frames, Math.round(32 * 240 / 134 * 44100));
  assert.ok(audio.left.every(Number.isFinite) && audio.right.every(Number.isFinite));
  assert.ok(audio.left.some((left, i) => Math.abs(left - audio.right[i]) > 0.05));
  assert.ok(report.truePeakDb <= -0.1);
  assert.equal(report.clippingSamples, 0);
  assert.ok(report.integratedLufs >= -16 && report.integratedLufs <= -6);
  const sections = Object.fromEntries(report.sectionEnergies.map((section) => [section.name, section.rmsDb]));
  assert.ok(sections['Acid Drop'] - sections.Break > 6);
  assert.ok(sections.Peak - sections.Break > 6);
  assert.ok(sections.Build > sections.Intro);
  const preview = renderSong(song, { startBar: 2, endBar: 2 });
  assert.deepEqual(preview.left, audio.left.slice(preview.startFrame, preview.startFrame + preview.frames));
  assert.deepEqual(preview.right, audio.right.slice(preview.startFrame, preview.startFrame + preview.frames));
  const wav = encodeWav(preview, 24);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(40), preview.frames * 6);
  assert.equal(wav.length, 44 + preview.frames * 6);
});

function harmonicPower(samples, rate, hz) {
  let real = 0;
  let imaginary = 0;
  for (let i = 0; i < samples.length; i++) {
    const phase = 2 * Math.PI * hz * i / rate;
    real += samples[i] * Math.cos(phase);
    imaginary += samples[i] * Math.sin(phase);
  }
  return (real * real + imaginary * imaginary) / samples.length ** 2;
}

const crestDb = (samples) => db(peak(samples) / rms(samples));
const hannWindow = (samples) => samples.map((value, i) => value * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length)));

function held303(rate, driveMode, note, params, seconds = 0.2) {
  const voice = new TB303Voice(rate, { envMod: 0, delayMix: 0, ...params, driveMode });
  voice.noteOn(note);
  return voiceSamples(voice, 2 * rate * seconds).subarray(rate * seconds);
}

test('303 pedal drives add upper harmonics and fuzz raises RMS at the resonance edge', () => {
  for (const rate of [8000, 48000, 96000]) {
    const measure = (driveMode) => {
      const samples = held303(rate, driveMode, 'A2', { cutoff: 330, resonance: 0.95, drive: 0.92 });
      assert.ok(samples.every(Number.isFinite));
      const harmonics = Array.from({ length: 25 }, (_, i) => harmonicPower(samples, rate, (i + 8) * 110));
      return [rms(samples), Math.sqrt(harmonics.reduce((sum, value) => sum + value, 0))];
    };
    const [classicRms, classicHarmonics] = measure('classic');
    const [overdriveRms, overdriveHarmonics] = measure('overdrive');
    const [fuzzRms, fuzzHarmonics] = measure('fuzz');
    assert.ok(overdriveHarmonics > 3 * classicHarmonics && overdriveRms > 0.6 * classicRms);
    assert.ok(fuzzHarmonics > 4 * classicHarmonics && fuzzRms > 1.08 * classicRms);
    assert.ok(fuzzRms < 1.5 * classicRms);
    assert.ok(overdriveHarmonics > 4.5 * classicHarmonics, `${rate} Hz overdrive harmonics: ${overdriveHarmonics / classicHarmonics}x`);
    assert.ok(fuzzHarmonics > 6.5 * classicHarmonics, `${rate} Hz fuzz harmonics: ${fuzzHarmonics / classicHarmonics}x`);
    assert.ok(overdriveRms > 0.9 * classicRms && overdriveRms < 1.35 * classicRms);
    assert.ok(fuzzRms > 1.12 * classicRms && fuzzRms < 1.55 * classicRms);
  }
});

test('303 pedal modes generate intermodulation sidebands from a low note and an independent resonant tone', () => {
  const rate = 48000;
  const fundamental = noteToHz('F2');
  const resonantTone = 1900;
  for (const mode of ['overdrive', 'fuzz']) {
    const bypass = new TB303Voice(rate).pedals[mode];
    bypass.process(0.3, 0.88);
    for (const input of [0, -0.75, 0.25, 0.1]) assert.equal(bypass.process(input, 0), input);

    const render = (low, high) => {
      const pedal = new TB303Voice(rate).pedals[mode];
      const samples = new Float64Array(rate);
      const preRoll = rate * 0.25;
      const input = (time) => low * Math.sin(2 * Math.PI * fundamental * time)
        + high * Math.sin(2 * Math.PI * resonantTone * time);
      for (let i = 0; i < preRoll + samples.length; i++) {
        const a = pedal.process(input(i / rate), 0.88);
        const b = pedal.process(input((i + 0.5) / rate), 0.88);
        if (i >= preRoll) samples[i - preRoll] = (a + b) * 0.5;
      }
      return samples;
    };
    const lowOnly = render(0.15, 0);
    const highOnly = render(0, 0.12);
    // Subtract the solo responses so the measurement isolates interaction products.
    const interaction = hannWindow(render(0.15, 0.12).map((x, i) => x - lowOnly[i] - highOnly[i]));
    for (const sideband of [resonantTone - fundamental, resonantTone + fundamental]) {
      const amplitude = 4 * Math.sqrt(harmonicPower(interaction, rate, sideband));
      assert.ok(amplitude > 0.001, `${mode} sideband at ${sideband} Hz: ${amplitude}`);
    }
  }
});

test('held F2 has resonant harmonic energy and a lower crest factor through fuzz', () => {
  const rate = 48000;
  const fundamental = noteToHz('F2');
  const measure = (mode) => {
    const samples = held303(rate, mode, 'F2', { cutoff: 950, resonance: 0.94, drive: 0.88 }, 0.3);
    const windowed = hannWindow(samples);
    const band = (min, max) => {
      let power = 0;
      for (let harmonic = Math.ceil(min / fundamental); harmonic * fundamental <= max; harmonic++) {
        power += harmonicPower(windowed, rate, harmonic * fundamental);
      }
      return power;
    };
    return { crest: crestDb(samples), mid: band(700, 1350), high: band(1800, 4500) };
  };
  const classic = measure('classic');
  const overdrive = measure('overdrive');
  const fuzz = measure('fuzz');
  assert.ok(overdrive.mid + overdrive.high > classic.mid + classic.high);
  assert.ok(overdrive.high > classic.high);
  assert.ok(fuzz.mid > classic.mid && fuzz.high > classic.high, JSON.stringify({ classic, fuzz }));
  assert.ok(classic.crest - fuzz.crest >= 2.5, `crest reduction: ${classic.crest - fuzz.crest} dB`);
});

test('fully engaged fuzz maintains a low crest factor on a held saw', () => {
  const params = { cutoff: 600, resonance: 0.85, drive: 0.8 };
  for (const rate of [8000, 44100, 48000, 96000]) {
    const crest = crestDb(held303(rate, 'fuzz', 'F2', params));
    const classic = crestDb(held303(rate, 'classic', 'F2', params));
    assert.ok(crest < 4.5, `${rate} Hz fuzz crest factor: ${crest} dB`);
    assert.ok(crest < classic, `${rate} Hz classic crest factor: ${classic} dB`);
  }
});

test('extended 303 ladder sustains oscillation after a short impulse', () => {
  for (const rate of [8000, 48000, 96000]) {
    for (const cutoff of [600, 12000]) {
      const filter = new DiodeLadderFilter(rate);
      filter.setCutoff(cutoff);
      const signal = new Float64Array(24000);
      for (let i = 0; i < signal.length; i++) {
        signal[i] = filter.process(i === 0 ? 0.79 : 0, 0.98, true);
        assert.ok(Math.abs(signal[i]) < 2);
        assert.ok(filter.states.every((value) => Math.abs(value) < 3));
      }
      const ringing = rms(signal.subarray(2000, 4000));
      const tail = signal.subarray(-2000);
      assert.ok(ringing > 0.05 && rms(tail) > 0.8 * ringing, `${rate} Hz, cutoff ${cutoff}: ${ringing} RMS`);
      assert.ok(tail.some((value) => value > 0.05) && tail.some((value) => value < -0.05));
    }
  }
});

test('extended 303 ladder and pedals remain bounded at extreme settings and sample rates', () => {
  for (const rate of [8000, 48000, 96000]) {
    for (const driveMode of ['classic', 'overdrive', 'fuzz']) {
      const voice = new TB303Voice(rate, {
        driveMode, accent: 1, envMod: 1, decay: 0.15,
        delayMix: 1, delayFeedback: 0.85, delayTimeSteps: 1,
      });
      for (const cutoff of [20, 1200, 12000]) {
        for (const resonance of [0, 0.82, 0.85, 1]) {
          for (const waveform of ['saw', 'square']) {
            for (const [drive, lfoDepth] of [[0, 0], [0, 1], [0.5, 1], [1, 1]]) {
              Object.assign(voice.params, { cutoff, resonance, waveform, drive, lfoRate: 32, lfoDepth });
              voice.noteOn(waveform === 'saw' ? 0 : 127, { accent: true });
              for (let i = 0; i < 1024; i++) {
                assert.ok(Math.abs(voice.process(200)) < 3);
                assert.ok(Math.abs(voice.outL) < 6 && Math.abs(voice.outR) < 6);
              }
            }
          }
        }
      }
    }
    const filter = new DiodeLadderFilter(rate * 2);
    filter.setCutoff(12000);
    for (let i = 0; i < 24000; i++) {
      assert.ok(Math.abs(filter.process(i < 2000 ? 0.79 * Math.sin(i) : 0, 1)) < 2);
      assert.ok(filter.states.every((value) => Math.abs(value) < 3));
    }
  }
});

test('303 LFO produces periodic cutoff and brightness changes and depth zero is exact bypass', () => {
  const render = (lfoRate, lfoDepth) => {
    const voice = new TB303Voice(48000, {
      cutoff: 420, resonance: 0.6, envMod: 0, drive: 0, delayMix: 0, lfoRate, lfoDepth,
    });
    voice.noteOn('A2');
    const audio = voiceSamples(voice, 24000);
    return { audio, phase: voice.lfoPhase };
  };
  const steady = render(8, 0).audio;
  assert.deepEqual(steady, render(32, 0).audio);
  const brightness = (samples, center) => {
    const region = samples.slice(center - 400, center + 400);
    return rms(region.slice(1).map((sample, i) => sample - region[i])) / rms(region);
  };
  const moving = render(8, 0.67).audio;
  assert.ok(brightness(steady, 13500) / brightness(steady, 16500) < 1.15);
  assert.ok(brightness(moving, 13500) / brightness(moving, 16500) > 2.4);
  assert.ok(brightness(moving, 19500) / brightness(moving, 22500) > 2.4);
  assert.ok(Math.abs(render(4.5, 0.67).phase - 0.25) < 1e-9);
});

function oneBarSong(patterns, lanes, params = {}) {
  return requireSong({
    version: 'acid309.song.v1', title: 'v2 timing', bpm: 120, ...params,
    patterns: { tb303: {}, drums: {}, ...patterns },
    arrangement: [{ name: 'Test', bars: 1, ...lanes }],
  });
}

test('acid ratchets retrigger at sample boundaries with audible gaps and final-only outgoing glide', () => {
  const song = oneBarSong({ tb303: { A: { steps: 'A2!*2 A2!*3 A2!~*4 C3 . . . . . . . . . . . .' } } },
    { tb303A: 'A' }, { tb303A: { cutoff: 600, delayMix: 0 } });
  const engine = new Acid309SongEngine(8000, { song });
  const voice = engine.voices[0];
  const triggers = [];
  const original = voice.noteOn.bind(voice);
  voice.noteOn = (note, options) => {
    triggers.push([engine.frame, note, options.accent, options.legato, options.retrigger]);
    original(note, options);
  };
  const audio = new Float32Array(3300);
  engine.renderBlock(audio);
  assert.deepEqual(triggers.map(([frame]) => frame), [0, 500, 1000, 1333, 1667, 2000, 2250, 2500, 2750, 3000]);
  assert.ok(triggers.slice(0, 9).every(([, note, accent, legato, retrigger]) => note === 'A2' && accent && !legato && retrigger));
  assert.deepEqual(triggers.at(-1), [3000, 'C3', false, true, false]);
  const firstAttacks = [0, 500, 1000, 1333, 1667, 2000, 2250, 2500];
  for (const [i, start] of firstAttacks.entries()) {
    const next = triggers[i + 1][0];
    const length = next - start;
    const latency = engine.latencyFrames;
    const attack = rms(audio.slice(start + latency + 30, start + latency + Math.floor(length * 0.66)));
    const gap = rms(audio.slice(next + latency - 30, next + latency));
    assert.ok(attack > gap * 1.5, 'audio gate gap after trigger at frame ' + start);
  }
});

test('all pad presets produce deterministic stereo and both effects create independent spread', () => {
  const render = (preset, chorusMix, reverbMix) => {
    const pad = new PolySynth(24000, { preset, chorusMix, reverbMix });
    for (const note of ['F3', 'G#3', 'C4', 'D#4', 'F4', 'G#4']) pad.noteOn(note);
    const left = new Float32Array(12000);
    const right = new Float32Array(left.length);
    for (let i = 0; i < left.length; i++) {
      pad.process();
      left[i] = pad.outL;
      right[i] = pad.outR;
    }
    return { left, right, spread: rms(left.map((value, i) => value - right[i])) };
  };
  const results = [];
  for (const preset of PAD_PRESETS) {
    const dry = render(preset, 0, 0);
    assert.ok(dry.spread > 0.02, `${preset} dry spread ${dry.spread}`);
    for (const [chorus, reverb] of [[0.75, 0], [0, 0.65]]) {
      const wet = render(preset, chorus, reverb);
      assert.ok(rms(wet.left.map((sample, i) => sample - dry.left[i] - wet.right[i] + dry.right[i])) > 0.005,
        `${preset} effect spread (${chorus}, ${reverb})`);
    }
    const stereo = render(preset, 0.55, 0.42);
    assert.ok(stereo.left.every(Number.isFinite) && stereo.right.every(Number.isFinite));
    assert.ok(rms(stereo.left) > 0.035 && stereo.spread > 0.02);
    assert.deepEqual(render(preset, 0.55, 0.42), stereo);
    for (const previous of results) assert.ok(rms(stereo.left.map((value, i) => value - previous[i])) > 0.02);
    results.push(stereo.left);
  }
});

test('pad ties hold a chord, rests release, live mute fades, and stealing stays within six voices', () => {
  const song = oneBarSong({ pad: { P: { steps: 'Fm7@3 - = . . . . . . . . . . . . .' } } }, { pad: 'P' },
    { pad: { attack: 0.025, release: 0.12, chorusMix: 0, reverbMix: 0 } });
  const engine = new Acid309SongEngine(8000, { song });
  const left = new Float32Array(5200);
  engine.renderBlock(left, undefined, 0, 2500);
  const held = engine.pad.voices.filter(({ stage }) => stage !== 'idle');
  assert.equal(held.length, 4);
  assert.ok(held.every(({ stage }) => stage === 'decay'));
  engine.renderBlock(left, undefined, 2500, 600);
  assert.ok(held.every(({ stage }) => stage === 'release'));
  engine.renderBlock(left, undefined, 3100);
  assert.ok(rms(left.slice(2000, 2900)) > 0.04);
  assert.ok(rms(left.slice(4900)) < 0.0001);

  assert.ok(engine.setPadStep('P', 0, 'C3+E3+G3+C4+E4+G4'));
  assert.ok(engine.jumpToBar(1));
  engine.renderBlock(new Float32Array(2000));
  assert.ok(engine.pad.voices.every(({ stage }) => stage === 'decay'));
  const before = engine.pad.outL * engine.padGain;
  engine.pad.noteOff('C3');
  engine.pad.noteOn('F4');
  assert.ok(engine.pad.voices.some(({ note }) => note === 65));
  assert.ok(engine.pad.voices.every(({ note }) => note !== 48));
  engine.processFrame();
  assert.ok(Math.abs(engine.pad.outL * engine.padGain - before) < 0.1);
  assert.ok(engine.setPadMute(true, 0));
  engine.processFrame();
  assert.ok(engine.padGain > 0.9 && engine.padGain < 1);
  engine.renderBlock(new Float32Array(160));
  assert.ok(engine.padGain < 0.001);
});

test('909 sub-hits land on swung sample boundaries and bus punch boosts presence with compression', () => {
  const song = oneBarSong({ drums: { D: { tracks: { sd: 'rRgf............' } } } }, { drums: 'D' }, { swing: 0.6 });
  const engine = new Acid309SongEngine(8000, { song });
  const trigger = engine.drums.trigger.bind(engine.drums);
  const hits = [];
  engine.drums.trigger = (voice, velocity) => {
    if (voice === 'sd' && velocity > 0) hits.push([engine.frame, velocity]);
    trigger(voice, velocity);
  };
  engine.renderBlock(new Float32Array(4050));
  assert.deepEqual(hits, [[0, 0.56], [600, 0.84], [1200, 0.65], [1467, 0.82], [1733, 1],
    [2000, 0.24], [3200, 0.46], [3296, 0.9]]);
  const bus = (punch) => {
    const kit = new TR909Kit(24000, { punch });
    for (const voice of ['bd', 'sd', 'ch', 'cp']) kit.trigger(voice, 0.85);
    return Float32Array.from({ length: 6000 }, () => {
      kit.process();
      return kit.outL;
    });
  };
  const dry = bus(0);
  const wet = bus(1);
  assert.deepEqual(bus(undefined), dry);
  assert.ok(wet.every(Number.isFinite));
  assert.ok(rms(wet) > 1.2 * rms(dry));
  assert.ok(peak(wet) / rms(wet) < 0.85 * peak(dry) / rms(dry));
  assert.ok(rms(wet.slice(1).map((x, i) => x - wet[i])) > 1.3 * rms(dry.slice(1).map((x, i) => x - dry[i])));
});

test('both hardware kits play each voice with octave resampling, damping and mute', () => {
  for (const id of DRUMS) {
    const detroit = drumSignal(id, { kit: '909-detroit', reverb: 0 });
    const sp1200 = drumSignal(id, { kit: '909-sp1200', reverb: 0 });
    assert.ok(rms(detroit.map((value, i) => value - sp1200[i])) > 0.003, id);
    for (const [kit, signal] of [['909-detroit', detroit], ['909-sp1200', sp1200]]) {
      assert.ok(signal.every(Number.isFinite) && peak(signal) > 0.03, `${kit} ${id}`);
      assert.equal(peak(drumSignal(id, { kit, reverb: 1, [id]: { mute: true } })), 0, `${kit} ${id} mute`);
      const render = (params, rate = 24000) => drumSignal(id, {
        kit, reverb: 0, [id]: { decay: 2, snappy: 0, tone: 0.5, ...params },
      }, rate);
      const full = render({});
      const tuned = render({ tune: 12 }, 44100);
      assert.deepEqual(tuned.subarray(0, 512), render({}, 44100).subarray(0, 1024).filter((_, i) => i % 2 === 0), `${kit} ${id} tune`);
      const tight = render({ decay: id === 'bd' ? 0.13 : 0.025 });
      assert.deepEqual(tight.subarray(0, 336), full.subarray(0, 336), `${kit} ${id} transient`);
      const start = id === 'bd' ? 3600 : 720;
      assert.ok(rms(tight.subarray(start)) < 0.25 * rms(full.subarray(start)), `${kit} ${id} tail`);
    }
  }
});

test('legacy drum kit retains the pre-upgrade stereo output and seed behavior', () => {
  for (const [seed, hash] of [
    [309, '5b91a0357d2558e91cce3b15f0d331633679634a44a7d4ebf16de5c3fea0b90e'],
    [999, 'd1691cdd17ba5a537686f603b7522292c745fb6d485513f662f8119ec90526de'],
  ]) {
    const drums = new TR909Kit(24000, { kit: 'synth', reverb: 0, seed, punch: 0.38 });
    for (const id of ['bd', 'sd', 'oh', 'cp', 'rs']) drums.trigger(id, 0.81);
    const signal = new Float32Array(24000);
    for (let i = 0; i < 12000; i++) {
      if (i === 850) drums.trigger('ch', 0.68);
      if (i === 3600) {
        drums.trigger('bd', 1);
        drums.trigger('cp', 0.6);
      }
      drums.process();
      signal[2 * i] = drums.outL;
      signal[2 * i + 1] = drums.outR;
    }
    assert.equal(createHash('sha256').update(new Uint8Array(signal.buffer)).digest('hex'), hash);
  }
});

test('hot kit changes preserve a sounding sample and take effect at the next hit', () => {
  const drums = new TR909Kit(44100, { reverb: 0, sd: { tone: 0.78 } });
  const reference = new TR909Kit(44100, { reverb: 0, sd: { tone: 0.78 } });
  drums.trigger('sd');
  reference.trigger('sd');
  for (let i = 0; i < 1024; i++) {
    if (i === 128) {
      assert.equal(drums.setKit('909-sp1200'), true);
      assert.equal(drums.setKit('invalid'), false);
    }
    drums.process();
    reference.process();
    assert.equal(drums.outL, reference.outL);
    assert.equal(drums.outR, reference.outR);
  }
  drums.trigger('sd');
  reference.trigger('sd');
  assert.equal(drums.voices.sd.params.tone, 0.78);
  drums.process();
  reference.process();
  assert.notEqual(drums.outL, reference.outL);
  assert.equal(drums.setKit('synth'), true);
  drums.trigger('sd');
  assert.equal(drums.voices.sd.sampleData, undefined);
});

test('drum tone and snappy shape the sampled transient and mix automation resets at section boundaries', () => {
  const render = (tone, snappy) => drumSignal('sd', { reverb: 0, sd: { tone, snappy } });
  const differenceRms = (signal) => rms(signal.slice(1).map((value, i) => value - signal[i]));
  const flat = render(0.5, 0);
  assert.ok(differenceRms(render(0, 0)) < 0.5 * differenceRms(flat));
  assert.ok(differenceRms(render(1, 0)) > 1.12 * differenceRms(flat));
  const snap = render(0.5, 1);
  assert.ok(rms(snap.subarray(0, 240)) > 1.1 * rms(flat.subarray(0, 240)));
  assert.ok(rms(snap.subarray(1200)) < 1.002 * rms(flat.subarray(1200)));

  const song = oneBarSong({}, { automation: [
    { target: 'mix.sidechain', from: 0.1, to: 0.9 }, { target: 'drums.reverb', from: 0, to: 0.8 },
  ] }, { mix: { sidechain: 0.3 }, drums: { reverb: 0.2 } });
  song.arrangement.push({ ...song.arrangement[0], name: 'Next', automation: [] });
  const engine = new Acid309SongEngine(8000, { song });
  engine.processFrame();
  assert.equal(engine.mix.sidechain, 0.1);
  assert.equal(engine.drums.reverb, 0);
  engine.renderBlock(new Float32Array(15000));
  assert.equal(engine.mix.sidechain, 0.9);
  assert.equal(engine.drums.reverb, 0.8);
  engine.renderBlock(new Float32Array(1000));
  assert.equal(engine.mix.sidechain, 0.3);
  assert.equal(engine.drums.reverb, 0.2);
  assert.equal(engine.setParam('mix.sidechain', 0), true);
  assert.equal(engine.setParam('mix.width', 1.61), false);
  assert.equal(engine.setParam('mix.glue', 0.7), true);
  assert.equal(engine.jumpToBar(1), true);
  engine.processFrame();
  assert.equal(engine.mix.sidechain, 0);
  assert.equal(engine.master.glue, 0.7);
});

test('909 plate has a stereo snare and clap tail with exactly zero kick send', (t) => {
  const rate = 24000;
  const render = (id, reverb) => {
    const drums = new TR909Kit(rate, { reverb, bd: { pan: 1 } });
    drums.trigger(id, 1);
    const left = new Float64Array(rate);
    const right = new Float64Array(rate);
    for (let i = 0; i < rate; i++) {
      drums.process();
      left[i] = drums.outL;
      right[i] = drums.outR;
    }
    return { left, right };
  };
  for (const id of ['sd', 'cp']) {
    const wet = render(id, 0.8);
    const dry = render(id, 0);
    const side = wet.left.map((left, i) => left - dry.left[i] - wet.right[i] + dry.right[i]);
    const tail = rms(side.subarray(rate * 0.44, rate * 0.55));
    assert.ok(tail > 1e-5, `${id} stereo plate tail: ${tail}`);
    t.diagnostic(`${id} plate L−R RMS at 440–550 ms: ${tail}`);
  }
  const kick = render('bd', 1);
  assert.deepEqual(kick.left, kick.right);
  assert.deepEqual(kick, render('bd', 0));
});

test('modulated FDN hall is stereo, finite, and has a 2.5–3.8 s broadband RT60', (t) => {
  for (const rate of [8000, 44100, 48000, 96000]) {
    const pad = new PolySynth(rate, { preset: 'ravePad', attack: 0.004, release: 0.04, chorusMix: 0, reverbMix: 1 });
    pad.noteOn('F4');
    let lateSidePower = 0;
    for (let i = 0; i < 1.4 * rate; i++) {
      if (i === Math.round(rate * 0.07)) pad.releaseAll();
      pad.process();
      assert.ok(Number.isFinite(pad.outL) && Number.isFinite(pad.outR), `${rate} Hz: frame ${i}`);
      if (i >= rate * 1.1) lateSidePower += (pad.outL - pad.outR) ** 2;
    }
    const lateSide = Math.sqrt(lateSidePower / (rate * 0.3));
    assert.ok(lateSide > 1e-5, `${rate} Hz stereo tail: ${lateSide}`);
    const { hall } = new PolySynth(rate);
    const response = new Float64Array(4 * rate);
    for (let i = 0; i < response.length; i++) {
      hall.process(i === 0 ? 1 : 0, i === 0 ? 1 : 0);
      response[i] = hall.left ** 2 + hall.right ** 2;
    }
    let remaining = response.reduce((total, power) => total + power, 0);
    const upper = remaining * 10 ** (-5 / 10);
    const lower = remaining * 10 ** (-35 / 10);
    let start;
    let end;
    for (let i = 0; i < response.length; i++) {
      if (remaining <= upper) start ??= i;
      if (remaining <= lower) {
        end = i;
        break;
      }
      remaining -= response[i];
    }
    const rt60 = 2 * (end - start) / rate;
    assert.ok(rt60 >= 2.5 && rt60 <= 3.8, `${rate} Hz RT60: ${rt60} s`);
    t.diagnostic(`${rate} Hz: ${rt60.toFixed(3)} s RT60, stereo RMS ${lateSide.toExponential(3)} at 1.1–1.4 s`);
  }
});

test('sidechain ducks a sustained pad 10–60 ms after a kick and bypasses at zero', (t) => {
  const rate = 24000;
  const render = (sidechain, mute = false) => {
    const song = oneBarSong({
      drums: { D: { tracks: { bd: '........X.......' } } },
      pad: { P: { steps: 'C4+G4 - - - - - - - - - - - - - - -' } },
    }, { drums: 'D', pad: 'P' }, {
      pad: { preset: 'acidOrgan', detune: 0, chorusMix: 0, reverbMix: 0 },
      drums: { level: 0, bd: { mute } }, mix: { sidechain },
    });
    const engine = new Acid309SongEngine(rate, { song });
    // Measure the input to the master with a silent kick track to isolate the pad.
    const signal = new Float64Array(1.5 * rate);
    engine.master.process = (left, right) => { signal[engine.frame] = (left + right) * 0.5; };
    for (let i = 0; i < signal.length; i++) engine.processFrame();
    return signal;
  };
  const kickDrop = (signal) => db(rms(signal.subarray(rate * 1.38, rate * 1.43)) / rms(signal.subarray(rate * 1.01, rate * 1.06)));
  const bypass = render(0);
  const enabled = render(0.85);
  assert.ok(kickDrop(enabled) >= 3.5, `enabled drop: ${kickDrop(enabled)} dB`);
  assert.ok(Math.abs(kickDrop(bypass)) < 0.2, `bypass drop: ${kickDrop(bypass)} dB`);
  assert.deepEqual(render(0.85, true), bypass);
  t.diagnostic(`Pad RMS drop: ${kickDrop(enabled).toFixed(3)} dB at 0.85, ${kickDrop(bypass).toFixed(3)} dB at zero`);
});

test('M/S master centers sub bass and glue compresses with linked stereo gain', (t) => {
  const rate = 48000;
  const render = (hz, level, settings, stereo = false) => {
    const bus = new MasterBus(rate, settings);
    const mid = new Float64Array(rate / 4);
    const side = new Float64Array(mid.length);
    for (let i = 0; i < rate / 2; i++) {
      const input = level * Math.sin(2 * Math.PI * hz * i / rate);
      bus.process(input, stereo ? input : 0);
      if (i >= mid.length) {
        mid[i - mid.length] = (bus.limiter.outL + bus.limiter.outR) * 0.5;
        side[i - mid.length] = (bus.limiter.outL - bus.limiter.outR) * 0.5;
      }
    }
    return { mid: rms(mid), side: rms(side) };
  };
  const sub = render(70, 0.08);
  const upper = render(1500, 0.08);
  const attenuation = db(sub.mid / sub.side);
  const upperWidth = db(upper.side / upper.mid);
  assert.ok(attenuation > 12, `70 Hz Side attenuation: ${attenuation} dB`);
  assert.ok(upperWidth > 0.5 && upperWidth < 2, `1500 Hz Side gain: ${upperWidth} dB`);
  assert.ok(render(1500, 0.08, { width: 1.6 }).side > 2.8 * render(1500, 0.08, { width: 0.5 }).side);
  const quiet = render(1500, 0.04, { glue: 1 }, true);
  const loud = render(1500, 0.75, { glue: 1 }, true);
  const dryQuiet = render(1500, 0.04, { glue: 0 }, true);
  const dryLoud = render(1500, 0.75, { glue: 0 }, true);
  assert.equal(loud.side, 0);
  assert.ok(db(quiet.mid / dryQuiet.mid) > 1);
  assert.ok(db(loud.mid / dryLoud.mid) < -1);
  t.diagnostic(`70 Hz Side attenuation ${attenuation.toFixed(3)} dB, 1500 Hz Side gain ${upperWidth.toFixed(3)} dB`);
});

test('10 s full v3 benchmark renders in under 3.5 s at 44.1 kHz', (t) => {
  const rate = 44100;
  const song = oneBarSong({
    tb303: { A: { steps: 'F2! F2 G2 Ab2! F2 F2! Bb2 G2 F2! F2 G2 Ab2! F2 F2! Bb2 G2' } },
    drums: { D: { tracks: { bd: 'X...X...X...X...', sd: '....x.......x...', ch: '..x...x...x...x.', oh: '......o.......o.', cp: '....o.......o...', rs: '.......g.......g' } } },
    pad: { P: { steps: 'F3+Ab3+C4+Eb4+F4+Ab4 - - - - - - - - - - - - - - -' } },
  }, { drums: 'D', tb303A: 'A', tb303B: 'A', pad: 'P' }, {
    drums: { kit: '909-detroit', reverb: 0.25, punch: 0.3 },
    tb303A: { driveMode: 'fuzz', drive: 0.76, resonance: 0.92, lfoDepth: 0.4 },
    tb303B: { driveMode: 'fuzz', drive: 0.69, resonance: 0.86, lfoDepth: 0.31 },
    pad: { preset: 'ravePad', reverbMix: 0.55 }, mix: { sidechain: 0.65 },
  });
  const engine = new Acid309SongEngine(rate, { song });
  const left = new Float32Array(10 * rate);
  const right = new Float32Array(left.length);
  const start = performance.now();
  engine.renderBlock(left, right);
  const elapsed = (performance.now() - start) / 1000;
  assert.ok(elapsed < 3.5, `Render took ${elapsed.toFixed(3)} s`);
  assert.ok(left.every(Number.isFinite) && right.every(Number.isFinite));
  t.diagnostic(`${elapsed.toFixed(3)} s for 10 s of audio (${(elapsed / 10).toFixed(3)}× real time)`);
});

test('all official presets stay unclipped through the default master', (t) => {
  for (const { id } of listPresets()) {
    const { left, right } = renderSong(getPreset(id));
    const meter = new TruePeakMeter();
    let clippingSamples = 0;
    for (let i = 0; i < left.length; i++) {
      meter.process(left[i], right[i]);
      clippingSamples += Number(Math.abs(left[i]) >= 1) + Number(Math.abs(right[i]) >= 1);
    }
    const truePeakDb = meter.finish();
    assert.ok(truePeakDb <= -0.1, `${id} at ${truePeakDb} dBTP`);
    assert.equal(clippingSamples, 0, id);
    t.diagnostic(`${id}: ${truePeakDb.toFixed(3)} dBTP, ${clippingSamples} clipped samples`);
  }
});

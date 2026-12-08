import assert from 'node:assert/strict';
import { once } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Acid309SongEngine } from '../src/dsp/song-engine.js';
import { getPreset } from '../src/schema/presets.js';
import { createHttpServer } from '../src/server/http-server.js';

test('browser controller and worklet share DSP and route transport, editing and telemetry', async (t) => {
  const audioGlobals = ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'AudioContext', 'AudioWorkletNode', 'EventSource'];
  const descriptors = audioGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const resolver = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('/dsp/') || specifier.startsWith('/schema/')) {
        return nextResolve(new URL(`../src${specifier}`, import.meta.url).href, context);
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => {
    resolver.deregister();
    for (const [key, descr] of descriptors) {
      if (descr) Object.defineProperty(globalThis, key, descr);
      else delete globalThis[key];
    }
  });

  let Processor;
  let activeSource;
  const messages = [];
  globalThis.sampleRate = 48000;
  globalThis.AudioWorkletProcessor = class {
    constructor() { this.port = { postMessage: (data) => messages.push(data) }; }
  };
  globalThis.registerProcessor = (name, implementation) => {
    assert.equal(name, 'acid309-processor');
    Processor = implementation;
  };
  globalThis.AudioContext = class {
    constructor(options) {
      this.options = options;
      this.state = 'suspended';
      this.destination = {};
      this.audioWorklet = { addModule: async (url) => {
        assert.equal(url, '/worklet/acid309-processor.js');
        await import('../public/worklet/acid309-processor.js');
      } };
    }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
  };
  globalThis.AudioWorkletNode = class {
    constructor(context, name, options) {
      assert.equal(context.state, 'running');
      assert.equal(name, 'acid309-processor');
      assert.deepEqual(options.outputChannelCount, [2]);
      this.processor = new Processor();
      this.port = {
        close() {},
        postMessage: (data) => this.processor.port.onmessage({ data }),
      };
      this.processor.port.postMessage = (data) => {
        messages.push(data);
        this.port.onmessage?.({ data });
      };
    }
    connect(destination) { this.destination = destination; }
    disconnect() { this.destination = null; }
  };
  globalThis.EventSource = class extends EventTarget {
    constructor(url) { super(); this.url = url; activeSource = this; }
    close() { this.closed = true; }
  };
  const { Acid309AudioController } = await import('../public/js/studio-client.js');
  const controller = new Acid309AudioController();
  const telemetry = [];
  controller.addEventListener('telemetry', ({ detail }) => telemetry.push(detail));
  assert.throws(() => controller.loadSong({}), /Song validation failed/);
  const song = getPreset();
  const unsubscribe = controller.subscribeToStudio();
  assert.equal(activeSource.url, '/api/events?current=1');
  activeSource.dispatchEvent(new MessageEvent('song-updated', { data: JSON.stringify({ song, revision: 0 }) }));
  await controller.play();
  const { processor } = controller.node;
  const engine = new Acid309SongEngine(48000, { song });
  for (let i = 0; i < 20; i++) {
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const expectedL = new Float32Array(128);
    const expectedR = new Float32Array(128);
    assert.equal(processor.process([], [[left, right]]), true);
    engine.renderBlock(expectedL, expectedR);
    if (i > 2) {
      assert.deepEqual(left, expectedL);
      assert.deepEqual(right, expectedR);
    }
  }
  assert.ok(telemetry.some(({ peakDb }) => peakDb[0] > -30));
  assert.equal(telemetry.at(-1).oscilloscope.length, 128);
  controller.setBpm(140);
  controller.setSwing(0.55);
  controller.setParam('tb303A.resonance', 0.85);
  controller.setStep('A2', 0, 'G2!');
  controller.setDrumStep('D2', 'bd', 0, 0.42);
  controller.setDrumMute('oh', true);
  controller.jumpToBar(5);
  const block = new Float32Array(128);
  processor.process([], [[block]]);
  assert.equal(processor.engine.stepBpm, 140);
  assert.equal(processor.engine.pairFirstUnits, 1.1);
  assert.equal(processor.engine.voices[0].params.resonance, 0.85);
  assert.equal(processor.engine.voices[0].targetPitch, 43);
  assert.equal(processor.engine.drums.voices.bd.velocity, 0.42);
  assert.equal(processor.engine.drums.voices.oh.params.mute, true);
  assert.equal(telemetry.at(-1).position.currentBar, 5);
  controller.setParam('invalid.path', 0);
  assert.equal(messages.at(-1).type, 'error');
  controller.stop();
  for (let i = 0; i < 4; i++) processor.process([], [[block]]);
  assert.ok(block.every((sample) => sample === 0));
  assert.equal(processor.engine.currentBar, 1);

  const v3 = controller.loadSong({
    version: 'acid309.song.v1', title: 'Worklet v3 parity', bpm: 135, swing: 0.55,
    tb303A: { driveMode: 'fuzz', resonance: 0.94, drive: 0.86, lfoDepth: 0.54, lfoRate: 13 },
    tb303B: { driveMode: 'fuzz', drive: 0.7, pan: 0.23 },
    drums: { kit: '909-detroit', reverb: 0.25, punch: 0.62 },
    pad: { preset: 'raveStab' }, mix: { sidechain: 0.65 },
    patterns: {
      tb303: { A: { steps: 'F2!*4 Gb2!~*3 C3*2 F2 . . . . . . . . . . . .' } },
      drums: { D: { tracks: { bd: 'X...X...........', sd: 'rRgf............' } } },
      pad: { P: { steps: 'Fm7@3 - = . Dmaj4 - . . . . . . . . . .' } },
    },
    arrangement: [{ name: 'V3', bars: 1, tb303A: 'A', tb303B: 'A', drums: 'D', pad: 'P', automation: [
      { target: 'pad.cutoff', from: 1900, to: 6500 }, { target: 'drums.punch', from: 0.52, to: 0.81 },
    ] }],
  }).song;
  const reference = new Acid309SongEngine(48000, { song: v3 });
  for (const [path, value] of [
    ['tb303A.driveMode', 'fuzz'], ['tb303A.lfoRate', 15], ['tb303A.lfoDepth', 0.63],
    ['tb303B.driveMode', 'overdrive'], ['tb303B.lfoRate', 5], ['tb303B.lfoDepth', 0.1],
    ['pad.preset', 'raveStab'], ['pad.cutoff', 2750], ['pad.resonance', 0.46],
    ['pad.attack', 0.06], ['pad.release', 0.4], ['pad.detune', 0.36], ['pad.chorusMix', 0.69],
    ['pad.reverbMix', 0.51], ['pad.level', 0.38], ['pad.pan', -0.2], ['drums.punch', 0.67],
    ['drums.reverb', 0.25], ['mix.sidechain', 0.65], ['mix.width', 1.29], ['mix.glue', 0.58],
  ]) {
    controller.setParam(path, value);
    assert.ok(reference.setParam(path, value), path);
    assert.equal(processor.engine.overrides.get(path), value);
  }
  controller.setPadStep('P', 0, 'Fm9@3!');
  assert.ok(reference.setPadStep('P', 0, 'Fm9@3!'));
  assert.deepEqual(processor.engine.song.patterns.pad.P.steps[0], reference.song.patterns.pad.P.steps[0]);
  controller.setDrumStep('D', 'sd', 1, 'f');
  assert.ok(reference.setDrumStep('D', 'sd', 1, 'f'));
  controller.setPadMute(true, 0);
  assert.equal(processor.engine.song.arrangement[0].padMute, true);
  controller.setPadMute(false, 0);
  assert.equal(processor.engine.song.arrangement[0].padMute, false);
  await controller.play();
  let gain = 0;
  let peak = 0;
  for (let i = 0; i < 240; i++) {
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const expectedL = new Float32Array(128);
    const expectedR = new Float32Array(128);
    assert.equal(processor.process([], [[left, right]]), true);
    reference.renderBlock(expectedL, expectedR);
    for (let j = 0; j < 128; j++) {
      gain = Math.min(1, gain + 1 / 288);
      expectedL[j] *= gain;
      expectedR[j] *= gain;
      peak = Math.max(peak, Math.abs(left[j]), Math.abs(right[j]));
    }
    assert.deepEqual(left, expectedL);
    assert.deepEqual(right, expectedR);
  }
  assert.ok(peak > 0.25 && Number.isFinite(peak));
  assert.ok(processor.engine.currentStep >= 4);
  controller.setParam('drums.kit', '909-sp1200');
  assert.equal(processor.engine.drums.kit, '909-sp1200');
  unsubscribe();
  assert.equal(activeSource.closed, true);
  const context = controller.context;
  await controller.close();
  assert.equal(context.state, 'closed');
});

test('the studio serves the TR-909 sample bank as an AudioWorklet JavaScript module', async (t) => {
  const server = createHttpServer();
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/dsp/tr909-samples.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/javascript\b/);
  assert.match(await response.text(), /export function getDrumSampleKit/);
});

test('section discrete switches report live telemetry and LOOP mode isolates live edits from song automation', () => {
  const song = getPreset('josh-wink-acid-140');
  const engine = new Acid309SongEngine(22050, { song });
  const left = new Float32Array(256);
  const right = new Float32Array(256);
  engine.renderBlock(left, right);
  assert.equal(engine.getTelemetry().live.tb303A.driveMode, 'classic');
  engine.jumpToBar(33); // Acid Mutation Build (fuzz)
  engine.renderBlock(left, right);
  assert.equal(engine.getTelemetry().live.tb303A.driveMode, 'fuzz');
  assert.equal(engine.getTelemetry().live.pad.preset, 'ravePad');
  assert.equal(engine.setPlayMode('loop', { tb303A: 'W2', drums: 'BK2', pad: 'P1' }), true);
  assert.equal(engine.setParam('tb303A.driveMode', 'overdrive'), true);
  assert.equal(engine.setLoopPattern('tb303A', 'W4'), true);
  for (let i = 0; i < 40; i++) engine.renderBlock(left, right);
  const tel = engine.getTelemetry();
  assert.equal(tel.playMode, 'loop');
  assert.equal(tel.live.tb303A.driveMode, 'overdrive');
  assert.equal(tel.live.patterns.tb303A, 'W4');
  assert.equal(engine.setPlayMode('song'), true);
  assert.equal(engine.getTelemetry().playMode, 'song');
  assert.equal(engine.setChannelMute('tb303A', true), true);
  assert.equal(engine.setChannelMute('pad', true), true);
  assert.equal(engine.channelMutes.tb303A, true);
  assert.equal(engine.setChannelMute('tb303A', false), true);
});

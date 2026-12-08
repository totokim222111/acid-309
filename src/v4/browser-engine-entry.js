import { DefaultObservableValue, Option, ValueMapping } from '@opendaw/lib-std';
import { LiveStreamReceiver } from '@opendaw/lib-fusion';
import { BoxGraph } from '@opendaw/lib-box';
import { BoxIO } from '@opendaw/studio-boxes';
import { AudioUnitBoxAdapter, ProjectSkeleton } from '@opendaw/studio-adapters';
import { OfflineEngineRenderer } from '@opendaw/studio-core';
import { WasmEngine } from '@opendaw/studio-core-wasm';
import { ApiImpl } from '@opendaw/studio-scripting';
import * as spessaSynth from 'spessasynth_core';
import { buildOpenDawProject, compileToTimeline, renderSf2Tracks } from './v4-compiler.js';
import { limitStereo, measureStereoMetrics, mixStems } from './v4-wav.js';

export { encodeStereoWav, limitStereo, measureStereoMetrics, mixStems } from './v4-wav.js';
export { exportV4Midi } from './v4-midi.js';

// Calibrate raw engine headrooms so 0 dB in openDAW and 0 dB in SpessaSynth SF2 sit at unity!
const OPENDAW_UNITY_TRIM = 10 ** (-5.0 / 20); // ~0.562 (-5.0 dB off hot Rust/WASM bus)
const SF2_UNITY_MAKEUP = 10 ** (8.5 / 20);    // ~2.661 (+8.5 dB makeup for conservative SF2 headroom)

const defaults = { wasmBaseUrl: '/v4/vendor/wasm', sf2Url: '/v4/vendor/soundfonts/GeneralUser-GS.sf2' };
let config;
let defaultSoundfont;
let customSoundfont;

class ProjectHost {
  graph;
  openProject(buffer) {
    this.graph = new BoxGraph(Option.wrap(BoxIO.create));
    this.graph.fromArrayBuffer(buffer, false);
  }
}

export function initV4Engine({ wasmBaseUrl = defaults.wasmBaseUrl, sf2Url = defaults.sf2Url } = {}) {
  const base = new URL(wasmBaseUrl.replace(/\/+$/, ''), globalThis.location?.href).href;
  const soundfont = new URL(sf2Url, globalThis.location?.href).href;
  if (config?.sf2Url !== soundfont) defaultSoundfont = undefined;
  if (config?.wasmBaseUrl !== base) WasmEngine.install({
    processorUrl: `${base}/wasm-processor.js`,
    offlineWorkerUrl: `${base}/wasm-offline-worker.js`,
    wasmUrl: base,
  });
  config = { wasmBaseUrl: base, sf2Url: soundfont };
}

export function loadCustomSoundfont(arrayBuffer, name = 'Custom SoundFont') {
  if (arrayBuffer === null) {
    customSoundfont = undefined;
    return null;
  }
  if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 12) throw new TypeError('유효한 SF2 ArrayBuffer가 필요합니다.');
  // Parse before swapping the active bank so an invalid upload cannot replace a working one.
  const bank = spessaSynth.SoundBankLoader.fromArrayBuffer(arrayBuffer);
  if (!bank.presets.length) throw new RangeError('이 사운드폰트에는 프리셋이 없습니다.');
  customSoundfont = { buffer: arrayBuffer.slice(0), name };
  return { name, presetCount: bank.presets.length };
}

function getDefaultSoundfont() {
  const pending = defaultSoundfont ?? fetch(config.sf2Url).then((response) => {
    if (!response.ok) throw new Error(`SoundFont 다운로드 실패 (HTTP ${response.status}).`);
    return response.arrayBuffer();
  });
  defaultSoundfont = pending;
  return pending.catch((error) => {
    if (defaultSoundfont === pending) defaultSoundfont = undefined;
    throw error;
  });
}

async function renderOpenDaw(song, timeline, sampleRate, report) {
  if (!song.tracks.some(({ engine }) => engine === 'opendaw')) return { stem: null, projectBuffer: null };
  const host = new ProjectHost();
  const api = new ApiImpl(host);
  const project = buildOpenDawProject(api, song, timeline, {
    volume: (db) => AudioUnitBoxAdapter.VolumeMapper.x(db),
    send: (db) => ValueMapping.DefaultDecibel.x(db),
  });
  project.openInStudio();
  const projectBuffer = ProjectSkeleton.encode(host.graph);
  const decoded = ProjectSkeleton.decode(projectBuffer);
  const source = {
    boxGraph: decoded.boxGraph,
    timelineBox: decoded.mandatoryBoxes.timelineBox,
    toArrayBuffer: () => projectBuffer,
    liveStreamReceiver: new LiveStreamReceiver(),
    sendMIDIFromEngine: () => {},
    tempoMap: { intervalToSeconds: (a, b) => (b - a) / timeline.ppqnPerBeat * 60 / song.bpm },
    sampleManager: { getOrCreate: () => { throw new Error('Unexpected openDAW sample dependency.'); } },
    soundfontManager: { getOrCreate: () => { throw new Error('Unexpected openDAW SoundFont dependency.'); } },
  };
  const progress = new DefaultObservableValue(0);
  const subscription = progress.subscribe((value) => report(value));
  try {
    const audio = await OfflineEngineRenderer.renderSection(source, Option.None,
      { start: 0, end: timeline.totalPpqn, passes: 1, tail: false }, progress, undefined, sampleRate);
    report(1);
    return { stem: [audio.frames[0], audio.frames[1] ?? audio.frames[0]], projectBuffer };
  } finally {
    subscription.terminate();
  }
}

export async function renderV4Song(song, { sampleRate = 48000, onProgress } = {}) {
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000) throw new RangeError('지원 샘플레이트는 8–96 kHz입니다.');
  if (!config) initV4Engine();
  const timeline = compileToTimeline(song);
  const hasSf2 = song.tracks.some(({ engine }) => engine === 'sf2');
  const buffer = hasSf2 ? (customSoundfont?.buffer ?? getDefaultSoundfont()) : null;
  onProgress?.(0, 'render');
  const odPromise = renderOpenDaw(song, timeline, sampleRate, (value) => onProgress?.(.57 * value, 'opendaw'));
  const sf2Promise = hasSf2 ? Promise.resolve(buffer).then((bytes) => renderSf2Tracks(spessaSynth, bytes, song, timeline, sampleRate)) : null;
  const [{ stem: od, projectBuffer }, sf2] = await Promise.all([odPromise, sf2Promise]);
  onProgress?.(.88, 'master');
  const frames = Math.ceil(timeline.durationSec * sampleRate);
  const scale = (channels, factor) => channels.map((ch) => {
    const out = new Float32Array(frames);
    const len = Math.min(frames, ch.length);
    for (let i = 0; i < len; i++) out[i] = ch[i] * factor;
    return out;
  });
  const opendawStem = od ? scale(od, OPENDAW_UNITY_TRIM) : null;
  const sf2Stem = sf2 ? scale([sf2.left, sf2.right], SF2_UNITY_MAKEUP) : null;
  const mix = mixStems(opendawStem, sf2Stem, {
    opendawGain: 10 ** ((song.master.opendawGain + song.master.gain) / 20),
    sf2Gain: 10 ** ((song.master.sf2Gain + song.master.gain) / 20),
  });
  const fade = Math.min(frames, Math.round(sampleRate * .025));
  for (let i = 0; i < fade; i++) {
    const gain = (fade - i - 1) / fade;
    mix[0][frames - fade + i] *= gain;
    mix[1][frames - fade + i] *= gain;
  }
  const master = limitStereo(mix, sampleRate);
  const metrics = measureStereoMetrics(...master, sampleRate);
  onProgress?.(1, 'complete');
  return { sampleRate, durationSec: timeline.durationSec, frames, opendawStem, sf2Stem, master, metrics, timeline, projectBuffer };
}

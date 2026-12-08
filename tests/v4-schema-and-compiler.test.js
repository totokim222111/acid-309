import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  buildFeedbackPrompt, extractJsonFromText, parseStepPattern, validateAndNormalizeV4Song,
} from '../src/v4/v4-schema.js';
import { V4_PRESETS } from '../src/v4/v4-presets.js';
import { buildLlmPrompt, buildRevisionPrompt } from '../src/v4/v4-prompt.js';
import { compileToTimeline, renderSf2Tracks, trackControls } from '../src/v4/v4-compiler.js';
import { exportV4Midi } from '../src/v4/v4-midi.js';
import { DEFAULT_MP3_BITRATE, encodeStereoMp3 } from '../src/v4/v4-mp3.js';
import { encodeStereoWav, limitStereo, measureStereoMetrics, mixStems } from '../src/v4/v4-wav.js';
import { startHttpServer } from '../src/server/http-server.js';

const validate = (input) => {
  const result = validateAndNormalizeV4Song(input);
  assert.equal(result.valid, true, result.errors.join('\n'));
  return result;
};
const steps = (...tokens) => [...tokens, ...Array(16 - tokens.length).fill('.')].join(' ');
const modes = new Map([['Cross-Origin-Opener-Policy', 'same-origin'],
  ['Cross-Origin-Embedder-Policy', 'require-corp'], ['Cross-Origin-Resource-Policy', 'same-origin']]);

test('v4 JSON extraction accepts raw JSON, fenced Korean prose and safe trailing commas', () => {
  const input = { 제목: '쉼표, } 그대로', values: [1, 2] };
  const json = JSON.stringify(input);
  assert.deepEqual(extractJsonFromText(json), input);
  assert.deepEqual(extractJsonFromText('작곡 결과입니다.\n```json\n' + json + '\n```\n즐거운 작곡!'), input);
  assert.deepEqual(extractJsonFromText('아래를 사용하세요. ' + json + ' 마지막 문장'), input);
  assert.deepEqual(extractJsonFromText('{"제목":"쉼표, } 그대로","values":[1,2,],}'), input);
  assert.throws(() => extractJsonFromText('결과\n```json\n{"a": 1,,}\n```'), /JSON 문법 오류 \(3행, \d+열\)/);
  assert.throws(() => extractJsonFromText('{"a": {"valid": "nested"}'), /JSON 문법 오류/);
});

test('v4 shorthand covers ties, accents, slides, ghost notes, chords and octave disambiguation', () => {
  const events = parseStepPattern(steps('C4!', '-', 'F#3~', '.', 'Eb2?', '[F#3,A3,C#4]', 'F#m7', 'Dmaj7', 'Eb5', 'Bb5', '[Eb5]'));
  assert.deepEqual(events[0], { step: 0, notes: [60], len: 2, vel: .98 });
  assert.deepEqual(events[1], { step: 2, notes: [54], len: 1, vel: .82, slide: true });
  assert.equal(events[2].vel, .45);
  assert.deepEqual(events.slice(3).map(({ notes }) => notes), [
    [54, 57, 61], [54, 57, 61, 64], [50, 54, 57, 61], [51, 58], [82], [75],
  ]);
  assert.throws(() => parseStepPattern(steps('.','-')), /이을 음표/);
  assert.throws(() => parseStepPattern('C4 .'), /16 또는 32/);
});

test('v4 explicit events and drum patterns retain fractional timing and flams', () => {
  assert.deepEqual(parseStepPattern([{ step: 1.25, notes: ['C4', 64], len: 7.5, vel: .9, strum: { seconds: .015 } }], { bars: 1 }),
    [{ step: 1.25, notes: [60, 64], len: 7.5, vel: .9, strum: { seconds: .015 } }]);
  const drums = parseStepPattern({ bd: 'X...g...x...r...', sd: [{ step: 4.5, vel: .64 }] });
  assert.deepEqual(drums.map(({ step, notes, vel }) => [step, notes[0], vel]), [
    [0, 36, 1], [4, 36, .38], [4.5, 38, .64], [8, 36, .82], [12, 36, .38], [12.25, 36, .91],
  ]);
  assert.throws(() => parseStepPattern([{ step: 15.5, note: 'C4', len: 1 }], { bars: 1 }), /len/);
});

test('all three v4 sample presets (Samples A/B/C) normalize idempotently into 16-bar hybrid scores', () => {
  assert.equal(V4_PRESETS.length, 3);
  for (const entry of V4_PRESETS) {
    const result = validate(entry.song);
    assert.deepEqual(result.warnings, [], entry.id);
    assert.equal(result.stats.totalBars, 16);
    assert.ok(result.stats.opendawTrackCount > 0 && result.stats.sf2TrackCount > 0);
    assert.deepEqual(validate(result.song).song, result.song);
  }
});

test('prompt has the requested length and description and embeds the valid 8-bar hybrid example', () => {
  const description = '한국어 원문\n피아노와 브레이크비트';
  const prompt = buildLlmPrompt({ bars: 13, description });
  assert.ok(prompt.includes(description));
  assert.match(prompt, /정확히 13마디/);
  const result = validate(extractJsonFromText(prompt));
  assert.deepEqual(result.warnings, []);
  assert.equal(result.stats.totalBars, 8);
  assert.deepEqual(result.song.tracks.map((track) => track.instrument ?? track.preset),
    ['drumkit', 'supersaw', 'acid303', 'nylon_guitar', 'concert_choir']);
  assert.match(buildLlmPrompt({ lengthMode: 'seconds', targetSeconds: 39.25, includeExample: false }), /39\.25초/);
  assert.throws(() => buildLlmPrompt({ bars: 1 }), /bars/);
});

const sfSong = () => ({
  title: 'SF2 Test', bpm: 120, key: 'C', scale: 'major',
  tracks: [{ id: 'pno', engine: 'sf2', preset: 'grand_piano', volume: 4 }],
  patterns: { test: { bars: 2, tracks: { pno: [
    { step: 0, notes: ['C3', 'G3', 'C4', 'E4', 'G4'], len: 7, vel: .99 },
    { step: 8, notes: ['G3', 'B3', 'D4', 'G4', 'A4'], len: 7, vel: .95 },
    { step: 16, notes: ['C3', 'E3', 'G3', 'C4', 'E4', 'G4', 'C5'], len: 15, vel: .98 },
  ] } } }, arrangement: [{ pattern: 'test', bars: 2 }],
});

test('v4 normalization catches bad references and parameter ranges and prepares Korean feedback', () => {
  const input = sfSong();
  input.tracks[0].pan = 2;
  input.arrangement[0].pattern = 'missing';
  const validation = validateAndNormalizeV4Song(input);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((message) => message.includes('tracks.pno.pan')));
  assert.ok(validation.errors.some((message) => message.includes('pattern')));
  assert.match(buildFeedbackPrompt(input, validation, { clipped: true }), /클리핑/);
  input.tracks[0] = { id: 'pno', engine: 'sf2', preset: 'custom', patch: { bank: 128, program: 16, isDrum: true } };
  input.arrangement[0].pattern = 'test';
  assert.equal(validate(input).song.tracks[0].bank, 128);
});

test('timeline carries exact swing, strum and section offsets and MIDI writes bounded format 1 chunks', () => {
  const input = sfSong();
  input.swing = .6;
  input.patterns.test.tracks.pno = [{ step: 1, notes: ['C4', 'E4'], len: 1, strum: { seconds: .025 } }];
  input.arrangement[0].automation = [{ track: 'pno', param: 'cutoff', from: .2, to: .88 }];
  const { song } = validate(input);
  const timeline = compileToTimeline(song);
  const lane = timeline.tracks[0];
  assert.deepEqual(lane.notes.map(({ ppqn }) => ppqn), [288, 336]);
  assert.deepEqual(lane.notes.map(({ end }) => end.ppqn), [480, 528]);
  assert.equal(timeline.sections[0].end.sec, 4);
  assert.equal(lane.automation[0].end.ppqn, 7680);
  assert.ok(trackControls(song.tracks[0], lane, timeline).filter(({ cc }) => cc === 74).length > 10);
  const midi = exportV4Midi(song);
  const bytes = Buffer.from(midi);
  assert.equal(bytes.toString('ascii', 0, 4), 'MThd');
  assert.equal(bytes.readUInt16BE(8), 1);
  assert.equal(bytes.readUInt16BE(10), song.tracks.length + 1);
  assert.equal(bytes.readUInt16BE(12), 960);
  let pos = 14;
  for (let i = 0; i < song.tracks.length + 1; i++) {
    assert.equal(bytes.toString('ascii', pos, pos + 4), 'MTrk');
    pos += 8 + bytes.readUInt32BE(pos + 4);
    assert.deepEqual([...bytes.subarray(pos - 3, pos)], [0xff, 0x2f, 0]);
  }
  assert.equal(pos, bytes.length);
});

test('WAV export interleaves 16/24-bit PCM and mastering detects non-finite audio', () => {
  const left = Float32Array.from([.25, -1, 2, 0]);
  const right = Float32Array.from([-.25, 1, 0, Number.NaN]);
  const mixed = mixStems([left, right], null, { opendawGain: .5 });
  assert.equal(mixed[0][0], .125);
  assert.equal(measureStereoMetrics(left, right).nonFinite, 1);
  const limited = limitStereo([left, Float32Array.from([.25, -1, 2, 0])]);
  assert.ok(measureStereoMetrics(...limited).peakDbfs <= -.8);
  const wav = Buffer.from(encodeStereoWav(left.subarray(0, 2), right.subarray(0, 2), 48000, 24));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readIntLE(44, 3), 2097152);
  assert.equal(wav.readIntLE(47, 3), -2097152);
  assert.equal(wav.readIntLE(50, 3), -8388608);
  assert.equal(wav.readIntLE(53, 3), 8388607);
  assert.equal(encodeStereoWav(left, right, 48000).byteLength, 60);
});

test('real SpessaSynth and GeneralUser GS render a 2-bar clip above -30 dB RMS without NaN', async (t) => {
  const { existsSync } = await import('node:fs');
  const candidates = [
    ...(process.env.ACID309_V4_VENDOR_SOURCE
      ? [join(process.env.ACID309_V4_VENDOR_SOURCE, 'sf2/node_modules/spessasynth_core/dist/index.js')]
      : []),
    new URL('../node_modules/spessasynth_core/dist/index.js', import.meta.url),
  ];
  const spessaPath = candidates.find((p) => existsSync(p));
  assert.equal(await renderSf2Tracks(null, null, { tracks: [] }, null), null);
  if (!spessaPath) {
    t.skip('spessasynth_core source build dir cleaned up; browser vendor bundle verified separately');
    return;
  }
  const spessa = await import(typeof spessaPath === 'string' ? pathToFileURL(spessaPath) : spessaPath);
  const bank = await readFile(new URL('../public/v4/vendor/soundfonts/GeneralUser-GS.sf2', import.meta.url));
  const { song } = validate(sfSong());
  const rendered = await renderSf2Tracks(spessa, new Uint8Array(bank).buffer, song, compileToTimeline(song));
  assert.equal(rendered.left.length, 192000);
  let sum = 0;
  for (const channel of [rendered.left, rendered.right]) for (const sample of channel) {
    assert.ok(Number.isFinite(sample));
    sum += sample ** 2;
  }
  const rmsDb = 10 * Math.log10(sum / (2 * rendered.left.length));
  t.diagnostic(`RMS ${rmsDb} dBFS, peak ${rendered.peak}`);
  assert.ok(rmsDb > -30, `RMS was ${rmsDb} dBFS`);
});

test('HTTP v4 presets, prompt, validation, v3 live route, source ESM, SSE isolation and vendor assets', async (t) => {
  const server = await startHttpServer({ port: 0, host: '127.0.0.1' });
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const get = (path, init) => fetch(origin + path, init);
  const post = (path, body) => get(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const presetsResponse = await get('/api/v4/presets');
  assert.equal(presetsResponse.status, 200);
  const { presets } = await presetsResponse.json();
  assert.equal(presets.length, 3);
  assert.deepEqual(presets.map((p) => p.id), ['sample-a', 'sample-b', 'sample-c']);
  assert.equal(presets[0].song.version, 'acid309.v4');
  assert.deepEqual(await (await get(`/api/v4/presets/${presets[0].id}`)).json(), presets[0]);
  assert.equal((await get('/api/v4/presets/missing')).status, 404);
  const promptResponse = await post('/api/v4/prompt', { bars: 16, description: '트랜스' });
  assert.equal(promptResponse.status, 200);
  const { prompt, charCount, estimatedTokens } = await promptResponse.json();
  assert.equal(charCount, prompt.length);
  assert.ok(estimatedTokens > 0);
  const validation = await post('/api/v4/validate', { text: prompt });
  assert.equal(validation.status, 200);
  assert.equal((await validation.json()).valid, true);
  const rejected = await post('/api/v4/validate', { text: '{"broken":}' });
  assert.equal(rejected.status, 422);
  assert.match((await rejected.json()).feedbackPrompt, /JSON 문법 오류/);
  assert.equal((await post('/api/v4/validate', { song: presets[1].song })).status, 200);
  const live = await get('/live/');
  const html = await live.text();
  assert.match(html, /href="\/"[^>]*>V4<\/a>/);
  assert.match(html, /\/css\/studio\.css/);
  assert.match(html, /\/js\/studio-app\.js/);
  assert.equal(await (await get('/live')).text(), html);
  const v4Index = await (await get('/')).text();
  assert.match(v4Index, /<title>ACID-309<\/title>/);
  assert.match(v4Index, /\/v4\/v4\.css/);
  assert.match(v4Index, /\/v4\/v4-app\.js/);
  assert.match(v4Index, /LLM 요청문 복사/);
  assert.equal((await get('/v4-core/v4-schema.js')).status, 200);
  assert.equal((await get('/v4-core/v4-mp3.js')).status, 200);
  assert.equal((await get('/v4-core/folder%2fv4-schema.js')).status, 404);
  for (const path of ['/v4/vendor/v4-engine.bundle.js', '/v4/vendor/wasm/wasm-offline-worker.js',
    '/v4/vendor/wasm/wasm/engine.wasm', '/v4/vendor/wasm/mp3.wasm', '/v4/vendor/soundfonts/GeneralUser-GS.sf2']) {
    const asset = await get(path, { method: 'HEAD' });
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('cache-control'), /public, max-age=86400, immutable/);
    assert.equal(asset.headers.get('accept-ranges'), 'bytes');
    for (const [name, value] of modes) assert.equal(asset.headers.get(name), value);
  }
  const wasm = await get('/v4/vendor/wasm/wasm/engine.wasm', { headers: { Range: 'bytes=0-3' } });
  assert.equal(wasm.status, 206);
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  assert.deepEqual([...new Uint8Array(await wasm.arrayBuffer())], [0, 97, 115, 109]);
  const wasmFolder = new URL('../public/v4/vendor/wasm/', import.meta.url);
  assert.equal((await readdir(wasmFolder, { recursive: true })).some((file) => file.endsWith('.map')), false);
  const events = await get('/api/events');
  for (const [name, value] of modes) assert.equal(events.headers.get(name), value);
  const reader = events.body.getReader();
  const event = await reader.read();
  assert.match(new TextDecoder().decode(event.value), /event: ready/);
  await reader.cancel();
});

test('MP3 export encodes valid 192kbps 48kHz stereo MPEG-1 Layer III frames via vendored LAME WASM', async () => {
  assert.equal(DEFAULT_MP3_BITRATE, 192);
  const wasmBytes = await readFile(new URL('../public/v4/vendor/wasm/mp3.wasm', import.meta.url));
  const sr = 48000;
  const frames = sr * 2; // 2 seconds stereo
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = 0.35 * Math.sin((2 * Math.PI * 440 * i) / sr);
    right[i] = 0.35 * Math.sin((2 * Math.PI * 554.37 * i) / sr);
  }
  const progress = [];
  const mp3 = await encodeStereoMp3(left, right, {
    sampleRate: sr,
    bitrate: 192,
    wasmBytes,
    onProgress: (p) => progress.push(p),
  });
  assert.ok(mp3 instanceof Uint8Array);
  assert.ok(mp3.byteLength > 45000 && mp3.byteLength < 55000, `Expected ~48KB for 2s @ 192kbps, got ${mp3.byteLength}`);
  assert.equal(progress.at(-1), 1);
  // Find MPEG-1 Layer III sync header (0xFF 0xFA/0xFB) and verify 192kbps (0xB) & 48kHz (0x1) stereo
  let headerOffset = -1;
  for (let i = 0; i < Math.min(mp3.length - 4, 2048); i++) {
    if (mp3[i] === 0xff && (mp3[i + 1] & 0xfe) === 0xfa) {
      headerOffset = i;
      break;
    }
  }
  assert.notEqual(headerOffset, -1, 'MPEG-1 Layer III frame header not found');
  const b2 = mp3[headerOffset + 2];
  const b3 = mp3[headerOffset + 3];
  assert.equal(b2 >> 4, 0x0b, 'MP3 bitrate index must be 0xB (192 kbps)');
  assert.equal((b2 >> 2) & 0x03, 0x01, 'MP3 sample rate index must be 0x1 (48000 Hz)');
  assert.notEqual(b3 >> 6, 0x03, 'MP3 channel mode must be stereo/joint-stereo, not mono');
});

test('v4 revision prompt embeds current song JSON and user natural-language modification request', () => {
  const sample = V4_PRESETS[0].song;
  const prompt = buildRevisionPrompt(sample, '후반부 드롭을 더 강렬하게 하고 템포를 조금 올려줘.');
  assert.match(prompt, /후반부 드롭을 더 강렬하게/);
  assert.match(prompt, /"version":"acid309\.v4"/);
  assert.match(prompt, /수정 요청/);
  const extracted = extractJsonFromText(prompt);
  assert.equal(extracted.title, sample.title);
  assert.throws(() => buildRevisionPrompt(sample, '   '), RangeError);
});

test('v4 stdio MCP server exposes 3 lean tools and handles spec and validation offline', async () => {
  const { spawn } = await import('node:child_process');
  const mcpPath = new URL('../bin/acid309-v4-mcp.mjs', import.meta.url);
  const child = spawn(process.execPath, [mcpPath.pathname.replace(/^\/([A-Za-z]:)/, '$1')], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  let buf = '';
  const waitForId = (id) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP timeout waiting for id=${id}`)), 8000);
    const check = () => {
      const idx = lines.findIndex((m) => m.id === id);
      if (idx !== -1) {
        clearTimeout(timer);
        resolve(lines.splice(idx, 1)[0]);
      }
    };
    child.stdout.on('data', () => check());
    check();
  });
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith('{')) lines.push(JSON.parse(line));
    }
  });
  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    const initRes = await waitForId(1);
    assert.equal(initRes.result.serverInfo.name, 'acid309');

    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const listRes = await waitForId(2);
    assert.deepEqual(listRes.result.tools.map((t) => t.name), ['acid309_spec', 'acid309_validate', 'acid309_render']);

    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'acid309_validate', arguments: { json_text: JSON.stringify(V4_PRESETS[2].song) } } });
    const valRes = await waitForId(3);
    assert.equal(valRes.result.isError, false);
    const parsedVal = JSON.parse(valRes.result.content[0].text);
    assert.equal(parsedVal.valid, true);
    assert.equal(parsedVal.summary.bpm, 124);

    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'acid309_spec', arguments: { mode: 'revise', current_json: JSON.stringify(V4_PRESETS[0].song), revision_request: '드럼 강조' } } });
    const revRes = await waitForId(4);
    assert.match(revRes.result.content[0].text, /드럼 강조/);
  } finally {
    child.kill();
  }
});

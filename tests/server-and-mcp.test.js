import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { RENDERS_DIRECTORY } from '../src/audio/render-files.js';
import { getPreset } from '../src/schema/presets.js';
import { startHttpServer } from '../src/server/http-server.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const sampleSong = (title = 'Test Acid') => {
  const song = getPreset(undefined, { shorthand: true });
  return { ...song, title, arrangement: [{ ...song.arrangement[2], bars: 1 }] };
};
const sampleV2Song = () => ({
  version: 'acid309.song.v1', title: 'V2 Tools', bpm: 135, key: 'F', scale: 'minor',
  tb303A: { driveMode: 'fuzz', resonance: 0.94, lfoDepth: 0.42 },
  pad: { preset: 'junoStrings' }, drums: { punch: 0.63 },
  patterns: {
    tb303: { A: { steps: 'F2!*4 . . F2~*2 C3 . . . . . . . . . . .' } },
    drums: { D: { tracks: { sd: 'rRgf............' } } },
    pad: { P: { steps: 'Fm7@3! - = . C4 - - . . . . . . . . .' } },
  },
  arrangement: [{ name: 'Drop', bars: 1, tb303A: 'A', drums: 'D', pad: 'P' }],
});

async function fixture(t) {
  const scratch = await mkdtemp(join(root, '.acid309-test-'));
  const server = await startHttpServer({ port: 0, renderDirectory: scratch });
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolveClose) => server.close(resolveClose));
    assert.ok(resolve(scratch).startsWith(resolve(root) + sep + '.acid309-test-'));
    await rm(scratch, { recursive: true, force: true });
  });
  const request = (path, body, options = {}) => fetch(url + path, {
    body: body === undefined ? undefined : JSON.stringify(body),
    method: body === undefined ? 'GET' : 'POST',
    ...options,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...options.headers },
  });
  return { request, url, scratch, server };
}

async function events(request, t, path = '/api/events', headers) {
  const abort = new AbortController();
  t.after(() => abort.abort());
  const response = await request(path, undefined, { headers, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]) });
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    close: () => abort.abort(),
    async next() {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        assert.equal(done, false, 'SSE stream ended early');
        buffer += decoder.decode(value, { stream: true });
      }
      const end = buffer.indexOf('\n\n');
      const event = {};
      for (const line of buffer.slice(0, end).split('\n')) {
        const colon = line.indexOf(': ');
        if (colon > 0) event[line.slice(0, colon)] = line.slice(colon + 2);
      }
      buffer = buffer.slice(end + 2);
      if (event.data) event.data = JSON.parse(event.data);
      return event;
    },
  };
}

test('HTTP serves the studio, DSP modules, guide, presets, song validation and analysis', { timeout: 20000 }, async (t) => {
  const { request } = await fixture(t);
  const probes = await Promise.all(['/api/health', '/api/guide', '/api/guide?format=md', '/api/presets',
    '/api/presets/acid-warehouse-134', '/api/song', '/', '/dsp/song-engine.js', '/worklet/acid309-processor.js', '/js/studio-client.js',
  ].map((path) => request(path)));
  for (const probe of probes) assert.equal(probe.status, 200, probe.url);
  const [health, guide, markdown, presets, featured, active, index, dsp, worklet, client] = probes;
  assert.equal((await health.json()).ok, true);
  assert.equal((await guide.json()).schema.$id, 'acid309://schema');
  assert.match(await markdown.text(), /작곡 가이드/);
  assert.equal((await presets.json()).presets.length, 7);
  assert.equal((await featured.json()).song.title, 'Acid Warehouse 134');
  const initial = await active.json();
  assert.equal(initial.revision, 0);
  assert.equal(initial.analysis.sectionEnergies.length, 5);
  assert.match(await index.text(), /<title>ACID-309<\/title>/);
  for (const module of [dsp, worklet, client]) assert.match(module.headers.get('content-type'), /^application\/javascript/);
  const poly = await request('/dsp/polysynth.js');
  assert.equal(poly.status, 200);
  assert.match(poly.headers.get('content-type'), /^application\/javascript/);
  assert.match(await poly.text(), /export class PolySynth/);

  const song = sampleSong();
  const valid = await request('/api/validate', song);
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).valid, true);
  const invalid = await request('/api/validate', { song: { ...song, bpm: 999 } });
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).errors[0].path, '$.bpm');
  const invalidJson = await request('/api/validate', {}, { body: '{' });
  assert.equal(invalidJson.status, 400);
  assert.equal((await request('/api/presets/unknown')).status, 404);
  const report = await request('/api/analyze', { song, sampleRate: 16000 });
  assert.equal(report.status, 200);
  const measured = await report.json();
  assert.ok(Number.isFinite(measured.integratedLufs));
  assert.equal(measured.totalBars, 1);
  assert.ok(measured.suggestions.length > 0);
  assert.equal((await request('/api/analyze', { song, renderAudio: 'false' })).status, 400);
  assert.equal((await request('/api/song', { song }, { headers: { Origin: 'http://example.invalid' } })).status, 403);
});

test('HTTP song updates are ordered across clients, and SSE reconnect catches up', { timeout: 15000 }, async (t) => {
  const { request } = await fixture(t);
  const first = await events(request, t, '/api/events?current=1');
  const other = await events(request, t);
  assert.equal((await first.next()).event, 'ready');
  const initial = await first.next();
  assert.equal(initial.data.song.title, 'Acid Warehouse 134');
  assert.equal((await other.next()).event, 'ready');
  const changed = await request('/api/song', { song: sampleSong('Live Sync'), sampleRate: 16000 });
  assert.equal(changed.status, 200);
  const snapshot = await changed.json();
  const update = await first.next();
  assert.equal(update.event, 'song-updated');
  assert.equal(update.data.revision, 1);
  assert.deepEqual(update.data, snapshot);
  assert.deepEqual((await other.next()).data, snapshot);
  first.close();
  other.close();
  await (await request('/api/song', { song: sampleSong('Reconnected'), renderAudio: false })).arrayBuffer();
  const reconnect = await events(request, t, '/api/events', { 'Last-Event-ID': update.id });
  assert.equal((await reconnect.next()).event, 'ready');
  assert.equal((await reconnect.next()).data.song.title, 'Reconnected');
  const get = await (await request('/api/song')).json();
  assert.equal(get.revision, 2);
  assert.equal(get.analysis.scaleAdherencePct, 100);
  reconnect.close();
});

test('HTTP renders WAV and MIDI to download or disk and validates render options', { timeout: 15000 }, async (t) => {
  const { request, scratch } = await fixture(t);
  const song = sampleSong();
  const download = await request('/api/render/wav?download=1', { song, bitDepth: 24, sampleRate: 16000, filename: 'Warehouse Preview' });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'audio/wav');
  assert.match(download.headers.get('content-disposition'), /Warehouse Preview\.wav/);
  const wav = Buffer.from(await download.arrayBuffer());
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(34), 24);
  const storedWav = await (await request('/api/render/wav', { song, filename: 'saved.wav', sampleRate: 16000 })).json();
  assert.equal(storedWav.path, join(scratch, 'saved.wav'));
  assert.ok(storedWav.analysis.sectionEnergies.length > 0);
  assert.equal((await readFile(storedWav.path)).readUInt16LE(34), 16);
  const midi = await request('/api/render/midi?download=1', { song });
  assert.equal(midi.headers.get('content-type'), 'audio/midi');
  assert.equal(Buffer.from(await midi.arrayBuffer()).toString('ascii', 0, 4), 'MThd');
  const noSave = await request('/api/render/midi', { song, saveToDisk: false });
  assert.equal(noSave.headers.get('content-type'), 'audio/midi');
  await noSave.arrayBuffer();
  const saved = await (await request('/api/render/midi', { song, filename: 'saved.mid' })).json();
  assert.equal(saved.path, join(scratch, 'saved.mid'));
  assert.equal((await readFile(saved.path)).length, saved.bytes);
  assert.equal((await request('/api/render/midi', { song, filename: 'saved.mid' })).status, 409);
  assert.equal((await request('/api/render/midi', { song, filename: 'CON.mid' })).status, 400);
  assert.equal((await request('/api/render/wav', { song, bitDepth: 32 })).status, 400);
  assert.equal((await request('/api/render/wav', { song, startBar: 2 })).status, 400);
});

function mcpClient(t, port) {
  const child = spawn(process.execPath, ['src/mcp/mcp-server.js'], {
    cwd: root, env: { ...process.env, ACID309_PORT: String(port) }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  const exit = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  t.after(() => { lines.close(); if (child.exitCode === null) child.kill(); });
  let id = 0;
  return {
    send(message) { child.stdin.write(JSON.stringify(message) + '\n'); },
    async call(method, params) {
      const requestId = ++id;
      this.send({ jsonrpc: '2.0', id: requestId, method, params });
      const result = await replies.next();
      assert.equal(result.done, false, stderr);
      const response = JSON.parse(result.value);
      assert.equal(response.jsonrpc, '2.0');
      assert.equal(response.id, requestId);
      return response;
    },
    async close() {
      child.stdin.end();
      assert.deepEqual(await exit, [0, null], stderr);
      assert.equal(stderr, '');
    },
  };
}

test('stdio MCP negotiates protocol, serves resources, validates, analyzes, renders, and loads the browser studio', { timeout: 25000 }, async (t) => {
  const { server, request } = await fixture(t);
  const client = mcpClient(t, server.address().port);
  const init = await client.call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.deepEqual(Object.keys(init.result.capabilities), ['tools', 'resources']);
  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.deepEqual((await client.call('ping')).result, {});
  const listing = await client.call('tools/list');
  assert.deepEqual(listing.result.tools.map(({ name }) => name), [
    'get_composing_guide', 'list_presets', 'get_preset', 'validate_song', 'analyze_song', 'render_song', 'load_song_to_studio',
  ]);
  const tool = async (name, args) => (await client.call('tools/call', { name, arguments: args })).result;
  const guide = await tool('get_composing_guide');
  assert.equal(guide.structuredContent.exampleSong.version, 'acid309.song.v1');
  assert.match(guide.structuredContent.markdown, /32마디 예시/);
  assert.equal((await tool('list_presets')).structuredContent.presets.length, 7);
  assert.equal((await tool('get_preset', { id: 'acid-warehouse-134' })).structuredContent.song.bpm, 134);
  const resources = (await client.call('resources/list')).result.resources;
  assert.equal(resources.length, 3);
  for (const { uri } of resources) assert.equal((await client.call('resources/read', { uri })).result.contents[0].uri, uri);
  assert.equal((await client.call('resources/read', { uri: 'acid309://absent' })).error.code, -32002);
  assert.equal((await client.call('not-a-method')).error.code, -32601);

  const song = sampleSong('MCP Studio Song');
  assert.equal((await tool('validate_song', { song })).structuredContent.valid, true);
  assert.equal((await tool('validate_song', { song: { ...song, bpm: 0 } })).isError, true);
  const report = await tool('analyze_song', { song, sampleRate: 16000 });
  assert.ok(Number.isFinite(report.structuredContent.integratedLufs));
  for (const [format, extension] of [['wav', 'wav'], ['midi', 'mid']]) {
    const filename = `test-${randomUUID()}.${extension}`;
    const path = join(RENDERS_DIRECTORY, filename);
    t.after(() => unlink(path).catch((error) => { if (error.code !== 'ENOENT') throw error; }));
    const audio = await tool('render_song', { song, format, filename, ...(format === 'wav' ? { sampleRate: 16000, bitDepth: 24 } : {}) });
    assert.equal(audio.isError, false, JSON.stringify(audio));
    assert.equal(audio.structuredContent.path, path);
    const bytes = await readFile(path);
    assert.equal(bytes.length, audio.structuredContent.bytes);
    assert.equal(bytes.toString('ascii', 0, 4), format === 'wav' ? 'RIFF' : 'MThd');
  }
  const loaded = await tool('load_song_to_studio', { song, renderAudio: false });
  assert.equal(loaded.structuredContent.loaded, true);
  assert.equal((await (await request('/api/song')).json()).song.title, song.title);
  await new Promise((resolveClose) => server.close(resolveClose));
  const offline = await tool('load_song_to_studio', { song, renderAudio: false });
  assert.equal(offline.structuredContent.loaded, false);
  assert.equal(offline.structuredContent.validation.valid, true);
  assert.equal(offline.structuredContent.analysis.totalBars, 1);
  const v2 = sampleV2Song();
  const validated = (await tool('validate_song', { song: v2 })).structuredContent;
  assert.equal(validated.valid, true);
  assert.equal(validated.song.patterns.tb303.A.steps[0].ratchet, 4);
  assert.equal(validated.song.patterns.pad.P.steps[0].notes.length, 4);
  const analyzed = (await tool('analyze_song', { song: v2, sampleRate: 16000 })).structuredContent;
  assert.ok(Number.isFinite(analyzed.integratedLufs));
  assert.equal(analyzed.grooveDiagnostics.drumHits, 8);
  await client.close();
});

test('CLI handles stdin, preset analysis and MIDI file export', { timeout: 15000 }, async (t) => {
  const scratch = await mkdtemp(join(root, '.acid309-test-cli-'));
  t.after(async () => {
    assert.ok(resolve(scratch).startsWith(resolve(root) + sep + '.acid309-test-cli-'));
    await rm(scratch, { recursive: true, force: true });
  });
  async function cli(args, input = '') {
    const child = spawn(process.execPath, ['bin/acid309.js', ...args], { cwd: root, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.end(input);
    assert.deepEqual(await once(child, 'close'), [0, null], stderr);
    return JSON.parse(stdout);
  }
  assert.equal((await cli(['validate', '-'], JSON.stringify(sampleSong()))).valid, true);
  assert.equal((await cli(['analyze', 'chicago-acid-house-126', '--no-audio'])).totalBars, 24);
  const path = join(scratch, 'cli.mid');
  assert.equal((await cli(['render', 'acid-warehouse-134', '--out', path])).path, path);
  assert.equal((await readFile(path)).toString('ascii', 0, 4), 'MThd');
  const v2 = JSON.stringify(sampleV2Song());
  const validated = await cli(['validate', '-'], v2);
  assert.ok(validated.valid && validated.song.patterns.pad.P.steps[1].hold);
  const v2Path = join(scratch, 'v2.mid');
  assert.equal((await cli(['render', '-', '--out', v2Path], v2)).path, v2Path);
  assert.equal((await readFile(v2Path)).readUInt16BE(10), 5);
});

test('HTTP reverse-proxy host allowlist accepts configured HTTPS origin and rejects unknown hosts', async (t) => {
  const server = await startHttpServer({ port: 0, allowedHosts: ['acid309.example.com'] });
  t.after(() => new Promise((done) => server.close(done)));
  const port = server.address().port;
  const rawReq = (headers, method = 'GET', body) => new Promise((resolveReq, rejectReq) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path: method === 'POST' ? '/api/validate' : '/api/health', method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolveReq({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', rejectReq);
    if (body) req.write(body);
    req.end();
  });

  const okGet = await rawReq({ host: 'acid309.example.com', 'x-forwarded-proto': 'https' });
  assert.equal(okGet.status, 200);
  const okPost = await rawReq({
    host: 'acid309.example.com', 'x-forwarded-proto': 'https', origin: 'https://acid309.example.com', 'content-type': 'application/json',
  }, 'POST', JSON.stringify(sampleSong()));
  assert.equal(okPost.status, 200);
  const badHost = await rawReq({ host: 'evil.example', 'x-forwarded-proto': 'https' });
  assert.equal(badHost.status, 403);
  const badOrigin = await rawReq({
    host: 'acid309.example.com', 'x-forwarded-proto': 'https', origin: 'https://evil.example', 'content-type': 'application/json',
  }, 'POST', JSON.stringify(sampleSong()));
  assert.equal(badOrigin.status, 403);
});

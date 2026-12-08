import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getComposingGuide, COMPOSING_GUIDE_MARKDOWN } from '../docs/composing-guide.js';
import { exportMidi } from '../audio/midi-exporter.js';
import { outputName, saveRender } from '../audio/render-files.js';
import { DEFAULT_PRESET_ID, getPreset, listPresets } from '../schema/presets.js';
import { validateAndNormalizeSong } from '../schema/song-schema.js';
import { getV4Preset, V4_PRESETS } from '../v4/v4-presets.js';
import { buildLlmPrompt } from '../v4/v4-prompt.js';
import { buildFeedbackPrompt, extractJsonFromText, validateAndNormalizeV4Song } from '../v4/v4-schema.js';
import { createAudioJobs } from './audio-jobs.js';
import { allowedHosts, configuredRenderDir, studioHost, studioPort } from './config.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BODY_LIMIT = 2 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.wasm': 'application/wasm', '.sf2': 'application/octet-stream', '.od': 'application/octet-stream',
};
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

function send(res, status, type, content, headers = {}) {
  res.writeHead(status, {
    'Content-Type': type, 'Content-Length': Buffer.byteLength(content), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', ...ISOLATION_HEADERS, ...headers,
  });
  res.end(res.req.method === 'HEAD' ? undefined : content);
}

const json = (res, status, value) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));

async function readJson(req) {
  const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  const length = Number(req.headers['content-length']);
  if (length > BODY_LIMIT) {
    req.resume();
    throw httpError(413, 'JSON 본문은 최대 2 MiB입니다.');
  }
  if (contentType && contentType !== 'application/json') {
    req.resume();
    throw httpError(415, 'Content-Type: application/json을 사용하세요.');
  }
  const buffers = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > BODY_LIMIT) {
      req.resume();
      throw httpError(413, 'JSON 본문은 최대 2 MiB입니다.');
    }
    buffers.push(chunk);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(buffers).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    throw httpError(400, '본문의 JSON 문법이 올바르지 않습니다.');
  }
  throw httpError(400, 'JSON 객체를 보내세요.');
}

function songInput(body, fallback) {
  if (Object.hasOwn(body, 'song')) return body.song;
  if (fallback === undefined || ['version', 'patterns', 'arrangement', 'title', 'bpm'].some((key) => Object.hasOwn(body, key))) return body;
  return fallback;
}

function checked(input) {
  const result = validateAndNormalizeSong(input);
  if (!result.valid) throw Object.assign(httpError(422, 'Song validation failed'), { validation: result });
  return result;
}

async function serveVendor(res, type, file) {
  const { size } = await stat(file);
  const headers = {
    ...ISOLATION_HEADERS,
    'Content-Type': type, 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=86400, immutable', 'Accept-Ranges': 'bytes',
  };
  let start = 0;
  let end = size - 1;
  const range = res.req.headers.range;
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || !size || (!match[1] && Number(match[2]) <= 0)) {
      return send(res, 416, type, '', { ...headers, 'Content-Range': `bytes */${size}` });
    }
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else start = Math.max(0, size - Number(match[2]));
    if (start > end) return send(res, 416, type, '', { ...headers, 'Content-Range': `bytes */${size}` });
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(range === undefined ? 200 : 206, { ...headers, 'Content-Length': end - start + 1 });
  if (res.req.method === 'HEAD' || !size) res.end();
  else await pipeline(createReadStream(file, { start, end }), res);
}

async function serveStatic(res, pathname) {
  let root = resolve(ROOT, 'public');
  let partial = pathname === '/' ? 'index.html'
    : (pathname === '/ab-test' || pathname === '/ab-test/') ? 'ab-test/index.html'
      : (pathname === '/live' || pathname === '/live/') ? 'live/index.html'
      : pathname.slice(1);
  if (pathname.startsWith('/dsp/')) {
    root = resolve(ROOT, 'src/dsp');
    partial = pathname.slice('/dsp/'.length);
    if (!/^[a-z0-9-]+\.js$/.test(partial)) return false;
  } else if (pathname.startsWith('/v4-core/')) {
    root = resolve(ROOT, 'src/v4');
    partial = pathname.slice('/v4-core/'.length);
    if (!/^[a-z0-9-]+\.js$/.test(partial)) return false;
  } else if (pathname === '/schema/song-schema.js') {
    root = resolve(ROOT, 'src/schema');
    partial = 'song-schema.js';
  }
  const type = MIME[extname(partial).toLowerCase()];
  if (!type || partial.includes('\\') || partial.split('/').some((part) => !part || part.startsWith('.') || part.includes(':'))) return false;
  try {
    const file = await realpath(resolve(root, partial));
    const rel = relative(await realpath(root), file);
    if (rel.startsWith('..') || isAbsolute(rel)) return false;
    if (pathname.startsWith('/v4/vendor/') && ['.wasm', '.sf2', '.js'].includes(extname(partial))) await serveVendor(res, type, file);
    else {
      const extraHeaders = type.startsWith('audio/') ? { 'Cache-Control': 'public, max-age=3600', 'Accept-Ranges': 'bytes' } : {};
      send(res, 200, type, await readFile(file), extraHeaders);
    }
    return true;
  } catch (error) {
    if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) return false;
    throw error;
  }
}

export function createHttpServer({ renderDirectory = configuredRenderDir(), allowedHosts: extraHosts, logError = console.error } = {}) {
  const permittedHosts = allowedHosts(extraHosts);
  const jobs = createAudioJobs();
  const clients = new Set();
  const instance = randomUUID();
  let state = { song: getPreset(DEFAULT_PRESET_ID), warnings: [], analysis: null, revision: 0 };
  let initialAnalysis;
  let updates = Promise.resolve();
  const eventId = () => `${instance}:${state.revision}`;
  const songEvent = () => `id: ${eventId()}\nevent: song-updated\ndata: ${JSON.stringify(state)}\n\n`;
  const analyze = (song, options) => jobs.run({ action: 'analyze', song, options });

  function writeEvent(res, data) {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength + Buffer.byteLength(data) > BODY_LIMIT * 3) res.destroy();
    else res.write(data);
  }

  async function getState() {
    if (state.analysis) return state;
    const snapshot = state;
    initialAnalysis ??= analyze(snapshot.song).finally(() => { initialAnalysis = undefined; });
    const analysis = await initialAnalysis;
    if (state === snapshot) state = { ...snapshot, analysis };
    return state;
  }

  async function setSong(body) {
    const { song, warnings } = checked(songInput(body));
    const options = Object.hasOwn(body, 'song') ? { renderAudio: body.renderAudio, sampleRate: body.sampleRate } : undefined;
    const pending = analyze(song, options).then((analysis) => ({ analysis }), (error) => ({ error }));
    const update = updates.then(async () => {
      const { analysis, error } = await pending;
      if (error) throw error;
      state = { song, warnings, analysis, revision: state.revision + 1 };
      const event = songEvent();
      for (const client of clients) writeEvent(client, event);
      return state;
    });
    updates = update.catch(() => undefined);
    return update;
  }

  async function render(res, body, url, format) {
    const { song } = checked(songInput(body, state.song));
    const download = url.searchParams.get('download') === '1' || body.saveToDisk === false;
    if (body.saveToDisk !== undefined && typeof body.saveToDisk !== 'boolean') throw httpError(400, 'saveToDisk는 boolean이어야 합니다.');
    const name = outputName(body.filename, format === 'wav' ? 'wav' : 'mid');
    const options = { bitDepth: body.bitDepth, sampleRate: body.sampleRate, startBar: body.startBar, endBar: body.endBar };
    const audio = format === 'wav' ? await jobs.run({ action: 'wav', song, options, includeAnalysis: !download }) : null;
    const bytes = audio?.wav ?? exportMidi(song);
    if (download) {
      const safeName = name.replace(/[^A-Za-z0-9_. -]/g, '_');
      return send(res, 200, format === 'wav' ? 'audio/wav' : 'audio/midi', bytes, {
        'Content-Disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
    }
    const path = await saveRender(bytes, name, renderDirectory);
    return json(res, 200, { path, bytes: bytes.length, ...(audio && { durationSec: audio.durationSec, analysis: audio.analysis }) });
  }

  async function route(req, res) {
    let origin, url, path;
    const rawProto = String(req.headers['x-forwarded-proto'] ?? '').split(',', 1)[0].trim().toLowerCase();
    const proto = rawProto === 'https' ? 'https' : 'http';
    try {
      origin = new URL(`${proto}://${req.headers.host}`);
      url = new URL(req.url, origin);
      path = decodeURIComponent(url.pathname);
    } catch {
      throw httpError(400, 'Invalid request URL');
    }
    const hostname = origin.hostname.toLowerCase();
    if (!permittedHosts.has(hostname) || url.origin !== origin.origin
      || (req.headers.origin && req.headers.origin !== origin.origin) || req.headers['sec-fetch-site'] === 'cross-site') {
      throw httpError(403, 'Allowed same-origin requests only');
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (path === '/api/health') return json(res, 200, { ok: true, service: 'acid309', version: '1.0.0' });
      if (path === '/api/guide') return url.searchParams.get('format') === 'md'
        ? send(res, 200, 'text/markdown; charset=utf-8', COMPOSING_GUIDE_MARKDOWN) : json(res, 200, getComposingGuide());
      if (path === '/api/presets') return json(res, 200, { presets: listPresets() });
      if (path === '/api/v4/presets') return json(res, 200, { presets: V4_PRESETS });
      if (path.startsWith('/api/v4/presets/')) {
        const preset = getV4Preset(path.slice('/api/v4/presets/'.length));
        if (preset) return json(res, 200, preset);
        throw httpError(404, 'Preset not found');
      }
      if (path.startsWith('/api/presets/')) {
        const id = path.slice('/api/presets/'.length);
        const song = getPreset(id);
        if (song) return json(res, 200, { id, song });
        throw httpError(404, 'Preset not found');
      }
      if (path === '/api/song') return json(res, 200, await getState());
      if (path === '/api/events' && req.method === 'GET') {
        if (clients.size >= 64) throw httpError(503, 'Too many studio event streams');
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
          ...ISOLATION_HEADERS,
        });
        clients.add(res);
        res.once('close', () => clients.delete(res));
        writeEvent(res, `retry: 1500\nevent: ready\ndata: ${JSON.stringify({ revision: state.revision })}\n\n`);
        const last = req.headers['last-event-id'];
        if ((last && last !== eventId()) || (!last && url.searchParams.get('current') === '1')) writeEvent(res, songEvent());
        return;
      }
      if (path === '/api/events') throw httpError(405, 'Use GET for the event stream');
      if (!path.startsWith('/api/') && await serveStatic(res, path)) return;
    } else if (req.method === 'POST') {
      if (path === '/api/v4/prompt') {
        const body = await readJson(req);
        try {
          const prompt = buildLlmPrompt(body);
          return json(res, 200, { prompt, charCount: prompt.length, estimatedTokens: Math.ceil(Buffer.byteLength(prompt) / 4) });
        } catch (error) {
          if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
          throw httpError(422, error.message);
        }
      }
      if (path === '/api/v4/validate') {
        const body = await readJson(req);
        let input = body.song;
        let syntaxError;
        if (Object.hasOwn(body, 'text')) {
          try { input = extractJsonFromText(body.text); }
          catch (error) { syntaxError = error.message; }
        }
        const result = validateAndNormalizeV4Song(input);
        if (syntaxError) Object.assign(result, { valid: false, song: null, errors: [syntaxError] });
        return json(res, result.valid ? 200 : 422, {
          ...result, feedbackPrompt: buildFeedbackPrompt(body.text ?? body.song, result, body.audioMetrics),
        });
      }
      if (path === '/api/validate') {
        const validation = validateAndNormalizeSong(songInput(await readJson(req)));
        return json(res, validation.valid ? 200 : 422, validation);
      }
      if (path === '/api/analyze') {
        const body = await readJson(req);
        const { song } = checked(songInput(body, state.song));
        return json(res, 200, await analyze(song, { renderAudio: body.renderAudio, sampleRate: body.sampleRate }));
      }
      if (path === '/api/song') return json(res, 200, await setSong(await readJson(req)));
      if (path === '/api/render/wav' || path === '/api/render/midi') {
        return render(res, await readJson(req), url, path.split('/').at(-1));
      }
    } else throw httpError(405, 'Use GET, HEAD, or POST');
    throw httpError(404, 'Not found');
  }

  const server = createServer((req, res) => {
    route(req, res).catch((error) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy(error);
      if (!error.statusCode) logError(error);
      json(res, error.statusCode ?? 500, error.validation ?? { error: error.statusCode ? error.message : 'Internal server error' });
    });
  });
  const heartbeat = setInterval(() => {
    for (const client of clients) writeEvent(client, ': heartbeat\n\n');
  }, 15000);
  heartbeat.unref();
  const close = server.close.bind(server);
  server.close = (callback) => {
    clearInterval(heartbeat);
    for (const client of clients) client.end();
    jobs.close();
    return close(callback);
  };
  return server;
}

export async function startHttpServer({ host, port, ...options } = {}) {
  const listenHost = studioHost(host);
  const listenPort = studioPort(port);
  const server = createHttpServer(options);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, listenHost, () => {
      server.removeListener('error', reject);
      resolve();
    });
  }).catch((error) => {
    server.close();
    throw error;
  });
  return server;
}

export async function serveFromCli(port) {
  const listenHost = studioHost();
  const server = await startHttpServer({ host: listenHost, port });
  console.log(`ACID-309 studio http://${listenHost}:${server.address().port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await serveFromCli().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

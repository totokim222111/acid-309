import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startHttpServer } from '../src/server/http-server.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(root, '.v4-preview');
const launcher = process.env.ACID309_BROWSER_LAUNCHER || '';
const chrome = resolve(process.env.ACID309_V4_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const sampleRate = 48000;

async function openDebugger(profile, origin, child) {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 150; attempt++) {
    if (child.exitCode !== null || child.signalCode) throw new Error(`Headless browser exited (${child.exitCode ?? child.signalCode}).`);
    try {
      const [port] = (await readFile(portFile, 'utf8')).trim().split(/\r?\n/);
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) }).then((res) => res.json());
      const page = targets.find((target) => target.type === 'page' && target.url.startsWith(origin));
      if (page) return new WebSocket(page.webSocketDebuggerUrl);
    } catch {}
    await sleep(200);
  }
  throw new Error('Chromium debugger did not become ready.');
}

async function connect(ws) {
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
    ws.addEventListener('close', () => reject(new Error('Debugger closed before connecting.')), { once: true });
  });
  const pending = new Map();
  let id = 0;
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const reply = pending.get(message.id);
    if (!reply) {
      if (message.method === 'Runtime.exceptionThrown') console.error('Browser exception:', message.params.exceptionDetails.exception?.description);
      return;
    }
    pending.delete(message.id);
    if (message.error) reply.reject(new Error(message.error.message));
    else reply.resolve(message.result);
  });
  ws.addEventListener('close', () => {
    for (const reply of pending.values()) reply.reject(new Error('Chromium debugger closed.'));
    pending.clear();
  });
  return (method, params = {}, timeout = 180000) => new Promise((resolve, reject) => {
    const request = ++id;
    const timer = setTimeout(() => {
      pending.delete(request);
      reject(new Error(`Chromium debugger timed out on ${method}.`));
    }, timeout);
    pending.set(request, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
    ws.send(JSON.stringify({ id: request, method, params }));
  });
}

async function writeMp3(id, length, evaluate) {
  const temporary = join(output, `${id}.partial.mp3`);
  const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'wav', '-i', 'pipe:0',
    '-ar', String(sampleRate), '-codec:a', 'libmp3lame', '-b:a', '256k', temporary], { windowsHide: true, stdio: ['pipe', 'ignore', 'inherit'] });
  const exit = once(ffmpeg, 'close');
  // A later write or close awaits the failure while the debugger is returning samples.
  exit.catch(() => {});
  let stdinError;
  ffmpeg.stdin.on('error', (error) => { stdinError = error; });
  try {
    const chunkSize = 192 * 1024;
    for (let offset = 0; offset < length; offset += chunkSize) {
      const encoded = await evaluate(`(() => {
        const bytes = globalThis.v4Wav.subarray(${offset}, ${offset + chunkSize});
        let binary = '';
        for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
        return btoa(binary);
      })()`);
      if (stdinError) throw stdinError;
      await new Promise((resolve, reject) => ffmpeg.stdin.write(Buffer.from(encoded, 'base64'), (error) => error ? reject(error) : resolve()));
    }
    ffmpeg.stdin.end();
    const [code, signal] = await exit;
    assert.equal(code, 0, `ffmpeg failed for ${id} (${code ?? signal}).`);
    await rename(temporary, join(output, `${id}.mp3`));
  } finally {
    if (ffmpeg.exitCode === null && !ffmpeg.signalCode) ffmpeg.kill();
    await exit.catch(() => {});
    await rm(temporary, { force: true });
  }
}

await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'chromium-'));
const server = await startHttpServer({ port: 0, host: '127.0.0.1' });
const origin = `http://127.0.0.1:${server.address().port}`;
const chromeArgs = ['--headless=new', '--disable-extensions', '--disable-background-networking',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `${origin}/v4/test-harness.html`];
const browser = launcher
  ? spawn(launcher, [chrome, ...chromeArgs], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] })
  : spawn(chrome, chromeArgs, { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
const browserExit = once(browser, 'exit');
browserExit.catch(() => {});
let socket;
let cdp;
try {
  socket = await Promise.race([openDebugger(profile, origin, browser), browserExit.then(([code]) => {
    throw new Error(`Headless browser exited (${code}).`);
  })]);
  cdp = await connect(socket);
  await cdp('Runtime.enable');
  const evaluate = async (expression) => {
    const response = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const capabilities = await evaluate(`(async () => {
    globalThis.v4Engine = await import('/v4/vendor/v4-engine.bundle.js');
    globalThis.v4Schema = await import('/v4-core/v4-schema.js');
    v4Engine.initV4Engine();
    return { isolated: crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer === 'function' };
  })()`);
  assert.deepEqual(capabilities, { isolated: true, sharedArrayBuffer: true });
  console.log(JSON.stringify({ crossOriginIsolated: capabilities.isolated }));
  const { presets } = await fetch(`${origin}/api/v4/presets`).then((res) => res.json());
  assert.deepEqual(presets.map(({ id }) => id), [
    'sample-a', 'sample-b', 'sample-c',
  ]);
  const smoke = await evaluate(`(async () => {
    const check = async (tracks, lanes) => {
      const { valid, song, errors } = v4Schema.validateAndNormalizeV4Song({
        title: 'Device verification', bpm: 154, key: 'C', scale: 'major', tracks,
        patterns: { demo: { tracks: lanes } }, arrangement: [{ bars: 2, pattern: 'demo' }],
      });
      if (!valid) throw new Error(errors.join(' '));
      return v4Engine.renderV4Song(song);
    };
    v4Engine.initV4Engine({ sf2Url: '/v4/missing-default.sf2' });
    const openDawChecks = [];
    for (const [instrument, preset] of [['phase', 'glassLead'], ['guitar'], ['korpus', 'marimba']]) {
      const rendered = await check(
        [{ id: 'solo', engine: 'opendaw', instrument, volume: -5, params: preset ? { preset } : {} }],
        { solo: [{ step: 0, note: 'C4', len: 5, vel: .92 }, { step: 8, note: 'G4', len: 6 }] },
      );
      openDawChecks.push({ instrument, audible: rendered.metrics.peakDbfs > -60 && Number.isFinite(rendered.metrics.lufs),
        lazySf2: rendered.sf2Stem === null, project: rendered.projectBuffer instanceof ArrayBuffer });
    }
    const bank = await fetch('/v4/vendor/soundfonts/GeneralUser-GS.sf2').then((response) => response.arrayBuffer());
    const loaded = v4Engine.loadCustomSoundfont(bank, 'GeneralUser GS verification bank');
    const sf2Only = await check(
      [{ id: 'solo', engine: 'sf2', preset: 'custom', bank: 8, program: 38, isDrum: false, drive: .2 }],
      { solo: [{ step: 0, note: 'C3', len: 4, slide: true }, { step: 4, note: 'E3', len: 4 }] },
    );
    v4Engine.loadCustomSoundfont(null);
    v4Engine.initV4Engine();
    return { openDawChecks, customPresets: loaded.presetCount,
      customAudible: sf2Only.metrics.peakDbfs > -60 && Number.isFinite(sf2Only.metrics.lufs),
      sf2Only: sf2Only.opendawStem === null && sf2Only.projectBuffer === null };
  })()`);
  assert.deepEqual(smoke.openDawChecks, ['phase', 'guitar', 'korpus'].map((instrument) =>
    ({ instrument, audible: true, lazySf2: true, project: true })));
  assert.deepEqual([smoke.customPresets, smoke.customAudible, smoke.sf2Only], [287, true, true]);
  const failures = [];
  for (const { id, bpm, bars } of presets) {
    try {
      const report = await evaluate(`(async () => {
        const { song } = await fetch('/api/v4/presets/' + ${JSON.stringify(id)}).then((response) => response.json());
        const verified = v4Schema.validateAndNormalizeV4Song(song);
        if (!verified.valid || verified.warnings.length) throw new Error(JSON.stringify(verified));
        const rendered = await v4Engine.renderV4Song(verified.song, { sampleRate: ${sampleRate} });
        function peak(stem) {
          if (!stem) throw new Error('Missing stem');
          let peak = 0;
          for (const channel of stem) for (const sample of channel) {
            if (!Number.isFinite(sample)) throw new Error('Non-finite audio sample');
            peak = Math.max(peak, Math.abs(sample));
          }
          return peak;
        }
        const opendawPeak = peak(rendered.opendawStem);
        const sf2Peak = peak(rendered.sf2Stem);
        peak(rendered.master);
        globalThis.v4Wav = v4Engine.encodeStereoWav(...rendered.master, rendered.sampleRate, 24);
        return { durationSec: rendered.durationSec, opendawPeak, sf2Peak,
          masterLufs: rendered.metrics.lufs, masterPeakDbfs: rendered.metrics.peakDbfs,
          clipped: rendered.metrics.clipped, frames: rendered.frames,
          projectBytes: rendered.projectBuffer?.byteLength, wavBytes: v4Wav.length };
      })()`);
      const { durationSec, opendawPeak, sf2Peak, masterLufs, masterPeakDbfs } = report;
      console.log(JSON.stringify({ id, durationSec, opendawPeak, sf2Peak, masterLufs, masterPeakDbfs }));
      await writeMp3(id, report.wavBytes, evaluate);
      const checks = [
        [Math.abs(durationSec - bars * 240 / bpm) < 1e-9 && report.frames === Math.ceil(durationSec * sampleRate), 'incorrect duration or frame count'],
        [report.projectBytes > 0, 'missing openDAW project'],
        [opendawPeak > .25, `openDAW peak ${opendawPeak} ≤ 0.25`],
        [sf2Peak > .15, `SF2 peak ${sf2Peak} ≤ 0.15`],
        [Number.isFinite(masterLufs) && masterLufs >= -16 && masterLufs <= -6.5, `LUFS ${masterLufs} outside [-16, -6.5]`],
        [Number.isFinite(masterPeakDbfs) && masterPeakDbfs <= -.1 && !report.clipped, `master peak ${masterPeakDbfs} exceeds -0.1 dBFS or clipping detected`],
      ];
      failures.push(...checks.filter(([pass]) => !pass).map(([, error]) => `${id}: ${error}`));
    } catch (error) {
      failures.push(`${id}: ${error.message}`);
    }
  }
  if (failures.length) throw new Error(failures.join('\n'));
} finally {
  if (cdp && socket?.readyState === WebSocket.OPEN) await cdp('Browser.close', {}, 2000).catch(() => {});
  socket?.close();
  if (browser.exitCode === null && !browser.signalCode) browser.kill();
  await browserExit.catch(() => {});
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (dirname(profile) === output && basename(profile).startsWith('chromium-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

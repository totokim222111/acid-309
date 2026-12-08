#!/usr/bin/env node
/**
 * ACID-309 v4 Ultra-Lean Local Offline Stdio MCP Server (3 tools only!)
 * Shared by Antigravity, Claude Code, and Codex (GPT).
 *
 * Idle footprint: ~35 MB RAM, 0.0% CPU (lazy-loads Chromium & ephemeral dist-pages server only during acid309_render).
 * Tools:
 *   1. acid309_spec     - Get acid309.v4 composition prompt, natural-language revision prompt, or sample A/B/C JSON
 *   2. acid309_validate - Instant (<5ms) offline schema validation & normalization with Korean diagnostics
 *   3. acid309_render   - Offline-first 48kHz WAV / 192kbps MP3 / MIDI / .od render via isolated Chromium
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { V4_PRESETS } from '../src/v4/v4-presets.js';
import { buildLlmPrompt, buildRevisionPrompt } from '../src/v4/v4-prompt.js';
import { buildFeedbackPrompt, extractJsonFromText, validateAndNormalizeV4Song } from '../src/v4/v4-schema.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST_PAGES = path.join(ROOT, 'dist-pages');
const RENDER_SCRIPT = process.env.ACID309_RENDER_SCRIPT || path.join(ROOT, 'scripts', 'render-v4-headless.py');

const SERVER_INFO = { name: 'acid309', version: '4.1.0' };

const TOOLS = [
  {
    name: 'acid309_spec',
    description:
      'Get the ACID-309 v4 JSON composition specification prompt (openDAW synths/drums + SpessaSynth GeneralUser-GS.sf2), a natural-language revision prompt for an existing song, or one of the 3 built-in sample songs (sample-a, sample-b, sample-c). Offline & instant.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['compose', 'revise', 'preset'],
          description: 'compose (default): composition spec prompt; revise: build revision prompt from current_json + revision_request; preset: return sample JSON.',
        },
        bars: { type: 'integer', minimum: 2, maximum: 128, description: 'Target length in bars (compose mode, default 16).' },
        target_seconds: { type: 'number', minimum: 3, maximum: 768, description: 'Target duration in seconds (compose mode; overrides bars if set).' },
        description: { type: 'string', description: 'Natural-language music request (compose mode).' },
        include_example: { type: 'boolean', description: 'Embed valid 8-bar hybrid JSON example (default true).' },
        current_json: { type: 'string', description: 'Current acid309.v4 JSON string (required when mode="revise").' },
        revision_request: { type: 'string', description: 'Natural-language changes to apply (required when mode="revise").' },
        preset_id: { type: 'string', enum: ['sample-a', 'sample-b', 'sample-c'], description: 'Preset ID when mode="preset".' },
      },
    },
  },
  {
    name: 'acid309_validate',
    description:
      'Validate and normalize an acid309.v4 JSON string (also extracts JSON from fenced markdown/prose) offline in <5ms. Returns diagnostics, track/bar/note summary, and Korean fix feedback if invalid.',
    inputSchema: {
      type: 'object',
      required: ['json_text'],
      properties: {
        json_text: { type: 'string', description: 'Raw or fenced acid309.v4 JSON text.' },
      },
    },
  },
  {
    name: 'acid309_render',
    description:
      'Render an acid309.v4 JSON score to 192kbps stereo MP3, 48kHz stereo WAV, MIDI, and/or .od files 100% offline using local dist-pages + isolated headless Chromium (falls back to https://acid309.pages.dev/ if offline=false). Returns file paths, byte sizes, LUFS, and true-peak dBTP.',
    inputSchema: {
      type: 'object',
      required: ['out_dir'],
      properties: {
        json_text: { type: 'string', description: 'acid309.v4 JSON string (provide json_text or json_path).' },
        json_path: { type: 'string', description: 'Path to a local acid309.v4 JSON file.' },
        out_dir: { type: 'string', description: 'Directory where rendered audio files will be saved.' },
        name: { type: 'string', description: 'Output filename stem without extension (defaults to song title).' },
        formats: {
          type: 'array',
          items: { type: 'string', enum: ['mp3', 'wav', 'midi', 'od'] },
          description: 'Formats to export (default ["mp3"]).',
        },
        od_vol: { type: 'integer', minimum: 0, maximum: 150, description: 'Optional openDAW stem volume % (default 100).' },
        sf2_vol: { type: 'integer', minimum: 0, maximum: 150, description: 'Optional SF2 stem volume % (default 100).' },
        od_mute: { type: 'boolean', description: 'Mute openDAW stem before export.' },
        sf2_mute: { type: 'boolean', description: 'Mute SF2 stem before export.' },
        offline: { type: 'boolean', description: 'Render offline from local dist-pages (default true). Set false to force https://acid309.pages.dev/.' },
      },
    },
  },
];

function validateInputText(text) {
  let extracted;
  try {
    extracted = extractJsonFromText(String(text || ''));
  } catch (err) {
    return {
      valid: false,
      errors: [err.message],
      warnings: [],
      feedback_prompt: buildFeedbackPrompt({ errors: [err.message], warnings: [] }),
      summary: null,
      song: null,
    };
  }
  const res = validateAndNormalizeV4Song(extracted);
  const s = res.song;
  const totalBars = s ? s.arrangement.reduce((a, sec) => a + sec.bars, 0) : 0;
  const durationSec = s ? +(totalBars * 4 * 60 / s.bpm).toFixed(2) : 0;
  return {
    valid: res.valid,
    errors: res.errors || [],
    warnings: res.warnings || [],
    feedback_prompt: res.valid ? '' : buildFeedbackPrompt(res),
    summary: s
      ? {
          title: s.title,
          bpm: s.bpm,
          key: s.key,
          scale: s.scale,
          bars: totalBars,
          duration_sec: durationSec,
          tracks: s.tracks.length,
          opendaw_tracks: s.tracks.filter((t) => t.engine === 'opendaw').length,
          sf2_tracks: s.tracks.filter((t) => t.engine === 'sf2').length,
          sections: s.arrangement.map((sec) => `${sec.name}(${sec.bars}B)`),
        }
      : null,
    song: s,
  };
}

function runPythonRender(argsList, timeoutMs = 150000) {
  return new Promise((resolve, reject) => {
    const child = spawn('python', argsList, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error(`Render timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function handleToolCall(name, args = {}) {
  if (name === 'acid309_spec') {
    const mode = args.mode || 'compose';
    if (mode === 'preset') {
      const id = args.preset_id || 'sample-a';
      const hit = V4_PRESETS.find((p) => p.id === id) || V4_PRESETS[0];
      return {
        content: [{ type: 'text', text: JSON.stringify({ id: hit.id, label: hit.label, song: hit.song }, null, 2) }],
      };
    }
    if (mode === 'revise') {
      const check = validateInputText(args.current_json || '');
      if (!check.valid || !check.song) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid current_json', details: check.errors }, null, 2) }],
        };
      }
      const prompt = buildRevisionPrompt(check.song, args.revision_request || '전체적으로 더 생동감 있게 다듬어줘.');
      return { content: [{ type: 'text', text: prompt }] };
    }
    const useSeconds = Number.isFinite(args.target_seconds);
    const prompt = buildLlmPrompt({
      lengthMode: useSeconds ? 'seconds' : 'bars',
      bars: useSeconds ? 16 : (Number.isInteger(args.bars) ? args.bars : 16),
      targetSeconds: useSeconds ? args.target_seconds : null,
      description: args.description || '원하는 장르와 분위기에 맞춰 acid309.v4 JSON 곡을 작성하세요.',
      includeExample: args.include_example !== false,
    });
    return { content: [{ type: 'text', text: prompt }] };
  }

  if (name === 'acid309_validate') {
    const check = validateInputText(args.json_text);
    const { song, ...publicResult } = check;
    return {
      isError: !check.valid,
      content: [{ type: 'text', text: JSON.stringify(publicResult, null, 2) }],
    };
  }

  if (name === 'acid309_render') {
    let rawText = args.json_text;
    if (!rawText && args.json_path) {
      rawText = fs.readFileSync(args.json_path, 'utf8');
    }
    if (!rawText) {
      return { isError: true, content: [{ type: 'text', text: 'Provide either json_text or json_path.' }] };
    }
    const check = validateInputText(rawText);
    if (!check.valid || !check.song) {
      const { song, ...publicResult } = check;
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ stage: 'validation', ...publicResult }, null, 2) }],
      };
    }
    const formats = Array.isArray(args.formats) && args.formats.length ? args.formats : ['mp3'];
    const tmpFile = path.join(os.tmpdir(), `acid309-mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
    fs.writeFileSync(tmpFile, JSON.stringify(check.song), 'utf8');
    try {
      const pyArgs = [
        RENDER_SCRIPT,
        '--json', tmpFile,
        '--out-dir', String(args.out_dir),
        '--format', formats.join(','),
      ];
      if (args.name) pyArgs.push('--name', String(args.name));
      if (args.offline === false) {
        pyArgs.push('--online');
      } else if (fs.existsSync(path.join(DIST_PAGES, 'index.html'))) {
        pyArgs.push('--static-dir', DIST_PAGES);
      }
      if (Number.isFinite(args.od_vol)) pyArgs.push('--od-vol', String(Math.round(args.od_vol)));
      if (Number.isFinite(args.sf2_vol)) pyArgs.push('--sf2-vol', String(Math.round(args.sf2_vol)));
      if (args.od_mute) pyArgs.push('--od-mute');
      if (args.sf2_mute) pyArgs.push('--sf2-mute');

      const { code, stdout, stderr } = await runPythonRender(pyArgs);
      if (code !== 0) {
        return {
          isError: true,
          content: [{ type: 'text', text: (stdout || stderr || `Renderer exited with code ${code}`).trim() }],
        };
      }
      return { content: [{ type: 'text', text: stdout.trim() }] };
    } finally {
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  // Notifications (no id) require no response
  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      const protocolVersion = params?.protocolVersion || '2024-11-05';
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
    }
    if (method === 'ping') {
      return send({ jsonrpc: '2.0', id, result: {} });
    }
    if (method === 'tools/list') {
      return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    }
    if (method === 'tools/call') {
      const out = await handleToolCall(params?.name, params?.arguments || {});
      return send({ jsonrpc: '2.0', id, result: out });
    }
    return send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    return send({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || String(err) },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleMessage(parsed);
  } catch {}
});

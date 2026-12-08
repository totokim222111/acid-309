import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getComposingGuide, COMPOSING_GUIDE_MARKDOWN } from '../docs/composing-guide.js';
import { exportMidi } from '../audio/midi-exporter.js';
import { outputName, saveRender } from '../audio/render-files.js';
import { getPreset, listPresets } from '../schema/presets.js';
import { requireSong, SONG_JSON_SCHEMA, validateAndNormalizeSong } from '../schema/song-schema.js';
import { SAMPLE_RATE_RANGE } from '../dsp/settings.js';
import { createAudioJobs } from '../server/audio-jobs.js';
import { loadSongToStudio } from '../server/studio-client.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LIST_LIMIT = 2 * 1024 * 1024;
const songField = { ...SONG_JSON_SCHEMA };
delete songField.$id;
delete songField.$schema;
const sampleRate = { type: 'integer', minimum: SAMPLE_RATE_RANGE[0], maximum: SAMPLE_RATE_RANGE[1] };
const renderAudio = { type: 'boolean', default: true };
const optionsSchema = { song: songField, sampleRate, renderAudio };
const tool = (name, description, properties = {}, required = []) => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
});

const TOOLS = [
  tool('get_composing_guide', '한국어 작곡 가이드, 송 JSON Schema, 완전한 32마디 예시를 반환합니다.'),
  tool('list_presets', '세 내장곡의 ID, BPM, 스케일, 마디 수를 반환합니다.'),
  tool('get_preset', '지정한 내장곡을 불러옵니다.', { id: { type: 'string' } }, ['id']),
  tool('validate_song', '곡을 검사하고 정규화합니다. 오류별 JSON 경로와 수정 힌트를 반환합니다.', { song: songField }, ['song']),
  tool('analyze_song', '편곡 진단과 렌더링한 오디오의 음량, 트루피크, 대역 에너지, 수정 힌트를 반환합니다.', optionsSchema, ['song']),
  tool('render_song', '곡을 로컬 renders 폴더의 PCM WAV 또는 Format 1 MIDI 파일로 저장합니다.', {
    song: songField, format: { enum: ['wav', 'midi'], default: 'wav' }, sampleRate,
    bitDepth: { enum: [16, 24], default: 16 }, filename: { type: 'string' },
    startBar: { type: 'integer', minimum: 1, maximum: 128 }, endBar: { type: 'integer', minimum: 1, maximum: 128 },
  }, ['song']),
  tool('load_song_to_studio', '곡을 검증하고 로컬 스튜디오로 전송합니다. 서버가 꺼져 있어도 검증 및 분석 결과를 반환합니다.', optionsSchema, ['song']),
];

const RESOURCES = [
  { uri: 'acid309://guide', name: 'ACID-309 Composing Guide', mimeType: 'text/markdown' },
  { uri: 'acid309://schema', name: 'ACID-309 Song JSON Schema', mimeType: 'application/schema+json' },
  { uri: 'acid309://presets/acid-warehouse-134', name: 'Acid Warehouse 134', mimeType: 'application/json' },
];

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const invalid = (message) => new RpcError(-32602, message);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkArguments(def, args) {
  if (!record(args)) throw invalid('Tool arguments must be an object');
  const schema = def.inputSchema;
  for (const key of schema.required) if (!Object.hasOwn(args, key)) throw invalid(`Missing argument: ${key}`);
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw invalid(`Unknown argument: ${key}`);
    if (key === 'song') continue;
    const spec = schema.properties[key];
    if ((spec.type === 'integer' && !Number.isInteger(value))
      || (spec.type && spec.type !== 'integer' && typeof value !== spec.type)
      || (spec.enum && !spec.enum.includes(value)) || (spec.minimum !== undefined && (value < spec.minimum || value > spec.maximum))) {
      throw invalid(`Invalid argument: ${key}`);
    }
  }
}

function toolResult(payload, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError };
}

async function runTool(name, args, { jobs, renderDirectory }) {
  const analyze = (song, options) => jobs.run({ action: 'analyze', song, options });
  switch (name) {
    case 'get_composing_guide': return getComposingGuide();
    case 'list_presets': return { presets: listPresets() };
    case 'get_preset': {
      const song = getPreset(args.id);
      if (!song) throw new Error(`Preset not found: ${args.id}`);
      return { id: args.id, song };
    }
    case 'validate_song': return validateAndNormalizeSong(args.song);
    case 'analyze_song': return analyze(requireSong(args.song), { renderAudio: args.renderAudio, sampleRate: args.sampleRate });
    case 'load_song_to_studio': return loadSongToStudio(args.song, { renderAudio: args.renderAudio, sampleRate: args.sampleRate, analyze });
    case 'render_song': {
      const { format = 'wav', filename, song: input, ...options } = args;
      const song = requireSong(input);
      if (format === 'midi' && Object.keys(options).length) throw new Error('MIDI export uses the complete arrangement. WAV options apply to WAV only.');
      const output = outputName(filename, format === 'wav' ? 'wav' : 'mid');
      const audio = format === 'wav' ? await jobs.run({ action: 'wav', song, options, includeAnalysis: true }) : null;
      const bytes = audio?.wav ?? exportMidi(song);
      const path = await saveRender(bytes, output, renderDirectory);
      return { path, bytes: bytes.length, format, ...(audio && { durationSec: audio.durationSec, analysis: audio.analysis }) };
    }
  }
}

function readResource(uri) {
  const resource = RESOURCES.find((entry) => entry.uri === uri);
  if (!resource) throw new RpcError(-32002, 'Resource not found');
  const text = uri === 'acid309://guide' ? COMPOSING_GUIDE_MARKDOWN
    : JSON.stringify(uri === 'acid309://schema' ? SONG_JSON_SCHEMA : getPreset());
  return { contents: [{ uri, mimeType: resource.mimeType, text }] };
}

export async function runMcpServer({ input = process.stdin, output = process.stdout, renderDirectory } = {}) {
  const tasks = createAudioJobs();
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  const pending = new Set();
  let version;
  const emit = (id, result, error) => output.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n');

  async function dispatch(method, params) {
    if (method === 'ping') return {};
    if (method === 'initialize') {
      if (version) throw invalid('Session already initialized');
      if (typeof params.protocolVersion !== 'string') throw invalid('protocolVersion must be a string');
      version = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      return { protocolVersion: version, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'acid309', version: '1.0.0' } };
    }
    if (!version) throw new RpcError(-32002, 'Initialize the MCP session first');
    switch (method) {
      case 'tools/list': return { tools: TOOLS };
      case 'resources/list': return { resources: RESOURCES };
      case 'resources/templates/list': return { resourceTemplates: [] };
      case 'resources/read':
        if (typeof params.uri !== 'string') throw invalid('uri must be a string');
        return readResource(params.uri);
      case 'tools/call': {
        const def = TOOLS.find(({ name }) => name === params.name);
        if (!def) throw invalid('Unknown tool');
        const args = params.arguments === undefined ? {} : params.arguments;
        checkArguments(def, args);
        try {
          const payload = await runTool(def.name, args, { jobs: tasks, renderDirectory });
          const result = toolResult(payload, payload.valid === false || payload.validation?.valid === false);
          if (version === '2024-11-05' || version === '2025-03-26') delete result.structuredContent;
          return result;
        } catch (error) {
          const result = toolResult(error.validation ?? { error: error.message }, true);
          if (version === '2024-11-05' || version === '2025-03-26') delete result.structuredContent;
          return result;
        }
      }
      default: throw new RpcError(-32601, 'Method not found');
    }
  }

  async function handle(line) {
    let id = null;
    try {
      if (!line.trim()) return;
      if (Buffer.byteLength(line) > LIST_LIMIT) throw new RpcError(-32600, 'Request exceeds 2 MiB');
      let message;
      try { message = JSON.parse(line); } catch { throw new RpcError(-32700, 'Parse error'); }
      const hasId = record(message) && Object.hasOwn(message, 'id');
      const validId = typeof message?.id === 'string' || Number.isSafeInteger(message?.id);
      if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || (hasId && !validId)) {
        throw new RpcError(-32600, 'Invalid Request');
      }
      if (!hasId) return;
      id = message.id;
      const params = message.params === undefined ? {} : message.params;
      if (!record(params)) throw invalid('params must be an object');
      emit(id, await dispatch(message.method, params));
    } catch (error) {
      const failure = error instanceof RpcError ? error : new RpcError(-32603, 'Internal error');
      emit(id, null, { code: failure.code, message: failure.message });
    }
  }

  for await (const line of lines) {
    if (pending.size >= 64) await Promise.race(pending);
    const task = handle(line).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.allSettled(pending);
  tasks.close();
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runMcpServer().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

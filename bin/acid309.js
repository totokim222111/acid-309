#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeRenderedSong, analyzeSong } from '../src/analysis/feedback.js';
import { exportMidi } from '../src/audio/midi-exporter.js';
import { outputName, saveRender, writeNewRender } from '../src/audio/render-files.js';
import { renderWav } from '../src/audio/wav-renderer.js';
import { COMPOSING_GUIDE_MARKDOWN, getComposingGuide } from '../src/docs/composing-guide.js';
import { runMcpServer } from '../src/mcp/mcp-server.js';
import { getPreset } from '../src/schema/presets.js';
import { validateAndNormalizeSong } from '../src/schema/song-schema.js';
import { serveFromCli } from '../src/server/http-server.js';
import { loadSongToStudio } from '../src/server/studio-client.js';

const USAGE = `Usage: node bin/acid309.js <command>

  serve [--port PORT]
  validate <file|preset|->
  analyze <file|preset|-> [--no-audio] [--sample-rate HZ]
  render <file|preset|-> [--format wav|midi] [--out PATH]
         [--bit-depth 16|24] [--sample-rate HZ] [--start-bar N] [--end-bar N]
  load <file|preset|-> [--no-audio] [--sample-rate HZ]
  guide [--json]
  mcp

  --preset ID can replace the positional song input. A dash reads JSON from stdin.
`;

const string = { type: 'string' };
const flag = { type: 'boolean' };
const printJson = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');

function parse(args, options = {}, positional = false) {
  return parseArgs({ args, options, allowPositionals: positional });
}

function optionalNumber(value, name) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`--${name} requires an integer.`);
  return Number(value);
}

async function readSong(values, positionals) {
  if (positionals.length > 1 || (values.preset && positionals.length)) throw new Error('Provide one file, preset ID, or stdin input.');
  const path = values.preset ?? positionals[0];
  if (!path) throw new Error('Provide a song JSON file, preset ID, or - for stdin.');
  const preset = getPreset(path);
  if (preset) return preset;
  if (values.preset) throw new Error(`Unknown preset: ${path}`);
  let text;
  if (path === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    text = Buffer.concat(chunks).toString('utf8');
  } else text = await readFile(path, 'utf8');
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

async function main([command, ...args]) {
  if (!command || command === 'help' || command === '--help' || args.includes('--help')) {
    process.stdout.write(USAGE);
    return;
  }
  if (command === 'guide') {
    if (parse(args, { json: flag }).values.json) printJson(getComposingGuide());
    else process.stdout.write(COMPOSING_GUIDE_MARKDOWN);
    return;
  }
  if (command === 'serve') {
    const { values } = parse(args, { port: string });
    await serveFromCli(optionalNumber(values.port, 'port'));
    return;
  }
  if (command === 'mcp') {
    parse(args);
    await runMcpServer();
    return;
  }
  const options = { preset: string };
  if (command === 'analyze' || command === 'load') Object.assign(options, { 'no-audio': flag, 'sample-rate': string });
  else if (command === 'render') Object.assign(options, {
    format: string, out: string, 'bit-depth': string, 'sample-rate': string, 'start-bar': string, 'end-bar': string,
  });
  else if (command !== 'validate') throw new Error(`Unknown command: ${command}. Use --help.`);
  const { values, positionals } = parse(args, options, true);
  const input = await readSong(values, positionals);
  const validation = validateAndNormalizeSong(input);
  if (command === 'validate' || !validation.valid) {
    printJson(validation);
    if (!validation.valid) process.exitCode = 1;
    return;
  }
  const song = validation.song;
  const sampleRate = optionalNumber(values['sample-rate'], 'sample-rate');
  const renderAudio = !values['no-audio'];
  if (command === 'analyze') return printJson(analyzeSong(song, { sampleRate, renderAudio }));
  if (command === 'load') {
    const result = await loadSongToStudio(input, { sampleRate, renderAudio, analyze: analyzeSong });
    printJson(result);
    if (!result.loaded) process.exitCode = 1;
    return;
  }
  const format = values.format ?? (/\.midi?$/i.test(values.out ?? '') ? 'midi' : 'wav');
  if (format !== 'wav' && format !== 'midi') throw new Error('--format must be wav or midi.');
  const bitDepth = optionalNumber(values['bit-depth'], 'bit-depth');
  const startBar = optionalNumber(values['start-bar'], 'start-bar');
  const endBar = optionalNumber(values['end-bar'], 'end-bar');
  if (format === 'midi' && [sampleRate, bitDepth, startBar, endBar].some((value) => value !== undefined)) {
    throw new Error('MIDI export uses the complete arrangement. WAV options apply to WAV only.');
  }
  const audio = format === 'wav' ? renderWav(song, { sampleRate, bitDepth, startBar, endBar }) : null;
  const bytes = audio?.wav ?? exportMidi(song);
  const path = values.out ? await writeNewRender(resolve(values.out), bytes)
    : await saveRender(bytes, outputName(undefined, format === 'wav' ? 'wav' : 'mid'));
  printJson({ path, bytes: bytes.length, ...(audio && { durationSec: audio.durationSec, analysis: analyzeRenderedSong(song, audio) }) });
}

await main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

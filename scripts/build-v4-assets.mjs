import { copyFile, cp, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sources = process.env.ACID309_V4_VENDOR_SOURCE;
if (!sources) {
  throw new Error('Set ACID309_V4_VENDOR_SOURCE to the directory containing opendaw/ and sf2/ build trees.');
}
const openDawModules = join(sources, 'opendaw', 'node_modules');
const sf2Modules = join(sources, 'sf2', 'node_modules');
const wasmDist = join(openDawModules, '@opendaw', 'studio-core-wasm', 'dist');
const vendor = join(root, 'public', 'v4', 'vendor');
const wasm = join(vendor, 'wasm');
const soundfonts = join(vendor, 'soundfonts');

await Promise.all([mkdir(wasm, { recursive: true }), mkdir(soundfonts, { recursive: true })]);
await Promise.all([
  copyFile(join(sources, 'sf2', 'GeneralUser-GS.sf2'), join(soundfonts, 'GeneralUser-GS.sf2')),
  copyFile(join(wasmDist, 'wasm-offline-worker.js'), join(wasm, 'wasm-offline-worker.js')),
  copyFile(join(wasmDist, 'wasm-processor.js'), join(wasm, 'wasm-processor.js')),
  cp(join(wasmDist, 'wasm'), join(wasm, 'wasm'), { recursive: true, filter: (file) => !file.endsWith('.map') }),
]);

const esbuild = join(openDawModules, '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
const args = ['src/v4/browser-engine-entry.js', '--bundle', '--format=esm', '--platform=browser', '--minify',
  `--alias:spessasynth_core=${join(sf2Modules, 'spessasynth_core', 'dist', 'index.js')}`,
  '--outfile=public/v4/vendor/v4-engine.bundle.js'];
const options = { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_PATH: [openDawModules, sf2Modules].join(delimiter) } };
if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/s', '/c',
  `"${[esbuild, ...args].map((arg) => `"${arg}"`).join(' ')}"`], { ...options, windowsVerbatimArguments: true });
else execFileSync(esbuild, args, options);

// Builds a 100% static Cloudflare Pages deployment directory (`dist-pages/`) for ACID-309 v4!
// - Generates `_headers` with COOP/COEP/CORP so SharedArrayBuffer (openDAW Rust/WASM) works on *.pages.dev
// - Splits GeneralUser-GS.sf2 (30.82 MiB) into 2 lossless chunks (< 16 MiB each) under Cloudflare's 25 MiB per-file limit
// - Copies `/v4-core/*.js`, `/css/`, `/v4/`, `/ab-test/`, and `index.html` cleanly
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST = path.join(ROOT, 'dist-pages');
const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB (strictly below Cloudflare Pages' 25 MiB limit)
const PAGES_MAX_FILE = 25 * 1024 * 1024;

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

function copyTree(src, dst, filterFn = () => true) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (!filterFn(s, entry)) continue;
    if (entry.isDirectory()) copyTree(s, d, filterFn);
    else fs.copyFileSync(s, d);
  }
}

// 1. Copy static web assets (skip raw >25MiB .sf2 and test-harness.html)
fs.copyFileSync(path.join(ROOT, 'public/index.html'), path.join(DIST, 'index.html'));
copyTree(path.join(ROOT, 'public/css'), path.join(DIST, 'css'));
copyTree(path.join(ROOT, 'public/ab-test'), path.join(DIST, 'ab-test'));
copyTree(path.join(ROOT, 'public/v4'), path.join(DIST, 'v4'), (full, entry) => {
  if (entry.name === 'test-harness.html') return false;
  if (entry.name.endsWith('.sf2') || entry.name.endsWith('.map')) return false;
  return true;
});

// 2. Copy shared v4 core pure-ESM modules to /v4-core/
copyTree(path.join(ROOT, 'src/v4'), path.join(DIST, 'v4-core'), (_, entry) =>
  entry.name.endsWith('.js') && entry.name !== 'browser-engine-entry.js');

// 3. Split GeneralUser-GS.sf2 cleanly into lossless <16 MiB chunks + sf2-manifest.json
const sf2Src = path.join(ROOT, 'public/v4/vendor/soundfonts/GeneralUser-GS.sf2');
const sf2OutDir = path.join(DIST, 'v4/vendor/soundfonts');
fs.mkdirSync(sf2OutDir, { recursive: true });
const sf2Buf = fs.readFileSync(sf2Src);
const parts = [];
for (let offset = 0, idx = 0; offset < sf2Buf.length; offset += CHUNK_SIZE, idx++) {
  const partName = `GeneralUser-GS.sf2.part${idx}`;
  const slice = sf2Buf.subarray(offset, Math.min(sf2Buf.length, offset + CHUNK_SIZE));
  fs.writeFileSync(path.join(sf2OutDir, partName), slice);
  parts.push(partName);
}
fs.writeFileSync(path.join(sf2OutDir, 'sf2-manifest.json'), JSON.stringify({
  name: 'GeneralUser-GS.sf2',
  totalBytes: sf2Buf.length,
  parts,
}, null, 2));

// 4. Write static-mode config & Cloudflare Pages _headers (COOP/COEP for SharedArrayBuffer!)
fs.writeFileSync(path.join(DIST, 'v4-static-config.json'), JSON.stringify({
  staticMode: true,
  githubUrl: 'https://github.com/totokim222111/acid-309',
  sf2Manifest: '/v4/vendor/soundfonts/sf2-manifest.json',
}, null, 2));

fs.writeFileSync(path.join(DIST, '_headers'), [
  '/*',
  '  Cross-Origin-Opener-Policy: same-origin',
  '  Cross-Origin-Embedder-Policy: require-corp',
  '  Cross-Origin-Resource-Policy: same-origin',
  '  X-Content-Type-Options: nosniff',
  '',
  '/v4/vendor/*',
  '  Cache-Control: public, max-age=31536000, immutable',
  '',
  '/css/*',
  '  Cache-Control: public, max-age=86400',
  '',
  '/ab-test/audio/*',
  '  Cache-Control: public, max-age=86400',
  '',
].join('\n'));

// 5. Verify ZERO files exceed Cloudflare Pages' 25 MiB limit
let fileCount = 0;
let totalBytes = 0;
let maxFile = { name: '', bytes: 0 };
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else {
      const sz = fs.statSync(full).size;
      fileCount++;
      totalBytes += sz;
      if (sz > maxFile.bytes) maxFile = { name: path.relative(DIST, full), bytes: sz };
      if (sz > PAGES_MAX_FILE) {
        throw new Error(`File exceeds Cloudflare Pages 25 MiB limit: ${full} (${sz} bytes)`);
      }
    }
  }
}
walk(DIST);

console.log(`Built dist-pages cleanly: ${fileCount} files, ${(totalBytes / 1048576).toFixed(2)} MiB total`);
console.log(`SF2 split into ${parts.length} parts (${parts.join(', ')}) — largest file: ${maxFile.name} (${(maxFile.bytes / 1048576).toFixed(2)} MiB < 25 MiB)`);

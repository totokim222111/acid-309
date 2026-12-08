// Browser-local storage for ACID-309 v4:
// 1. IndexedDB work history (past LLM JSON songs + prompts, with localStorage fallback)
// 2. localStorage prompt/editor draft auto-save
// 3. Cache API persistent SF2 SoundFont binary cache + 2-part chunk loader (for Cloudflare Pages 25 MiB limit!)

const DB_NAME = 'acid309_v4_workspace';
const DB_VERSION = 1;
const STORE_WORKS = 'works';
const DRAFT_KEY = 'acid309_v4_draft_v2';
const FALLBACK_WORKS_KEY = 'acid309_v4_works_fallback_v1';
const SF2_CACHE_NAME = 'acid309-v4-sf2-cache-v1';
const SF2_CACHE_KEY = 'https://acid309.local/soundfonts/GeneralUser-GS.sf2';
const MAX_WORKS = 50;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_WORKS)) {
          const store = db.createObjectStore(STORE_WORKS, { keyPath: 'id' });
          store.createIndex('savedAt', 'savedAt', { unique: false });
          store.createIndex('fingerprint', 'fingerprint', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function loadFallbackWorks() {
  try {
    const arr = JSON.parse(localStorage.getItem(FALLBACK_WORKS_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveFallbackWorks(list) {
  try { localStorage.setItem(FALLBACK_WORKS_KEY, JSON.stringify(list.slice(0, MAX_WORKS))); } catch {}
}

export async function listSavedWorks() {
  const db = await openDb();
  if (!db) {
    return loadFallbackWorks().sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_WORKS, 'readonly');
      const req = tx.objectStore(STORE_WORKS).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        rows.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        resolve(rows);
      };
      req.onerror = () => resolve(loadFallbackWorks());
    } catch {
      resolve(loadFallbackWorks());
    }
  });
}

export async function saveWorkRecord(record) {
  const canonical = record.jsonText || '';
  const fingerprint = record.fingerprint || hashString(`${record.title || ''}|${canonical}`);
  const now = Date.now();
  const existing = await listSavedWorks();
  const match = existing.find((w) => w.fingerprint === fingerprint);
  const entry = {
    id: match?.id || `w_${now}_${Math.random().toString(36).slice(2, 7)}`,
    fingerprint,
    title: record.title || '무제 트랙',
    bpm: record.bpm ?? 120,
    key: record.key || 'C',
    scale: record.scale || 'minor',
    bars: record.bars ?? 16,
    durationSec: record.durationSec ?? 0,
    trackCount: record.trackCount ?? 0,
    lufs: Number.isFinite(record.lufs) ? +record.lufs.toFixed(1) : null,
    promptDesc: (record.promptDesc || '').slice(0, 600),
    jsonText: canonical,
    source: record.source || 'llm',
    savedAt: now,
  };

  const db = await openDb();
  if (!db) {
    const next = [entry, ...existing.filter((w) => w.id !== entry.id)].slice(0, MAX_WORKS);
    saveFallbackWorks(next);
    return entry;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_WORKS, 'readwrite');
      const store = tx.objectStore(STORE_WORKS);
      store.put(entry);
      // Trim oldest beyond MAX_WORKS
      const allAfter = [entry, ...existing.filter((w) => w.id !== entry.id)];
      if (allAfter.length > MAX_WORKS) {
        for (const old of allAfter.slice(MAX_WORKS)) {
          store.delete(old.id);
        }
      }
      tx.oncomplete = () => resolve(entry);
      tx.onerror = () => resolve(entry);
    } catch {
      resolve(entry);
    }
  });
}

export async function deleteWorkRecord(id) {
  const db = await openDb();
  if (!db) {
    saveFallbackWorks(loadFallbackWorks().filter((w) => w.id !== id));
    return;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_WORKS, 'readwrite');
      tx.objectStore(STORE_WORKS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearAllWorks() {
  const db = await openDb();
  saveFallbackWorks([]);
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_WORKS, 'readwrite');
      tx.objectStore(STORE_WORKS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// Draft auto-save in localStorage
export function loadDraft() {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

export function saveDraft(patch) {
  try {
    const prev = loadDraft() || {};
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...prev, ...patch, updatedAt: Date.now() }));
  } catch {}
}

// Persistent Cache API loader for GeneralUser-GS.sf2 (supports both single file and Cloudflare Pages 2-part chunks!)
async function fetchWithProgress(url, onBytes) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${url}`);
  if (!resp.body) {
    const buf = await resp.arrayBuffer();
    onBytes?.(buf.byteLength);
    return new Uint8Array(buf);
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onBytes?.(loaded);
  }
  const merged = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return merged;
}

export async function loadCachedDefaultSoundfont({
  singleUrl = '/v4/vendor/soundfonts/GeneralUser-GS.sf2',
  manifestUrl = '/v4/vendor/soundfonts/sf2-manifest.json',
  onProgress,
} = {}) {
  // 1. Check browser Cache API first (instant ~40ms revisit!)
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(SF2_CACHE_NAME);
      const hit = await cache.match(SF2_CACHE_KEY);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength > 10_000_000) {
          onProgress?.(1, 'SF2 브라우저 캐시 로드 완료');
          return { buffer: buf, fromCache: true, name: 'GeneralUser-GS.sf2' };
        }
      }
    } catch {}
  }

  // 2. Check if chunked SF2 manifest exists (Cloudflare Pages 25 MiB limit compliant)
  let manifest = null;
  try {
    const mResp = await fetch(manifestUrl, { cache: 'no-store' });
    if (mResp.ok) {
      const parsed = await mResp.json();
      if (Array.isArray(parsed?.parts) && parsed.parts.length > 0) manifest = parsed;
    }
  } catch {}

  let finalBytes;
  if (manifest) {
    const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
    const total = Number(manifest.totalBytes) || 32_319_396;
    const perPart = new Array(manifest.parts.length).fill(0);
    const report = () => {
      const sum = perPart.reduce((a, b) => a + b, 0);
      const frac = Math.min(0.99, sum / total);
      onProgress?.(frac, `SF2 사운드폰트 다운로드 중… ${(sum / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
    };
    const buffers = await Promise.all(manifest.parts.map((part, idx) =>
      fetchWithProgress(`${baseDir}${part}`, (loaded) => { perPart[idx] = loaded; report(); })));
    const totalLen = buffers.reduce((a, b) => a + b.byteLength, 0);
    finalBytes = new Uint8Array(totalLen);
    let offset = 0;
    for (const b of buffers) {
      finalBytes.set(b, offset);
      offset += b.byteLength;
    }
  } else {
    const estTotal = 32_319_396;
    finalBytes = await fetchWithProgress(singleUrl, (loaded) => {
      onProgress?.(Math.min(0.99, loaded / estTotal), `SF2 사운드폰트 다운로드 중… ${(loaded / 1048576).toFixed(1)} MB`);
    });
  }

  // 3. Persist assembled SF2 into Cache API for instant future visits
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(SF2_CACHE_NAME);
      await cache.put(SF2_CACHE_KEY, new Response(finalBytes.buffer, {
        headers: { 'Content-Type': 'application/octet-stream' },
      }));
    } catch {}
  }

  onProgress?.(1, 'SF2 사운드폰트 준비 완료 (캐시 저장됨)');
  return { buffer: finalBytes.buffer, fromCache: false, name: 'GeneralUser-GS.sf2' };
}

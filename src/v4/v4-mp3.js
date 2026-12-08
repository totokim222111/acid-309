// Browser & Node pure-ESM 192 kbps stereo MP3 encoder backed by vendored LAME WebAssembly
// (`public/v4/vendor/wasm/mp3.wasm` from wasm-media-encoders 0.7.0, MIT / LAME LGPL).

export const DEFAULT_MP3_BITRATE = 192;

const VALID_BITRATES = new Set([8, 16, 24, 32, 40, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]);
const VALID_SAMPLE_RATES = new Set([8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000]);

const moduleCache = new Map();

async function loadWasmModule(wasmUrl, wasmBytes) {
  if (wasmBytes) {
    return WebAssembly.compile(wasmBytes);
  }
  const key = String(wasmUrl || '/v4/vendor/wasm/mp3.wasm');
  if (!moduleCache.has(key)) {
    const promise = (async () => {
      const resp = await fetch(key);
      if (!resp.ok) throw new Error(`MP3 WASM 로드 실패 (HTTP ${resp.status}): ${key}`);
      const buf = await resp.arrayBuffer();
      return WebAssembly.compile(buf);
    })().catch((err) => {
      moduleCache.delete(key);
      throw err;
    });
    moduleCache.set(key, promise);
  }
  return moduleCache.get(key);
}

function readCString(mem, ptr) {
  const bytes = new Uint8Array(mem.buffer, ptr);
  let end = 0;
  while (end < 128 && bytes[end] !== 0) end++;
  return String.fromCharCode(...bytes.subarray(0, end));
}

function clampChannel(src, out) {
  for (let i = 0; i < out.length; i++) {
    const v = src[i];
    out[i] = v > 1 ? 1 : v < -1 ? -1 : Number.isFinite(v) ? v : 0;
  }
}

/**
 * Encodes stereo Float32Array PCM channels to a constant-bitrate MP3 Uint8Array.
 * Defaults to 192 kbps CBR at the input sample rate (48000 Hz in ACID-309 v4).
 */
export async function encodeStereoMp3(
  left,
  right,
  {
    sampleRate = 48000,
    bitrate = DEFAULT_MP3_BITRATE,
    wasmUrl = '/v4/vendor/wasm/mp3.wasm',
    wasmBytes = null,
    chunkFrames = 48000,
    onProgress = null,
  } = {},
) {
  if (!left || !right) throw new Error('스테레오 좌/우 오디오 버퍼가 필요합니다.');
  if (!VALID_BITRATES.has(bitrate)) throw new Error(`지원하지 않는 MP3 비트레이트: ${bitrate} kbps`);
  if (!VALID_SAMPLE_RATES.has(sampleRate)) throw new Error(`지원하지 않는 샘플레이트: ${sampleRate} Hz`);

  const frames = Math.min(left.length, right.length);
  if (frames === 0) return new Uint8Array(0);

  const mod = await loadWasmModule(wasmUrl, wasmBytes);
  const imports = {
    wasi_snapshot_preview1: {
      proc_exit: (code) => { throw new Error(`MP3 WASM exited (${code})`); },
    },
    env: {
      emscripten_notify_memory_growth: () => {},
    },
  };
  const instance = await WebAssembly.instantiate(mod, imports);
  const exp = instance.exports;
  exp._initialize();

  const mime = readCString(exp.memory, exp.mime_type());
  if (mime !== 'audio/mpeg') {
    throw new Error(`예상치 못한 인코더 MIME 타입: ${mime}`);
  }

  // ABI layout (5 x 32-bit words): [channels:u32, sampleRate:u32, bitrate:i32, vbrQuality:f32(-1=CBR), outputSampleRate:i32]
  const common = new Uint32Array([2, sampleRate]);
  const mp3Params = new Int32Array(3);
  mp3Params[0] = bitrate;
  new Float32Array(mp3Params.buffer)[1] = -1; // disable VBR -> strict CBR bitrate
  mp3Params[2] = sampleRate;

  const paramPtr = exp.malloc(common.byteLength + mp3Params.byteLength);
  if (!paramPtr) throw new Error('MP3 인코더 파라미터 메모리 할당 실패');

  let ref = 0;
  try {
    new Uint32Array(exp.memory.buffer, paramPtr, common.length).set(common);
    new Int32Array(exp.memory.buffer, paramPtr + common.byteLength, mp3Params.length).set(mp3Params);
    ref = exp.enc_init(paramPtr);
    if (!ref) throw new Error('MP3 인코더 초기화 실패');
  } finally {
    exp.free(paramPtr);
  }

  const chunks = [];
  let totalBytes = 0;
  const yieldToUi = typeof window !== 'undefined';

  try {
    const step = Math.max(4096, Math.min(chunkFrames, frames));
    let chunkIdx = 0;
    for (let offset = 0; offset < frames; offset += step) {
      const count = Math.min(step, frames - offset);
      const pcmPtrsAddr = exp.enc_get_pcm(ref, count);
      if (!pcmPtrsAddr) throw new Error('MP3 PCM 버퍼 할당 실패');

      // Re-acquire memory views after any WASM call in case linear memory grew
      const ptrs = new Int32Array(exp.memory.buffer, pcmPtrsAddr, 2);
      const dstL = new Float32Array(exp.memory.buffer, ptrs[0], count);
      const dstR = new Float32Array(exp.memory.buffer, ptrs[1], count);
      clampChannel(left.subarray(offset, offset + count), dstL);
      clampChannel(right.subarray(offset, offset + count), dstR);

      const outLen = exp.enc_encode(ref, count);
      if (outLen < 0) throw new Error(`MP3 인코딩 오류 (${outLen})`);
      if (outLen > 0) {
        const outPtr = exp.enc_get_out_buf(ref);
        const copy = new Uint8Array(outLen);
        copy.set(new Uint8Array(exp.memory.buffer, outPtr, outLen));
        chunks.push(copy);
        totalBytes += outLen;
      }

      chunkIdx++;
      onProgress?.(Math.min(0.95, (offset + count) / frames));
      if (yieldToUi && chunkIdx % 3 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    const flushLen = exp.enc_flush(ref);
    if (flushLen < 0) throw new Error(`MP3 플러시 오류 (${flushLen})`);
    if (flushLen > 0) {
      const outPtr = exp.enc_get_out_buf(ref);
      const copy = new Uint8Array(flushLen);
      copy.set(new Uint8Array(exp.memory.buffer, outPtr, flushLen));
      chunks.push(copy);
      totalBytes += flushLen;
    }
    onProgress?.(1);
  } finally {
    if (ref) exp.enc_free(ref);
  }

  const merged = new Uint8Array(totalBytes);
  let pos = 0;
  for (const part of chunks) {
    merged.set(part, pos);
    pos += part.byteLength;
  }
  return merged;
}

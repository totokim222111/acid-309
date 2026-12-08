"""Pack real hardware TR-909 WAV samples (Detroit API/Neve + SP-1200) into src/dsp/tr909-samples.js.

Uses a pure-JS base64 decoder inside the generated ESM module so Node.js and Browser AudioWorklet
(which may lack global atob/Buffer) decode identical Float32Array PCM buffers synchronously.
"""

import base64
import wave
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
OUT_FILE = ROOT / "src" / "dsp" / "tr909-samples.js"

KITS = {
    "909-detroit": {
        "bd": (ROOT / "assets/samples/tr909/kick.wav", 0.46),
        "sd": (ROOT / "assets/samples/tr909/snare.wav", 0.36),
        "ch": (ROOT / "assets/samples/tr909/hihat-closed.wav", 0.12),
        "oh": (ROOT / "assets/samples/tr909/hihat-open-1.wav", 0.36),
        "cp": (ROOT / "assets/samples/tr909/clap-1.wav", 0.42),
        "rs": (ROOT / "assets/samples/tr909/rim.wav", 0.24),
    },
    "909-sp1200": {
        "bd": (ROOT / "assets/samples/tr909-sp/kick.wav", 0.40),
        "sd": (ROOT / "assets/samples/tr909-sp/snare.wav", 0.36),
        "ch": (ROOT / "assets/samples/tr909-sp/hihat-closed-1.wav", 0.12),
        "oh": (ROOT / "assets/samples/tr909-sp/hihat-open-1.wav", 0.38),
        "cp": (ROOT / "assets/samples/tr909-sp/clap1.wav", 0.40),
        "rs": (ROOT / "assets/samples/tr909-sp/rim.wav", 0.24),
    },
}


def load_wav_mono(path: Path) -> tuple[int, np.ndarray]:
    with wave.open(str(path), "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())
    if sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    elif sw == 3:
        b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
        ints = b[:, 0].astype(np.int32) | (b[:, 1].astype(np.int32) << 8) | (b[:, 2].astype(np.int32) << 16)
        ints = np.where(ints >= 0x800000, ints - 0x1000000, ints)
        data = ints.astype(np.float64) / 8388608.0
    else:
        raise ValueError(f"Unsupported width {sw} in {path}")
    if ch > 1:
        data = data.reshape(-1, ch).mean(axis=1)
    return sr, data


def prepare_sample(path: Path, max_sec: float) -> tuple[int, bytes]:
    sr, x = load_wav_mono(path)
    # Trim leading near-silence (< 0.002) while preserving 2 samples of natural attack lead-in
    peak = np.max(np.abs(x)) + 1e-12
    idx = np.flatnonzero(np.abs(x) > peak * 0.003)
    start = max(0, int(idx[0]) - 2) if len(idx) else 0
    end = min(len(x), start + int(sr * max_sec))
    x = x[start:end].copy()
    # Remove DC offset
    x -= np.mean(x)
    # Trim trailing near-silence
    tail = np.flatnonzero(np.abs(x) > peak * 0.0015)
    if len(tail):
        x = x[: min(len(x), int(tail[-1]) + int(sr * 0.012))]
    # Smooth 6ms tail fade to zero to avoid end clicks
    fade_n = min(len(x), int(sr * 0.006))
    if fade_n > 1:
        x[-fade_n:] *= np.linspace(1.0, 0.0, fade_n)
    # Normalize peak to 0.96
    x = x / (np.max(np.abs(x)) + 1e-12) * 0.96
    pcm16 = np.clip(np.round(x * 32767.0), -32768, 32767).astype("<i2")
    return sr, pcm16.tobytes()


def main():
    lines = [
        "// Real hardware Roland TR-909 one-shot PCM sample banks (44.1 kHz 16-bit mono).",
        "// Sources: oramics/sampled (TR-909 Detroit via API/Neve preamps & TR-909 SP-1200).",
        "// Pure-JS base64 decoder ensures bit-exact synchronous loading in Node.js and AudioWorklet.",
        "",
        "const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';",
        "const LUT = new Int8Array(128).fill(-1);",
        "for (let i = 0; i < B64.length; i++) LUT[B64.charCodeAt(i)] = i;",
        "",
        "function decodePcm16(encoded) {",
        "  const len = encoded.length;",
        "  const pad = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;",
        "  const byteLen = ((len * 3) >> 2) - pad;",
        "  const bytes = new Uint8Array(byteLen);",
        "  let o = 0;",
        "  for (let i = 0; i < len; i += 4) {",
        "    const a = LUT[encoded.charCodeAt(i)];",
        "    const b = LUT[encoded.charCodeAt(i + 1)];",
        "    const c = LUT[encoded.charCodeAt(i + 2)];",
        "    const d = LUT[encoded.charCodeAt(i + 3)];",
        "    bytes[o++] = (a << 2) | (b >> 4);",
        "    if (o < byteLen) bytes[o++] = ((b & 15) << 4) | (c >> 2);",
        "    if (o < byteLen) bytes[o++] = ((c & 3) << 6) | d;",
        "  }",
        "  const view = new DataView(bytes.buffer);",
        "  const samples = new Float32Array(byteLen >> 1);",
        "  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i << 1, true) / 32768;",
        "  return samples;",
        "}",
        "",
        "const RAW_KITS = {",
    ]
    total_pcm = 0
    for kit_id, voices in KITS.items():
        lines.append(f"  '{kit_id}': {{")
        for voice, (wav_path, max_sec) in voices.items():
            sr, pcm = prepare_sample(wav_path, max_sec)
            total_pcm += len(pcm)
            b64 = base64.b64encode(pcm).decode("ascii")
            lines.append(f"    {voice}: {{ rate: {sr}, pcm: '{b64}' }},")
            print(f"Packed {kit_id}/{voice}: {sr}Hz, {len(pcm)//2} samples ({len(pcm):,} bytes)")
        lines.append("  },")
    lines += [
        "};",
        "",
        "const cache = new Map();",
        "export const SAMPLE_KIT_IDS = Object.keys(RAW_KITS);",
        "",
        "export function getDrumSampleKit(kitId) {",
        "  if (!Object.hasOwn(RAW_KITS, kitId)) return null;",
        "  if (!cache.has(kitId)) {",
        "    const raw = RAW_KITS[kitId];",
        "    cache.set(kitId, Object.fromEntries(Object.entries(raw).map(([v, { rate, pcm }]) => [v, { rate, data: decodePcm16(pcm) }])));",
        "  }",
        "  return cache.get(kitId);",
        "}",
        "",
    ]
    OUT_FILE.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {OUT_FILE} ({OUT_FILE.stat().st_size:,} bytes, raw PCM {total_pcm:,} bytes)")


if __name__ == "__main__":
    main()

import { validateAndNormalizeSong } from '../schema/song-schema.js';
import { DEFAULT_HOST, studioPort } from './config.js';

export async function loadSongToStudio(input, { renderAudio = true, sampleRate, analyze } = {}) {
  const validation = validateAndNormalizeSong(input);
  if (!validation.valid) return { loaded: false, validation, analysis: null };
  const base = process.env.ACID309_STUDIO_URL?.trim().replace(/\/+$/, '') || `http://${DEFAULT_HOST}:${studioPort()}`;
  const url = `${base}/api/song`;
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ song: validation.song, renderAudio, sampleRate }),
      signal: AbortSignal.timeout(120000),
    });
    const payload = await response.json();
    if (!response.ok) throw Object.assign(new Error(payload.error ?? `HTTP ${response.status}`), { statusCode: response.status });
    return { loaded: true, validation, analysis: payload.analysis, revision: payload.revision, url };
  } catch (error) {
    const analysis = await analyze(validation.song, { renderAudio, sampleRate });
    const reason = error.cause?.code === 'ECONNREFUSED'
      ? '스튜디오 서버에 연결할 수 없습니다. acid309 serve로 실행할 수 있습니다.'
      : `스튜디오가 곡 로드를 확인하지 못했습니다. ${error.message}`;
    return { loaded: false, validation, analysis, url, reason };
  }
}

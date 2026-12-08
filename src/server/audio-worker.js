import { parentPort, workerData } from 'node:worker_threads';
import { analyzeRenderedSong, analyzeSong } from '../analysis/feedback.js';
import { renderWav } from '../audio/wav-renderer.js';

const { action, song, options, includeAnalysis } = workerData;
try {
  if (action === 'analyze') {
    parentPort.postMessage({ result: analyzeSong(song, options) });
  } else if (action === 'wav') {
    const audio = renderWav(song, options);
    const analysis = includeAnalysis ? analyzeRenderedSong(song, audio) : undefined;
    parentPort.postMessage({ result: { wav: audio.wav, durationSec: audio.durationSec, analysis } }, [audio.wav.buffer]);
  } else throw new Error('Unknown audio worker action');
} catch (error) {
  parentPort.postMessage({ error: { message: error.message, statusCode: error.statusCode, validation: error.validation } });
}

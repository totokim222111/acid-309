import { readFileSync } from 'node:fs';
import { getPreset } from '../schema/presets.js';
import { SONG_JSON_SCHEMA } from '../schema/song-schema.js';

export const COMPOSING_GUIDE_MARKDOWN = readFileSync(new URL('../../docs/COMPOSING_GUIDE.md', import.meta.url), 'utf8');

export function getComposingGuide() {
  return {
    markdown: COMPOSING_GUIDE_MARKDOWN,
    schema: structuredClone(SONG_JSON_SCHEMA),
    exampleSong: getPreset(undefined, { shorthand: true }),
  };
}

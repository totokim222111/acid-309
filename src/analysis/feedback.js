import { renderSong } from '../audio/wav-renderer.js';
import { noteToMidi } from '../dsp/math.js';
import { buildTimeline, drumHit, drumRoll, padStep, synthStep } from '../dsp/sequencing.js';
import { DRUMS, SYNTHS } from '../dsp/settings.js';
import { requireSong, SCALES, tonicMidi } from '../schema/song-schema.js';
import { measureAudio } from './audio-metrics.js';

const ratio = (a, b) => b ? a / b : 0;
const pathFor = (bank, id) => `$.patterns.${bank}[${JSON.stringify(id)}]`;
const suggestion = (code, path, message, hint) => ({ code, path, message, hint });

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    let diagonal = row[0];
    row[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const above = row[j + 1];
      row[j + 1] = Math.min(above + 1, row[j] + 1, diagonal + Number(a[i] !== b[j]));
      diagonal = above;
    }
  }
  return row[b.length] / Math.max(a.length, b.length);
}

function patternDistance(a, b) {
  const left = new Set(a.flatMap((value, index) => value === '-' ? [] : [`${index}:${value}`]));
  const right = new Set(b.flatMap((value, index) => value === '-' ? [] : [`${index}:${value}`]));
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection++;
  const union = left.size + right.size - intersection;
  return ((union ? 1 - intersection / union : 0) + editDistance(a, b)) / 2;
}

function bankVariety(pool) {
  const patterns = [...pool.values()];
  const unique = new Set(patterns.map((pattern) => pattern.join('|'))).size;
  let distance = 0;
  let pairs = 0;
  for (let i = 0; i < patterns.length; i++) {
    for (let j = 0; j < i; j++) {
      distance += patternDistance(patterns[i], patterns[j]);
      pairs++;
    }
  }
  return 0.42 * Math.min(1, Math.max(0, unique - 1) / 3) + 0.58 * ratio(distance, pairs);
}

function automationActivity(song) {
  const entries = song.arrangement.flatMap(({ automation }) => automation);
  const motion = entries.filter(({ from, to }) => from !== to);
  const cutoff = motion.filter(({ target }) => target.endsWith('.cutoff')).flatMap(({ from, to }) => [from, to]);
  const cutoffMinHz = cutoff.length ? Math.min(...cutoff) : null;
  const cutoffMaxHz = cutoff.length ? Math.max(...cutoff) : null;
  return {
    count: entries.length, parameterCount: new Set(motion.map(({ target }) => target)).size,
    cutoffMinHz, cutoffMaxHz, cutoffSweepRangeHz: cutoff.length ? cutoffMaxHz - cutoffMinHz : 0,
  };
}

function musicalDiagnostics(song, timeline) {
  const { slots } = timeline;
  const scale = new Set(SCALES[song.scale].map((degree) => (degree + tonicMidi(song.key)) % 12));
  const outOfScale = new Map();
  const acidPatterns = new Map();
  const drumPatterns = new Map();
  const padPatterns = new Map();
  const combinations = new Set();
  let notes = 0, padNotes = 0, accents = 0, slides = 0, offbeats = 0, outCount = 0, laneSlots = 0;
  let drumSlots = 0, hits = 0, extraHits = 0, kickHits = 0, lowKickOverlap = 0;
  for (const [index, slot] of slots.entries()) {
    const { section } = slot;
    let lowAcid = false;
    const lanes = [];
    for (const lane of SYNTHS) {
      const id = section[lane];
      const step = synthStep(song, slot, lane);
      if (step === null) {
        lanes.push('-');
        continue;
      }
      const steps = song.patterns.tb303[id].steps;
      if (!acidPatterns.has(id)) acidPatterns.set(id, steps.map((entry) => entry.note == null
        ? '-' : `${entry.note}${entry.accent ? '!' : ''}${entry.slide ? '~' : ''}${entry.ratchet > 1 ? '*' + entry.ratchet : ''}`));
      lanes.push(acidPatterns.get(id).join(' '));
      laneSlots++;
      if (step.note == null) continue;
      notes++;
      accents += Number(step.accent);
      const next = synthStep(song, slots[index + 1], lane);
      slides += Number(step.slide && next?.note != null);
      offbeats += Number(slot.step % 4 !== 0);
      const midi = noteToMidi(step.note);
      if (midi < 36) lowAcid = true;
      if (!scale.has(midi % 12)) {
        outCount++;
        const tag = `${id}:${slot.step}`;
        if (!outOfScale.has(tag)) outOfScale.set(tag, {
          patternId: id, step: slot.step + 1, note: step.note, occurrences: 0,
          path: `${pathFor('tb303', id)}.steps[${slot.step}].note`,
        });
        outOfScale.get(tag).occurrences++;
      }
    }
    if (section.drums != null) {
      const audible = DRUMS.filter((voice) => !section.drumMute[voice] && !song.drums[voice].mute);
      const id = `${section.drums}:${audible.join('')}`;
      if (!drumPatterns.has(id) && audible.length) drumPatterns.set(id, Array.from({ length: 16 }, (_, i) => {
        const values = audible.flatMap((voice) => {
          const pattern = song.patterns.drums[section.drums];
          const velocity = pattern.tracks[voice][i];
          return velocity ? [`${voice}${Math.round(velocity * 100)}${pattern.rolls?.[voice]?.[i] ?? ''}`] : [];
        });
        return values.length ? values.join('/') : '-';
      }));
      lanes.push(drumPatterns.get(id)?.join(' ') ?? '-');
      drumSlots += audible.length;
      for (const voice of audible) {
        if (!drumHit(song, slot, voice)) continue;
        hits++;
        extraHits += drumRoll(song, slot, voice)?.extras.length ?? 0;
      }
      if (drumHit(song, slot, 'bd')) {
        kickHits++;
        lowKickOverlap += Number(lowAcid);
      }
    } else lanes.push('-');
    const chord = padStep(song, slot);
    if (chord) {
      const id = section.pad;
      if (!padPatterns.has(id)) padPatterns.set(id, song.patterns.pad[id].steps.map(({ notes, velocity, hold }) =>
        hold ? '=' : velocity > 0 ? notes.join('+') : '-'));
      lanes.push(padPatterns.get(id).join(' '));
      if (chord.velocity > 0) for (const note of chord.notes) {
        padNotes++;
        if (scale.has(noteToMidi(note) % 12)) continue;
        outCount++;
        const tag = `pad:${id}:${slot.step}:${note}`;
        if (!outOfScale.has(tag)) outOfScale.set(tag, {
          patternId: id, step: slot.step + 1, note, occurrences: 0,
          path: `${pathFor('pad', id)}.steps[${slot.step}]`,
        });
        outOfScale.get(tag).occurrences++;
      }
    }
    if (slot.offset === 0) combinations.add(lanes.join('|'));
  }
  const varieties = [acidPatterns, drumPatterns, padPatterns].filter((pool) => pool.size).map(bankVariety);
  const sectionDiversity = Math.min(1, (combinations.size - 1) / 4);
  return {
    key: song.key, scale: song.scale, scaleAdherencePct: notes + padNotes ? 100 * (1 - outCount / (notes + padNotes)) : 100,
    outOfScaleSteps: [...outOfScale.values()],
    loopVarietyScore: 0.7 * ratio(varieties.reduce((a, b) => a + b, 0), varieties.length) + 0.3 * sectionDiversity,
    grooveDiagnostics: {
      activeNoteDensity: ratio(notes, laneSlots), accentRatio: ratio(accents, notes), slideRatio: ratio(slides, notes),
      offbeatSyncopationRatio: ratio(offbeats, notes), drumPocketDensity: ratio(hits, drumSlots),
      kickLowAcidOverlapRatio: ratio(lowKickOverlap, kickHits), activeNotes: notes, drumHits: hits + extraHits,
    },
    automationActivity: automationActivity(song),
  };
}

function suggestionsFor(song, music, audio) {
  const suggestions = [];
  const add = (...args) => suggestions.push(suggestion(...args));
  for (const step of music.outOfScaleSteps.slice(0, 8)) {
    add('out-of-scale', step.path, `${step.note} 음이 ${song.key} ${song.scale} 스케일을 벗어납니다.`,
      '의도적인 긴장이 아니라면 인접한 스케일 음으로 옮기고, 패턴을 다시 분석하세요.');
  }
  if (music.loopVarietyScore < 0.42) add('loop-variety', '$.arrangement', '편곡에서 리듬과 모티프의 변화가 적습니다.',
    'Drop의 패턴을 복제한 뒤 3–4개 스텝의 쉼표, 옥타브 또는 악센트를 바꾸고 다른 ID를 참조하세요.');
  const groove = music.grooveDiagnostics;
  if (groove.activeNotes && (groove.activeNoteDensity > 0.86 || groove.activeNoteDensity < 0.24)) {
    add('note-density', '$.patterns.tb303', '303 음표 밀도로 인해 모티프의 대비가 약할 수 있습니다.',
      '16스텝 중 8–12개에 음을 두고 킥과 강한 악센트 주변에 쉼표를 배치해 보세요.');
  }
  if (groove.activeNotes && groove.slideRatio < 0.08) add('slide', '$.patterns.tb303',
    '이어지는 303 슬라이드가 적습니다.', '쉼표 앞이 아닌 연속 음표의 첫 음에 ~를 넣어 음정을 이어 보세요.');
  if (music.automationActivity.cutoffSweepRangeHz < 500) add('cutoff-motion', '$.arrangement',
    '필터 컷오프 자동화의 이동 폭이 작습니다.', 'Build automation에 tb303A.cutoff를 280→1400 Hz, curve를 exp로 설정해 보세요.');
  if (audio) {
    if (audio.clippingSamples || audio.truePeakDb > -0.1) add('peak', '$.drums.level',
      '트루피크 여유가 작습니다.', 'drums.level과 두 303의 level을 0.1씩 줄인 뒤 truePeakDb를 확인하세요.');
    if (audio.integratedLufs < -16 && groove.activeNotes + groove.drumHits > 0) add('quiet', '$.arrangement',
      '통합 음량이 -16 LUFS보다 낮습니다.', '가장 조용한 섹션의 drums.level과 tb303A.level 자동화 양 끝을 조정하세요.');
    if (audio.integratedLufs > -6) add('loud', '$.drums.level',
      '통합 음량이 -6 LUFS를 넘었습니다.', 'drums.level과 tb303A.drive를 줄여 피크와 크레스트 팩터를 다시 확인하세요.');
    if (audio.lowEndSeparation.status === 'warning') add('low-end', '$.drums.bd.decay',
      '저역이 겹치거나 서브 에너지가 과도합니다.', 'bd.decay를 0.03초 줄이고 킥과 겹치는 C2 아래 303 음을 한 옥타브 올려 보세요.');
    const drop = audio.sectionEnergies.find(({ name }) => /drop|드롭/i.test(name));
    const pause = audio.sectionEnergies.find(({ name }) => /break|브레이크/i.test(name));
    if (drop && pause && drop.rmsDb - pause.rmsDb < 3) add('section-contrast', `$.arrangement[${pause.sectionIndex}]`,
      'Break와 Drop의 RMS 차이가 3 dB 미만입니다.', 'Break의 drumMute.bd를 true로 설정하거나 tb303A.level을 낮추세요.');
    const build = audio.sectionEnergies.find(({ name }) => /build|빌드/i.test(name));
    if (build && build.lastQuarterRmsDb < build.firstQuarterRmsDb - 0.5) add('build-energy', `$.arrangement[${build.sectionIndex}].automation`,
      'Build 후반이 전반보다 조용합니다.', '후반 drums.level 또는 tb303A.level을 올려 Drop으로 이어지는 에너지를 확보하세요.');
  }
  if (!suggestions.length) add('refine', '$.arrangement', '음계, 편곡과 레벨에서 우선 수정할 문제가 발견되지 않았습니다.',
    '마지막 Peak의 tb303B.delayMix를 소폭 바꿔 sectionEnergies와 스테레오 파형을 비교해 보세요.');
  return suggestions;
}

function analyzeNormalized(song, audio) {
  const timeline = buildTimeline(song);
  const music = musicalDiagnostics(song, timeline);
  const metrics = audio ? measureAudio(audio, timeline, song.bpm) : null;
  if (metrics) {
    const { subPct, bassPct } = metrics.spectralBalance;
    const overlap = music.grooveDiagnostics.kickLowAcidOverlapRatio;
    const muddy = subPct > 61 || (subPct + bassPct > 87 && overlap > 0.52);
    metrics.lowEndSeparation = grooveStatus(muddy, metrics.rmsDb, overlap);
  }
  return {
    ...music, totalBars: timeline.totalBars, durationSec: timeline.totalBars * 240 / song.bpm,
    ...(metrics ?? {}), suggestions: suggestionsFor(song, music, metrics),
  };
}

function grooveStatus(muddy, rmsDb, overlap) {
  if (rmsDb <= -119) return { status: 'silent', message: '저역을 판정할 오디오가 없습니다.', kickLowAcidOverlapRatio: overlap };
  return muddy
    ? { status: 'warning', message: '303/909 저역 중첩 또는 서브 에너지 과다', kickLowAcidOverlapRatio: overlap }
    : { status: 'good', message: '303/909 분리 양호', kickLowAcidOverlapRatio: overlap };
}

export function analyzeSong(input, { renderAudio = true, sampleRate = 22050 } = {}) {
  if (typeof renderAudio !== 'boolean') throw Object.assign(new TypeError('renderAudio는 boolean이어야 합니다.'), { statusCode: 400 });
  const song = requireSong(input);
  return analyzeNormalized(song, renderAudio ? renderSong(song, { sampleRate }) : null);
}

export function analyzeRenderedSong(input, audio) {
  return analyzeNormalized(requireSong(input), audio);
}

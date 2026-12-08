import { automationValue, DRUM_ROLLS, sectionProgress, sixteenthUnits } from './settings.js';

export function buildTimeline(song) {
  const slots = [];
  const sections = [];
  let bar = 1;
  for (const [sectionIndex, section] of song.arrangement.entries()) {
    const totalSteps = section.bars * 16;
    const swing = section.automation.find(({ target }) => target === 'swing');
    const startBar = bar;
    sections.push({ name: section.name, sectionIndex, startBar, endBar: startBar + section.bars - 1 });
    for (let offset = 0; offset < totalSteps; offset++) {
      const step = offset % 16;
      slots.push({
        section, sectionIndex, bar, step, offset, totalSteps, swing,
        progress: sectionProgress(offset, totalSteps),
      });
      if (step === 15) bar++;
    }
  }
  return { slots, sections, totalBars: bar - 1 };
}

export function stepUnits(slot, defaultSwing, override) {
  const swing = override ?? (slot.swing
    ? automationValue(slot.swing, sectionProgress(slot.offset - slot.step % 2, slot.totalSteps - 1))
    : defaultSwing);
  return sixteenthUnits(slot.step, swing);
}

export function synthStep(song, slot, lane) {
  const id = slot?.section[lane];
  return id != null && !slot.section[`${lane}Mute`] ? song.patterns.tb303[id].steps[slot.step] : null;
}

export function drumHit(song, slot, voice) {
  const id = slot.section.drums;
  return id == null || slot.section.drumMute[voice] || song.drums[voice].mute
    ? 0 : song.patterns.drums[id].tracks[voice][slot.step];
}

export function drumRoll(song, slot, voice) {
  return DRUM_ROLLS[song.patterns.drums[slot.section.drums]?.rolls?.[voice]?.[slot.step]];
}

// duration and unitsPerSecond can be expressed in samples or in MIDI ticks.
export const drumOffset = (fraction, maxSeconds, duration, unitsPerSecond) =>
  Math.min(fraction * duration, (maxSeconds ?? Infinity) * unitsPerSecond);

export function padStep(song, slot) {
  const id = slot.section.pad;
  return id != null && !slot.section.padMute ? song.patterns.pad[id].steps[slot.step] : null;
}

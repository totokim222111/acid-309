import { Acid309AudioController } from './audio-controller.js';
import { SCALES, tonicMidi, validateAndNormalizeSong } from '/schema/song-schema.js';
import { midiToNote, noteToMidi } from '/dsp/math.js';
import { automationValue, DRUM_DEFAULTS, DRUM_ROLLS, PAD_DEFAULTS, SYNTH_DEFAULTS } from '/dsp/settings.js';

const KNOB_SPECS_303 = [
  { key: 'cutoff', silk: 'CUTOFF', label: '컷오프', min: 40, max: 8000, log: true, tone: 'default', format: (v) => v >= 1000 ? `${(v / 1000).toFixed(2)}k` : `${Math.round(v)}Hz` },
  { key: 'resonance', silk: 'RESO', label: '레조넌스', min: 0, max: 1, log: false, tone: 'accent', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'envMod', silk: 'ENV MOD', label: '엔벨로프', min: 0, max: 1, log: false, tone: 'default', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'decay', silk: 'DECAY', label: '디케이', min: 0.15, max: 2.0, log: true, tone: 'default', format: (v) => `${Math.round(v * 1000)}ms` },
  { key: 'accent', silk: 'ACCENT', label: '악센트', min: 0, max: 1, log: false, tone: 'accent', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'drive', silk: 'DRIVE', label: '드라이브', min: 0, max: 1, log: false, tone: 'accent', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'delayMix', silk: 'DELAY', label: '딜레이', min: 0, max: 1, log: false, tone: 'cyan', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'level', silk: 'LEVEL', label: '볼륨', min: 0, max: 1, log: false, tone: 'default', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'lfoDepth', silk: 'WOBBLE', label: '워블 깊이', min: 0, max: 1, log: false, tone: 'cyan', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'lfoRate', silk: 'LFO HZ', label: '워블 속도', min: 0.5, max: 28, log: true, tone: 'cyan', format: (v) => `${v >= 10 ? v.toFixed(0) : v.toFixed(1)}Hz` },
];

const KNOB_SPECS_PAD = [
  { key: 'cutoff', silk: 'CUTOFF', label: '컷오프', min: 140, max: 10000, log: true, tone: 'cyan', format: (v) => v >= 1000 ? `${(v / 1000).toFixed(2)}k` : `${Math.round(v)}Hz` },
  { key: 'resonance', silk: 'RESO', label: '레조넌스', min: 0, max: 0.85, log: false, tone: 'cyan', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'attack', silk: 'ATTACK', label: '어택', min: 0.004, max: 1.2, log: true, tone: 'default', format: (v) => v >= 1 ? `${v.toFixed(2)}s` : `${Math.round(v * 1000)}ms` },
  { key: 'release', silk: 'RELEASE', label: '릴리즈', min: 0.04, max: 2.2, log: true, tone: 'default', format: (v) => v >= 1 ? `${v.toFixed(2)}s` : `${Math.round(v * 1000)}ms` },
  { key: 'detune', silk: 'DETUNE', label: '디튠', min: 0, max: 1, log: false, tone: 'default', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'chorusMix', silk: 'CHORUS', label: '코러스', min: 0, max: 1, log: false, tone: 'cyan', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'reverbMix', silk: 'REVERB', label: '리버브', min: 0, max: 1, log: false, tone: 'cyan', format: (v) => `${Math.round(v * 100)}%` },
  { key: 'level', silk: 'LEVEL', label: '레벨', min: 0, max: 1, log: false, tone: 'accent', format: (v) => `${Math.round(v * 100)}%` },
];

const DRUM_TRACKS = [
  { id: 'bd', code: 'BD', name: '킥', hwName: 'BASS DRUM' },
  { id: 'sd', code: 'SD', name: '스네어', hwName: 'SNARE DRUM' },
  { id: 'ch', code: 'CH', name: '닫힌햇', hwName: 'CLOSED HI-HAT' },
  { id: 'oh', code: 'OH', name: '열린햇', hwName: 'OPEN HI-HAT' },
  { id: 'cp', code: 'CP', name: '클랩', hwName: 'HAND CLAP' },
  { id: 'rs', code: 'RS', name: '림샷', hwName: 'RIM SHOT' },
];

const fmtTune = (v) => `${v > 0 ? '+' : ''}${Math.round(v)}st`;
const fmtPct = (v) => `${Math.round(v * 100)}%`;
const fmtMs = (v) => `${Math.round(v * 1000)}ms`;

const DRUM_VOICE_KNOBS = {
  bd: [
    { key: 'tune', silk: 'TUNE', label: '피치 튜닝', min: -12, max: 12, log: false, format: fmtTune },
    { key: 'tone', silk: 'ATTACK', label: '어택 펀치', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'decay', silk: 'DECAY', label: '디케이', min: 0.06, max: 0.85, log: true, format: fmtMs },
    { key: 'level', silk: 'LEVEL', label: '볼륨', min: 0, max: 1, log: false, format: fmtPct },
  ],
  sd: [
    { key: 'tune', silk: 'TUNE', label: '스네어 튜닝', min: -12, max: 12, log: false, format: fmtTune },
    { key: 'tone', silk: 'TONE', label: '톤', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'snappy', silk: 'SNAPPY', label: '스내피(와이어)', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'decay', silk: 'DECAY', label: '디케이', min: 0.05, max: 0.65, log: true, format: fmtMs },
  ],
  ch: [
    { key: 'tune', silk: 'TUNE', label: '피치', min: -12, max: 12, log: false, format: fmtTune },
    { key: 'tone', silk: 'TONE', label: '밝기', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'decay', silk: 'DECAY', label: '디케이', min: 0.02, max: 0.24, log: true, format: fmtMs },
    { key: 'level', silk: 'LEVEL', label: '볼륨', min: 0, max: 1, log: false, format: fmtPct },
  ],
  oh: [
    { key: 'tune', silk: 'TUNE', label: '피치', min: -12, max: 12, log: false, format: fmtTune },
    { key: 'tone', silk: 'TONE', label: '밝기', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'decay', silk: 'DECAY', label: '디케이', min: 0.06, max: 0.85, log: true, format: fmtMs },
    { key: 'level', silk: 'LEVEL', label: '볼륨', min: 0, max: 1, log: false, format: fmtPct },
  ],
  cp: [
    { key: 'tune', silk: 'TUNE', label: '피치', min: -12, max: 12, log: false, format: fmtTune },
    { key: 'tone', silk: 'TONE', label: '톤', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'snappy', silk: 'SNAPPY', label: '어택 스냅', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'level', silk: 'LEVEL', label: '볼륨', min: 0, max: 1, log: false, format: fmtPct },
  ],
  rs: [
    { key: 'tune', silk: 'TUNE', label: '피치', min: -12, max: 12, log: false, format: fmtTune },
    { key: 'tone', silk: 'TONE', label: '톤', min: 0, max: 1, log: false, format: fmtPct },
    { key: 'decay', silk: 'DECAY', label: '디케이', min: 0.02, max: 0.35, log: true, format: fmtMs },
    { key: 'level', silk: 'LEVEL', label: '볼륨', min: 0, max: 1, log: false, format: fmtPct },
  ],
};

const PIANO_KEYS = [
  { name: 'C', semi: 0, black: false, key: 'a' },
  { name: 'C#', semi: 1, black: true, left: 22, key: 'w' },
  { name: 'D', semi: 2, black: false, key: 's' },
  { name: 'D#', semi: 3, black: true, left: 54, key: 'e' },
  { name: 'E', semi: 4, black: false, key: 'd' },
  { name: 'F', semi: 5, black: false, key: 'f' },
  { name: 'F#', semi: 6, black: true, left: 118, key: 't' },
  { name: 'G', semi: 7, black: false, key: 'g' },
  { name: 'G#', semi: 8, black: true, left: 150, key: 'y' },
  { name: 'A', semi: 9, black: false, key: 'h' },
  { name: 'A#', semi: 10, black: true, left: 182, key: 'u' },
  { name: 'B', semi: 11, black: false, key: 'j' },
  { name: "C'", semi: 12, black: false, key: 'k' },
];
const ROMAN_DEGREES = ['I', 'ii', 'III', 'iv', 'v', 'VI', 'VII'];

const ROLL_TAGS = { r: '2×', R: '3×', f: 'FL' };

const SCALE_LABELS = {
  minor: 'Minor',
  major: 'Major',
  phrygian: 'Phrygian',
  dorian: 'Dorian',
  mixolydian: 'Mixolydian',
  harmonicMinor: 'Harmonic Min',
  minorPentatonic: 'Minor Pent',
  chromatic: 'Chromatic',
};

const $ = (id) => document.getElementById(id);

const controller = new Acid309AudioController();

const state = {
  song: null,
  analysis: null,
  presets: [],
  activePresetId: '',
  activeSlot: 'tb303A',
  activePattern303: '',
  activePatternPad: '',
  activePatternDrum: '',
  dockOpen: true,
  playing: false,
  playMode: 'song',
  currentBar: 1,
  totalBars: 32,
  currentStep: -1,
  currentSectionIndex: 0,
  lastScope: null,
  guideMarkdown: '',
  editorDirty: false,
  presetSwitchSeq: 0,
  presetSyncInFlight: 0,
  lastSyncedRevision: -1,
  knobNodes: new Map(),
  draggingKnobKey: null,
  liveSnapshot: null,
  userPinnedSynthPattern: false,
  userPinnedDrumPattern: false,
  selectedStep: 0,
  kbdOctave303: 2,
  kbdOctavePad: 4,
  kbdAutoStep: true,
  padEntryMode: 'note',
  selectedDrumVoice: 'bd',
  channelMutes: { tb303A: false, tb303B: false, pad: false },
  llmTargetBars: 100,
  lastValidationErrors: [],
};

const customSelects = new Map();
let toastTimer = null;

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function normFromValue(spec, value) {
  const v = clamp(value, spec.min, spec.max);
  if (spec.log) return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
  return (v - spec.min) / (spec.max - spec.min);
}

function valueFromNorm(spec, norm) {
  const n = clamp(norm, 0, 1);
  if (spec.log) return spec.min * Math.pow(spec.max / spec.min, n);
  return spec.min + n * (spec.max - spec.min);
}

/* ===== 커스텀 하드웨어 LCD 셀렉터 ===== */
function closeAllSelects(exceptId = null) {
  for (const [id, inst] of customSelects) {
    if (id === exceptId) continue;
    inst.root.classList.remove('is-open');
    inst.trigger.setAttribute('aria-expanded', 'false');
    inst.menu.hidden = true;
  }
}

function mountCustomSelect(id, { onChange }) {
  const root = $(id);
  root.innerHTML = `
    <button type="button" class="hw-select-trigger" aria-haspopup="listbox" aria-expanded="false">
      <span class="hw-select-label">--</span>
      <span class="hw-select-meta" hidden></span>
      <svg class="hw-select-caret" viewBox="0 0 12 12" aria-hidden="true">
        <path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M2.5 4.2 6 7.8l3.5-3.6"/>
      </svg>
    </button>
    <div class="hw-select-menu dark-scroll" role="listbox" hidden></div>
  `;
  const trigger = root.querySelector('.hw-select-trigger');
  const labelEl = root.querySelector('.hw-select-label');
  const metaEl = root.querySelector('.hw-select-meta');
  const menu = root.querySelector('.hw-select-menu');

  const inst = { root, trigger, labelEl, metaEl, menu, options: [], value: '', onChange };
  customSelects.set(id, inst);

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = menu.hidden;
    closeAllSelects(opening ? id : null);
    menu.hidden = !opening;
    root.classList.toggle('is-open', opening);
    trigger.setAttribute('aria-expanded', String(opening));
  });

  return inst;
}

function updateCustomSelect(id, options, selectedValue, placeholder = '--') {
  const inst = customSelects.get(id);
  if (!inst) return;
  inst.options = options;
  inst.value = selectedValue;
  const active = options.find((o) => o.value === selectedValue) ?? options[0];
  inst.labelEl.textContent = active ? active.label : placeholder;
  if (active?.meta) {
    inst.metaEl.textContent = active.meta;
    inst.metaEl.hidden = false;
  } else {
    inst.metaEl.hidden = true;
  }
  inst.menu.innerHTML = '';
  for (const opt of options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'option';
    const isSel = opt.value === (active?.value ?? selectedValue);
    btn.className = `hw-select-option${isSel ? ' is-selected' : ''}`;
    btn.setAttribute('aria-selected', String(isSel));
    btn.innerHTML = `<span>${escapeHtml(opt.label)}</span>${opt.meta ? `<span class="hw-select-opt-meta">${escapeHtml(opt.meta)}</span>` : ''}`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllSelects();
      inst.value = opt.value;
      inst.labelEl.textContent = opt.label;
      if (opt.meta) {
        inst.metaEl.textContent = opt.meta;
        inst.metaEl.hidden = false;
      } else {
        inst.metaEl.hidden = true;
      }
      inst.onChange?.(opt.value);
    });
    inst.menu.appendChild(btn);
  }
}

document.addEventListener('click', () => closeAllSelects());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAllSelects(); });

/* ===== JSON 단축 포매터 (v2 래칫/롤/패드 완벽 지원) ===== */
function formatStepShorthand(steps) {
  return steps.map((step) => {
    if (!step || step.note == null) return '.';
    const r = step.ratchet && step.ratchet > 1 ? `*${step.ratchet}` : '';
    return `${step.note}${step.accent ? '!' : ''}${step.slide ? '~' : ''}${r}`;
  }).join(' ');
}

function formatPadStepToken(step) {
  if (!step) return '.';
  if (step.hold) return '-';
  if (!step.notes?.length) return '.';
  const body = step.notes.join('+');
  return step.velocity >= 0.9 ? `${body}!` : body;
}

function formatPadStepLabel(step) {
  if (!step) return '·';
  if (step.hold) return '━';
  if (!step.notes?.length) return '·';
  if (step.notes.length === 1) return step.notes[0];
  const root = step.notes[0];
  const midis = step.notes.map(noteToMidi);
  const intervals = midis.map((m) => m - midis[0]);
  const rootName = root.replace(/-?\d+$/, '');
  const oct = root.match(/-?\d+$/)?.[0] ?? '';
  const key = intervals.join(',');
  if (key === '0,3,7') return `${rootName}m${oct}`;
  if (key === '0,4,7') return `${rootName}${oct}`;
  if (key === '0,3,7,10') return `${rootName}m7`;
  if (key === '0,4,7,10') return `${rootName}7`;
  if (key === '0,4,7,11') return `${rootName}M7`;
  if (key === '0,7') return `${rootName}5`;
  return `${rootName}+${step.notes.length}`;
}

function formatDrumTrackShorthand(velocities, rollRow) {
  return velocities.map((v, idx) => {
    const marker = rollRow?.[idx];
    if (marker && Object.hasOwn(DRUM_ROLLS, marker)) return marker;
    if (v >= 0.9) return 'X';
    if (v >= 0.6) return 'x';
    if (v >= 0.32) return 'o';
    if (v > 0.05) return 'g';
    return '.';
  }).join('');
}

function songToCompactJson(song) {
  const round2 = (n) => Math.round(n * 100) / 100;
  const tb303Patterns = {};
  for (const [id, pat] of Object.entries(song.patterns.tb303)) {
    tb303Patterns[id] = { steps: formatStepShorthand(pat.steps) };
  }
  const drumPatterns = {};
  for (const [id, pat] of Object.entries(song.patterns.drums)) {
    const tracks = {};
    for (const { id: voice } of DRUM_TRACKS) {
      const str = formatDrumTrackShorthand(pat.tracks[voice], pat.rolls?.[voice]);
      if (/[XxogrRf]/.test(str)) tracks[voice] = str;
    }
    drumPatterns[id] = { tracks };
  }
  const padPatterns = {};
  const hasPadPatterns = song.patterns.pad && Object.keys(song.patterns.pad).length > 0;
  if (hasPadPatterns) {
    for (const [id, pat] of Object.entries(song.patterns.pad)) {
      padPatterns[id] = { steps: pat.steps.map(formatPadStepToken).join(' ') };
    }
  }
  const arrangement = song.arrangement.map((sec) => {
    const out = { name: sec.name, bars: sec.bars };
    if (sec.tb303A) out.tb303A = sec.tb303A;
    if (sec.tb303B) out.tb303B = sec.tb303B;
    if (sec.pad) out.pad = sec.pad;
    if (sec.drums) out.drums = sec.drums;
    const muted = DRUM_TRACKS.map((t) => t.id).filter((v) => sec.drumMute?.[v]);
    if (muted.length) out.drumMute = muted;
    if (sec.tb303AMute) out.tb303AMute = true;
    if (sec.tb303BMute) out.tb303BMute = true;
    if (sec.padMute) out.padMute = true;
    if (sec.tb303ADriveMode) out.tb303ADriveMode = sec.tb303ADriveMode;
    if (sec.tb303BDriveMode) out.tb303BDriveMode = sec.tb303BDriveMode;
    if (sec.padPreset) out.padPreset = sec.padPreset;
    if (sec.drumKit) out.drumKit = sec.drumKit;
    if (sec.automation?.length) out.automation = sec.automation;
    return out;
  });

  const compactSynth = (s) => {
    const base = {
      waveform: s.waveform,
      cutoff: Math.round(s.cutoff),
      resonance: round2(s.resonance),
      envMod: round2(s.envMod),
      decay: round2(s.decay),
      accent: round2(s.accent),
      drive: round2(s.drive),
      ...(s.driveMode && s.driveMode !== 'classic' ? { driveMode: s.driveMode } : {}),
      ...(s.lfoDepth > 0 ? { lfoRate: round2(s.lfoRate ?? 6), lfoDepth: round2(s.lfoDepth) } : {}),
      delayMix: round2(s.delayMix),
      delayTimeSteps: s.delayTimeSteps,
      delayFeedback: round2(s.delayFeedback),
      level: round2(s.level),
      pan: round2(s.pan),
    };
    return base;
  };

  const drumsCompact = {
    ...(song.drums.kit ? { kit: song.drums.kit } : {}),
    level: round2(song.drums.level),
    ...(song.drums.reverb !== undefined ? { reverb: round2(song.drums.reverb) } : {}),
    ...(song.drums.punch > 0 ? { punch: round2(song.drums.punch) } : {}),
  };
  for (const { id: voice } of DRUM_TRACKS) {
    const d = song.drums[voice];
    drumsCompact[voice] = {
      level: round2(d.level),
      tune: d.tune,
      decay: Math.round(d.decay * 1000) / 1000,
      tone: round2(d.tone),
      ...(d.mute ? { mute: true } : {}),
    };
  }

  const out = {
    version: song.version,
    title: song.title,
    bpm: round2(song.bpm),
    swing: round2(song.swing),
    key: song.key,
    scale: song.scale,
    ...(song.mix ? {
      mix: {
        sidechain: round2(song.mix.sidechain),
        width: round2(song.mix.width),
        glue: round2(song.mix.glue),
      },
    } : {}),
    tb303A: compactSynth(song.tb303A),
    tb303B: compactSynth(song.tb303B),
    ...(hasPadPatterns && song.pad ? {
      pad: {
        preset: song.pad.preset,
        cutoff: Math.round(song.pad.cutoff),
        resonance: round2(song.pad.resonance),
        attack: Math.round(song.pad.attack * 1000) / 1000,
        release: round2(song.pad.release),
        detune: round2(song.pad.detune),
        chorusMix: round2(song.pad.chorusMix),
        reverbMix: round2(song.pad.reverbMix),
        level: round2(song.pad.level),
        pan: round2(song.pad.pan),
      },
    } : {}),
    drums: drumsCompact,
    patterns: {
      tb303: tb303Patterns,
      ...(hasPadPatterns ? { pad: padPatterns } : {}),
      drums: drumPatterns,
    },
    arrangement,
  };
  return JSON.stringify(out, null, 2);
}

function getSectionBounds(song) {
  let cursor = 1;
  return song.arrangement.map((sec, index) => {
    const startBar = cursor;
    const endBar = cursor + sec.bars - 1;
    cursor += sec.bars;
    return { index, section: sec, startBar, endBar };
  });
}

function ensureActivePatterns() {
  if (!state.song) return;
  const acidIds = Object.keys(state.song.patterns.tb303);
  const padIds = Object.keys(state.song.patterns.pad ?? {});
  const drumIds = Object.keys(state.song.patterns.drums);
  const currentSec = state.song.arrangement[state.currentSectionIndex] ?? state.song.arrangement[0];
  if (!acidIds.includes(state.activePattern303)) {
    state.activePattern303 = currentSec?.[state.activeSlot === 'pad' ? 'tb303A' : state.activeSlot] || currentSec?.tb303A || acidIds[0] || '';
  }
  if (!padIds.includes(state.activePatternPad)) {
    state.activePatternPad = currentSec?.pad || padIds[0] || '';
  }
  if (!drumIds.includes(state.activePatternDrum)) {
    state.activePatternDrum = currentSec?.drums || drumIds[0] || '';
  }
}

function syncEditorFromSong() {
  if (!state.song) return;
  const editor = $('jsonEditor');
  editor.value = songToCompactJson(state.song);
  editor.scrollTop = 0;
  state.editorDirty = false;
}

function updateTopbar() {
  if (!state.song) return;
  const totalBars = state.song.arrangement.reduce((sum, s) => sum + s.bars, 0);
  state.totalBars = totalBars;
  $('bpmInput').value = Number(state.song.bpm).toFixed(1);
  $('swingInput').value = Math.round(state.song.swing * 100);
  $('barReadout').textContent = state.playMode === 'loop' ? 'LOOP' : `${String(state.currentBar).padStart(2, '0')}/${totalBars}`;

  const playBtn = $('btnPlay');
  playBtn.classList.toggle('is-playing', state.playing);
  playBtn.setAttribute('aria-pressed', String(state.playing));
  $('btnPlayLabel').textContent = state.playing ? '재생 중' : '재생';

  const punchPct = Math.round((state.song.drums?.punch ?? 0) * 100);
  $('drumPunchSlider').value = String(punchPct);
  $('drumPunchValue').textContent = `${punchPct}%`;

  const revPct = Math.round((state.song.drums?.reverb ?? 0.18) * 100);
  $('drumReverbSlider').value = String(revPct);
  $('drumReverbValue').textContent = `${revPct}%`;

  const activeKit = state.song.drums?.kit ?? '909-detroit';
  document.querySelectorAll('[data-drum-kit]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.drumKit === activeKit);
  });

  const scPct = Math.round((state.song.mix?.sidechain ?? 0.42) * 100);
  $('mixSidechainSlider').value = String(scPct);
  $('mixSidechainValue').textContent = `${scPct}%`;
}

/* ===== 3D 로터리 노브 SVG 빌더 ===== */
function arcPath(cx, cy, r, startDeg, endDeg) {
  const rad = (deg) => ((deg - 90) * Math.PI) / 180;
  const x1 = cx + r * Math.cos(rad(startDeg));
  const y1 = cy + r * Math.sin(rad(startDeg));
  const x2 = cx + r * Math.cos(rad(endDeg));
  const y2 = cy + r * Math.sin(rad(endDeg));
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function renderKnobs() {
  if (!state.song) return;
  const isPad = state.activeSlot === 'pad';
  const panel = $('synthPanel');
  panel.classList.toggle('is-pad-mode', isPad);

  $('headingSynth').textContent = isPad ? 'POLY RAVE / JUNO SYNTH' : 'TB-303 BASS LINE';
  $('synthSubtitle').textContent = isPad ? '폴리 코드 · 멜로디 레이어' : (state.activeSlot === 'tb303A' ? '애시드 베이스라인 A' : '애시드 카운터라인 B');
  $('controls303').hidden = isPad;
  $('controlsPad').hidden = !isPad;

  for (const [id, slot] of [['slot303A', 'tb303A'], ['slot303B', 'tb303B'], ['slotPad', 'pad']]) {
    const el = $(id);
    const active = state.activeSlot === slot;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-selected', String(active));
  }

  const targetObj = isPad ? (state.song.pad ??= { ...PAD_DEFAULTS }) : state.song[state.activeSlot];
  const liveObj = state.playing && state.liveSnapshot ? state.liveSnapshot[state.activeSlot] : null;
  const viewObj = liveObj ?? targetObj;
  const defaults = isPad ? PAD_DEFAULTS : SYNTH_DEFAULTS;
  const specs = isPad ? KNOB_SPECS_PAD : KNOB_SPECS_303;

  if (!isPad) {
    $('waveSaw').classList.toggle('is-active', viewObj.waveform === 'saw');
    $('waveSaw').setAttribute('aria-pressed', String(viewObj.waveform === 'saw'));
    $('waveSqr').classList.toggle('is-active', viewObj.waveform === 'square');
    $('waveSqr').setAttribute('aria-pressed', String(viewObj.waveform === 'square'));
    const mode = viewObj.driveMode ?? 'classic';
    document.querySelectorAll('[data-drive-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.driveMode === mode);
    });
  } else {
    const preset = viewObj.preset ?? 'ravePad';
    document.querySelectorAll('[data-pad-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.padPreset === preset);
    });
  }

  const container = $('knobRow');
  container.classList.toggle('is-ten', !isPad);
  container.innerHTML = '';
  state.knobNodes.clear();

  const tickLines = Array.from({ length: 11 }, (_, idx) => {
    const deg = -135 + idx * 27;
    const rad = ((deg - 90) * Math.PI) / 180;
    const x1 = 34 + 26 * Math.cos(rad);
    const y1 = 34 + 26 * Math.sin(rad);
    const x2 = 34 + 30.5 * Math.cos(rad);
    const y2 = 34 + 30.5 * Math.sin(rad);
    const major = idx === 0 || idx === 5 || idx === 10;
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${major ? '#1E242E' : '#586273'}" stroke-width="${major ? 1.5 : 1}" stroke-linecap="round"/>`;
  }).join('');

  for (const spec of specs) {
    const value = viewObj[spec.key] ?? defaults[spec.key];
    const norm = normFromValue(spec, value);
    const angle = -135 + norm * 270;
    const uid = `k_${state.activeSlot}_${spec.key}`;
    const arcColor = spec.tone === 'accent' ? '#F0521E' : spec.tone === 'cyan' ? '#22D3EE' : '#3EE5A2';
    const ptrColor = spec.tone === 'accent' ? '#FF6B3D' : spec.tone === 'cyan' ? '#67E8F9' : '#F4F7FA';

    const item = document.createElement('div');
    item.className = `knob-item${spec.tone === 'accent' ? ' is-accent' : spec.tone === 'cyan' ? ' is-cyan' : ''}`;

    const silkEl = document.createElement('span');
    silkEl.className = 'knob-silk';
    silkEl.textContent = spec.silk;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'knob-dial';
    btn.setAttribute('role', 'slider');
    btn.setAttribute('aria-label', `${state.activeSlot} ${spec.label}`);
    btn.setAttribute('aria-valuemin', String(spec.min));
    btn.setAttribute('aria-valuemax', String(spec.max));
    btn.setAttribute('aria-valuenow', String(Math.round(value * 1000) / 1000));
    btn.setAttribute('aria-valuetext', spec.format(value));
    btn.title = `${spec.label}: 상하 드래그 또는 휠 조절 (더블클릭 초기화)`;

    const activeArcD = norm > 0.008 ? arcPath(34, 34, 24.5, -135, angle) : '';
    const bgArcD = arcPath(34, 34, 24.5, -135, 135);

    btn.innerHTML = `
      <svg viewBox="0 0 68 68" aria-hidden="true">
        <defs>
          <radialGradient id="${uid}_cap" cx="36%" cy="30%" r="72%">
            <stop offset="0%" stop-color="#4B5362"/>
            <stop offset="48%" stop-color="#222730"/>
            <stop offset="100%" stop-color="#0E1116"/>
          </radialGradient>
          <linearGradient id="${uid}_rim" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#6A7385"/>
            <stop offset="100%" stop-color="#12151B"/>
          </linearGradient>
        </defs>
        <g>${tickLines}</g>
        <path d="${bgArcD}" fill="none" stroke="rgba(18,21,27,0.22)" stroke-width="2.6" stroke-linecap="round"/>
        <path class="knob-arc" d="${activeArcD}" fill="none" stroke="${arcColor}" stroke-width="2.6" stroke-linecap="round"/>
        <circle cx="34" cy="36.5" r="19" fill="rgba(10,13,18,0.34)"/>
        <circle cx="34" cy="34" r="19.5" fill="url(#${uid}_rim)" stroke="#090B0E" stroke-width="1"/>
        <circle cx="34" cy="34" r="17.2" fill="none" stroke="#151920" stroke-width="2.2" stroke-dasharray="1.8 2.2"/>
        <circle cx="34" cy="34" r="15.2" fill="url(#${uid}_cap)" stroke="rgba(255,255,255,0.16)" stroke-width="0.75"/>
        <g class="knob-pointer-group" transform="rotate(${angle.toFixed(1)} 34 34)">
          <line x1="34" y1="31" x2="34" y2="20.5" stroke="${ptrColor}" stroke-width="2.4" stroke-linecap="round"/>
        </g>
      </svg>`;

    const valEl = document.createElement('span');
    valEl.className = 'knob-readout mono';
    valEl.textContent = spec.format(value);

    const pointerEl = btn.querySelector('.knob-pointer-group');
    const arcPathEl = btn.querySelector('.knob-arc');
    state.knobNodes.set(spec.key, { spec, item, btn, pointerEl, arcPathEl, valEl });

    const applyKnobValue = (nextVal) => {
      const clamped = clamp(nextVal, spec.min, spec.max);
      targetObj[spec.key] = clamped;
      controller.setParam(`${state.activeSlot}.${spec.key}`, clamped);
      const nextNorm = normFromValue(spec, clamped);
      const nextAngle = -135 + nextNorm * 270;
      if (pointerEl) pointerEl.setAttribute('transform', `rotate(${nextAngle.toFixed(1)} 34 34)`);
      if (arcPathEl) arcPathEl.setAttribute('d', nextNorm > 0.008 ? arcPath(34, 34, 24.5, -135, nextAngle) : '');
      valEl.textContent = spec.format(clamped);
      btn.setAttribute('aria-valuenow', String(Math.round(clamped * 1000) / 1000));
      btn.setAttribute('aria-valuetext', spec.format(clamped));
      item.classList.remove('is-auto-moving');
      if (!state.editorDirty) syncEditorFromSong();
      if (['cutoff', 'resonance', 'lfoDepth'].includes(spec.key)) renderArrangement();
    };

    let dragStartY = 0;
    let dragStartNorm = norm;

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      btn.setPointerCapture(e.pointerId);
      state.draggingKnobKey = spec.key;
      dragStartY = e.clientY;
      const curLive = (state.playing && state.liveSnapshot?.[state.activeSlot]?.[spec.key]) ?? targetObj[spec.key] ?? defaults[spec.key];
      dragStartNorm = normFromValue(spec, curLive);
    });
    btn.addEventListener('pointermove', (e) => {
      if (!btn.hasPointerCapture(e.pointerId)) return;
      const delta = (dragStartY - e.clientY) / 135;
      applyKnobValue(valueFromNorm(spec, dragStartNorm + delta));
    });
    const endDrag = (e) => {
      if (state.draggingKnobKey === spec.key) state.draggingKnobKey = null;
      if (btn.hasPointerCapture(e.pointerId)) btn.releasePointerCapture(e.pointerId);
    };
    btn.addEventListener('pointerup', endDrag);
    btn.addEventListener('pointercancel', endDrag);
    btn.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = e.shiftKey ? 0.01 : 0.04;
      const cur = normFromValue(spec, targetObj[spec.key] ?? defaults[spec.key]);
      applyKnobValue(valueFromNorm(spec, cur + (e.deltaY < 0 ? step : -step)));
    }, { passive: false });
    btn.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.01 : 0.05;
      const cur = normFromValue(spec, targetObj[spec.key] ?? defaults[spec.key]);
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        applyKnobValue(valueFromNorm(spec, cur + step));
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        applyKnobValue(valueFromNorm(spec, cur - step));
      }
    });
    btn.addEventListener('dblclick', () => applyKnobValue(defaults[spec.key]));

    item.append(silkEl, btn, valEl);
    container.appendChild(item);
  }
}

function getScaleNotesForSong(minOct = 1, maxOct = 3) {
  if (!state.song) return ['C2', 'D#2', 'F2', 'G2', 'A#2', 'C3'];
  const root = tonicMidi(state.song.key);
  const intervals = SCALES[state.song.scale] ?? SCALES.minor;
  const notes = [];
  for (let oct = minOct; oct <= maxOct; oct++) {
    for (const deg of intervals) {
      const midi = 12 * (oct + 1) + (root % 12) + deg;
      if (midi >= 24 && midi <= 84) notes.push(midiToNote(midi));
    }
  }
  return [...new Set(notes)];
}

function getScaleChordsForSong() {
  if (!state.song) return [{ notes: ['C4', 'D#4', 'G4'], velocity: 0.78, hold: false }];
  const root = (tonicMidi(state.song.key) % 12) + 60; // oct 4
  const scale = SCALES[state.song.scale] ?? SCALES.minor;
  const degreeNote = (idx) => {
    const wrapped = ((idx % scale.length) + scale.length) % scale.length;
    const octShift = Math.floor(idx / scale.length) * 12;
    return midiToNote(root + scale[wrapped] + octShift);
  };
  const chords = [];
  for (let deg = 0; deg < Math.min(7, scale.length); deg++) {
    chords.push({ notes: [degreeNote(deg), degreeNote(deg + 2), degreeNote(deg + 4)], velocity: 0.78, hold: false });
  }
  return chords;
}

function renderPatternSelectors() {
  if (!state.song) return;
  ensureActivePatterns();

  if (state.activeSlot === 'pad') {
    const padIds = Object.keys(state.song.patterns.pad ?? {});
    updateCustomSelect(
      'patternSynthSelect',
      padIds.map((id) => ({ value: id, label: `패드 ${id}`, meta: 'PAD' })),
      state.activePatternPad,
      '패드 없음',
    );
  } else {
    const acidIds = Object.keys(state.song.patterns.tb303);
    updateCustomSelect(
      'patternSynthSelect',
      acidIds.map((id) => ({ value: id, label: `패턴 ${id}`, meta: '303' })),
      state.activePattern303,
      '패턴 없음',
    );
  }

  const drumIds = Object.keys(state.song.patterns.drums);
  updateCustomSelect(
    'patternDrumSelect',
    drumIds.map((id) => ({ value: id, label: `패턴 ${id}`, meta: '909' })),
    state.activePatternDrum,
    '패턴 없음',
  );
}

/* ===== 4박자 그룹 헬퍼 ===== */
function makeBeatRow(headText, makeCell) {
  const row = document.createElement('div');
  row.className = 'seq-track-row';
  const head = document.createElement('div');
  head.className = 'seq-row-head';
  head.textContent = headText;
  row.appendChild(head);

  for (let g = 0; g < 4; g++) {
    const group = document.createElement('div');
    group.className = `seq-beat-group${g % 2 === 1 ? ' is-alt' : ''}`;
    for (let k = 0; k < 4; k++) {
      group.appendChild(makeCell(g * 4 + k));
    }
    row.appendChild(group);
  }
  return row;
}

function makeBeatHeaderBar() {
  const barRow = document.createElement('div');
  barRow.className = 'seq-beat-bar-row';
  barRow.appendChild(document.createElement('div'));
  for (let g = 0; g < 4; g++) {
    const cap = document.createElement('div');
    cap.className = `beat-bar-cap b${g}`;
    barRow.appendChild(cap);
  }
  return barRow;
}

function renderSynthSequencer() {
  if (!state.song) return;
  ensureActivePatterns();
  const grid = $('seqSynthGrid');
  grid.innerHTML = '';

  if (state.activeSlot === 'pad') {
    renderPadSequencer(grid);
    renderKeyboardBar();
    return;
  }

  const pattern = state.song.patterns.tb303[state.activePattern303];
  if (!pattern) {
    renderKeyboardBar();
    return;
  }
  const scaleNotes = getScaleNotesForSong(1, 3);

  grid.appendChild(makeBeatHeaderBar());

  // STEP (클릭 시 건반 입력 커서 이동)
  grid.appendChild(makeBeatRow('STEP', (i) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = `seq-step-num mono${i % 4 === 0 ? ' is-beat' : ''}${state.currentStep === i ? ' is-current' : ''}${state.selectedStep === i ? ' is-selected' : ''}`;
    cell.style.cssText = 'border:0;background:transparent;cursor:pointer;padding:0;';
    cell.dataset.stepCol = String(i);
    cell.textContent = String(i + 1);
    cell.title = `스텝 ${i + 1} 선택 (아래 건반으로 음정 입력)`;
    cell.addEventListener('click', () => {
      state.selectedStep = i;
      renderSynthSequencer();
    });
    return cell;
  }));

  // NOTE
  grid.appendChild(makeBeatRow('NOTE', (i) => {
    const step = pattern.steps[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `seq-cell-btn${step.note == null ? ' is-rest' : ''}${state.currentStep === i ? ' is-current' : ''}${state.selectedStep === i ? ' is-selected' : ''}`;
    btn.dataset.noteCol = String(i);
    btn.textContent = step.note ?? '·';
    btn.title = `스텝 ${i + 1}: 클릭 선택(아래 건반 입력), 휠 음정 변경, 우클릭 쉼표`;

    const cycleNote = (dir) => {
      const cycle = [null, ...scaleNotes];
      const idx = cycle.indexOf(step.note);
      const nextNote = cycle[idx === -1 ? 1 : (idx + dir + cycle.length) % cycle.length];
      const updated = nextNote === null
        ? { note: null, accent: false, slide: false, gate: 0, ratchet: 1 }
        : { note: nextNote, accent: step.accent, slide: step.slide, gate: step.gate || 0.75, ratchet: step.ratchet || 1 };
      pattern.steps[i] = updated;
      controller.setStep(state.activePattern303, i, updated);
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    };
    btn.addEventListener('click', () => {
      state.selectedStep = i;
      if (step.note) {
        const oct = Number(step.note.match(/-?\d+$/)?.[0]);
        if (Number.isFinite(oct)) state.kbdOctave303 = clamp(oct, 1, 4);
      }
      renderSynthSequencer();
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      state.selectedStep = i;
      const updated = step.note == null
        ? { note: scaleNotes[Math.min(7, scaleNotes.length - 1)] ?? 'C2', accent: false, slide: false, gate: 0.75, ratchet: 1 }
        : { note: null, accent: false, slide: false, gate: 0, ratchet: 1 };
      pattern.steps[i] = updated;
      controller.setStep(state.activePattern303, i, updated);
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    });
    btn.addEventListener('wheel', (e) => {
      e.preventDefault();
      state.selectedStep = i;
      cycleNote(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    return btn;
  }));

  // ACC
  grid.appendChild(makeBeatRow('ACC', (i) => {
    const step = pattern.steps[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seq-cell-btn is-mini';
    btn.setAttribute('aria-pressed', String(Boolean(step.accent)));
    btn.title = `스텝 ${i + 1} 악센트 토글`;
    const dot = document.createElement('span');
    dot.className = `led-dot${step.accent ? ' is-on' : ''}`;
    btn.appendChild(dot);
    btn.addEventListener('click', () => {
      if (step.note == null) {
        step.note = scaleNotes[0] ?? 'C2';
        step.gate = 0.75;
        step.ratchet = 1;
      }
      step.accent = !step.accent;
      controller.setStep(state.activePattern303, i, { ...step });
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    });
    return btn;
  }));

  // SLD
  grid.appendChild(makeBeatRow('SLD', (i) => {
    const step = pattern.steps[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seq-cell-btn is-mini';
    btn.setAttribute('aria-pressed', String(Boolean(step.slide)));
    btn.title = `스텝 ${i + 1} 슬라이드(글라이드) 토글`;
    const mark = document.createElement('span');
    mark.className = `sld-mark${step.slide ? ' is-on' : ''}`;
    mark.textContent = step.slide ? '→' : '—';
    btn.appendChild(mark);
    btn.addEventListener('click', () => {
      if (step.note == null) return;
      step.slide = !step.slide;
      controller.setStep(state.activePattern303, i, { ...step });
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    });
    return btn;
  }));

  // RATCHET (32분/64분 부르르 연타)
  grid.appendChild(makeBeatRow('RATCH', (i) => {
    const step = pattern.steps[i];
    const r = step.ratchet ?? 1;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seq-cell-btn is-mini';
    btn.title = `스텝 ${i + 1} 래칫 연타 (1× → 2× → 3× → 4×)`;
    const badge = document.createElement('span');
    badge.className = `ratch-badge mono${r > 1 ? ' is-on' : ''}`;
    badge.textContent = r > 1 ? `×${r}` : '·';
    btn.appendChild(badge);
    btn.addEventListener('click', () => {
      if (step.note == null) return;
      step.ratchet = r >= 4 ? 1 : r + 1;
      controller.setStep(state.activePattern303, i, { ...step });
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    });
    return btn;
  }));
  renderKeyboardBar();
}

function renderPadSequencer(grid) {
  const padBank = state.song.patterns.pad ?? {};
  const pattern = padBank[state.activePatternPad];
  if (!pattern) {
    const empty = document.createElement('div');
    empty.style.cssText = 'padding:18px;text-align:center;color:#465061;font-size:12px;';
    empty.innerHTML = '이 곡에는 아직 멜로디·PAD 패턴이 없습니다. 상단 <strong>코드 생성</strong>을 눌러 멜로디/코드 레이어를 추가하세요.';
    grid.appendChild(empty);
    return;
  }

  grid.appendChild(makeBeatHeaderBar());

  grid.appendChild(makeBeatRow('STEP', (i) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = `seq-step-num mono${i % 4 === 0 ? ' is-beat' : ''}${state.currentStep === i ? ' is-current' : ''}${state.selectedStep === i ? ' is-selected' : ''}`;
    cell.style.cssText = 'border:0;background:transparent;cursor:pointer;padding:0;';
    cell.dataset.stepCol = String(i);
    cell.textContent = String(i + 1);
    cell.title = `스텝 ${i + 1} 선택 (아래 건반으로 멜로디/코드 입력)`;
    cell.addEventListener('click', () => {
      state.selectedStep = i;
      renderSynthSequencer();
    });
    return cell;
  }));

  grid.appendChild(makeBeatRow('NOTE', (i) => {
    const step = pattern.steps[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    const cls = step.hold ? ' is-hold' : step.notes?.length ? ' is-pad-chord' : ' is-rest';
    btn.className = `seq-cell-btn${cls}${state.currentStep === i ? ' is-current' : ''}${state.selectedStep === i ? ' is-selected' : ''}`;
    btn.dataset.noteCol = String(i);
    btn.textContent = formatPadStepLabel(step);
    btn.title = `스텝 ${i + 1}: 클릭 선택(아래 건반으로 멜로디/코드 입력), Shift+클릭(길게 유지), 우클릭(쉼표)`;

    btn.addEventListener('click', (e) => {
      state.selectedStep = i;
      if (e.shiftKey) {
        const next = step.hold ? { notes: [], velocity: 0, hold: false } : { notes: [], velocity: 0, hold: true };
        pattern.steps[i] = next;
        controller.setPadStep(state.activePatternPad, i, next);
        if (!state.editorDirty) syncEditorFromSong();
      }
      renderSynthSequencer();
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      state.selectedStep = i;
      const next = { notes: [], velocity: 0, hold: false };
      pattern.steps[i] = next;
      controller.setPadStep(state.activePatternPad, i, next);
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    });
    return btn;
  }));

  grid.appendChild(makeBeatRow('HOLD', (i) => {
    const step = pattern.steps[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seq-cell-btn is-mini';
    btn.title = `스텝 ${i + 1} 음/코드 서스테인(길게 끌기) 토글`;
    const dot = document.createElement('span');
    dot.className = `led-dot is-cyan${step.hold ? ' is-on' : ''}`;
    btn.appendChild(dot);
    btn.addEventListener('click', () => {
      state.selectedStep = i;
      const next = step.hold ? { notes: [], velocity: 0, hold: false } : { notes: [], velocity: 0, hold: true };
      pattern.steps[i] = next;
      controller.setPadStep(state.activePatternPad, i, next);
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    });
    return btn;
  }));
}

/* ===== 실기 TB-303 · 멜로디/코드 13건반 스텝 입력기 ===== */
function getScalePitchClasses() {
  if (!state.song) return new Set([0, 2, 3, 5, 7, 8, 10]);
  const root = tonicMidi(state.song.key) % 12;
  const intervals = SCALES[state.song.scale] ?? SCALES.minor;
  return new Set(intervals.map((deg) => (root + deg) % 12));
}

function handleKeyboardNoteInput(semiOffset) {
  if (!state.song) return;
  ensureActivePatterns();
  const isPad = state.activeSlot === 'pad';
  const i = clamp(state.selectedStep, 0, 15);
  const oct = isPad ? state.kbdOctavePad : state.kbdOctave303;
  const midi = 12 * (oct + 1) + semiOffset;
  const noteName = midiToNote(clamp(midi, 24, 96));

  if (!isPad) {
    const pattern = state.song.patterns.tb303[state.activePattern303];
    if (!pattern) return;
    const prev = pattern.steps[i];
    const updated = {
      note: noteName,
      accent: prev?.accent ?? false,
      slide: prev?.slide ?? false,
      gate: prev?.gate || 0.75,
      ratchet: prev?.ratchet || 1,
    };
    pattern.steps[i] = updated;
    controller.setStep(state.activePattern303, i, updated);
    if (state.kbdAutoStep) state.selectedStep = (i + 1) % 16;
  } else {
    const pattern = state.song.patterns.pad?.[state.activePatternPad];
    if (!pattern) return;
    const prev = pattern.steps[i];
    if (state.padEntryMode === 'chord') {
      const existing = Array.isArray(prev?.notes) ? [...prev.notes] : [];
      const existsIdx = existing.indexOf(noteName);
      if (existsIdx >= 0) existing.splice(existsIdx, 1);
      else if (existing.length < 6) existing.push(noteName);
      existing.sort((a, b) => noteToMidi(a) - noteToMidi(b));
      const updated = existing.length
        ? { notes: existing, velocity: 0.82, hold: false }
        : { notes: [], velocity: 0, hold: false };
      pattern.steps[i] = updated;
      controller.setPadStep(state.activePatternPad, i, updated);
    } else {
      const updated = { notes: [noteName], velocity: 0.86, hold: false };
      pattern.steps[i] = updated;
      controller.setPadStep(state.activePatternPad, i, updated);
      if (state.kbdAutoStep) state.selectedStep = (i + 1) % 16;
    }
  }
  if (!state.editorDirty) syncEditorFromSong();
  renderSynthSequencer();
}

function renderKeyboardBar() {
  const bar = $('hwKeyboardBar');
  if (!bar || !state.song) return;
  bar.innerHTML = '';

  const isPad = state.activeSlot === 'pad';
  const i = clamp(state.selectedStep, 0, 15);
  const pattern = isPad ? state.song.patterns.pad?.[state.activePatternPad] : state.song.patterns.tb303?.[state.activePattern303];
  const step = pattern?.steps?.[i];
  const oct = isPad ? state.kbdOctavePad : state.kbdOctave303;
  const scalePCs = getScalePitchClasses();

  const activeNotes = new Set();
  if (!isPad && step?.note) activeNotes.add(step.note);
  if (isPad && Array.isArray(step?.notes)) step.notes.forEach((n) => activeNotes.add(n));

  // 좌측: 선택 스텝 상태
  const status = document.createElement('div');
  status.className = 'hw-kbd-status';
  const tag = document.createElement('span');
  tag.className = 'hw-kbd-step-tag mono';
  tag.textContent = `STEP ${String(i + 1).padStart(2, '0')} · ${isPad ? (state.padEntryMode === 'chord' ? 'CHORD' : 'MELODY') : '303 WRITE'}`;
  const readout = document.createElement('span');
  readout.className = 'hw-kbd-note-readout mono';
  readout.textContent = isPad
    ? (step?.hold ? 'HOLD (—)' : step?.notes?.length ? step.notes.join('+') : 'REST (·)')
    : (step?.note ? `${step.note}${step.accent ? '!' : ''}${step.slide ? '~' : ''}` : 'REST (·)');
  status.append(tag, readout);

  // 중앙: 실기 13건반 (C ~ C')
  const piano = document.createElement('div');
  piano.className = 'piano-keys';
  piano.title = '건반 클릭 또는 PC 키보드 A~K(검은건반 W,E,T,Y,U)로 스텝 음정 입력';
  for (const k of PIANO_KEYS) {
    const midi = 12 * (oct + 1) + k.semi;
    const noteName = midiToNote(midi);
    const inScale = scalePCs.has(k.semi % 12);
    const isActive = activeNotes.has(noteName);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `piano-key ${k.black ? 'is-black' : 'is-white'}${inScale ? ' is-in-scale' : ''}${isActive ? ' is-active' : ''}`;
    if (k.black) btn.style.left = `${k.left}px`;
    btn.textContent = k.name;
    btn.title = `${noteName} (키보드 ${k.key.toUpperCase()})${inScale ? ' · 현재 스케일 음' : ''}`;
    btn.addEventListener('click', () => handleKeyboardNoteInput(k.semi));
    piano.appendChild(btn);
  }

  // 우측: TB-303 / 멜로디 스텝 제어 버튼
  const actions = document.createElement('div');
  actions.className = 'hw-kbd-actions';

  const mkBtn = (label, cls, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `kbd-mini-btn${cls ? ' ' + cls : ''}`;
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', onClick);
    return b;
  };

  actions.append(
    mkBtn('OCT−', '', '한 옥타브 내리기 (Z)', () => {
      if (isPad) state.kbdOctavePad = clamp(state.kbdOctavePad - 1, 2, 6);
      else state.kbdOctave303 = clamp(state.kbdOctave303 - 1, 1, 4);
      renderKeyboardBar();
    }),
    (() => {
      const o = document.createElement('span');
      o.className = 'kbd-oct-readout mono';
      o.textContent = `O${oct}`;
      return o;
    })(),
    mkBtn('OCT+', '', '한 옥타브 올리기 (X)', () => {
      if (isPad) state.kbdOctavePad = clamp(state.kbdOctavePad + 1, 2, 6);
      else state.kbdOctave303 = clamp(state.kbdOctave303 + 1, 1, 4);
      renderKeyboardBar();
    }),
  );

  if (!isPad) {
    actions.append(
      mkBtn('ACC', step?.accent ? 'is-on' : '', '선택 스텝 악센트 토글', () => {
        if (!pattern || !step?.note) return;
        step.accent = !step.accent;
        controller.setStep(state.activePattern303, i, { ...step });
        if (!state.editorDirty) syncEditorFromSong();
        renderSynthSequencer();
      }),
      mkBtn('SLD', step?.slide ? 'is-on-mint' : '', '선택 스텝 슬라이드 토글', () => {
        if (!pattern || !step?.note) return;
        step.slide = !step.slide;
        controller.setStep(state.activePattern303, i, { ...step });
        if (!state.editorDirty) syncEditorFromSong();
        renderSynthSequencer();
      }),
    );
  } else {
    actions.append(
      mkBtn('단음', state.padEntryMode === 'note' ? 'is-on-cyan' : '', '멜로디 단음 입력 모드', () => {
        state.padEntryMode = 'note';
        renderKeyboardBar();
      }),
      mkBtn('코드', state.padEntryMode === 'chord' ? 'is-on-cyan' : '', '화음 쌓기/코드 입력 모드', () => {
        state.padEntryMode = 'chord';
        renderKeyboardBar();
      }),
      mkBtn('HOLD', step?.hold ? 'is-on-cyan' : '', '선택 스텝 서스테인(음 길게 끌기) 토글', () => {
        if (!pattern) return;
        const next = step?.hold ? { notes: [], velocity: 0, hold: false } : { notes: [], velocity: 0, hold: true };
        pattern.steps[i] = next;
        controller.setPadStep(state.activePatternPad, i, next);
        if (state.kbdAutoStep && next.hold) state.selectedStep = (i + 1) % 16;
        if (!state.editorDirty) syncEditorFromSong();
        renderSynthSequencer();
      }),
    );
  }

  actions.append(
    mkBtn('REST', '', '선택 스텝 쉼표 비우기 (Backspace)', () => {
      if (!pattern) return;
      if (!isPad) {
        const next = { note: null, accent: false, slide: false, gate: 0, ratchet: 1 };
        pattern.steps[i] = next;
        controller.setStep(state.activePattern303, i, next);
      } else {
        const next = { notes: [], velocity: 0, hold: false };
        pattern.steps[i] = next;
        controller.setPadStep(state.activePatternPad, i, next);
      }
      if (state.kbdAutoStep) state.selectedStep = (i + 1) % 16;
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    }),
    mkBtn('자동진행', state.kbdAutoStep ? 'is-on-mint' : '', '건반 입력 후 자동으로 다음 스텝 이동 (실기 TB-303 방식)', () => {
      state.kbdAutoStep = !state.kbdAutoStep;
      renderKeyboardBar();
    }),
  );

  bar.append(status, piano, actions);

  if (isPad && pattern && state.padEntryMode === 'chord') {
    const chords = getScaleChordsForSong();
    const chipRow = document.createElement('div');
    chipRow.className = 'pad-chord-chips';
    chords.forEach((ch, idx) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chord-chip';
      chip.textContent = ROMAN_DEGREES[idx] ?? String(idx + 1);
      chip.title = `${ch.notes.join('+')} 스케일 코드 입력`;
      chip.addEventListener('click', () => {
        pattern.steps[i] = { ...ch, notes: [...ch.notes] };
        controller.setPadStep(state.activePatternPad, i, pattern.steps[i]);
        if (state.kbdAutoStep) state.selectedStep = (i + 1) % 16;
        if (!state.editorDirty) syncEditorFromSong();
        renderSynthSequencer();
      });
      chipRow.appendChild(chip);
    });
    bar.appendChild(chipRow);
  }
}

/* ===== TR-909 실기 악기별 노브 스트립 ===== */
function renderDrumVoiceStrip() {
  const strip = $('drumVoiceStrip');
  if (!strip || !state.song) return;
  strip.innerHTML = '';

  const voiceId = state.selectedDrumVoice;
  const track = DRUM_TRACKS.find((t) => t.id === voiceId) ?? DRUM_TRACKS[0];
  const voiceParams = state.song.drums[track.id];
  const voiceDefaults = DRUM_DEFAULTS[track.id];
  const specs = DRUM_VOICE_KNOBS[track.id] ?? DRUM_VOICE_KNOBS.bd;

  const left = document.createElement('div');
  left.className = 'drum-voice-strip-left';

  const seg = document.createElement('div');
  seg.className = 'seg-group';
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'TR-909 노브 편집 악기 선택');
  for (const t of DRUM_TRACKS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `seg-btn seg-xs mono${t.id === track.id ? ' is-active' : ''}`;
    b.textContent = t.code;
    b.title = `${t.code} ${t.name} 실기 노브 선택`;
    b.addEventListener('click', () => {
      state.selectedDrumVoice = t.id;
      renderDrumVoiceStrip();
      renderDrumMatrix();
    });
    seg.appendChild(b);
  }

  const badge = document.createElement('span');
  badge.className = 'drum-voice-badge mono';
  badge.textContent = `${track.code} · ${track.hwName}`;
  left.append(seg, badge);

  const knobRow = document.createElement('div');
  knobRow.className = 'drum-vknob-row';

  for (const spec of specs) {
    const value = voiceParams[spec.key] ?? voiceDefaults[spec.key];
    const norm = normFromValue(spec, value);
    const angle = -135 + norm * 270;
    const uid = `dk_${track.id}_${spec.key}`;
    const bgArcD = arcPath(24, 24, 18, -135, 135);
    const activeArcD = norm > 0.008 ? arcPath(24, 24, 18, -135, angle) : '';

    const wrap = document.createElement('div');
    wrap.className = 'drum-vknob';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'drum-vknob-dial';
    btn.setAttribute('role', 'slider');
    btn.setAttribute('aria-label', `${track.code} ${spec.label}`);
    btn.setAttribute('aria-valuemin', String(spec.min));
    btn.setAttribute('aria-valuemax', String(spec.max));
    btn.setAttribute('aria-valuenow', String(Math.round(value * 1000) / 1000));
    btn.title = `${track.code} ${spec.label}: 상하 드래그/휠 조절 (더블클릭 초기화)`;
    btn.innerHTML = `
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <defs>
          <radialGradient id="${uid}_c" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stop-color="#4B5362"/>
            <stop offset="55%" stop-color="#1E232C"/>
            <stop offset="100%" stop-color="#0C0F14"/>
          </radialGradient>
        </defs>
        <path d="${bgArcD}" fill="none" stroke="rgba(24,20,12,0.24)" stroke-width="2.4" stroke-linecap="round"/>
        <path class="knob-arc" d="${activeArcD}" fill="none" stroke="#F0521E" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="24" cy="24" r="14" fill="url(#${uid}_c)" stroke="#090B0E" stroke-width="1"/>
        <g class="knob-pointer-group" transform="rotate(${angle.toFixed(1)} 24 24)">
          <line x1="24" y1="22" x2="24" y2="12.5" stroke="#FF8E63" stroke-width="2.2" stroke-linecap="round"/>
        </g>
      </svg>`;

    const meta = document.createElement('div');
    meta.className = 'drum-vknob-meta';
    const silk = document.createElement('span');
    silk.className = 'drum-vknob-silk mono';
    silk.textContent = spec.silk;
    const valEl = document.createElement('span');
    valEl.className = 'drum-vknob-val mono';
    valEl.textContent = spec.format(value);
    meta.append(silk, valEl);

    const pointerEl = btn.querySelector('.knob-pointer-group');
    const arcEl = btn.querySelector('.knob-arc');

    const applyVal = (nextVal) => {
      const clamped = spec.key === 'tune' ? Math.round(clamp(nextVal, spec.min, spec.max)) : clamp(nextVal, spec.min, spec.max);
      voiceParams[spec.key] = clamped;
      controller.setParam(`drums.${track.id}.${spec.key}`, clamped);
      const nextNorm = normFromValue(spec, clamped);
      const nextAngle = -135 + nextNorm * 270;
      if (pointerEl) pointerEl.setAttribute('transform', `rotate(${nextAngle.toFixed(1)} 24 24)`);
      if (arcEl) arcEl.setAttribute('d', nextNorm > 0.008 ? arcPath(24, 24, 18, -135, nextAngle) : '');
      valEl.textContent = spec.format(clamped);
      btn.setAttribute('aria-valuenow', String(Math.round(clamped * 1000) / 1000));
      if (spec.key === 'level') renderDrumMatrix();
      if (!state.editorDirty) syncEditorFromSong();
    };

    let dragY = 0;
    let startNorm = norm;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      btn.setPointerCapture(e.pointerId);
      dragY = e.clientY;
      startNorm = normFromValue(spec, voiceParams[spec.key] ?? voiceDefaults[spec.key]);
    });
    btn.addEventListener('pointermove', (e) => {
      if (!btn.hasPointerCapture(e.pointerId)) return;
      applyVal(valueFromNorm(spec, startNorm + (dragY - e.clientY) / 120));
    });
    const endDrag = (e) => {
      if (btn.hasPointerCapture(e.pointerId)) btn.releasePointerCapture(e.pointerId);
    };
    btn.addEventListener('pointerup', endDrag);
    btn.addEventListener('pointercancel', endDrag);
    btn.addEventListener('wheel', (e) => {
      e.preventDefault();
      const cur = normFromValue(spec, voiceParams[spec.key] ?? voiceDefaults[spec.key]);
      applyVal(valueFromNorm(spec, cur + (e.deltaY < 0 ? 0.05 : -0.05)));
    }, { passive: false });
    btn.addEventListener('dblclick', () => applyVal(voiceDefaults[spec.key]));

    wrap.append(btn, meta);
    knobRow.appendChild(wrap);
  }

  strip.append(left, knobRow);
}

/* ===== TR-909 4박자 그룹 매트릭스 ===== */
function renderDrumMatrix() {
  if (!state.song) return;
  ensureActivePatterns();
  const pattern = state.song.patterns.drums[state.activePatternDrum];
  const container = $('drumMatrix');
  container.innerHTML = '';
  if (!pattern) return;

  // Beat color bars + step numbers header
  const headerRow = document.createElement('div');
  headerRow.className = 'drum-row';
  const h1 = document.createElement('div');
  h1.className = 'drum-col-head';
  h1.textContent = 'VOICE';
  const hMute = document.createElement('div');
  hMute.className = 'drum-col-head';
  hMute.style.textAlign = 'center';
  hMute.textContent = 'M';
  const h2 = document.createElement('div');
  h2.className = 'drum-col-head';
  h2.textContent = 'LEVEL';
  headerRow.append(h1, hMute, h2);

  for (let g = 0; g < 4; g++) {
    const grp = document.createElement('div');
    grp.className = 'drum-group';
    for (let k = 0; k < 4; k++) {
      const i = g * 4 + k;
      const num = document.createElement('div');
      num.className = `drum-step-num mono${state.currentStep === i ? ' is-current' : ''}`;
      num.dataset.drumStepHead = String(i);
      num.textContent = String(i + 1);
      grp.appendChild(num);
    }
    headerRow.appendChild(grp);
  }
  container.appendChild(headerRow);

  for (const track of DRUM_TRACKS) {
    const row = document.createElement('div');
    row.className = 'drum-row';
    const voiceSettings = state.song.drums[track.id];
    const velocities = pattern.tracks[track.id];
    const rollRow = pattern.rolls?.[track.id];

    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = `drum-track-btn${state.selectedDrumVoice === track.id ? ' is-selected' : ''}${voiceSettings.mute ? ' is-muted' : ''}`;
    nameBtn.innerHTML = `<span class="drum-code">${track.code}</span><span class="drum-name">${track.name}</span>`;
    nameBtn.title = `${track.code} ${track.name} 선택 (상단 실기 909 노브 제어)`;
    nameBtn.addEventListener('click', () => {
      state.selectedDrumVoice = track.id;
      renderDrumVoiceStrip();
      renderDrumMatrix();
    });

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = `drum-mute-btn mono${voiceSettings.mute ? ' is-muted' : ''}`;
    muteBtn.textContent = 'M';
    muteBtn.title = `${track.code} ${track.name} 라이브 뮤트 토글`;
    muteBtn.setAttribute('aria-pressed', String(Boolean(voiceSettings.mute)));
    muteBtn.addEventListener('click', () => {
      voiceSettings.mute = !voiceSettings.mute;
      controller.setDrumMute(track.id, voiceSettings.mute);
      if (!state.editorDirty) syncEditorFromSong();
      renderDrumMatrix();
    });

    const meter = document.createElement('div');
    meter.className = 'led-meter';
    meter.setAttribute('role', 'group');
    meter.setAttribute('aria-label', `${track.code} 음량 ${Math.round(voiceSettings.level * 100)}%`);
    const litCount = Math.round(voiceSettings.level * 9);
    for (let s = 0; s < 9; s++) {
      const seg = document.createElement('button');
      seg.type = 'button';
      const heat = s >= 7 ? ' is-hot' : s >= 5 ? ' is-warm' : '';
      seg.className = `led-seg${s < litCount ? ' is-lit' + heat : ''}`;
      seg.setAttribute('aria-label', `${track.code} 음량 ${Math.round(((s + 1) / 9) * 100)}%`);
      seg.addEventListener('click', () => {
        const nextLevel = Math.round(((s + 1) / 9) * 100) / 100;
        voiceSettings.level = nextLevel;
        controller.setParam(`drums.${track.id}.level`, nextLevel);
        if (state.selectedDrumVoice === track.id) renderDrumVoiceStrip();
        if (!state.editorDirty) syncEditorFromSong();
        renderDrumMatrix();
      });
      meter.appendChild(seg);
    }

    row.append(nameBtn, muteBtn, meter);

    for (let g = 0; g < 4; g++) {
      const grp = document.createElement('div');
      grp.className = `drum-group${g % 2 === 1 ? ' is-alt' : ''}`;
      for (let k = 0; k < 4; k++) {
        const i = g * 4 + k;
        const vel = velocities[i];
        const marker = rollRow?.[i];
        const pad = document.createElement('button');
        pad.type = 'button';
        let levelClass = '';
        if (marker && ROLL_TAGS[marker]) levelClass = ' is-roll';
        else if (vel >= 0.9) levelClass = ' is-accent';
        else if (vel >= 0.6) levelClass = ' is-normal';
        else if (vel > 0.05) levelClass = ' is-ghost';
        pad.className = `drum-pad${levelClass}${state.currentStep === i ? ' is-current' : ''}`;
        pad.dataset.drumPadStep = String(i);
        if (marker && ROLL_TAGS[marker]) {
          pad.innerHTML = `<span class="drum-pad-tag">${ROLL_TAGS[marker]}</span>`;
        }
        pad.title = `${track.code} 스텝 ${i + 1}: 클릭(일반/강세), Shift+클릭(고스트), 우클릭(2×/3× 롤·플램)`;
        pad.addEventListener('click', (e) => {
          let token;
          if (e.shiftKey) token = vel > 0.05 && vel < 0.6 ? '.' : 'g';
          else if (marker || vel >= 0.9) token = '.';
          else if (vel <= 0.05) token = 'x';
          else token = 'X';
          applyDrumStepToken(pattern, track.id, i, token);
        });
        pad.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const cycle = [null, 'r', 'R', 'f'];
          const next = cycle[(cycle.indexOf(marker ?? null) + 1) % cycle.length];
          applyDrumStepToken(pattern, track.id, i, next ?? 'x');
        });
        grp.appendChild(pad);
      }
      row.appendChild(grp);
    }
    container.appendChild(row);
  }
}

function applyDrumStepToken(pattern, voice, stepIndex, token) {
  const velMap = { X: 1, x: 0.78, o: 0.42, g: 0.24, '.': 0, r: 0.56, R: 0.65, f: 0.46 };
  pattern.tracks[voice][stepIndex] = velMap[token] ?? 0;
  if (Object.hasOwn(DRUM_ROLLS, token)) {
    pattern.rolls ??= {};
    pattern.rolls[voice] ??= Array(16).fill(null);
    pattern.rolls[voice][stepIndex] = token;
  } else if (pattern.rolls?.[voice]) {
    pattern.rolls[voice][stepIndex] = null;
  }
  controller.setDrumStep(state.activePatternDrum, voice, stepIndex, token);
  if (!state.editorDirty) syncEditorFromSong();
  renderDrumMatrix();
}

/* ===== 오토메이션 · 편곡 타임라인 ===== */
function renderArrangement() {
  if (!state.song) return;
  const bounds = getSectionBounds(state.song);
  const totalBars = bounds.reduce((sum, b) => sum + b.section.bars, 0);
  const activeBound = bounds[state.currentSectionIndex] ?? bounds[0];
  if (activeBound) {
    $('activeSectionLabel').textContent = `${activeBound.section.name} · ${activeBound.section.bars}마디`;
  }

  const ruler = $('barRuler');
  ruler.innerHTML = '';
  const marks = [...new Set([...bounds.map((b) => b.startBar), totalBars])];
  for (const bar of marks) {
    const span = document.createElement('span');
    span.textContent = String(bar);
    if (bar === activeBound?.startBar) span.className = 'is-current';
    ruler.appendChild(span);
  }

  const svg = $('automationSvg');
  const W = 820;
  const H = 76;
  const padY = 7;
  const plotH = H - padY * 2;
  const cutoffToY = (hz) => padY + (1 - clamp(Math.log(clamp(hz, 80, 6000) / 80) / Math.log(6000 / 80), 0, 1)) * plotH;
  const unitToY = (v) => padY + (1 - clamp(v, 0, 1)) * plotH;

  const cutoffPts = [];
  const resPts = [];
  const thirdPts = [];
  const boundaries = [];
  let runCut = state.song.tb303A.cutoff;
  let runRes = state.song.tb303A.resonance;
  let runThird = state.song.tb303A.lfoDepth ?? 0;

  for (const { section, startBar } of bounds) {
    const xStart = ((startBar - 1) / totalBars) * W;
    const xEnd = ((startBar - 1 + section.bars) / totalBars) * W;
    if (startBar > 1) boundaries.push(xStart);

    const cutAuto = section.automation?.find((a) => a.target === 'tb303A.cutoff');
    const resAuto = section.automation?.find((a) => a.target === 'tb303A.resonance');
    const thirdAuto = section.automation?.find((a) => a.target === 'tb303A.lfoDepth' || a.target === 'pad.level');
    const samples = Math.max(2, section.bars);
    for (let s = 0; s <= samples; s++) {
      const t = s / samples;
      const x = xStart + t * (xEnd - xStart);
      cutoffPts.push(`${x.toFixed(1)},${cutoffToY(cutAuto ? automationValue(cutAuto, t) : runCut).toFixed(1)}`);
      resPts.push(`${x.toFixed(1)},${unitToY(resAuto ? automationValue(resAuto, t) : runRes).toFixed(1)}`);
      thirdPts.push(`${x.toFixed(1)},${unitToY(thirdAuto ? automationValue(thirdAuto, t) : runThird).toFixed(1)}`);
    }
    if (cutAuto) runCut = cutAuto.to;
    if (resAuto) runRes = resAuto.to;
    if (thirdAuto) runThird = thirdAuto.to;
  }

  const gridLines = `<g stroke="#1E2735" stroke-width="1"><line x1="0" y1="${padY}" x2="${W}" y2="${padY}"/><line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}"/><line x1="0" y1="${H - padY}" x2="${W}" y2="${H - padY}"/></g>`;
  const divLines = `<g stroke="#2F3B4F" stroke-width="1" stroke-dasharray="3 3">${boundaries.map((x) => `<line x1="${x.toFixed(1)}" y1="0" x2="${x.toFixed(1)}" y2="${H}"/>`).join('')}</g>`;
  svg.innerHTML = `${gridLines}${divLines}<polyline fill="none" stroke="#3B82F6" stroke-width="2" points="${cutoffPts.join(' ')}"/><polyline fill="none" stroke="#F0521E" stroke-width="2" points="${resPts.join(' ')}"/><polyline fill="none" stroke="#3EE5A2" stroke-width="1.6" stroke-dasharray="4 2" points="${thirdPts.join(' ')}"/>`;

  const blocksEl = $('sectionBlocks');
  blocksEl.innerHTML = '';
  for (const { index, section, startBar } of bounds) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `section-block${index === state.currentSectionIndex ? ' is-active' : ''}`;
    btn.style.flex = `${section.bars} 1 0px`;
    const dots = [
      section.tb303A ? '<span class="layer-dot d-303" title="303"></span>' : '',
      section.pad ? '<span class="layer-dot d-pad" title="POLY PAD"></span>' : '',
      section.drums ? '<span class="layer-dot d-909" title="909"></span>' : '',
    ].join('');
    btn.innerHTML = `<span class="sec-block-title">${escapeHtml(section.name)}</span><span class="sec-block-dots">${dots}<span>${section.bars}B</span></span>`;
    btn.title = `${section.name} (${startBar}~${startBar + section.bars - 1}마디) — 클릭하여 이동`;
    btn.setAttribute('aria-pressed', String(index === state.currentSectionIndex));
    btn.addEventListener('click', () => {
      if (state.playMode === 'loop') setPlayMode('song', { silent: true });
      state.currentSectionIndex = index;
      state.currentBar = startBar;
      state.userPinnedSynthPattern = false;
      state.userPinnedDrumPattern = false;
      if (state.activeSlot === 'pad' && section.pad) state.activePatternPad = section.pad;
      else if (section[state.activeSlot]) state.activePattern303 = section[state.activeSlot];
      else if (section.tb303A) state.activePattern303 = section.tb303A;
      if (section.drums) state.activePatternDrum = section.drums;
      controller.jumpToBar(startBar);
      updateTopbar();
      renderPatternSelectors();
      renderSynthSequencer();
      renderDrumMatrix();
      renderArrangement();
      updatePlayhead((startBar - 1) / totalBars);
    });
    blocksEl.appendChild(btn);
  }
}

function updatePlayhead(progress01) {
  $('playheadLine').style.left = `${clamp(progress01 * 100, 0, 100).toFixed(2)}%`;
}

function renderAnalysis() {
  const a = state.analysis;
  if (!a) return;
  const scaleName = SCALE_LABELS[a.scale] ?? a.scale;
  $('metricKey').textContent = `${Math.round(a.scaleAdherencePct)}% · ${a.key} ${scaleName}`;
  $('metricVariety').textContent = Number(a.loopVarietyScore ?? 0).toFixed(2);
  $('metricLufs').textContent = Number.isFinite(a.integratedLufs) ? `${a.integratedLufs.toFixed(1)} LUFS` : '--';
  $('metricClip').textContent = `${a.clippingSamples ?? 0}건`;
  if (!state.playing && Number.isFinite(a.truePeakDb)) {
    $('peakReadout').textContent = `${a.truePeakDb.toFixed(1)}dB`;
  }

  const lowEnd = a.lowEndSeparation;
  $('diagLowEndBadge').textContent = lowEnd ? `${lowEnd.message} · CREST ${a.crestFactorDb?.toFixed(1) ?? '--'}dB` : '분석 완료';

  const specEl = $('spectralBars');
  specEl.innerHTML = '';
  if (a.spectralBalance) {
    const bands = [
      { label: 'SUB <80Hz', value: a.spectralBalance.subPct },
      { label: 'BASS 80-250', value: a.spectralBalance.bassPct },
      { label: 'MID 250-2k', value: a.spectralBalance.midPct },
      { label: 'HIGH >2kHz', value: a.spectralBalance.highPct },
    ];
    for (const band of bands) {
      const row = document.createElement('div');
      row.className = 'bar-stat-row';
      row.innerHTML = `<span class="mono">${band.label}</span><div class="bar-stat-track"><div class="bar-stat-fill" style="width:${clamp(band.value, 0, 100).toFixed(1)}%"></div></div><span class="mono" style="text-align:right">${band.value.toFixed(1)}%</span>`;
      specEl.appendChild(row);
    }
  }

  const secEl = $('sectionEnergyBars');
  secEl.innerHTML = '';
  if (Array.isArray(a.sectionEnergies)) {
    for (const sec of a.sectionEnergies) {
      const pct = clamp(((sec.rmsDb + 36) / 30) * 100, 4, 100);
      const isHot = /drop|peak|scream|higher/i.test(sec.name);
      const row = document.createElement('div');
      row.className = 'bar-stat-row';
      row.innerHTML = `<span>${escapeHtml(sec.name)}</span><div class="bar-stat-track"><div class="bar-stat-fill${isHot ? ' is-accent' : ''}" style="width:${pct.toFixed(1)}%"></div></div><span class="mono" style="text-align:right">${sec.rmsDb.toFixed(1)}dB</span>`;
      secEl.appendChild(row);
    }
  }

  const sugEl = $('suggestionList');
  sugEl.innerHTML = '';
  for (const item of a.suggestions ?? []) {
    const li = document.createElement('li');
    li.className = 'suggestion-item';
    li.innerHTML = `<span class="suggestion-path mono">${escapeHtml(item.path)}</span><span>${escapeHtml(item.message)}</span><span class="suggestion-hint">${escapeHtml(item.hint)}</span>`;
    sugEl.appendChild(li);
  }

  if (!state.playing && Array.isArray(a.oscilloscopePreview) && a.oscilloscopePreview.length) {
    state.lastScope = a.oscilloscopePreview;
    drawOscilloscope(a.oscilloscopePreview);
  }
}

function drawOscilloscope(samples) {
  const canvas = $('scopeCanvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = '#0D1218';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#1A2330';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < 4; i++) {
    const y = Math.round((h * i) / 4) + 0.5;
    ctx.moveTo(0, y); ctx.lineTo(w, y);
  }
  for (let i = 1; i < 8; i++) {
    const x = Math.round((w * i) / 8) + 0.5;
    ctx.moveTo(x, 0); ctx.lineTo(x, h);
  }
  ctx.stroke();

  ctx.strokeStyle = '#273447';
  ctx.beginPath();
  ctx.moveTo(0, Math.round(h / 2) + 0.5);
  ctx.lineTo(w, Math.round(h / 2) + 0.5);
  ctx.stroke();

  if (!samples || !samples.length) return;
  const len = samples.length;
  ctx.save();
  ctx.strokeStyle = 'rgba(62, 229, 162, 0.28)';
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < len; i++) {
    const x = (i / Math.max(1, len - 1)) * w;
    const y = h / 2 - clamp(samples[i], -1, 1) * (h * 0.42);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.strokeStyle = '#3EE5A2';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function updateLiveStepHighlight(step, bar, sectionIndex) {
  const prevStep = state.currentStep;
  const prevSection = state.currentSectionIndex;
  state.currentStep = step;
  state.currentBar = bar;
  state.currentSectionIndex = sectionIndex;

  if (state.playMode === 'loop') {
    $('barReadout').textContent = 'LOOP';
  } else {
    $('barReadout').textContent = `${String(bar).padStart(2, '0')}/${state.totalBars}`;
    if (state.totalBars > 0) updatePlayhead(((bar - 1) + Math.max(0, step) / 16) / state.totalBars);
  }

  if (prevStep !== step) {
    document.querySelectorAll('.seq-step-num.is-current, .seq-cell-btn.is-current, .drum-step-num.is-current, .drum-pad.is-current')
      .forEach((el) => el.classList.remove('is-current'));
    if (step >= 0) {
      document.querySelector(`[data-step-col="${step}"]`)?.classList.add('is-current');
      document.querySelector(`[data-note-col="${step}"]`)?.classList.add('is-current');
      document.querySelector(`[data-drum-step-head="${step}"]`)?.classList.add('is-current');
      document.querySelectorAll(`[data-drum-pad-step="${step}"]`).forEach((el) => el.classList.add('is-current'));
    }
  }

  if (prevSection !== sectionIndex && state.song) {
    const sec = state.song.arrangement[sectionIndex];
    if (sec) {
      $('activeSectionLabel').textContent = `${sec.name} · ${sec.bars}마디`;
      document.querySelectorAll('.section-block').forEach((el, idx) => {
        el.classList.toggle('is-active', idx === sectionIndex);
        el.setAttribute('aria-pressed', String(idx === sectionIndex));
      });
    }
  }
}

function syncLiveTelemetry(live) {
  if (!live || !state.song || state.playMode === 'loop') return;
  state.liveSnapshot = live;

  const isPad = state.activeSlot === 'pad';
  const liveSlot = live[state.activeSlot];
  const baseSlot = isPad ? state.song.pad : state.song[state.activeSlot];

  if (liveSlot) {
    for (const [key, node] of state.knobNodes) {
      if (state.draggingKnobKey === key) continue;
      const val = liveSlot[key];
      if (!Number.isFinite(val)) continue;
      const clamped = clamp(val, node.spec.min, node.spec.max);
      const nextNorm = normFromValue(node.spec, clamped);
      const nextAngle = -135 + nextNorm * 270;
      if (node.pointerEl) node.pointerEl.setAttribute('transform', `rotate(${nextAngle.toFixed(1)} 34 34)`);
      if (node.arcPathEl) node.arcPathEl.setAttribute('d', nextNorm > 0.008 ? arcPath(34, 34, 24.5, -135, nextAngle) : '');
      const text = node.spec.format(clamped);
      if (node.valEl.textContent !== text) node.valEl.textContent = text;
      node.btn.setAttribute('aria-valuenow', String(Math.round(clamped * 1000) / 1000));
      node.btn.setAttribute('aria-valuetext', text);
      const baseVal = baseSlot?.[key] ?? clamped;
      const moved = Math.abs(nextNorm - normFromValue(node.spec, baseVal)) > 0.025;
      node.item.classList.toggle('is-auto-moving', moved);
    }

    if (!isPad) {
      const mode = liveSlot.driveMode ?? 'classic';
      document.querySelectorAll('[data-drive-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.driveMode === mode);
      });
      $('waveSaw').classList.toggle('is-active', liveSlot.waveform === 'saw');
      $('waveSaw').setAttribute('aria-pressed', String(liveSlot.waveform === 'saw'));
      $('waveSqr').classList.toggle('is-active', liveSlot.waveform === 'square');
      $('waveSqr').setAttribute('aria-pressed', String(liveSlot.waveform === 'square'));
    } else if (liveSlot.preset) {
      document.querySelectorAll('[data-pad-preset]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.padPreset === liveSlot.preset);
      });
    }
  }

  if (live.drums) {
    if (live.drums.kit) {
      document.querySelectorAll('[data-drum-kit]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.drumKit === live.drums.kit);
      });
    }
    const revEl = $('drumReverbSlider');
    if (document.activeElement !== revEl && Number.isFinite(live.drums.reverb)) {
      const revPct = Math.round(live.drums.reverb * 100);
      if (revEl.value !== String(revPct)) {
        revEl.value = String(revPct);
        $('drumReverbValue').textContent = `${revPct}%`;
      }
    }
    const punchEl = $('drumPunchSlider');
    if (document.activeElement !== punchEl && Number.isFinite(live.drums.punch)) {
      const punchPct = Math.round(live.drums.punch * 100);
      if (punchEl.value !== String(punchPct)) {
        punchEl.value = String(punchPct);
        $('drumPunchValue').textContent = `${punchPct}%`;
      }
    }
  }

  if (live.mix && Number.isFinite(live.mix.sidechain)) {
    const scEl = $('mixSidechainSlider');
    if (document.activeElement !== scEl) {
      const scPct = Math.round(live.mix.sidechain * 100);
      if (scEl.value !== String(scPct)) {
        scEl.value = String(scPct);
        $('mixSidechainValue').textContent = `${scPct}%`;
      }
    }
  }

  if (live.patterns) {
    let synthChanged = false;
    let drumChanged = false;
    if (!state.userPinnedSynthPattern) {
      if (isPad) {
        const nextPad = live.patterns.pad;
        if (nextPad && state.song.patterns.pad?.[nextPad] && nextPad !== state.activePatternPad) {
          state.activePatternPad = nextPad;
          synthChanged = true;
        }
      } else {
        const nextAcid = live.patterns[state.activeSlot] ?? live.patterns.tb303A;
        if (nextAcid && state.song.patterns.tb303?.[nextAcid] && nextAcid !== state.activePattern303) {
          state.activePattern303 = nextAcid;
          synthChanged = true;
        }
      }
    }
    if (!state.userPinnedDrumPattern && live.patterns.drums && state.song.patterns.drums?.[live.patterns.drums] && live.patterns.drums !== state.activePatternDrum) {
      state.activePatternDrum = live.patterns.drums;
      drumChanged = true;
    }
    if (synthChanged || drumChanged) renderPatternSelectors();
    if (synthChanged) renderSynthSequencer();
    if (drumChanged) renderDrumMatrix();
  }
}

async function copyTextSafe(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const tmp = document.createElement('textarea');
    tmp.value = text;
    tmp.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(tmp);
    tmp.select();
    const ok = document.execCommand('copy');
    tmp.remove();
    return ok;
  }
}

function buildLlmRequestPrompt(brief, targetBars) {
  const styleText = (brief || '').trim() || '90년대 클럽 감성의 묵직한 애시드 테크노 (138 BPM, F Phrygian, 초반 CLN → 중반 OVD → 클라이맥스 FUZZ)';
  const minLabel = targetBars <= 40 ? '약 1분' : targetBars <= 72 ? '약 2분' : '약 3분';
  return [
    '너는 Roland TB-303 · TR-909 · 폴리 신스 전문 일렉트로닉 음악 프로듀서다.',
    `아래 요청에 맞는 ACID-309 v3 송 JSON을 작곡해서 **설명·인사·마크다운 코드블록 없이 순수 JSON 객체({ ... }) 하나만** 출력해줘.`,
    '',
    `[곡 요청]`,
    `- 스타일/분위기: ${styleText}`,
    `- 목표 길이: 총 ${targetBars}마디 (${minLabel}, arrangement[].bars 합계는 반드시 1~128 정수)`,
    '',
    `[ACID-309 v3 엄격한 JSON 규격]`,
    `- 최상위 필수 키: "version": "acid309.song.v1", "title", "bpm"(60~200), "swing"(0.5~0.7), "key"("C","D","E","F","F#","A" 등), "scale"("minor"|"major"|"phrygian"|"dorian"|"mixolydian"|"harmonicMinor"|"minorPentatonic"), "mix", "tb303A", "tb303B", "pad", "drums", "patterns", "arrangement"`,
    `- mix: { "sidechain": 0~1(권장 0.5~0.75), "width": 0.5~1.6(권장 1.2), "glue": 0~1(권장 0.5) }`,
    `- tb303A / tb303B: { "waveform": "saw"|"square", "cutoff": 20~12000, "resonance": 0~1, "envMod": 0~1, "decay": 0.15~2, "accent": 0~1, "drive": 0~1, "driveMode": "classic"|"overdrive"|"fuzz", "lfoRate": 0.1~32, "lfoDepth": 0~1, "delayMix": 0~1, "delayTimeSteps": 1~16, "delayFeedback": 0~0.85, "level": 0~1, "pan": -1~1 }`,
    `- pad (멜로디/코드 신스): { "preset": "ravePad"|"junoStrings"|"acidOrgan"|"hypnoLead"|"raveStab", "cutoff": 120~12000, "resonance": 0~0.85, "attack": 0.004~1.5, "release": 0.04~2.5, "detune": 0~1, "chorusMix": 0~1, "reverbMix": 0~1, "level": 0~1, "pan": -1~1 }`,
    `- drums: { "kit": "909-detroit"|"909-sp1200"|"synth", "level": 0~1, "reverb": 0~1(플레이트), "punch": 0~1, "bd"|"sd"|"ch"|"oh"|"cp"|"rs": { "level": 0~1, "tune": -24~24, "decay": 0.015~2, "tone": 0~1, "snappy": 0~1 } }`,
    `- patterns.tb303.<ID>: { "steps": "공백으로 구분된 정확히 16개 토큰" } — 음표 예: "E2!"(악센트), "E2~"(슬라이드), "E3!*2"(래칫 *2~*4), "."(쉼표). 모든 음표는 선언한 key/scale 안의 음만 사용!`,
    `- patterns.pad.<ID>: { "steps": "공백으로 구분된 정확히 16개 토큰" } — 예: "E4+G4+B4!"(화음, 최대 6음), "E5"(단음 멜로디), "-"(길게 유지), "."(쉼표).`,
    `- patterns.drums.<ID>: { "tracks": { "bd"|"sd"|"ch"|"oh"|"cp"|"rs": "정확히 16글자 문자열" } } — 허용 문자: X(강세), x(일반), o(약), g(고스트), r(2연타), R(3연타), f(플램), .(쉼표).`,
    `- arrangement[]: { "name", "bars", "tb303A": ID|null, "tb303B": ID|null, "pad": ID|null, "drums": ID|null, "tb303ADriveMode"?: "classic"|"overdrive"|"fuzz", "padPreset"?: "ravePad"|"junoStrings"|"acidOrgan"|"hypnoLead"|"raveStab", "automation": [ { "target", "from", "to", "curve": "linear"|"exp" } ] }`,
    `- 허용 automation target: "swing", "drums.level", "drums.punch", "drums.reverb", "mix.sidechain", "pad.cutoff", "pad.resonance", "pad.level", "pad.reverbMix", "tb303A/B.(cutoff|resonance|envMod|decay|accent|drive|delayMix|level|lfoRate|lfoDepth)". 같은 섹션 내 target 중복 금지.`,
    '',
    `[좋은 사운드 팁]`,
    `- 16스텝을 다 채우지 말고 쉼표와 슬라이드로 그루브를 살리고, 브레이크(Break) 섹션에서는 드럼/볼륨을 낮춰 드롭(Drop)·피크(Peak)와 다이나믹 대비를 크게 만들 것.`,
    `- 섹션별로 tb303ADriveMode("classic" → "overdrive" → "fuzz")와 cutoff/resonance 오토메이션을 변화시킬 것.`,
    `- 위 스키마에 없는 임의 속성(comments, description 등)은 절대 넣지 말 것.`,
    '',
    `[최소 구조 예시]`,
    `{"version":"acid309.song.v1","title":"Acid Night 138","bpm":138,"swing":0.53,"key":"E","scale":"minor","mix":{"sidechain":0.65,"width":1.22,"glue":0.52},"tb303A":{"waveform":"saw","cutoff":260,"resonance":0.88,"envMod":0.82,"decay":0.26,"accent":0.92,"drive":0.78,"driveMode":"fuzz","lfoRate":8,"lfoDepth":0.1,"delayMix":0.16,"delayTimeSteps":3,"delayFeedback":0.38,"level":0.78,"pan":-0.04},"tb303B":{"waveform":"square","cutoff":1200,"resonance":0.82,"envMod":0.65,"decay":0.22,"accent":0.85,"drive":0.6,"driveMode":"overdrive","lfoRate":6,"lfoDepth":0.08,"delayMix":0.35,"delayTimeSteps":3,"delayFeedback":0.48,"level":0.32,"pan":0.25},"pad":{"preset":"ravePad","cutoff":2200,"resonance":0.26,"attack":0.05,"release":1.0,"detune":0.65,"chorusMix":0.78,"reverbMix":0.75,"level":0.46,"pan":0.02},"drums":{"kit":"909-detroit","level":0.86,"reverb":0.25,"punch":0.68,"bd":{"level":0.98,"tune":-1,"decay":0.28,"tone":0.52},"sd":{"level":0.76,"tune":0,"decay":0.22,"tone":0.62,"snappy":0.82},"ch":{"level":0.56,"tone":0.66,"decay":0.06},"oh":{"level":0.78,"decay":0.28,"tone":0.66},"cp":{"level":0.76,"tone":0.62},"rs":{"level":0.48,"tone":0.66}},"patterns":{"tb303":{"A1":{"steps":"E2! . . E2 G2! . E2~ B2 . . E2! . G2~ E2 . ."},"B1":{"steps":". . . . . . E4!~ G4! . . . . . . . ."}},"pad":{"P1":{"steps":"E4+G4+B4 - - - - - - - C4+E4+G4 - - - D4+F#4+A4 - - -"}},"drums":{"D1":{"tracks":{"bd":"X...X...X...X...","ch":"x.o.x.o.x.o.x.o.","oh":"..X...X...X...X.","cp":"....X.......X..."}}}},"arrangement":[{"name":"Intro","bars":8,"tb303A":"A1","tb303B":null,"pad":null,"drums":"D1","tb303ADriveMode":"classic","automation":[{"target":"tb303A.cutoff","from":200,"to":900,"curve":"exp"}]},{"name":"Drop","bars":16,"tb303A":"A1","tb303B":"B1","pad":"P1","drums":"D1","tb303ADriveMode":"fuzz","automation":[{"target":"tb303A.cutoff","from":3400,"to":1800,"curve":"exp"}]}]}`,
  ].join('\n');
}

function extractSongJsonFromText(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('붙여넣은 내용이 비어 있습니다.');
  try {
    return JSON.parse(text);
  } catch { /* fall through */ }

  // 1) 마크다운 코드블록 ```json ... ``` 추출
  const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const match of fences) {
    try {
      return JSON.parse(match[1].trim());
    } catch { /* continue */ }
  }

  // 2) 본문 중 가장 바깥쪽 { ... } 객체 추출
  const start = text.indexOf('{');
  if (start !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return JSON.parse(text.slice(start, i + 1));
        }
      }
    }
  }
  throw new Error('유효한 JSON 객체를 찾지 못했습니다. LLM 응답에 { ... } 전체가 포함되었는지 확인하세요.');
}

function showValidationBox(ok, lines, { allowFixCopy = false } = {}) {
  const box = $('validationBox');
  box.hidden = false;
  box.classList.toggle('is-ok', ok);
  state.lastValidationErrors = ok ? [] : lines;
  box.innerHTML = lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('');
  if (!ok && allowFixCopy && lines.length) {
    const fixBtn = document.createElement('button');
    fixBtn.type = 'button';
    fixBtn.className = 'validation-fix-btn';
    fixBtn.textContent = '오류 수정 요청문 복사 (LLM에 다시 보내기)';
    fixBtn.addEventListener('click', async () => {
      const fixPrompt = [
        '방금 생성한 ACID-309 JSON에 아래 스키마/문법 오류가 있어. 해당 오류를 모두 고쳐서 설명 없이 순수 JSON 전체만 다시 출력해줘:',
        ...state.lastValidationErrors.map((e) => `- ${e}`),
      ].join('\n');
      const okCopy = await copyTextSafe(fixPrompt);
      showToast(okCopy ? '오류 수정 요청문 복사 완료 — LLM에 바로 붙여넣으세요.' : '클립보드 복사가 차단되었습니다.');
    });
    box.appendChild(fixBtn);
  }
}

function syncPresetLabel() {
  if (!state.song) return;
  const match = state.presets.find((p) => p.title === state.song.title);
  const options = state.presets.map((p) => ({ value: p.id, label: p.title, meta: `${p.bars}B` }));
  if (!match) {
    options.unshift({ value: '__custom__', label: state.song.title, meta: `${state.totalBars}B` });
  }
  updateCustomSelect('presetSelect', options, match ? match.id : '__custom__');
}

function applyFullState({ song, analysis, warnings = [] }, { keepEditor = false } = {}) {
  const titleChanged = state.song?.title !== song.title;
  state.song = structuredClone(song);
  if (analysis) state.analysis = analysis;
  state.currentSectionIndex = Math.min(state.currentSectionIndex, Math.max(0, state.song.arrangement.length - 1));
  state.currentBar = Math.min(state.currentBar, state.song.arrangement.reduce((s, x) => s + x.bars, 0));
  if (titleChanged) {
    state.activePattern303 = '';
    state.activePatternPad = '';
    state.activePatternDrum = '';
    state.channelMutes = { tb303A: false, tb303B: false, pad: false };
    document.querySelectorAll('[data-channel-mute]').forEach((b) => {
      b.classList.remove('is-muted');
      b.setAttribute('aria-pressed', 'false');
    });
  }

  controller.loadSong(state.song);
  updateTopbar();
  syncPresetLabel();
  renderPatternSelectors();
  renderKnobs();
  renderSynthSequencer();
  renderDrumVoiceStrip();
  renderDrumMatrix();
  renderArrangement();
  renderAnalysis();
  if (!keepEditor) syncEditorFromSong();

  if (warnings.length) showValidationBox(true, [`적용됨 (주의 ${warnings.length}건): ${warnings[0].message}`]);
  else $('validationBox').hidden = true;
}

function generateRandomAcidPattern() {
  if (!state.song) return;
  ensureActivePatterns();
  const pat = state.song.patterns.tb303[state.activePattern303];
  if (!pat) return;
  const scaleNotes = getScaleNotesForSong(1, 3);
  const root = scaleNotes[0] ?? 'C2';
  const lowPool = scaleNotes.slice(0, Math.min(6, scaleNotes.length));
  const highPool = scaleNotes.slice(Math.min(4, scaleNotes.length - 1));

  for (let i = 0; i < 16; i++) {
    const isDownbeat = i % 4 === 0;
    if (Math.random() > (isDownbeat ? 0.85 : 0.64)) {
      pat.steps[i] = { note: null, accent: false, slide: false, gate: 0, ratchet: 1 };
      controller.setStep(state.activePattern303, i, { ...pat.steps[i] });
      continue;
    }
    const pool = Math.random() < 0.32 ? highPool : lowPool;
    const note = i === 0 ? root : pool[Math.floor(Math.random() * pool.length)] ?? root;
    const accent = isDownbeat ? Math.random() < 0.5 : Math.random() < 0.34;
    const slide = Math.random() < 0.25;
    const ratchet = accent && Math.random() < 0.18 ? 2 : 1;
    pat.steps[i] = { note, accent, slide, gate: 0.75, ratchet };
    controller.setStep(state.activePattern303, i, { ...pat.steps[i] });
  }
  syncEditorFromSong();
  renderSynthSequencer();
  showToast(`패턴 ${state.activePattern303}에 ${state.song.key} ${state.song.scale} 변주 적용`);
}

async function createOrRandomizePadPattern() {
  if (!state.song) return;
  const chords = getScaleChordsForSong();
  const pick = (i) => chords[i % chords.length];
  const steps = Array.from({ length: 16 }, (_, idx) => {
    if (idx === 0) return { ...pick(0) };
    if (idx === 8) return { ...pick(1) };
    if (idx === 12) return { ...pick(5) };
    if (idx === 7 || idx === 15) return { notes: [], velocity: 0, hold: false };
    return { notes: [], velocity: 0, hold: true };
  });
  state.song.patterns.pad ??= {};
  const id = state.activePatternPad || 'P1';
  state.song.patterns.pad[id] = { steps };
  state.activePatternPad = id;
  if (!state.song.arrangement.some((sec) => sec.pad)) {
    state.song.arrangement.forEach((sec, idx) => {
      if (idx > 0) sec.pad = id;
    });
  }
  try {
    const updated = await controller.setStudioSong(state.song);
    applyFullState(updated);
    showToast(`POLY PAD 패턴 ${id} 생성 및 적용`);
  } catch (err) {
    showToast(`패드 생성 실패: ${err.message}`);
  }
}

function sanitizeFilename(title, ext) {
  const clean = String(title ?? 'acid309-song').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 64);
  return `${clean || 'acid309-song'}.${ext}`;
}

async function triggerDownload(format, { songOverride = null, buttonEl = null } = {}) {
  const targetSong = songOverride ?? state.song;
  if (!targetSong) return;
  const btn = buttonEl ?? (format === 'wav' ? $('btnExportWav') : $('btnExportMidi'));
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = format === 'wav' ? 'WAV 렌더링...' : '생성 중...';
  try {
    const filenameHint = sanitizeFilename(targetSong.title, format === 'midi' ? 'mid' : 'wav');
    const { blob, filename } = await controller.renderDownload(format, { song: targetSong, filename: filenameHint });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`${filename} 다운로드 시작`);
  } catch (error) {
    showToast(`내보내기 실패: ${error.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
}

function parseAndValidateEditorSong() {
  const raw = $('jsonEditor').value;
  let parsed;
  try {
    parsed = extractSongJsonFromText(raw);
  } catch (err) {
    showValidationBox(false, [`JSON 추출/문법 오류: ${err.message}`], { allowFixCopy: true });
    return null;
  }
  const validation = validateAndNormalizeSong(parsed);
  if (!validation.valid) {
    const lines = validation.errors.slice(0, 5).map((e) => `${e.path}: ${e.message}${e.hint ? ` (${e.hint})` : ''}`);
    showValidationBox(false, lines, { allowFixCopy: true });
    return null;
  }
  return { parsed, validation };
}

async function submitEditorJson({ autoPlay = true } = {}) {
  const checked = parseAndValidateEditorSong();
  if (!checked) return null;
  const { parsed, validation } = checked;
  const { song, warnings } = validation;
  const seq = ++state.presetSwitchSeq;

  // 정리된 순수 JSON으로 에디터 갱신
  $('jsonEditor').value = JSON.stringify(parsed, null, 2);
  state.editorDirty = false;

  // SONG 모드로 즉시 적용 + AudioWorklet 로드 (< 20ms)
  state.playMode = 'song';
  state.currentBar = 1;
  state.currentSectionIndex = 0;
  state.liveSnapshot = null;
  state.userPinnedSynthPattern = false;
  state.userPinnedDrumPattern = false;
  document.querySelectorAll('[data-play-mode]').forEach((b) => {
    const active = b.dataset.playMode === 'song';
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  $('arrangePanel')?.classList.remove('is-loop-mode');
  applyFullState({ song, analysis: null, warnings }, { keepEditor: true });
  controller.setPlayMode('song');

  const totalBars = song.arrangement.reduce((sum, s) => sum + s.bars, 0);
  const totalSec = Math.round((totalBars * 240) / song.bpm);
  const durStr = `${Math.floor(totalSec / 60)}분 ${String(totalSec % 60).padStart(2, '0')}초`;

  if (autoPlay) {
    try {
      await controller.play();
      state.playing = true;
      updateTopbar();
    } catch (err) {
      showToast(`오디오 시작 오류: ${err.message}`);
    }
  }

  showValidationBox(true, [`${autoPlay ? '적용 & 재생 중' : '적용 완료'} — ${song.title} (${totalBars}마디 · ${durStr}, ${song.bpm} BPM)`]);
  $('diagLowEndBadge').textContent = '오디오 분석 갱신 중...';
  showToast(`"${song.title}" 즉시 적용${autoPlay ? ' 및 재생 시작' : ''}`);

  // 백그라운드 빠른 분석 동기화 (재생 끊김 없음)
  state.presetSyncInFlight++;
  controller.setStudioSong(song, { sampleRate: 22050 }).then((updated) => {
    if (Number.isInteger(updated?.revision)) state.lastSyncedRevision = updated.revision;
    if (seq === state.presetSwitchSeq && updated?.analysis) {
      state.analysis = updated.analysis;
      renderAnalysis();
      showValidationBox(true, [`${state.playing ? '재생 중' : '적용 완료'} — ${song.title} (${totalBars}마디 · ${durStr}, ${updated.analysis.integratedLufs.toFixed(1)} LUFS)`]);
    }
  }).catch(() => { /* 오프라인/지연 시 로컬 재생 유지 */ }).finally(() => {
    state.presetSyncInFlight = Math.max(0, state.presetSyncInFlight - 1);
  });

  return song;
}

async function downloadEditorWav() {
  const editorVal = $('jsonEditor').value.trim();
  let targetSong = state.song;
  if (editorVal) {
    const checked = parseAndValidateEditorSong();
    if (!checked) return;
    targetSong = checked.validation.song;
    if (state.editorDirty || targetSong.title !== state.song?.title) {
      await submitEditorJson({ autoPlay: false });
    }
  }
  await triggerDownload('wav', { songOverride: targetSong, buttonEl: $('btnLlmDownloadWav') });
}

function setPlayMode(mode, { silent = false } = {}) {
  if (!state.song || (mode !== 'song' && mode !== 'loop')) return;
  state.playMode = mode;
  document.querySelectorAll('[data-play-mode]').forEach((btn) => {
    const active = btn.dataset.playMode === mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  $('arrangePanel')?.classList.toggle('is-loop-mode', mode === 'loop');
  if (mode === 'loop') {
    state.liveSnapshot = null;
    ensureActivePatterns();
    const sec = state.song.arrangement[state.currentSectionIndex] ?? state.song.arrangement[0];
    const loopPatterns = {
      tb303A: state.activeSlot === 'tb303A' ? state.activePattern303 : (sec?.tb303A ?? state.activePattern303),
      tb303B: state.activeSlot === 'tb303B' ? state.activePattern303 : (sec?.tb303B ?? null),
      pad: state.activePatternPad || sec?.pad || null,
      drums: state.activePatternDrum || sec?.drums || null,
    };
    controller.setPlayMode('loop', loopPatterns);
    $('barReadout').textContent = 'LOOP';
    $('activeSectionLabel').textContent = 'LOOP 편집 · 1마디 무한 반복';
    renderKnobs();
    updateTopbar();
    if (!silent) showToast('LOOP 편집 모드 — 현재 패턴을 1마디 반복하며 즉석 편집합니다.');
  } else {
    state.userPinnedSynthPattern = false;
    state.userPinnedDrumPattern = false;
    controller.setPlayMode('song');
    updateTopbar();
    renderArrangement();
    if (!silent) showToast('SONG 모드 — 전체 편곡과 오토메이션이 자동 진행됩니다.');
  }
}

function bindEvents() {
  document.querySelectorAll('[data-play-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setPlayMode(btn.dataset.playMode));
  });

  mountCustomSelect('presetSelect', {
    onChange: async (id) => {
      if (!id || id === '__custom__') return;
      const seq = ++state.presetSwitchSeq;
      try {
        const { song } = await (await controller.request(`/api/presets/${encodeURIComponent(id)}`)).json();
        if (seq !== state.presetSwitchSeq) return;
        state.activePresetId = id;
        state.playMode = 'song';
        state.currentBar = 1;
        state.currentSectionIndex = 0;
        state.liveSnapshot = null;
        state.userPinnedSynthPattern = false;
        state.userPinnedDrumPattern = false;
        document.querySelectorAll('[data-play-mode]').forEach((b) => {
          const active = b.dataset.playMode === 'song';
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        $('arrangePanel')?.classList.remove('is-loop-mode');
        applyFullState({ song, analysis: null, warnings: [] });
        controller.setPlayMode('song');
        $('diagLowEndBadge').textContent = '오디오 분석 갱신 중...';
        showToast(`프리셋 "${song.title}" 전환 완료`);

        state.presetSyncInFlight++;
        try {
          const updated = await controller.setStudioSong(song, { sampleRate: 22050 });
          if (Number.isInteger(updated?.revision)) state.lastSyncedRevision = updated.revision;
          if (seq === state.presetSwitchSeq && updated?.analysis) {
            state.analysis = updated.analysis;
            renderAnalysis();
          }
        } finally {
          state.presetSyncInFlight = Math.max(0, state.presetSyncInFlight - 1);
        }
      } catch (err) {
        if (seq === state.presetSwitchSeq) showToast(`프리셋 로드 실패: ${err.message}`);
      }
    },
  });

  mountCustomSelect('patternSynthSelect', {
    onChange: (id) => {
      state.userPinnedSynthPattern = true;
      if (state.activeSlot === 'pad') {
        state.activePatternPad = id;
        if (state.playMode === 'loop') controller.setLoopPattern('pad', id);
      } else {
        state.activePattern303 = id;
        if (state.playMode === 'loop') controller.setLoopPattern(state.activeSlot, id);
      }
      renderSynthSequencer();
    },
  });

  mountCustomSelect('patternDrumSelect', {
    onChange: (id) => {
      state.userPinnedDrumPattern = true;
      state.activePatternDrum = id;
      if (state.playMode === 'loop') controller.setLoopPattern('drums', id);
      renderDrumMatrix();
    },
  });

  $('btnPlay').addEventListener('click', async () => {
    try {
      if (state.playing) {
        controller.stop();
        state.playing = false;
        state.liveSnapshot = null;
        state.currentStep = -1;
        updateTopbar();
        renderKnobs();
        renderSynthSequencer();
        renderDrumMatrix();
      } else {
        await controller.play();
        state.playing = true;
        updateTopbar();
      }
    } catch (err) {
      showToast(`오디오 시작 오류: ${err.message}`);
    }
  });

  $('btnStop').addEventListener('click', () => {
    controller.stop();
    state.playing = false;
    state.liveSnapshot = null;
    state.userPinnedSynthPattern = false;
    state.userPinnedDrumPattern = false;
    state.currentBar = 1;
    state.currentStep = -1;
    state.currentSectionIndex = 0;
    updateTopbar();
    renderKnobs();
    renderPatternSelectors();
    renderSynthSequencer();
    renderDrumMatrix();
    renderArrangement();
    updatePlayhead(0);
    if (state.analysis?.oscilloscopePreview) drawOscilloscope(state.analysis.oscilloscopePreview);
  });

  $('btnToggleDock').addEventListener('click', () => {
    state.dockOpen = !state.dockOpen;
    $('workspace').classList.toggle('is-dock-collapsed', !state.dockOpen);
    $('btnToggleDock').classList.toggle('is-active', state.dockOpen);
    $('btnToggleDock').setAttribute('aria-pressed', String(state.dockOpen));
    $('btnToggleDockLabel').textContent = state.dockOpen ? '도크' : '도크 열기';
  });

  $('btnJsonLoad').addEventListener('click', () => $('jsonFileInput').click());
  $('jsonFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      $('jsonEditor').value = await file.text();
      await submitEditorJson();
    } finally {
      e.target.value = '';
    }
  });

  $('btnExportWav').addEventListener('click', () => triggerDownload('wav'));
  $('btnExportMidi').addEventListener('click', () => triggerDownload('midi'));

  $('bpmInput').addEventListener('change', (e) => {
    if (!state.song) return;
    const bpm = clamp(Number(e.target.value) || 134, 60, 200);
    state.song.bpm = bpm;
    e.target.value = bpm.toFixed(1);
    controller.setBpm(bpm);
    if (!state.editorDirty) syncEditorFromSong();
  });

  $('swingInput').addEventListener('change', (e) => {
    if (!state.song) return;
    const pct = clamp(Number(e.target.value) || 54, 50, 70);
    state.song.swing = pct / 100;
    e.target.value = String(Math.round(pct));
    controller.setSwing(state.song.swing);
    if (!state.editorDirty) syncEditorFromSong();
  });

  $('drumPunchSlider').addEventListener('input', (e) => {
    if (!state.song) return;
    const pct = clamp(Number(e.target.value) || 0, 0, 100);
    state.song.drums.punch = pct / 100;
    $('drumPunchValue').textContent = `${pct}%`;
    controller.setParam('drums.punch', state.song.drums.punch);
    if (!state.editorDirty) syncEditorFromSong();
  });

  $('drumReverbSlider').addEventListener('input', (e) => {
    if (!state.song) return;
    const pct = clamp(Number(e.target.value) || 0, 0, 100);
    state.song.drums.reverb = pct / 100;
    $('drumReverbValue').textContent = `${pct}%`;
    controller.setParam('drums.reverb', state.song.drums.reverb);
    if (!state.editorDirty) syncEditorFromSong();
  });

  document.querySelectorAll('[data-drum-kit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.song) return;
      const kit = btn.dataset.drumKit;
      state.song.drums.kit = kit;
      controller.setParam('drums.kit', kit);
      updateTopbar();
      if (!state.editorDirty) syncEditorFromSong();
    });
  });

  $('mixSidechainSlider').addEventListener('input', (e) => {
    if (!state.song) return;
    const pct = clamp(Number(e.target.value) || 0, 0, 100);
    state.song.mix ??= { sidechain: 0.42, width: 1.15, glue: 0.45 };
    state.song.mix.sidechain = pct / 100;
    $('mixSidechainValue').textContent = `${pct}%`;
    controller.setParam('mix.sidechain', state.song.mix.sidechain);
    if (!state.editorDirty) syncEditorFromSong();
  });

  // 3채널 신스 슬롯 전환
  [$('slot303A'), $('slot303B'), $('slotPad')].forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeSlot = btn.dataset.slot;
      const curSec = state.song?.arrangement[state.currentSectionIndex];
      if (state.activeSlot === 'pad' && curSec?.pad) state.activePatternPad = curSec.pad;
      else if (curSec?.[state.activeSlot]) state.activePattern303 = curSec[state.activeSlot];
      renderPatternSelectors();
      renderKnobs();
      renderSynthSequencer();
    });
  });

  // 3채널 라이브 뮤트 버튼
  document.querySelectorAll('[data-channel-mute]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.song) return;
      const ch = btn.dataset.channelMute;
      const next = !state.channelMutes[ch];
      state.channelMutes[ch] = next;
      btn.classList.toggle('is-muted', next);
      btn.setAttribute('aria-pressed', String(next));
      controller.setChannelMute(ch, next);
    });
  });

  [$('waveSaw'), $('waveSqr')].forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.song || state.activeSlot === 'pad') return;
      const wave = btn.dataset.wave;
      state.song[state.activeSlot].waveform = wave;
      controller.setParam(`${state.activeSlot}.waveform`, wave);
      renderKnobs();
      if (!state.editorDirty) syncEditorFromSong();
    });
  });

  document.querySelectorAll('[data-drive-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.song || state.activeSlot === 'pad') return;
      const mode = btn.dataset.driveMode;
      state.song[state.activeSlot].driveMode = mode;
      controller.setParam(`${state.activeSlot}.driveMode`, mode);
      renderKnobs();
      if (!state.editorDirty) syncEditorFromSong();
    });
  });

  document.querySelectorAll('[data-pad-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.song) return;
      const preset = btn.dataset.padPreset;
      state.song.pad ??= { ...PAD_DEFAULTS };
      state.song.pad.preset = preset;
      controller.setParam('pad.preset', preset);
      renderKnobs();
      if (!state.editorDirty) syncEditorFromSong();
    });
  });

  $('btnRandomAcid').addEventListener('click', generateRandomAcidPattern);
  $('btnAddPadPattern').addEventListener('click', createOrRandomizePadPattern);

  // 도크 탭 전환
  document.querySelectorAll('[data-dock-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.dockTab;
      document.querySelectorAll('[data-dock-tab]').forEach((t) => {
        const active = t.dataset.dockTab === target;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      $('paneDiag').hidden = target !== 'diag';
      $('paneJson').hidden = target !== 'json';
      $('paneGuide').hidden = target !== 'guide';
    });
  });

  $('jsonEditor').addEventListener('input', () => { state.editorDirty = true; });
  $('jsonEditor').addEventListener('paste', (e) => {
    const pasted = e.clipboardData?.getData('text') ?? '';
    if (!pasted.includes('{')) return;
    try {
      const extracted = extractSongJsonFromText(pasted);
      if (extracted && typeof extracted === 'object' && ('patterns' in extracted || 'arrangement' in extracted || 'version' in extracted)) {
        e.preventDefault();
        $('jsonEditor').value = JSON.stringify(extracted, null, 2);
        state.editorDirty = true;
        $('validationBox').hidden = true;
        showToast('LLM 응답에서 송 JSON 자동 추출 완료 — ▶ 적용 & 바로 재생을 누르세요.');
      }
    } catch { /* 일반 텍스트 붙여넣기 유지 */ }
  });
  $('jsonEditor').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.target;
      const start = el.selectionStart;
      el.value = el.value.slice(0, start) + '  ' + el.value.slice(el.selectionEnd);
      el.selectionStart = el.selectionEnd = start + 2;
      state.editorDirty = true;
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submitEditorJson();
    }
  });

  // AI 작곡(LLM 요청문 복사 · 붙여넣기 · 즉시 재생 · WAV 다운로드)
  document.querySelectorAll('[data-llm-bars]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.llmTargetBars = Number(btn.dataset.llmBars) || 100;
      document.querySelectorAll('[data-llm-bars]').forEach((b) => b.classList.toggle('is-active', b === btn));
    });
  });

  document.querySelectorAll('[data-llm-style]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('llmPromptBrief').value = chip.dataset.llmStyle;
      $('llmPromptBrief').focus();
    });
  });

  $('btnCopyLlmPrompt').addEventListener('click', async () => {
    const btn = $('btnCopyLlmPrompt');
    const prompt = buildLlmRequestPrompt($('llmPromptBrief').value, state.llmTargetBars);
    const ok = await copyTextSafe(prompt);
    if (ok) {
      const prev = btn.textContent;
      btn.textContent = '복사됨 ✓';
      setTimeout(() => { btn.textContent = prev; }, 1500);
      showToast('LLM 요청문 복사 완료 — ChatGPT·Claude·Gemini에 붙여넣고 JSON 응답을 아래에 넣으세요.');
    } else {
      showToast('클립보드 복사가 차단되었습니다.');
    }
  });

  $('btnPasteJson').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        showToast('클립보드가 비어 있습니다.');
        return;
      }
      try {
        const extracted = extractSongJsonFromText(text);
        $('jsonEditor').value = JSON.stringify(extracted, null, 2);
        showToast('LLM 응답에서 JSON 추출 및 붙여넣기 완료 — ▶ 적용 & 바로 재생을 누르세요.');
      } catch {
        $('jsonEditor').value = text;
        showToast('텍스트 붙여넣기 완료');
      }
      state.editorDirty = true;
    } catch {
      $('jsonEditor').focus();
      showToast('브라우저 권한 제한: 에디터에서 Ctrl+V로 바로 붙여넣으세요.');
    }
  });

  $('btnLoadCurrentJson').addEventListener('click', () => {
    syncEditorFromSong();
    $('validationBox').hidden = true;
    showToast('현재 스튜디오 곡 JSON을 불러왔습니다.');
  });

  $('btnValidateApply').addEventListener('click', () => submitEditorJson({ autoPlay: true }));
  $('btnLlmDownloadWav').addEventListener('click', downloadEditorWav);
  $('btnCopyJson').addEventListener('click', async () => {
    const ok = await copyTextSafe($('jsonEditor').value);
    showToast(ok ? '송 JSON 복사 완료' : '클립보드 복사가 차단되었습니다.');
  });
  $('btnFormatJson').addEventListener('click', () => {
    try {
      const extracted = extractSongJsonFromText($('jsonEditor').value);
      $('jsonEditor').value = JSON.stringify(extracted, null, 2);
      $('validationBox').hidden = true;
      showToast('코드블록 제거 및 JSON 정리 완료');
    } catch (err) {
      showValidationBox(false, [`JSON 추출/문법 오류: ${err.message}`], { allowFixCopy: true });
    }
  });

  $('btnReanalyze').addEventListener('click', async () => {
    if (!state.song) return;
    const btn = $('btnReanalyze');
    btn.disabled = true;
    btn.textContent = '분석 중...';
    try {
      const analysis = await (await controller.request('/api/analyze', { body: { song: state.song } })).json();
      state.analysis = analysis;
      renderAnalysis();
      showToast('오디오 렌더링 진단 갱신 완료');
    } catch (err) {
      showToast(`분석 실패: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '재분석';
    }
  });

  $('btnCopyGuide').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(state.guideMarkdown); showToast('작곡 가이드 복사 완료'); }
    catch { showToast('클립보드 복사가 차단되었습니다.'); }
  });

  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.code === 'Space') {
      if (tag === 'BUTTON') return;
      e.preventDefault();
      $('btnPlay').click();
      return;
    }

    if (!state.song) return;
    const keyLower = e.key.toLowerCase();
    const pianoHit = PIANO_KEYS.find((k) => k.key === keyLower);
    if (pianoHit) {
      e.preventDefault();
      handleKeyboardNoteInput(pianoHit.semi);
      return;
    }
    if (keyLower === 'z') {
      if (state.activeSlot === 'pad') state.kbdOctavePad = clamp(state.kbdOctavePad - 1, 2, 6);
      else state.kbdOctave303 = clamp(state.kbdOctave303 - 1, 1, 4);
      renderKeyboardBar();
      return;
    }
    if (keyLower === 'x') {
      if (state.activeSlot === 'pad') state.kbdOctavePad = clamp(state.kbdOctavePad + 1, 2, 6);
      else state.kbdOctave303 = clamp(state.kbdOctave303 + 1, 1, 4);
      renderKeyboardBar();
      return;
    }
    if (e.key === 'ArrowLeft' && tag !== 'BUTTON') {
      e.preventDefault();
      state.selectedStep = (state.selectedStep + 15) % 16;
      renderSynthSequencer();
      return;
    }
    if (e.key === 'ArrowRight' && tag !== 'BUTTON') {
      e.preventDefault();
      state.selectedStep = (state.selectedStep + 1) % 16;
      renderSynthSequencer();
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      const isPad = state.activeSlot === 'pad';
      const pattern = isPad ? state.song.patterns.pad?.[state.activePatternPad] : state.song.patterns.tb303?.[state.activePattern303];
      if (!pattern) return;
      e.preventDefault();
      const i = clamp(state.selectedStep, 0, 15);
      if (!isPad) {
        const next = { note: null, accent: false, slide: false, gate: 0, ratchet: 1 };
        pattern.steps[i] = next;
        controller.setStep(state.activePattern303, i, next);
      } else {
        const next = { notes: [], velocity: 0, hold: false };
        pattern.steps[i] = next;
        controller.setPadStep(state.activePatternPad, i, next);
      }
      if (state.kbdAutoStep) state.selectedStep = (i + 1) % 16;
      if (!state.editorDirty) syncEditorFromSong();
      renderSynthSequencer();
    }
  });

  controller.addEventListener('telemetry', ({ detail }) => {
    if (detail.playing && detail.position) {
      updateLiveStepHighlight(detail.position.currentStep ?? 0, detail.position.currentBar ?? 1, detail.position.sectionIndex ?? 0);
    }
    if (detail.playing && detail.live) {
      syncLiveTelemetry(detail.live);
    }
    if (detail.playing && Array.isArray(detail.peakDb)) {
      const pk = Math.max(detail.peakDb[0] ?? -60, detail.peakDb[1] ?? -60);
      $('peakReadout').textContent = `${Math.max(-60, pk).toFixed(1)}dB`;
    } else if (detail.playing && Number.isFinite(detail.peakDb)) {
      $('peakReadout').textContent = `${Math.max(-60, detail.peakDb).toFixed(1)}dB`;
    }
    if (detail.playing && detail.oscilloscope) drawOscilloscope(detail.oscilloscope);
  });

  controller.addEventListener('sync-error', () => {
    $('syncStatus').classList.add('is-offline');
    $('syncStatusText').textContent = '재연결 중';
  });
}

async function bootstrap() {
  bindEvents();
  const isLocal = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname);
  const endpointLabel = isLocal ? 'MCP·API 연결' : window.location.hostname;
  $('syncStatusText').textContent = endpointLabel;

  try {
    const [presetsData, studioData, guideText] = await Promise.all([
      controller.request('/api/presets').then((r) => r.json()),
      controller.getStudioSong(),
      fetch('/api/guide?format=md').then((r) => r.text()),
    ]);

    state.presets = presetsData.presets ?? [];
    state.guideMarkdown = guideText;
    $('guideContent').textContent = guideText;

    applyFullState(studioData);

    controller.subscribeToStudio({
      autoLoad: false,
      includeCurrent: false,
      onUpdate: (payload) => {
        $('syncStatus').classList.remove('is-offline');
        $('syncStatusText').textContent = endpointLabel;
        if (payload.revision === state.lastSyncedRevision) {
          if (payload.analysis && payload.song?.title === state.song?.title) {
            state.analysis = payload.analysis;
            renderAnalysis();
          }
          return;
        }
        if (state.presetSyncInFlight > 0) return;
        state.liveSnapshot = null;
        state.userPinnedSynthPattern = false;
        state.userPinnedDrumPattern = false;
        applyFullState(payload);
        showToast(`"${payload.song.title}" 곡이 라이브 동기화되었습니다.`);
      },
    });
  } catch (err) {
    $('syncStatus').classList.add('is-offline');
    $('syncStatusText').textContent = 'API 오류';
    showToast(`초기 로드 실패: ${err.message}`);
  }
}

bootstrap();

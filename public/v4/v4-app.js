import { OPENDAW_INSTRUMENTS, SF2_PRESETS } from '/v4-core/v4-catalog.js';
import { DEFAULT_MP3_BITRATE, encodeStereoMp3 } from '/v4-core/v4-mp3.js';
import { V4_PRESETS } from '/v4-core/v4-presets.js';
import { buildLlmPrompt, buildRevisionPrompt } from '/v4-core/v4-prompt.js';
import { buildFeedbackPrompt, extractJsonFromText, validateAndNormalizeV4Song } from '/v4-core/v4-schema.js';
import {
  encodeStereoWav, exportV4Midi, initV4Engine, limitStereo,
  loadCustomSoundfont, mixStems, renderV4Song,
} from '/v4/vendor/v4-engine.bundle.js';
import {
  clearAllWorks, deleteWorkRecord, listSavedWorks,
  loadCachedDefaultSoundfont, loadDraft, saveDraft, saveWorkRecord,
} from '/v4/v4-storage.js';

const $ = (id) => document.getElementById(id);

const IDEA_PROMPTS = {
  jazzhop: '서정적이고 따뜻한 로파이 재즈힙합·붐뱁(약 92 BPM, D minor, 스윙 0.61). SF2 로즈·그랜드 피아노의 부드러운 재즈 9th 코드와 나일론 기타 아르페지오, 어쿠스틱 베이스 위에 숨결감 있는 플루트 멜로디와 openDAW 로파이 붐뱁 드럼을 얹어줘.',
  trance: '웅장하고 벅찬 감성의 유포릭 업리프팅 트랜스(약 138 BPM, A minor). SF2 콘서트 콰이어·슬로우 스트링·피아노 브레이크다운 빌드 후 openDAW 909 트랜스 킥, 롤링 16분음표 303 베이스, 5유니즌 슈퍼쏘우 앤섬 리드가 시원하게 폭발하게 만들어줘.',
  funkedm: '경쾌하고 그루비한 펑크·디스코 EDM 팝(약 124 BPM, F minor). SF2 펑키 슬랩 베이스와 클린 디스코 기타 리듬, 로즈 코드 프리코러스에서 openDAW 909 하우스 킥과 강렬한 사이드체인 5유니즌 슈퍼쏘우 페스티벌 드롭으로 터지게 구성해줘.',
  bigbeat: '공격적이고 거친 90년대 브레이크비트·빅비트(약 136 BPM, D phrygian). openDAW 펀치감 있는 빅비트 드럼과 왜곡된 303 애시드 베이스, 레이브 스탭 위에 SF2 일렉 디스토션 기타 파워코드 리프와 오케스트라 힛을 강렬하게 얹어줘.',
  cinematic: '영화 OST 같은 서정적인 시네마틱 피아노 & 스트링 연주곡(약 92 BPM, D minor). SF2 그랜드 피아노 독주로 시작해 슬로우 스트링, 콘서트 콰이어, 하프가 서서히 겹쳐지고, 후반부엔 부드러운 로파이 드럼과 은은한 FM 벨이 여운을 남기게 만들어줘.',
};

const QUICK_LENGTHS = {
  bars: [8, 16, 32, 64],
  seconds: [30, 60, 90, 120],
};

const REVISION_PRESETS = {
  faster: '템포를 조금 올리고 드럼과 리듬을 더 경쾌하고 신나게 바꿔줘.',
  calm: '템포를 살짝 낮추고 패드·피아노 여운을 살려 더 잔잔하고 감성적인 분위기로 바꿔줘.',
  drop: '후반부 드롭 구간에서 킥 펀치와 슈퍼쏘우·베이스 에너지를 훨씬 강렬하게 터뜨려줘.',
  melody: '메인 리드와 코드 멜로디에 변주와 장식음을 더해 더 기억에 남고 화려하게 만들어줘.',
  double: '현재 곡의 분위기와 핵심 훅을 유지하면서 브리지·2차 드롭·아웃트로를 추가해 전체 길이를 약 2배로 늘려줘.',
  rhythm: '드럼 그루브와 베이스 라인을 더 묵직하고 존재감 있게 키우고 리듬 변주를 넣어줘.',
};

const UI_MODE_KEY = 'acid309_v4_ui_mode_v1';

const state = {
  uiMode: 'easy',
  lengthMode: 'seconds',
  bars: 16,
  seconds: 60,
  includeExample: true,
  currentPresetId: V4_PRESETS[0]?.id ?? null,
  currentWorkId: null,
  activeJsonTab: 'json', // 'json' | 'history'
  works: [],
  rawSongSource: null,
  song: null,
  validation: null,
  render: null,
  feedbackPrompt: '',
  rendering: false,
  renderToken: 0,
  defaultSf2Loaded: false,
  customSf2Name: 'GeneralUser-GS.sf2',
  sf2ManifestUrl: '/v4/vendor/soundfonts/sf2-manifest.json',
  audioCtx: null,
  odBuffer: null,
  sf2Buffer: null,
  nodes: null,
  playing: false,
  loop: true,
  sectionLoopIdx: null,
  offsetSec: 0,
  startedCtxTime: 0,
  stem: {
    odVol: 1.0,
    sf2Vol: 1.0,
    odMute: false,
    sf2Mute: false,
    odSolo: false,
    sf2Solo: false,
  },
};

function formatTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function formatSavedAt(ms) {
  if (!ms) return '';
  const diff = Date.now() - ms;
  if (diff < 60_000) return '방금 전';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}분 전`;
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function safeSlug(text) {
  return String(text || 'acid309-v4')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'acid309-v4';
}

function downloadBlob(bytes, mime, filename) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

function persistDraft() {
  saveDraft({
    lengthMode: state.lengthMode,
    bars: state.bars,
    seconds: state.seconds,
    includeExample: state.includeExample,
    promptDesc: $('promptDesc').value,
    jsonInput: $('jsonInput').value,
    revisionInput: $('revisionInput')?.value || '',
  });
}

function setUiMode(mode, shouldPersist = true) {
  const next = mode === 'advanced' ? 'advanced' : 'easy';
  state.uiMode = next;
  const shell = $('v4Shell');
  if (shell) shell.dataset.uiMode = next;
  const isEasy = next === 'easy';
  $('tabModeEasy').classList.toggle('is-active', isEasy);
  $('tabModeEasy').setAttribute('aria-selected', String(isEasy));
  $('tabModeAdvanced').classList.toggle('is-active', !isEasy);
  $('tabModeAdvanced').setAttribute('aria-selected', String(!isEasy));
  if (isEasy) {
    $('promptPreviewWrap').hidden = true;
    $('btnTogglePromptPreview').setAttribute('aria-expanded', 'false');
    $('btnTogglePromptPreview').textContent = '요청문 미리보기';
    $('revPreviewWrap').hidden = true;
    $('btnToggleRevPreview').setAttribute('aria-expanded', 'false');
    $('btnToggleRevPreview').textContent = '수정문 미리보기';
    if (state.lengthMode !== 'seconds') {
      setLengthMode('seconds', false);
    } else {
      renderLengthPills();
    }
  } else {
    renderLengthPills();
  }
  if (shouldPersist) {
    try { localStorage.setItem(UI_MODE_KEY, next); } catch {}
  }
}

function currentRevisionPromptText() {
  if (!state.song) return '';
  const req = $('revisionInput').value.trim() || '현재 곡의 핵심 분위기를 살리면서 리듬과 멜로디 전개를 더 풍부하고 완성도 있게 다듬어줘.';
  return buildRevisionPrompt(state.song, req, { includeCatalog: true });
}

function updateRevisionTargetUI() {
  const hasSong = Boolean(state.song);
  $('btnCopyRevision').disabled = !hasSong;
  $('revTargetBadge').textContent = hasSong
    ? `수정 대상: ${state.song.title} (${state.song.bpm} BPM)`
    : '수정 대상: 대기 중';
  if (hasSong && !$('revPreviewWrap').hidden) {
    $('revPreviewText').value = currentRevisionPromptText();
  }
}

function formatLengthPillLabel(val, mode) {
  if (mode === 'bars') return `${val}마디`;
  if (val === 60) return '1분';
  if (val === 90) return '1분 30초';
  if (val === 120) return '2분';
  return `${val}초`;
}

// ============================================================================
// 1. Prompt Generator UI
// ============================================================================
function currentPromptText() {
  const desc = $('promptDesc').value.trim() || '사용자의 자유로운 아이디어를 바탕으로 입체적이고 완성도 높은 곡을 만들어주세요.';
  return buildLlmPrompt({
    lengthMode: state.lengthMode,
    bars: state.bars,
    targetSeconds: state.seconds,
    description: desc,
    includeExample: state.includeExample,
  });
}

function renderLengthPills() {
  const root = $('lenQuickPills');
  root.innerHTML = '';
  const values = QUICK_LENGTHS[state.lengthMode];
  const cur = state.lengthMode === 'bars' ? state.bars : state.seconds;
  for (const val of values) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pill-btn${cur === val ? ' is-active' : ''}`;
    btn.textContent = formatLengthPillLabel(val, state.lengthMode);
    btn.onclick = () => {
      if (state.lengthMode === 'bars') state.bars = val;
      else state.seconds = val;
      $('lenValueInput').value = String(val);
      renderLengthPills();
      refreshPromptStats();
      persistDraft();
    };
    root.appendChild(btn);
  }
}

function refreshPromptStats() {
  try {
    const prompt = currentPromptText();
    const estTokens = Math.ceil(new TextEncoder().encode(prompt).length / 4);
    $('promptTokenReadout').textContent = `약 ${estTokens.toLocaleString()} 토큰 · ${prompt.length.toLocaleString()}자`;
    if (!$('promptPreviewWrap').hidden) {
      $('promptPreviewText').value = prompt;
    }
  } catch (err) {
    $('promptTokenReadout').textContent = `길이 범위 확인 (${err.message})`;
  }
}

function setLengthMode(mode, shouldPersist = true) {
  state.lengthMode = mode;
  $('lenModeBars').classList.toggle('is-active', mode === 'bars');
  $('lenModeBars').setAttribute('aria-pressed', String(mode === 'bars'));
  $('lenModeSeconds').classList.toggle('is-active', mode === 'seconds');
  $('lenModeSeconds').setAttribute('aria-pressed', String(mode === 'seconds'));
  const input = $('lenValueInput');
  if (mode === 'bars') {
    input.min = '2';
    input.max = '128';
    input.value = String(state.bars);
    $('lenUnitLabel').textContent = '마디';
  } else {
    input.min = '5';
    input.max = '300';
    input.value = String(state.seconds);
    $('lenUnitLabel').textContent = '초';
  }
  renderLengthPills();
  refreshPromptStats();
  if (shouldPersist) persistDraft();
}

// ============================================================================
// 2. Work History (IndexedDB + localStorage Fallback) & Diagnostics
// ============================================================================
function setJsonPanelTab(tab) {
  state.activeJsonTab = tab;
  const isJson = tab === 'json';
  $('tabJsonInput').classList.toggle('is-active', isJson);
  $('tabJsonInput').setAttribute('aria-selected', String(isJson));
  $('tabWorkHistory').classList.toggle('is-active', !isJson);
  $('tabWorkHistory').setAttribute('aria-selected', String(!isJson));
  $('paneJsonInput').hidden = !isJson;
  $('paneWorkHistory').hidden = isJson;
  $('jsonHeadTools').hidden = !isJson;
  $('historyHeadTools').hidden = isJson;
  if (!isJson) renderHistoryList();
}

async function refreshWorkHistory() {
  state.works = await listSavedWorks();
  $('historyCountBadge').textContent = `(${state.works.length})`;
  renderHistoryList();
}

function renderHistoryList() {
  const list = $('historyList');
  const empty = $('historyEmpty');
  list.innerHTML = '';
  empty.hidden = state.works.length > 0;
  for (const w of state.works) {
    const item = document.createElement('div');
    item.className = `history-item${state.currentWorkId === w.id ? ' is-current-work' : ''}`;

    const main = document.createElement('div');
    main.className = 'history-main';

    const lufsTxt = w.lufs !== null && w.lufs !== undefined ? ` · ${w.lufs} LUFS` : '';
    const promptLine = w.promptDesc ? `<div class="history-prompt">${w.promptDesc.replace(/</g, '&lt;')}</div>` : '';
    main.innerHTML = `
      <div class="history-title-row">
        <span class="history-title">${String(w.title).replace(/</g, '&lt;')}</span>
        <span class="history-time mono">${formatSavedAt(w.savedAt)}</span>
      </div>
      <div class="history-meta mono">${w.bpm} BPM · ${w.key} ${w.scale} · ${w.bars}마디 · ${w.trackCount}트랙${lufsTxt}</div>
      ${promptLine}
    `;

    const actions = document.createElement('div');
    actions.className = 'history-actions';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'hw-btn hw-btn-xs hw-btn-accent';
    playBtn.textContent = '불러와 재생';
    playBtn.onclick = async () => {
      state.currentWorkId = w.id;
      state.currentPresetId = null;
      updateSampleBarActive(null);
      $('jsonInput').value = w.jsonText;
      if (w.promptDesc) {
        $('promptDesc').value = w.promptDesc;
        refreshPromptStats();
      }
      persistDraft();
      renderHistoryList();
      await loadAndRenderSong(w.jsonText, { autoPlay: true, sourceText: w.jsonText, saveToHistory: false });
    };

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'hw-btn hw-btn-xs';
    editBtn.textContent = '편집';
    editBtn.onclick = () => {
      $('jsonInput').value = w.jsonText;
      if (w.promptDesc) {
        $('promptDesc').value = w.promptDesc;
        refreshPromptStats();
      }
      persistDraft();
      setJsonPanelTab('json');
      $('jsonInput').focus();
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'hw-btn hw-btn-xs';
    delBtn.textContent = '삭제';
    delBtn.onclick = async () => {
      await deleteWorkRecord(w.id);
      if (state.currentWorkId === w.id) state.currentWorkId = null;
      await refreshWorkHistory();
    };

    actions.appendChild(playBtn);
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    item.appendChild(main);
    item.appendChild(actions);
    list.appendChild(item);
  }
}

function renderDiagnostics({ status, summary, errors = [], warnings = [], feedback = '' }) {
  const strip = $('diagStrip');
  strip.className = `diag-strip${status ? ` is-${status}` : ''}`;
  $('diagText').textContent = summary;

  const list = $('diagList');
  list.innerHTML = '';
  const items = [
    ...errors.map((m) => ({ cls: 'is-err-item', text: `오류: ${m}` })),
    ...warnings.map((m) => ({ cls: 'is-warn-item', text: `참고: ${m}` })),
  ];
  list.hidden = items.length === 0;
  for (const item of items) {
    const li = document.createElement('li');
    li.className = item.cls;
    li.textContent = item.text;
    list.appendChild(li);
  }

  state.feedbackPrompt = feedback;
  $('btnCopyFeedback').hidden = !feedback;
}

function updateSampleBarActive(presetId) {
  document.querySelectorAll('#sampleQuickBar .sample-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.sampleId === presetId);
  });
  const sel = $('presetSelect');
  if (presetId && [...sel.options].some((o) => o.value === presetId)) {
    sel.value = presetId;
  }
}

// ============================================================================
// 3. Dual-Engine Audio Playback (Synced openDAW + SpessaSynth Stems)
// ============================================================================
function effectiveStemGains() {
  const { odVol, sf2Vol, odMute, sf2Mute, odSolo, sf2Solo } = state.stem;
  const anySolo = odSolo || sf2Solo;
  const odActive = !odMute && (!anySolo || odSolo);
  const sf2Active = !sf2Mute && (!anySolo || sf2Solo);
  return {
    od: odActive ? odVol : 0,
    sf2: sf2Active ? sf2Vol : 0,
  };
}

function updateStemUI() {
  $('valOpendaw').textContent = `${Math.round(state.stem.odVol * 100)}%`;
  $('valSf2').textContent = `${Math.round(state.stem.sf2Vol * 100)}%`;
  $('muteOpendaw').classList.toggle('is-muted', state.stem.odMute);
  $('muteOpendaw').setAttribute('aria-pressed', String(state.stem.odMute));
  $('soloOpendaw').classList.toggle('is-solo', state.stem.odSolo);
  $('soloOpendaw').setAttribute('aria-pressed', String(state.stem.odSolo));
  $('muteSf2').classList.toggle('is-muted', state.stem.sf2Mute);
  $('muteSf2').setAttribute('aria-pressed', String(state.stem.sf2Mute));
  $('soloSf2').classList.toggle('is-solo', state.stem.sf2Solo);
  $('soloSf2').setAttribute('aria-pressed', String(state.stem.sf2Solo));

  if (state.nodes && state.audioCtx) {
    const g = effectiveStemGains();
    const t = state.audioCtx.currentTime;
    if (state.nodes.odGain) state.nodes.odGain.gain.setTargetAtTime(g.od, t, 0.012);
    if (state.nodes.sf2Gain) state.nodes.sf2Gain.gain.setTargetAtTime(g.sf2, t, 0.012);
  }
}

async function ensureAudioCtx() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new Ctx({ sampleRate: 48000 });
  }
  if (state.audioCtx.state === 'suspended') {
    await state.audioCtx.resume();
  }
  return state.audioCtx;
}

function stereoToAudioBuffer(ctx, stereo, sampleRate) {
  if (!stereo) return null;
  const buf = ctx.createBuffer(2, stereo[0].length, sampleRate);
  buf.copyToChannel(stereo[0], 0);
  buf.copyToChannel(stereo[1], 1);
  return buf;
}

function tearDownNodes() {
  if (!state.nodes) return;
  for (const src of [state.nodes.odSrc, state.nodes.sf2Src]) {
    if (!src) continue;
    try { src.onended = null; src.stop(); src.disconnect(); } catch {}
  }
  try { state.nodes.masterGain.disconnect(); } catch {}
  state.nodes = null;
}

function activeLoopRange() {
  if (!state.render) return { start: 0, end: 0 };
  if (state.sectionLoopIdx !== null && state.render.timeline.sections[state.sectionLoopIdx]) {
    const sec = state.render.timeline.sections[state.sectionLoopIdx];
    return { start: sec.start.sec, end: sec.end.sec };
  }
  return { start: 0, end: state.render.durationSec };
}

async function startPlayback(atSec = state.offsetSec) {
  if (!state.render || state.rendering) return;
  const ctx = await ensureAudioCtx();
  tearDownNodes();

  if (!state.odBuffer && state.render.opendawStem) {
    state.odBuffer = stereoToAudioBuffer(ctx, state.render.opendawStem, state.render.sampleRate);
  }
  if (!state.sf2Buffer && state.render.sf2Stem) {
    state.sf2Buffer = stereoToAudioBuffer(ctx, state.render.sf2Stem, state.render.sampleRate);
  }

  const masterGain = ctx.createGain();
  masterGain.gain.value = 0.85;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -1.2;
  comp.knee.value = 4;
  comp.ratio.value = 12;
  comp.attack.value = 0.002;
  comp.release.value = 0.06;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.78;

  const split = ctx.createChannelSplitter(2);
  const anL = ctx.createAnalyser();
  const anR = ctx.createAnalyser();
  anL.fftSize = 256;
  anR.fftSize = 256;

  masterGain.connect(comp);
  comp.connect(analyser);
  comp.connect(split);
  split.connect(anL, 0);
  split.connect(anR, 1);
  analyser.connect(ctx.destination);

  const dur = state.render.durationSec;
  const range = activeLoopRange();
  const shouldLoop = state.loop || state.sectionLoopIdx !== null;
  let clamped = Math.max(0, Math.min(dur - 0.04, atSec));
  if (state.sectionLoopIdx !== null && (clamped < range.start || clamped >= range.end - 0.04)) {
    clamped = range.start;
  }

  const gains = effectiveStemGains();
  const now = ctx.currentTime + 0.02;

  const spawn = (buf, gainVal) => {
    if (!buf) return { src: null, gain: null };
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = shouldLoop;
    src.loopStart = range.start;
    src.loopEnd = Math.max(range.start + 0.1, range.end);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainVal, now);
    src.connect(g);
    g.connect(masterGain);
    src.start(now, clamped);
    return { src, gain: g };
  };

  const odNode = spawn(state.odBuffer, gains.od);
  const sf2Node = spawn(state.sf2Buffer, gains.sf2);
  const primary = odNode.src || sf2Node.src;
  if (primary) {
    primary.onended = () => {
      if (!shouldLoop && state.playing) {
        stopPlayback(true);
      }
    };
  }

  state.nodes = {
    odSrc: odNode.src,
    sf2Src: sf2Node.src,
    odGain: odNode.gain,
    sf2Gain: sf2Node.gain,
    masterGain,
    analyser,
    split,
    anL,
    anR,
  };
  state.startedCtxTime = now - clamped;
  state.offsetSec = clamped;
  state.playing = true;
  updateTransportUI();
}

function currentPlayPosSec() {
  if (!state.render) return 0;
  if (!state.playing || !state.audioCtx) return state.offsetSec;
  const dur = state.render.durationSec;
  const raw = state.audioCtx.currentTime - state.startedCtxTime;
  const range = activeLoopRange();
  const span = Math.max(0.05, range.end - range.start);
  if (state.sectionLoopIdx !== null) {
    if (raw < range.start) return raw;
    return range.start + ((raw - range.start) % span);
  }
  return state.loop ? (raw % dur) : Math.min(dur, raw);
}

function pausePlayback() {
  if (!state.playing) return;
  state.offsetSec = currentPlayPosSec();
  tearDownNodes();
  state.playing = false;
  updateTransportUI();
}

function stopPlayback(resetZero = true) {
  tearDownNodes();
  state.playing = false;
  if (resetZero) {
    state.offsetSec = state.sectionLoopIdx !== null ? activeLoopRange().start : 0;
  }
  updateTransportUI();
  updateLivePlayheadUI(state.offsetSec);
}

function updateTransportUI() {
  const ready = Boolean(state.render) && !state.rendering;
  const mp3Busy = Boolean(state.encodingMp3);
  $('btnPlay').disabled = !ready;
  $('btnStop').disabled = !ready;
  $('btnExportWav').disabled = !ready;
  $('btnDownloadWavTop').disabled = !ready;
  $('btnExportMp3').disabled = !ready || mp3Busy;
  $('btnDownloadMp3Top').disabled = !ready || mp3Busy;
  $('btnExportMidi').disabled = !ready;
  $('btnExportOd').disabled = !ready || !state.render?.projectBuffer;
  $('btnPlay').classList.toggle('is-playing', state.playing);
  $('btnPlayText').textContent = state.playing ? '일시정지' : '재생';
  $('btnLoop').classList.toggle('is-on', state.loop);
  $('btnLoop').setAttribute('aria-pressed', String(state.loop));
  $('btnClearSectionLoop').hidden = state.sectionLoopIdx === null;
  updateRevisionTargetUI();
}

// ============================================================================
// 4. Section Timeline & Track Channel Strips
// ============================================================================
function trackInstrumentLabel(track) {
  if (track.engine === 'opendaw') {
    const info = OPENDAW_INSTRUMENTS[track.instrument];
    const sub = track.params?.kitStyle || track.params?.role || track.params?.preset || track.params?.waveform || '';
    return info ? `${info.device}${sub ? ` · ${sub}` : ''}` : track.instrument;
  }
  if (track.preset === 'custom') {
    return `SF2 ${track.bank ?? 0}:${track.program ?? 0}${track.isDrum ? ' (드럼)' : ''}`;
  }
  const p = SF2_PRESETS[track.preset];
  return p ? `${p.koName} (${p.bank}:${p.program})` : track.preset;
}

function renderSectionTimeline() {
  const root = $('sectionBlocks');
  root.innerHTML = '';
  if (!state.render) return;
  const { sections, totalBars } = state.render.timeline;
  sections.forEach((sec, idx) => {
    const el = document.createElement('div');
    el.className = `sec-seg${state.sectionLoopIdx === idx ? ' is-looped' : ''}`;
    el.style.width = `${(sec.bars / totalBars) * 100}%`;
    el.dataset.sectionIndex = String(idx);
    el.title = `${sec.name} (${sec.bars}마디) — 클릭: 이동 · 더블클릭: 구간 반복`;
    el.innerHTML = `<span>${sec.name}</span><span class="mono">${sec.bars}B</span>`;
    el.ondblclick = (e) => {
      e.stopPropagation();
      state.sectionLoopIdx = state.sectionLoopIdx === idx ? null : idx;
      renderSectionTimeline();
      updateTransportUI();
      if (state.sectionLoopIdx !== null) {
        state.offsetSec = sec.start.sec;
        if (state.playing) startPlayback(sec.start.sec);
        else updateLivePlayheadUI(sec.start.sec);
      } else if (state.playing) {
        startPlayback(currentPlayPosSec());
      }
    };
    root.appendChild(el);
  });
}

function renderTrackStrips() {
  const grid = $('trackGrid');
  grid.innerHTML = '';
  if (!state.song || !state.render) {
    $('trackSummary').textContent = '0 트랙';
    return;
  }
  const odCount = state.song.tracks.filter((t) => t.engine === 'opendaw').length;
  const sfCount = state.song.tracks.filter((t) => t.engine === 'sf2').length;
  $('trackSummary').textContent = `총 ${state.song.tracks.length}트랙 (openDAW ${odCount} · SF2 ${sfCount})`;
  $('odStemStat').textContent = odCount > 0 ? `${odCount}트랙 활성` : '트랙 없음';
  $('sf2StemStat').textContent = sfCount > 0 ? `${sfCount}트랙 · ${state.customSf2Name}` : '트랙 없음';

  const laneById = new Map(state.render.timeline.tracks.map((l) => [l.id, l]));
  for (const track of state.song.tracks) {
    const lane = laneById.get(track.id);
    const hasAuto = Boolean(lane?.automation?.length);
    const card = document.createElement('div');
    card.className = `track-card${track.engine === 'sf2' ? ' is-sf2' : ''}`;
    card.dataset.trackId = track.id;

    const panTxt = track.pan === 0 ? 'C' : (track.pan < 0 ? `L${Math.round(-track.pan * 100)}` : `R${Math.round(track.pan * 100)}`);
    const mixParts = [`${track.volume >= 0 ? '+' : ''}${track.volume}dB`, panTxt];
    if (track.reverbSend > 0) mixParts.push(`REV ${Math.round(track.reverbSend * 100)}%`);
    if (track.sidechain > 0) mixParts.push(`SC ${Math.round(track.sidechain * 100)}%`);

    card.innerHTML = `
      <div class="track-top">
        <span class="track-name-wrap">
          <span class="eng-dot ${track.engine === 'sf2' ? 'eng-sf2' : 'eng-opendaw'}" aria-hidden="true"></span>
          <span class="track-name">${track.label || track.id}</span>
        </span>
        <span class="track-eng-tag mono ${track.engine === 'sf2' ? 'is-sf2' : 'is-od'}">${track.engine === 'sf2' ? 'SF2' : 'openDAW'}</span>
      </div>
      <div class="track-inst">${trackInstrumentLabel(track)}</div>
      <div class="track-meta mono">${mixParts.join(' · ')}</div>
      ${hasAuto ? `
        <div class="auto-bar-wrap mono" data-auto-track="${track.id}">
          <span class="auto-label" data-auto-label="${track.id}">AUTO</span>
          <div class="auto-bar-track"><div class="auto-bar-fill" data-auto-fill="${track.id}"></div></div>
          <span class="auto-val" data-auto-val="${track.id}">—</span>
        </div>
      ` : ''}
    `;
    grid.appendChild(card);
  }
}

function normalizeAutoDisplay(param, val) {
  if (param === 'volume') {
    const pct = Math.max(0, Math.min(100, ((val + 24) / 30) * 100));
    return { pct, text: `${val >= 0 ? '+' : ''}${val.toFixed(1)}dB` };
  }
  const pct = Math.max(0, Math.min(100, val * 100));
  return { pct, text: `${Math.round(pct)}%` };
}

function updateLivePlayheadUI(posSec) {
  if (!state.render) return;
  const dur = state.render.durationSec;
  const pct = dur > 0 ? Math.max(0, Math.min(100, (posSec / dur) * 100)) : 0;
  $('seekFill').style.width = `${pct.toFixed(2)}%`;
  $('seekHead').style.left = `${pct.toFixed(2)}%`;
  $('sectionBar').setAttribute('aria-valuenow', String(Math.round(pct)));
  $('timeCur').textContent = formatTime(posSec);

  const { sections, tracks, bpm, totalBars } = state.render.timeline;
  const beat = posSec * (bpm / 60);
  const barIdx = Math.min(totalBars, Math.floor(beat / 4) + 1);
  const beatInBar = Math.floor(beat % 4) + 1;

  let curSection = sections[0];
  for (const s of sections) {
    if (posSec >= s.start.sec && posSec < s.end.sec) { curSection = s; break; }
  }
  const segEls = $('sectionBlocks').children;
  for (let i = 0; i < segEls.length; i++) {
    segEls[i].classList.toggle('is-current', curSection && i === curSection.index);
  }

  const activeAutos = [];
  for (const lane of tracks) {
    if (!lane.automation.length) continue;
    let liveRamp = null;
    for (const r of lane.automation) {
      if (beat >= r.start.beat && beat <= r.end.beat) { liveRamp = r; break; }
    }
    const labelEl = document.querySelector(`[data-auto-label="${lane.id}"]`);
    const fillEl = document.querySelector(`[data-auto-fill="${lane.id}"]`);
    const valEl = document.querySelector(`[data-auto-val="${lane.id}"]`);
    if (liveRamp && labelEl && fillEl && valEl) {
      const frac = Math.max(0, Math.min(1, (beat - liveRamp.start.beat) / Math.max(0.001, liveRamp.end.beat - liveRamp.start.beat)));
      const val = liveRamp.from + (liveRamp.to - liveRamp.from) * frac;
      const d = normalizeAutoDisplay(liveRamp.param, val);
      labelEl.textContent = liveRamp.param;
      fillEl.style.width = `${d.pct.toFixed(1)}%`;
      valEl.textContent = d.text;
      activeAutos.push(`${lane.id}.${liveRamp.param} ${d.text}`);
    } else if (fillEl && valEl) {
      valEl.textContent = '대기';
      fillEl.style.width = '0%';
    }
  }

  const cardEls = $('trackGrid').children;
  for (let i = 0; i < cardEls.length; i++) {
    const tid = cardEls[i].dataset.trackId;
    const lane = tracks.find((t) => t.id === tid);
    const active = state.playing && lane?.notes.some((n) => beat >= n.beat - 0.05 && beat <= n.end.beat + 0.15);
    cardEls[i].classList.toggle('is-active-track', Boolean(active));
  }

  const autoSuffix = activeAutos.length ? ` · ${activeAutos.slice(0, 2).join(', ')}` : '';
  $('liveSectionReadout').textContent = `BAR ${String(barIdx).padStart(2, '0')}.${beatInBar} · ${curSection?.name ?? ''}${autoSuffix}`;
}

// ============================================================================
// 5. Render Pipeline (Chunked/Cached SF2 + Parallel openDAW + Auto-Save History)
// ============================================================================
async function ensureDefaultSoundfont(song, token) {
  if (state.defaultSf2Loaded) return;
  if (!song.tracks.some((t) => t.engine === 'sf2')) return;
  const loaded = await loadCachedDefaultSoundfont({
    singleUrl: '/v4/vendor/soundfonts/GeneralUser-GS.sf2',
    manifestUrl: state.sf2ManifestUrl,
    onProgress: (frac, msg) => {
      if (token !== state.renderToken) return;
      const pct = Math.max(4, Math.min(40, Math.round(frac * 40)));
      $('renderFill').style.width = `${pct}%`;
      $('renderStatus').textContent = msg;
    },
  });
  if (token !== state.renderToken) return;
  loadCustomSoundfont(loaded.buffer, loaded.name);
  state.defaultSf2Loaded = true;
  state.customSf2Name = loaded.fromCache ? 'GeneralUser-GS.sf2 (캐시)' : 'GeneralUser-GS.sf2';
}

async function loadAndRenderSong(rawInput, { autoPlay = false, sourceText = null, saveToHistory = false, workSource = 'llm' } = {}) {
  const token = ++state.renderToken;
  stopPlayback(true);
  state.sectionLoopIdx = null;

  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    try {
      parsed = extractJsonFromText(rawInput);
    } catch (err) {
      const fb = buildFeedbackPrompt(rawInput, { valid: false, errors: [err.message], warnings: [] });
      renderDiagnostics({ status: 'err', summary: 'JSON 문법 오류 — 수정 피드백을 복사해 LLM에 다시 요청하세요.', errors: [err.message], feedback: fb });
      return false;
    }
  }

  const validation = validateAndNormalizeV4Song(parsed);
  if (!validation.valid) {
    const fb = buildFeedbackPrompt(sourceText ?? rawInput, validation);
    renderDiagnostics({
      status: 'err',
      summary: `스키마 검증 실패 (${validation.errors.length}건) — 수정 피드백을 복사해 LLM에 재요청하세요.`,
      errors: validation.errors,
      warnings: validation.warnings,
      feedback: fb,
    });
    return false;
  }

  state.song = validation.song;
  state.rawSongSource = sourceText ?? parsed;
  state.validation = validation;
  state.rendering = true;
  state.odBuffer = null;
  state.sf2Buffer = null;
  updateTransportUI();

  const { song, stats } = validation;
  $('songTitle').textContent = song.title;
  $('songSpecs').textContent = `${song.bpm} BPM · ${song.key} ${song.scale} · ${stats.totalBars}마디 (${formatTime(stats.durationSec)}) · 48 kHz`;
  $('renderFill').style.width = '5%';
  $('renderStatus').className = 'mono status-msg';
  $('renderStatus').textContent = 'SF2 사운드폰트 및 듀얼 엔진 준비 중…';

  renderDiagnostics({
    status: validation.warnings.length ? 'warn' : 'ok',
    summary: `검증 통과 · ${stats.totalBars}마디 · ${stats.trackCount}트랙 (openDAW ${stats.opendawTrackCount} + SF2 ${stats.sf2TrackCount}) · ${stats.totalNotes}노트`,
    warnings: validation.warnings,
    feedback: validation.warnings.length ? buildFeedbackPrompt(state.rawSongSource, validation) : '',
  });

  try {
    await ensureDefaultSoundfont(song, token);
    if (token !== state.renderToken) return false;

    const res = await renderV4Song(song, {
      sampleRate: 48000,
      onProgress: (frac, stage) => {
        if (token !== state.renderToken) return;
        const pct = Math.max(40, Math.min(100, Math.round(40 + frac * 60)));
        $('renderFill').style.width = `${pct}%`;
        const stageText = stage === 'opendaw' ? 'openDAW Rust/WASM 렌더링 중…'
          : stage === 'master' ? '48kHz 마스터링·리미터 적용 중…'
          : stage === 'complete' ? '렌더링 완료'
          : '듀얼 엔진 병렬 렌더링 중…';
        $('renderStatus').textContent = `${stageText} (${pct}%)`;
      },
    });
    if (token !== state.renderToken) return false;

    state.render = res;
    state.rendering = false;
    $('timeDur').textContent = formatTime(res.durationSec);
    $('lufsBadge').textContent = `${res.metrics.lufs.toFixed(1)} LUFS`;
    $('lufsBadge').className = `oled-pill mono ${res.metrics.lufs > -36 ? 'is-ok' : 'is-warn'}`;
    $('peakBadge').textContent = `${res.metrics.peakDbfs.toFixed(1)} dBTP`;
    $('peakBadge').className = `oled-pill mono ${res.metrics.clipped ? 'is-warn' : 'is-ok'}`;
    $('renderFill').style.width = '100%';
    $('renderStatus').className = 'mono status-msg is-ready';
    $('renderStatus').textContent = `준비 완료 · 48 kHz 스테레오 (${formatTime(res.durationSec)})`;

    if (saveToHistory) {
      const saved = await saveWorkRecord({
        title: song.title,
        bpm: song.bpm,
        key: song.key,
        scale: song.scale,
        bars: stats.totalBars,
        durationSec: res.durationSec,
        trackCount: stats.trackCount,
        lufs: res.metrics.lufs,
        promptDesc: $('promptDesc').value.trim(),
        jsonText: JSON.stringify(song, null, 2),
        source: workSource,
      });
      state.currentWorkId = saved.id;
      await refreshWorkHistory();
    }

    const postFeedback = buildFeedbackPrompt(state.rawSongSource, validation, res.metrics);
    if (postFeedback && !state.feedbackPrompt) {
      renderDiagnostics({
        status: 'warn',
        summary: `렌더 완료 · 오디오 점검 참고 사항 발견 (${res.metrics.lufs.toFixed(1)} LUFS)`,
        warnings: [...validation.warnings, ...(res.metrics.clipped ? ['클리핑 위험 감지'] : []), ...(res.metrics.lufs < -40 ? ['오디오 레벨이 지나치게 낮습니다.'] : [])],
        feedback: postFeedback,
      });
    }

    renderSectionTimeline();
    renderTrackStrips();
    updateTransportUI();
    updateLivePlayheadUI(0);

    if (autoPlay) {
      await startPlayback(0);
    }
    return true;
  } catch (err) {
    if (token !== state.renderToken) return false;
    state.rendering = false;
    $('renderFill').style.width = '0%';
    $('renderStatus').className = 'mono status-msg is-err';
    $('renderStatus').textContent = `렌더 오류: ${err.message}`;
    renderDiagnostics({ status: 'err', summary: `렌더 실패: ${err.message}`, errors: [err.message] });
    updateTransportUI();
    return false;
  }
}

function buildMasterForExport() {
  if (!state.render) return null;
  const g = effectiveStemGains();
  const isDefaultMix = Math.abs(g.od - 1) < 1e-4 && Math.abs(g.sf2 - 1) < 1e-4;
  if (isDefaultMix) return state.render.master;
  const mixed = mixStems(state.render.opendawStem, state.render.sf2Stem, { opendawGain: g.od, sf2Gain: g.sf2 });
  return limitStereo(mixed, state.render.sampleRate);
}

// ============================================================================
// 6. Live Oscilloscope + Spectrum + VU Loop
// ============================================================================
const timeData = new Uint8Array(512);
const freqData = new Uint8Array(256);
const vuDataL = new Float32Array(256);
const vuDataR = new Float32Array(256);

function drawFrame() {
  requestAnimationFrame(drawFrame);

  if (state.playing && state.audioCtx && state.nodes) {
    updateLivePlayheadUI(currentPlayPosSec());
    state.nodes.anL.getFloatTimeDomainData(vuDataL);
    state.nodes.anR.getFloatTimeDomainData(vuDataR);
    let pkL = 0, pkR = 0;
    for (let i = 0; i < vuDataL.length; i++) {
      const al = Math.abs(vuDataL[i]); if (al > pkL) pkL = al;
      const ar = Math.abs(vuDataR[i]); if (ar > pkR) pkR = ar;
    }
    $('vuL').style.height = `${Math.min(100, Math.round(Math.pow(pkL, 0.65) * 100))}%`;
    $('vuR').style.height = `${Math.min(100, Math.round(Math.pow(pkR, 0.65) * 100))}%`;
  } else {
    $('vuL').style.height = '0%';
    $('vuR').style.height = '0%';
  }

  const canvas = $('scopeCanvas');
  const ctx2d = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx2d.fillStyle = '#090C11';
  ctx2d.fillRect(0, 0, W, H);

  ctx2d.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx2d.lineWidth = 1;
  ctx2d.beginPath();
  ctx2d.moveTo(0, H / 2); ctx2d.lineTo(W, H / 2);
  ctx2d.stroke();

  if (!state.playing || !state.nodes) return;

  state.nodes.analyser.getByteFrequencyData(freqData);
  const bars = 64;
  const bw = W / bars;
  ctx2d.fillStyle = 'rgba(56, 189, 248, 0.24)';
  for (let i = 0; i < bars; i++) {
    const v = freqData[i * 2] / 255;
    const bh = v * (H - 8);
    ctx2d.fillRect(i * bw + 1, H - bh, bw - 2, bh);
  }

  state.nodes.analyser.getByteTimeDomainData(timeData);
  ctx2d.strokeStyle = '#3EE5A2';
  ctx2d.lineWidth = 1.8;
  ctx2d.beginPath();
  for (let i = 0; i < timeData.length; i++) {
    const x = (i / (timeData.length - 1)) * W;
    const y = ((timeData[i] - 128) / 128) * (H * 0.42) + H / 2;
    if (i === 0) ctx2d.moveTo(x, y);
    else ctx2d.lineTo(x, y);
  }
  ctx2d.stroke();
}

// ============================================================================
// 7. Wire Events & Boot
// ============================================================================
function selectPresetById(presetId, { autoPlay = false } = {}) {
  const found = V4_PRESETS.find((p) => p.id === presetId);
  if (!found) return;
  state.currentPresetId = found.id;
  state.currentWorkId = null;
  updateSampleBarActive(found.id);
  loadAndRenderSong(found.song, { autoPlay, saveToHistory: false });
}

function wireEvents() {
  $('tabModeEasy').onclick = () => setUiMode('easy');
  $('tabModeAdvanced').onclick = () => setUiMode('advanced');

  const sel = $('presetSelect');
  sel.innerHTML = '';
  V4_PRESETS.forEach((p, idx) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.badge ? `${p.title} (${p.bpm} BPM)` : `${idx + 1}. ${p.title} (${p.bpm} BPM)`;
    sel.appendChild(opt);
  });
  sel.onchange = () => selectPresetById(sel.value, { autoPlay: false });

  document.querySelectorAll('#sampleQuickBar .sample-btn').forEach((btn) => {
    btn.onclick = () => selectPresetById(btn.dataset.sampleId, { autoPlay: false });
  });

  // Prompt length controls
  $('lenModeBars').onclick = () => setLengthMode('bars');
  $('lenModeSeconds').onclick = () => setLengthMode('seconds');
  $('lenValueInput').oninput = () => {
    const v = Number($('lenValueInput').value);
    if (state.lengthMode === 'bars') state.bars = Math.max(2, Math.min(128, Math.round(v) || 16));
    else state.seconds = Math.max(5, Math.min(300, Math.round(v) || 60));
    renderLengthPills();
    refreshPromptStats();
    persistDraft();
  };
  $('chkIncludeExample').onchange = () => {
    state.includeExample = $('chkIncludeExample').checked;
    refreshPromptStats();
    persistDraft();
  };
  $('promptDesc').oninput = () => { refreshPromptStats(); persistDraft(); };
  $('jsonInput').oninput = persistDraft;

  document.querySelectorAll('.idea-chip').forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.idea;
      if (IDEA_PROMPTS[key]) {
        $('promptDesc').value = IDEA_PROMPTS[key];
        refreshPromptStats();
        persistDraft();
      }
    };
  });

  $('btnCopyPrompt').onclick = async () => {
    const prompt = currentPromptText();
    const ok = await copyText(prompt);
    const estTokens = Math.ceil(new TextEncoder().encode(prompt).length / 4);
    $('copyPromptStatus').textContent = ok
      ? (state.uiMode === 'easy'
        ? '복사 완료 → ChatGPT·Claude·Gemini에 붙여넣고 받은 답을 2번에 넣으세요!'
        : `복사 완료 · 약 ${estTokens.toLocaleString()}토큰`)
      : '클립보드 복사 실패 (고급 스튜디오 미리보기에서 직접 복사하세요)';
    setTimeout(() => { if ($('copyPromptStatus').textContent.startsWith('복사')) $('copyPromptStatus').textContent = ''; }, 5000);
  };

  // Iterative natural-language song revision workflow
  $('revisionInput').oninput = () => {
    persistDraft();
    if (!$('revPreviewWrap').hidden && state.song) {
      $('revPreviewText').value = currentRevisionPromptText();
    }
  };
  document.querySelectorAll('.rev-chip').forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.rev;
      if (!REVISION_PRESETS[key]) return;
      const cur = $('revisionInput').value.trim();
      const next = REVISION_PRESETS[key];
      $('revisionInput').value = cur && !cur.includes(next) ? `${cur}\n${next}` : next;
      persistDraft();
      if (!$('revPreviewWrap').hidden && state.song) {
        $('revPreviewText').value = currentRevisionPromptText();
      }
      $('revisionInput').focus();
    };
  });
  $('btnCopyRevision').onclick = async () => {
    if (!state.song) return;
    const prompt = currentRevisionPromptText();
    const ok = await copyText(prompt);
    $('copyRevStatus').textContent = ok
      ? '복사 완료 → AI에 붙여넣고 받은 새 응답을 2번에 다시 넣으세요!'
      : '클립보드 복사 실패';
    $('btnJumpToPaste').hidden = false;
    setTimeout(() => { if ($('copyRevStatus').textContent.startsWith('복사')) $('copyRevStatus').textContent = ''; }, 6000);
  };
  $('btnJumpToPaste').onclick = () => {
    setJsonPanelTab('json');
    const ta = $('jsonInput');
    ta.value = '';
    persistDraft();
    const panel = $('panelJson');
    panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    ta.classList.remove('is-paste-highlight');
    void ta.offsetWidth;
    ta.classList.add('is-paste-highlight');
    ta.focus();
    renderDiagnostics({ status: 'ok', summary: '수정된 AI 응답을 붙여넣고 [불러오기 & 재생]을 누르세요. 이전 버전은 작업 내역에 보관됩니다.' });
  };
  $('btnToggleRevPreview').onclick = () => {
    const wrap = $('revPreviewWrap');
    const willOpen = wrap.hidden;
    wrap.hidden = !willOpen;
    $('btnToggleRevPreview').setAttribute('aria-expanded', String(willOpen));
    $('btnToggleRevPreview').textContent = willOpen ? '수정문 접기' : '수정문 미리보기';
    if (willOpen && state.song) $('revPreviewText').value = currentRevisionPromptText();
  };
  $('btnSelectRevText').onclick = () => {
    const el = $('revPreviewText');
    el.focus();
    el.select();
  };

  $('btnTogglePromptPreview').onclick = () => {
    const wrap = $('promptPreviewWrap');
    const willOpen = wrap.hidden;
    wrap.hidden = !willOpen;
    $('btnTogglePromptPreview').setAttribute('aria-expanded', String(willOpen));
    $('btnTogglePromptPreview').textContent = willOpen ? '미리보기 접기' : '요청문 미리보기';
    if (willOpen) $('promptPreviewText').value = currentPromptText();
  };

  $('btnSelectPromptText').onclick = () => {
    const el = $('promptPreviewText');
    el.focus();
    el.select();
  };

  // Panel 2 Tabs (JSON Input <-> Saved History)
  $('tabJsonInput').onclick = () => setJsonPanelTab('json');
  $('tabWorkHistory').onclick = () => setJsonPanelTab('history');

  $('btnFillCurrentJson').onclick = () => {
    if (!state.song) return;
    $('jsonInput').value = JSON.stringify(state.song, null, 2);
    persistDraft();
    $('jsonInput').focus();
  };
  $('btnOpenJsonFile').onclick = () => $('jsonFileInput').click();
  $('jsonFileInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    $('jsonInput').value = await file.text();
    persistDraft();
    e.target.value = '';
    state.currentPresetId = null;
    updateSampleBarActive(null);
    loadAndRenderSong($('jsonInput').value, { autoPlay: false, sourceText: $('jsonInput').value, saveToHistory: true, workSource: 'file' });
  };
  $('btnClearJson').onclick = () => {
    $('jsonInput').value = '';
    persistDraft();
    $('jsonInput').focus();
  };
  $('btnRenderJson').onclick = () => {
    const raw = $('jsonInput').value.trim();
    if (!raw) {
      renderDiagnostics({ status: 'warn', summary: '먼저 LLM 응답 JSON을 붙여넣어 주세요.' });
      return;
    }
    state.currentPresetId = null;
    updateSampleBarActive(null);
    loadAndRenderSong(raw, { autoPlay: true, sourceText: raw, saveToHistory: true, workSource: 'llm' });
  };
  $('btnSaveWork').onclick = async () => {
    if (!state.song) return;
    const saved = await saveWorkRecord({
      title: state.song.title,
      bpm: state.song.bpm,
      key: state.song.key,
      scale: state.song.scale,
      bars: state.validation?.stats?.totalBars ?? 16,
      durationSec: state.render?.durationSec ?? 0,
      trackCount: state.song.tracks.length,
      lufs: state.render?.metrics?.lufs ?? null,
      promptDesc: $('promptDesc').value.trim(),
      jsonText: JSON.stringify(state.song, null, 2),
      source: 'saved',
    });
    state.currentWorkId = saved.id;
    await refreshWorkHistory();
    $('btnSaveWork').textContent = '저장 완료 ✓';
    setTimeout(() => { $('btnSaveWork').textContent = '작업 저장'; }, 1800);
  };
  $('btnSaveJson').onclick = () => {
    if (!state.song) return;
    const text = JSON.stringify(state.song, null, 2);
    downloadBlob(new TextEncoder().encode(text), 'application/json;charset=utf-8', `${safeSlug(state.song.title)}.acid309.v4.json`);
  };
  $('btnCopyFeedback').onclick = async () => {
    if (!state.feedbackPrompt) return;
    const ok = await copyText(state.feedbackPrompt);
    $('btnCopyFeedback').textContent = ok ? '피드백 복사됨 ✓' : '복사 실패';
    setTimeout(() => { $('btnCopyFeedback').textContent = '수정 피드백 복사'; }, 2500);
  };
  $('btnExportHistory').onclick = () => {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), works: state.works }, null, 2);
    downloadBlob(new TextEncoder().encode(payload), 'application/json;charset=utf-8', 'acid309-v4-history-backup.json');
  };
  $('btnClearHistory').onclick = async () => {
    await clearAllWorks();
    state.currentWorkId = null;
    await refreshWorkHistory();
  };

  // Custom SF2 upload
  $('btnLoadSf2').onclick = () => $('sf2FileInput').click();
  $('sf2FileInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const info = loadCustomSoundfont(buf, file.name);
      state.defaultSf2Loaded = true;
      state.customSf2Name = `${info.name} (${info.presetCount}프리셋)`;
      $('sf2StemStat').textContent = state.customSf2Name;
      $('btnLoadSf2').textContent = `SF2: ${file.name.slice(0, 14)}`;
      if (state.song) loadAndRenderSong(state.song, { autoPlay: false });
    } catch (err) {
      renderDiagnostics({ status: 'err', summary: `SF2 로드 실패: ${err.message}`, errors: [err.message] });
    }
    e.target.value = '';
  };

  // Transport & Exports
  $('btnPlay').onclick = () => {
    if (state.playing) pausePlayback();
    else startPlayback(state.offsetSec);
  };
  $('btnStop').onclick = () => stopPlayback(true);
  $('btnLoop').onclick = () => {
    state.loop = !state.loop;
    if (state.playing) startPlayback(currentPlayPosSec());
    else updateTransportUI();
  };
  $('btnClearSectionLoop').onclick = () => {
    state.sectionLoopIdx = null;
    renderSectionTimeline();
    updateTransportUI();
    if (state.playing) startPlayback(currentPlayPosSec());
  };

  const handleWavDownload = () => {
    if (!state.render || !state.song) return;
    const master = buildMasterForExport();
    const wavBytes = encodeStereoWav(master[0], master[1], state.render.sampleRate, 16);
    downloadBlob(wavBytes, 'audio/wav', `${safeSlug(state.song.title)}.wav`);
  };
  $('btnExportWav').onclick = handleWavDownload;
  $('btnDownloadWavTop').onclick = handleWavDownload;

  const handleMp3Download = async () => {
    if (!state.render || !state.song || state.encodingMp3) return;
    state.encodingMp3 = true;
    updateTransportUI();
    const prevOledLabel = $('btnExportMp3').textContent;
    const prevTopLabel = $('btnDownloadMp3Top').textContent;
    const prevStatus = $('renderStatus').textContent;
    $('btnExportMp3').textContent = 'MP3 인코딩…';
    $('btnDownloadMp3Top').textContent = 'MP3 인코딩…';
    $('renderStatus').textContent = `192 kbps MP3 인코딩 중… 0%`;
    try {
      const master = buildMasterForExport();
      const mp3Bytes = await encodeStereoMp3(master[0], master[1], {
        sampleRate: state.render.sampleRate,
        bitrate: DEFAULT_MP3_BITRATE,
        onProgress: (frac) => {
          $('renderStatus').textContent = `192 kbps MP3 인코딩 중… ${Math.round(frac * 100)}%`;
        },
      });
      downloadBlob(mp3Bytes, 'audio/mpeg', `${safeSlug(state.song.title)}.mp3`);
      $('renderStatus').textContent = `192 kbps MP3 저장 완료 (${(mp3Bytes.byteLength / 1048576).toFixed(2)} MB)`;
      setTimeout(() => {
        if (!state.rendering && !state.encodingMp3 && $('renderStatus').textContent.startsWith('192 kbps MP3 저장 완료')) {
          $('renderStatus').textContent = prevStatus;
        }
      }, 3000);
    } catch (err) {
      $('renderStatus').textContent = `MP3 인코딩 실패: ${err.message}`;
    } finally {
      state.encodingMp3 = false;
      $('btnExportMp3').textContent = prevOledLabel;
      $('btnDownloadMp3Top').textContent = prevTopLabel;
      updateTransportUI();
    }
  };
  $('btnExportMp3').onclick = handleMp3Download;
  $('btnDownloadMp3Top').onclick = handleMp3Download;

  $('btnExportMidi').onclick = () => {
    if (!state.song) return;
    const mid = exportV4Midi(state.song);
    downloadBlob(mid, 'audio/midi', `${safeSlug(state.song.title)}.mid`);
  };

  $('btnExportOd').onclick = () => {
    if (!state.render?.projectBuffer || !state.song) return;
    downloadBlob(state.render.projectBuffer, 'application/octet-stream', `${safeSlug(state.song.title)}.od`);
  };

  $('sectionBar').addEventListener('pointerdown', (e) => {
    if (!state.render) return;
    const rect = $('sectionBar').getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSec = frac * state.render.durationSec;
    state.offsetSec = targetSec;
    updateLivePlayheadUI(targetSec);
    if (state.playing) startPlayback(targetSec);
  });

  $('sliderOpendaw').oninput = () => { state.stem.odVol = Number($('sliderOpendaw').value) / 100; updateStemUI(); };
  $('sliderSf2').oninput = () => { state.stem.sf2Vol = Number($('sliderSf2').value) / 100; updateStemUI(); };
  $('muteOpendaw').onclick = () => { state.stem.odMute = !state.stem.odMute; updateStemUI(); };
  $('soloOpendaw').onclick = () => { state.stem.odSolo = !state.stem.odSolo; updateStemUI(); };
  $('muteSf2').onclick = () => { state.stem.sf2Mute = !state.stem.sf2Mute; updateStemUI(); };
  $('soloSf2').onclick = () => { state.stem.sf2Solo = !state.stem.sf2Solo; updateStemUI(); };

  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!$('btnPlay').disabled) $('btnPlay').click();
    }
  });
}

async function detectStaticConfig() {
  try {
    const resp = await fetch('/v4-static-config.json', { cache: 'no-store' });
    if (!resp.ok) return;
    const cfg = await resp.json();
    if (cfg?.staticMode) {
      document.querySelectorAll('[data-node-only]').forEach((el) => { el.hidden = true; });
    }
    if (cfg?.sf2Manifest) {
      state.sf2ManifestUrl = cfg.sf2Manifest;
    }
  } catch {}
}

async function init() {
  initV4Engine({
    wasmBaseUrl: '/v4/vendor/wasm',
    sf2Url: '/v4/vendor/soundfonts/GeneralUser-GS.sf2',
  });

  $('isoBadge').textContent = globalThis.crossOriginIsolated ? 'WASM · SAB ON' : 'SAB OFF';
  $('isoBadge').className = `oled-pill mono ${globalThis.crossOriginIsolated ? 'is-ok' : 'is-warn'}`;

  await detectStaticConfig();
  wireEvents();

  // Restore user's browser-local prompt draft & saved works history
  const draft = loadDraft();
  if (draft) {
    if (typeof draft.bars === 'number') state.bars = Math.max(2, Math.min(128, draft.bars));
    if (typeof draft.seconds === 'number') state.seconds = Math.max(5, Math.min(300, draft.seconds));
    if (typeof draft.includeExample === 'boolean') {
      state.includeExample = draft.includeExample;
      $('chkIncludeExample').checked = draft.includeExample;
    }
    if (typeof draft.promptDesc === 'string' && draft.promptDesc.trim()) {
      $('promptDesc').value = draft.promptDesc;
    } else {
      $('promptDesc').value = IDEA_PROMPTS.jazzhop;
    }
    if (typeof draft.jsonInput === 'string' && draft.jsonInput.trim()) {
      $('jsonInput').value = draft.jsonInput;
    }
    if (typeof draft.revisionInput === 'string' && draft.revisionInput.trim()) {
      $('revisionInput').value = draft.revisionInput;
    }
    setLengthMode(draft.lengthMode === 'bars' ? 'bars' : 'seconds', false);
  } else {
    $('promptDesc').value = IDEA_PROMPTS.jazzhop;
    setLengthMode('seconds', false);
  }

  let savedMode = 'easy';
  try {
    const m = localStorage.getItem(UI_MODE_KEY);
    if (m === 'advanced' || m === 'easy') savedMode = m;
  } catch {}
  setUiMode(savedMode, false);

  await refreshWorkHistory();
  updateStemUI();
  drawFrame();

  // Boot with Sample A so visitors immediately hear flagship hybrid quality
  const first = V4_PRESETS[0];
  if (first) {
    updateSampleBarActive(first.id);
    await loadAndRenderSong(first.song, { autoPlay: false, saveToHistory: false });
  }
}

init().catch((err) => {
  $('renderStatus').className = 'mono status-msg is-err';
  $('renderStatus').textContent = `초기화 오류: ${err.message}`;
});

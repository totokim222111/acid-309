const STORAGE_KEY_V1 = 'acid309_abcd_votes_v1';
const STORAGE_KEY_V2 = 'acid309_abcd_votes_v2';
const TARGET_LUFS = -14.0;

const state = {
  manifest: null,
  roundId: 'r2',
  genreIdx: 0,
  activeSlot: 'A',
  revealedByRound: {},
  loop: true,
  normalize: true,
  playing: false,
  offsetSec: 0,
  startedCtxTime: 0,
  durationSec: 28,
  audioCtx: null,
  buffers: new Map(), // url -> AudioBuffer
  nodes: null,        // { sources: {}, gains: {}, analyser, split, anL, anR, masterGain }
  loadingGenre: false,
  votesByRound: loadVotesByRound(),
};

function emptyVotes() {
  return { ratings: {}, picks: {} };
}

function loadVotesByRound() {
  try {
    const rawV2 = localStorage.getItem(STORAGE_KEY_V2);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (parsed && typeof parsed === 'object') return parsed;
    }
    // Migrate existing Round 1 votes cleanly from v1 key
    const rawV1 = localStorage.getItem(STORAGE_KEY_V1);
    if (rawV1) {
      const parsedV1 = JSON.parse(rawV1);
      return {
        r1: { ratings: parsedV1.ratings || {}, picks: parsedV1.picks || {} },
        r2: emptyVotes(),
      };
    }
  } catch {}
  return { r1: emptyVotes(), r2: emptyVotes() };
}

function saveVotes() {
  try { localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(state.votesByRound)); } catch {}
}

function currentVotes() {
  if (!state.votesByRound[state.roundId]) {
    state.votesByRound[state.roundId] = emptyVotes();
  }
  return state.votesByRound[state.roundId];
}

function isRevealed() {
  return !!state.revealedByRound[state.roundId];
}

const $ = (id) => document.getElementById(id);

function getRounds() {
  if (state.manifest.rounds && state.manifest.rounds.length) {
    return state.manifest.rounds;
  }
  return [{
    id: 'r1',
    label: '라운드 1 · 웹 신스 4종',
    shortLabel: '라운드 1',
    subtitle: '',
    engineIds: Object.keys(state.manifest.engines || {}),
    genres: state.manifest.genres || [],
  }];
}

function currentRound() {
  const rounds = getRounds();
  return rounds.find((r) => r.id === state.roundId) || rounds[rounds.length - 1];
}

function currentGenre() {
  const round = currentRound();
  return round.genres[state.genreIdx] || round.genres[0];
}

function dbToLin(db) {
  return Math.pow(10, db / 20);
}

function slotGainLin(slotObj) {
  if (!state.normalize) return 1.0;
  const deltaDb = Math.max(-9, Math.min(9, TARGET_LUFS - slotObj.lufs));
  return dbToLin(deltaDb);
}

function formatTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

async function ensureAudioCtx() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new Ctx();
  }
  if (state.audioCtx.state === 'suspended') {
    await state.audioCtx.resume();
  }
  return state.audioCtx;
}

async function loadGenreBuffers(genre) {
  state.loadingGenre = true;
  $('btnPlay').disabled = true;
  $('btnStop').disabled = true;
  $('loadStatus').className = 'mono status-msg';
  $('loadStatus').textContent = `4개 엔진 오디오 버퍼 로딩 중 (0/4)…`;

  const ctx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (!state.audioCtx) state.audioCtx = ctx;

  let done = 0;
  await Promise.all(genre.slots.map(async (slot) => {
    if (!state.buffers.has(slot.audio)) {
      const resp = await fetch(slot.audio);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${slot.audio}`);
      const arr = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      state.buffers.set(slot.audio, decoded);
    }
    done++;
    $('loadStatus').textContent = `4개 엔진 오디오 버퍼 로딩 중 (${done}/4)…`;
  }));

  const durations = genre.slots.map((s) => state.buffers.get(s.audio)?.duration || 28);
  state.durationSec = Math.min(...durations);
  $('timeDur').textContent = formatTime(state.durationSec);
  $('loadStatus').textContent = `${currentRound().shortLabel} 준비 완료 · 4개 엔진 샘플 동기화 대기`;
  $('loadStatus').className = 'mono status-msg is-ready';
  $('btnPlay').disabled = false;
  $('btnStop').disabled = false;
  state.loadingGenre = false;
}

function tearDownNodes() {
  if (!state.nodes) return;
  for (const src of Object.values(state.nodes.sources)) {
    try { src.onended = null; src.stop(); src.disconnect(); } catch {}
  }
  try { state.nodes.masterGain.disconnect(); } catch {}
  state.nodes = null;
}

async function startPlayback(atSec = state.offsetSec) {
  const genre = currentGenre();
  if (state.loadingGenre) return;
  const ctx = await ensureAudioCtx();
  tearDownNodes();

  const masterGain = ctx.createGain();
  masterGain.gain.value = 0.78;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.78;

  const split = ctx.createChannelSplitter(2);
  const anL = ctx.createAnalyser();
  const anR = ctx.createAnalyser();
  anL.fftSize = 256;
  anR.fftSize = 256;

  masterGain.connect(analyser);
  masterGain.connect(split);
  split.connect(anL, 0);
  split.connect(anR, 1);
  analyser.connect(ctx.destination);

  const clamped = Math.max(0, Math.min(state.durationSec - 0.05, atSec));
  const now = ctx.currentTime + 0.02;
  const sources = {};
  const gains = {};

  for (const slot of genre.slots) {
    const buf = state.buffers.get(slot.audio);
    if (!buf) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = state.loop;
    src.loopStart = 0;
    src.loopEnd = state.durationSec;

    const g = ctx.createGain();
    g.gain.setValueAtTime(slot.slot === state.activeSlot ? slotGainLin(slot) : 0.0001, now);
    src.connect(g);
    g.connect(masterGain);
    src.start(now, clamped);
    sources[slot.slot] = src;
    gains[slot.slot] = g;
  }

  const primary = sources[genre.slots[0].slot];
  if (primary) {
    primary.onended = () => {
      if (!state.loop && state.playing) {
        stopPlayback(true);
      }
    };
  }

  state.nodes = { sources, gains, analyser, split, anL, anR, masterGain };
  state.startedCtxTime = now - clamped;
  state.offsetSec = clamped;
  state.playing = true;
  updateTransportUI();
}

function pausePlayback() {
  if (!state.playing || !state.audioCtx) return;
  const elapsed = state.audioCtx.currentTime - state.startedCtxTime;
  state.offsetSec = state.loop ? (elapsed % state.durationSec) : Math.min(state.durationSec, elapsed);
  tearDownNodes();
  state.playing = false;
  updateTransportUI();
}

function stopPlayback(resetZero = true) {
  tearDownNodes();
  state.playing = false;
  if (resetZero) state.offsetSec = 0;
  updateTransportUI();
  updateSeekUI(state.offsetSec);
}

function applySlotGains(instant = false) {
  if (!state.nodes || !state.audioCtx) return;
  const genre = currentGenre();
  const t = state.audioCtx.currentTime;
  const ramp = instant ? 0.005 : 0.018;
  for (const slot of genre.slots) {
    const g = state.nodes.gains[slot.slot];
    if (!g) continue;
    const target = slot.slot === state.activeSlot ? slotGainLin(slot) : 0.0;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(target, t + ramp);
  }
}

function selectSlot(letter, autoPlayIfIdle = false) {
  state.activeSlot = letter;
  applySlotGains(false);
  renderSlots();
  if (autoPlayIfIdle && !state.playing && !state.loadingGenre) {
    startPlayback(state.offsetSec);
  }
}

function updateTransportUI() {
  const btn = $('btnPlay');
  btn.classList.toggle('is-playing', state.playing);
  $('btnPlayText').textContent = state.playing ? '일시정지' : '재생';
  $('btnLoop').classList.toggle('is-on', state.loop);
  $('btnLoop').setAttribute('aria-pressed', String(state.loop));
  $('btnNorm').classList.toggle('is-on', state.normalize);
  $('btnNorm').setAttribute('aria-pressed', String(state.normalize));
  $('btnNorm').textContent = state.normalize ? '음량 보정 ON' : '음량 보정 OFF (원본)';
}

function updateSeekUI(posSec) {
  const pct = state.durationSec > 0 ? Math.max(0, Math.min(100, (posSec / state.durationSec) * 100)) : 0;
  $('seekFill').style.width = `${pct.toFixed(2)}%`;
  $('seekHead').style.left = `${pct.toFixed(2)}%`;
  $('seekBar').setAttribute('aria-valuenow', String(Math.round(pct)));
  $('timeCur').textContent = formatTime(posSec);
}

function getRating(genreId, slotLetter) {
  return currentVotes().ratings[`${genreId}:${slotLetter}`] || 0;
}

function setRating(genreId, slotLetter, val) {
  const votes = currentVotes();
  const k = `${genreId}:${slotLetter}`;
  votes.ratings[k] = votes.ratings[k] === val ? 0 : val;
  saveVotes();
  renderGenreTabs();
  renderSlots();
  if (isRevealed()) renderRevealTable();
}

function getPick(genreId) {
  return currentVotes().picks[genreId] || null;
}

function setPick(genreId, slotLetter) {
  const votes = currentVotes();
  votes.picks[genreId] = votes.picks[genreId] === slotLetter ? null : slotLetter;
  saveVotes();
  renderGenreTabs();
  renderSlots();
  if (isRevealed()) renderRevealTable();
}

function licenseBadgeHtml(license) {
  const lic = license || '—';
  let cls = 'lic-permissive';
  if (lic.includes('AGPL') || lic.includes('GPL')) cls = 'lic-copyleft';
  else if (lic === '자체 제작') cls = 'lic-own';
  return `<span class="lic-badge mono ${cls}">${lic}</span>`;
}

function renderRoundSwitcher() {
  const root = $('roundSwitcher');
  if (!root) return;
  const rounds = getRounds();
  root.innerHTML = '';
  const compactLabels = {
    r1: 'R1 · 웹신스',
    r2: 'R2 · 상위 3종',
    r3: 'R3 · V4 (4장르)',
  };
  for (const r of rounds) {
    const active = r.id === state.roundId;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.className = `round-btn${active ? ' is-active' : ''}`;
    btn.setAttribute('aria-selected', String(active));
    btn.title = `${r.label}${r.subtitle ? ` — ${r.subtitle}` : ''}`;
    btn.innerHTML = `<span class="round-dot" aria-hidden="true"></span><span>${compactLabels[r.id] || r.label}</span>`;
    btn.onclick = () => switchRound(r.id);
    root.appendChild(btn);
  }
}

function renderGenreTabs() {
  const root = $('genreTabs');
  root.innerHTML = '';
  const round = currentRound();
  root.style.setProperty('--genre-count', String(round.genres.length));
  round.genres.forEach((g, idx) => {
    const ratedCount = g.slots.filter((s) => getRating(g.id, s.slot) > 0).length;
    const picked = getPick(g.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.className = `genre-tab${idx === state.genreIdx ? ' is-active' : ''}`;
    btn.setAttribute('aria-selected', String(idx === state.genreIdx));
    const badge = picked ? `픽 ${picked}` : (ratedCount > 0 ? `별점 ${ratedCount}/4` : '미평가');
    btn.innerHTML = `
      <span class="genre-tab-main">
        <span class="genre-tab-name">${idx + 1}. ${g.title}</span>
        <span class="genre-tab-sub mono">${g.bpm} BPM · ${g.key}</span>
      </span>
      <span class="genre-progress mono">${badge}</span>
    `;
    btn.onclick = () => switchGenre(idx);
    root.appendChild(btn);
  });
}

function renderSlots() {
  const genre = currentGenre();
  const root = $('slotGrid');
  root.innerHTML = '';
  const picked = getPick(genre.id);
  const revealed = isRevealed();

  genre.slots.forEach((slot, idx) => {
    const isActive = slot.slot === state.activeSlot;
    const isBest = picked === slot.slot;
    const rating = getRating(genre.id, slot.slot);
    const eng = state.manifest.engines[slot.engineId];

    const pad = document.createElement('div');
    pad.className = `slot-pad${isActive ? ' is-active' : ''}${isBest ? ' is-best' : ''}`;

    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'slot-switch';
    switchBtn.setAttribute('aria-pressed', String(isActive));
    switchBtn.innerHTML = `
      <span class="slot-letter-wrap">
        <span class="slot-led" aria-hidden="true"></span>
        <span class="slot-letter mono">${slot.slot}</span>
      </span>
      <span class="slot-key mono">키 ${idx + 1}</span>
    `;
    switchBtn.onclick = () => selectSlot(slot.slot, true);

    const isOwn = slot.engineId === 'acid309' || slot.engineId === 'acid309_v4';
    const idBox = document.createElement('div');
    idBox.className = `slot-identity${revealed && isOwn ? ' is-acid309' : ''}`;
    if (revealed) {
      const licText = eng.license ? `${eng.license} · ` : '';
      idBox.innerHTML = `
        <span class="slot-id-title">${eng.name}</span>
        <span class="slot-id-sub mono">${licText}${slot.lufs.toFixed(1)} LUFS · ${slot.dbtp.toFixed(1)} dBTP</span>
      `;
    } else {
      idBox.innerHTML = `
        <span class="slot-id-title">블라인드 엔진 ${slot.slot}</span>
        <span class="slot-id-sub">${isActive ? '현재 모니터링 중' : '클릭해 즉시 전환'}</span>
      `;
    }

    const row = document.createElement('div');
    row.className = 'rating-row';

    const stars = document.createElement('div');
    stars.className = 'stars';
    stars.setAttribute('aria-label', `엔진 ${slot.slot} 별점`);
    for (let v = 1; v <= 5; v++) {
      const sb = document.createElement('button');
      sb.type = 'button';
      sb.className = `star-btn${v <= rating ? ' is-filled' : ''}`;
      sb.textContent = v <= rating ? '★' : '☆';
      sb.title = `${v}점`;
      sb.setAttribute('aria-label', `${slot.slot} ${v}점`);
      sb.onclick = () => setRating(genre.id, slot.slot, v);
      stars.appendChild(sb);
    }

    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = `pick-btn${isBest ? ' is-picked' : ''}`;
    pickBtn.textContent = isBest ? '최고 픽 ✓' : '최고 픽';
    pickBtn.onclick = () => setPick(genre.id, slot.slot);

    row.appendChild(stars);
    row.appendChild(pickBtn);
    pad.appendChild(switchBtn);
    pad.appendChild(idBox);
    pad.appendChild(row);
    root.appendChild(pad);
  });
}

function renderRevealTable() {
  const revealed = isRevealed();
  const round = currentRound();
  const panel = $('revealPanel');
  panel.hidden = !revealed;
  const btn = $('btnReveal');
  btn.classList.toggle('is-revealed', revealed);
  btn.setAttribute('aria-pressed', String(revealed));
  btn.textContent = revealed ? '블라인드로 숨기기' : '정체 공개';
  if (!revealed) return;

  const tbody = $('scoreBody');
  tbody.innerHTML = '';

  const engineIds = round.engineIds || [...new Set(round.genres[0].slots.map((s) => s.engineId))];
  const rows = engineIds.map((engId) => {
    const eng = state.manifest.engines[engId];
    const perGenre = {};
    let sum = 0;
    let cnt = 0;
    let picks = 0;
    const lufsList = [];
    const tpList = [];
    for (const g of round.genres) {
      const slot = g.slots.find((s) => s.engineId === eng.id);
      const r = getRating(g.id, slot.slot);
      const isPick = getPick(g.id) === slot.slot;
      perGenre[g.id] = { slot: slot.slot, rating: r, isPick };
      if (r > 0) { sum += r; cnt++; }
      if (isPick) picks++;
      lufsList.push(slot.lufs);
      tpList.push(slot.dbtp);
    }
    const avg = cnt > 0 ? sum / cnt : 0;
    const avgLufs = lufsList.reduce((a, b) => a + b, 0) / lufsList.length;
    const maxTp = Math.max(...tpList);
    return { eng, perGenre, avg, cnt, picks, avgLufs, maxTp };
  });

  rows.sort((a, b) => (b.picks - a.picks) || (b.avg - a.avg));

  const genreCount = round.genres.length;
  const thead = $('scoreHead');
  if (thead) {
    const genreCols = round.genres.map((g) => `<th>${g.shortTitle || g.title.split(' ')[0]}</th>`).join('');
    thead.innerHTML = `
      <tr>
        <th>엔진</th>
        <th>GitHub</th>
        <th>라이선스</th>
        <th>합성 구조</th>
        ${genreCols}
        <th>평균 별점</th>
        <th>최고 픽</th>
        <th>원본 LUFS / dBTP</th>
      </tr>
    `;
  }

  const totalPicks = rows.reduce((a, r) => a + r.picks, 0);
  if (totalPicks > 0) {
    const top = rows[0];
    $('revealSummary').textContent = `${round.label} · 투표 1위: ${top.eng.name} (최고 픽 ${top.picks}/${genreCount}, 평균 ${top.cnt ? top.avg.toFixed(1) + '★' : '별점 없음'})`;
  } else {
    $('revealSummary').textContent = `${round.label} · 아직 블라인드 투표가 없습니다. 각 장르의 A/B/C/D를 듣고 별점과 최고 픽을 찍어보세요.`;
  }

  for (const r of rows) {
    const tr = document.createElement('tr');
    if (r.eng.id === 'acid309' || r.eng.id === 'acid309_v4') tr.className = 'is-acid309';

    const fmtCell = (gid) => {
      const x = r.perGenre[gid];
      const starTxt = x.rating ? `${x.rating}★` : '—';
      const pickTxt = x.isPick ? ' 🏆' : '';
      return `<span class="mono">${x.slot}</span> · ${starTxt}${pickTxt}`;
    };

    const gh = r.eng.repoUrl
      ? `<a href="${r.eng.repoUrl}" target="_blank" rel="noopener noreferrer">${Number(r.eng.stars).toLocaleString()}★ / ${Number(r.eng.forks).toLocaleString()} 포크</a>`
      : `<span class="mono">자체 제작</span>`;

    const genreCells = round.genres.map((g) => `<td>${fmtCell(g.id)}</td>`).join('');

    tr.innerHTML = `
      <td><strong>${r.eng.name}</strong></td>
      <td class="mono">${gh}</td>
      <td>${licenseBadgeHtml(r.eng.license)}</td>
      <td>${r.eng.summary}</td>
      ${genreCells}
      <td class="mono">${r.cnt ? r.avg.toFixed(2) + '★' : '—'}</td>
      <td class="mono">${r.picks} / ${genreCount}</td>
      <td class="mono">${r.avgLufs.toFixed(1)} LUFS / ${r.maxTp.toFixed(1)} dBTP</td>
    `;
    tbody.appendChild(tr);
  }
}

async function switchRound(nextRoundId) {
  if (nextRoundId === state.roundId) return;
  const wasPlaying = state.playing;
  stopPlayback(true);
  state.roundId = nextRoundId;
  state.genreIdx = 0;
  state.activeSlot = 'A';
  const g = currentGenre();
  $('genreTitle').textContent = g.title;
  $('genreSpec').textContent = `${g.bpm} BPM · ${g.key} · ${g.structure}`;
  renderRoundSwitcher();
  renderGenreTabs();
  renderSlots();
  renderRevealTable();
  await loadGenreBuffers(g);
  if (wasPlaying) startPlayback(0);
}

async function switchGenre(idx) {
  if (idx === state.genreIdx && state.manifest) return;
  const wasPlaying = state.playing;
  stopPlayback(true);
  state.genreIdx = idx;
  state.activeSlot = 'A';
  const g = currentGenre();
  $('genreTitle').textContent = g.title;
  $('genreSpec').textContent = `${g.bpm} BPM · ${g.key} · ${g.structure}`;
  renderGenreTabs();
  renderSlots();
  await loadGenreBuffers(g);
  if (wasPlaying) startPlayback(0);
}

// Live Oscilloscope + Spectrum + VU animation loop
const timeData = new Uint8Array(512);
const freqData = new Uint8Array(256);
const vuDataL = new Float32Array(256);
const vuDataR = new Float32Array(256);

function drawFrame() {
  requestAnimationFrame(drawFrame);

  if (state.playing && state.audioCtx && state.nodes) {
    const raw = state.audioCtx.currentTime - state.startedCtxTime;
    const pos = state.loop ? (raw % state.durationSec) : Math.min(state.durationSec, raw);
    updateSeekUI(pos);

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
  ctx2d.fillStyle = 'rgba(56, 189, 248, 0.22)';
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

function wireEvents() {
  $('btnPlay').onclick = () => {
    if (state.playing) pausePlayback();
    else startPlayback(state.offsetSec);
  };
  $('btnStop').onclick = () => stopPlayback(true);
  $('btnLoop').onclick = () => {
    state.loop = !state.loop;
    if (state.nodes) {
      for (const src of Object.values(state.nodes.sources)) src.loop = state.loop;
    }
    updateTransportUI();
  };
  $('btnNorm').onclick = () => {
    state.normalize = !state.normalize;
    applySlotGains(false);
    updateTransportUI();
  };
  $('btnReveal').onclick = () => {
    state.revealedByRound[state.roundId] = !isRevealed();
    renderSlots();
    renderRevealTable();
  };
  $('btnResetVotes').onclick = () => {
    state.votesByRound[state.roundId] = emptyVotes();
    saveVotes();
    renderGenreTabs();
    renderSlots();
    if (isRevealed()) renderRevealTable();
  };

  $('seekBar').addEventListener('pointerdown', (e) => {
    const rect = $('seekBar').getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSec = frac * state.durationSec;
    state.offsetSec = targetSec;
    updateSeekUI(targetSec);
    if (state.playing) startPlayback(targetSec);
  });

  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!$('btnPlay').disabled) $('btnPlay').click();
    } else if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(e.code)) {
      const idx = Number(e.code.slice(-1)) - 1;
      const letters = ['A', 'B', 'C', 'D'];
      selectSlot(letters[idx], true);
    }
  });
}

async function init() {
  wireEvents();
  try {
    const cfgResp = await fetch('/v4-static-config.json', { cache: 'no-store' });
    if (cfgResp.ok) {
      const cfg = await cfgResp.json();
      if (cfg?.staticMode) {
        document.querySelectorAll('[data-node-only]').forEach((el) => { el.hidden = true; });
      }
    }
  } catch {}
  const resp = await fetch('/ab-test/manifest.json', { cache: 'no-store' });
  state.manifest = await resp.json();

  const rounds = getRounds();
  const params = new URLSearchParams(window.location.search);
  const reqRound = params.get('round');
  if (reqRound && rounds.some((r) => r.id === reqRound)) {
    state.roundId = reqRound;
  } else if (state.manifest.defaultRoundId && rounds.some((r) => r.id === state.manifest.defaultRoundId)) {
    state.roundId = state.manifest.defaultRoundId;
  } else {
    state.roundId = rounds[rounds.length - 1].id;
  }

  const g = currentGenre();
  $('genreTitle').textContent = g.title;
  $('genreSpec').textContent = `${g.bpm} BPM · ${g.key} · ${g.structure}`;
  updateTransportUI();
  renderRoundSwitcher();
  renderGenreTabs();
  renderSlots();
  renderRevealTable();
  drawFrame();
  await loadGenreBuffers(g);
}

init().catch((err) => {
  $('loadStatus').textContent = `로딩 오류: ${err.message}`;
});

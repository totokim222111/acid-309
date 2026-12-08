const unit = (defaultValue) => ({ min: 0, max: 1, default: defaultValue });
const number = (min, max, defaultValue) => ({ min, max, default: defaultValue });
const oneOf = (values) => ({ values, default: values[0] });

export const DRUMS = {
  bd: { note: 36, device: 'OpenDrumKick', params: { tune: 54, pitch: 26, sweep: .04, decay: .42, punch: .7, click: .48, drive: 9, volume: 1 } },
  sd: { note: 38, device: 'OpenDrumSnare', params: { tune: 206, decay: .21, wireDecay: .24, drive: 6, volume: -2 } },
  cp: { note: 39, device: 'OpenDrumClap', params: { hands: 4, gap: .011, decay: .14, snap: .78, room: -14, roomDecay: .35, volume: -2 } },
  ch: { note: 42, device: 'OpenDrumHat', choke: true, params: { tune: 1.05, color: 7200, decay: .055, ring: .32, volume: -6 } },
  oh: { note: 46, device: 'OpenDrumHat', choke: true, params: { tune: 1.05, color: 7600, decay: .31, ring: .45, volume: -4 } },
  cr: { note: 49, device: 'OpenDrumCymbal', params: { tune: 1, tone: .65, decay: 1.8, volume: -8 } },
  rd: { note: 51, device: 'OpenDrumCymbal', params: { tune: 1.4, tone: .72, decay: .78, volume: -9 } },
  tm: { note: 45, device: 'OpenDrumTom', params: { tune: 132, decay: .27, volume: -5 } },
  rm: { note: 37, device: 'OpenDrumRim', params: { decay: .09, volume: -6 } },
  sh: { note: 70, device: 'OpenDrumShaker', params: { decay: .1, volume: -9 } },
  bl: { note: 56, device: 'OpenDrumBell', params: { decay: .18, volume: -8 } },
  pc: { note: 75, device: 'OpenDrumPerc', params: { decay: .12, volume: -7 } },
};

export const DRUM_KITS = {
  '909': {},
  '808': { bd: { tune: 49, pitch: 15, decay: .68, click: .24, drive: 3 }, sd: { wireDecay: .16 }, ch: { color: 5800, ring: .48 } },
  bigbeat: { bd: { tune: 52, decay: .48, drive: 14, rumble: .25 }, sd: { tune: 195, decay: .24, wireDecay: .28, drive: 10, volume: 0 }, cr: { decay: 2.2 } },
  techno: { bd: { tune: 52, decay: .5, drive: 12, rumble: .25, duck: .75 }, oh: { decay: .38 }, rd: { volume: -7 } },
  trance: { bd: { tune: 57, decay: .35, click: .56, drive: 7 }, oh: { color: 8200, decay: .24 }, sh: { volume: -8 } },
  lofi: { bd: { tune: 58, pitch: 17, decay: .23, punch: .43, click: .2, drive: 3, volume: -2 }, sd: { tune: 165, decay: .15, drive: 3, volume: -8 }, ch: { color: 4700, volume: -13 }, sh: { volume: -14 } },
};

export const OPENDAW_INSTRUMENTS = {
  drumkit: { device: 'Playfield', role: '전자 드럼', params: { kitStyle: oneOf(Object.keys(DRUM_KITS)) } },
  acid303: { device: 'Cubed', role: '모노 애시드 베이스/리드', params: {
    waveform: oneOf(['saw', 'square']), cutoff: unit(.35), resonance: unit(.7),
    envMod: unit(.78), decay: unit(.45), accent: unit(.86), drive: unit(0),
  } },
  supersaw: { device: 'Vaporisateur', role: '스테레오 유니즌', params: {
    role: oneOf(['pad', 'lead', 'stab', 'bass', 'pluck']), unison: { values: [1, 3, 5], default: 5 },
    detune: number(1, 1200, 26), cutoff: unit(.55), resonance: unit(.15),
    attack: number(.001, 5, .07), decay: number(.001, 5, .28), sustain: unit(.48),
    release: number(.001, 5, .42), glide: unit(0),
  } },
  fm: { device: 'Tubular', role: '6오퍼레이터 FM', params: {
    preset: oneOf(['epiano', 'bell', 'bass', 'metallic', 'organ']), brightness: unit(.6), decay: unit(.5),
  } },
  phase: { device: 'Neon', role: 'CZ 위상 왜곡', params: {
    preset: oneOf(['synthBass', 'glassLead', 'brassPad', 'pluck']), brightness: unit(.55),
  } },
  guitar: { device: 'Guitar', role: '물리 모델 기타', params: { damping: unit(.34), brightness: unit(.55) } },
  korpus: { device: 'Korpus', role: '물리 모델 공명 악기', params: { preset: oneOf(['marimba', 'kalimba', 'steel', 'pluck']) } },
};

const sf2Groups = [
  ['기타', [40, 88], '보이싱을 벌리고 짧은 스트럼을 사용', [
    ['nylon_guitar', 24, '나일론 기타'], ['steel_guitar', 25, '스틸 기타'], ['clean_guitar', 27, '클린 일렉 기타'],
    ['muted_guitar', 28, '뮤트 기타'], ['overdrive_guitar', 29, '오버드라이브 기타'], ['dist_guitar', 30, '디스토션 기타'],
  ]],
  ['건반', [33, 96], '멜로디와 반주에 서로 다른 음역 사용', [
    ['grand_piano', 0, '그랜드 피아노'], ['bright_piano', 1, '브라이트 피아노'], ['rhodes', 4, '로즈'],
    ['dx_epiano', 5, 'DX 일렉 피아노'], ['harpsichord', 6, '하프시코드'], ['clavinet', 7, '클라비넷'],
    ['hammond_organ', 16, '해먼드 오르간'], ['church_organ', 19, '파이프 오르간'],
  ]],
  ['현악과 보컬', [43, 88], '느린 어택에는 긴 음가를 사용하고 저역은 비워 두기', [
    ['strings', 48, '스트링'], ['slow_strings', 49, '슬로 스트링'], ['synth_strings', 50, '신스 스트링'],
    ['concert_choir', 52, '콘서트 합창'], ['voice_oohs', 53, '우 보컬'], ['synth_voice', 54, '신스 보이스'],
    ['orch_hit', 55, '오케스트라 히트'], ['pizzicato', 45, '피치카토'], ['harp', 46, '하프'],
  ]],
  ['금관과 목관', [48, 86], '프레이즈 사이에 숨 쉴 여백 두기', [
    ['trumpet', 56, '트럼펫'], ['brass_section', 61, '브라스 섹션'], ['synth_brass', 62, '신스 브라스'],
    ['soprano_sax', 64, '소프라노 색소폰'], ['alto_sax', 65, '알토 색소폰'], ['tenor_sax', 66, '테너 색소폰'],
    ['flute', 73, '플루트'], ['pan_flute', 75, '팬 플루트'],
  ]],
  ['베이스와 신스', [28, 84], '베이스는 저역에서 하나만 중심을 잡고 패드는 옥타브 위에 배치', [
    ['acoustic_bass', 32, '어쿠스틱 베이스'], ['finger_bass', 33, '핑거 베이스'], ['pick_bass', 34, '피크 베이스'],
    ['slap_bass', 36, '슬랩 베이스'], ['acid_bass_sf2', 38, '애시드 베이스', 8],
    ['techno_bass_sf2', 38, '테크노 베이스', 11], ['saw_lead_sf2', 81, '쏘 리드'], ['warm_pad_sf2', 89, '웜 패드'],
    ['crystal_pluck', 98, '크리스탈 플럭'], ['atmosphere_pad', 99, '앰비언트 패드'],
  ]],
  ['드럼', [35, 81], '드럼 레인 또는 GM 타악기 MIDI 번호 사용', [
    ['sf2_drums_standard', 0, '표준 킷'], ['sf2_drums_power', 16, '파워 킷'], ['sf2_drums_electronic', 24, '일렉트로닉 킷'],
    ['sf2_drums_808_909', 25, '808/909 킷'], ['sf2_drums_jazz', 32, '재즈 킷'], ['sf2_drums_brush', 40, '브러시 킷'],
    ['sf2_drums_orchestra', 48, '오케스트라 킷'],
  ]],
];

export const SF2_PRESETS = Object.fromEntries(sf2Groups.flatMap(([category, range, tips, entries]) =>
  entries.map(([key, program, koName, bank = 0]) =>
    [key, { bank, program, ...(category === '드럼' && { drum: true }), category, koName, range, tips }])));

export const TRACK_PARAMS = {
  volume: number(-24, 6, -8), pan: number(-1, 1, 0), reverbSend: unit(0), delaySend: unit(0),
  chorusSend: unit(0), drive: unit(0), sidechain: unit(0), filterCutoff: unit(1), filterResonance: unit(0),
};
export const REVERB_PARAMS = { decay: unit(.62), damping: unit(.36), gain: number(-24, 0, -5) };
export const DELAY_PARAMS = { beats: { values: [.25, .5, .75, 1, 1.5, 2], default: .75 }, feedback: unit(.36), gain: number(-24, 0, -7) };
export const MASTER_PARAMS = { opendawGain: number(-24, 12, 0), sf2Gain: number(-24, 12, 0), gain: number(-24, 12, 0) };
export const AUTOMATION_PARAMS = {
  cutoff: TRACK_PARAMS.filterCutoff, resonance: TRACK_PARAMS.filterResonance, volume: TRACK_PARAMS.volume,
  reverbSend: TRACK_PARAMS.reverbSend, delaySend: TRACK_PARAMS.delaySend, drive: TRACK_PARAMS.drive,
};

export const PITCH_CLASSES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10], harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  majorPentatonic: [0, 2, 4, 7, 9], minorPentatonic: [0, 3, 5, 7, 10],
  chromatic: Array.from({ length: 12 }, (_, i) => i),
};

export function sf2Patch(track) {
  return track.preset === 'custom'
    ? { bank: track.bank, program: track.program, drum: track.isDrum }
    : SF2_PRESETS[track.preset];
}

export const isDrumTrack = (track) => track.engine === 'opendaw'
  ? track.instrument === 'drumkit'
  : Boolean(sf2Patch(track)?.drum);

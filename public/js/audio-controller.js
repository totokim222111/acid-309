import { validateAndNormalizeSong } from '/schema/song-schema.js';

export class Acid309AudioController extends EventTarget {
  constructor({ baseUrl = '', workletUrl = '/worklet/acid309-processor.js', contextOptions = {} } = {}) {
    super();
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.workletUrl = workletUrl;
    this.contextOptions = contextOptions;
    this.context = null;
    this.node = null;
    this.initializing = null;
    this.pending = [];
    this.events = null;
    this.closed = false;
  }

  init() {
    if (this.closed) return Promise.reject(new Error('The audio controller is closed.'));
    if (this.node) return Promise.resolve(this.node);
    if (this.initializing) return this.initializing;
    if (!globalThis.AudioContext) return Promise.reject(new Error('Web Audio is unavailable.'));
    try {
      this.context = new AudioContext(this.contextOptions);
    } catch (error) {
      return Promise.reject(error);
    }
    const context = this.context;
    this.initializing = this.createNode(context).catch(async (error) => {
      this.node = null;
      if (this.context === context) this.context = null;
      if (context.state !== 'closed') await context.close();
      throw error;
    }).finally(() => { this.initializing = null; });
    return this.initializing;
  }

  async createNode(context) {
    if (!context.audioWorklet) throw new Error('AudioWorklet requires a secure context or localhost.');
    await context.audioWorklet.addModule(this.workletUrl);
    if (this.closed) throw new Error('The audio controller is closed.');
    const node = new AudioWorkletNode(context, 'acid309-processor', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
    });
    node.port.onmessage = ({ data }) => {
      this.dispatchEvent(new CustomEvent(data.type, { detail: data }));
      if (data.type === 'telemetry') {
        for (const type of ['position', 'peakDb', 'oscilloscope']) {
          this.dispatchEvent(new CustomEvent(type, { detail: data[type] }));
        }
      }
    };
    node.onprocessorerror = () => this.dispatchEvent(new CustomEvent('error', { detail: { message: 'AudioWorklet processing failed.' } }));
    node.connect(context.destination);
    this.node = node;
    for (const message of this.pending.splice(0)) node.port.postMessage(message);
    return node;
  }

  command(type, fields = {}) {
    if (this.closed) throw new Error('The audio controller is closed.');
    const message = { type, ...fields };
    if (this.node) this.node.port.postMessage(message);
    else this.pending.push(message);
  }

  loadSong(input) {
    const validation = validateAndNormalizeSong(input);
    if (!validation.valid) throw Object.assign(new TypeError('Song validation failed.'), { validation });
    this.command('loadSong', { song: validation.song });
    return validation;
  }

  async play() {
    this.command('play');
    const initializing = this.init();
    // Resume on the user-gesture stack, even while addModule is pending.
    const resuming = this.context?.resume();
    await Promise.all([initializing, resuming]);
  }

  stop() { this.command('stop'); }
  setBpm(bpm) { this.command('setBpm', { bpm }); }
  setSwing(swing) { this.command('setSwing', { swing }); }
  setParam(path, value) { this.command('setParam', { path, value }); }
  // Pattern edits use zero-based step indices. Transport bars are one-based.
  setStep(patternId, stepIndex, step) { this.command('setStep', { patternId, stepIndex, step }); }
  setPadStep(patternId, stepIndex, step) { this.command('setPadStep', { patternId, stepIndex, step }); }
  setPadMute(mute, sectionIndex) { this.command('setPadMute', { mute, sectionIndex }); }
  setChannelMute(channel, mute) { this.command('setChannelMute', { channel, mute }); }
  setDrumStep(patternId, voice, stepIndex, velocity) { this.command('setDrumStep', { patternId, voice, stepIndex, velocity }); }
  // Omit the zero-based section index to mute the voice across the song.
  setDrumMute(voice, mute, sectionIndex) { this.command('setDrumMute', { voice, mute, sectionIndex }); }
  jumpToBar(bar) { this.command('jumpToBar', { bar }); }
  setPlayMode(mode, patterns) { this.command('setPlayMode', { mode, patterns }); }
  setLoopPattern(lane, patternId) { this.command('setLoopPattern', { lane, patternId }); }

  async request(path, { body, signal } = {}) {
    const response = await fetch(this.baseUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw Object.assign(new Error(payload.error ?? payload.errors?.[0]?.message ?? `HTTP ${response.status}`), { status: response.status, payload });
    }
    return response;
  }

  async getStudioSong(options) {
    return (await this.request('/api/song', options)).json();
  }

  async setStudioSong(song, { signal, ...options } = {}) {
    return (await this.request('/api/song', { body: { ...options, song }, signal })).json();
  }

  subscribeToStudio({ autoLoad = true, includeCurrent = true, onUpdate } = {}) {
    if (this.closed) throw new Error('The audio controller is closed.');
    this.events?.close();
    const source = new EventSource(`${this.baseUrl}/api/events${includeCurrent ? '?current=1' : ''}`);
    this.events = source;
    source.addEventListener('song-updated', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (autoLoad) this.loadSong(payload.song);
        this.dispatchEvent(new CustomEvent('song-updated', { detail: payload }));
        onUpdate?.(payload);
      } catch (error) {
        this.dispatchEvent(new CustomEvent('error', { detail: error }));
      }
    });
    source.onerror = () => this.dispatchEvent(new CustomEvent('sync-error', { detail: { readyState: source.readyState } }));
    return () => {
      source.close();
      if (this.events === source) this.events = null;
    };
  }

  async renderDownload(format, { signal, ...body } = {}) {
    if (format !== 'wav' && format !== 'midi') throw new RangeError('Expected wav or midi.');
    const response = await this.request(`/api/render/${format}?download=1`, { body, signal });
    const disposition = response.headers.get('Content-Disposition');
    const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const filename = encoded ? decodeURIComponent(encoded) : `acid309.${format === 'midi' ? 'mid' : 'wav'}`;
    return { blob: await response.blob(), filename };
  }

  downloadWav(options) { return this.renderDownload('wav', options); }
  downloadMidi(options) { return this.renderDownload('midi', options); }

  async close() {
    this.closed = true;
    this.pending.length = 0;
    this.events?.close();
    this.events = null;
    this.node?.port.close();
    this.node?.disconnect();
    this.node = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') await context.close();
  }
}

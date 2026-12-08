import { Acid309SongEngine } from '/dsp/song-engine.js';
import { validateAndNormalizeSong } from '/schema/song-schema.js';

export class Acid309Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new Acid309SongEngine(sampleRate);
    this.playing = false;
    this.gain = 0;
    this.ramp = 1 / Math.max(1, Math.round(sampleRate * 0.006));
    this.telemetryFrames = 0;
    this.port.onmessage = ({ data }) => this.receive(data);
  }

  receive(message) {
    const { type } = message ?? {};
    let accepted;
    try {
      switch (type) {
        case 'loadSong': {
          const validation = validateAndNormalizeSong(message.song);
          if (!validation.valid) return this.port.postMessage({ type: 'error', command: type, errors: validation.errors });
          this.engine.loadSong(validation.song);
          this.gain = 0;
          accepted = true;
          break;
        }
        case 'play':
          accepted = Boolean(this.engine.song);
          this.playing = accepted;
          break;
        case 'stop':
          this.playing = false;
          if (this.gain === 0) this.engine.jumpToBar(1);
          accepted = true;
          break;
        case 'setBpm': accepted = this.engine.setBpm(message.bpm); break;
        case 'setSwing': accepted = this.engine.setSwing(message.swing); break;
        case 'setParam': accepted = this.engine.setParam(message.path, message.value); break;
        case 'setStep': accepted = this.engine.setStep(message.patternId, message.stepIndex, message.step); break;
        case 'setPadStep': accepted = this.engine.setPadStep(message.patternId, message.stepIndex, message.step); break;
        case 'setPadMute': accepted = this.engine.setPadMute(message.mute, message.sectionIndex); break;
        case 'setChannelMute': accepted = this.engine.setChannelMute(message.channel, message.mute); break;
        case 'setDrumStep': accepted = this.engine.setDrumStep(message.patternId, message.voice, message.stepIndex, message.velocity); break;
        case 'setDrumMute': accepted = this.engine.setDrumMute(message.voice, message.mute, message.sectionIndex); break;
        case 'jumpToBar':
          accepted = this.engine.jumpToBar(message.bar);
          if (accepted) this.gain = 0;
          break;
        case 'setPlayMode':
          accepted = this.engine.setPlayMode(message.mode, message.patterns);
          break;
        case 'setLoopPattern':
          accepted = this.engine.setLoopPattern(message.lane, message.patternId);
          break;
      }
    } catch (error) {
      return this.port.postMessage({ type: 'error', command: type, message: error.message });
    }
    if (!accepted) return this.port.postMessage({ type: 'error', command: type, message: 'Invalid worklet command or argument' });
    if (['loadSong', 'play', 'stop', 'jumpToBar'].includes(type)) {
      this.port.postMessage({ type: 'status', command: type, playing: this.playing });
      this.publishTelemetry();
    }
  }

  publishTelemetry() {
    const { peakL, peakR, peakDb, oscilloscopeBuffer, live, ...position } = this.engine.getTelemetry();
    this.port.postMessage({
      type: 'telemetry', playing: this.playing, position, live, peakL, peakR, peakDb, oscilloscope: oscilloscopeBuffer,
    }, [oscilloscopeBuffer.buffer]);
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0] ?? [];
    if (!left) return true;
    if (this.playing || this.gain > 0) {
      this.engine.renderBlock(left, right);
      if (!this.playing || this.gain < 1) {
        for (let i = 0; i < left.length; i++) {
          this.gain = this.playing ? Math.min(1, this.gain + this.ramp) : Math.max(0, this.gain - this.ramp);
          left[i] *= this.gain;
          if (right) right[i] *= this.gain;
        }
        if (!this.playing && this.gain === 0) {
          this.engine.jumpToBar(1);
          this.publishTelemetry();
        }
      }
    } else {
      left.fill(0);
      right?.fill(0);
    }
    this.telemetryFrames += left.length;
    if (this.telemetryFrames >= sampleRate / 24) {
      this.telemetryFrames -= Math.floor(sampleRate / 24);
      this.publishTelemetry();
    }
    return true;
  }
}

registerProcessor('acid309-processor', Acid309Processor);

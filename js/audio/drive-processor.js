import {DriveSynth} from './drive-dsp.js';

class DriveProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.synth = new DriveSynth(sampleRate);
    this.alive = true;
    this.port.onmessage = ({data}) => {
      if (data === null) this.alive = false;
      else this.synth.setState(data);
    };
  }
  process(_inputs, outputs) {
    if (!this.alive) return false;
    const channels = outputs[0];
    if (channels?.[0]) this.synth.render(channels[0], channels[1]);
    return true;
  }
}
registerProcessor('nightdrive-v10', DriveProcessor);

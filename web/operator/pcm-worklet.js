// AudioWorklet: mono mix -> 16 kHz (box-filter average) -> Int16 frames of ~100 ms posted to the main thread.
// `sampleRate` is the AudioContext rate (a worklet global). The node has no output, so nothing is played back.
const TARGET_RATE = 16000;
const FRAME = 1600;

class PcmDownsampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.phase = 0;
    this.acc = 0;
    this.count = 0;
    this.out = new Int16Array(FRAME);
    this.n = 0;
  }

  process(inputs) {
    const chans = inputs[0];
    if (!chans || chans.length === 0) return true;
    const len = chans[0].length;
    for (let i = 0; i < len; i++) {
      let m = 0;
      for (let c = 0; c < chans.length; c++) m += chans[c][i];
      this.acc += m / chans.length;
      this.count++;
      this.phase += TARGET_RATE;
      if (this.phase >= sampleRate) {
        this.phase -= sampleRate;
        const v = Math.max(-1, Math.min(1, this.acc / this.count));
        this.out[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        this.acc = 0;
        this.count = 0;
        if (this.n === FRAME) {
          this.port.postMessage(this.out.buffer, [this.out.buffer]);
          this.out = new Int16Array(FRAME);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('pcm-downsampler', PcmDownsampler);

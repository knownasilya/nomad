// The AI Sidebar's dictation recorder (app/fg/shell-window/dictation.ts): an AudioWorklet that turns
// the microphone into 16 kHz mono and posts it to the page in 100 ms pieces (1600 samples).
// Served as nomad://shell-window/dictation-capture.js (bg/protocols/nomad.ts). The context is made
// at 16 kHz where it can be; otherwise this averages each 16 kHz sample's share of the input.
class DictationCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.pos = 0;
    this.acc = 0;
    this.n = 0;
    this.out = new Float32Array(1600);
    this.len = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const ch = input && input[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      this.n++;
      this.pos += 1;
      if (this.pos >= this.step) {
        this.pos -= this.step;
        this.out[this.len++] = this.acc / this.n;
        this.acc = 0;
        this.n = 0;
        if (this.len === this.out.length) {
          this.port.postMessage(this.out, [this.out.buffer]);
          this.out = new Float32Array(1600);
          this.len = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('dictation-capture', DictationCapture);

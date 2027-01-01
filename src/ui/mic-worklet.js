// Hands the microphone over in 32 ms blocks, the size the speech detector wants.
class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(512);
    this.n = 0;
  }
  process(inputs) {
    const x = inputs[0][0];
    if (x) {
      for (let i = 0; i < x.length; i++) {
        this.buf[this.n++] = x[i];
        if (this.n === 512) {
          this.port.postMessage(this.buf.slice());
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('mic', Mic);

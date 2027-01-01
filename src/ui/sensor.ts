import { changed, fitFrame, GRID_H, GRID_W, toGrid } from '../shared/frame';
import type { Frame } from '../shared/types';
import { $, cod } from './cod';

/** Hidden window. Holds the screen stream, the microphone and the speaker. Nothing here is ever saved. */
const video = $<HTMLVideoElement>('#v');
let screenStream: MediaStream | null = null;
let micStream: MediaStream | null = null;
let voicePort: MessagePort | null = null;
const state = { screen: false, mic: false, why: '' };
const report = (p: Partial<typeof state>) => cod.send('sensor-state', Object.assign(state, p));

// ---- screen

const small = document.createElement('canvas');
small.width = GRID_W;
small.height = GRID_H;
const sctx = small.getContext('2d', { willReadFrequently: true })!;
let base: Uint8Array | null = null;
let prev: Uint8Array | null = null;
let mask = { x: 0, y: 0, w: 0, h: 0 };

/** Takes the display's real size in pixels. */
async function startScreen(size: { w: number; h: number }): Promise<void> {
  if (screenStream?.active) return;
  try {
    // Ask for exactly the display's own size. Any other shape gets squeezed to fit, and then every click lands off target.
    screenStream = await navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: size.w }, height: { ideal: size.h }, frameRate: { ideal: 8, max: 10 } }, audio: false });
    video.srcObject = screenStream;
    await video.play();
    const off = Math.abs((video.videoWidth / video.videoHeight) * (size.h / size.w) - 1);
    if (off > 0.01) throw new Error(`the picture came back ${video.videoWidth} by ${video.videoHeight}, but the display is ${size.w} by ${size.h}`);
    base = prev = null;
    screenStream.getVideoTracks()[0]!.addEventListener('ended', () => report({ screen: false, why: 'Screen sharing was turned off.' }));
    report({ screen: true, why: '' });
  } catch (e) {
    report({ screen: false, why: `I can't see the screen (${e instanceof Error ? e.message : e}). Check the screen recording permission.` });
  }
}
function stopScreen(): void {
  for (const t of screenStream?.getTracks() ?? []) t.stop();
  screenStream = null;
  video.srcObject = null;
  for (const name of [...sent.keys()]) clearPane(name);
  report({ screen: false, why: 'Paused.' });
}
Object.assign(window, { startScreen, stopScreen });

setInterval(() => {
  if (!screenStream?.active || !video.videoWidth) return;
  sctx.drawImage(video, 0, 0, GRID_W, GRID_H);
  // Our own strip moves while we talk. That is not news.
  sctx.fillRect(Math.floor(mask.x * GRID_W), Math.floor(mask.y * GRID_H), Math.ceil(mask.w * GRID_W) + 1, Math.ceil(mask.h * GRID_H) + 1);
  const g = toGrid(sctx.getImageData(0, 0, GRID_W, GRID_H).data);
  cod.send('tick', { change: changed(base, g), moving: changed(prev, g) > 0.0012 });
  backdrops();
  prev = g;
}, 250);

cod.on('baseline', () => (base = prev));
interface Pane { name: string; x: number; y: number; w: number; h: number }
let panes: Pane[] = [];
const sent = new Map<string, string>();
const tiny = document.createElement('canvas');
const tctx = tiny.getContext('2d', { willReadFrequently: true })!;
cod.on<{ mask: typeof mask; panes: Pane[] }>('display', (d) => {
  mask = d.mask;
  for (const name of sent.keys()) if (!d.panes.some((p) => p.name === name)) clearPane(name);
  panes = d.panes;
});
/**
 * How bright the brightest part behind the window is, 0 to 1. The glass darkens to match, so white
 * text stays readable when half the window sits over a white page.
 */
function brightest(px: Uint8ClampedArray, w: number, h: number): number {
  const cols = 4;
  const rows = 2;
  const sum = new Float64Array(cols * rows);
  const n = new Float64Array(cols * rows);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = Math.min(rows - 1, Math.floor((y * rows) / h)) * cols + Math.min(cols - 1, Math.floor((x * cols) / w));
      sum[c] += px[i]! * 0.3 + px[i + 1]! * 0.59 + px[i + 2]! * 0.11;
      n[c]++;
    }
  let top = 0;
  for (let c = 0; c < sum.length; c++) if (n[c]) top = Math.max(top, sum[c]! / n[c]! / 255);
  return top;
}
function clearPane(name: string): void {
  if (sent.delete(name)) cod.send('backdrop', { name, url: '', light: 0 });
}
/** A small copy of what is behind each glass window. Our own windows are left out of the capture by the system, so this is the desktop only. */
function backdrops(): void {
  const W = video.videoWidth;
  const H = video.videoHeight;
  for (const p of panes) {
    tiny.width = Math.max(8, Math.round((p.w * W) / 10));
    tiny.height = Math.max(8, Math.round((p.h * H) / 10));
    tctx.drawImage(video, p.x * W, p.y * H, p.w * W, p.h * H, 0, 0, tiny.width, tiny.height);
    const url = tiny.toDataURL('image/jpeg', 0.7);
    if (sent.get(p.name) === url) continue;
    sent.set(p.name, url);
    const px = tctx.getImageData(0, 0, tiny.width, tiny.height).data;
    cod.send('backdrop', { name: p.name, url, light: brightest(px, tiny.width, tiny.height) });
  }
}

cod.on<{ id: number; region?: [number, number, number, number]; ring: boolean }>('grab', async ({ id, region, ring }) => {
  const W = video.videoWidth;
  const H = video.videoHeight;
  if (!W || !screenStream?.active) return cod.reply(id, null);
  const full = fitFrame(W, H);
  let src = [0, 0, W, H] as [number, number, number, number];
  let fit = full;
  if (region) {
    const k = W / full.w;
    const [l, t, r, b] = region;
    const x = Math.min(l, r) * k;
    const y = Math.min(t, b) * (H / full.h);
    const w = Math.max(8, Math.abs(r - l) * k);
    const h = Math.max(8, Math.abs(b - t) * (H / full.h));
    src = [x, y, w, h];
    fit = ring ? { w: 336, h: Math.round((336 * h) / w) } : fitFrame(w * 3, h * 3);
  }
  const c = new OffscreenCanvas(fit.w, fit.h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(video, ...src, 0, 0, fit.w, fit.h);
  if (ring) {
    for (const [color, width] of [['#000', 5], ['#ff3b30', 2.5]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(fit.w / 2, fit.h / 2, 13, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: 0.82 })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  cod.reply(id, { data: btoa(bin), mime: 'image/webp', w: fit.w, h: fit.h } satisfies Frame);
});

// ---- microphone

let micCtx: AudioContext | null = null;
let micWanted = false;
let micLevel = 0;

async function setMic(on: boolean): Promise<void> {
  micWanted = on;
  if (!on) {
    // Stopping the track, not just muting it, turns the system's microphone light off.
    for (const t of micStream?.getTracks() ?? []) t.stop();
    micStream = null;
    void micCtx?.close();
    micCtx = null;
    micLevel = 0;
    return report({ mic: false });
  }
  if (micStream) return;
  try {
    // On Linux the noise filter swallowed a short "stop" said over the app's own voice, so it stays off there.
    // On a real Mac or Windows microphone it is what keeps a fan or a keyboard from counting as speech.
    const filter = !navigator.userAgent.includes('Linux');
    const s = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: filter, autoGainControl: true } });
    if (!micWanted) return s.getTracks().forEach((t) => t.stop());
    micStream = s;
    micCtx = new AudioContext({ sampleRate: 16_000 });
    await micCtx.audioWorklet.addModule('mic-worklet.js');
    const node = new AudioWorkletNode(micCtx, 'mic', { numberOfOutputs: 0 });
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      let sum = 0;
      for (const v of e.data) sum += v * v;
      micLevel = Math.max(micLevel, Math.sqrt(sum / e.data.length));
      voicePort?.postMessage({ t: 'mic', pcm: e.data });
    };
    micCtx.createMediaStreamSource(s).connect(node);
    report({ mic: true });
  } catch (e) {
    micStream = null;
    report({ mic: false, why: `I can't hear you (${e instanceof Error ? e.message : e}). You can still type.` });
  }
}
cod.on<boolean>('mic', (on) => void setMic(on));

// ---- speaker. Playing through this window is what lets echo cancelling remove our own voice.

const out = new AudioContext();
const gain = out.createGain();
const meter = out.createAnalyser();
meter.fftSize = 512;
gain.connect(meter).connect(out.destination);
const playing = new Set<AudioBufferSourceNode>();
let next = 0;
const wave = new Float32Array(meter.fftSize);

window.addEventListener('message', (e) => {
  if (e.data !== 'voice-port') return;
  voicePort?.close();
  voicePort = e.ports[0] ?? null;
  if (!voicePort) return;
  voicePort.onmessage = (m: MessageEvent<{ t: string; id: number; rate: number; pcm: Float32Array<ArrayBuffer> }>) => {
    if (m.data.t === 'duck') return duck();
    if (m.data.t !== 'pcm') return;
    const { id, rate, pcm } = m.data;
    const b = out.createBuffer(1, pcm.length, rate);
    b.copyToChannel(pcm, 0);
    const src = out.createBufferSource();
    src.buffer = b;
    src.connect(gain);
    const at = Math.max(next, out.currentTime + 0.02);
    src.start(at);
    next = at + b.duration;
    playing.add(src);
    src.onended = () => {
      playing.delete(src);
      cod.send('played', id);
    };
  };
});
/** Goes quiet for a moment when you make a sound, the way a person would, so the next word is easy to hear. */
function duck(): void {
  gain.gain.cancelScheduledValues(out.currentTime);
  gain.gain.setTargetAtTime(0.18, out.currentTime, 0.02);
  gain.gain.setTargetAtTime(1, out.currentTime + 1.4, 0.15);
}

cod.on('hush', () => {
  gain.gain.cancelScheduledValues(out.currentTime);
  gain.gain.setTargetAtTime(0, out.currentTime, 0.012);
  for (const s of playing) s.stop(out.currentTime + 0.06);
  gain.gain.setTargetAtTime(1, out.currentTime + 0.08, 0.005);
  next = 0;
});

let quiet = 0;
setInterval(() => {
  meter.getFloatTimeDomainData(wave);
  let sum = 0;
  for (const v of wave) sum += v * v;
  const voice = playing.size ? Math.sqrt(sum / wave.length) : 0;
  quiet = micLevel < 0.004 && voice < 0.004 ? quiet + 1 : 0;
  if (quiet < 6) cod.send('levels', { mic: micLevel, voice });
  micLevel *= 0.35;
}, 66);

cod.send('sensor-ready');

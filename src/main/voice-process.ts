/**
 * Runs in its own process so speech never freezes the windows.
 * Mic audio in, words out. Words in, voice audio out. All of it on this computer.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { MessagePortMain } from 'electron';

const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
const RATE = 16_000;
const WIN = 512; // 32 ms
/** Seconds of silence that end what you were saying. */
export const PAUSE = 0.45;

export interface VoiceInit {
  t: 'init';
  dir: string;
  ear: 'quick' | 'parakeet' | 'moonshine';
  threads: number;
}
export type ToVoice = VoiceInit | { t: 'say'; id: number; text: string; voice: number; speed: number } | { t: 'hush' } | { t: 'guard'; on: boolean };
export type FromVoice =
  | { t: 'ready'; ear: string; ms: number }
  | { t: 'missing'; what: string }
  | { t: 'speech' }
  | { t: 'stop-word'; text: string }
  | { t: 'partial'; text: string }
  | { t: 'final'; text: string; seconds: number; ms: number }
  | { t: 'spoke'; id: number; seconds: number; ms: number }
  | { t: 'error'; message: string };

const out = (m: FromVoice) => process.parentPort.postMessage(m);
let port: MessagePortMain | null = null;
let vad: any;
let ear: any;
let mouth: any;

function models(dir: string, which: 'quick' | 'parakeet' | 'moonshine') {
  const transducer = (d: string) => ({ transducer: { encoder: join(d, 'encoder.int8.onnx'), decoder: join(d, 'decoder.int8.onnx'), joiner: join(d, 'joiner.int8.onnx') }, tokens: join(d, 'tokens.txt'), modelType: 'nemo_transducer' });
  const m = join(dir, 'sherpa-onnx-moonshine-tiny-en-int8');
  const all = {
    // In our own test of 136 spoken commands this small model matched the large one, in a third of the time.
    quick: { name: 'Parakeet 110M', dir: join(dir, 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8'), cfg: transducer },
    parakeet: { name: 'Parakeet 600M', dir: join(dir, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8'), cfg: transducer },
    moonshine: {
      name: 'Moonshine',
      dir: m,
      cfg: () => ({
        moonshine: { preprocessor: join(m, 'preprocess.onnx'), encoder: join(m, 'encode.int8.onnx'), uncachedDecoder: join(m, 'uncached_decode.int8.onnx'), cachedDecoder: join(m, 'cached_decode.int8.onnx') },
        tokens: join(m, 'tokens.txt'),
      }),
    },
  };
  const pick = [all[which], all.quick, all.parakeet, all.moonshine].find((e) => existsSync(e.dir));
  return pick ? { name: pick.name, cfg: pick.cfg(pick.dir) } : null;
}

function init(c: VoiceInit): void {
  const t = Date.now();
  const sil = join(c.dir, 'silero_vad.onnx');
  const e = models(c.dir, c.ear);
  if (!existsSync(sil) || !e) return out({ t: 'missing', what: 'speech recognition' });
  vad = new sherpa.Vad(
    { sileroVad: { model: sil, threshold: 0.4, minSilenceDuration: PAUSE, minSpeechDuration: 0.15, windowSize: WIN, maxSpeechDuration: 28 }, sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0 },
    60,
  );
  ear = new sherpa.OfflineRecognizer({ featConfig: { sampleRate: RATE, featureDim: 80 }, modelConfig: { ...e.cfg, numThreads: c.threads, provider: 'cpu', debug: 0 } });
  const v = join(c.dir, 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11');
  if (existsSync(v)) {
    mouth = new sherpa.OfflineTts({
      model: {
        supertonic: {
          durationPredictor: join(v, 'duration_predictor.int8.onnx'), textEncoder: join(v, 'text_encoder.int8.onnx'), vectorEstimator: join(v, 'vector_estimator.int8.onnx'),
          vocoder: join(v, 'vocoder.int8.onnx'), ttsJson: join(v, 'tts.json'), unicodeIndexer: join(v, 'unicode_indexer.bin'), voiceStyle: join(v, 'voice.bin'),
        },
        numThreads: c.threads, provider: 'cpu', debug: 0,
      },
      maxNumSentences: 1,
    });
  } else out({ t: 'missing', what: 'the voice' });
  out({ t: 'ready', ear: e.name, ms: Date.now() - t });
}

// ---- ears

let speaking = false;
let live: Float32Array[] = [];
/** The last 40 seconds or so, so the start of a word that came before the detector woke up is not lost. */
let tape: Float32Array[] = [];
let tapeStart = 0;
const LEAD = 11; // 350 ms
let lastPartial = 0;
let decoding = false;

function text(samples: Float32Array): string {
  const s = ear.createStream();
  s.acceptWaveform({ sampleRate: RATE, samples });
  ear.decode(s);
  return String(ear.getResult(s).text ?? '').trim();
}

const join32 = (parts: Float32Array[]) => {
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
};

/**
 * While the app is talking or driving, this listens for "stop" on its own, without waiting for the
 * speech detector, which misses a short word said over another voice.
 */
let guarding = false;
let guardAt = 0;
const STOP = /\b(?:stop|hold on|cancel)\b/i;
/** Things people say while listening. A lone word that is not one of these counts as a stop: when in doubt, stop. */
const LISTENING = /^(?:ok|okay|yeah|yep|yes|yup|uh|um|mm|mhm|hmm|right|sure|cool|nice|huh|oh|wow|thanks|good|great|so|and|the|a|i|you|we|it)$/i;

function guard(): void {
  if (!guarding || decoding || Date.now() - guardAt < 350) return;
  let loud = 0;
  for (const b of tape.slice(-16)) loud = Math.max(loud, Math.sqrt(b.reduce((n, v) => n + v * v, 0) / b.length));
  if (loud < 0.006) return;
  guardAt = Date.now();
  // Echo cancelling needs a moment to lock on after it starts talking, so early odds and ends do not count.
  const settled = Date.now() - voiceAt > 1800;
  if (loud > 0.02 && settled) port?.postMessage({ t: 'duck' });
  decoding = true;
  const s = ear.createStream();
  s.acceptWaveform({ sampleRate: RATE, samples: join32(tape.slice(-50)) });
  ear
    .decodeAsync(s)
    .then((r: { text?: string }) => {
      const t = r.text?.trim() ?? '';
      const lone = t.replace(/[^a-z' ]/gi, '').split(/\s+/).filter(Boolean);
      if (guarding && (STOP.test(t) || (settled && lone.length === 1 && !LISTENING.test(lone[0]!)))) {
        guardAt = Date.now() + 1500;
        out({ t: 'stop-word', text: t });
      }
    })
    .catch(() => {})
    .finally(() => (decoding = false));
}

function hear(samples: Float32Array): void {
  if (!vad) return;
  vad.acceptWaveform(samples);
  const now = vad.isDetected();
  if (now && !speaking) {
    speaking = true;
    live = tape.slice(-LEAD);
    lastPartial = Date.now();
    out({ t: 'speech' });
  }
  if (speaking) live.push(samples);
  tape.push(samples);
  if (tape.length > 1250) {
    tape.shift();
    tapeStart++;
  }

  guard();

  while (!vad.isEmpty()) {
    // Electron does not allow outside memory in buffers, hence the false.
    const seg = vad.front(false) as { start: number; samples: Float32Array };
    vad.pop();
    const t = Date.now();
    const from = Math.max(0, Math.floor(seg.start / WIN) - LEAD - tapeStart);
    const to = Math.ceil((seg.start + seg.samples.length) / WIN) + 3 - tapeStart;
    const said = text(join32(tape.slice(from, to)));
    speaking = false;
    live = [];
    out({ t: 'final', text: said, seconds: seg.samples.length / RATE, ms: Date.now() - t });
  }
  if (!now && speaking && live.length * WIN > RATE * 30) speaking = false;

  if (speaking && !decoding && Date.now() - lastPartial > 350) {
    decoding = true;
    const soFar = join32(live);
    const s = ear.createStream();
    s.acceptWaveform({ sampleRate: RATE, samples: soFar });
    ear
      .decodeAsync(s)
      .then((r: { text?: string }) => {
        if (speaking && r.text?.trim()) out({ t: 'partial', text: r.text.trim() });
      })
      .catch(() => {})
      .finally(() => {
        decoding = false;
        lastPartial = Date.now();
      });
  }
}

// ---- mouth

/** When it last went from quiet to talking. */
let voiceAt = 0;
let voiceUntil = 0;
let queue: Extract<ToVoice, { t: 'say' }>[] = [];
let busy = false;
let round = 0;

async function speak(): Promise<void> {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const s = queue.shift()!;
    const mine = round;
    const t = Date.now();
    try {
      const a = await mouth.generateAsync({ text: s.text, enableExternalBuffer: false, generationConfig: { sid: s.voice, speed: s.speed, numSteps: 5, extra: { lang: 'en' } } });
      if (mine !== round) continue;
      const pcm = Float32Array.from(a.samples as Float32Array);
      const now = Date.now();
      if (now > voiceUntil + 400) voiceAt = now;
      voiceUntil = Math.max(now, voiceUntil) + (pcm.length / a.sampleRate) * 1000;
      port?.postMessage({ t: 'pcm', id: s.id, rate: a.sampleRate, pcm });
      out({ t: 'spoke', id: s.id, seconds: pcm.length / a.sampleRate, ms: Date.now() - t });
    } catch (e) {
      out({ t: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }
  busy = false;
}

process.parentPort.on('message', (e) => {
  const m = e.data as ToVoice;
  try {
    if (m.t === 'init') {
      port = e.ports[0] ?? null;
      port?.on('message', (ev) => {
        const d = ev.data as { t: string; pcm: Float32Array };
        if (d.t === 'mic') hear(Float32Array.from(d.pcm));
      });
      port?.start();
      init(m);
    } else if (m.t === 'say' && mouth) {
      queue.push(m);
      void speak();
    } else if (m.t === 'guard') {
      guarding = m.on;
    } else if (m.t === 'hush') {
      queue = [];
      voiceUntil = 0;
      round++;
    }
  } catch (err) {
    out({ t: 'error', message: err instanceof Error ? err.message : String(err) });
  }
});

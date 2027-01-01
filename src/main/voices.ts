import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * The free speech models. They are fetched once, from the public sherpa-onnx releases, and after
 * that hearing and speaking never touch the network.
 */
const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const MODELS = [
  { file: 'silero_vad.onnx', tag: 'asr-models', what: 'the speech detector', mb: 1 },
  { file: 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2', tag: 'asr-models', what: 'speech recognition', mb: 104 },
  { file: 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2', tag: 'tts-models', what: 'the voice', mb: 129 },
];

const here = (dir: string, file: string) => existsSync(join(dir, file.replace(/\.tar\.bz2$/, '')));

export function voicesMissing(dir: string): boolean {
  return MODELS.some((m) => !here(dir, m.file));
}

let running: Promise<void> | null = null;

/** Downloads whatever is missing. `say` gets a short line to show, a few times a second at most. */
export function fetchVoices(dir: string, say: (text: string) => void): Promise<void> {
  running ??= (async () => {
    mkdirSync(dir, { recursive: true });
    const todo = MODELS.filter((m) => !here(dir, m.file));
    const total = todo.reduce((n, m) => n + m.mb, 0);
    let done = 0;
    for (const m of todo) {
      const out = join(dir, m.file);
      const res = await fetch(`${BASE}/${m.tag}/${m.file}`);
      if (!res.ok || !res.body) throw new Error(`The download of ${m.what} failed (${res.status}).`);
      let got = 0;
      let last = 0;
      const count = new Transform({
        transform(chunk: Buffer, _enc, next) {
          got += chunk.length;
          if (Date.now() - last > 400) {
            last = Date.now();
            say(`Getting ${m.what}, one time: ${Math.round(done + got / 1e6)} of ${total} MB`);
          }
          next(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), count, createWriteStream(`${out}.part`));
      renameSync(`${out}.part`, out);
      if (m.file.endsWith('.bz2')) {
        say(`Unpacking ${m.what}`);
        // tar ships with macOS, Linux and Windows 10 and later.
        await new Promise<void>((ok, no) => {
          const p = spawn('tar', ['-xjf', m.file], { cwd: dir, windowsHide: true });
          p.on('error', no);
          p.on('exit', (code) => (code === 0 ? ok() : no(new Error(`Could not unpack ${m.what}.`))));
        });
        rmSync(out);
      }
      done += m.mb;
    }
  })().finally(() => (running = null));
  return running;
}

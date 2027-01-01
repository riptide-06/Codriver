// Downloads the free speech models once. After this, hearing and speaking never touch the network.
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const dir = join(import.meta.dirname, '..', 'voices');
const base = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const light = process.argv.includes('--light');
const want = [
  { file: 'silero_vad.onnx', tag: 'asr-models', what: 'Speech detector', mb: 1 },
  light
    ? { file: 'sherpa-onnx-moonshine-tiny-en-int8.tar.bz2', tag: 'asr-models', what: 'Speech recognition, light', mb: 103 }
    : { file: 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2', tag: 'asr-models', what: 'Speech recognition', mb: 104 },
  ...(process.argv.includes('--large') ? [{ file: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2', tag: 'asr-models', what: 'Speech recognition, large', mb: 461 }] : []),
  { file: 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2', tag: 'tts-models', what: 'Voice', mb: 129 },
];

mkdirSync(dir, { recursive: true });
for (const m of want) {
  const out = join(dir, m.file);
  const folder = join(dir, m.file.replace(/\.tar\.bz2$/, ''));
  if (existsSync(m.file.endsWith('.bz2') ? folder : out)) {
    console.log(`${m.what}: already here`);
    continue;
  }
  console.log(`${m.what}: downloading ${m.mb} MB`);
  const res = await fetch(`${base}/${m.tag}/${m.file}`);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${m.file}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(`${out}.part`));
  renameSync(`${out}.part`, out);
  if (m.file.endsWith('.bz2')) {
    const r = spawnSync('tar', ['-xjf', m.file], { cwd: dir, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`Could not unpack ${m.file}`);
    rmSync(out);
  }
}
console.log('Done. Run "npm start".');

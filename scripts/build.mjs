import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/ui/fonts', { recursive: true });

const node = { bundle: true, platform: 'node', target: 'node22', packages: 'external', external: ['electron'], logLevel: 'warning' };
await build({ ...node, format: 'esm', entryPoints: { main: 'src/main/index.ts', 'voice-process': 'src/main/voice-process.ts' }, outdir: 'dist' });
await build({ ...node, format: 'cjs', entryPoints: { preload: 'src/preload.ts' }, outdir: 'dist', outExtension: { '.js': '.cjs' } });
await build({ bundle: true, format: 'iife', target: 'chrome140', entryPoints: ['sensor', 'strip', 'overlay', 'ask', 'settings', 'bubble'].map((n) => `src/ui/${n}.ts`), outdir: 'dist/ui', logLevel: 'warning' });

cpSync('src/main/helper.ps1', 'dist/helper.ps1');
for (const f of readdirSync('src/ui')) if (/\.(html|css|js)$/.test(f)) cpSync(`src/ui/${f}`, `dist/ui/${f}`);
for (const w of [300, 400, 500]) cpSync(`node_modules/@fontsource/inter/files/inter-latin-${w}-normal.woff2`, `dist/ui/fonts/inter-${w}.woff2`);
writeFileSync('dist/ui/trayTemplate.png', wheel(16));
writeFileSync('dist/ui/trayTemplate@2x.png', wheel(32));

if (process.argv.includes('--tests')) {
  const tests = readdirSync('test').filter((f) => f.endsWith('.test.ts'));
  await build({ ...node, format: 'esm', entryPoints: tests.map((f) => `test/${f}`), outdir: 'dist/test' });
}

/** The tray icon, a steering wheel, drawn here so the repo has no binary art in it. */
function wheel(n) {
  const px = Buffer.alloc((n * 4 + 1) * n);
  const c = (n - 1) / 2;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let hit = 0;
      for (let sy = 0; sy < 4; sy++)
        for (let sx = 0; sx < 4; sx++) {
          const dx = (x + sx / 4 - 0.375 - c) / c;
          const dy = (y + sy / 4 - 0.375 - c) / c;
          const r = Math.hypot(dx, dy);
          const spoke = r < 0.8 && ((Math.abs(dy) < 0.1 && Math.abs(dx) > 0.2) || (Math.abs(dx) < 0.1 && dy > 0.2));
          if ((r < 0.98 && r > 0.76) || r < 0.26 || spoke) hit++;
        }
      px[y * (n * 4 + 1) + 1 + x * 4 + 3] = Math.round((hit / 16) * 255);
    }
  const crcTable = Array.from({ length: 256 }, (_, i) => {
    let k = i;
    for (let j = 0; j < 8; j++) k = k & 1 ? 0xedb88320 ^ (k >>> 1) : k >>> 1;
    return k >>> 0;
  });
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const b of body) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const end = Buffer.alloc(4);
    end.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, body, end]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(px)), chunk('IEND', Buffer.alloc(0))]);
}

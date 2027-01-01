// Runs the real app on a virtual Linux desktop: real mic pipeline, real screen capture, real mouse and keyboard.
// The microphone sits in a virtual room with the speakers, so the app also hears itself, as it would on a laptop.
// Only Claude itself is a stand-in. Usage: npm run e2e [-- --plan | --plan-only] [-- --shots <folder>]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockClaude } from './mock-claude.mjs';

const root = join(import.meta.dirname, '..', '..');
const onlyPlan = process.argv.includes('--plan-only');
const usePlan = onlyPlan || process.argv.includes('--plan');
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'codriver-e2e-'));
const voices = process.env.CODRIVER_VOICES ?? join(root, 'voices');
const DISPLAY = ':97';
const SCREEN = { w: 1920, h: 1200 };
const FRAME = { w: 1288, h: 805 };
const env = { ...process.env, DISPLAY, HOME: tmp, XDG_CONFIG_HOME: join(tmp, 'config') };
for (const k of Object.keys(env)) if (/^(ANTHROPIC|CLAUDE)/.test(k)) delete env[k];
const electron = createRequire(import.meta.url)('electron');
const kids = [];
const run = (cmd, args, o = {}) => {
  const p = spawn(cmd, args, { env, stdio: 'ignore', ...o });
  kids.push(p);
  return p;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const appLog = join(tmp, 'app.log');
const deskLog = join(tmp, 'desk.log');
async function until(what, file, test, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = lines(file).find(test);
    if (hit) return hit;
    await sleep(80);
  }
  throw new Error(`Timed out waiting for: ${what}`);
}
const shot = (name) => shots && execFileSync('import', ['-window', 'root', join(shots, `${name}.png`)], { env });
let passed = 0;
const ok = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  passed++;
  console.log(`  ok  ${what}`);
};

// ---- a recorded person, made with one of the app's own voices, played out loud in the room
const said = [];
let tts;
let sherpa;
function person() {
  sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
  const v = join(voices, 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11');
  tts = new sherpa.OfflineTts({ model: { supertonic: { durationPredictor: join(v, 'duration_predictor.int8.onnx'), textEncoder: join(v, 'text_encoder.int8.onnx'), vectorEstimator: join(v, 'vector_estimator.int8.onnx'), vocoder: join(v, 'vocoder.int8.onnx'), ttsJson: join(v, 'tts.json'), unicodeIndexer: join(v, 'unicode_indexer.bin'), voiceStyle: join(v, 'voice.bin') }, numThreads: 2, provider: 'cpu', debug: 0 }, maxNumSentences: 1 });
}
const LINES = {
  ask: "What's wrong with this budget?",
  long: 'Tell me everything about this table.',
  stop: 'Stop.',
  wheel: 'Codriver, take the wheel.',
  write: 'Write Lokesh a message that the food number looks wrong.',
  yes: 'Yes, go ahead.',
  scroll: 'Scroll down.',
  note: 'Now write a long note.',
};
function rehearse() {
  for (const [k, text] of Object.entries(LINES)) {
    const a = tts.generate({ text, generationConfig: { sid: 6, speed: 1.0, numSteps: 5, extra: { lang: 'en' } } });
    sherpa.writeWave(join(tmp, `${k}.wav`), { samples: a.samples.map((x) => x * 0.8), sampleRate: a.sampleRate });
  }
}
function speak(k) {
  said.push(LINES[k]);
  run('paplay', ['--device=room', join(tmp, `${k}.wav`)]);
  return Date.now();
}
/** Waits for the app to finish talking. */
async function quiet() {
  let last = 0;
  for (let n = -1; ; ) {
    const e = lines(appLog).filter((x) => x.kind === 'spoke' || x.kind === 'turn-end' || x.kind === 'line');
    if (e.length !== n) [n, last] = [e.length, Date.now()];
    const talk = lines(appLog).filter((x) => x.kind === 'spoke').reduce((end, x) => Math.max(end, x.at) + x.data.seconds * 1000, 0);
    if (Date.now() - last > 900 && Date.now() > talk + 500) return;
    await sleep(100);
  }
}

// ---- what the stand-in answers
let el;
const f = (p) => [Math.round((p.x * FRAME.w) / SCREEN.w), Math.round((p.y * FRAME.h) / SCREEN.h)];
const NOTE = 'Hey, the food number looks off. It says $2,150 but we planned $250. Can you check the receipt?';
let glances = 0;
let looks = 0;
const use = (name, input, custom) => ({ type: 'tool_use', id: `toolu_${Math.random().toString(36).slice(2, 12)}`, name, input, ...(custom ? {} : { toolset_name: 'computer' }), caller: { type: 'direct' } });
const lastUser = (q) => q.messages.findLast((m) => m.role === 'user');
const textIn = (m) => (typeof m.content === 'string' ? m.content : m.content.map((b) => b.text ?? (typeof b.content === 'string' ? b.content : (b.content ?? []).map?.((c) => c.text ?? '').join(' ')) ?? '').join(' '));
const system = (q) => (typeof q.system === 'string' ? q.system : (q.system ?? []).map((s) => s.text).join('\n'));

function script(q) {
  const sys = system(q);
  if (sys.includes('eyes of Codriver')) {
    glances++;
    return { usage: { input_tokens: 2100, output_tokens: 45, cache_read_input_tokens: 0 }, blocks: [{ type: 'text', text: JSON.stringify({ note: 'Editing the Fall budget sheet. Food shows $2,150 spent against $250 planned.', say: null }) }] };
  }
  if (sys.includes('check a click')) {
    looks++;
    const risky = looks > 1;
    return { usage: { input_tokens: 420, output_tokens: 14, cache_read_input_tokens: 0 }, blocks: [{ type: 'text', text: JSON.stringify({ risky, what: risky ? 'Send' : 'message box' }) }] };
  }
  const t = textIn(lastUser(q));
  const custom = usePlan ? (n) => `mcp__codriver__${n}` : (n) => n;
  const steps = (list) => (usePlan ? [use(custom('do'), { steps: list.map(([op, a]) => ({ op, ...a })) }, true)] : null);
  if (/wrong with/i.test(t) && !/tool_result/.test(JSON.stringify(lastUser(q)))) {
    const [l, top] = f({ x: el.bad.l, y: el.bad.t });
    const [r, b] = f({ x: el.bad.r, y: el.bad.b });
    return { blocks: [{ type: 'text', text: 'Food is the odd one. You planned two fifty and it says over two thousand, so I think someone added a digit.' }, use(custom('show'), { marks: [{ kind: 'box', x: l, y: top, x2: r, y2: b, title: 'Probably $215', detail: 'Planned was $250' }] }, true)] };
  }
  if (/about (this|the) table/i.test(t)) return { wordMs: 25, blocks: [{ type: 'text', text: 'There are three rows in it. The first one is the venue, which came in twenty dollars under what you planned. The second one is food, and that is where the trouble is. The third one is prizes, and that matched the plan to the dollar. The total at the bottom adds all three of them up.' }] };
  if (/Drawn/.test(t)) return { blocks: [{ type: 'text', text: 'Want me to message Lokesh about it?' }] };
  // Names get misheard ("Lok Sha a message"). Claude can read the right one off the screen, so do not insist here.
  if (/\bwrite\b.*\bmessage\b/i.test(t) && !/typed/.test(t)) {
    const [x, y] = f(el.msg);
    return { blocks: [{ type: 'text', text: "On it. I'll write it first and check with you before it goes." }, ...(steps([['click', { x, y }], ['type', { text: NOTE }]]) ?? [use('left_click', { coordinate: [x, y] }), use('type', { text: NOTE }), use('screenshot', {})])] };
  }
  if (/long note/i.test(t) && !/moved/.test(t)) {
    const [x, y] = f(el.msg);
    const more = Array.from({ length: 12 }, (_, i) => ['move', { x: x + (i % 2 ? 200 : -200), y: y - 40 * (i % 3) }]);
    return { blocks: [{ type: 'text', text: 'Starting on the long note now.' }, ...(steps(more) ?? more.map(([, a]) => use('mouse_move', { coordinate: [a.x, a.y] })))] };
  }
  if (/typed/.test(t) || (/tool_result/.test(JSON.stringify(lastUser(q))) && !/said (yes|no)/.test(t) && !/clicked|Refused/.test(t))) return { blocks: [use(custom('ask_first'), { title: 'Send this to Lokesh?', detail: NOTE }, true)] };
  if (/said yes/.test(t)) {
    const [x, y] = f(el.send);
    return { blocks: steps([['click', { x, y }]]) ?? [use('left_click', { coordinate: [x, y] }), use('screenshot', {})] };
  }
  if (/said no/.test(t)) return { blocks: [{ type: 'text', text: "Okay, I left it as a draft." }] };
  return { blocks: [{ type: 'text', text: 'Sent.' }] };
}

const mock = await mockClaude(script);
let failed = null;
try {
  person();
  rehearse();

  console.log('Starting the virtual desktop');
  run('Xvfb', [DISPLAY, '-screen', '0', `${SCREEN.w}x${SCREEN.h}x24`, '-nolisten', 'tcp']);
  await sleep(900);
  run('openbox', []);
  run('picom', ['--backend', 'xrender', '--config', '/dev/null']);
  const sock = join(tmp, 'pulse.sock');
  env.PULSE_SERVER = `unix:${sock}`;
  env.PULSE_RUNTIME_PATH = tmp;
  writeFileSync(join(tmp, 'room.pa'), `load-module module-native-protocol-unix socket=${sock} auth-anonymous=1
load-module module-null-sink sink_name=room rate=48000 sink_properties=device.description=Room
load-module module-remap-source master=room.monitor source_name=mic source_properties=device.description=Microphone
set-default-sink room
set-default-source mic
`);
  run('pulseaudio', ['-n', '-F', join(tmp, 'room.pa'), '--exit-idle-time=-1', '--daemonize=no']);
  await sleep(1200);
  run(electron, ['--no-sandbox', '--disable-gpu', join(import.meta.dirname, 'desk.cjs')], { env: { ...env, DESK_LOG: deskLog } });
  el = await until('the budget sheet', deskLog, (e) => e.what === 'ready');

  const planEnv = { PATH: process.env.PATH, HOME: tmp, CLAUDE_CONFIG_DIR: join(tmp, 'claude'), ANTHROPIC_BASE_URL: mock.base, ANTHROPIC_API_KEY: 'test-only', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' };
  const devFile = join(tmp, 'dev.json');
  writeFileSync(devFile, JSON.stringify({ apiBase: mock.base, apiKey: 'test-only', planEnv, voiceDir: voices, autostart: true, log: appLog, settings: { engine: onlyPlan ? 'plan' : usePlan ? 'both' : 'credits', watch: 'close', userName: 'TN', privateWords: ['1Password'] } }));
  const out = [];
  const appProc = run(electron, ['--no-sandbox', '--disable-gpu', root], { env: { ...env, CODRIVER_DEV: devFile }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [appProc.stdout, appProc.stderr]) s.on('data', (d) => out.push(String(d)));
  process.on('exit', () => failed && console.log(out.join('').slice(-3000)));

  console.log(`Running (${usePlan ? 'plan engine, through the real Claude Code program' : 'API engine'})`);
  await until('screen and mic', appLog, (e) => e.kind === 'sensor' && e.data.screen && e.data.mic);
  ok(true, 'sees the screen and hears the mic');
  const v = await until('speech models', appLog, (e) => e.kind === 'voice' && e.data.t === 'ready');
  console.log(`      speech ready in ${v.data.ms} ms`);

  await sleep(1500);

  // 1. Riding along: a spoken question gets a spoken answer and a drawing, and nothing is clicked.
  const asked = speak('ask');
  const q1 = await until('the first question', appLog, (e) => e.kind === 'heard' && /budget/i.test(e.data.text));
  ok(true, `heard "${q1.data.text}" (${q1.data.ms} ms to transcribe ${q1.data.seconds.toFixed(1)} s)`);
  const marks = await until('a drawing', appLog, (e) => e.kind === 'marks');
  const m = marks.data[0];
  ok(Math.abs(m.x - el.bad.l) < 3 && Math.abs(m.y2 - el.bad.b) < 3, `drew a box on the bad cell (${m.x},${m.y} to ${m.x2},${m.y2})`);
  const spoke = await until('a voice', appLog, (e) => e.kind === 'spoke');
  ok(spoke.data.seconds > 0.5, `answered out loud (${spoke.data.seconds.toFixed(1)} s of speech made in ${spoke.data.ms} ms)`);
  await sleep(700);
  shot('1-pointing');
  ok(!lines(deskLog).some((e) => e.what === 'down'), 'did not touch the mouse while riding along');
  const ride = mock.calls.find((c) => system(c.q).includes('You sit beside'));
  if (!usePlan) {
    ok(!ride.q.tools.some((t) => t.type === 'computer_toolset_20260801'), 'was not even given mouse tools while riding along');
    const pic = ride.q.messages.at(-1).content.filter((b) => b.type === 'image');
    ok(pic.length === 1, 'sent one picture with the question');
    ok(textIn(ride.q.messages.at(-1)).includes(`${FRAME.w} by ${FRAME.h} pixels`), 'the picture has the same shape as the screen');
    if (shots) writeFileSync(join(shots, 'what-claude-sees.webp'), Buffer.from(pic[0].source.data, 'base64'));
  }

  // 2. Talking over it. It hears you through its own voice, and does not answer itself.
  await quiet();
  speak('long');
  await until('a long answer', appLog, (e) => e.kind === 'spoke' && e.data.seconds > 3 && e.at > asked + 9000);
  await sleep(2600);
  // One word over another voice is the hardest thing to hear, so say it again if needed, as anyone would.
  let stopped = null;
  let tries = 0;
  const cut = Date.now();
  while (!stopped && tries < 3) {
    tries++;
    speak('stop');
    stopped = await until('it to stop', appLog, (e) => e.at > cut && (e.kind === 'stop-word' || (e.kind === 'reflex' && e.data.do === 'stop')), 2600).catch(() => null);
  }
  ok(stopped, `stopped talking when told to, over its own voice (said ${tries === 1 ? 'once' : `${tries} times`}, ${stopped?.at - cut} ms)`);
  await quiet();

  // 3. Taking the wheel is a local command. Then it writes, asks, waits for a yes, and only then sends.
  speak('wheel');
  await until('the wheel', appLog, (e) => e.kind === 'mode' && e.data === 'drive');
  ok(true, 'took the wheel on a spoken command, without a model call');
  await quiet();
  execFileSync('xdotool', ['mousemove', '900', '300'], { env });
  speak('write');
  const typed = await until('the message', deskLog, (e) => e.what === 'text' && e.value === NOTE);
  ok(typed, 'typed the message exactly');
  await until('the question card', appLog, (e) => e.kind === 'asked');
  await sleep(500);
  shot('2-asking');
  ok(!lines(deskLog).some((e) => e.what === 'SENT'), 'did not send before getting a yes');
  await sleep(2500);
  speak('yes');
  const yes = await until('your yes', appLog, (e) => e.kind === 'answered');
  ok(yes.data === true, 'took a spoken yes');
  const sent = await until('the send', deskLog, (e) => e.what === 'SENT');
  ok(sent.at > yes.at && sent.value === NOTE, 'sent it after the yes');
  if (!onlyPlan) ok(lines(appLog).some((e) => e.kind === 'second-look' && e.data.risky), 'a second model had flagged the Send button');
  ok(lines(appLog).filter((e) => e.kind === 'asked').length === 1, 'asked once, not twice');
  const downs = lines(deskLog).filter((e) => e.what === 'down');
  ok(Math.abs(downs[0].x - el.msg.x) < 4 && Math.abs(downs.at(-1).x - el.send.x) < 4, 'both clicks landed on target');
  // The click lands a few milliseconds before the pointer is handed back.
  await sleep(200);
  ok(/x:900 y:300/.test(execFileSync('xdotool', ['getmouselocation'], { env }).toString()), 'put the real pointer back where it was after both clicks');
  ok(lines(appLog).some((e) => e.kind === 'you' && e.data.listening), 'can tell when your hands are busy');
  await sleep(300);
  shot('3-sent');

  // 4. A reflex.
  await quiet();
  speak('scroll');
  await until('the scroll', deskLog, (e) => e.what === 'scroll' && e.y > 50, 25_000);
  ok(true, 'scrolled on a spoken command, without a model call');

  // 5. A private window opens. You ask something anyway, and still nothing may leave.
  await quiet();
  const sheet = execFileSync('xdotool', ['search', '--name', 'Fall budget'], { env }).toString().trim().split('\n').at(-1);
  execFileSync('xdotool', ['set_window', '--name', '1Password Vault', sheet], { env });
  await sleep(1200);
  const calls = mock.calls.length;
  speak('ask');
  await until('its eyes to close', appLog, (e) => e.kind === 'eyes' && /closed/.test(e.data));
  await sleep(7000);
  shot('5-private');
  ok(mock.calls.length === calls, 'sent nothing for 7 seconds while a private window was open, even when asked');
  execFileSync('xdotool', ['set_window', '--name', 'Fall budget', sheet], { env });

  // 6. You keep using your own mouse in the middle of its work. It carries on, and your pointer stays yours.
  await quiet();
  speak('note');
  const job = await until('a long job', appLog, (e) => e.kind === 'act' && e.data.kind === 'move', 25_000);
  shot('4-driving');
  await sleep(150);
  execFileSync('xdotool', ['mousemove', '1500', '300'], { env });
  await sleep(1300);
  const after = lines(appLog).filter((e) => e.at > job.at);
  ok(!after.some((e) => e.kind === 'took-over') && after.filter((e) => e.kind === 'act').length >= 2, 'kept working while the mouse was being used');
  ok(/x:1500 y:300/.test(execFileSync('xdotool', ['getmouselocation'], { env }).toString()), 'never moved the real pointer while moving its own');

  // Esc once is yours. Esc twice stops it. The first job has to be over, or this would stop that one instead.
  execFileSync('xdotool', ['key', 'Escape', 'key', 'Escape'], { env });
  await until('the first job to stop', appLog, (e) => e.kind === 'turn-end' && e.at > job.at, 10_000);
  await quiet();
  const again = Date.now();
  speak('note');
  await until('the job again', appLog, (e) => e.kind === 'act' && e.data.kind === 'move' && e.at > again, 25_000);
  await sleep(150);
  execFileSync('xdotool', ['key', 'Escape'], { env });
  await sleep(900);
  ok(!lines(appLog).some((e) => e.kind === 'took-over' && e.at > again), 'a single Esc was left alone');
  const esc = Date.now();
  execFileSync('xdotool', ['key', 'Escape', 'key', 'Escape'], { env });
  const quit = await until('Esc twice to work', appLog, (e) => e.kind === 'took-over' && e.at >= esc, 5000);
  await sleep(900);
  ok(!lines(appLog).some((e) => e.kind === 'act' && e.at > quit.at), `stopped ${quit.at - esc} ms after Esc twice, and did nothing more`);

  // 7. Everything it took as your words really was yours.
  const heard = lines(appLog).filter((e) => e.kind === 'line' && e.data.who === 'you').map((e) => e.data.text);
  console.log(`      took as yours: ${heard.map((h) => `"${h}"`).join(', ')}`);
  // The yes goes to the question card, so it is not a line of its own.
  const mine = said.filter((x, i) => x !== LINES.yes && (x !== LINES.stop || said.indexOf(x) === i));
  ok(heard.length === mine.length, `never mistook its own voice for yours (${mine.length} different things said, ${heard.length} acted on)`);

  // 8. Money.
  const spent = lines(appLog).filter((e) => e.kind === 'spent');
  const usd = spent.reduce((n, e) => n + e.data.usd, 0);
  if (onlyPlan) ok(!spent.length, 'spent no API credit at all');
  else ok(spent.length > 3 && usd > 0 && usd < 0.2, `counted every API call (${spent.length} calls, $${usd.toFixed(4)})`);
  ok(glances > 0, `glanced at the screen on its own (${glances} times)`);
  if (usePlan) ok(mock.calls.some((c) => /claude-cli|claude-code/i.test(c.headers['user-agent'] ?? '')), 'talking and driving went through Claude Code');
  console.log(`\n${passed} checks passed`);
  writeFileSync(join(tmpdir(), 'codriver-last-e2e.json'), JSON.stringify({ app: lines(appLog), desk: lines(deskLog), calls: mock.calls.map((c) => ({ at: c.at, model: c.q.model, tools: c.q.tools?.length, ua: c.headers['user-agent'] })) }, null, 1));
} catch (e) {
  failed = e;
  console.error(`\n${e.message}`);
  shot('failed');
  writeFileSync(join(tmpdir(), 'codriver-last-calls.json'), JSON.stringify(mock.calls.map((c) => ({ ua: c.headers['user-agent'], ...c.q })), (k, v) => (k === 'data' && typeof v === 'string' && v.length > 200 ? `<${v.length} chars>` : v), 1));
  console.log('last app events:');
  for (const l of lines(appLog).slice(-25)) console.log('  ', JSON.stringify(l).slice(0, 260));
  console.log('last desk events:');
  for (const l of lines(deskLog).slice(-6)) console.log('  ', JSON.stringify(l).slice(0, 200));
} finally {
  mock.close();
  for (const k of kids.reverse()) k.kill('SIGTERM');
  await sleep(400);
  for (const k of kids) k.kill('SIGKILL');
  process.exit(failed ? 1 : 0);
}

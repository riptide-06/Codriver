import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changed, fitFrame, imageTokens, toGrid } from '../src/shared/frame';
import { afterStop, inWords, isEcho, sayable, Sentences, stitch } from '../src/shared/speech';
import { Journal, MIN_CHANGE, privateWindow, shouldGlance, type Look } from '../src/main/eyes';
import { check, looksSecret } from '../src/main/gate';
import { chord } from '../src/main/keys';
import { namesMe, reflex, yesOrNo } from '../src/main/reflex';
import { readGlance } from '../src/main/brain/api';
import { planEnv, planTrouble } from '../src/main/brain/plan';
import { fromStep, fromToolset } from '../src/main/brain/tools';

test('frames keep their shape and cost what the docs say', () => {
  assert.deepEqual(fitFrame(2560, 1440), { w: 1288, h: 725 });
  assert.equal(imageTokens(1288, 725), 46 * 26);
  assert.equal(imageTokens(1000, 1000), 1296); // worked example in Anthropic's vision docs
  assert.equal(imageTokens(1920, 1080), 2691); // and another
  assert.deepEqual(fitFrame(800, 600), { w: 800, h: 600 });
});

test('a flicker is not a change, a new window is', () => {
  const a = toGrid(new Uint8ClampedArray(96 * 54 * 4).fill(200));
  const b = Uint8Array.from(a, (v) => v + 4);
  assert.equal(changed(a, b), 0);
  assert.equal(changed(a, Uint8Array.from(a, () => 20)), 1);
  assert.equal(changed(null, a), 1);
});

test('it looks only when something changed, settled, and there is fuel', () => {
  const base: Look = { now: 100_000, lastGlance: 80_000, change: 0.05, stillMs: 1000, busyMs: 0, every: 12_000, pace: 1, idleMs: 0, inTurn: false, eyesClosed: false };
  assert.equal(shouldGlance(base), true);
  assert.equal(shouldGlance({ ...base, change: MIN_CHANGE / 2 }), false);
  assert.equal(shouldGlance({ ...base, stillMs: 100 }), false);
  assert.equal(shouldGlance({ ...base, stillMs: 0, busyMs: 9000 }), true, 'a video never settles, so it looks anyway');
  assert.equal(shouldGlance({ ...base, lastGlance: 95_000 }), false);
  assert.equal(shouldGlance({ ...base, idleMs: 10 * 60_000 }), false, 'you walked away');
  assert.equal(shouldGlance({ ...base, pace: Infinity }), false, 'no fuel');
  assert.equal(shouldGlance({ ...base, inTurn: true }), false);
  assert.equal(shouldGlance({ ...base, eyesClosed: true }), false);
});

test('private windows close its eyes', () => {
  assert.equal(privateWindow(['Budget.xlsx', '1Password - Vault'], ['1Password']), '1Password');
  assert.equal(privateWindow(['Budget.xlsx'], ['1Password', '', '  ']), null);
});

test('the journal stays short and does not repeat itself', () => {
  const j = new Journal();
  for (let i = 0; i < 60; i++) j.add(`note ${i}`, i);
  j.add('note 59', 61);
  assert.equal(j.tail(100, 60).split('\n').length, 40);
});

test('never types cards, SSNs or keys', () => {
  assert.equal(looksSecret('4242 4242 4242 4242'), 'a card number');
  assert.equal(looksSecret('order 1234567890123456'), null, 'fails the checksum, so it is just a number');
  assert.equal(looksSecret('078-05-1120'), 'a Social Security number');
  assert.equal(looksSecret('call 612-555-0134'), null);
  assert.ok(looksSecret(`sk-ant-${'a'.repeat(30)}`));
  const v = check({ kind: 'type', text: 'card 4242424242424242' }, 'Checkout');
  assert.ok('never' in v);
});

test('asks before sending, deleting and closing', () => {
  const asks = (combo: string, front = '') => 'ask' in check({ kind: 'key', combo }, front);
  assert.ok(asks('ctrl+Return'));
  assert.ok(asks('cmd+Return'));
  assert.ok(asks('Return', 'Inbox - Gmail'));
  assert.ok(asks('Return', 'general | Slack'));
  assert.ok(!asks('Return', 'Google Search'));
  assert.ok(asks('cmd+BackSpace'));
  assert.ok(asks('alt+F4'));
  assert.ok(!asks('ctrl+s'));
  assert.ok(!asks('Escape'));
});

test('open takes addresses and app names, never a command', () => {
  const go = (target: string) => check({ kind: 'open', target }, '').go;
  assert.ok(go('https://docs.google.com/x?y=1&z=2'));
  assert.ok(go('Visual Studio Code'));
  for (const bad of ['rm -rf / ;', '/bin/sh', 'a && b', '$(x)', '`x`', 'file:///etc/passwd']) assert.ok(!go(bad), bad);
});

test('reflexes catch short commands and leave real requests alone', () => {
  assert.deepEqual(reflex('Stop.'), { do: 'stop' });
  assert.deepEqual(reflex('Okay, hold on!'), { do: 'stop' });
  assert.deepEqual(reflex('Codriver, take the wheel'), { do: 'mode', mode: 'drive' });
  assert.deepEqual(reflex("I'll drive"), { do: 'mode', mode: 'ride' });
  assert.deepEqual(reflex('scroll down a bit'), { do: 'scroll', dir: 'down', amount: 3 });
  assert.equal(reflex('stop the server and check the logs'), null);
  assert.equal(reflex('what does this error mean'), null);
  assert.equal(reflex('scroll down to the budget row and fix the total'), null);
});

test('only a clear yes is a yes', () => {
  assert.equal(yesOrNo('Yeah, go ahead.'), null, 'two phrases at once is not on the list');
  assert.equal(yesOrNo('Yes, go ahead.'), 'yes');
  assert.equal(yesOrNo('Yep'), 'yes');
  assert.equal(yesOrNo('No, wait'), null);
  assert.equal(yesOrNo("Don't send it"), 'no');
  assert.equal(yesOrNo('yesterday I sent it'), null);
  assert.equal(yesOrNo('change the subject first'), null);
});

test('hears its name the way a recogniser spells it', () => {
  for (const s of ['Driver, take the wheel.', 'Car driver, take the wheel.', 'Good driver. Take the wheel.', 'Kodriver take the wheel', 'Hey Codriver, take the wheel']) assert.deepEqual(reflex(s), { do: 'mode', mode: 'drive' }, s);
  for (const s of ['Driver, look at this', 'Codriver, look', 'hey co-driver', 'co driver what is this', 'Code driver?']) assert.ok(namesMe(s), s);
  assert.ok(!namesMe('the driver is late'));
  assert.ok(!namesMe('my driver called'));
});

test('speech is cut into sentences as it streams', () => {
  const s = new Sentences();
  const got: string[] = [];
  for (const d of ['The total', ' is off. ', 'Row 12 has', ' a typo, e.g. ', '1,200 not 12,000. Want', ' me to fix it?']) got.push(...s.push(d));
  got.push(...s.end());
  assert.deepEqual(got, ['The total is off.', 'Row twelve has a typo, e.g. one thousand two hundred not twelve thousand.', 'Want me to fix it?']);
});

test('markdown and links are not read out', () => {
  assert.equal(sayable('**Done.** See [the doc](https://x.y/z) or https://www.example.com/a/b?c=1'), 'Done. See the doc or example.com');
});

test('figures are spoken the way a person would say them', () => {
  const says = (a: string, b: string) => assert.equal(sayable(a), b);
  says('It says $2,150 but you planned $250.', 'It says two thousand one hundred fifty dollars but you planned two hundred fifty dollars.');
  says('$4.50, $0.99 and $1', 'four dollars and fifty cents, ninety nine cents and one dollar');
  says('a $1.2M round', 'a one point two million dollars round');
  says('up 4.6% at 10:30, 9:05 and 3:00', 'up four point six percent at ten thirty, nine oh five and three');
  says('line 42 of package.json', 'line forty two of package dot json');
  says('due in 2027, not 2,027', 'due in twenty twenty seven, not two thousand twenty seven');
  says('call getUserMedia, not my_old_fn', 'call get user media, not my old fn');
  says('LinkedIn and GitHub on macOS', 'LinkedIn and GitHub on macOS');
  says('v2.1 has 3, 4 and 5', 'version two point one has three, four and five');
  assert.equal(inWords(1_000_001), 'one million one');
});

test('its own voice coming back through the speakers is ignored', () => {
  assert.ok(isEcho('the total is off by two hundred', 'I think the total is off by two hundred dollars'));
  assert.ok(!isEcho('no change it to three hundred', 'the total is off by two hundred'));
  assert.ok(!isEcho('stop', 'I will stop there'), 'commands always get through');
  assert.ok(!isEcho('No, wait.', 'no need to wait'));
  assert.ok(isEcho('Which', 'We have three rows'), 'one stray word is itself');
});

test('a sentence with a pause in it is put back together', () => {
  assert.equal(stitch('Tell me.', 'About this table.'), 'Tell me about this table.');
  assert.equal(stitch('Send it to', 'Lokesh.'), 'Send it to Lokesh.');
});

test('what you say after "stop" still counts', () => {
  assert.equal(afterStop('Stop.'), '');
  assert.equal(afterStop('Start up.'), '');
  assert.equal(afterStop('Stop, I meant the other column.'), 'I meant the other column.');
  assert.equal(afterStop('No, stop, use the second tab'), 'Use the second tab');
});

test('key names from Claude become real keys', () => {
  assert.deepEqual(chord('ctrl+shift+Tab'), { key: 'tab', mods: ['control', 'shift'] });
  assert.deepEqual(chord('super+Return'), { key: 'enter', mods: ['command'] });
  assert.deepEqual(chord('ctrl++'), { key: '+', mods: ['control'] });
  assert.deepEqual(chord('A'), { key: 'a', mods: ['shift'] });
  assert.throws(() => chord('ctrl+wobble'));
});

test("Anthropic's computer tools map onto ours", () => {
  assert.deepEqual(fromToolset('left_click', { coordinate: [10, 20], text: 'ctrl+shift' }), { kind: 'click', x: 10, y: 20, button: 'left', count: 1, mods: ['ctrl', 'shift'] });
  assert.deepEqual(fromToolset('left_click_drag', { start_coordinate: [1, 2], coordinate: [3, 4] }), { kind: 'drag', x: 1, y: 2, x2: 3, y2: 4 });
  assert.deepEqual(fromToolset('scroll', { coordinate: [5, 6], scroll_direction: 'down', scroll_amount: 3 }), { kind: 'scroll', x: 5, y: 6, dir: 'down', amount: 3 });
  assert.equal(fromToolset('screenshot', {}), null);
  assert.throws(() => fromToolset('left_click_drag', { coordinate: [3, 4] }));
  assert.deepEqual(fromStep({ op: 'key', text: 'ctrl+s' }), { kind: 'key', combo: 'ctrl+s', repeat: 1 });
});

test('a messy answer from the watcher never turns into speech', () => {
  assert.deepEqual(readGlance('{"note":"Editing a sheet","say":null}'), { note: 'Editing a sheet', say: null });
  assert.deepEqual(readGlance('Sure! {"note":"x","say":"null"}'), { note: 'x', say: null });
  assert.deepEqual(readGlance('no json here'), { note: '', say: null });
});

test('no API key can leak into the plan engine and bill the API', () => {
  const e = planEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'y', ANTHROPIC_BASE_URL: 'z', CLAUDE_CODE_USE_BEDROCK: '1', AWS_SECRET_ACCESS_KEY: 'q' });
  assert.deepEqual(Object.keys(e).filter((k) => /ANTHROPIC|AWS|BEDROCK/.test(k)), []);
  assert.equal(e.PATH, '/bin');
});

test('plan errors are told apart', () => {
  assert.equal(planTrouble("You've hit your weekly limit, resets at 4pm").kind, 'plan');
  assert.equal(planTrouble('Not logged in. Please run /login').kind, 'auth');
  assert.equal(planTrouble('API Error: 529 Overloaded').kind, 'busy');
});

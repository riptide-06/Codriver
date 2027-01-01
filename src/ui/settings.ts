import type { Settings } from '../shared/types';
import { $, cod } from './cod';

const rows = $('#rows');
let s: Settings;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const save = (p: Partial<Settings>) => {
  Object.assign(s, p);
  void cod.ask('set-settings', p);
};

function row(name: string, why: string, ...ctl: Node[]): HTMLElement {
  const r = el('div', { className: 'set' }, el('div', {}, el('div', { className: 'name', textContent: name }), el('div', { className: 'why', textContent: why })), el('div', { className: 'ctl' }, ...ctl));
  rows.append(r);
  return r;
}
const head = (t: string) => rows.append(el('h2', { textContent: t }));

function pick<K extends keyof Settings>(key: K, name: string, why: string, options: [value: Settings[K] & (string | number), label: string][]): void {
  const c = el('select', { ariaLabel: name }, ...options.map(([v, label]) => el('option', { value: String(v), textContent: label, selected: s[key] === v })));
  c.addEventListener('change', () => save({ [key]: options[c.selectedIndex]![0] } as Partial<Settings>));
  row(name, why, c);
}
function flag<K extends keyof Settings>(key: K, name: string, why: string): void {
  const c = el('input', { type: 'checkbox', checked: Boolean(s[key]), ariaLabel: name });
  c.addEventListener('change', () => save({ [key]: c.checked } as Partial<Settings>));
  row(name, why, c);
}
function slide<K extends keyof Settings>(key: K, name: string, why: string, min: number, max: number, step: number, unit: string): void {
  const o = el('output', { textContent: `${s[key]}${unit}` });
  const c = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(s[key]), ariaLabel: name });
  c.addEventListener('input', () => (o.textContent = `${c.value}${unit}`));
  c.addEventListener('change', () => save({ [key]: Number(c.value) } as Partial<Settings>));
  row(name, why, c, o);
}
const button = (label: string, fn: () => void) => {
  const b = el('button', { className: 'b small', textContent: label });
  b.addEventListener('click', fn);
  return b;
};
function result(r: HTMLElement, out: { ok: boolean; text: string }): void {
  r.querySelector('.result')?.remove();
  r.append(el('div', { className: `result${out.ok ? '' : ' bad'}`, textContent: out.text }));
}

async function draw(): Promise<void> {
  const got = await cod.ask<{ settings: Settings; hasKey: boolean }>('get-settings');
  s = got.settings;
  rows.replaceChildren();

  head('Claude');
  pick('engine', 'Where the thinking runs', 'With "Both", watching runs on your API credits while talking and driving run on your Claude plan. If one runs out, the other takes over the talking.', [
    ['both', 'Both'],
    ['credits', 'API credits only'],
    ['plan', 'Claude plan only'],
  ]);
  const key = el('input', { type: 'password', placeholder: got.hasKey ? 'Saved. Paste to replace' : 'sk-ant-', ariaLabel: 'API key', autocomplete: 'off' });
  const keyRow = row(
    'API key',
    'From the Console account your plan credits go to. Leave that account without a payment card and it can never bill you.',
    key,
    button('Test', async () => {
      if (key.value) await cod.ask('set-key', key.value);
      key.value = '';
      result(keyRow, { ok: true, text: 'Testing' });
      result(keyRow, await cod.ask('test-credits'));
    }),
  );
  const planRow = row(
    'Claude plan',
    'Uses the Claude Code you are signed in to on this computer. Codriver never sees your login.',
    button('Sign in', async () => {
      result(planRow, { ok: true, text: 'Opening Claude Code\'s sign-in in your browser. Finish it there.' });
      result(planRow, await cod.ask('sign-in'));
    }),
    button('Test', async () => {
      result(planRow, { ok: true, text: 'Testing' });
      result(planRow, await cod.ask('test-plan'));
    }),
  );
  pick('talkModel', 'Model for talking and driving on credits', 'Sonnet is the sweet spot. Opus is sharper and costs twice as much.', [
    ['claude-sonnet-5-6', 'Sonnet 5.6'],
    ['claude-opus-5-6', 'Opus 5.6'],
    ['claude-haiku-5-5', 'Haiku 5.5'],
  ]);
  pick('planModel', 'Model for talking and driving on your plan', 'Bigger models use up the plan faster.', [
    ['sonnet', 'Sonnet'],
    ['opus', 'Opus'],
    ['haiku', 'Haiku'],
  ]);
  pick('effort', 'Thinking', 'Low answers fastest.', [
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
  ]);

  head('Fuel');
  pick('monthlyCredit', 'Monthly API credit', 'Max comes with $100 a month and Ultra with $200. Codriver stops a dollar short of this.', [
    [100, '$100 (Max)'],
    [200, '$200 (Ultra)'],
    [20, '$20'],
  ]);
  slide('cycleDay', 'Credit refreshes on day', 'The day of the month your credit renews. Unused credit expires, so leftover fuel rolls into the weeks before that.', 1, 28, 1, '');
  slide('keepPlanFree', 'Plan to leave alone', 'Share of your weekly Claude limit kept for your other work.', 0, 90, 5, '%');

  head('Watching');
  pick('watch', 'How closely to watch', 'It looks only when something on screen changed and then settled.', [
    ['close', 'Closely, every 5 seconds'],
    ['normal', 'Normal, every 12 seconds'],
    ['relaxed', 'Relaxed, every 30 seconds'],
    ['off', 'Only when I ask'],
  ]);
  pick('remarks', 'When to speak up', 'What it says without being asked.', [
    ['matters', 'When it matters'],
    ['chatty', 'Often'],
    ['asked', 'Never, only when I ask'],
  ]);
  const words = el('input', { type: 'text', value: s.privateWords.join(', '), ariaLabel: 'Private windows' });
  words.addEventListener('change', () => save({ privateWords: words.value.split(',').map((w) => w.trim()).filter(Boolean) }));
  row('Private windows', 'While any open window has one of these in its title, no picture leaves this computer. Add your bank.', words);

  head('Voice');
  pick('mic', 'Microphone', 'With "Say the name first" it ignores everything until you say Codriver.', [
    ['open', 'Always listening'],
    ['name', 'Say the name first'],
    ['off', 'Off, I will type'],
  ]);
  flag('voiceOn', 'Speak out loud', 'Turn this off to read replies instead.');
  pick(
    'voiceId',
    'Voice',
    'All ten run on this computer.',
    Array.from({ length: 10 }, (_, i) => [i, `Voice ${i + 1}`] as [number, string]),
  );
  slide('voiceSpeed', 'Speaking speed', '', 0.8, 1.5, 0.05, 'x');
  row('Hear it', '', button('Play', () => void cod.ask('try-voice')));
  pick('ear', 'Speech recognition', 'Quick is the default. Large needs a 460 MB download (npm run setup -- --large). Moonshine is the lightest.', [
    ['quick', 'Quick'],
    ['parakeet', 'Large'],
    ['moonshine', 'Moonshine'],
  ]);

  head('Driving');
  pick('cursor', 'Its pointer speed', 'How fast its own pointer glides. Slow is easiest to follow.', [
    ['slow', 'Slow'],
    ['normal', 'Normal'],
    ['fast', 'Fast'],
  ]);
  flag('secondLook', 'Double check clicks', 'A second model reads what is under the pointer and asks you first if the click would send, buy or delete. Costs a tiny bit of API credit per click, so it is off when you use your Claude plan only.');
  const name = el('input', { type: 'text', value: s.userName, ariaLabel: 'Your name' });
  name.addEventListener('change', () => save({ userName: name.value.trim() }));
  row('Your name', 'What it calls you.', name);

  head('Look');
  flag('frosted', 'Frosted glass', 'Blurs what is behind the strip, using the screen it already watches. Only while it is running, not while paused.');

  head('Permissions');
  const h = await cod.ask<{ screen: boolean; mic: boolean; control: boolean; voice: string; display: string; platform: string; background: string; stopKey: boolean }>('health');
  const allowed = (ok: boolean) => el('span', { textContent: ok ? 'Allowed' : 'Not yet' });
  const pane = (p: string) => (h.platform === 'linux' ? [] : [button('Open', () => cod.send('open-pane', p))]);
  row('See the screen', h.display, allowed(h.screen), ...pane('screen'));
  row('Hear you', 'Sound is turned into words on this computer and then thrown away.', allowed(h.mic), ...pane('mic'));
  row('Use the mouse and keyboard', 'Only needed for driving. Press Esc twice to stop it at any time.', allowed(h.control), ...pane('control'));
  row('Working beside you', 'Presses buttons in the background so your mouse stays yours.', el('span', { textContent: h.background }));
  row('Esc twice to stop', h.stopKey ? '' : 'Could not listen for it here. Use Ctrl+Shift+Backspace, or say stop.', el('span', { textContent: h.stopKey ? 'Working' : 'Not available' }));
  row('Speech', h.voice);
}
void draw();

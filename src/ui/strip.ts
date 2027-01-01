import type { Line, Phase, View } from '../shared/types';
import { $, cod } from './cod';

const svg = (d: string) => `<svg viewBox="0 0 20 20" aria-hidden="true">${d}</svg>`;
const ICON = {
  play: svg('<path d="M6.5 4.5v11l9-5.5z"/>'),
  pause: svg('<path d="M7 4.5v11M13 4.5v11"/>'),
  stop: svg('<rect x="5" y="5" width="10" height="10" rx="1"/>'),
  mic: svg('<rect x="7.5" y="2.5" width="5" height="9" rx="2.5"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"/>'),
  micOff: svg('<rect x="7.5" y="2.5" width="5" height="9" rx="2.5"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5M3 3l14 14"/>'),
  up: svg('<path d="M5 12.5l5-5 5 5"/>'),
  down: svg('<path d="M5 7.5l5 5 5-5"/>'),
};
const PHASE: Record<Phase, string> = {
  paused: 'Paused',
  watching: 'Watching',
  hearing: 'Listening',
  thinking: 'Thinking',
  talking: 'Talking',
  driving: 'Driving',
  asking: 'Needs a yes',
};

let view: View | null = null;
let expanded = false;
const busy = (p?: Phase) => p === 'thinking' || p === 'talking' || p === 'driving' || p === 'asking';

cod.on<View>('view', (v) => {
  view = v;
  const live = v.phase === 'driving' || v.phase === 'asking';
  document.body.classList.toggle('live', live);
  const idle = v.phase === 'watching';
  $('#phase').textContent = idle && v.eyesClosed ? 'Eyes closed' : idle && v.engineNote === 'Not connected' ? 'Not connected' : idle && !v.watching ? 'Ready' : PHASE[v.phase];
  const caption = idle && v.eyesClosed ? `${v.eyesClosed} is open` : v.caption;
  $('#caption').textContent = caption;
  $('#caption').title = caption;
  $('#engine').textContent = v.engineNote;
  const power = $<HTMLButtonElement>('#power');
  power.innerHTML = busy(v.phase) ? ICON.stop : v.phase === 'paused' ? ICON.play : ICON.pause;
  power.ariaLabel = busy(v.phase) ? 'Stop' : v.phase === 'paused' ? 'Start' : 'Pause';
  const mic = $<HTMLButtonElement>('#mic');
  mic.innerHTML = v.muted ? `${ICON.micOff}<span>Muted</span>` : ICON.mic;
  mic.classList.toggle('muted', v.muted);
  mic.ariaLabel = v.muted ? 'Unmute' : 'Mute';
  for (const b of document.querySelectorAll<HTMLElement>('#mode button')) b.ariaChecked = String(b.dataset.mode === v.mode);
  gauge(v);
});

/** A fuel gauge: one tick for every five percent left this week. */
function gauge(v: View): void {
  const c = $<HTMLCanvasElement>('#gauge');
  const x = c.getContext('2d')!;
  const { of, left } = v.gauge;
  x.clearRect(0, 0, c.width, c.height);
  for (let i = 0; i < 20; i++) {
    const long = i % 5 === 0 || i === 19;
    x.fillStyle = i < Math.round(left * 20) ? (left <= 0.15 ? '#ffb224' : '#fff') : 'rgba(255,255,255,.28)';
    const h = long ? 30 : 20;
    x.fillRect(2 + i * 6.8, c.height - 3 - h, 3, h);
  }
  $('#fuel').classList.toggle('off', of === 'none');
  $('#left').textContent = of === 'none' ? '' : `${Math.round(left * 100)}%`;
  const f = v.fuel;
  const plan = f.planWeek === null ? '' : `Claude plan: ${Math.round(f.planWeek * 100)}% used this week.`;
  const money = `$${Math.max(0, f.weekShare - f.weekSpent).toFixed(2)} of this week's API credit left, $${f.monthSpent.toFixed(2)} of $${f.monthCap.toFixed(0)} used this month.`;
  const text = of === 'credits' ? `${money} ${plan}`.trim() : of === 'plan' ? plan : 'Nothing to measure yet.';
  $('#fuel').title = text;
  $('#fuel').ariaLabel = text;
}

// ---- the wave: white for your voice and mine, amber while driving

const wave = $<HTMLCanvasElement>('#wave');
const wctx = wave.getContext('2d')!;
let level = 0;
let shown = 0;
let phase = 0;
cod.on<{ mic: number; voice: number }>('levels', (l) => (level = Math.min(1, Math.max(l.mic * 7, l.voice * 5))));
function frame(): void {
  shown += (level - shown) * 0.25;
  level *= 0.92;
  phase += 0.16;
  const p = view?.phase;
  const think = p === 'thinking';
  if (shown > 0.01 || think || frame.dirty) {
    frame.dirty = shown > 0.01 || think;
    wctx.clearRect(0, 0, wave.width, wave.height);
    wctx.fillStyle = p === 'paused' ? 'rgba(255,255,255,.4)' : '#fff';
    for (let i = 0; i < 9; i++) {
      const bell = 1 - Math.abs(i - 4) / 5.5;
      const wob = 0.55 + 0.45 * Math.sin(phase * 1.7 + i * 1.3);
      const idle = think ? 0.12 + 0.2 * Math.max(0, Math.sin(phase * 0.9 - i * 0.7)) : 0;
      const h = Math.max(4, (shown * bell * wob + idle) * 52);
      wctx.fillRect(8 + i * 11.4, (wave.height - h) / 2, 4, h);
    }
  }
  requestAnimationFrame(frame);
}
frame.dirty = true;
frame();

// ---- the conversation

const list = $('#talk #lines');
const seen = new Map<number, HTMLLIElement>();
const WHO: Record<Line['who'], string> = { you: 'You', codriver: 'Codriver', did: 'Did', notice: 'Note' };
cod.on<Line[]>('lines', (lines) => {
  const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const keep = new Set(lines.map((l) => l.id));
  for (const [id, li] of seen) if (!keep.has(id)) (li.remove(), seen.delete(id));
  for (const l of lines) {
    let li = seen.get(l.id);
    if (!li) {
      li = document.createElement('li');
      li.className = l.who;
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = WHO[l.who];
      const text = document.createElement('span');
      text.className = 'text';
      li.append(who, text);
      list.append(li);
      seen.set(l.id, li);
    }
    const text = li.lastElementChild!;
    if (text.textContent !== l.text) text.textContent = l.text;
  }
  if (stick) list.scrollTop = list.scrollHeight;
});

function expand(on: boolean): void {
  expanded = on;
  $('#talk').hidden = !on;
  $('#more').innerHTML = on ? ICON.down : ICON.up;
  $('#more').ariaLabel = on ? 'Close the conversation' : 'Open the conversation';
  cod.send('expand', on);
  if (on) {
    list.scrollTop = list.scrollHeight;
    $<HTMLInputElement>('#text').focus();
  }
}
$('#more').innerHTML = ICON.up;
$('#more').addEventListener('click', () => expand(!expanded));
$('#power').addEventListener('click', () => cod.send(busy(view?.phase) ? 'stop' : 'toggle'));
$('#mic').addEventListener('click', () => cod.send('mute'));
$('#clear').addEventListener('click', () => cod.send('clear'));
$('#settings').addEventListener('click', () => cod.send('open-settings'));
$('#quit').addEventListener('click', () => cod.send('quit'));
for (const b of document.querySelectorAll<HTMLElement>('#mode button')) b.addEventListener('click', () => cod.send('mode', b.dataset.mode));
$('#form').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $<HTMLInputElement>('#text');
  if (t.value.trim()) cod.send('typed', t.value.trim());
  t.value = '';
});

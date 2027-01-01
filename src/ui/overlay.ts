import type { Ghost, Mark, View } from '../shared/types';
import { $, cod } from './cod';

const NS = 'http://www.w3.org/2000/svg';
const lines = $<SVGSVGElement>('svg#lines');
const labels = $('#labels');
let fade: number | undefined;

/** Every stroke is drawn twice, dark then light, so it reads on a white page and on a dark one. */
function stroke(d: string, extra = ''): void {
  for (const c of ['under', 'over']) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', `${c} ${extra}`);
    lines.append(p);
  }
}

function label(m: Mark, from: { x: number; y: number }): void {
  if (!m.title && !m.detail) return;
  const el = document.createElement('div');
  el.className = 'label';
  if (m.title) el.append(Object.assign(document.createElement('b'), { textContent: m.title }));
  if (m.detail) el.append(Object.assign(document.createElement('span'), { textContent: m.detail }));
  labels.append(el);
  const { width: w, height: h } = el.getBoundingClientRect();
  const lead = m.kind === 'note' ? 0 : 44;
  const right = from.x + lead + w + 16 < innerWidth;
  const x = right ? from.x + lead : from.x - lead - w;
  const y = Math.min(Math.max(12, from.y - h / 2), innerHeight - h - 12);
  el.style.left = `${Math.max(12, x)}px`;
  el.style.top = `${y}px`;
  if (lead) stroke(`M${from.x},${from.y}L${right ? x : x + w},${from.y}`, 'lead');
}

function draw(m: Mark): void {
  if (m.kind === 'point') {
    stroke(`M${m.x - 18},${m.y}a18,18 0 1,0 36,0a18,18 0 1,0 -36,0`);
    label(m, { x: m.x + (m.x > innerWidth - 360 ? -18 : 18), y: m.y });
  } else if (m.kind === 'box') {
    const l = Math.min(m.x, m.x2 ?? m.x + 80) - 4;
    const r = Math.max(m.x, m.x2 ?? m.x + 80) + 4;
    const t = Math.min(m.y, m.y2 ?? m.y + 30) - 4;
    const b = Math.max(m.y, m.y2 ?? m.y + 30) + 4;
    const k = Math.min(14, (r - l) / 3, (b - t) / 3);
    // Corners only, like a viewfinder, so the thing inside stays readable.
    stroke(`M${l},${t + k}V${t}H${l + k}M${r - k},${t}H${r}V${t + k}M${r},${b - k}V${b}H${r - k}M${l + k},${b}H${l}V${b - k}`);
    const flip = r > innerWidth - 360;
    label(m, { x: flip ? l : r, y: (t + b) / 2 });
  } else if (m.kind === 'arrow') {
    const x2 = m.x2 ?? m.x;
    const y2 = m.y2 ?? m.y;
    const a = Math.atan2(y2 - m.y, x2 - m.x);
    const wing = (s: number) => `L${x2 - 14 * Math.cos(a + s)},${y2 - 14 * Math.sin(a + s)}`;
    stroke(`M${m.x},${m.y}L${x2},${y2}${wing(0.5)}M${x2},${y2}${wing(-0.5)}`);
    label({ ...m, kind: 'note' }, { x: m.x, y: m.y });
  } else label(m, { x: m.x, y: m.y });
}

cod.on<Mark[]>('marks', (marks) => {
  clearTimeout(fade);
  document.body.classList.remove('fade');
  lines.replaceChildren();
  labels.replaceChildren();
  marks.forEach(draw);
  if (marks.length) fade = window.setTimeout(() => document.body.classList.add('fade'), 14_000);
});

// ---- its own pointer. The moves are animated here, so they stay smooth whatever the rest of the app is doing.

const ghost = $('#ghost');
const tag = $('#ghost span');
let at = { x: 0, y: 0 };
let flight: ReturnType<typeof setInterval> | null = null;
const dart = $('#ghost svg');
/** The dart's tip is its top left corner, so at rest it points up and to the left. `turn` leans it into the direction of travel. */
const put = (x: number, y: number, scale = 1, turn = 0) => {
  ghost.style.transform = `translate(${x}px, ${y}px)`;
  dart.style.transform = `rotate(${turn}deg) scale(${scale})`;
};
cod.on<Ghost>('ghost', (g) => {
  if (g.t === 'go') {
    if (flight) clearInterval(flight);
    flight = null;
    ghost.classList.add('on');
    const from = at;
    const to = { x: g.x, y: g.y };
    at = to;
    if (!g.ms) return put(to.x, to.y);
    // A shallow arc, eased at both ends, drawn frame by frame. A timer keeps running where a style
    // transition can be skipped by a window that never has the keyboard.
    const far = Math.hypot(to.x - from.x, to.y - from.y);
    const lift = Math.min(far * 0.18, 70);
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - lift };
    const began = performance.now();
    flight = setInterval(() => {
      const t = Math.min(1, (performance.now() - began) / g.ms);
      const e = t * t * (3 - 2 * t);
      const x = (1 - e) * (1 - e) * from.x + 2 * (1 - e) * e * mid.x + e * e * to.x;
      const y = (1 - e) * (1 - e) * from.y + 2 * (1 - e) * e * mid.y + e * e * to.y;
      // Where it is heading right now, from the slope of the curve. It leans in mid-flight and straightens as it lands.
      const dx = 2 * (1 - e) * (mid.x - from.x) + 2 * e * (to.x - mid.x);
      const dy = 2 * (1 - e) * (mid.y - from.y) + 2 * e * (to.y - mid.y);
      let turn = (Math.atan2(dy, dx) * 180) / Math.PI + 135;
      turn = ((turn + 540) % 360) - 180;
      put(x, y, 1 + 0.16 * Math.sin(Math.PI * t), turn * Math.sin(Math.PI * t));
      if (t >= 1 && flight) {
        clearInterval(flight);
        flight = null;
      }
    }, 1000 / 60);
  } else if (g.t === 'click') {
    const tap = () => {
      const r = document.createElement('div');
      r.className = 'tap';
      r.style.left = `${at.x}px`;
      r.style.top = `${at.y}px`;
      document.body.append(r);
      r.addEventListener('animationend', () => r.remove());
    };
    tap();
    if (g.count > 1) setTimeout(tap, 130);
  } else if (g.t === 'label') tag.textContent = g.text || 'Codriver';
  else ghost.classList.remove('on');
});
cod.on<View>('view', (v) => document.body.classList.toggle('live', v.phase === 'asking'));

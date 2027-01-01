/** Cuts streaming text into pieces short enough to start speaking right away. */
export class Sentences {
  private buf = '';

  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    for (let end = this.boundary(); end > 0; end = this.boundary()) {
      const piece = this.buf.slice(0, end).trim();
      this.buf = this.buf.slice(end);
      if (piece) out.push(piece);
    }
    if (this.buf.length > 160) {
      const cut = this.buf.lastIndexOf(', ', 160);
      if (cut > 40) {
        out.push(this.buf.slice(0, cut + 1).trim());
        this.buf = this.buf.slice(cut + 2);
      }
    }
    return out.map(sayable).filter(Boolean);
  }

  /** Where the first finished sentence ends, or 0. "e.g." and "No." do not finish one. */
  private boundary(): number {
    for (const m of this.buf.matchAll(/[.!?](?=\s)|\n/g)) {
      const end = m.index + 1;
      if (m[0] === '.' && /(?:^|\s)(?:[A-Za-z]|e\.g|i\.e|vs|etc|Mr|Ms|Dr|No)\.$/.test(this.buf.slice(0, end))) continue;
      return end;
    }
    return 0;
  }

  end(): string[] {
    const rest = sayable(this.buf.trim());
    this.buf = '';
    return rest ? [rest] : [];
  }
}

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = '- - twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

export function inWords(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? ` ${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${inWords(n % 100)}` : ''}`;
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as const) {
    if (n >= size) return `${inWords(Math.floor(n / size))} ${name}${n % size ? ` ${inWords(n % size)}` : ''}`;
  }
  return String(n);
}
const digits = (s: string) => [...s].map((d) => ONES[Number(d)]).join(' ');
const BIG: Record<string, string> = { k: 'thousand', m: 'million', b: 'billion' };

function figure(raw: string): string {
  const [whole = '0', part] = raw.replace(/,/g, '').split('.');
  if (whole.length > 9 || (whole.length > 1 && whole.startsWith('0'))) return digits(whole);
  const n = Number(whole);
  // 1998 and 2026 are years unless something says otherwise.
  if (!part && !raw.includes(',') && n >= 1900 && n < 2100 && n % 1000 > 9) return `${inWords(Math.floor(n / 100))} ${n % 100 < 10 ? `oh ${ONES[n % 100]}` : inWords(n % 100)}`;
  return inWords(n) + (part ? ` point ${digits(part)}` : '');
}

/** The voice model reads "$2,150" as noise, so figures are spelled out before it sees them. */
export function spellOut(s: string): string {
  return s
    .replace(/\$(\d[\d,]*(?:\.\d+)?)\s?([kKmMbB])\b/g, (_m, n: string, u: string) => `${figure(n)} ${BIG[u.toLowerCase()]} dollars`)
    .replace(/\$(\d[\d,]*)(?:\.(\d\d))?(?!\d)/g, (_m, d: string, c?: string) => {
      const n = Number(d.replace(/,/g, ''));
      const cents = c && Number(c) ? `${inWords(Number(c))} cent${Number(c) === 1 ? '' : 's'}` : '';
      if (!n && cents) return cents;
      return `${inWords(n)} dollar${n === 1 ? '' : 's'}${cents ? ` and ${cents}` : ''}`;
    })
    .replace(/\b(\d{1,2}):(\d\d)\b/g, (_m, h: string, m: string) => `${inWords(Number(h))}${m === '00' ? '' : m.startsWith('0') ? ` oh ${ONES[Number(m)]}` : ` ${inWords(Number(m))}`}`)
    .replace(/\bv(\d+(?:\.\d+)+)\b/g, (_m, v: string) => `version ${v.split('.').map((x) => inWords(Number(x))).join(' point ')}`)
    .replace(/\b([\w-]+)\.(json|js|jsx|ts|tsx|py|md|txt|csv|pdf|docx?|xlsx?|pptx?|html|css|ya?ml|toml|sh|env|png|jpe?g|zip)\b/gi, '$1 dot $2')
    .replace(/(\d[\d,]*(?:\.\d+)?)\s?%/g, (_m, n: string) => `${figure(n)} percent`)
    .replace(/(?<![\w.])\d[\d,]*(?:\.\d+)?(?![\w]|\.\d)/g, (n) => (/,$/.test(n) ? `${figure(n.slice(0, -1))},` : figure(n)))
    .replace(/\b[a-z]+(?:[A-Z][a-z]+){2,}\b/g, (w) => w.replace(/([A-Z])/g, ' $1').toLowerCase())
    .replace(/(\w)_(?=\w)/g, '$1 ')
    .replace(/ & /g, ' and ');
}

/** Markdown and links sound terrible out loud. */
export function sayable(s: string): string {
  return spellOut(tidy(s));
}

function tidy(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/(?:www\.)?([^\s/]+)\S*/g, '$1')
    .replace(/^\s*(?:[-*#>]+|\d+\.)\s+/gm, '')
    .replace(/[*`#]|(?<!\w)_+|_+(?!\w)/g, '')
    .replace(/\s*[\u2013\u2014]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);

const CONTROL = new Set('stop wait cancel hold no nope yes yeah yep pause quiet shush never'.split(' '));

/** True when the mic most likely picked up the app's own voice. Only ask while it is, or just was, talking. */
export function isEcho(heard: string, spoken: string): boolean {
  const h = words(heard);
  if (h.some((w) => CONTROL.has(w)) && h.length < 5) return false;
  // One stray word as it starts talking is nearly always itself.
  if (h.length < 2) return true;
  const s = new Set(words(spoken));
  return h.filter((w) => s.has(w)).length / h.length >= 0.75;
}

const LINKS = new Set('and or but so because if then than about the a an to for with without in on at by of from that which who what when where while it is was are as not into over under after before until like'.split(' '));

/** You paused in the middle of a sentence and it arrived in two pieces. */
export function stitch(a: string, b: string): string {
  const first = b.split(' ')[0] ?? '';
  const rest = LINKS.has(first.toLowerCase()) ? first.toLowerCase() + b.slice(first.length) : b;
  return `${a.replace(/[.?!,]+$/, '')} ${rest}`;
}

/** What is left of "stop, I meant the other column" once the stop has been obeyed. Empty if that was all. */
export function afterStop(said: string): string {
  const rest = said.replace(/^(?:\W*(?:no|stop|hold on|cancel|wait|codriver)\b)+\W*/i, '');
  return rest !== said && rest.split(/\s+/).filter(Boolean).length >= 3 ? rest[0]!.toUpperCase() + rest.slice(1) : '';
}

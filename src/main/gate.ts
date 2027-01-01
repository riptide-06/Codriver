import type { Action } from '../shared/types';

export type Verdict = { go: true } | { go: false; ask: string } | { go: false; never: string };

const CHAT = /gmail|inbox|mail|messages|slack|discord|whatsapp|telegram|teams|messenger|linkedin|instagram|signal|outlook/i;

function luhn(digits: string): boolean {
  let sum = 0;
  let twice = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (twice && (d *= 2) > 9) d -= 9;
    sum += d;
    twice = !twice;
  }
  return sum % 10 === 0;
}

export function looksSecret(text: string): string | null {
  for (const m of text.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhn(d)) return 'a card number';
  }
  if (/\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/.test(text)) return 'a Social Security number';
  if (/\bsk-[A-Za-z0-9_-]{20,}|\bAKIA[0-9A-Z]{16}\b|\bghp_[A-Za-z0-9]{30,}/.test(text)) return 'a secret key';
  return null;
}

const norm = (combo: string) =>
  combo
    .toLowerCase()
    .replace(/command|super|meta|win(?:dows)?/g, 'cmd')
    .replace(/control/g, 'ctrl')
    .replace(/option/g, 'alt')
    .replace(/return/g, 'enter')
    .split('+')
    .sort()
    .join('+');

const has = (combo: string, ...want: string[]) => {
  const c = norm(combo).split('+');
  return want.every((w) => c.includes(w)) && c.length === want.length;
};

/**
 * Rules that hold no matter what the model says. `front` is the title of the front window.
 * The model is also told to ask before sending or deleting. This is the net under that.
 */
export function check(a: Action, front: string): Verdict {
  if (a.kind === 'type') {
    const secret = looksSecret(a.text);
    if (secret) return { go: false, never: `I don't type ${secret}. That one is yours to enter.` };
  }
  if (a.kind === 'open' && !/^https?:\/\//i.test(a.target) && /[\\/;&|`$<>]/.test(a.target)) {
    return { go: false, never: 'I only open web addresses and apps by name.' };
  }
  if (a.kind === 'key' || a.kind === 'hold') {
    const c = a.combo;
    if (has(c, 'cmd', 'enter') || has(c, 'ctrl', 'enter')) return { go: false, ask: 'Send this?' };
    if (has(c, 'enter') && CHAT.test(front)) return { go: false, ask: 'Send this?' };
    if (has(c, 'cmd', 'backspace') || has(c, 'cmd', 'delete') || has(c, 'shift', 'delete')) return { go: false, ask: 'Delete this?' };
    if (has(c, 'cmd', 'q') || has(c, 'alt', 'f4')) return { go: false, ask: 'Close this app?' };
  }
  return { go: true };
}

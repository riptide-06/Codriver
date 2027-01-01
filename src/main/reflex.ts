import type { Mode } from '../shared/types';

/** Short commands that never need a model. They are instant and cost nothing. */
export type Reflex =
  | { do: 'stop' }
  | { do: 'pause' }
  | { do: 'resume' }
  | { do: 'hush' }
  | { do: 'voice'; on: boolean }
  | { do: 'mode'; mode: Mode }
  | { do: 'scroll'; dir: 'up' | 'down'; amount: number }
  | { do: 'keys'; mac: string; other: string; label: string }
  | { do: 'clear' }
  | { do: 'fuel' };

/** The recogniser spells the name a new way every time: code driver, car driver, good driver. "The driver" is someone else. */
const NAME = '(?:(?:hey|ok|okay)\\W+)?(?!(?:the|my|our|a|his|her|your|that|this|new|no) )(?:[a-z]{1,5}[- ]?)?driver\\b';
const NAME_FIRST = new RegExp(`^\\W*${NAME}`, 'i');

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z' ]+/g, ' ')
    .trim()
    .replace(NAME_FIRST, ' ')
    .replace(/\b(?:please|okay|ok|hey|um|uh|codriver|co driver|just|can you|could you)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function reflex(said: string): Reflex | null {
  const t = clean(said);
  if (!t || t.split(' ').length > 7) return null;
  if (/^(?:stop|stop stop.*|stop it|stop that|cancel|cancel that|never ?mind|hold on|wait|wait wait.*|abort|no stop)$/.test(t)) return { do: 'stop' };
  if (/^(?:pause|take a break|stop watching|go to sleep|close your eyes)$/.test(t)) return { do: 'pause' };
  if (/^(?:resume|start watching|wake up|open your eyes|i'm back|i am back)$/.test(t)) return { do: 'resume' };
  if (/^(?:shush|quiet|be quiet|shut up|stop talking)$/.test(t)) return { do: 'hush' };
  if (/^(?:mute yourself|voice off|text only)$/.test(t)) return { do: 'voice', on: false };
  if (/^(?:unmute yourself|voice on|talk to me)$/.test(t)) return { do: 'voice', on: true };
  if (/^(?:take the wheel|you drive|take over|your turn)$/.test(t)) return { do: 'mode', mode: 'drive' };
  if (/^(?:hands off|i'll drive|i will drive|my turn|give me the wheel|i got it|i've got it)$/.test(t)) return { do: 'mode', mode: 'ride' };
  const s = /^(?:keep )?scroll(?:ing)? (up|down)(?: (a bit|a little|a lot|more|some more))?$/.exec(t);
  if (s) return { do: 'scroll', dir: s[1] as 'up' | 'down', amount: s[2] === 'a lot' ? 14 : s[2]?.startsWith('a ') ? 3 : 6 };
  if (t === 'go back') return { do: 'keys', mac: 'cmd+[', other: 'alt+Left', label: 'Went back' };
  if (t === 'go forward') return { do: 'keys', mac: 'cmd+]', other: 'alt+Right', label: 'Went forward' };
  if (t === 'next tab') return { do: 'keys', mac: 'ctrl+Tab', other: 'ctrl+Tab', label: 'Next tab' };
  if (/^(?:previous|last) tab$/.test(t)) return { do: 'keys', mac: 'ctrl+shift+Tab', other: 'ctrl+shift+Tab', label: 'Previous tab' };
  if (t === 'new tab') return { do: 'keys', mac: 'cmd+t', other: 'ctrl+t', label: 'Opened a tab' };
  if (/^clear (?:that|it|the screen|the drawings?|the marks?)$/.test(t)) return { do: 'clear' };
  if (/^(?:how much (?:fuel|usage) (?:is |do i have )?left|fuel check|usage check)$/.test(t)) return { do: 'fuel' };
  return null;
}

/** Spoken answer to an approval card. Anything unclear is not a yes. */
export function yesOrNo(said: string): 'yes' | 'no' | null {
  const t = clean(said);
  if (/^(?:yes|yeah|yep|yup|sure|go ahead|do it|send it|go for it|yes (?:go ahead|do it|send it)|sounds good|approved?)$/.test(t)) return 'yes';
  if (/^(?:no|nope|nah|don't|do not|stop|cancel|wait|hold on|not yet|don't (?:send|do) (?:it|that))$/.test(t)) return 'no';
  return null;
}

/** True when all that was said is the app's name. */
export function onlyName(said: string): boolean {
  return namesMe(said) && !clean(said.replace(/\bco[- ]?driver\b/gi, ' '));
}

export function namesMe(said: string): boolean {
  return NAME_FIRST.test(said) || /\bco[- ]?driver\b/i.test(said);
}

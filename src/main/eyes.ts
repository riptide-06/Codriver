/** Decides when a look at the screen is worth paying for. Everything here is local and free. */
export const EVERY: Record<'off' | 'relaxed' | 'normal' | 'close', number> = {
  off: Infinity,
  relaxed: 30_000,
  normal: 12_000,
  close: 5_000,
};

export interface Look {
  now: number;
  lastGlance: number;
  /** Share of the screen that differs from the last frame Claude saw. */
  change: number;
  /** How long the picture has been still. */
  stillMs: number;
  /** How long since it was last still, for video and animations. */
  busyMs: number;
  every: number;
  /** 1 normally, more when the week's fuel is low, Infinity when it is gone. */
  pace: number;
  idleMs: number;
  inTurn: boolean;
  eyesClosed: boolean;
}

export const MIN_CHANGE = 0.004; // about 20 of 5,184 cells, so a ticking clock never counts
export const SETTLED = 700;
export const MAX_BUSY = 8_000;
export const ASLEEP = 3 * 60_000;

export function shouldGlance(l: Look): boolean {
  if (l.inTurn || l.eyesClosed || l.idleMs > ASLEEP) return false;
  const wait = l.every * l.pace;
  if (!Number.isFinite(wait) || l.now - l.lastGlance < wait) return false;
  if (l.change < MIN_CHANGE) return false;
  return l.stillMs >= SETTLED || l.busyMs >= MAX_BUSY;
}

/** The first private word found in any open window title, or null. */
export function privateWindow(titles: string[], words: string[]): string | null {
  for (const w of words) {
    const needle = w.trim().toLowerCase();
    if (needle && titles.some((t) => t.toLowerCase().includes(needle))) return w.trim();
  }
  return null;
}

/** A running text log of what was on screen. Cheap to resend, unlike pictures. */
export class Journal {
  private notes: { at: number; note: string }[] = [];
  add(note: string, at = Date.now()): void {
    const n = note.trim();
    if (!n || this.notes.at(-1)?.note === n) return;
    this.notes.push({ at, note: n });
    if (this.notes.length > 40) this.notes.shift();
  }
  tail(n: number, now = Date.now()): string {
    return this.notes
      .slice(-n)
      .map((e) => `${ago(now - e.at)}: ${e.note}`)
      .join('\n');
  }
  clear(): void {
    this.notes = [];
  }
}

function ago(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
}

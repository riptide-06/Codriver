import { createRequire } from 'node:module';
import { clipboard, screen, shell } from 'electron';
import { execFile } from 'node:child_process';
import type { Action, Ghost, Settings } from '../shared/types';
import type { Desk } from './desk';
import { chord } from './keys';
import type { You } from './you';

const robot = createRequire(import.meta.url)('robotjs') as typeof import('robotjs');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Thrown when you stop it. The turn ends right there. */
export class TookOver extends Error {}

/** Longest time its pointer takes to cross the screen. */
const TRAVEL: Record<Settings['cursor'], [least: number, most: number]> = { slow: [700, 1500], normal: [420, 950], fast: [160, 380] };
const BUSY = 'They are using the mouse and keyboard right now. Wait a moment, then try this step again.';

interface Spot {
  /** Where its pointer is, in the units the overlay draws in. */
  dip: { x: number; y: number };
  /** The same place in the units the system's mouse uses. */
  real: { x: number; y: number };
}

/**
 * The app's own hands. It has a pointer of its own, drawn on top of the screen, and your real
 * mouse and keyboard stay yours. A click is done in the background where the app under it allows
 * that. Where it does not, the real pointer is borrowed for a few milliseconds while your hands
 * are still, and put back exactly where it was.
 */
export class Hands {
  private spot: Spot | null = null;
  private held: { x: number; y: number } | null = null;
  private stop: AbortSignal | null = null;
  /** The window it is working in, and the one you were in when it last took the keyboard. */
  private work: number | null = null;
  private home: number | null = null;
  /** A box that was picked in the background and still needs a real click before keys can reach it. */
  private unfocused: Spot | null = null;
  private hide: NodeJS.Timeout | null = null;

  constructor(
    private display: () => Electron.Display,
    private cursor: () => Settings['cursor'],
    private ghost: (g: Ghost) => void,
    private you: You,
    private desk: Desk,
  ) {
    robot.setMouseDelay(1);
    robot.setKeyboardDelay(1);
  }

  begin(): void {
    if (this.hide) clearTimeout(this.hide);
    this.hide = null;
  }

  end(): void {
    if (this.held) {
      this.you.hold();
      robot.mouseToggle('up');
      robot.moveMouse(this.held.x, this.held.y);
      this.you.release();
      this.held = null;
    }
    this.unfocused = null;
    void this.giveBack(true);
    this.ghost({ t: 'label', text: '' });
    this.hide ??= setTimeout(() => {
      this.hide = null;
      this.spot = null;
      this.ghost({ t: 'hide' });
    }, 90_000);
  }

  private alive(): void {
    if (this.stop?.aborted) throw new TookOver();
  }

  /** Frame pixels to screen positions. */
  toScreen(x: number, y: number, frame: { w: number; h: number }): Spot {
    const b = this.display().bounds;
    const cx = Math.min(Math.max(x, 0), frame.w - 1);
    const cy = Math.min(Math.max(y, 0), frame.h - 1);
    const dip = { x: Math.round(b.x + ((cx + 0.5) * b.width) / frame.w), y: Math.round(b.y + ((cy + 0.5) * b.height) / frame.h) };
    return { dip, real: process.platform === 'win32' ? screen.dipToScreenPoint(dip) : dip };
  }

  /** Moves its own pointer. Yours does not move. */
  private async glide(x: number, y: number, frame: { w: number; h: number }): Promise<Spot> {
    const to = this.toScreen(x, y, frame);
    const b = this.display().bounds;
    if (this.hide) clearTimeout(this.hide);
    this.hide = null;
    if (!this.spot) {
      // It comes up from the strip at the bottom, so you see where it started.
      const from = { x: Math.round(b.width / 2), y: b.height - 90 };
      this.ghost({ t: 'go', x: from.x, y: from.y, ms: 0 });
      this.spot = { dip: { x: b.x + from.x, y: b.y + from.y }, real: to.real };
    }
    const far = Math.hypot(to.dip.x - this.spot.dip.x, to.dip.y - this.spot.dip.y);
    const [least, most] = TRAVEL[this.cursor()];
    // About 900 points a second, never so quick that the eye loses it.
    const ms = far < 2 ? 0 : Math.round(Math.min(most, Math.max(least, (far / 900) * 1000)));
    this.ghost({ t: 'go', x: to.dip.x - b.x, y: to.dip.y - b.y, ms });
    this.spot = to;
    for (const until = Date.now() + ms; Date.now() < until; ) {
      this.alive();
      await sleep(Math.min(25, Math.max(1, until - Date.now())));
    }
    this.alive();
    return to;
  }

  /** Waits for a moment when your hands are off the mouse and keyboard. */
  private async gap(): Promise<void> {
    for (const until = Date.now() + 8000; !this.you.idle(); ) {
      this.alive();
      if (Date.now() > until) throw new Error(BUSY);
      await sleep(30);
    }
  }

  /** Uses the real pointer for a moment and puts it back where your hand left it. */
  private async borrow(at: { x: number; y: number }, fn: () => Promise<void> | void): Promise<void> {
    await this.gap();
    const back = robot.getMousePos();
    this.you.hold();
    try {
      robot.moveMouse(at.x, at.y);
      await sleep(12);
      await fn();
      await sleep(10);
    } finally {
      robot.moveMouse(back.x, back.y);
      this.you.release();
    }
  }

  private async realClick(s: Spot, button: 'left' | 'right' | 'middle', count: number, mods: string[]): Promise<void> {
    const before = await this.desk.front();
    await this.borrow(s.real, () => {
      for (const m of mods) robot.keyToggle(m, 'down');
      try {
        for (let i = 0; i < Math.floor(count / 2); i++) robot.mouseClick(button, true);
        if (count % 2) robot.mouseClick(button, false);
      } finally {
        for (const m of mods) robot.keyToggle(m, 'up');
      }
    });
    this.unfocused = null;
    this.work = (await this.desk.at(s.real.x, s.real.y)) ?? this.work;
    if (before && this.work && before !== this.work) this.home = before;
    await this.giveBack(false);
  }

  /** Makes sure keys will land in the window it is working in, not in yours. */
  private async toWork(): Promise<void> {
    if (this.unfocused) {
      const s = this.unfocused;
      this.unfocused = null;
      return this.realClick(s, 'left', 1, []);
    }
    if (!this.work) return;
    const front = await this.desk.front();
    if (!front || front === this.work) return;
    await this.gap();
    this.home = front;
    await this.desk.focus(this.work);
    await sleep(40);
  }

  /**
   * Hands the keyboard back to your window. Right away if you were typing a moment ago.
   * Otherwise at the end of its turn, because taking it back mid-job can close the menu it just opened.
   */
  private async giveBack(turnOver: boolean): Promise<void> {
    const home = this.home;
    if (!home || !this.work || (!turnOver && !this.you.typedLately(4000))) return;
    if (turnOver) this.home = null;
    if ((await this.desk.front()) === this.work) await this.desk.focus(home);
  }

  /** `signal` belongs to the turn. Once it fires, this step ends where it is. */
  async perform(a: Action, frame: { w: number; h: number }, signal: AbortSignal | null): Promise<string> {
    this.stop = signal;
    this.alive();
    switch (a.kind) {
      case 'move':
        await this.glide(a.x, a.y, frame);
        return 'moved';
      case 'click': {
        const s = a.x !== undefined && a.y !== undefined ? await this.glide(a.x, a.y, frame) : this.spot;
        if (!s) throw new Error('Say where to click.');
        const mods = (a.mods ?? []).map((m) => chord(m).mods[0]).filter((m): m is string => !!m);
        this.ghost({ t: 'click', count: a.count });
        if (a.button === 'left' && a.count === 1 && !mods.length && !this.held) {
          const r = await this.desk.click(s.real.x, s.real.y);
          if (r.ok) {
            this.work = r.hwnd ?? this.work;
            this.unfocused = r.how === 'field' ? s : null;
            return r.how === 'field' ? 'clicked the box' : `clicked${r.name ? ` "${r.name}"` : ''}`;
          }
        }
        await this.realClick(s, a.button, a.count, mods);
        return a.count > 1 ? `clicked ${a.count} times` : 'clicked';
      }
      case 'drag': {
        const from = await this.glide(a.x, a.y, frame);
        const to = this.toScreen(a.x2, a.y2, frame);
        const b = this.display().bounds;
        this.ghost({ t: 'go', x: to.dip.x - b.x, y: to.dip.y - b.y, ms: 260 });
        this.spot = to;
        // A drag needs the real pointer the whole way.
        await this.borrow(from.real, async () => {
          robot.mouseToggle('down');
          try {
            for (let i = 1; i <= 20; i++) {
              this.alive();
              robot.moveMouse(Math.round(from.real.x + ((to.real.x - from.real.x) * i) / 20), Math.round(from.real.y + ((to.real.y - from.real.y) * i) / 20));
              await sleep(12);
            }
            await sleep(40);
          } finally {
            robot.mouseToggle('up');
          }
        });
        return 'dragged';
      }
      case 'down': {
        if (!this.spot) throw new Error('Move to a place first.');
        await this.gap();
        this.held = robot.getMousePos();
        this.you.hold();
        robot.moveMouse(this.spot.real.x, this.spot.real.y);
        robot.mouseToggle('down');
        this.you.release();
        return 'holding the button';
      }
      case 'up': {
        const back = this.held;
        this.held = null;
        this.you.hold();
        if (this.spot && back) robot.moveMouse(this.spot.real.x, this.spot.real.y);
        robot.mouseToggle('up');
        if (back) robot.moveMouse(back.x, back.y);
        this.you.release();
        return 'released the button';
      }
      case 'scroll': {
        const notch = process.platform === 'win32' ? 120 : process.platform === 'darwin' ? 40 : 1;
        const [dx, dy] = { up: [0, 1], down: [0, -1], left: [1, 0], right: [-1, 0] }[a.dir] as [number, number];
        const turns = Math.min(50, Math.max(1, Math.round(a.amount)));
        if (a.x === undefined || a.y === undefined) {
          // No place given means "where I am looking", which is under your own pointer.
          this.you.hold();
          try {
            for (let i = 0; i < turns; i++) {
              this.alive();
              robot.scrollMouse(dx * notch, dy * notch);
              await sleep(14);
            }
          } finally {
            this.you.release();
          }
          return `scrolled ${a.dir}`;
        }
        const s = await this.glide(a.x, a.y, frame);
        await this.borrow(s.real, async () => {
          for (let i = 0; i < turns; i++) {
            robot.scrollMouse(dx * notch, dy * notch);
            await sleep(3);
          }
        });
        return `scrolled ${a.dir}`;
      }
      case 'type': {
        this.ghost({ t: 'label', text: 'typing' });
        try {
          if (this.unfocused && (await this.desk.type(a.text))) return `typed ${a.text.length} characters`;
          await this.toWork();
          await this.gap();
          this.you.hold();
          try {
            await this.write(a.text);
          } finally {
            this.you.release();
          }
          await this.giveBack(false);
        } finally {
          this.ghost({ t: 'label', text: '' });
        }
        return `typed ${a.text.length} characters`;
      }
      case 'key': {
        const c = chord(a.combo);
        await this.toWork();
        await this.gap();
        this.you.hold();
        try {
          for (let i = 0; i < Math.min(100, a.repeat ?? 1); i++) {
            this.alive();
            if (c.key) robot.keyTap(c.key, c.mods);
            else for (const m of c.mods) robot.keyTap(m);
            await sleep(18);
          }
        } finally {
          this.you.release();
        }
        await this.giveBack(false);
        return `pressed ${a.combo}`;
      }
      case 'hold': {
        const c = chord(a.combo);
        const keys = [...c.mods, ...(c.key ? [c.key] : [])];
        await this.toWork();
        await this.gap();
        this.you.hold();
        for (const k of keys) robot.keyToggle(k, 'down');
        try {
          const until = Date.now() + Math.min(10, a.seconds) * 1000;
          while (Date.now() < until) {
            this.alive();
            await sleep(30);
          }
        } finally {
          for (const k of keys.reverse()) robot.keyToggle(k, 'up');
          this.you.release();
        }
        return `held ${a.combo}`;
      }
      case 'wait': {
        const until = Date.now() + Math.min(20, a.seconds) * 1000;
        while (Date.now() < until) {
          this.alive();
          await sleep(50);
        }
        return 'waited';
      }
      case 'open':
        await openTarget(a.target);
        this.work = null;
        this.unfocused = null;
        return `opened ${a.target}`;
    }
  }

  /**
   * Types the way a person does: real key presses, a steady pace with a little give, a breath after a
   * sentence, and now and then a wrong letter that gets backspaced and fixed. Line breaks and letters
   * the keyboard cannot type directly are pasted, because a typed Enter would send half a message in a chat box.
   */
  private async write(text: string): Promise<void> {
    const pace = { slow: 70, normal: 34, fast: 11 }[this.cursor()];
    const prose = text.length >= 60;
    let sinceSlip = 0;
    let nextSlip = 45 + Math.random() * 70;
    for (const piece of text.match(/\n+|[^\S\n]+|\S+/g) ?? []) {
      this.alive();
      if (piece.startsWith('\n') || /[^\x20-\x7e]/.test(piece)) {
        await this.paste(piece);
        continue;
      }
      // Only ever in an ordinary lower-case word, never in a number, a name, an address or code.
      const slipAt = prose && sinceSlip > nextSlip && /^[a-z]{4,}$/.test(piece) ? 1 + Math.floor(Math.random() * (piece.length - 2)) : -1;
      for (let i = 0; i < piece.length; i++) {
        this.alive();
        if (i === slipAt) {
          robot.typeString(neighbour(piece[i]!));
          await sleep(pace * 5);
          robot.keyTap('backspace');
          await sleep(pace * 3);
          sinceSlip = 0;
          nextSlip = 45 + Math.random() * 70;
        }
        robot.typeString(piece[i]!);
        await sleep(pace * (0.6 + Math.random() * 0.8));
      }
      sinceSlip += piece.length;
      if (/[.!?]$/.test(piece)) await sleep(pace * 6);
      else if (/[,;:]$/.test(piece)) await sleep(pace * 2.5);
    }
  }

  private async paste(text: string): Promise<void> {
    const before = await clipboard.readText();
    try {
      await clipboard.writeText(text);
      await sleep(40);
      robot.keyTap('v', process.platform === 'darwin' ? 'command' : 'control');
      await sleep(180);
    } finally {
      await clipboard.writeText(before);
    }
  }
}

/** The key next door, for a believable slip of the finger. */
function neighbour(ch: string): string {
  const rows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
  for (const r of rows) {
    const i = r.indexOf(ch);
    if (i >= 0) return r[i + 1] ?? r[i - 1]!;
  }
  return ch;
}

/** Web addresses open in your browser, names open as apps. Nothing here goes through a shell. */
async function openTarget(target: string): Promise<void> {
  if (/^https?:\/\//i.test(target)) return shell.openExternal(new URL(target).href);
  if (!/^[\w .+()-]{1,60}$/.test(target)) throw new Error('That is not an app name or a web address.');
  const run = (cmd: string, args: string[]) =>
    new Promise<void>((ok, bad) => execFile(cmd, args, { timeout: 8000 }, (e) => (e ? bad(new Error(`I could not open ${target}`)) : ok())));
  if (process.platform === 'darwin') return run('open', ['-a', target]);
  if (process.platform === 'win32') return run('powershell', ['-NoProfile', '-Command', 'Start-Process', '-FilePath', `'${target}'`]);
  return run('gtk-launch', [target.toLowerCase()]);
}

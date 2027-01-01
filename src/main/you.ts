import { createRequire } from 'node:module';

/**
 * Knows when your own hands are on the mouse or keyboard, so the app can work in the gaps
 * instead of fighting you for them. It only keeps timestamps. No key or position is ever stored.
 */
export class You {
  /** False if the system would not let us listen. Then only mouse movement is known. */
  ok = false;
  private moved = 0;
  private keyed = 0;
  private buttons = 0;
  private held = new Map<number, number>();
  private holding = 0;
  private quietUntil = 0;
  private esc = 0;
  private hook: { stop(): void } | null = null;
  private poll: NodeJS.Timeout | null = null;

  constructor(onStop: () => void, pos: () => { x: number; y: number }) {
    try {
      const { uIOhook, UiohookKey } = createRequire(import.meta.url)('uiohook-napi') as typeof import('uiohook-napi');
      uIOhook.on('mousemove', () => {
        if (!this.ours()) this.moved = Date.now();
      });
      uIOhook.on('wheel', () => {
        if (!this.ours()) this.moved = Date.now();
      });
      uIOhook.on('mousedown', () => {
        if (this.ours()) return;
        this.buttons++;
        this.moved = Date.now();
      });
      uIOhook.on('mouseup', () => {
        this.buttons = Math.max(0, this.buttons - 1);
      });
      uIOhook.on('keydown', (e) => {
        if (this.ours()) return;
        const now = Date.now();
        this.keyed = now;
        this.held.set(e.keycode, now);
        if (e.keycode !== UiohookKey.Escape) return void (this.esc = 0);
        // Esc twice stops everything. Once is left alone, because you need Esc for your own work.
        if (now - this.esc < 600) {
          this.esc = 0;
          onStop();
        } else this.esc = now;
      });
      uIOhook.on('keyup', (e) => {
        this.held.delete(e.keycode);
      });
      uIOhook.start();
      this.hook = uIOhook;
      this.ok = true;
    } catch {
      let last = pos();
      this.poll = setInterval(() => {
        const p = pos();
        if ((p.x !== last.x || p.y !== last.y) && !this.ours()) this.moved = Date.now();
        last = p;
      }, 40);
    }
  }

  private ours(): boolean {
    return this.holding > 0 || Date.now() < this.quietUntil;
  }

  /** Call around anything the app does with the real mouse or keyboard, so it is not mistaken for you. */
  hold(): void {
    this.holding++;
  }
  release(): void {
    this.holding = Math.max(0, this.holding - 1);
    this.quietUntil = Date.now() + 150;
  }

  /** True when your hands are off both for a moment. */
  idle(): boolean {
    const now = Date.now();
    for (const [k, t] of this.held) if (now - t > 5000) this.held.delete(k);
    return now - this.moved > 160 && this.buttons === 0 && this.held.size === 0 && now - this.keyed > 350;
  }

  typedLately(ms: number): boolean {
    return Date.now() - this.keyed < ms;
  }

  close(): void {
    this.hook?.stop();
    if (this.poll) clearInterval(this.poll);
  }
}

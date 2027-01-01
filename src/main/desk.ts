import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface SoftClick {
  ok: boolean;
  /** What was done instead of a mouse click: invoke, toggle, select, expand or field. */
  how?: string;
  name?: string;
  hwnd?: number;
  why?: string;
}

/**
 * Windows only. A small helper that presses buttons and fills boxes through the accessibility
 * layer, so the real mouse and keyboard stay with you. Everything here may fail, and when it
 * does the caller falls back to borrowing the real pointer for a moment.
 */
export class Desk {
  ok = false;
  note = 'Not Windows';
  private p: ChildProcess | null = null;
  private n = 0;
  private waiting = new Map<number, (r: Record<string, unknown>) => void>();
  /** A press that has not answered yet. Some buttons open a dialog and only answer once it closes. */
  private stuck = 0;

  constructor(script: string, pid: number, private log: (kind: string, data?: unknown) => void) {
    if (process.platform !== 'win32') return;
    this.note = 'Starting';
    try {
      this.p = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, String(pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      this.note = e instanceof Error ? e.message : String(e);
      return;
    }
    this.p.on('error', (e) => this.down(e.message));
    this.p.on('exit', () => this.down('The helper stopped'));
    this.p.stderr?.on('data', (d) => log('desk-stderr', String(d).slice(0, 300)));
    createInterface({ input: this.p.stdout! }).on('line', (line) => {
      try {
        const r = JSON.parse(line) as Record<string, unknown>;
        const id = Number(r.id);
        if (id === this.stuck) this.stuck = 0;
        this.waiting.get(id)?.(r);
        this.waiting.delete(id);
      } catch {
        /* not ours */
      }
    });
    void this.call({ op: 'hello' }, 15_000).then((r) => {
      this.ok = r.ok === true && r.native === true;
      this.note = this.ok ? (r.uia === true ? 'Working' : 'No accessibility layer, so clicks borrow the pointer') : String(r.why ?? 'The helper did not start');
      log('desk', { ok: this.ok, uia: r.uia, note: this.note });
      this.soft = this.ok && r.uia === true;
    });
  }

  /** Whether buttons can be pressed without the mouse. */
  soft = false;

  private down(why: string): void {
    this.ok = this.soft = false;
    this.note = why;
    for (const done of this.waiting.values()) done({ ok: false, why });
    this.waiting.clear();
  }

  private call(m: Record<string, unknown>, ms = 1500): Promise<Record<string, unknown>> {
    const p = this.p;
    if (!p?.stdin?.writable) return Promise.resolve({ ok: false, why: this.note });
    const id = ++this.n;
    return new Promise((done) => {
      const t = setTimeout(() => {
        this.waiting.delete(id);
        done({ ok: false, why: 'timeout', late: true });
      }, ms);
      this.waiting.set(id, (r) => {
        clearTimeout(t);
        done(r);
      });
      // Plain ASCII on the wire, so the text survives whatever code page the console is in.
      p.stdin!.write(`${JSON.stringify({ id, ...m }).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`);
    });
  }

  private get free(): boolean {
    return this.ok && !this.stuck;
  }

  /** The window that has the keyboard right now. */
  async front(): Promise<number | null> {
    if (!this.free) return null;
    const r = await this.call({ op: 'front' });
    return r.ok === true ? Number(r.hwnd) : null;
  }

  /** The top-level window under a point. */
  async at(x: number, y: number): Promise<number | null> {
    if (!this.free) return null;
    const r = await this.call({ op: 'at', x, y });
    return r.ok === true ? Number(r.hwnd) : null;
  }

  async focus(hwnd: number): Promise<boolean> {
    if (!this.free) return false;
    return (await this.call({ op: 'focus', hwnd })).ok === true;
  }

  /** Presses what is at this point without touching the mouse. ok false means "use the real pointer". */
  async click(x: number, y: number): Promise<SoftClick> {
    if (!this.free || !this.soft) return { ok: false };
    const id = this.n + 1;
    const r = await this.call({ op: 'click', x, y });
    if (r.late) {
      // It was most likely pressed and a dialog is holding the answer. Pressing again would do it twice.
      this.stuck = id;
      this.log('desk-slow-click');
      return { ok: true, how: 'invoke' };
    }
    return r as unknown as SoftClick;
  }

  /** Fills the box that the last click landed on, if it was empty. */
  async type(text: string): Promise<boolean> {
    if (!this.free || !this.soft) return false;
    return (await this.call({ op: 'type', text })).ok === true;
  }

  close(): void {
    this.p?.kill();
    this.p = null;
  }
}

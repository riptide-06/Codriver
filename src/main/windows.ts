import { BrowserWindow, screen, type BrowserWindowConstructorOptions } from 'electron';
import { join } from 'node:path';

const ui = (name: string) => join(import.meta.dirname, 'ui', `${name}.html`);

function make(name: string, o: BrowserWindowConstructorOptions): BrowserWindow {
  const w = new BrowserWindow({
    show: false,
    title: 'Codriver',
    ...o,
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, ...o.webPreferences },
  });
  // These windows only ever show our own files.
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  void w.loadFile(ui(name));
  return w;
}

/** Floats over everything, does not steal focus, and stays out of screenshots where the system allows it. */
function float(name: string, o: BrowserWindowConstructorOptions, level: 'floating' | 'screen-saver'): BrowserWindow {
  const w = make(name, {
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    ...o,
  });
  w.setAlwaysOnTop(true, level);
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  w.setContentProtection(true);
  return w;
}

export const STRIP = { w: 700, h: 60, open: 430 };

export class Windows {
  /** Hidden. Holds the microphone, the screen stream and the speaker. */
  readonly sensor = make('sensor', { width: 320, height: 200 });
  readonly strip = float('strip', { width: STRIP.w, height: STRIP.h }, 'screen-saver');
  readonly overlay = float('overlay', { focusable: false }, 'screen-saver');
  readonly ask = float('ask', { width: 480, height: 230 }, 'screen-saver');
  /** Its latest reply, shown above the closed strip so you can read it without opening anything. */
  readonly bubble = float('bubble', { width: 560, height: 120, focusable: false }, 'screen-saver');
  private bubbleTimer: NodeJS.Timeout | null = null;
  settings: BrowserWindow | null = null;
  private expanded = false;

  constructor(private display: () => Electron.Display) {
    this.overlay.setIgnoreMouseEvents(true);
    this.bubble.setIgnoreMouseEvents(true);
    this.place();
    screen.on('display-metrics-changed', () => this.place());
    screen.on('display-removed', () => this.place());
    this.strip.once('ready-to-show', () => this.strip.showInactive());
    this.overlay.once('ready-to-show', () => this.overlay.showInactive());
  }

  place(): void {
    const d = this.display();
    this.overlay.setBounds(d.bounds);
    const a = d.workArea;
    const h = this.expanded ? STRIP.open : STRIP.h;
    const w = Math.min(STRIP.w, a.width - 24);
    this.strip.setBounds({ x: Math.round(a.x + (a.width - w) / 2), y: a.y + a.height - h - 14, width: w, height: h });
    const [aw, ah] = this.ask.getSize() as [number, number];
    this.ask.setBounds({ x: Math.round(a.x + (a.width - aw) / 2), y: a.y + a.height - STRIP.h - ah - 30, width: aw, height: ah });
  }

  /** Shows a reply for `ms`, sized to its text. An empty text hides it. */
  say(text: string, ms = 30_000): void {
    if (this.bubble.isDestroyed()) return;
    if (this.bubbleTimer) clearTimeout(this.bubbleTimer);
    this.bubbleTimer = null;
    if (!text || this.expanded) return this.bubble.hide();
    const a = this.display().workArea;
    const w = Math.min(560, a.width - 24);
    // About 62 letters to a line at this width. A long reply shows its latest lines here and stays whole in the open strip.
    const lines = Math.min(7, Math.max(1, Math.ceil(text.length / 62)));
    const h = 34 + lines * 22;
    const askUp = this.ask.isVisible() ? this.ask.getSize()[1]! + 12 : 0;
    const to = { x: Math.round(a.x + (a.width - w) / 2), y: a.y + a.height - STRIP.h - 14 - 10 - h - askUp, width: w, height: h };
    const now = this.bubble.getBounds();
    if (now.x !== to.x || now.y !== to.y || now.width !== to.width || now.height !== to.height) this.bubble.setBounds(to);
    this.to(this.bubble, 'bubble', text);
    if (!this.bubble.isVisible()) this.bubble.showInactive();
    this.bubbleTimer = setTimeout(() => !this.bubble.isDestroyed() && this.bubble.hide(), ms);
  }

  /** Sends to one window, and never throws when that window is already gone. */
  to(w: BrowserWindow, channel: string, data: unknown): void {
    try {
      if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, data);
    } catch {
      /* quitting */
    }
  }

  expand(open: boolean): void {
    this.expanded = open;
    if (open) this.say('');
    this.place();
    if (open) this.strip.focus();
  }

  openSettings(): void {
    if (this.settings) return this.settings.focus();
    this.settings = make('settings', { width: 780, height: 720, minWidth: 620, minHeight: 480, title: 'Codriver settings', backgroundColor: '#111318', autoHideMenuBar: true });
    this.settings.once('ready-to-show', () => this.settings?.show());
    this.settings.on('closed', () => (this.settings = null));
  }

  all(): BrowserWindow[] {
    return [this.sensor, this.strip, this.overlay, this.ask, this.bubble, ...(this.settings ? [this.settings] : [])].filter((w) => !w.isDestroyed());
  }

  send(channel: string, data: unknown): void {
    // Windows are already gone by the time the app is quitting.
    for (const w of this.all()) if (w !== this.sensor) this.to(w, channel, data);
  }
}

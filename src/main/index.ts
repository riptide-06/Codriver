import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { app, desktopCapturer, globalShortcut, ipcMain, Menu, MessageChannelMain, nativeImage, screen, session as chromium, shell, systemPreferences, Tray, utilityProcess, dialog } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import type { Frame, Mode, Settings } from '../shared/types';
import { ApiBrain } from './brain/api';
import { PlanBrain } from './brain/plan';
import { dev, devLog } from './dev';
import { Fuel, type Ledger } from './fuel';
import { Desk } from './desk';
import { Hands } from './hands';
import { Session } from './session';
import { clearKey, loadKey, loadSettings, saveKey, saveSettings } from './settings';
import type { FromVoice, ToVoice } from './voice-process';
import { fetchVoices, voicesMissing } from './voices';
import { Windows } from './windows';
import { planEnv } from './brain/plan';
import { You } from './you';

if (!app.requestSingleInstanceLock()) app.quit();
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const HOTKEYS = { pause: 'CommandOrControl+Shift+Space', mute: 'CommandOrControl+Shift+M', wheel: 'CommandOrControl+Shift+D', stop: 'CommandOrControl+Shift+Backspace', quit: 'Control+Shift+Q' };

void app.whenReady().then(async () => {
  const data = app.getPath('userData');
  mkdirSync(data, { recursive: true });
  let settings: Settings = { ...loadSettings(data), ...dev?.settings };

  const ledgerFile = join(data, 'fuel.json');
  let ledger: Ledger = { days: {} };
  try {
    ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
  } catch {
    /* first run */
  }
  const fuel = new Fuel(ledger, () => settings, (l) => {
    writeFileSync(`${ledgerFile}.new`, JSON.stringify(l));
    renameSync(`${ledgerFile}.new`, ledgerFile);
  });

  let display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const theDisplay = () => screen.getAllDisplays().find((d) => d.id === display.id) ?? (display = screen.getPrimaryDisplay());

  // Only the hidden sensor window may use the microphone or see the screen.
  const isSensor = (wc: Electron.WebContents | null) => !!wc && wc.id === win.sensor.webContents.id;
  chromium.defaultSession.setPermissionRequestHandler((wc, what, done) => done(isSensor(wc) && (what === 'media' || what === 'display-capture')));
  chromium.defaultSession.setPermissionCheckHandler((wc, what) => isSensor(wc) && what === 'media');
  chromium.defaultSession.setDisplayMediaRequestHandler((_req, done) => {
    void desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((list) => {
        const s = list.find((x) => x.display_id === String(theDisplay().id)) ?? list[0];
        if (s) done({ video: s });
        else done({});
      })
      .catch(() => done({}));
  });

  const win = new Windows(theDisplay);
  const voice = utilityProcess.fork(join(import.meta.dirname, 'voice-process.js'), [], { serviceName: 'Codriver voice' });
  const plan = new PlanBrain(
    () => settings,
    (r) => {
      devLog('plan-limits', r);
      fuel.planReport({ status: r.isUsingOverage || r.overageInUse ? 'rejected' : r.status, rateLimitType: r.rateLimitType, utilization: r.utilization, resetsAt: r.resetsAt });
      if (r.isUsingOverage || r.overageInUse) {
        // Past the plan's limit Claude Code can start spending paid extra usage. This app never does.
        void it.halt();
        it.notice('Your plan ran out and Claude started using paid extra usage, so I stopped.');
      }
      it.refresh();
    },
    dev?.planEnv ? () => dev!.planEnv! : undefined,
  );
  const you = new You(() => it.stopKey(), () => screen.getCursorScreenPoint());
  const desk = new Desk(join(import.meta.dirname, 'helper.ps1'), process.pid, devLog);
  devLog('you', { listening: you.ok });
  const hands: Hands = new Hands(theDisplay, () => settings.cursor, (g) => win.to(win.overlay, 'ghost', g), you, desk);
  const it = new Session({ win, hands, fuel, voice, plan, cfg: () => settings, update, display: theDisplay, log: devLog });

  const connect = () => {
    const key = dev?.apiKey ?? loadKey(data);
    it.api = key ? new ApiBrain(key, () => settings, dev?.apiBase) : null;
  };
  connect();

  function update(p: Partial<Settings>): void {
    const before = settings;
    settings = { ...settings, ...p };
    if (!dev) saveSettings(data, settings);
    if (before.planModel !== settings.planModel || before.effort !== settings.effort || before.userName !== settings.userName) plan.close();
    if (before.ear !== settings.ear) startVoice();
    if (before.frosted !== settings.frosted) {
      sendDisplay();
      if (!settings.frosted) for (const w of [win.strip, win.ask, win.bubble]) win.to(w, 'backdrop', { url: '', light: 0 });
    }
    it.setMuted(it.muted);
    win.send('settings', settings);
  }

  // ---- voice

  const health = { ear: 'Starting', missing: [] as string[] };
  // An installed app cannot write inside itself, so its models live with its settings.
  const voiceDir = dev?.voiceDir ?? (app.isPackaged ? join(data, 'voices') : ([join(app.getAppPath(), 'voices'), join(data, 'voices')].find(existsSync) ?? join(app.getAppPath(), 'voices')));
  let fetching = false;
  /** First launch: get the speech models without sending anyone to a terminal. */
  function getVoices(): void {
    if (fetching || dev?.voiceDir || process.env.CODRIVER_SMOKE || !voicesMissing(voiceDir)) return;
    fetching = true;
    fetchVoices(voiceDir, (text) => it.progress(text))
      .then(() => {
        it.progress('Speech is ready.');
        startVoice();
      })
      .catch((e) => it.progress(`${e instanceof Error ? e.message : String(e)} Check the connection and start Codriver again. You can type in the meantime.`))
      .finally(() => (fetching = false));
  }
  function startVoice(): void {
    const { port1, port2 } = new MessageChannelMain();
    health.missing = [];
    voice.postMessage({ t: 'init', dir: voiceDir, ear: settings.ear, threads: Math.min(4, Math.max(1, cpus().length - 1)) } satisfies ToVoice, [port1]);
    win.sensor.webContents.postMessage('voice-port', null, [port2]);
  }
  voice.on('message', (m: FromVoice) => {
    if (m.t === 'ready') health.ear = m.ear;
    if (m.t === 'missing') {
      health.missing.push(m.what);
      if (!fetching && !voicesMissing(voiceDir)) it.notice(`Could not load ${m.what}. You can type in the meantime.`);
      getVoices();
    }
    if (m.t === 'ready' || m.t === 'missing') devLog('voice', m);
    it.onVoice(m);
  });

  // ---- the sensor window

  // Linux cannot keep our own windows out of the capture, so the glass would end up blurring a picture of itself.
  const frostable = process.platform !== 'linux' || process.env.CODRIVER_FROST === '1';
  let frostLogged = '';
  const sendDisplay = () => {
    const d = theDisplay();
    const part = (w: Electron.BrowserWindow, pad: number) => {
      const s = w.getBounds();
      return { x: (s.x - pad - d.bounds.x) / d.bounds.width, y: (s.y - pad - d.bounds.y) / d.bounds.height, w: (s.width + 2 * pad) / d.bounds.width, h: (s.height + 2 * pad) / d.bounds.height };
    };
    win.sensor.webContents.send('display', {
      mask: part(win.strip, 0),
      // What is behind each glass window, with a margin for the blur to draw on.
      panes: frostable && settings.frosted ? [{ name: 'strip', ...part(win.strip, 24) }, ...(win.ask.isVisible() ? [{ name: 'ask', ...part(win.ask, 24) }] : []), ...(win.bubble.isVisible() ? [{ name: 'bubble', ...part(win.bubble, 24) }] : [])] : [],
    });
  };
  win.bubble.on('show', sendDisplay);
  win.bubble.on('hide', sendDisplay);
  win.ask.on('show', sendDisplay);
  win.ask.on('hide', sendDisplay);
  win.strip.on('moved', sendDisplay);
  ipcMain.on('backdrop', (_e, b: { name: string; url: string; light: number }) => {
    if (b.url && !frostLogged.includes(b.name)) {
      frostLogged += b.name;
      devLog('backdrop', { name: b.name, bytes: b.url.length, light: Number(b.light.toFixed(2)) });
    }
    win.to(b.name === 'ask' ? win.ask : b.name === 'bubble' ? win.bubble : win.strip, 'backdrop', { url: b.url, light: b.light });
  });
  /** Screen capture has to begin from a "click", so the call is marked as one. */
  const startScreen = () => {
    const { size, scaleFactor: k } = theDisplay();
    const px = JSON.stringify({ w: Math.round(size.width * k), h: Math.round(size.height * k) });
    return win.sensor.webContents.executeJavaScript(`window.startScreen(${px})`, true).catch((e) => devLog('screen-error', String(e)));
  };

  screen.on('display-metrics-changed', (_e, d, what) => {
    if (d.id !== theDisplay().id || it.paused || !(what.includes('bounds') || what.includes('scaleFactor'))) return;
    void win.sensor.webContents.executeJavaScript('window.stopScreen()').then(startScreen).catch(() => {});
    sendDisplay();
  });

  // A launch check for the build machine: does the packaged app start, and do its native parts load?
  if (process.env.CODRIVER_SMOKE) {
    setTimeout(() => {
      const load = (name: string) => {
        try {
          createRequire(import.meta.url)(name);
          return 'loaded';
        } catch (e) {
          return e instanceof Error ? e.message.slice(0, 200) : String(e);
        }
      };
      const report = {
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        packaged: app.isPackaged,
        robot: load('robotjs'),
        speech: load('sherpa-onnx-node'),
        hook: you.ok,
        strip: win.strip.isVisible(),
        sensor: !win.sensor.webContents.isCrashed(),
        voice: health,
        voiceDir,
      };
      writeFileSync(process.env.CODRIVER_SMOKE!, JSON.stringify(report, null, 2));
      app.exit(report.robot === 'loaded' && report.speech === 'loaded' && report.strip ? 0 : 1);
    }, 9000);
  }

  ipcMain.on('sensor-ready', () => {
    startVoice();
    getVoices();
    sendDisplay();
    // It never starts watching by itself. You press start.
    if (dev?.autostart) resume();
  });
  ipcMain.on('sensor-state', (_e, s: { screen: boolean; mic: boolean; why: string }) => {
    it.sensor = s;
    devLog('sensor', s);
    it.refresh();
  });
  ipcMain.on('tick', (_e, t: { change: number; moving: boolean }) => it.tick(t));
  ipcMain.on('levels', (_e, l) => win.strip.webContents.send('levels', l));
  ipcMain.on('played', (_e, id: number) => it.played(id));
  ipcMain.on('grabbed', (_e, m: { id: number; data: Frame | null }) => it.grabbed(m.id, m.data));

  // ---- what you do in the windows

  function resume(): void {
    display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    win.place();
    sendDisplay();
    void startScreen();
    it.setPaused(false);
  }
  function pause(): void {
    it.setPaused(true);
    void win.sensor.webContents.executeJavaScript('window.stopScreen()').catch(() => {});
  }
  const toggle = () => (it.paused ? resume() : pause());
  let expanded = false;

  ipcMain.on('toggle', toggle);
  ipcMain.on('stop', () => void it.halt());
  ipcMain.on('mute', () => it.setMuted(!it.muted));
  ipcMain.on('mode', (_e, m: Mode) => it.setMode(m === 'drive' ? 'drive' : 'ride'));
  ipcMain.on('typed', (_e, text: string) => {
    if (it.paused) resume();
    it.heard(String(text).slice(0, 4000), false);
  });
  ipcMain.on('expand', (_e, on: boolean) => {
    expanded = on;
    win.expand(expanded);
    sendDisplay();
  });
  ipcMain.on('answer', (_e, a: { id: number; yes: boolean }) => it.answer(a.id, a.yes));
  ipcMain.on('clear', () => win.overlay.webContents.send('marks', []));
  ipcMain.on('open-settings', () => win.openSettings());
  ipcMain.on('quit', () => app.quit());
  ipcMain.on('open-pane', (_e, pane: string) => {
    const mac = { screen: 'Privacy_ScreenCapture', mic: 'Privacy_Microphone', control: 'Privacy_Accessibility' }[pane];
    if (process.platform === 'darwin' && mac) {
      if (pane === 'control') systemPreferences.isTrustedAccessibilityClient(true);
      void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${mac}`);
    } else if (process.platform === 'win32') void shell.openExternal(pane === 'mic' ? 'ms-settings:privacy-microphone' : 'ms-settings:privacy');
  });

  ipcMain.handle('get-settings', () => ({ settings, hasKey: !!it.api, view: it.view() }));
  ipcMain.handle('set-settings', (_e, p: Partial<Settings>) => {
    update(p);
    return settings;
  });
  ipcMain.handle('set-key', (_e, key: string) => {
    if (key.trim()) saveKey(data, key.trim());
    else clearKey(data);
    connect();
    it.refresh();
    return !!it.api;
  });
  ipcMain.handle('test-credits', async () => {
    if (!it.api) return { ok: false, text: 'Paste a key first.' };
    try {
      const r = await it.api.ping();
      const usd = fuel.add('watch', r.model, r.usage);
      it.refresh();
      return { ok: true, text: `Works. Answered in ${(r.ms / 1000).toFixed(1)} seconds, cost $${usd.toFixed(5)}.` };
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
  });
  ipcMain.handle('test-plan', async () => {
    try {
      const a = await plan.account();
      return a.signedIn ? { ok: true, text: `Signed in (${a.plan}).` } : { ok: false, text: 'Claude Code is not signed in. Press Sign in.' };
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
  });
  // Sign-in belongs to Claude Code. This only starts its own program and opens the page it asks for.
  let signingIn: Promise<{ ok: boolean; text: string }> | null = null;
  ipcMain.handle('sign-in', () => {
    signingIn ??= new Promise<{ ok: boolean; text: string }>((done) => {
      let bin: string;
      try {
        bin = createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude${process.platform === 'win32' ? '.exe' : ''}`);
      } catch {
        return done({ ok: false, text: 'Claude Code is not part of this install.' });
      }
      const p = spawn(bin, ['auth', 'login', '--claudeai'], { env: planEnv(), windowsHide: true });
      let text = '';
      let opened = false;
      const read = (d: Buffer) => {
        text = (text + String(d)).slice(-4000);
        const url = /https:\/\/[^\s"']+/.exec(text)?.[0];
        if (url && !opened && /^https:\/\/([a-z0-9-]+\.)*(claude\.ai|claude\.com|anthropic\.com)\//.test(url)) {
          opened = true;
          void shell.openExternal(url);
        }
      };
      p.stdout.on('data', read);
      p.stderr.on('data', read);
      const give = setTimeout(() => p.kill(), 5 * 60_000);
      p.on('error', (e) => done({ ok: false, text: e.message }));
      p.on('exit', (code) => {
        clearTimeout(give);
        done(code === 0 ? { ok: true, text: 'Signed in. Press Test to check.' } : { ok: false, text: text.trim().split('\n').pop()?.slice(0, 200) || 'Sign-in did not finish.' });
      });
    }).finally(() => (signingIn = null));
    return signingIn;
  });
  ipcMain.handle('health', () => ({
    screen: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') === 'granted' : it.sensor.screen || it.paused,
    mic: process.platform === 'linux' ? it.sensor.mic || it.paused : systemPreferences.getMediaAccessStatus('microphone') === 'granted',
    control: process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : true,
    background: process.platform === 'win32' ? desk.note : 'Windows only. Here it borrows the pointer when your hands are still.',
    stopKey: you.ok,
    voice: fetching ? 'Downloading the speech models, one time' : health.missing.length ? `Missing ${health.missing.join(' and ')}` : `${health.ear}, on this computer`,
    display: it.where(),
    platform: process.platform,
  }));
  ipcMain.handle('try-voice', () => it.speak('Hey. This is how I sound when we work together.'));

  // ---- shortcuts, tray, lifecycle

  globalShortcut.register(HOTKEYS.pause, toggle);
  globalShortcut.register(HOTKEYS.mute, () => it.setMuted(!it.muted));
  globalShortcut.register(HOTKEYS.quit, () => app.quit());
  globalShortcut.register(HOTKEYS.stop, () => it.stopKey());
  globalShortcut.register(HOTKEYS.wheel, () => it.setMode(it.mode === 'drive' ? 'ride' : 'drive'));

  const icon = nativeImage.createFromPath(join(import.meta.dirname, 'ui', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setToolTip('Codriver');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Start or pause', accelerator: HOTKEYS.pause, click: toggle },
      { label: 'Settings', click: () => win.openSettings() },
      { type: 'separator' },
      { label: 'Quit Codriver', click: () => app.quit() },
    ]),
  );

  const firstRun = !dev && !existsSync(join(data, 'settings.json'));
  if (firstRun) {
    win.openSettings();
    if (process.platform === 'darwin') void systemPreferences.askForMediaAccess('microphone');
  }
  app.on('second-instance', () => win.openSettings());
  app.on('window-all-closed', () => {});
  // Once the app is closing its windows are gone, and a late message to one must not become an error box.
  let quitting = false;
  app.on('before-quit', () => (quitting = true));
  process.on('uncaughtException', (e) => {
    if (quitting) return;
    dialog.showErrorBox('Codriver hit an error', e.stack ?? String(e));
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    try {
      hands.end();
    } catch {
      /* the windows are already gone */
    }
    you.close();
    desk.close();
    plan.close();
    voice.kill();
  });
  it.refresh();
  dev?.ready?.({ it, win, fuel });
});

import { desktopCapturer, powerMonitor, screen, systemPreferences, type UtilityProcess } from 'electron';
import type { Action, Frame, Line, Mark, Mode, Phase, Question, Settings, View } from '../shared/types';
import { afterStop, isEcho, Sentences, stitch } from '../shared/speech';
import { ApiBrain } from './brain/api';
import { PlanBrain } from './brain/plan';
import { BrainError, type Rig, type Turn } from './brain/rig';
import { EVERY, Journal, privateWindow, shouldGlance } from './eyes';
import type { Fuel, Usage } from './fuel';
import { check } from './gate';
import { TookOver, type Hands } from './hands';
import { namesMe, onlyName, reflex, yesOrNo, type Reflex } from './reflex';
import type { FromVoice, ToVoice } from './voice-process';
import type { Windows } from './windows';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const EYES_CLOSED = 'eyes-closed';
/** Matches the pause the voice process waits for. Importing it from there would start a second one. */
const PAUSE = 0.45;

export interface Parts {
  win: Windows;
  hands: Hands;
  fuel: Fuel;
  voice: UtilityProcess;
  plan: PlanBrain;
  cfg: () => Settings;
  update: (p: Partial<Settings>) => void;
  display: () => Electron.Display;
  log: (kind: string, data?: unknown) => void;
}

/**
 * The whole loop lives here: what you say and what the screen shows come in,
 * speech, drawings and mouse moves go out. Both Claude engines act only through this class.
 */
export class Session implements Rig {
  api: ApiBrain | null = null;
  mode: Mode = 'ride';
  paused = true;
  muted = false;
  sensor = { screen: false, mic: false, why: '' };

  private lines: Line[] = [];
  private lineId = 0;
  private open: Line | null = null;
  private caption = '';
  private hearing = false;
  private acting = false;
  private turnCtl: AbortController | null = null;
  private turnDone: Promise<void> = Promise.resolve();
  private watchCtl: AbortController | null = null;
  private journal = new Journal();
  private titles: string[] = [];
  private eyesClosed: string | null = null;
  private lastGlance = 0;
  private lastRemark = 0;
  private lastTalk = 0;
  /** What you said last, in case the next piece turns out to be the rest of the sentence. */
  private lastSaid: { text: string; end: number; line: Line } | null = null;
  private stoppedAt = 0;
  /** When Esc twice last stopped it. Anything you were already saying at that moment is dropped with it. */
  private keyStoppedAt = 0;
  private change = 0;
  private stillSince = Date.now();
  private movingSince = Date.now();
  private speech = new Sentences();
  private sayId = 0;
  private queued = new Set<number>();
  private voiceEnded = 0;
  private spokenLately = '';
  private question: { q: Question; answer: (yes: boolean) => void } | null = null;
  private approvals = 0;
  private approvedAt = 0;
  private uncheckedUntil = 0;
  private grabId = 0;
  private grabs = new Map<number, { ok: (f: Frame) => void; bad: (e: Error) => void }>();
  private planShut = 0;
  private done = { clicks: 0, typed: 0, other: [] as string[] };
  private pending: NodeJS.Timeout | null = null;
  private guarding = false;

  constructor(private p: Parts) {}

  // ---------------------------------------------------------------- what the windows show

  get phase(): Phase {
    if (this.question) return 'asking';
    if (this.hearing) return 'hearing';
    if (this.acting) return 'driving';
    if (this.turnCtl) return this.queued.size ? 'talking' : 'thinking';
    if (this.queued.size) return 'talking';
    return this.paused ? 'paused' : 'watching';
  }

  view(): View {
    const cfg = this.p.cfg();
    const drive = this.route('drive')[0];
    const fuel = this.p.fuel.view();
    const credits = !!this.api && cfg.engine !== 'plan';
    return {
      phase: this.phase,
      mode: this.mode,
      muted: this.muted || cfg.mic === 'off',
      watching: !this.paused && this.sensor.screen && cfg.watch !== 'off',
      eyesClosed: this.eyesClosed,
      fuel,
      gauge: credits ? { of: 'credits', left: fuel.weekLeft } : fuel.planWeek !== null ? { of: 'plan', left: 1 - fuel.planWeek } : { of: 'none', left: 1 },
      caption: this.caption,
      engineNote: drive === 'api' ? 'On API credits' : drive === 'plan' ? 'On your Claude plan' : 'Not connected',
    };
  }

  refresh(): void {
    const on = !this.paused && !this.muted && (!!this.turnCtl || this.queued.size > 0) && !this.question;
    if (on !== this.guarding) {
      this.guarding = on;
      this.p.voice.postMessage({ t: 'guard', on } satisfies ToVoice);
    }
    this.pending ??= setTimeout(() => {
      this.pending = null;
      this.p.win.send('view', this.view());
      this.p.win.send('lines', this.lines.slice(-80));
    }, 50);
  }

  private line(who: Line['who'], text: string): Line {
    const l = { id: ++this.lineId, who, text, at: Date.now() };
    this.lines.push(l);
    if (this.lines.length > 300) this.lines.shift();
    if (who !== 'did') this.caption = text;
    this.p.log('line', { who, text });
    this.refresh();
    return l;
  }

  private progressLine: Line | null = null;
  /** One line that updates in place, for a download or anything else that counts up. */
  progress(text: string): void {
    if (this.progressLine && this.lines.includes(this.progressLine)) this.progressLine.text = text;
    else this.progressLine = this.line('notice', text);
    this.caption = text;
    this.refresh();
  }

  notice(text: string): void {
    if (this.lines.at(-1)?.text !== text) this.line('notice', text);
    this.p.win.say(text, 8000);
  }

  // ---------------------------------------------------------------- switches

  setPaused(on: boolean): void {
    this.paused = on;
    if (on) {
      void this.halt();
      this.watchCtl?.abort();
      this.hearing = false;
    } else this.lastGlance = 0;
    this.p.win.sensor.webContents.send('mic', !on && !this.muted && this.p.cfg().mic !== 'off');
    this.p.log('paused', on);
    this.refresh();
  }

  setMuted(on: boolean): void {
    this.muted = on;
    if (on) this.hearing = false;
    this.p.win.sensor.webContents.send('mic', !this.paused && !on && this.p.cfg().mic !== 'off');
    this.refresh();
  }

  setMode(mode: Mode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (mode === 'ride' && this.acting) void this.halt();
    this.p.log('mode', mode);
    this.refresh();
  }

  /** Stops everything at once: the model, the mouse, the voice and any open question. */
  async halt(): Promise<void> {
    this.turnCtl?.abort();
    this.hush();
    this.question?.answer(false);
    this.p.hands.end();
    this.acting = false;
    await this.turnDone;
    this.refresh();
  }

  /** Esc twice. Your mouse is yours now, so moving it no longer stops anything. */
  stopKey(): void {
    if (!this.turnCtl && !this.queued.size) return;
    this.keyStoppedAt = Date.now();
    this.p.log('took-over', 'escape');
    this.notice('Stopped.');
    void this.halt();
  }

  // ---------------------------------------------------------------- ears

  onVoice(m: FromVoice): void {
    if (m.t === 'speech') {
      if (this.paused || this.muted) return;
      this.hearing = true;
      this.refresh();
    } else if (m.t === 'partial') {
      if (this.paused || this.muted) return;
      if (this.selfHeard(m.text)) return;
      if (this.queued.size) this.hush();
      if (reflex(m.text)?.do === 'stop' && this.turnCtl) void this.halt();
      this.caption = m.text;
      this.refresh();
    } else if (m.t === 'stop-word') {
      if (this.paused || this.muted || !this.guarding) return;
      // If it is saying "stop" itself, that is not you.
      if (/\b(?:stop|hold on|cancel)\b/i.test(this.spokenLately) && m.text.split(' ').length > 3) return;
      if (this.queued.size && isEcho(m.text, this.spokenLately) && m.text.split(' ').length > 1) return;
      this.p.log('stop-word', m.text);
      this.stoppedAt = Date.now();
      this.line('you', 'Stop.');
      void this.halt().then(() => this.notice('Stopped.'));
    } else if (m.t === 'final') {
      this.hearing = false;
      const own = this.selfHeard(m.text);
      this.p.log('heard', { text: m.text, seconds: m.seconds, ms: m.ms, own });
      const end = Date.now() - m.ms - PAUSE * 1000;
      const start = end - m.seconds * 1000;
      // The sound that already made it stop arrives again as a full sentence. Only what came after "stop" is new.
      const text = start < this.stoppedAt ? afterStop(m.text) : m.text;
      // A hard stop means stop. A request that was already half spoken must not start up again a second later.
      if (start < this.keyStoppedAt) {
        this.p.log('dropped', m.text);
        return this.refresh();
      }
      if (!this.paused && !this.muted && text && !own) this.heard(text, true, { start, end });
      else this.refresh();
    } else if (m.t === 'spoke') this.p.log('spoke', { seconds: m.seconds, ms: m.ms });
    else if (m.t === 'error') this.p.log('voice-error', m.message);
  }

  /** Echo cancelling does most of this. This catches what leaks through laptop speakers. */
  private selfHeard(text: string): boolean {
    return (this.queued.size > 0 || Date.now() - this.voiceEnded < 1500) && isEcho(text, this.spokenLately);
  }

  heard(text: string, aloud: boolean, when?: { start: number; end: number }): void {
    if (this.question) {
      const a = yesOrNo(text);
      if (a) return this.question.answer(a === 'yes');
      // Anything else is a change of plan, and a change of plan is not a yes.
      this.question.answer(false);
    }
    const before = this.lastSaid;
    this.lastSaid = null;
    // You paused mid-sentence and it arrived in two pieces. Not if the first piece has already been acted on.
    const whole = before && when && when.start - before.end < 1600 && !this.done.clicks && !this.done.typed && this.approvals === 0 ? stitch(before.text, text) : null;
    const r = (whole ? reflex(whole) : null) ?? reflex(text);
    if (aloud && this.p.cfg().mic === 'name' && !namesMe(whole ?? text) && Date.now() - this.lastTalk > 20_000 && r?.do !== 'stop') return this.refresh();
    this.lastTalk = Date.now();
    if (r) {
      if (whole && before && reflex(whole)) before.line.text = whole;
      else this.line('you', text);
      // The first piece may have started a turn of its own. The command replaces it.
      return void (whole && this.turnCtl ? this.halt().then(() => this.reflex(r)) : this.reflex(r));
    }
    if (whole && before && when) {
      before.line.text = whole;
      this.lastSaid = { text: whole, end: when.end, line: before.line };
      this.p.log('stitched', whole);
      return void this.begin(whole, true);
    }
    const line = this.line('you', text);
    if (when) this.lastSaid = { text, end: when.end, line };
    // Just the name means the rest is on its way.
    if (onlyName(text)) return this.refresh();
    void this.begin(text);
  }

  private async reflex(r: Reflex): Promise<void> {
    this.p.log('reflex', r);
    switch (r.do) {
      case 'stop':
        await this.halt();
        return this.notice('Stopped.');
      case 'pause':
        this.setPaused(true);
        return this.notice('Paused. Nothing is being watched.');
      case 'resume':
        return this.setPaused(false);
      case 'hush':
        return this.hush();
      case 'voice':
        this.p.update({ voiceOn: r.on });
        return this.notice(r.on ? 'Voice on.' : 'Voice off. I will write instead.');
      case 'mode':
        this.setMode(r.mode);
        return this.speak(r.mode === 'drive' ? "I've got the wheel." : "It's all yours.");
      case 'clear':
        return this.p.win.overlay.webContents.send('marks', []);
      case 'fuel': {
        const f = this.p.fuel.view();
        const plan = f.planWeek === null ? '' : ` Your Claude plan is at ${Math.round(f.planWeek * 100)} percent for the week.`;
        return this.speak(`${Math.round(f.weekLeft * 100)} percent of this week's credit is left.${plan}`);
      }
      case 'scroll':
        return this.quick({ kind: 'scroll', dir: r.dir, amount: r.amount }, `Scrolled ${r.dir}`);
      case 'keys':
        return this.quick({ kind: 'key', combo: process.platform === 'darwin' ? r.mac : r.other }, r.label);
    }
  }

  /** A step you asked for by name. It needs no model, so it is instant. */
  private async quick(a: Action, label: string): Promise<void> {
    try {
      await this.p.hands.perform(a, { w: 1, h: 1 }, null);
      this.line('did', label);
    } catch (e) {
      this.notice(e instanceof Error ? e.message : String(e));
    }
  }

  // ---------------------------------------------------------------- a turn

  /** Engines to try for this kind of work, best first. */
  private route(lane: 'watch' | 'drive'): ('api' | 'plan')[] {
    const { engine } = this.p.cfg();
    const out: ('api' | 'plan')[] = [];
    const api = !!this.api && this.p.fuel.creditsOpen();
    const plan = Date.now() > this.planShut && this.p.fuel.planOpen();
    if (engine !== 'credits' && plan && (lane === 'drive' || engine === 'plan')) out.push('plan');
    if (engine !== 'plan' && api) out.push('api');
    return out;
  }

  async begin(words: string, replacing = false): Promise<void> {
    await this.halt();
    if (replacing) {
      this.api?.unsay();
      this.p.plan.unsay();
    }
    this.watchCtl?.abort();
    const ctl = new AbortController();
    this.turnCtl = ctl;
    this.approvals = 0;
    this.done = { clicks: 0, typed: 0, other: [] };
    this.p.win.overlay.webContents.send('marks', []);
    this.refresh();
    const started = Date.now();
    this.turnDone = this.turn(words, ctl.signal)
      .catch((e) => {
        if (ctl.signal.aborted || e instanceof TookOver) return;
        this.p.log('turn-error', e instanceof Error ? e.message : String(e));
        this.notice(e instanceof Error && e.message !== EYES_CLOSED ? e.message : this.closedNote());
      })
      .finally(() => {
        this.flushSpeech();
        this.p.hands.end();
        this.acting = false;
        this.logDone();
        this.open = null;
        if (this.turnCtl === ctl) this.turnCtl = null;
        this.lastTalk = Date.now();
        this.lastGlance = Date.now();
        this.p.log('turn-end', { ms: Date.now() - started, cut: ctl.signal.aborted });
        this.refresh();
      });
    await this.turnDone;
  }

  private async turn(words: string, signal: AbortSignal): Promise<void> {
    await this.readTitles();
    const frame = await this.look();
    if (signal.aborted) return;
    const drive = this.mode === 'drive';
    const t: Turn = {
      words,
      frame,
      canDrive: drive,
      context: [
        drive ? 'You have the wheel: you may use the mouse and keyboard.' : 'You are riding along: look, talk and point only.',
        `The screenshot is ${frame.w} by ${frame.h} pixels. Local time: ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`,
        this.titles[0] ? `Front window: ${this.titles[0]}` : '',
        `Notes from watching:\n${this.journal.tail(10) || '(nothing yet)'}`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
    if (drive) {
      if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(true)) {
        throw new Error("Your Mac hasn't let me use the mouse yet. Turn on Codriver (or Electron) under Privacy & Security, Accessibility, then ask me again.");
      }
      this.p.hands.begin();
    }
    const engines = this.route('drive');
    if (!engines.length) throw new Error(this.stuck());
    for (const [i, e] of engines.entries()) {
      try {
        this.p.log('engine', e);
        await (e === 'api' ? this.api!.turn(t, this, signal) : this.p.plan.turn(t, this, signal));
        return;
      } catch (err) {
        if (signal.aborted || !(err instanceof BrainError)) throw err;
        if (e === 'plan' && (err.kind === 'auth' || err.kind === 'plan')) this.planShut = Date.now() + 10 * 60_000;
        const last = i === engines.length - 1;
        // Switching engines halfway through a set of clicks could repeat them, so only switch before the first.
        if (last || this.done.clicks || this.done.typed || err.kind === 'other') throw err;
        this.notice(`${err.message} Trying ${engines[i + 1] === 'api' ? 'your API credits' : 'your Claude plan'}.`);
      }
    }
  }

  private stuck(): string {
    const { engine } = this.p.cfg();
    if (this.p.fuel.view().empty && engine !== 'plan') return "This month's API credit is spent, so I've stopped using it.";
    if (!this.p.fuel.planOpen() && engine !== 'credits') return "I've hit the share of your Claude plan you set aside for me.";
    return engine === 'credits' ? 'Add your API key in Settings to get started.' : 'Sign in with "claude auth login" in a terminal, or add an API key in Settings.';
  }

  private closedNote(): string {
    return `My eyes are closed because "${this.eyesClosed}" is open. Nothing was sent.`;
  }

  // ---------------------------------------------------------------- Rig: what a brain may do

  say(delta: string): void {
    this.open ??= this.line('codriver', '');
    this.open.text = (this.open.text + delta).replace(/\n{2,}/g, '\n').replace(/^\s+/, '');
    if (this.open.text.trim()) {
      this.caption = this.open.text.trim().split('\n').at(-1)!;
      this.p.win.say(this.open.text.trim());
    }
    for (const s of this.speech.push(delta)) this.voice(s);
    this.refresh();
  }

  private flushSpeech(): void {
    for (const s of this.speech.end()) this.voice(s);
    if (this.open && !this.open.text.trim()) this.lines = this.lines.filter((l) => l !== this.open);
    if (this.open?.text.trim()) this.p.log('said', this.open.text.trim());
  }

  /** Says one whole thing outside a turn. */
  speak(text: string): void {
    this.line('codriver', text);
    this.voice(text);
  }

  private voice(text: string): void {
    const cfg = this.p.cfg();
    this.spokenLately = `${this.spokenLately} ${text}`.slice(-600);
    if (!cfg.voiceOn) return;
    const id = ++this.sayId;
    this.queued.add(id);
    this.p.voice.postMessage({ t: 'say', id, text, voice: cfg.voiceId, speed: cfg.voiceSpeed } satisfies ToVoice);
  }

  played(id: number): void {
    this.queued.delete(id);
    if (!this.queued.size) this.voiceEnded = Date.now();
    this.refresh();
  }

  private hush(): void {
    this.p.voice.postMessage({ t: 'hush' } satisfies ToVoice);
    this.p.win.sensor.webContents.send('hush', null);
    this.speech = new Sentences();
    if (this.queued.size) this.voiceEnded = Date.now();
    this.queued.clear();
  }

  async act(a: Action, frame: Frame): Promise<{ ok: boolean; note: string }> {
    const signal = this.turnCtl?.signal;
    if (!signal || signal.aborted) throw new TookOver();
    if (this.mode !== 'drive') return { ok: false, note: 'You do not have the wheel. Ask them to say "take the wheel".' };
    const v = check(a, this.titles[0] ?? '');
    if (!v.go) {
      if ('never' in v) {
        this.notice(v.never);
        return { ok: false, note: `Refused: ${v.never}` };
      }
      if (!this.useApproval() && !(await this.confirm(v.ask, describe(a), signal))) return { ok: false, note: 'They said no. Do not do it.' };
    }
    if (a.kind === 'click' && a.x !== undefined && a.y !== undefined) {
      const risk = await this.underPointer(a.x, a.y, frame, signal);
      if (risk && !this.useApproval() && !(await this.confirm(risk, 'This click looks like it can not be taken back.', signal))) return { ok: false, note: 'They said no. Do not do it.' };
    }
    if (signal.aborted) throw new TookOver();
    this.acting = true;
    this.refresh();
    try {
      const note = await this.p.hands.perform(a, frame, signal);
      if (signal.aborted) throw new TookOver();
      if (a.kind === 'click') this.done.clicks++;
      else if (a.kind === 'type') this.done.typed += a.text.length;
      else if (a.kind !== 'move' && a.kind !== 'wait' && a.kind !== 'down' && a.kind !== 'up') this.done.other.push(note);
      this.p.log('act', { ...a, ...(a.kind === 'type' ? { text: a.text.slice(0, 80) } : {}) });
      return { ok: true, note };
    } catch (e) {
      if (e instanceof TookOver) throw e;
      return { ok: false, note: e instanceof Error ? e.message : String(e) };
    }
  }

  private useApproval(): boolean {
    if (this.approvals > 0 && Date.now() - this.approvedAt < 45_000) {
      this.approvals--;
      return true;
    }
    return false;
  }

  private async confirm(title: string, detail: string, signal: AbortSignal): Promise<boolean> {
    const yes = await this.askYou(title, detail);
    if (signal.aborted) throw new TookOver();
    return yes;
  }

  private async underPointer(x: number, y: number, frame: Frame, signal: AbortSignal): Promise<string | null> {
    if (!this.p.cfg().secondLook || this.p.cfg().engine === 'plan' || !this.api || !this.p.fuel.creditsOpen() || Date.now() < this.uncheckedUntil) return null;
    try {
      const hw = frame.w * 0.13;
      const hh = hw * 0.58;
      const crop = await this.grab({ region: [x - hw, y - hh, x + hw, y + hh], ring: true, frame });
      const r = await this.api.secondLook(crop, this, signal);
      this.p.log('second-look', r);
      return r.risky ? `Click "${r.what || 'this'}"?` : null;
    } catch (e) {
      if (signal.aborted) throw new TookOver();
      this.p.log('second-look-failed', e instanceof Error ? e.message : String(e));
      this.uncheckedUntil = Date.now() + 60_000;
      return 'I could not double check this click. Go ahead?';
    }
  }

  async ask(title: string, detail: string): Promise<boolean> {
    const signal = this.turnCtl?.signal;
    if (!signal || signal.aborted) throw new TookOver();
    const yes = await this.confirm(title, detail, signal);
    if (yes) {
      this.approvals = 1;
      this.approvedAt = Date.now();
    }
    return yes;
  }

  private askYou(title: string, detail: string): Promise<boolean> {
    this.question?.answer(false);
    const q: Question = { id: Date.now(), title: title.slice(0, 120) || 'Go ahead?', detail: detail.slice(0, 600) };
    this.p.log('asked', q);
    this.p.win.ask.webContents.send('question', q);
    this.p.win.ask.showInactive();
    this.voice(q.title);
    return new Promise<boolean>((resolve) => {
      const quiet = setTimeout(() => this.question?.answer(false), 90_000);
      this.question = {
        q,
        answer: (yes) => {
          clearTimeout(quiet);
          this.question = null;
          this.p.win.ask.hide();
          this.p.log('answered', yes);
          this.line('did', yes ? `You said yes: ${q.title}` : `Not done: ${q.title}`);
          resolve(yes);
        },
      };
      this.refresh();
    });
  }

  answer(id: number, yes: boolean): void {
    if (this.question?.q.id === id) this.question.answer(yes);
  }

  show(marks: Mark[], frame: Frame): void {
    const b = this.p.display().bounds;
    const kx = b.width / frame.w;
    const ky = b.height / frame.h;
    const px = (v?: number) => (v === undefined ? undefined : Math.round(v * kx));
    const py = (v?: number) => (v === undefined ? undefined : Math.round(v * ky));
    const out = marks.map((m) => ({ ...m, x: px(m.x)!, y: py(m.y)!, x2: px(m.x2), y2: py(m.y2) }));
    this.p.log('marks', out);
    this.p.win.overlay.webContents.send('marks', out);
  }

  async look(region?: [number, number, number, number]): Promise<Frame> {
    await this.readTitles();
    if (this.eyesClosed) throw new Error(EYES_CLOSED);
    // Give the app a moment to react, but do not wait forever on a video.
    const until = Date.now() + 1400;
    while (this.acting && Date.now() < until) {
      await sleep(60);
      if (Date.now() - this.stillSince > 320) break;
    }
    const f = await this.grab(region ? { region } : {});
    if (!region) this.p.win.sensor.webContents.send('baseline', null);
    return f;
  }

  spent(lane: 'watch' | 'drive', model: string, usage: Usage): void {
    const usd = this.p.fuel.add(lane, model, usage);
    this.p.log('spent', { lane, model, usd, in: usage.input_tokens, read: usage.cache_read_input_tokens ?? 0, out: usage.output_tokens });
    this.refresh();
  }

  private logDone(): void {
    const { clicks, typed, other } = this.done;
    const parts = [clicks ? `clicked ${clicks === 1 ? 'once' : `${clicks} times`}` : '', typed ? `typed ${typed} characters` : '', ...other.slice(0, 4)].filter(Boolean);
    if (parts.length) this.line('did', `${parts[0]![0]!.toUpperCase()}${parts[0]!.slice(1)}${parts.length > 1 ? `, ${parts.slice(1).join(', ')}` : ''}`);
    this.done = { clicks: 0, typed: 0, other: [] };
  }

  // ---------------------------------------------------------------- eyes

  private grab(o: { region?: [number, number, number, number]; ring?: boolean; frame?: Frame }): Promise<Frame> {
    if (!this.sensor.screen) return Promise.reject(new Error(this.sensor.why || "I can't see the screen yet. Check the screen recording permission."));
    const id = ++this.grabId;
    return new Promise<Frame>((ok, bad) => {
      this.grabs.set(id, { ok, bad });
      this.p.win.sensor.webContents.send('grab', { id, region: o.region, ring: o.ring ?? false });
      setTimeout(() => this.grabs.delete(id) && bad(new Error('The screen did not answer.')), 4000);
    });
  }

  grabbed(id: number, f: Frame | null): void {
    const g = this.grabs.get(id);
    this.grabs.delete(id);
    if (f) g?.ok(f);
    else g?.bad(new Error("I can't see the screen yet."));
  }

  private async readTitles(): Promise<void> {
    try {
      const src = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      this.titles = src.map((s) => s.name).filter((n) => n && !/^codriver/i.test(n));
    } catch {
      this.titles = [];
    }
    const hit = privateWindow(this.titles, this.p.cfg().privateWords);
    if (hit !== this.eyesClosed) {
      this.eyesClosed = hit;
      this.p.log('eyes', hit ? `closed for ${hit}` : 'open');
      this.refresh();
    }
  }

  /** The sensor compares the screen with the last picture Claude saw, four times a second. */
  tick(t: { change: number; moving: boolean }): void {
    const now = Date.now();
    this.change = t.change;
    if (t.moving) {
      if (now - this.stillSince > 700) this.movingSince = now;
      this.stillSince = now;
    } else this.movingSince = now;
    const cfg = this.p.cfg();
    const go = shouldGlance({
      now,
      lastGlance: this.lastGlance,
      change: this.change,
      stillMs: now - this.stillSince,
      busyMs: now - this.movingSince,
      every: this.paused ? Infinity : EVERY[cfg.watch],
      pace: this.p.fuel.watchPace() * (cfg.engine === 'plan' ? 2 : 1),
      idleMs: powerMonitor.getSystemIdleTime() * 1000,
      inTurn: !!this.turnCtl || this.hearing || !!this.watchCtl || this.queued.size > 0,
      eyesClosed: false,
    });
    if (go) void this.glance();
  }

  private async glance(): Promise<void> {
    this.lastGlance = Date.now();
    const engine = this.route('watch')[0];
    if (!engine) return;
    const ctl = new AbortController();
    this.watchCtl = ctl;
    try {
      await this.readTitles();
      if (this.eyesClosed) return;
      const f = await this.grab({});
      this.p.win.sensor.webContents.send('baseline', null);
      const notes = this.journal.tail(8);
      const g = await (engine === 'api' ? this.api!.glance(f, notes, this, ctl.signal) : this.p.plan.glance(f, notes, ctl.signal));
      this.journal.add(g.note);
      this.p.log('glance', { ...g, change: Number(this.change.toFixed(4)) });
      if (g.say) this.remark(g.say);
    } catch (e) {
      if (!ctl.signal.aborted) {
        this.p.log('glance-error', e instanceof Error ? e.message : String(e));
        if (e instanceof BrainError && (e.kind === 'auth' || e.kind === 'credits')) this.notice(e.message);
        this.lastGlance = Date.now() + 20_000;
      }
    } finally {
      if (this.watchCtl === ctl) this.watchCtl = null;
    }
  }

  /** Speaks up without being asked, but never over you and never too often. */
  private remark(text: string): void {
    const { remarks } = this.p.cfg();
    if (remarks === 'asked' || this.phase !== 'watching') return;
    if (Date.now() - this.lastRemark < (remarks === 'chatty' ? 15_000 : 40_000)) return;
    this.lastRemark = Date.now();
    this.lastTalk = Date.now();
    this.journal.add(`You told them: ${text}`);
    this.speak(text);
  }

  /** Text for the "is everything allowed?" list in Settings. */
  where(): string {
    const d = this.p.display();
    return `${d.label || 'Main display'}, ${d.size.width} by ${d.size.height}${screen.getAllDisplays().length > 1 ? ' (the one with your pointer when it started)' : ''}`;
  }
}

function describe(a: Action): string {
  if (a.kind === 'key') return `Press ${a.combo.replace(/\+/g, ' and ')}`;
  if (a.kind === 'type') return a.text;
  return a.kind;
}

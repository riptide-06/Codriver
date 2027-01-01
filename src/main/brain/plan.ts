import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Frame, Settings } from '../../shared/types';
import { readGlance } from './api';
import { drivingPrompt, watchingPrompt } from './prompt';
import { BrainError, type Glance, type Rig, type Turn } from './rig';
import { askShape, fromStep, markShape, openShape, stepsShape, TEXT, toMarks, zoomShape } from './tools';

/**
 * Runs on your Claude plan by driving Claude Code, which you have signed in to yourself.
 * This file never reads, stores or forwards a Claude login. Claude Code does its own sign-in.
 */

export interface PlanReport {
  status: string;
  rateLimitType?: string;
  utilization?: number;
  resetsAt?: number;
  isUsingOverage?: boolean;
  overageInUse?: boolean;
}

/** An API key in the environment would quietly bill the API instead of the plan, so none get through. */
export function planEnv(src: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(src)) if (!/^(ANTHROPIC_|CLAUDE_CODE_USE_|AWS_|CLAUDECODE$)/.test(k)) out[k] = v;
  out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  out.CLAUDE_AGENT_SDK_CLIENT_APP = 'codriver/0.1.0';
  return out;
}

const say = (text: string) => ({ type: 'text' as const, text });
const pic = (f: Frame) => ({ type: 'image' as const, data: f.data, mimeType: f.mime });

function message(parts: (string | Frame)[]): SDKUserMessage {
  return {
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: parts.map((p) =>
        typeof p === 'string' ? { type: 'text' as const, text: p } : { type: 'image' as const, source: { type: 'base64' as const, media_type: p.mime, data: p.data } },
      ),
    },
  } as SDKUserMessage;
}

/** A queue Claude Code reads messages from, so one warm process serves many turns. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  push(m: SDKUserMessage): void {
    this.items.push(m);
    this.wake?.();
  }
  close(): void {
    this.done = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.done) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

interface Live {
  q: Query;
  inbox: Inbox;
  turns: number;
}

export class PlanBrain {
  private live: Live | null = null;
  private rig: Rig | null = null;
  private frame: Frame | null = null;
  private canDrive = false;
  private settle: { ok: () => void; bad: (e: Error) => void } | null = null;
  private recap: string[] = [];
  private spoken = '';
  private readonly cwd = mkdtempSync(join(tmpdir(), 'codriver-'));

  constructor(
    private cfg: () => Settings,
    private report: (r: PlanReport) => void,
    private env: () => Record<string, string | undefined> = () => planEnv(),
  ) {}

  forget(): void {
    this.recap = [];
    this.close();
  }

  unsay(): void {
    this.recap.splice(-2);
  }

  close(): void {
    this.live?.inbox.close();
    this.live?.q.close();
    this.live = null;
  }

  private async start(): Promise<Live> {
    const { query, createSdkMcpServer, tool } = await import('@anthropic-ai/claude-agent-sdk');
    const rig = () => {
      if (!this.rig || !this.frame) throw new Error('The turn is over.');
      return { rig: this.rig, frame: this.frame };
    };
    const hands = createSdkMcpServer({
      name: 'codriver',
      version: '0.1.0',
      alwaysLoad: true,
      tools: [
        tool('do', TEXT.do, stepsShape, async ({ steps }) => {
          const { rig: r, frame } = rig();
          if (!this.canDrive) return { content: [say('You do not have the wheel. Ask them to say "take the wheel".')], isError: true };
          const notes: string[] = [];
          let bad = false;
          for (const s of steps) {
            const out = await r.act(fromStep(s), frame);
            notes.push(out.note);
            if (!out.ok) {
              bad = true;
              break;
            }
          }
          this.frame = await r.look();
          return { content: [say(notes.join('. ')), pic(this.frame)], ...(bad ? { isError: true } : {}) };
        }),
        tool('look', TEXT.look, {}, async () => {
          this.frame = await rig().rig.look();
          return { content: [pic(this.frame)] };
        }),
        tool('zoom', TEXT.zoom, zoomShape, async ({ region }) => ({ content: [pic(await rig().rig.look(region as [number, number, number, number]))] })),
        tool('show', TEXT.show, markShape, async (input) => {
          const { rig: r, frame } = rig();
          r.show(toMarks(input), frame);
          return { content: [say('Drawn.')] };
        }),
        tool('open', TEXT.open, openShape, async ({ target }) => {
          const { rig: r, frame } = rig();
          if (!this.canDrive) return { content: [say('You do not have the wheel.')], isError: true };
          const out = await r.act({ kind: 'open', target }, frame);
          this.frame = await r.look();
          return { content: [say(out.note), pic(this.frame)], ...(out.ok ? {} : { isError: true }) };
        }),
        tool('ask_first', TEXT.ask_first, askShape, async ({ title, detail }) => ({
          content: [say((await rig().rig.ask(title, detail)) ? 'They said yes.' : 'They said no. Do not do it.')],
        })),
      ],
    });
    const cfg = this.cfg();
    const inbox = new Inbox();
    const q = query({
      prompt: inbox,
      options: {
        model: cfg.planModel,
        effort: cfg.effort,
        systemPrompt: drivingPrompt(cfg),
        // No files, no shell, none of your own Claude Code setup. Only the tools above.
        tools: [],
        mcpServers: { codriver: hands },
        allowedTools: ['mcp__codriver__*'],
        strictMcpConfig: true,
        settingSources: [],
        persistSession: false,
        includePartialMessages: true,
        maxTurns: 40,
        cwd: this.cwd,
        env: this.env(),
      },
    });
    const live: Live = { q, inbox, turns: 0 };
    void this.pump(live);
    return live;
  }

  private async pump(live: Live): Promise<void> {
    try {
      for await (const m of live.q) {
        if (m.type === 'stream_event') {
          const ev = m.event;
          if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
            this.spoken += ev.delta.text;
            this.rig?.say(ev.delta.text);
          } else if (ev.type === 'message_stop') this.rig?.say('\n');
        } else if (m.type === 'rate_limit_event') {
          this.report(m.rate_limit_info as PlanReport);
        } else if (m.type === 'result') {
          const s = this.settle;
          this.settle = null;
          if (m.subtype === 'success' && !m.is_error) s?.ok();
          else s?.bad(planTrouble(m.subtype === 'success' ? m.result : m.errors?.join(' ') || m.subtype));
        }
      }
      this.settle?.bad(new BrainError('other', 'Claude Code stopped.'));
    } catch (e) {
      this.settle?.bad(planTrouble(e instanceof Error ? e.message : String(e)));
    } finally {
      this.settle = null;
      if (this.live === live) this.live = null;
    }
  }

  async turn(t: Turn, rig: Rig, signal: AbortSignal): Promise<void> {
    // A long chat drags every old picture along. Starting over with a short recap keeps it light.
    if (this.live && this.live.turns >= 12) this.close();
    const fresh = !this.live;
    this.live ??= await this.start();
    const live = this.live;
    live.turns++;
    this.rig = rig;
    this.frame = t.frame;
    this.canDrive = t.canDrive;
    this.spoken = '';
    const recap = fresh && this.recap.length ? `Earlier in this conversation:\n${this.recap.slice(-12).join('\n')}\n\n` : '';
    const over = new Promise<void>((ok, bad) => (this.settle = { ok, bad }));
    const onAbort = () => {
      void live.q.interrupt().catch(() => {});
      // Claude Code normally answers an interrupt at once. If it does not, start clean next time.
      setTimeout(() => {
        if (this.settle && this.live === live) {
          this.close();
          this.settle?.ok();
          this.settle = null;
        }
      }, 2500).unref();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    live.inbox.push(message([recap + t.context, t.frame, t.words]));
    try {
      await over;
    } catch (e) {
      if (!signal.aborted) throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.rig = null;
      this.recap.push(`They said: ${t.words}`, `You said: ${this.spoken.trim() || '(nothing)'}${signal.aborted ? ' (cut off)' : ''}`);
      if (this.recap.length > 24) this.recap.splice(0, this.recap.length - 24);
    }
  }

  async glance(frame: Frame, notes: string, signal: AbortSignal): Promise<Glance> {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const cfg = this.cfg();
    const inbox = new Inbox();
    inbox.push(message([`Notes so far:\n${notes || '(nothing yet)'}\n\nAnswer with JSON only: {"note": string, "say": string or null}`, frame]));
    inbox.close();
    const abortController = new AbortController();
    signal.addEventListener('abort', () => abortController.abort(), { once: true });
    const q = query({
      prompt: inbox,
      options: {
        model: 'haiku',
        effort: 'low',
        systemPrompt: watchingPrompt(cfg),
        tools: [],
        strictMcpConfig: true,
        settingSources: [],
        persistSession: false,
        maxTurns: 1,
        cwd: this.cwd,
        env: this.env(),
        abortController,
      },
    });
    for await (const m of q) {
      if (m.type === 'rate_limit_event') this.report(m.rate_limit_info as PlanReport);
      if (m.type === 'result') {
        if (m.subtype === 'success' && !m.is_error) return readGlance(m.result);
        throw planTrouble(m.subtype === 'success' ? m.result : m.errors?.join(' ') || m.subtype);
      }
    }
    throw new BrainError('other', 'Claude Code stopped.');
  }

  /** Who Claude Code is signed in as, without sending a prompt. */
  async account(): Promise<{ signedIn: boolean; plan: string }> {
    this.live ??= await this.start();
    const a = await this.live.q.accountInfo();
    return { signedIn: !!(a.email || a.subscriptionType), plan: a.subscriptionType ?? 'unknown plan' };
  }
}

export function planTrouble(text: string): BrainError {
  if (/usage limit|limit reached|hit your .*limit|out of .*usage|resets? (?:at|in)/i.test(text)) return new BrainError('plan', "You've hit your Claude plan's limit for now.");
  if (/log ?in|auth|oauth|not signed|invalid api key|401/i.test(text)) return new BrainError('auth', 'Claude Code is not signed in. Open Settings and press Sign in, or run "claude auth login" in a terminal.');
  if (/overloaded|529|rate.?limit|429/i.test(text)) return new BrainError('busy', 'Claude is busy right now. Give it a few seconds.');
  return new BrainError('other', text.slice(0, 200) || 'Claude Code had a problem.');
}

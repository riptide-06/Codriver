import Anthropic from '@anthropic-ai/sdk';
import type { Frame, Settings } from '../../shared/types';
import { drivingPrompt, SECOND_LOOK, watchingPrompt } from './prompt';
import { BrainError, type Glance, type Rig, type Turn } from './rig';
import { askShape, fromToolset, markShape, openShape, schemaOf, TEXT, toMarks, zoomShape } from './tools';

type Msg = Anthropic.MessageParam;
type Block = Anthropic.ContentBlockParam;

const HOUR = { type: 'ephemeral', ttl: '1h' } as const;
const SHOW: Anthropic.Tool = { name: 'show', description: TEXT.show, input_schema: schemaOf(markShape) as Anthropic.Tool.InputSchema };
const ASK: Anthropic.Tool = { name: 'ask_first', description: TEXT.ask_first, input_schema: schemaOf(askShape) as Anthropic.Tool.InputSchema };
const OPEN: Anthropic.Tool = { name: 'open', description: TEXT.open, input_schema: schemaOf(openShape) as Anthropic.Tool.InputSchema };
const CLOSER: Anthropic.Tool = { name: 'look_closer', description: TEXT.zoom, input_schema: schemaOf(zoomShape) as Anthropic.Tool.InputSchema };

export const picture = (f: Frame): Anthropic.ImageBlockParam => ({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } });
const SKIPPED = 'Not executed: an earlier computer action in this turn failed.';

/** Talks to the Claude API with your own key. This is the engine the monthly API credits pay for. */
export class ApiBrain {
  private client: Anthropic;
  /** Earlier turns, words only. Old pictures are dropped so they are never paid for twice. */
  private past: Msg[] = [];

  constructor(
    key: string,
    private cfg: () => Settings,
    baseURL?: string,
  ) {
    this.client = new Anthropic({ apiKey: key, authToken: null, baseURL: baseURL ?? 'https://api.anthropic.com', maxRetries: 2, timeout: 60_000 });
  }

  forget(): void {
    this.past = [];
  }

  /** Drops the last exchange, for when it was only half of what you meant to say. */
  unsay(): void {
    this.past.splice(-2);
  }

  async turn(t: Turn, rig: Rig, signal: AbortSignal): Promise<void> {
    const cfg = this.cfg();
    const now: Msg[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: t.context }, picture(t.frame), { type: 'text', text: t.words }],
      },
    ];
    const tools: Anthropic.ToolUnion[] = t.canDrive ? [{ type: 'computer_toolset_20260801' }, SHOW, OPEN, ASK] : [SHOW, CLOSER];
    let frame = t.frame;
    let spoken = '';
    try {
      for (let round = 0; round < 40; round++) {
        const stream = this.client.messages.stream(
          {
            model: cfg.talkModel,
            max_tokens: 8000,
            system: [{ type: 'text', text: drivingPrompt(cfg), cache_control: HOUR }],
            tools,
            messages: [...this.past, ...now],
            output_config: { effort: cfg.effort },
            // Only worth writing to the cache when more rounds are likely.
            ...(t.canDrive ? { cache_control: { type: 'ephemeral' as const } } : {}),
          },
          { signal },
        );
        stream.on('text', (d) => {
          spoken += d;
          rig.say(d);
        });

        // Each step runs as soon as Claude has finished writing it, not after the whole reply.
        const results: Block[] = [];
        let failed = false;
        let line: Promise<void> = Promise.resolve();
        let crash: unknown = null;
        stream.on('contentBlock', (b) => {
          if (b.type !== 'tool_use') return;
          line = line.then(async () => {
            if (crash) return;
            try {
              const r = await this.run(b, rig, frame, failed);
              if (r.frame) frame = r.frame;
              if (r.failed) failed = true;
              results.push(r.block);
            } catch (e) {
              crash = e;
              stream.abort();
            }
          });
        });

        let msg: Anthropic.Message;
        try {
          msg = await stream.finalMessage();
        } catch (e) {
          await line;
          throw crash ?? e;
        }
        await line;
        rig.spent('drive', cfg.talkModel, msg.usage);
        if (crash) throw crash;
        if (msg.stop_reason === 'refusal') rig.say("I can't help with that one.");
        now.push({ role: 'assistant', content: msg.content as Block[] });
        if (!results.length) break;
        now.push({ role: 'user', content: results });
        if (spoken && !/\s$/.test(spoken)) {
          spoken += '\n';
          rig.say('\n');
        }
      }
    } catch (e) {
      throw signal.aborted ? e : explain(e);
    } finally {
      // Keep the words and drop the pictures and clicks, whether the turn finished or was cut off.
      const said = spoken.trim() || (signal.aborted ? '' : 'Done.');
      this.past.push({ role: 'user', content: t.words }, { role: 'assistant', content: signal.aborted ? `${said} (they cut me off here)`.trim() : said });
      if (this.past.length > 24) this.past.splice(0, this.past.length - 24);
    }
  }

  private async run(b: Anthropic.ToolUseBlock, rig: Rig, frame: Frame, failed: boolean): Promise<{ block: Block; frame?: Frame; failed?: boolean }> {
    const input = (b.input ?? {}) as Record<string, unknown>;
    const inSet = b.toolset_name === 'computer';
    const reply = (content: string | (Anthropic.TextBlockParam | Anthropic.ImageBlockParam)[], bad = false): Block => ({
      type: 'tool_result',
      tool_use_id: b.id,
      content,
      ...(bad ? { is_error: true } : {}),
      ...(inSet ? { toolset_name: 'computer' } : {}),
    });
    if (failed && inSet && b.name !== 'screenshot') return { block: reply(SKIPPED, true) };
    if (inSet) {
      if (b.name === 'zoom') return { block: reply([picture(await rig.look(input.region as [number, number, number, number]))]) };
      const a = fromToolset(b.name, input);
      if (!a) {
        const f = await rig.look();
        return { block: reply([picture(f)]), frame: f };
      }
      const r = await rig.act(a, frame);
      return { block: reply(r.note, !r.ok), failed: !r.ok };
    }
    switch (b.name) {
      case 'show':
        rig.show(toMarks(input), frame);
        return { block: reply('Drawn.') };
      case 'look_closer':
        return { block: reply([picture(await rig.look(input.region as [number, number, number, number]))]) };
      case 'ask_first':
        return { block: reply((await rig.ask(String(input.title ?? ''), String(input.detail ?? ''))) ? 'They said yes.' : 'They said no. Do not do it.') };
      case 'open': {
        const r = await rig.act({ kind: 'open', target: String(input.target ?? '') }, frame);
        return { block: reply(r.note, !r.ok) };
      }
      default:
        return { block: reply(`There is no tool called ${b.name}.`, true) };
    }
  }

  async glance(frame: Frame, notes: string, rig: Rig, signal: AbortSignal): Promise<Glance> {
    const cfg = this.cfg();
    try {
      const msg = await this.client.messages.create(
        {
          model: cfg.watchModel,
          max_tokens: 300,
          ...quick(cfg.watchModel),
          system: watchingPrompt(cfg),
          output_config: {
            effort: 'low',
            format: {
              type: 'json_schema',
              schema: {
                type: 'object',
                properties: { note: { type: 'string' }, say: { type: ['string', 'null'] } },
                required: ['note', 'say'],
                additionalProperties: false,
              },
            },
          },
          messages: [{ role: 'user', content: [{ type: 'text', text: `Notes so far:\n${notes || '(nothing yet)'}` }, picture(frame)] }],
        },
        { signal },
      );
      rig.spent('watch', cfg.watchModel, msg.usage);
      return readGlance(textOf(msg));
    } catch (e) {
      throw signal.aborted ? e : explain(e);
    }
  }

  /** A second model checks what is under the pointer, so "ask first" does not rest on one model's word. */
  async secondLook(crop: Frame, rig: Rig, signal: AbortSignal): Promise<{ risky: boolean; what: string }> {
    const model = this.cfg().watchModel;
    const msg = await this.client.messages.create(
      {
        model,
        max_tokens: 80,
        ...quick(model),
        system: SECOND_LOOK,
        output_config: {
          effort: 'low',
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: { risky: { type: 'boolean' }, what: { type: 'string' } },
              required: ['risky', 'what'],
              additionalProperties: false,
            },
          },
        },
        messages: [{ role: 'user', content: [picture(crop)] }],
      },
      { signal, timeout: 4000, maxRetries: 0 },
    );
    rig.spent('watch', model, msg.usage);
    const r = JSON.parse(textOf(msg)) as { risky?: boolean; what?: string };
    return { risky: r.risky === true, what: String(r.what ?? '') };
  }

  /** One tiny call, for the Test button in Settings. */
  async ping(): Promise<{ ms: number; model: string; usage: Anthropic.Usage }> {
    const model = this.cfg().watchModel;
    const t = Date.now();
    try {
      const m = await this.client.messages.create({ model, max_tokens: 16, ...quick(model), messages: [{ role: 'user', content: 'Reply with the word ready.' }] }, { maxRetries: 0 });
      return { ms: Date.now() - t, model, usage: m.usage };
    } catch (e) {
      throw explain(e);
    }
  }
}

/** Only Haiku lets you switch thinking off, and for a one-line answer that is what keeps it fast. */
const quick = (model: string) => (model.includes('haiku') ? { thinking: { type: 'disabled' as const } } : {});
const textOf = (m: Anthropic.Message) => m.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

export function readGlance(text: string): Glance {
  const m = /\{[\s\S]*\}/.exec(text);
  try {
    const o = JSON.parse(m ? m[0] : text) as { note?: unknown; say?: unknown };
    const say = typeof o.say === 'string' && o.say.trim() && o.say.trim().toLowerCase() !== 'null' ? o.say.trim() : null;
    return { note: String(o.note ?? '').slice(0, 300), say };
  } catch {
    return { note: '', say: null };
  }
}

export function explain(e: unknown): BrainError {
  if (e instanceof BrainError) return e;
  if (e instanceof Anthropic.APIError) {
    const text = e.message ?? '';
    if (/credit balance is too low/i.test(text)) return new BrainError('credits', "This month's API credits are used up.");
    if (e.status === 401 || e.status === 403) return new BrainError('auth', 'The API key was not accepted. Check it in Settings.');
    if (e.status === 429 || e.status === 529) return new BrainError('busy', 'Claude is busy right now. Give it a few seconds.');
    if (e instanceof Anthropic.APIConnectionError) return new BrainError('offline', "I can't reach Claude. Check the connection.");
    return new BrainError('other', text.slice(0, 200));
  }
  return new BrainError('other', e instanceof Error ? e.message : String(e));
}

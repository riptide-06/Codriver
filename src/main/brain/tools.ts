import { z } from 'zod';
import type { Action, Mark } from '../../shared/types';

const num = z.number();

export const markShape = {
  marks: z
    .array(
      z.object({
        kind: z.enum(['point', 'box', 'arrow', 'note']),
        x: num,
        y: num,
        x2: num.optional().describe('box: right edge. arrow: tip.'),
        y2: num.optional().describe('box: bottom edge. arrow: tip.'),
        title: z.string().max(60).optional().describe('A few words next to the mark.'),
        detail: z.string().max(120).optional().describe('One smaller line under the title.'),
      }),
    )
    .max(6)
    .describe('What to draw. An empty list clears the drawings.'),
};
export const askShape = {
  title: z.string().max(80).describe('A short question naming the action and who or what it affects, like "Send this email to Lokesh?"'),
  detail: z.string().max(400).describe('Exactly what will be sent, deleted, bought or accepted.'),
};
export const openShape = {
  target: z.string().max(400).describe('A full https address, or the name of an installed app.'),
};
export const zoomShape = {
  region: z.array(num).length(4).describe('[left, top, right, bottom] in screenshot pixels.'),
};
export const stepsShape = {
  steps: z
    .array(
      z.object({
        op: z.enum(['click', 'double_click', 'triple_click', 'right_click', 'move', 'drag', 'scroll', 'type', 'key', 'wait']),
        x: num.optional(),
        y: num.optional(),
        x2: num.optional().describe('drag: where to let go.'),
        y2: num.optional(),
        text: z.string().optional().describe('type: the text. key: a combo like "Return" or "ctrl+s".'),
        dir: z.enum(['up', 'down', 'left', 'right']).optional(),
        amount: num.optional().describe('scroll: notches. wait: seconds. key: how many times.'),
      }),
    )
    .min(1)
    .max(12),
};

export const TEXT = {
  show: 'Draw on top of the screen to point something out. Marks stay until you clear them or they fade.',
  ask_first: 'Ask for a yes before sending, posting, submitting, paying, buying, deleting, signing, accepting terms, sharing or changing account settings. Returns yes or no.',
  open: 'Open a web address in their browser, or an app by name.',
  zoom: 'Look closer at part of the screen.',
  look: 'Take a fresh screenshot.',
  do: 'Use the mouse and keyboard. Steps run in order and stop at the first one that fails. A fresh screenshot comes back at the end.',
} as const;

export function schemaOf(shape: z.ZodRawShape): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(z.object(shape)) as Record<string, unknown>;
  return rest;
}

type Raw = Record<string, unknown>;
const n = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${what} needs a number`);
  return v;
};
const pair = (v: unknown, what: string): [number, number] => {
  if (!Array.isArray(v) || v.length !== 2) throw new Error(`${what} needs [x, y]`);
  return [n(v[0], what), n(v[1], what)];
};
const mods = (v: unknown) => (typeof v === 'string' && v ? v.split('+') : undefined);

/** Turns a call from Anthropic's computer toolset into one of our steps. Null means "send a picture". */
export function fromToolset(name: string, input: Raw): Action | null {
  const at = () => (input.coordinate === undefined || input.coordinate === null ? {} : (([x, y]) => ({ x, y }))(pair(input.coordinate, name)));
  switch (name) {
    case 'screenshot':
    case 'zoom':
    case 'cursor_position':
      return null;
    case 'left_click':
      return { kind: 'click', ...at(), button: 'left', count: 1, mods: mods(input.text) };
    case 'right_click':
      return { kind: 'click', ...at(), button: 'right', count: 1, mods: mods(input.text) };
    case 'middle_click':
      return { kind: 'click', ...at(), button: 'middle', count: 1, mods: mods(input.text) };
    case 'double_click':
      return { kind: 'click', ...at(), button: 'left', count: 2, mods: mods(input.text) };
    case 'triple_click':
      return { kind: 'click', ...at(), button: 'left', count: 3, mods: mods(input.text) };
    case 'mouse_move': {
      const [x, y] = pair(input.coordinate, name);
      return { kind: 'move', x, y };
    }
    case 'left_click_drag': {
      const [x, y] = pair(input.start_coordinate, name);
      const [x2, y2] = pair(input.coordinate, name);
      return { kind: 'drag', x, y, x2, y2 };
    }
    case 'left_mouse_down':
      return { kind: 'down' };
    case 'left_mouse_up':
      return { kind: 'up' };
    case 'scroll':
      return { kind: 'scroll', ...at(), dir: input.scroll_direction as 'up', amount: n(input.scroll_amount, name) };
    case 'type':
      return { kind: 'type', text: String(input.text ?? '') };
    case 'key':
      return { kind: 'key', combo: String(input.text ?? ''), repeat: typeof input.repeat === 'number' ? input.repeat : 1 };
    case 'hold_key':
      return { kind: 'hold', combo: String(input.text ?? ''), seconds: n(input.duration, name) };
    case 'wait':
      return { kind: 'wait', seconds: n(input.duration, name) };
    default:
      throw new Error(`Unknown action ${name}`);
  }
}

export type Step = z.infer<(typeof stepsShape)['steps']>[number];
export function fromStep(s: Step): Action {
  const at = s.x !== undefined && s.y !== undefined ? { x: s.x, y: s.y } : {};
  switch (s.op) {
    case 'click':
      return { kind: 'click', ...at, button: 'left', count: 1 };
    case 'double_click':
      return { kind: 'click', ...at, button: 'left', count: 2 };
    case 'triple_click':
      return { kind: 'click', ...at, button: 'left', count: 3 };
    case 'right_click':
      return { kind: 'click', ...at, button: 'right', count: 1 };
    case 'move':
      return { kind: 'move', x: n(s.x, 'move'), y: n(s.y, 'move') };
    case 'drag':
      return { kind: 'drag', x: n(s.x, 'drag'), y: n(s.y, 'drag'), x2: n(s.x2, 'drag'), y2: n(s.y2, 'drag') };
    case 'scroll':
      return { kind: 'scroll', ...at, dir: s.dir ?? 'down', amount: s.amount ?? 5 };
    case 'type':
      return { kind: 'type', text: s.text ?? '' };
    case 'key':
      return { kind: 'key', combo: s.text ?? '', repeat: s.amount ?? 1 };
    case 'wait':
      return { kind: 'wait', seconds: s.amount ?? 1 };
  }
}

export const toMarks = (input: unknown): Mark[] => z.object(markShape).parse(input).marks;

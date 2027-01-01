import type { Action, Frame, Mark } from '../../shared/types';
import type { Usage } from '../fuel';

/** What a brain can do to the world. The session implements this, so both engines go through one gate. */
export interface Rig {
  say(delta: string): void;
  /** Runs one step. Throws if you stopped it, returns a refusal as text if the gate said no. */
  act(a: Action, frame: Frame): Promise<{ ok: boolean; note: string }>;
  show(marks: Mark[], frame: Frame): void;
  ask(title: string, detail: string): Promise<boolean>;
  /** A fresh picture, taken once the screen has settled. A region comes back enlarged. */
  look(region?: [number, number, number, number]): Promise<Frame>;
  spent(lane: 'watch' | 'drive', model: string, usage: Usage): void;
}

export interface Turn {
  words: string;
  frame: Frame;
  /** Journal, mode and anything else worth knowing, as plain text. */
  context: string;
  canDrive: boolean;
}

export interface Glance {
  note: string;
  say: string | null;
}

export type Trouble = 'credits' | 'plan' | 'auth' | 'busy' | 'offline' | 'other';
export class BrainError extends Error {
  constructor(
    public kind: Trouble,
    message: string,
  ) {
    super(message);
  }
}

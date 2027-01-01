/** What the app is allowed to do. */
export type Mode = 'ride' | 'drive';

/** What it is doing right now. The strip shows this. */
export type Phase = 'paused' | 'watching' | 'hearing' | 'thinking' | 'talking' | 'driving' | 'asking';

export interface Settings {
  /** both: watching runs on API credits, talking and driving run on your Claude plan. */
  engine: 'both' | 'credits' | 'plan';
  talkModel: string;
  watchModel: string;
  planModel: string;
  effort: 'low' | 'medium' | 'high';
  /** Dollars of API credit that come with your plan each month. */
  monthlyCredit: number;
  /** Day of the month the credit refreshes, 1 to 28. */
  cycleDay: number;
  /** Percent of your weekly plan limit to leave alone for your other Claude work. */
  keepPlanFree: number;
  watch: 'off' | 'relaxed' | 'normal' | 'close';
  remarks: 'asked' | 'matters' | 'chatty';
  mic: 'open' | 'name' | 'off';
  voiceOn: boolean;
  voiceId: number;
  voiceSpeed: number;
  ear: 'quick' | 'parakeet' | 'moonshine';
  cursor: 'slow' | 'normal' | 'fast';
  /** Ask a small model what is under the pointer before each click. Needs an API key. */
  secondLook: boolean;
  /** If any open window title contains one of these, nothing is sent. */
  privateWords: string[];
  userName: string;
  /** Let the system blur what is behind the windows (Windows 11 and Mac). */
  frosted: boolean;
}

export const DEFAULTS: Settings = {
  engine: 'both',
  talkModel: 'claude-sonnet-5-6',
  watchModel: 'claude-haiku-5-5',
  planModel: 'sonnet',
  effort: 'low',
  monthlyCredit: 100,
  cycleDay: 1,
  keepPlanFree: 40,
  watch: 'normal',
  remarks: 'matters',
  mic: 'open',
  voiceOn: true,
  voiceId: 2,
  voiceSpeed: 1.1,
  ear: 'quick',
  cursor: 'normal',
  secondLook: true,
  privateWords: ['1Password', 'Bitwarden', 'Keychain', 'Passwords', 'Incognito', 'Private Browsing', 'InPrivate'],
  userName: '',
  frosted: true,
};

/** One picture of the screen. Claude's coordinates are in this picture's pixels. */
export interface Frame {
  data: string; // base64
  mime: 'image/webp' | 'image/jpeg' | 'image/png';
  w: number;
  h: number;
}

export type Button = 'left' | 'right' | 'middle';
export type Action =
  | { kind: 'move'; x: number; y: number }
  | { kind: 'click'; x?: number; y?: number; button: Button; count: 1 | 2 | 3; mods?: string[] }
  | { kind: 'drag'; x: number; y: number; x2: number; y2: number }
  | { kind: 'down' }
  | { kind: 'up' }
  | { kind: 'scroll'; x?: number; y?: number; dir: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { kind: 'type'; text: string }
  | { kind: 'key'; combo: string; repeat?: number }
  | { kind: 'hold'; combo: string; seconds: number }
  | { kind: 'wait'; seconds: number }
  | { kind: 'open'; target: string };

/** Something drawn over the screen. Numbers are in frame pixels until main converts them. */
export interface Mark {
  kind: 'point' | 'box' | 'arrow' | 'note';
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  title?: string;
  detail?: string;
}

/** Its own pointer, drawn on top of the screen. x and y are in the overlay's own units. */
export type Ghost = { t: 'go'; x: number; y: number; ms: number } | { t: 'click'; count: number } | { t: 'label'; text: string } | { t: 'hide' };

export interface Line {
  id: number;
  who: 'you' | 'codriver' | 'did' | 'notice';
  text: string;
  at: number;
}

export interface FuelView {
  /** 0 to 1, share of this week's credit still unspent. */
  weekLeft: number;
  weekSpent: number;
  weekShare: number;
  monthSpent: number;
  monthCap: number;
  /** Highest known use of the plan's weekly limit, 0 to 1, if Claude Code has reported it. */
  planWeek: number | null;
  planWindow: number | null;
  empty: boolean;
}

export interface View {
  phase: Phase;
  mode: Mode;
  muted: boolean;
  watching: boolean;
  eyesClosed: string | null;
  fuel: FuelView;
  caption: string;
  engineNote: string;
  /** What the gauge measures: this week's API credit, your Claude plan, or nothing yet. */
  gauge: { of: 'credits' | 'plan' | 'none'; left: number };
}

export interface Question {
  id: number;
  title: string;
  detail: string;
}

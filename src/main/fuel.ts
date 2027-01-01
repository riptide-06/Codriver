import type { FuelView } from '../shared/types';

/** Dollars per million tokens, from platform.claude.com/docs/en/about-claude/pricing (Dec 29, 2026). */
interface Price {
  in: number;
  out: number;
  write5m: number;
  write1h: number;
  read: number;
}
const PRICES: [prefix: string, price: Price][] = [
  ['claude-haiku-5-5', { in: 0.1, out: 0.5, write5m: 0.125, write1h: 0.2, read: 0.01 }],
  ['claude-sonnet-5', { in: 2, out: 10, write5m: 2.5, write1h: 4, read: 0.1 }],
  ['claude-opus-5', { in: 4, out: 20, write5m: 5, write1h: 8, read: 0.2 }],
  ['claude-fable-5', { in: 8, out: 40, write5m: 10, write1h: 16, read: 0.2 }],
];
/** A model this table does not know is billed here at the highest rate, so the gauge never flatters. */
const UNKNOWN: Price = { in: 10, out: 50, write5m: 12.5, write1h: 20, read: 1 };

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null;
}

export function costOf(model: string, u: Usage): number {
  let p = PRICES.find(([k]) => model.startsWith(k))?.[1] ?? UNKNOWN;
  const read = u.cache_read_input_tokens ?? 0;
  const h1 = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const m5 = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0);
  // Haiku 5.5 costs five times more once a prompt passes 100,000 tokens.
  if (model.startsWith('claude-haiku-5-5') && u.input_tokens + read + h1 + m5 > 100_000) {
    p = { in: p.in * 5, out: p.out * 5, write5m: p.write5m * 5, write1h: p.write1h * 5, read: p.read * 5 };
  }
  return (u.input_tokens * p.in + u.output_tokens * p.out + read * p.read + m5 * p.write5m + h1 * p.write1h) / 1e6;
}

const DAY = 86_400_000;

/** Start and end of the credit month that contains `now`. */
export function cycleOf(now: number, day: number): { start: number; end: number } {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), day);
  if (start.getTime() > now) start.setMonth(start.getMonth() - 1);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, day);
  return { start: start.getTime(), end: end.getTime() };
}

export interface Ledger {
  /** One entry per day and lane, so the file stays tiny. */
  days: Record<string, { watch: number; drive: number; calls: number }>;
}

const key = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Keeps API spending inside the credit that already comes with the plan.
 * Unspent credit expires each month, so whatever one week does not use is shared out over the weeks left.
 */
export class Fuel {
  /** Kept back so a call already in flight cannot run past the end. */
  static RESERVE = 1;
  planWeek: number | null = null;
  planWindow: number | null = null;
  private planWeekResets = 0;
  private planWindowResets = 0;
  private planShutUntil = 0;

  constructor(
    public ledger: Ledger,
    private cfg: () => { monthlyCredit: number; cycleDay: number; keepPlanFree: number },
    private save: (l: Ledger) => void = () => {},
    private clock: () => number = Date.now,
  ) {}

  add(lane: 'watch' | 'drive', model: string, u: Usage): number {
    const usd = costOf(model, u);
    const k = key(this.clock());
    const d = (this.ledger.days[k] ??= { watch: 0, drive: 0, calls: 0 });
    d[lane] += usd;
    d.calls++;
    this.save(this.ledger);
    return usd;
  }

  private spent(from: number, to: number): number {
    let sum = 0;
    for (const [k, d] of Object.entries(this.ledger.days)) {
      const [y, m, day] = k.split('-').map(Number);
      const t = new Date(y!, m! - 1, day!).getTime();
      if (t >= from && t < to) sum += d.watch + d.drive;
    }
    return sum;
  }

  view(): FuelView {
    const now = this.clock();
    const { monthlyCredit, cycleDay } = this.cfg();
    const cap = Math.max(0, monthlyCredit - Fuel.RESERVE);
    const { start, end } = cycleOf(now, cycleDay);
    // Whole local days, so a clock change never splits one.
    const s = new Date(start);
    const week = Math.floor(Math.round((new Date(now).setHours(0, 0, 0, 0) - start) / DAY) / 7);
    const weekStart = new Date(s.getFullYear(), s.getMonth(), s.getDate() + week * 7).getTime();
    const monthSpent = this.spent(start, end);
    const before = this.spent(start, weekStart);
    const weeksLeft = Math.max(1, (end - weekStart) / (7 * DAY));
    const weekShare = Math.max(0, cap - before) / weeksLeft;
    const weekSpent = monthSpent - before;
    if (this.planWeekResets && now > this.planWeekResets) this.planWeek = null;
    if (this.planWindowResets && now > this.planWindowResets) this.planWindow = null;
    return {
      weekLeft: weekShare > 0 ? Math.max(0, 1 - weekSpent / weekShare) : 0,
      weekSpent,
      weekShare,
      monthSpent,
      monthCap: cap,
      planWeek: this.planWeek,
      planWindow: this.planWindow,
      empty: monthSpent >= cap,
    };
  }

  /** Hard stop for the API: false once the month's credit is gone. */
  creditsOpen(): boolean {
    return !this.view().empty;
  }

  /** Watching stretches out when the week is running low, and stops when it is spent. */
  watchPace(): number {
    const { weekLeft, empty } = this.view();
    if (empty || weekLeft <= 0) return Infinity;
    return weekLeft < 0.1 ? 4 : weekLeft < 0.25 ? 2 : 1;
  }

  /** Claude Code reports how much of the plan is used. */
  planReport(info: { status: string; rateLimitType?: string; utilization?: number; resetsAt?: number }): void {
    const u = info.utilization === undefined ? null : info.utilization > 1.5 ? info.utilization / 100 : info.utilization;
    const resets = info.resetsAt ? (info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt) : 0;
    if (info.rateLimitType?.startsWith('seven_day') && u !== null) {
      this.planWeek = Math.max(u, info.rateLimitType === 'seven_day' ? 0 : (this.planWeek ?? 0));
      this.planWeekResets = resets;
    }
    if (info.rateLimitType === 'five_hour' && u !== null) {
      this.planWindow = u;
      this.planWindowResets = resets;
    }
    if (info.status === 'rejected') this.planShutUntil = resets || this.clock() + 15 * 60_000;
  }

  planOpen(): boolean {
    const now = this.clock();
    if (now < this.planShutUntil) return false;
    const limit = 1 - this.cfg().keepPlanFree / 100;
    return !(this.planWeek !== null && now < (this.planWeekResets || Infinity) && this.planWeek >= limit);
  }
}

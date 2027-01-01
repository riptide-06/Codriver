import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costOf, cycleOf, Fuel, type Usage } from '../src/main/fuel';

const use = (p: Partial<Usage> = {}): Usage => ({ input_tokens: 0, output_tokens: 0, ...p });
const at = (s: string) => new Date(`${s}T12:00:00`).getTime();
const cfg = { monthlyCredit: 100, cycleDay: 1, keepPlanFree: 40 };

test('costs match the published prices', () => {
  assert.equal(costOf('claude-haiku-5-5', use({ input_tokens: 1e5 })), 0.01);
  assert.ok(Math.abs(costOf('claude-sonnet-5-6', use({ input_tokens: 1e6, output_tokens: 1e6 })) - 12) < 1e-9);
  assert.ok(Math.abs(costOf('claude-opus-5-6', use({ cache_read_input_tokens: 1e6 })) - 0.2) < 1e-9);
  assert.ok(Math.abs(costOf('claude-sonnet-5-6', use({ cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 1e6 }, cache_creation_input_tokens: 2e6 })) - 6.5) < 1e-9);
  assert.ok(Math.abs(costOf('claude-haiku-5-5', use({ input_tokens: 2e5 })) - 0.1) < 1e-9, 'long Haiku prompts cost five times more');
  assert.ok(costOf('claude-something-new', use({ input_tokens: 1e6 })) >= 10, 'unknown models are assumed expensive');
});

test('the month turns over on the right day', () => {
  const c = cycleOf(at('2026-12-29'), 15);
  assert.equal(new Date(c.start).getDate(), 15);
  assert.equal(new Date(c.start).getMonth(), 11);
  assert.equal(new Date(c.end).getMonth(), 0);
  const d = cycleOf(at('2027-01-03'), 15);
  assert.equal(new Date(d.start).getMonth(), 11);
});

test('a quiet week hands its fuel to the weeks after it', () => {
  let now = at('2026-12-02');
  const f = new Fuel({ days: {} }, () => cfg, () => {}, () => now);
  const first = f.view().weekShare;
  assert.ok(Math.abs(first - 99 / (31 / 7)) < 0.01, `about $22 a week, got ${first}`);
  now = at('2026-12-09');
  assert.ok(f.view().weekShare > first * 1.2, 'nothing was spent, so week two gets more');
  now = at('2026-12-30');
  assert.ok(Math.abs(f.view().weekShare - 99) < 0.01, 'last days of the month: use it or lose it');
});

test('spending empties the gauge, slows the watching, then stops the API for good', () => {
  let now = at('2026-12-02');
  const f = new Fuel({ days: {} }, () => cfg, () => {}, () => now);
  assert.equal(f.watchPace(), 1);
  const share = f.view().weekShare;
  f.add('drive', 'claude-sonnet-5-6', use({ input_tokens: (share * 0.8 * 1e6) / 2 }));
  assert.ok(Math.abs(f.view().weekLeft - 0.2) < 0.001);
  assert.equal(f.watchPace(), 2);
  f.add('drive', 'claude-sonnet-5-6', use({ input_tokens: (share * 0.3 * 1e6) / 2 }));
  assert.equal(f.watchPace(), Infinity, 'watching stops when the week is spent');
  assert.ok(f.creditsOpen(), 'but you can still ask it things');
  f.add('drive', 'claude-sonnet-5-6', use({ input_tokens: (99 * 1e6) / 2 }));
  assert.ok(!f.creditsOpen(), 'and at the cap the API is off');
  now = at('2027-01-01');
  assert.ok(f.creditsOpen(), 'until the credit refreshes');
});

test('it leaves your set share of the Claude plan alone', () => {
  let now = at('2026-12-02');
  const f = new Fuel({ days: {} }, () => cfg, () => {}, () => now);
  assert.ok(f.planOpen());
  f.planReport({ status: 'allowed', rateLimitType: 'seven_day', utilization: 0.55, resetsAt: (now + 86_400_000) / 1000 });
  assert.ok(f.planOpen());
  f.planReport({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.61, resetsAt: (now + 86_400_000) / 1000 });
  assert.ok(!f.planOpen(), '40% was set aside');
  now += 2 * 86_400_000;
  assert.ok(f.planOpen(), 'a new week opens it again');
  f.planReport({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: (now + 3_600_000) / 1000 });
  assert.ok(!f.planOpen());
});

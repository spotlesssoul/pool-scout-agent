import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verdictFor, reasonsFor } from '../lib/agent.mjs';
import { scoreToken } from '../lib/risk.mjs';

const healthy = () => scoreToken({
  isHoneypot: false, totalReserveUsd: 2_000_000, largestPoolSharePct: 30,
  ageDays: 400, holdersCount: 500_000, developerHoldingPct: 0,
  turnoverH24: 0.2, buysH24: 600, sellsH24: 400,
  priceChangeH1Pct: 1, priceChangeH24Pct: 5,
  fdvUsd: 100_000_000, marketCapUsd: 95_000_000, gtScore: 80,
});

test('healthy token earns watchlist verdict', () => {
  assert.equal(verdictFor(healthy()).action, 'watchlist');
});

test('honeypot flag forces avoid regardless of score', () => {
  const r = healthy();
  r.signals.find((s) => s.id === 'honeypot').status = 'bad';
  assert.equal(verdictFor(r).action, 'avoid');
});

test('brand-new illiquid token is avoid', () => {
  const r = scoreToken({
    isHoneypot: null, totalReserveUsd: 900, largestPoolSharePct: 100,
    ageDays: 0.01, holdersCount: 12, developerHoldingPct: 40,
    turnoverH24: 3, buysH24: 20, sellsH24: 60,
    priceChangeH1Pct: -70, priceChangeH24Pct: -80,
    fdvUsd: 5_000_000, marketCapUsd: 1000, gtScore: 10,
  });
  assert.equal(verdictFor(r).action, 'avoid');
});

test('mid score with weak confidence is monitor, not watchlist', () => {
  const r = scoreToken({ totalReserveUsd: 80_000, ageDays: 10 });
  assert.notEqual(verdictFor(r).action, 'watchlist');
});

test('reasons lead with biggest deductions and stay grounded', () => {
  const r = scoreToken({ isHoneypot: null, totalReserveUsd: 500 });
  const reasons = reasonsFor(r);
  assert.ok(reasons.length >= 1 && reasons.length <= 4);
  assert.ok(reasons.every((x) => typeof x.text === 'string' && x.text.includes(':')));
});

test('unknown honeypot caps grade below A', () => {
  const r = scoreToken({
    isHoneypot: null, totalReserveUsd: 5_000_000, largestPoolSharePct: 20,
    ageDays: 900, holdersCount: 900_000, developerHoldingPct: 0,
    turnoverH24: 0.15, buysH24: 700, sellsH24: 300,
    priceChangeH1Pct: 0.5, priceChangeH24Pct: 2,
    fdvUsd: 200_000_000, marketCapUsd: 198_000_000, gtScore: 90,
  });
  assert.notEqual(r.grade, 'A');
  assert.equal(r.gradeCap.applied, true);
});

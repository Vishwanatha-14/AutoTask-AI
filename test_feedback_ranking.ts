import assert from 'node:assert/strict';

import {
  summarizeExecutions,
  isFailureSuppressed,
  rankScore,
  shouldSuppressCandidate,
  computeLearningUpdate,
  REPEATED_FAILURE_SUPPRESSION_LIMIT,
  RECENT_WINDOW_EXECUTIONS,
} from './src/engine/mining/learningFeedback';

// ============================================================
// Feedback-driven ranking: statistics, decay, suppression.
// All deterministic (explicit nowMs); no authorization involved.
// ============================================================

const NOW = new Date('2026-09-12T12:00:00.000Z').getTime();
const day = 86400000;
const iso = (ms: number): string => new Date(ms).toISOString();

function rec(ok: boolean, atMs: number) {
  return { execution_status: ok ? 'success' : 'failed', executed_at: iso(atMs) };
}

// ---- 1. Statistics summarize history faithfully ----
{
  const stats = summarizeExecutions(
    [rec(false, NOW - 3 * day), rec(true, NOW - 2 * day), rec(false, NOW - day), rec(false, NOW)],
    1
  );
  assert.equal(stats.total, 4, 'total executions');
  assert.equal(stats.success, 1, 'successes');
  assert.equal(stats.failure, 3, 'failures');
  assert.equal(stats.successRate, 0.25, 'overall rate');
  assert.equal(stats.recentTotal, 4, 'recent window covers short history');
  assert.equal(stats.recentSuccessRate, 0.25, 'recent rate');
  assert.equal(stats.lastSuccessAt, iso(NOW - 2 * day), 'last success timestamp');
  assert.equal(stats.lastFailureAt, iso(NOW), 'last failure timestamp');
  assert.equal(stats.consecutiveFailures, 2, 'trailing failure streak');
  assert.equal(stats.rejectionCount, 1, 'rejections counted');
}

{
  const empty = summarizeExecutions([]);
  assert.deepEqual(
    [empty.total, empty.consecutiveFailures, empty.rejectionCount],
    [0, 0, 0],
    'empty history is neutral, not an error'
  );
  assert.equal(empty.lastSuccessAt, null, 'no timestamps without history');
}

// ---- 2. Success increases ranking; 3. failure decreases it ----
{
  const base = 0.7;
  const clean = rankScore({
    confidence: base,
    stats: summarizeExecutions([rec(true, NOW - day), rec(true, NOW)]),
    nowMs: NOW,
  });
  const mixed = rankScore({ confidence: base, stats: summarizeExecutions([]), nowMs: NOW });
  const failing = rankScore({
    confidence: base,
    stats: summarizeExecutions([rec(false, NOW - day), rec(false, NOW)]),
    nowMs: NOW,
  });
  assert.ok(clean > mixed, 'successful history outranks no history');
  assert.ok(failing < mixed, 'failing history ranks below no history');
  assert.ok(clean > failing, 'success outranks failure at equal confidence');
}

// ---- 4. Repeated failures eventually suppress ----
assert.equal(REPEATED_FAILURE_SUPPRESSION_LIMIT, 3, 'documented suppression threshold');
{
  const two = summarizeExecutions([rec(false, NOW - day), rec(false, NOW)]);
  assert.equal(isFailureSuppressed(two), false, 'two failures still eligible');
  const three = summarizeExecutions([rec(false, NOW - 2 * day), rec(false, NOW - day), rec(false, NOW)]);
  assert.equal(isFailureSuppressed(three), true, 'three consecutive failures suppress rediscovery');
  const broken = summarizeExecutions([rec(false, NOW - 2 * day), rec(true, NOW - day), rec(false, NOW)]);
  assert.equal(isFailureSuppressed(broken), false, 'a success breaks the streak');
}

// ---- 5. Successful recovery increases confidence ----
{
  const before = computeLearningUpdate(
    0.7,
    { total: 2, success: 0 },
    { success_rate: 0, confidence_score: 0.5, frequency: 2 }
  );
  const after = computeLearningUpdate(
    0.7,
    { total: 3, success: 1 },
    { success_rate: 0, confidence_score: before.confidence_score, frequency: 2 }
  );
  assert.ok(after.confidence_score > before.confidence_score, 'recovery raises confidence');
  assert.equal(after.success_rate, 0.333, 'rate reflects the full history');
}

// ---- 6. Rejection suppresses rediscovery (incl. repeated stale) ----
{
  const sig = 'app|x >> app|y';
  const old = iso(NOW - 8 * day);
  assert.equal(
    shouldSuppressCandidate(sig, [{ signature: sig, approval_status: 'rejected', rejected_at: old }], NOW).suppress,
    false,
    'single stale rejection is reconsidered'
  );
  assert.equal(
    shouldSuppressCandidate(
      sig,
      [
        { signature: sig, approval_status: 'rejected', rejected_at: old },
        { signature: sig, approval_status: 'rejected', rejected_at: iso(NOW - 30 * day) },
      ],
      NOW
    ).suppress,
    true,
    'repeated rejections suppress regardless of age'
  );
}

// ---- 7. Old history decays appropriately (bounded) ----
{
  const fresh = rankScore({
    confidence: 0.7,
    stats: summarizeExecutions([rec(true, NOW - day), rec(true, NOW)]),
    nowMs: NOW,
  });
  const stale = rankScore({
    confidence: 0.7,
    stats: summarizeExecutions([
      rec(true, NOW - 90 * day),
      rec(true, NOW - 89 * day),
    ]),
    nowMs: NOW,
  });
  assert.ok(stale < fresh, 'stale success decays below fresh success');
  const ancient = rankScore({
    confidence: 0.7,
    stats: summarizeExecutions([rec(true, NOW - 400 * day)]),
    nowMs: NOW,
  });
  assert.ok(ancient >= 0.05, 'decay never breaches the lower bound');
  assert.ok(
    ancient >= 0.7 - 0.15 - 0.001,
    'decay never exceeds the documented 0.15 cap'
  );
}

// ---- 8. Ranking grants nothing: bounds + no side effects ----
{
  for (const stats of [
    summarizeExecutions([]),
    summarizeExecutions([rec(true, NOW)]),
    summarizeExecutions([rec(false, NOW - 100 * day), rec(false, NOW - 99 * day), rec(false, NOW - 98 * day)]),
  ]) {
    const score = rankScore({ confidence: 0.7, stats, nowMs: NOW });
    assert.ok(score >= 0.05 && score <= 0.95, 'rank stays bounded');
  }
  // Determinism: identical inputs (explicit clock) → identical output.
  const stats = summarizeExecutions([rec(true, NOW - day), rec(false, NOW)]);
  assert.equal(
    rankScore({ confidence: 0.7, stats, nowMs: NOW }),
    rankScore({ confidence: 0.7, stats, nowMs: NOW }),
    'ranking deterministic'
  );
  assert.equal(RECENT_WINDOW_EXECUTIONS, 5, 'documented recent window');
  // Suppression reasons never authorize: only booleans + reasons flow out.
  const verdict = shouldSuppressCandidate('s', []);
  assert.deepEqual(Object.keys(verdict).sort(), ['reason', 'suppress'], 'suppression carries no grants');
}

console.log('Feedback ranking tests passed.');

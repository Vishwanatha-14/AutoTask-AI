/**
 * AutoTask AI - Execution Feedback into Workflow Learning State (pure functions)
 *
 * This is the write side of "history is consumed":
 *
 *   1. computeLearningUpdate() turns stored execution history into new
 *      success_rate / confidence_score / frequency values.
 *   2. shouldSuppressCandidate() decides whether mining may re-propose a
 *      pattern, using existing workflows (duplicates) and rejections.
 *   3. Mining consumes both: candidates are ranked by live confidence and
 *      suppressed signatures are never re-proposed.
 *   4. summarizeExecutions() builds per-workflow statistics (totals, recent
 *      rates, streaks, timestamps, rejection counts) consumed by ranking.
 *   5. rankScore() orders candidates deterministically: recent success
 *      lifts, repeated failure drags, stale history decays, all bounded.
 *
 * Success-rate definition: successful executions / total completed
 * executions for the workflow, from stored execution records.
 *
 * Confidence-update definition (deterministic, bounded to [0.05, 0.95]):
 *   confidence = clamp(0.7 * successRate + 0.3 * minedBase)
 * where minedBase is the confidence the pattern was mined with. Rationale:
 * observed execution outcomes dominate (0.7) while the original mining
 * evidence still counts (0.3), so a workflow with a strong mining signal
 * but one early failure is penalized, not zeroed. With no executions the
 * previous values are returned unchanged.
 *
 * Ranking definition (deterministic, bounded to [0.05, 0.95]):
 *   rank = clamp(confidence
 *          + 0.08 * (recentSuccessRate - 0.5)      (recent history pulls)
 *          - 0.04 * min(consecutiveFailures, 3)    (failure streaks drag)
 *          - min(0.15, 0.005 * idleDays))          (bounded staleness decay)
 * idleDays counts from the latest execution (or rejection) to now; fresh
 * or never-run candidates decay nothing. Ranking never authorizes
 * anything: approval, policy, and emergency stop still gate execution.
 */

export interface ExecutionHistorySummary {
  total: number;
  success: number;
}

export interface LearningState {
  success_rate: number;
  confidence_score: number;
  frequency: number;
}

export interface LearningUpdate extends LearningState {
  changed: boolean;
}

const REJECTION_SUPPRESSION_MS = 7 * 86400000;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clampConfidence(value: number): number {
  return Math.min(0.95, Math.max(0.05, round3(value)));
}

export function computeLearningUpdate(
  minedConfidence: number,
  history: ExecutionHistorySummary,
  previous: LearningState
): LearningUpdate {
  if (!history || history.total <= 0) {
    return { ...previous, changed: false };
  }
  const success = Math.max(0, Math.min(history.total, Math.floor(history.success)));
  const successRate = round3(success / history.total);
  const minedBase = Number.isFinite(minedConfidence)
    ? Math.min(1, Math.max(0, minedConfidence))
    : previous.confidence_score;
  return {
    success_rate: successRate,
    confidence_score: clampConfidence(0.7 * successRate + 0.3 * minedBase),
    frequency: history.total,
    changed: true,
  };
}

export interface KnownWorkflowSignature {
  signature?: string;
  approval_status?: string;
  rejected_at?: string;
}

export function shouldSuppressCandidate(
  signature: string,
  known: KnownWorkflowSignature[],
  nowMs: number = Date.now()
): { suppress: boolean; reason: string } {
  for (const wf of known || []) {
    if (!wf || wf.signature !== signature) {
      continue;
    }
    if (wf.approval_status === 'rejected') {
      const rejectedMs = wf.rejected_at ? new Date(wf.rejected_at).getTime() : NaN;
      if (!Number.isNaN(rejectedMs) && nowMs - rejectedMs < REJECTION_SUPPRESSION_MS) {
        return { suppress: true, reason: 'rejected within the last 7 days' };
      }
      continue;
    }
    return { suppress: true, reason: `duplicate ${wf.approval_status || 'existing'} workflow` };
  }
  // Repeated user rejection outlives the 7-day window: two or more
  // rejections of the same signature suppress rediscovery outright.
  const rejectionCount = (known || []).filter(
    (wf) => wf && wf.signature === signature && wf.approval_status === 'rejected'
  ).length;
  if (rejectionCount >= 2) {
    return { suppress: true, reason: 'repeatedly rejected by operator' };
  }
  return { suppress: false, reason: 'no duplicate or recent rejection' };
}

export const REJECTION_SUPPRESSION_DAYS = 7;

/** Consecutive failures at or above this count suppress rediscovery. */
export const REPEATED_FAILURE_SUPPRESSION_LIMIT = 3;

/** Recent window (executions) for recentSuccessRate. */
export const RECENT_WINDOW_EXECUTIONS = 5;

export interface ExecutionRecordLike {
  execution_status: string;
  executed_at?: string;
}

export interface WorkflowExecutionStats {
  total: number;
  success: number;
  failure: number;
  successRate: number;
  recentTotal: number;
  recentSuccessRate: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  rejectionCount: number;
}

/**
 * Summarize stored execution records into ranking-relevant statistics.
 * Pure and deterministic. Rejections are counted from the separately
 * supplied count (rejection records live on workflows, not executions).
 */
export function summarizeExecutions(
  records: ExecutionRecordLike[],
  rejectionCount: number = 0
): WorkflowExecutionStats {
  const ordered = [...(records || [])].sort((a, b) =>
    String(a.executed_at || '').localeCompare(String(b.executed_at || ''))
  );
  const total = ordered.length;
  const success = ordered.filter((r) => r.execution_status === 'success').length;
  const recent = ordered.slice(-RECENT_WINDOW_EXECUTIONS);
  const recentSuccess = recent.filter((r) => r.execution_status === 'success').length;

  let consecutiveFailures = 0;
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (ordered[i].execution_status === 'success') {
      break;
    }
    consecutiveFailures++;
  }

  let lastSuccessAt: string | null = null;
  let lastFailureAt: string | null = null;
  for (const r of ordered) {
    if (!r.executed_at) {
      continue;
    }
    if (r.execution_status === 'success') {
      lastSuccessAt = r.executed_at;
    } else {
      lastFailureAt = r.executed_at;
    }
  }

  const round3 = (v: number): number => Math.round(v * 1000) / 1000;
  return {
    total,
    success,
    failure: total - success,
    successRate: total > 0 ? round3(success / total) : 1,
    recentTotal: recent.length,
    recentSuccessRate: recent.length > 0 ? round3(recentSuccess / recent.length) : 1,
    lastSuccessAt,
    lastFailureAt,
    consecutiveFailures,
    rejectionCount: Math.max(0, Math.floor(rejectionCount)),
  };
}

/** True when a failure streak must suppress rediscovery of the candidate. */
export function isFailureSuppressed(stats: WorkflowExecutionStats): boolean {
  return stats.consecutiveFailures >= REPEATED_FAILURE_SUPPRESSION_LIMIT;
}

export interface RankInput {
  confidence: number;
  stats: WorkflowExecutionStats | null;
  nowMs?: number;
}

/**
 * Deterministic candidate ranking score in [0.05, 0.95]. Rewards recent
 * success, penalizes failure streaks and stale history. Never grants
 * authorization of any kind.
 */
export function rankScore(input: RankInput): number {
  const base = Math.min(1, Math.max(0, input.confidence));
  const stats = input.stats;
  if (!stats || stats.total === 0) {
    return Math.min(0.95, Math.max(0.05, Math.round(base * 1000) / 1000));
  }
  const nowMs = input.nowMs !== undefined ? input.nowMs : Date.now();
  const candidates = [stats.lastSuccessAt, stats.lastFailureAt]
    .filter((iso): iso is string => typeof iso === 'string' && iso.length > 0)
    .map((iso) => new Date(iso).getTime())
    .filter((ms) => !Number.isNaN(ms) && ms <= nowMs);
  const idleDays =
    candidates.length === 0 ? 0 : (nowMs - Math.max(...candidates)) / 86400000;
  const score =
    base +
    0.08 * (stats.recentSuccessRate - 0.5) -
    0.04 * Math.min(stats.consecutiveFailures, 3) -
    Math.min(0.15, 0.005 * idleDays);
  return Math.min(0.95, Math.max(0.05, Math.round(score * 1000) / 1000));
}

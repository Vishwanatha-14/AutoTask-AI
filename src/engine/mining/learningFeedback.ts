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
  return { suppress: false, reason: 'no duplicate or recent rejection' };
}

export const REJECTION_SUPPRESSION_DAYS = 7;

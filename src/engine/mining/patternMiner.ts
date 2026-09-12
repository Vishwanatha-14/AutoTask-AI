/**
 * AutoTask AI - Deterministic Observation-Driven Pattern Miner (first generation)
 *
 * This is NOT machine-learning model training. It is deterministic sequence
 * mining over persisted semantic observations:
 *
 *   1. Read timestamped semantic events (existing SemanticEvent schema only).
 *   2. Normalize each event to `application|action|element` (lowercased).
 *   3. Slide ordered n-gram windows over the time-ordered stream and group
 *      identical sequences. Ordering is significant: A→B→C ≠ A→C→B.
 *   4. Count NON-OVERLAPPING occurrences whose internal event gaps fit
 *      inside a configurable time window.
 *   5. Emit patterns meeting repetition + confidence thresholds.
 *   6. Map pattern events to ActionRegistry actions. Anything unmappable
 *      yields no executable candidate (fail closed, never guessed).
 *
 * The stream is first segmented into likely workflow instances: a gap
 * longer than instanceGapSeconds (default 30 minutes) starts a new
 * instance, so an entire day of activity is never treated as one
 * workflow. Matching never crosses instance boundaries.
 *
 * Frequency definition: non-overlapping occurrence count of the exact
 * ordered sequence within the analyzed instances.
 *
 * Confidence definition (deterministic evidence score, bounded [0.05, 0.95]):
 *   score = 0.30
 *         + min(occurrences - 1, 4) * 0.09        (repetition, cap +0.36)
 *         + min(distinctInstances - 1, 3) * 0.05  (cross-instance, cap +0.15)
 *         + min(distinctDays - 1, 3) * 0.03       (cross-day, cap +0.09)
 *         + 0.10 * temporalConsistency            (start-time regularity)
 *         + 0.08 * orderConsistency               (1 when no conflicting order seen)
 *         + 0.05 * contextConsistency             (window-title agreement)
 *         - 0.15 * partialRatio                   (partial/conflicting evidence)
 *         + executionAdjust                        (from prior executions, ±0.10)
 * where temporalConsistency = 1 - min(1, stddevHours/6) over occurrence
 * start times-of-day (local wall clock, linear scale: routines straddling
 * midnight score lower), orderConsistency = occ/(occ + conflictingOrder),
 * contextConsistency = share of occurrences with the modal window title,
 * and partialRatio = partials/(occurrences + partials). Rationale: direct
 * repetition dominates, but regularity, agreement, and prior outcomes all
 * carry calibrated weight while conflicting/partial evidence penalizes.
 */

import { ActionRegistry } from '../actionRegistry';
import { PrivacyFilter } from '../security/privacyFilter';
import { DataSensitivity } from '../security/types';
import type { PlannedStep } from '../planner/workflowPlanner';
import type { ConditionNode } from '../triggers/types';
import type { ScheduleConfig } from '../triggers/types';

export interface SemanticObservation {
  id?: string;
  event_id?: string;
  timestamp: string;
  application: string;
  window_title?: string;
  action_type: string;
  element_name?: string;
  element_type?: string;
  context?: Record<string, any>;
  sensitivity?: string;
}

export interface MinerOptions {
  /** Minimum non-overlapping occurrences to qualify. Default 2. */
  minOccurrences?: number;
  /** Minimum sequence length. Default 2. */
  minSequenceLength?: number;
  /** Maximum sequence length. Default 4. */
  maxSequenceLength?: number;
  /** Max seconds between consecutive events inside one occurrence. Default 600. */
  maxGapSeconds?: number;
  /** Gap starting a new workflow instance. Default 1800 (30 minutes). */
  instanceGapSeconds?: number;
  /** Minimum confidence to emit. Default 0.6. */
  minConfidence?: number;
  /** Most-recent events to analyze (cap). Default 500. */
  maxEvents?: number;
  /**
   * Prior execution evidence by pattern signature
   * ({ total, success }), e.g. built from stored execution records.
   * Adjusts scores by ±0.10; absent entries adjust nothing.
   */
  executionHistory?: Record<string, { total: number; success: number }>;
}

export interface NormalizedPatternEvent {
  application: string;
  action_type: string;
  element_name: string;
  window_title: string;
}

export interface MinedPattern {
  /** Stable signature of the normalized ordered sequence. */
  signature: string;
  sequence: NormalizedPatternEvent[];
  /** Non-overlapping occurrence count (the frequency). */
  occurrences: number;
  distinctDays: number;
  /** Distinct workflow instances containing the pattern. */
  distinctInstances: number;
  avgGapSeconds: number;
  frequency: number;
  confidence: number;
  /** Share of occurrences with no conflicting-order sibling. */
  orderConsistency: number;
  /** Start-time regularity in [0, 1]. */
  temporalConsistency: number;
  /** Modal window-title share in [0, 1]. */
  contextConsistency: number;
  firstSeenAt: string;
  lastSeenAt: string;
  /** ISO start timestamps of each non-overlapping occurrence (trigger derivation). */
  occurrenceStarts: string[];
  evidenceEventIds: string[];
}

export interface MappedActionStep {
  action_name: string;
  target_element: string;
  parameters: Record<string, any>;
}

export interface MinedCandidate {
  pattern: MinedPattern;
  workflowName: string;
  intent: string;
  /** Registry-checked steps ready for validatePlan. Empty when unmappable. */
  steps: PlannedStep[];
  /**
   * Workflow inputs for parameterized candidates: variable name to safe
   * default (first observed value). Steps reference them as
   * ${workflow.inputs.<name>} through the existing ContextResolver.
   * Empty for literal candidates.
   */
  inputs: Record<string, any>;
  /** Set when no executable candidate could be derived (fail closed). */
  unmappableReason?: string;
  /** Trigger suggestion (without id/workflow binding) or null for manual. */
  suggestedTrigger: {
    trigger_type: 'event' | 'schedule';
    condition_tree?: ConditionNode;
    schedule_config?: ScheduleConfig;
  } | null;
  triggerDerivation: string;
}

const DEFAULTS: Required<Omit<MinerOptions, 'executionHistory'>> & Pick<MinerOptions, 'executionHistory'> = {
  minOccurrences: 2,
  minSequenceLength: 2,
  maxSequenceLength: 4,
  maxGapSeconds: 600,
  instanceGapSeconds: 1800,
  minConfidence: 0.6,
  maxEvents: 500,
};

export function normalizeApplicationName(raw: string): string {
  return (raw || '').toLowerCase().replace(/\.exe$/, '').trim();
}

function normalizeEvent(event: SemanticObservation): NormalizedPatternEvent {
  return {
    application: (event.application || 'unknown').toLowerCase().trim(),
    action_type: (event.action_type || 'unknown').toLowerCase().trim(),
    element_name: (event.element_name || '').toLowerCase().trim(),
    window_title: (event.window_title || '').toLowerCase().trim(),
  };
}

function eventKey(normalized: NormalizedPatternEvent): string {
  return `${normalized.application}|${normalized.action_type}|${normalized.element_name}`;
}

function toMs(timestamp: string): number {
  const ms = new Date(timestamp).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function clampConfidence(value: number): number {
  return Math.min(0.95, Math.max(0.05, Math.round(value * 1000) / 1000));
}

export interface EvidenceScoreInput {
  occurrences: number;
  distinctInstances: number;
  distinctDays: number;
  /** Start times-of-day evidence, used for temporal consistency. */
  startTimes: Date[];
  /** Conflicting-order occurrence count (same events, different order). */
  conflicts: number;
  /** Partial (proper sub-sequence) occurrence count. */
  partials: number;
  /** Modal window-title share in [0, 1]. */
  contextShare: number;
  /** Prior executions, when known. */
  executionTotal?: number;
  executionSuccess?: number;
}

export interface EvidenceScore {
  /** Final bounded score in [0.05, 0.95]. */
  score: number;
  temporalConsistency: number;
  orderConsistency: number;
  contextConsistency: number;
  partialRatio: number;
  historyAdjust: number;
}

export function scoreEvidence(input: EvidenceScoreInput): EvidenceScore {
  const occ = Math.max(0, Math.floor(input.occurrences));
  const instances = Math.max(0, Math.floor(input.distinctInstances));
  const days = Math.max(0, Math.floor(input.distinctDays));

  let temporal = 1;
  if (input.startTimes.length >= 2) {
    const hours = input.startTimes.map((d) => d.getHours() + d.getMinutes() / 60);
    const mean = hours.reduce((a, b) => a + b, 0) / hours.length;
    const variance = hours.reduce((a, b) => a + (b - mean) * (b - mean), 0) / hours.length;
    temporal = 1 - Math.min(1, Math.sqrt(variance) / 6);
  }
  const conflicts = Math.max(0, Math.floor(input.conflicts));
  const partials = Math.max(0, Math.floor(input.partials));
  const order = occ + conflicts > 0 ? occ / (occ + conflicts) : 1;
  const partialRatio = occ + partials > 0 ? partials / (occ + partials) : 0;
  const context = Math.min(1, Math.max(0, input.contextShare));

  let historyAdjust = 0;
  const total = Math.max(0, Math.floor(input.executionTotal || 0));
  if (total > 0) {
    const successRate = Math.min(1, Math.max(0, (input.executionSuccess || 0) / total));
    historyAdjust = 0.2 * (successRate - 0.5);
  }

  const round3 = (v: number): number => Math.round(v * 1000) / 1000;
  return {
    score: clampConfidence(
      0.3 +
        Math.min(Math.max(occ - 1, 0), 4) * 0.09 +
        Math.min(Math.max(instances - 1, 0), 3) * 0.05 +
        Math.min(Math.max(days - 1, 0), 3) * 0.03 +
        0.1 * temporal +
        0.08 * order +
        0.05 * context -
        0.15 * partialRatio +
        historyAdjust
    ),
    temporalConsistency: round3(temporal),
    orderConsistency: round3(order),
    contextConsistency: round3(context),
    partialRatio: round3(partialRatio),
    historyAdjust: round3(historyAdjust),
  };
}

/** Backwards-compatible numeric scorer over the evidence breakdown. */
export function computeEvidenceScore(input: EvidenceScoreInput): number {
  return scoreEvidence(input).score;
}

interface Match {
  key: string;
  start: number;
  end: number;
  firstMs: number;
  instance: number;
  title: string;
  gaps: number[];
  ids: string[];
}

/**
 * Split a time-ordered event list into likely workflow instances.
 * A gap longer than instanceGapSeconds starts a new instance, so one
 * day of activity is never treated as a single workflow.
 */
export function segmentInstances(timesMs: number[], instanceGapSeconds: number): number[] {
  const ids: number[] = [];
  let current = 0;
  for (let i = 0; i < timesMs.length; i++) {
    if (i > 0 && timesMs[i] - timesMs[i - 1] > instanceGapSeconds * 1000) {
      current++;
    }
    ids.push(current);
  }
  return ids;
}

/**
 * Mine ordered repeated sequences from stored observations.
 * Pure and deterministic: same input always yields the same output.
 */
export function minePatterns(
  events: SemanticObservation[],
  options: MinerOptions = {}
): MinedPattern[] {
  const opts = { ...DEFAULTS, ...options };
  const ordered = [...events]
    .filter((e) => e && e.timestamp && e.application && e.action_type)
    .sort((a, b) => toMs(a.timestamp) - toMs(b.timestamp))
    .slice(-Math.max(1, opts.maxEvents));

  if (ordered.length < opts.minSequenceLength) {
    return [];
  }

  const normalized = ordered.map(normalizeEvent);
  const times = ordered.map((e) => toMs(e.timestamp));
  const keys = normalized.map(eventKey);
  const minLen = Math.max(1, opts.minSequenceLength);
  const maxLen = Math.max(minLen, opts.maxSequenceLength);
  const instances = segmentInstances(times, Math.max(1, opts.instanceGapSeconds));

  const matchesByKey = new Map<string, Match[]>();

  for (let n = minLen; n <= maxLen; n++) {
    for (let i = 0; i + n <= keys.length; i++) {
      // Windows never cross instance boundaries.
      let crossBoundary = false;
      for (let k = 1; k < n; k++) {
        if (instances[i + k] !== instances[i]) {
          crossBoundary = true;
          break;
        }
      }
      if (crossBoundary) {
        continue;
      }
      const gaps: number[] = [];
      let fits = true;
      for (let k = 1; k < n; k++) {
        const gapSec = (times[i + k] - times[i + k - 1]) / 1000;
        if (gapSec < 0 || gapSec > opts.maxGapSeconds) {
          fits = false;
          break;
        }
        gaps.push(gapSec);
      }
      if (!fits) {
        continue;
      }
      const key = keys.slice(i, i + n).join(' >> ');
      const list = matchesByKey.get(key) || [];
      list.push({
        key,
        start: i,
        end: i + n - 1,
        firstMs: times[i],
        instance: instances[i],
        title: normalized[i].window_title,
        gaps,
        ids: ordered.slice(i, i + n).map((e) => String(e.event_id || e.id || '')),
      });
      matchesByKey.set(key, list);
    }
  }

  interface PickedSet {
    picked: Match[];
    occurrences: number;
  }
  const pickedByKey = new Map<string, PickedSet>();
  for (const [key, matches] of matchesByKey) {
    // Greedily select non-overlapping occurrences in time order.
    const picked: Match[] = [];
    const sorted = [...matches].sort((a, b) => a.start - b.start);
    let lastEnd = -1;
    for (const m of sorted) {
      if (m.start > lastEnd) {
        picked.push(m);
        lastEnd = m.end;
      }
    }
    pickedByKey.set(key, { picked, occurrences: picked.length });
  }

  // Multiset groups: keys with identical token bags. Sibling keys with a
  // different order are conflicting-order evidence for each other.
  const multisetOf = (key: string): string =>
    key.split(' >> ').sort().join(' >> ');
  const siblingOccurrences = new Map<string, number>();
  for (const [key, entry] of pickedByKey) {
    const bag = multisetOf(key);
    siblingOccurrences.set(bag, (siblingOccurrences.get(bag) || 0) + entry.occurrences);
  }

  // Partial evidence: occurrences of immediate contiguous sub-sequences
  // beyond those explained by the full pattern itself.
  const partialsOf = (key: string, occurrences: number): number => {
    const tokens = key.split(' >> ');
    if (tokens.length <= 1) {
      return 0;
    }
    let partial = 0;
    for (const sub of [
      tokens.slice(1).join(' >> '),
      tokens.slice(0, -1).join(' >> '),
    ]) {
      const subOcc = pickedByKey.get(sub)?.occurrences || 0;
      partial = Math.max(partial, subOcc - occurrences);
    }
    return Math.max(0, partial);
  };

  interface Candidate {
    pattern: MinedPattern;
    ranges: Array<[number, number]>;
  }
  const candidates: Candidate[] = [];

  for (const [key, entry] of pickedByKey) {
    const picked = entry.picked;
    if (picked.length < opts.minOccurrences) {
      continue;
    }
    const days = new Set(
      picked.map((m) => new Date(m.firstMs).toISOString().slice(0, 10))
    );
    const instanceSet = new Set(picked.map((m) => m.instance));
    const allGaps = picked.flatMap((m) => m.gaps);
    const avgGap = allGaps.length === 0
      ? 0
      : Math.round((allGaps.reduce((a, b) => a + b, 0) / allGaps.length) * 10) / 10;
    const conflicts = Math.max(
      0,
      (siblingOccurrences.get(multisetOf(key)) || 0) - picked.length
    );
    const partials = partialsOf(key, picked.length);
    const titleCounts = new Map<string, number>();
    for (const m of picked) {
      titleCounts.set(m.title, (titleCounts.get(m.title) || 0) + 1);
    }
    const contextShare = Math.max(...titleCounts.values()) / picked.length;
    const history = opts.executionHistory?.[key];
    const evidence = scoreEvidence({
      occurrences: picked.length,
      distinctInstances: instanceSet.size,
      distinctDays: days.size,
      startTimes: picked.map((m) => new Date(m.firstMs)),
      conflicts,
      partials,
      contextShare,
      executionTotal: history?.total,
      executionSuccess: history?.success,
    });
    const confidence = evidence.score;
    if (confidence < opts.minConfidence) {
      continue;
    }
    const first = picked[0];
    const seqLen = first.end - first.start + 1;
    candidates.push({
      pattern: {
        signature: key,
        sequence: normalized.slice(first.start, first.start + seqLen),
        occurrences: picked.length,
        distinctDays: days.size,
        distinctInstances: instanceSet.size,
        avgGapSeconds: avgGap,
        frequency: picked.length,
        confidence,
        orderConsistency: evidence.orderConsistency,
        temporalConsistency: evidence.temporalConsistency,
        contextConsistency: evidence.contextConsistency,
        firstSeenAt: new Date(picked[0].firstMs).toISOString(),
        lastSeenAt: new Date(picked[picked.length - 1].firstMs).toISOString(),
        occurrenceStarts: picked.map((m) => new Date(m.firstMs).toISOString()),
        evidenceEventIds: picked.flatMap((m) => m.ids),
      },
      ranges: picked.map((m) => [m.start, m.end] as [number, number]),
    });
  }

  // Prefer longer sequences; drop shorter patterns whose every occurrence
  // overlaps an already-kept longer pattern's occurrence (deduplication /
  // subsumption: avoids A→B duplicating A→B→C while preserving genuinely
  // standalone repetitions of A→B).
  candidates.sort(
    (a, b) =>
      b.pattern.sequence.length - a.pattern.sequence.length ||
      b.pattern.confidence - a.pattern.confidence ||
      b.pattern.occurrences - a.pattern.occurrences
  );
  const kept: Candidate[] = [];
  const overlaps = (
    [s, e]: [number, number],
    [ks, ke]: [number, number]
  ): boolean => s <= ke && ks <= e;
  for (const candidate of candidates) {
    const covered = candidate.ranges.every(([s, e]) =>
      kept.some(
        (k) =>
          k.pattern.sequence.length > candidate.pattern.sequence.length &&
          k.ranges.some(([ks, ke]) => overlaps([s, e], [ks, ke]))
      )
    );
    if (!covered) {
      kept.push(candidate);
    }
  }

  return kept
    .map((k) => k.pattern)
    .sort((a, b) => b.confidence - a.confidence || b.occurrences - a.occurrences);
}

/**
 * Map one normalized pattern event to a registry action step.
 * Returns null when the event cannot safely map to an executable action.
 */
export function mapEventToAction(event: NormalizedPatternEvent): MappedActionStep | null {
  const app = normalizeApplicationName(event.application);
  if (!app || app === 'unknown') {
    return null;
  }
  const element = event.element_name || event.window_title || app;

  switch (event.action_type) {
    case 'window_focus':
      return {
        action_name: 'focus_window',
        target_element: app,
        parameters: { process_name: app },
      };
    case 'focus_spreadsheet':
    case 'read_inbox':
    case 'focus_channel':
    case 'edit_file':
    case 'navigate_page':
      // Window-transition observations carry no executable payload (no URL,
      // no text, no cell). The safe automation is opening/focusing the
      // application itself; anything more specific would be invented.
      return {
        action_name: 'open_application',
        target_element: app,
        parameters: { application: app },
      };
    case 'click_button':
    case 'click':
      if (!element) {
        return null;
      }
      return {
        action_name: 'click_button',
        target_element: element,
        parameters: { target_name: element, process_name: app },
      };
    case 'fill_input':
      return {
        action_name: 'fill_input',
        target_element: element,
        parameters: { control_name: element || undefined, process_name: app },
      };
    case 'type_text':
      return {
        action_name: 'type_text',
        target_element: element,
        parameters: { text: element, process_name: app, window_title: app },
      };
    case 'read_ui_state':
    case 'read':
      return {
        action_name: 'read_ui_state',
        target_element: element,
        parameters: { control_name: element || undefined, process_name: app },
      };
    case 'wait_for_element':
      return {
        action_name: 'wait_for_element',
        target_element: element,
        parameters: { control_name: element || undefined, process_name: app },
      };
    default:
      return null;
  }
}

/**
 * Shared registry gate for a single mapped step. Returns an
 * unmappable-reason string, or null when the step is safe to emit.
 * Used by both literal and generalized candidate builders so validation
 * can never drift between them.
 */
export function checkMappedStep(mapped: MappedActionStep): string | null {
  if (!ActionRegistry.has(mapped.action_name)) {
    return `Action '${mapped.action_name}' is not registered.`;
  }
  if (!ActionRegistry.isPlannerAvailable(mapped.action_name)) {
    const availability = ActionRegistry.getAvailability(mapped.action_name);
    return `Action '${mapped.action_name}' is ${availability.status}.`;
  }
  const paramCheck = ActionRegistry.validateParameters(mapped.action_name, mapped.parameters);
  if (!paramCheck.valid) {
    return `Parameter validation failed: ${paramCheck.errors.join('; ')}`;
  }
  return null;
}

function unmappableCandidate(
  pattern: MinedPattern,
  workflowName: string,
  reason: string,
  derivation: string
): MinedCandidate {
  return {
    pattern,
    workflowName,
    intent: `Repeated observed routine (${pattern.occurrences}x): ${pattern.signature}`,
    steps: [],
    inputs: {},
    unmappableReason: reason,
    suggestedTrigger: null,
    triggerDerivation: derivation,
  };
}

function workflowNameFor(sequence: NormalizedPatternEvent[]): string {
  return `Learned: ${sequence
    .map((e) => e.application.replace(/\.exe$/, ''))
    .filter((v, i, all) => all.indexOf(v) === i)
    .join(' + ')} routine`.slice(0, 100);
}

/**
 * Convert a mined pattern into an executable candidate.
 * Every step is checked against the live ActionRegistry (existence,
 * planner availability, parameter schema). Any failure yields
 * unmappableReason instead of a candidate — fail closed.
 */
export function patternToCandidate(pattern: MinedPattern): MinedCandidate {
  const workflowName = workflowNameFor(pattern.sequence);

  const seenApps = new Set<string>();
  const steps: PlannedStep[] = [];

  for (const event of pattern.sequence) {
    const mapped = mapEventToAction(event);
    if (!mapped) {
      return unmappableCandidate(
        pattern,
        workflowName,
        `Event '${event.action_type}' has no safe ActionRegistry mapping.`,
        'none (unmappable pattern)'
      );
    }
    const appKey = `${mapped.action_name}:${JSON.stringify(mapped.parameters)}`;
    if (mapped.action_name === 'open_application') {
      if (seenApps.has(appKey)) {
        continue;
      }
      seenApps.add(appKey);
    }
    const blocked = checkMappedStep(mapped);
    if (blocked) {
      return unmappableCandidate(pattern, workflowName, blocked, 'none (registry gate)');
    }
    steps.push({
      action_name: mapped.action_name,
      target_element: mapped.target_element,
      parameters: mapped.parameters,
      verification_type: ActionRegistry.getDefaultVerificationType(mapped.action_name) || 'schema_validation',
      expected_result: 'Step completed successfully',
      timeout_sec: ActionRegistry.getDefaultTimeout(mapped.action_name),
    });
  }

  if (steps.length === 0) {
    return unmappableCandidate(
      pattern,
      workflowName,
      'Pattern produced no steps.',
      'none (empty pattern)'
    );
  }

  return {
    pattern,
    workflowName,
    intent: `Repeated observed routine (${pattern.occurrences}x across ${pattern.distinctDays} day(s)): ${pattern.signature}`,
    steps,
    inputs: {},
    suggestedTrigger: deriveTrigger(pattern),
    triggerDerivation: describeTriggerDerivation(pattern),
  };
}

export function medianMinutesOfDay(dates: Date[]): number {
  const mins = dates
    .map((d) => d.getHours() * 60 + d.getMinutes())
    .sort((a, b) => a - b);
  return mins[Math.floor(mins.length / 2)];
}

export function toHHMM(minutes: number): string {
  const h = Math.max(0, Math.min(23, Math.floor(minutes / 60)));
  const m = Math.max(0, Math.min(59, Math.round(minutes % 60)));
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Derive a trigger from pattern evidence. Daily schedule when occurrences
 * cluster at the same time of day across multiple days; otherwise an
 * application-active event trigger when the pattern is single-application;
 * otherwise null (candidate stays manual). Deterministic.
 */
export function deriveTrigger(pattern: MinedPattern): MinedCandidate['suggestedTrigger'] {
  return deriveTriggerFromTimes(
    pattern,
    pattern.occurrenceStarts.map((iso) => new Date(iso))
  );
}

export function deriveTriggerFromTimes(
  pattern: MinedPattern,
  startTimes: Date[]
): MinedCandidate['suggestedTrigger'] {
  const validStarts = startTimes.filter((d) => !Number.isNaN(d.getTime()));
  if (validStarts.length >= 2 && pattern.distinctDays > 1) {
    const median = medianMinutesOfDay(validStarts);
    const withinWindow = validStarts.every(
      (d) => Math.abs(d.getHours() * 60 + d.getMinutes() - median) <= 30
    );
    if (withinWindow) {
      return {
        trigger_type: 'schedule',
        schedule_config: { type: 'daily', time: toHHMM(median) },
      };
    }
  }
  const apps = new Set(pattern.sequence.map((e) => e.application));
  if (apps.size === 1) {
    const app = normalizeApplicationName([...apps][0]);
    if (app && app !== 'unknown') {
      return {
        trigger_type: 'event',
        condition_tree: { type: 'application_active', application: app } as ConditionNode,
      };
    }
  }
  return null;
}

function describeTriggerDerivation(pattern: MinedPattern): string {
  const apps = new Set(pattern.sequence.map((e) => e.application));
  if (pattern.distinctDays > 1) {
    return 'time-clustered routine: daily schedule candidate when occurrence times align, else application trigger';
  }
  if (apps.size === 1) {
    return 'single-application routine: application_active trigger';
  }
  return 'multi-application routine without time cluster: manual candidate';
}

// ============================================================================
// Safe workflow parameterization (generalization)
// ============================================================================
//
// Problem: exact signatures embed observed values, so "Create folder
// Project A/B/C" never groups. Structural mining groups by
// `application|action` shape, then promotes only fields that provably vary
// across repeated occurrences into `${workflow.inputs.*}` variables with
// safe observed defaults (resolved by the existing ContextResolver).
//
// Safety contract (fail closed):
// - Application/process identity is NEVER parameterized (stable ownership).
// - A field becomes a variable only with >=3 occurrences AND >=2 distinct
//   values AND every distinct value passing isParameterizableValue.
// - SECRET-classified values (PrivacyFilter) or credential-like keywords
//   in ANY observed value disqualify the whole pattern.
// - Generalization applies a -0.05 confidence discount and never drops
//   below minConfidence.
// - If any exact sub-variant already qualifies alone, the exact path owns
//   it and no generalized duplicate is emitted (anti-over-generalization).
// - Every generated step passes the same checkMappedStep registry gate,
//   then the normal validatePlan + policy checks downstream.

/** Minimum occurrences before any field may become a variable. */
export const GENERALIZE_MIN_OCCURRENCES = 3;

/** Confidence discount applied to generalized candidates. */
export const GENERALIZE_DISCOUNT = 0.05;

const CREDENTIAL_VALUE_HINT =
  /\b(password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|ssn|credit|card|cvv|session|cookie|credential|auth)\b/i;

const PARAMETER_SAFE_VALUE = /^[A-Za-z0-9 _.\-()]{1,80}$/;

/**
 * Whether an observed value may become a workflow-input default.
 * Benign identifiers pass; SECRET-classified or credential-like values
 * never do. Constant (non-varying) fields are not gated here — they keep
 * today's literal behavior; only promotion to variables is gated.
 */
export function isParameterizableValue(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const text = value.trim();
  if (!PARAMETER_SAFE_VALUE.test(text)) {
    return false;
  }
  if (CREDENTIAL_VALUE_HINT.test(text)) {
    return false;
  }
  return PrivacyFilter.classify(text) !== DataSensitivity.SECRET;
}

/** Structural signature (shape without values); stable across variations. */
export function structuralSignatureOf(exactSignature: string): string {
  if (exactSignature.startsWith('struct::')) {
    return exactSignature;
  }
  const shape = exactSignature
    .split(' >> ')
    .map((token) => {
      const parts = token.split('|');
      return parts.length >= 2 ? `${parts[0]}|${parts[1]}` : token;
    })
    .join(' >> ');
  return `struct::${shape}`;
}

export interface GeneralizedOccurrenceField {
  /** Distinct raw values observed at this position across occurrences. */
  elements: string[];
  titles: string[];
}

export interface GeneralizedPattern {
  /** Stable structural signature (values excluded). */
  signature: string;
  /** Ordered structural tokens (`application|action`). */
  structure: string[];
  occurrences: number;
  distinctInstances: number;
  distinctDays: number;
  confidence: number;
  orderConsistency: number;
  temporalConsistency: number;
  contextConsistency: number;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrenceStarts: string[];
  evidenceEventIds: string[];
  /** First-occurrence normalized events (mapping source + defaults). */
  firstEvents: NormalizedPatternEvent[];
  /** Per-position observed values across occurrences. */
  fields: GeneralizedOccurrenceField[];
  /** Distinct exact signatures merged into this structural pattern. */
  variants: string[];
}

interface StructuralMatch {
  structKey: string;
  fullKey: string;
  start: number;
  end: number;
  firstMs: number;
  instance: number;
  ids: string[];
}

/**
 * Mine structural repetitions: same ordered application/action shape with
 * varying values. Pure and deterministic. Returns patterns that still need
 * candidate conversion (safety + registry gates live there).
 */
export function mineGeneralizedPatterns(
  events: SemanticObservation[],
  options: MinerOptions = {}
): GeneralizedPattern[] {
  const opts = { ...DEFAULTS, ...options };
  const minOcc = Math.max(opts.minOccurrences, GENERALIZE_MIN_OCCURRENCES);
  const ordered = [...events]
    .filter((e) => e && e.timestamp && e.application && e.action_type)
    .sort((a, b) => toMs(a.timestamp) - toMs(b.timestamp))
    .slice(-Math.max(1, opts.maxEvents));

  if (ordered.length < opts.minSequenceLength) {
    return [];
  }

  const normalized = ordered.map(normalizeEvent);
  const times = ordered.map((e) => toMs(e.timestamp));
  const fullKeys = normalized.map(eventKey);
  const structKeys = normalized.map(
    (n) => `${n.application}|${n.action_type}`
  );
  const instances = segmentInstances(times, Math.max(1, opts.instanceGapSeconds));
  const minLen = Math.max(1, opts.minSequenceLength);
  const maxLen = Math.max(minLen, opts.maxSequenceLength);

  const matchesByStruct = new Map<string, StructuralMatch[]>();
  for (let n = minLen; n <= maxLen; n++) {
    for (let i = 0; i + n <= structKeys.length; i++) {
      let crossBoundary = false;
      for (let k = 1; k < n; k++) {
        if (instances[i + k] !== instances[i]) {
          crossBoundary = true;
          break;
        }
      }
      if (crossBoundary) {
        continue;
      }
      let fits = true;
      for (let k = 1; k < n; k++) {
        const gapSec = (times[i + k] - times[i + k - 1]) / 1000;
        if (gapSec < 0 || gapSec > opts.maxGapSeconds) {
          fits = false;
          break;
        }
      }
      if (!fits) {
        continue;
      }
      const structKey = structKeys.slice(i, i + n).join(' >> ');
      const list = matchesByStruct.get(structKey) || [];
      list.push({
        structKey,
        fullKey: fullKeys.slice(i, i + n).join(' >> '),
        start: i,
        end: i + n - 1,
        firstMs: times[i],
        instance: instances[i],
        ids: ordered.slice(i, i + n).map((e) => String(e.event_id || e.id || '')),
      });
      matchesByStruct.set(structKey, list);
    }
  }

  const results: GeneralizedPattern[] = [];

  for (const [structKey, matches] of matchesByStruct) {
    const picked: StructuralMatch[] = [];
    const sorted = [...matches].sort((a, b) => a.start - b.start);
    let lastEnd = -1;
    for (const m of sorted) {
      if (m.start > lastEnd) {
        picked.push(m);
        lastEnd = m.end;
      }
    }
    if (picked.length < minOcc) {
      continue;
    }

    // Anti-over-generalization: if any single exact variant already
    // qualifies alone, the exact path owns this behavior — skip.
    const variantCounts = new Map<string, number>();
    for (const m of picked) {
      variantCounts.set(m.fullKey, (variantCounts.get(m.fullKey) || 0) + 1);
    }
    if (variantCounts.size < 2) {
      continue;
    }
    if ([...variantCounts.values()].some((c) => c >= opts.minOccurrences)) {
      continue;
    }

    const days = new Set(picked.map((m) => new Date(m.firstMs).toISOString().slice(0, 10)));
    const instanceSet = new Set(picked.map((m) => m.instance));
    const tokens = structKey.split(' >> ');
    const siblingOcc = [...matchesByStruct.keys()]
      .filter(
        (other) =>
          other !== structKey &&
          other.split(' >> ').sort().join(' >> ') === [...tokens].sort().join(' >> ')
      )
      .reduce((sum, other) => sum + (matchesByStruct.get(other)?.length || 0), 0);
    const subOcc = (sub: string): number => {
      const list = matchesByStruct.get(sub) || [];
      let count = 0;
      let end = -1;
      for (const m of [...list].sort((a, b) => a.start - b.start)) {
        if (m.start > end) {
          count++;
          end = m.end;
        }
      }
      return count;
    };
    let partials = 0;
    if (tokens.length > 1) {
      partials = Math.max(
        0,
        subOcc(tokens.slice(1).join(' >> ')) - picked.length,
        subOcc(tokens.slice(0, -1).join(' >> ')) - picked.length
      );
    }
    const firstTitles = picked.map(
      (m) => normalized[m.start].window_title
    );
    const titleCounts = new Map<string, number>();
    for (const t of firstTitles) {
      titleCounts.set(t, (titleCounts.get(t) || 0) + 1);
    }
    const contextShare = Math.max(...titleCounts.values()) / picked.length;
    const history = opts.executionHistory?.[`struct::${structKey}`];
    const evidence = scoreEvidence({
      occurrences: picked.length,
      distinctInstances: instanceSet.size,
      distinctDays: days.size,
      startTimes: picked.map((m) => new Date(m.firstMs)),
      conflicts: siblingOcc,
      partials,
      contextShare,
      executionTotal: history?.total,
      executionSuccess: history?.success,
    });
    const confidence = Math.max(
      0.05,
      Math.round((evidence.score - GENERALIZE_DISCOUNT) * 1000) / 1000
    );
    if (confidence < opts.minConfidence) {
      continue;
    }

    const first = picked[0];
    const seqLen = first.end - first.start + 1;
    const fields: GeneralizedOccurrenceField[] = [];
    for (let k = 0; k < seqLen; k++) {
      const elements = [...new Set(picked.map((m) => normalized[m.start + k].element_name))];
      const titles = [...new Set(picked.map((m) => normalized[m.start + k].window_title))];
      fields.push({ elements, titles });
    }

    results.push({
      signature: `struct::${structKey}`,
      structure: tokens,
      occurrences: picked.length,
      distinctInstances: instanceSet.size,
      distinctDays: days.size,
      confidence,
      orderConsistency: evidence.orderConsistency,
      temporalConsistency: evidence.temporalConsistency,
      contextConsistency: evidence.contextConsistency,
      firstSeenAt: new Date(picked[0].firstMs).toISOString(),
      lastSeenAt: new Date(picked[picked.length - 1].firstMs).toISOString(),
      occurrenceStarts: picked.map((m) => new Date(m.firstMs).toISOString()),
      evidenceEventIds: picked.flatMap((m) => m.ids),
      firstEvents: normalized.slice(first.start, first.start + seqLen),
      fields,
      variants: [...variantCounts.keys()],
    });
  }

  return results.sort((a, b) => b.confidence - a.confidence || b.occurrences - a.occurrences);
}

/**
 * Convert a generalized pattern into an executable candidate with
 * ${workflow.inputs.*} variables for safely-varying fields.
 * Fail-closed: sensitive/unparameterizable variation, unmappable events,
 * or registry rejection all yield unmappableReason with zero steps.
 */
export function generalizedToCandidate(pattern: GeneralizedPattern): MinedCandidate {
  const workflowName = workflowNameFor(pattern.firstEvents);
  const fail = (reason: string, derivation: string): MinedCandidate => ({
    pattern: {
      signature: pattern.signature,
      sequence: pattern.firstEvents,
      occurrences: pattern.occurrences,
      distinctDays: pattern.distinctDays,
      distinctInstances: pattern.distinctInstances,
      avgGapSeconds: 0,
      frequency: pattern.occurrences,
      confidence: pattern.confidence,
      orderConsistency: pattern.orderConsistency,
      temporalConsistency: pattern.temporalConsistency,
      contextConsistency: pattern.contextConsistency,
      firstSeenAt: pattern.firstSeenAt,
      lastSeenAt: pattern.lastSeenAt,
      occurrenceStarts: pattern.occurrenceStarts,
      evidenceEventIds: pattern.evidenceEventIds,
    },
    workflowName,
    intent: `Repeated observed routine (${pattern.occurrences}x): ${pattern.signature}`,
    steps: [],
    inputs: {},
    unmappableReason: reason,
    suggestedTrigger: null,
    triggerDerivation: derivation,
  });

  if (pattern.occurrences < GENERALIZE_MIN_OCCURRENCES) {
    return fail(
      `Insufficient repeated evidence for generalization (${pattern.occurrences} < ${GENERALIZE_MIN_OCCURRENCES}).`,
      'none (insufficient evidence)'
    );
  }
  if (pattern.variants.length < 2) {
    return fail(
      'No value variation across occurrences; the literal path owns this pattern.',
      'none (no variation)'
    );
  }

  // Determine varying fields and gate every distinct value for safety.
  // Application identity is never parameterized.
  interface Variable {
    name: string;
    field: 'element' | 'title';
    position: number;
    values: string[];
    defaultValue: string;
  }
  const variables: Variable[] = [];
  for (let pos = 0; pos < pattern.fields.length; pos++) {
    const { elements, titles } = pattern.fields[pos];
    const elementVaries = elements.length > 1;
    const titleVaries = titles.length > 1;
    if (!elementVaries && !titleVaries) {
      continue;
    }
    for (const [field, values] of [
      ['element', elements],
      ['title', titles],
    ] as Array<['element' | 'title', string[]]>) {
      if (values.length < 2) {
        continue;
      }
      for (const value of values) {
        if (!isParameterizableValue(value)) {
          return fail(
            `Field '${field}' at step ${pos + 1} carries a non-parameterizable value; pattern skipped to protect sensitive data.`,
            'none (sensitive variation)'
          );
        }
      }
      // Application identity is never a parameter, even if an element
      // string happens to equal the app name.
      const appName = normalizeApplicationName(pattern.firstEvents[pos].application);
      const defaultValue = values[0];
      if (defaultValue === appName) {
        continue;
      }
      variables.push({
        name: `step${pos + 1}_${field}`,
        field,
        position: pos,
        values,
        defaultValue,
      });
    }
  }

  if (variables.length === 0) {
    return fail(
      'No safely-varying field found; the literal path owns this pattern.',
      'none (no variation)'
    );
  }

  // Map first-occurrence events, tracking which step each position built.
  const seenApps = new Set<string>();
  const steps: PlannedStep[] = [];
  const stepIndexByPosition: Array<number | null> = pattern.firstEvents.map(() => null);
  for (let pos = 0; pos < pattern.firstEvents.length; pos++) {
    const mapped = mapEventToAction(pattern.firstEvents[pos]);
    if (!mapped) {
      return fail(
        `Event '${pattern.firstEvents[pos].action_type}' has no safe ActionRegistry mapping.`,
        'none (unmappable pattern)'
      );
    }
    const appKey = `${mapped.action_name}:${JSON.stringify(mapped.parameters)}`;
    if (mapped.action_name === 'open_application') {
      if (seenApps.has(appKey)) {
        continue;
      }
      seenApps.add(appKey);
    }
    const blocked = checkMappedStep(mapped);
    if (blocked) {
      return fail(blocked, 'none (registry gate)');
    }
    stepIndexByPosition[pos] = steps.length;
    steps.push({
      action_name: mapped.action_name,
      target_element: mapped.target_element,
      parameters: mapped.parameters,
      verification_type: ActionRegistry.getDefaultVerificationType(mapped.action_name) || 'schema_validation',
      expected_result: 'Step completed successfully',
      timeout_sec: ActionRegistry.getDefaultTimeout(mapped.action_name),
    });
  }

  if (steps.length === 0) {
    return fail('Pattern produced no steps.', 'none (empty pattern)');
  }

  // Substitute variables per step (never across steps, never for app identity).
  const inputs: Record<string, any> = {};
  const IDENTITY_KEYS = new Set([
    'application',
    'process_name',
    'process_id',
    'executable',
    'hwnd',
  ]);
  for (const variable of variables) {
    const stepIdx = stepIndexByPosition[variable.position];
    if (stepIdx === null || stepIdx === undefined) {
      continue;
    }
    const step = steps[stepIdx];
    const raw = variable.defaultValue;
    const reference = `\${workflow.inputs.${variable.name}}`;
    let substituted = false;
    const appName = normalizeApplicationName(pattern.firstEvents[variable.position].application);
    if (step.target_element === raw && raw !== appName) {
      step.target_element = reference;
      substituted = true;
    }
    for (const [key, value] of Object.entries(step.parameters)) {
      if (IDENTITY_KEYS.has(key)) {
        continue;
      }
      if (typeof value === 'string' && value === raw) {
        step.parameters[key] = reference;
        substituted = true;
      }
    }
    if (!substituted) {
      continue;
    }
    inputs[variable.name] = raw;
  }

  if (Object.keys(inputs).length === 0) {
    return fail(
      'Varying fields did not reach executable parameters; the literal path owns this pattern.',
      'none (no variation)'
    );
  }

  // Re-validate every substituted step: variables must survive registry,
  // parameter, and (downstream) plan validation as plain strings.
  for (const step of steps) {
    const blocked = checkMappedStep({
      action_name: step.action_name,
      target_element: step.target_element,
      parameters: step.parameters,
    });
    if (blocked) {
      return fail(blocked, 'none (registry gate)');
    }
  }

  const proxy: MinedPattern = {
    signature: pattern.signature,
    sequence: pattern.firstEvents,
    occurrences: pattern.occurrences,
    distinctDays: pattern.distinctDays,
    distinctInstances: pattern.distinctInstances,
    avgGapSeconds: 0,
    frequency: pattern.occurrences,
    confidence: pattern.confidence,
    orderConsistency: pattern.orderConsistency,
    temporalConsistency: pattern.temporalConsistency,
    contextConsistency: pattern.contextConsistency,
    firstSeenAt: pattern.firstSeenAt,
    lastSeenAt: pattern.lastSeenAt,
    occurrenceStarts: pattern.occurrenceStarts,
    evidenceEventIds: pattern.evidenceEventIds,
  };

  return {
    pattern: proxy,
    workflowName: `${workflowName} (parameterized)`.slice(0, 100),
    intent: `Repeated observed routine with varying values (${pattern.occurrences}x across ${pattern.distinctDays} day(s)): ${pattern.signature}`,
    steps,
    inputs,
    suggestedTrigger: deriveTrigger(proxy),
    triggerDerivation: `${describeTriggerDerivation(proxy)}; parameterized`,
  };
}

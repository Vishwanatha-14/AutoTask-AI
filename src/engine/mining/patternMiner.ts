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
 * Frequency definition: occurrence count of the exact ordered sequence
 * within the analyzed event set (plus the distinct-day count as context).
 *
 * Confidence definition (deterministic, bounded to [0.05, 0.95]):
 *   confidence = clamp(0.50 + 0.15 * (occurrences - 1)
 *                      + (distinctDays > 1 ? 0.10 : 0))
 * Two same-day repetitions score 0.65; each extra repetition adds 0.15;
 * repetition across days adds 0.10. Rationale: repetition is the only
 * evidence available, cross-day repetition is stronger evidence of a
 * routine than same-day repetition.
 */

import { ActionRegistry } from '../actionRegistry';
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
  /** Minimum confidence to emit. Default 0.6. */
  minConfidence?: number;
  /** Most-recent events to analyze (cap). Default 500. */
  maxEvents?: number;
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
  avgGapSeconds: number;
  frequency: number;
  confidence: number;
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

const DEFAULTS: Required<MinerOptions> = {
  minOccurrences: 2,
  minSequenceLength: 2,
  maxSequenceLength: 4,
  maxGapSeconds: 600,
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

export function computePatternConfidence(occurrences: number, distinctDays: number): number {
  return clampConfidence(0.5 + 0.15 * (occurrences - 1) + (distinctDays > 1 ? 0.1 : 0));
}

interface Match {
  key: string;
  start: number;
  end: number;
  firstMs: number;
  gaps: number[];
  ids: string[];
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

  const matchesByKey = new Map<string, Match[]>();

  for (let n = minLen; n <= maxLen; n++) {
    for (let i = 0; i + n <= keys.length; i++) {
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
        gaps,
        ids: ordered.slice(i, i + n).map((e) => String(e.event_id || e.id || '')),
      });
      matchesByKey.set(key, list);
    }
  }

  interface Candidate {
    pattern: MinedPattern;
    ranges: Array<[number, number]>;
  }
  const candidates: Candidate[] = [];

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
    if (picked.length < opts.minOccurrences) {
      continue;
    }
    const days = new Set(
      picked.map((m) => new Date(m.firstMs).toISOString().slice(0, 10))
    );
    const allGaps = picked.flatMap((m) => m.gaps);
    const avgGap = allGaps.length === 0
      ? 0
      : Math.round((allGaps.reduce((a, b) => a + b, 0) / allGaps.length) * 10) / 10;
    const confidence = computePatternConfidence(picked.length, days.size);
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
        avgGapSeconds: avgGap,
        frequency: picked.length,
        confidence,
        firstSeenAt: new Date(picked[0].firstMs).toISOString(),
        lastSeenAt: new Date(picked[picked.length - 1].firstMs).toISOString(),
        occurrenceStarts: picked.map((m) => new Date(m.firstMs).toISOString()),
        evidenceEventIds: picked.flatMap((m) => m.ids),
      },
      ranges: picked.map((m) => [m.start, m.end] as [number, number]),
    });
  }

  // Prefer longer sequences; drop shorter patterns fully covered by the
  // occurrence ranges of an already-kept longer pattern (avoids duplicate
  // candidates for the same behavior, e.g. A→B inside A→B→C).
  candidates.sort(
    (a, b) =>
      b.pattern.sequence.length - a.pattern.sequence.length ||
      b.pattern.confidence - a.pattern.confidence ||
      b.pattern.occurrences - a.pattern.occurrences
  );
  const kept: Candidate[] = [];
  for (const candidate of candidates) {
    const covered = candidate.ranges.every(([s, e]) =>
      kept.some(
        (k) =>
          k.pattern.sequence.length > candidate.pattern.sequence.length &&
          k.ranges.some(([ks, ke]) => s >= ks && e <= ke)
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
 * Convert a mined pattern into an executable candidate.
 * Every step is checked against the live ActionRegistry (existence,
 * planner availability, parameter schema). Any failure yields
 * unmappableReason instead of a candidate — fail closed.
 */
export function patternToCandidate(pattern: MinedPattern): MinedCandidate {
  const baseName = `Learned: ${pattern.sequence
    .map((e) => e.application.replace(/\.exe$/, ''))
    .filter((v, i, all) => all.indexOf(v) === i)
    .join(' + ')} routine`;
  const workflowName = baseName.slice(0, 100);

  const seenApps = new Set<string>();
  const steps: PlannedStep[] = [];

  for (const event of pattern.sequence) {
    const mapped = mapEventToAction(event);
    if (!mapped) {
      return {
        pattern,
        workflowName,
        intent: `Repeated observed routine (${pattern.occurrences}x): ${pattern.signature}`,
        steps: [],
        unmappableReason: `Event '${event.action_type}' has no safe ActionRegistry mapping.`,
        suggestedTrigger: null,
        triggerDerivation: 'none (unmappable pattern)',
      };
    }
    const appKey = `${mapped.action_name}:${JSON.stringify(mapped.parameters)}`;
    if (mapped.action_name === 'open_application') {
      if (seenApps.has(appKey)) {
        continue;
      }
      seenApps.add(appKey);
    }
    if (!ActionRegistry.has(mapped.action_name)) {
      return {
        pattern,
        workflowName,
        intent: `Repeated observed routine (${pattern.occurrences}x): ${pattern.signature}`,
        steps: [],
        unmappableReason: `Action '${mapped.action_name}' is not registered.`,
        suggestedTrigger: null,
        triggerDerivation: 'none (unregistered action)',
      };
    }
    if (!ActionRegistry.isPlannerAvailable(mapped.action_name)) {
      const availability = ActionRegistry.getAvailability(mapped.action_name);
      return {
        pattern,
        workflowName,
        intent: `Repeated observed routine (${pattern.occurrences}x): ${pattern.signature}`,
        steps: [],
        unmappableReason: `Action '${mapped.action_name}' is ${availability.status}.`,
        suggestedTrigger: null,
        triggerDerivation: 'none (unavailable action)',
      };
    }
    const paramCheck = ActionRegistry.validateParameters(mapped.action_name, mapped.parameters);
    if (!paramCheck.valid) {
      return {
        pattern,
        workflowName,
        intent: `Repeated observed routine (${pattern.occurrences}x): ${pattern.signature}`,
        steps: [],
        unmappableReason: `Parameter validation failed: ${paramCheck.errors.join('; ')}`,
        suggestedTrigger: null,
        triggerDerivation: 'none (invalid parameters)',
      };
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
    return {
      pattern,
      workflowName,
      intent: `Repeated observed routine (${pattern.occurrences}x): ${pattern.signature}`,
      steps: [],
      unmappableReason: 'Pattern produced no steps.',
      suggestedTrigger: null,
      triggerDerivation: 'none (empty pattern)',
    };
  }

  return {
    pattern,
    workflowName,
    intent: `Repeated observed routine (${pattern.occurrences}x across ${pattern.distinctDays} day(s)): ${pattern.signature}`,
    steps,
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

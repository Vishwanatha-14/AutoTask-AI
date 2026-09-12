import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

import {
  minePatterns,
  patternToCandidate,
  deriveTrigger,
  normalizeApplicationName,
  computeEvidenceScore,
  scoreEvidence,
  segmentInstances,
  type SemanticObservation,
} from './src/engine/mining/patternMiner';
import {
  computeLearningUpdate,
  shouldSuppressCandidate,
} from './src/engine/mining/learningFeedback';
import {
  OBSERVATION_ENABLED_KEY,
  isObservationEnabled,
  setObservationEnabled,
  applyObservationPreference,
} from './src/server/observationPrefs';
import { ActionRegistry } from './src/engine/actionRegistry';
import { validatePlan } from './src/engine/planner/workflowPlanner';
import { TriggerStore } from './src/engine/triggers/triggerStore';
import { TriggerScheduler } from './src/engine/triggers/scheduler';
import { TriggerEngine } from './src/engine/triggers/triggerEngine';
import { WorkflowRunner } from './src/engine/workflowRunner';
import { SQLiteStorage } from './src/db/sqliteStorage';

let n = 0;
function evt(
  application: string,
  action_type: string,
  element_name: string,
  timestamp: string
): SemanticObservation {
  n += 1;
  return {
    id: `evt-t-${n}`,
    event_id: `evt-t-${n}`,
    timestamp,
    application,
    window_title: element_name,
    action_type,
    element_name,
    element_type: 'application_window',
    context: {},
    sensitivity: 'normal',
  };
}

function morningRoutine(days: string[]): SemanticObservation[] {
  const out: SemanticObservation[] = [];
  for (const day of days) {
    out.push(evt('chrome.exe', 'window_focus', 'Chrome', `${day}T08:00:00.000Z`));
    out.push(evt('chrome.exe', 'navigate_page', 'Example', `${day}T08:01:00.000Z`));
    out.push(evt('slack.exe', 'window_focus', 'Slack', `${day}T09:30:00.000Z`));
  }
  return out;
}

// ============================================================
// 1. MINING — ordered repetition detection
// ============================================================

const history = morningRoutine(['2026-09-01', '2026-09-02', '2026-09-03']);
const patterns = minePatterns(history);

assert.ok(patterns.length >= 1, 'repeated routine detected');
const top = patterns[0];
assert.equal(top.occurrences, 3, 'three non-overlapping occurrences');
assert.equal(top.distinctDays, 3, 'three distinct days');
assert.equal(top.confidence, 0.87, 'confidence follows documented evidence formula');
assert.equal(top.distinctInstances, 3, 'occurrences spread across instances');
assert.equal(top.orderConsistency, 1, 'no conflicting order observed');
assert.equal(top.temporalConsistency, 1, 'identical start times are fully regular');
assert.equal(top.contextConsistency, 1, 'identical window titles agree');
assert.equal(top.frequency, 3, 'frequency equals occurrence count');
assert.deepEqual(
  top.sequence.map((e) => e.action_type),
  ['window_focus', 'navigate_page'],
  'longest ordered pattern preferred'
);

// Determinism: same input, same output.
assert.deepEqual(minePatterns(history), patterns, 'mining is deterministic');

// Ordering matters: day1 A→B→C interleaved with day2 A→C→B must not
// produce any repeated ordered sequence.
const reordered: SemanticObservation[] = [
  evt('chrome.exe', 'window_focus', 'Chrome', '2026-09-01T08:00:00.000Z'),
  evt('chrome.exe', 'navigate_page', 'Example', '2026-09-01T08:01:00.000Z'),
  evt('chrome.exe', 'focus_channel', 'Chan', '2026-09-01T08:02:00.000Z'),
  evt('chrome.exe', 'window_focus', 'Chrome', '2026-09-02T08:00:00.000Z'),
  evt('chrome.exe', 'focus_channel', 'Chan', '2026-09-02T08:01:00.000Z'),
  evt('chrome.exe', 'navigate_page', 'Example', '2026-09-02T08:02:00.000Z'),
];
assert.deepEqual(
  minePatterns(reordered),
  [],
  'interleaved orderings yield no repeated sequence'
);

// Insufficient repetition: single occurrence yields nothing.
assert.deepEqual(
  minePatterns(history.slice(0, 2)),
  [],
  'single occurrence is not a pattern'
);

// Time-window boundary: gaps beyond maxGapSeconds split occurrences.
const gappy: SemanticObservation[] = [
  evt('chrome.exe', 'window_focus', 'Chrome', '2026-09-01T08:00:00.000Z'),
  evt('chrome.exe', 'navigate_page', 'Example', '2026-09-01T08:01:00.000Z'),
  evt('chrome.exe', 'window_focus', 'Chrome', '2026-09-01T12:00:00.000Z'),
  evt('chrome.exe', 'navigate_page', 'Example', '2026-09-01T12:01:00.000Z'),
];
assert.equal(
  minePatterns(gappy, { maxGapSeconds: 30 }).length,
  0,
  'occurrences separated by idle gaps do not merge across windows'
);
assert.equal(
  minePatterns(gappy, { maxGapSeconds: 600 })[0]?.occurrences,
  2,
  'occurrences within the window merge'
);

// Unrelated applications stay separate.
const mixed = minePatterns([
  ...morningRoutine(['2026-09-01', '2026-09-02']),
  evt('notepad.exe', 'window_focus', 'Notes', '2026-09-01T10:00:00.000Z'),
  evt('notepad.exe', 'window_focus', 'Notes', '2026-09-01T10:01:00.000Z'),
  evt('notepad.exe', 'window_focus', 'Notes', '2026-09-02T10:00:00.000Z'),
  evt('notepad.exe', 'window_focus', 'Notes', '2026-09-02T10:01:00.000Z'),
]);
assert.ok(
  mixed.some((p) => p.sequence.every((e) => e.application === 'notepad.exe')),
  'same-app repetition detected independently'
);

// Evidence-score spot checks (deterministic, bounded).
assert.ok(
  computeEvidenceScore({
    occurrences: 3, distinctInstances: 3, distinctDays: 3,
    startTimes: [], conflicts: 0, partials: 0, contextShare: 1,
  }) > computeEvidenceScore({
    occurrences: 2, distinctInstances: 1, distinctDays: 1,
    startTimes: [], conflicts: 0, partials: 0, contextShare: 1,
  }),
  'more evidence outranks less evidence'
);
assert.ok(
  computeEvidenceScore({
    occurrences: 2, distinctInstances: 2, distinctDays: 1,
    startTimes: [], conflicts: 3, partials: 0, contextShare: 1,
  }) < computeEvidenceScore({
    occurrences: 2, distinctInstances: 2, distinctDays: 1,
    startTimes: [], conflicts: 0, partials: 0, contextShare: 1,
  }),
  'conflicting orders penalize the score'
);
assert.ok(computeEvidenceScore({
  occurrences: 100, distinctInstances: 30, distinctDays: 30,
  startTimes: [], conflicts: 0, partials: 0, contextShare: 1,
}) <= 0.95, 'confidence bounded above');
assert.ok(computeEvidenceScore({
  occurrences: 1, distinctInstances: 1, distinctDays: 1,
  startTimes: [], conflicts: 10, partials: 10, contextShare: 0,
}) >= 0.05, 'confidence bounded below');
assert.equal(
  scoreEvidence({
    occurrences: 2, distinctInstances: 2, distinctDays: 1,
    startTimes: [], conflicts: 0, partials: 0, contextShare: 1,
    executionTotal: 4, executionSuccess: 4,
  }).historyAdjust,
  0.1,
  'clean execution history adds the full bonus'
);
assert.equal(
  scoreEvidence({
    occurrences: 2, distinctInstances: 2, distinctDays: 1,
    startTimes: [], conflicts: 0, partials: 0, contextShare: 1,
    executionTotal: 4, executionSuccess: 0,
  }).historyAdjust,
  -0.1,
  'failing execution history penalizes symmetrically'
);

// ============================================================
// 2. CANDIDATES — registry-valid executable steps only
// ============================================================

const candidate = patternToCandidate(top);
assert.equal(candidate.unmappableReason, undefined, 'routine pattern is mappable');
assert.ok(candidate.steps.length > 0, 'candidate has steps');
for (const step of candidate.steps) {
  assert.ok(ActionRegistry.has(step.action_name), `registered: ${step.action_name}`);
  assert.ok(
    ActionRegistry.isPlannerAvailable(step.action_name),
    `planner-available: ${step.action_name}`
  );
  assert.ok(
    ActionRegistry.validateParameters(step.action_name, step.parameters).valid,
    `valid parameters: ${step.action_name}`
  );
}
const validated = validatePlan(candidate.steps);
assert.equal(validated.length, candidate.steps.length, 'candidate passes planner validation');

// Unmappable pattern fails closed with a reason, never steps.
const alien = minePatterns([
  evt('mystery.exe', 'teleport', 'Void', '2026-09-01T08:00:00.000Z'),
  evt('mystery.exe', 'teleport', 'Void', '2026-09-01T08:01:00.000Z'),
  evt('mystery.exe', 'teleport', 'Void', '2026-09-02T08:00:00.000Z'),
  evt('mystery.exe', 'teleport', 'Void', '2026-09-02T08:01:00.000Z'),
]);
assert.equal(alien.length, 1, 'alien repetition detected as a pattern');
const alienCandidate = patternToCandidate(alien[0]);
assert.equal(alienCandidate.steps.length, 0, 'no steps invented for unknown actions');
assert.ok(alienCandidate.unmappableReason, 'unmappable reason recorded');

// App-name normalization for safe open targets.
assert.equal(normalizeApplicationName('CHROME.EXE'), 'chrome', 'exe suffix stripped');

// ============================================================
// 3. TRIGGERS — derived from evidence, validated by the store
// ============================================================

const morningTrigger = deriveTrigger(top);
assert.ok(morningTrigger, 'morning routine yields a trigger');
assert.equal(morningTrigger?.trigger_type, 'schedule', 'time-clustered routine schedules');
const schedConfig: any = (morningTrigger as any)?.schedule_config;
assert.ok(schedConfig && /^([01]\d|2[0-3]):[0-5]\d$/.test(schedConfig.time), 'daily time is HH:MM');
assert.ok(
  TriggerScheduler.validateScheduleConfig(schedConfig).valid,
  'derived schedule passes scheduler validation'
);
assert.ok(
  TriggerStore.validateTrigger({
    name: 't',
    workflow_id: 'w',
    trigger_type: 'schedule',
    schedule_config: schedConfig,
  }).valid,
  'derived schedule passes store validation'
);

const scatteredSameApp = minePatterns([
  evt('notepad.exe', 'window_focus', 'N', '2026-09-01T08:00:00.000Z'),
  evt('notepad.exe', 'window_focus', 'N', '2026-09-01T08:05:00.000Z'),
  evt('notepad.exe', 'window_focus', 'N', '2026-09-03T22:00:00.000Z'),
  evt('notepad.exe', 'window_focus', 'N', '2026-09-03T22:05:00.000Z'),
])[0];
const appTrigger = deriveTrigger(scatteredSameApp);
assert.equal(appTrigger?.trigger_type, 'event', 'scattered same-app routine gets app trigger');
assert.ok(
  TriggerStore.validateTrigger({
    name: 't',
    workflow_id: 'w',
    trigger_type: 'event',
    condition_tree: (appTrigger as any).condition_tree,
  }).valid,
  'derived event trigger passes store validation'
);

const multiApp = minePatterns([
  evt('chrome.exe', 'window_focus', 'C', '2026-09-01T08:00:00.000Z'),
  evt('slack.exe', 'window_focus', 'S', '2026-09-01T08:01:00.000Z'),
  evt('chrome.exe', 'window_focus', 'C', '2026-09-03T22:00:00.000Z'),
  evt('slack.exe', 'window_focus', 'S', '2026-09-03T22:05:00.000Z'),
])[0];
assert.equal(
  deriveTrigger(multiApp),
  null,
  'multi-app routine without time cluster stays manual'
);

// ============================================================
// 4. FEEDBACK — history changes future state
// ============================================================

const prev = { success_rate: 1, confidence_score: 0.9, frequency: 3 };
assert.deepEqual(
  computeLearningUpdate(0.9, { total: 0, success: 0 }, prev),
  { ...prev, changed: false },
  'no executions leaves state untouched'
);

const afterSuccess = computeLearningUpdate(0.9, { total: 3, success: 3 }, prev);
assert.equal(afterSuccess.success_rate, 1, 'all-success rate');
assert.equal(afterSuccess.frequency, 3, 'frequency tracks executions');
assert.ok(
  afterSuccess.confidence_score <= 0.95 && afterSuccess.confidence_score >= 0.05,
  'confidence bounded'
);

const afterFailure = computeLearningUpdate(0.9, { total: 4, success: 1 }, prev);
assert.equal(afterFailure.success_rate, 0.25, 'failure drags success rate');
assert.ok(
  afterFailure.confidence_score < afterSuccess.confidence_score,
  'failure drags confidence below success path'
);

// Suppression consumes duplicates and rejections.
const sig = 'chrome.exe|window_focus|chrome';
assert.equal(
  shouldSuppressCandidate(sig, [{ signature: sig, approval_status: 'approved' }]).suppress,
  true,
  'approved duplicate suppressed'
);
assert.equal(
  shouldSuppressCandidate(sig, [{ signature: sig, approval_status: 'pending' }]).suppress,
  true,
  'pending duplicate suppressed'
);
assert.equal(
  shouldSuppressCandidate(sig, [
    { signature: sig, approval_status: 'rejected', rejected_at: new Date().toISOString() },
  ]).suppress,
  true,
  'recent rejection suppressed'
);
assert.equal(
  shouldSuppressCandidate(sig, [
    {
      signature: sig,
      approval_status: 'rejected',
      rejected_at: new Date(Date.now() - 8 * 86400000).toISOString(),
    },
  ]).suppress,
  false,
  'stale rejection reconsidered'
);
assert.equal(
  shouldSuppressCandidate(sig, [{ signature: 'other', approval_status: 'approved' }]).suppress,
  false,
  'unrelated workflows do not suppress'
);

// ============================================================
// 5. OBSERVATION PREFERENCE — persistence + autostart logic
// ============================================================

assert.equal(OBSERVATION_ENABLED_KEY, 'observation_enabled', 'stable setting key');

{
  const dbPath = path.join(os.tmpdir(), `autotask-learning-prefs-${Date.now()}.db`);
  const storage = new SQLiteStorage(dbPath);
  assert.equal(
    isObservationEnabled((k, d) => storage.getSetting(k, d)),
    false,
    'fresh installs default to disabled (opt-in)'
  );
  setObservationEnabled((k, v) => storage.setSetting(k, v), true);
  assert.equal(
    isObservationEnabled((k, d) => storage.getSetting(k, d)),
    true,
    'enabled preference persists across storage instances'
  );
  const storage2 = new SQLiteStorage(dbPath);
  assert.equal(
    isObservationEnabled((k, d) => storage2.getSetting(k, d)),
    true,
    'preference survives re-instantiation (restart)'
  );
}

{
  let starts = 0;
  assert.equal(
    await applyObservationPreference({ enabled: false, alreadyRunning: false, starter: async () => { starts++; } }),
    'disabled',
    'disabled preference never starts'
  );
  assert.equal(starts, 0, 'starter not invoked when disabled');
  assert.equal(
    await applyObservationPreference({ enabled: true, alreadyRunning: true, starter: async () => { starts++; } }),
    'already-running',
    'running observer is not started twice'
  );
  assert.equal(starts, 0, 'no duplicate observer instance');
  assert.equal(
    await applyObservationPreference({ enabled: true, alreadyRunning: false, starter: async () => { starts++; } }),
    'started',
    'enabled preference starts once'
  );
  assert.equal(starts, 1, 'starter invoked exactly once');
  assert.equal(
    await applyObservationPreference({
      enabled: true,
      alreadyRunning: false,
      starter: async () => { throw new Error('nope'); },
    }),
    'failed',
    'starter failure surfaces without throwing'
  );
}

// ============================================================
// 6. END-TO-END — observe → mine → approve → trigger → verify → feedback
// ============================================================

{
  const e2eHistory: SemanticObservation[] = [
    evt('notepad.exe', 'window_focus', 'Notepad', '2026-09-01T08:00:00.000Z'),
    evt('notepad.exe', 'window_focus', 'Notepad', '2026-09-01T08:01:00.000Z'),
    evt('notepad.exe', 'window_focus', 'Notepad', '2026-09-02T08:00:00.000Z'),
    evt('notepad.exe', 'window_focus', 'Notepad', '2026-09-02T08:01:00.000Z'),
  ];
  const found = minePatterns(e2eHistory);
  assert.ok(found.length >= 1, 'e2e: pattern mined from observations');
  const cand = patternToCandidate(found[0]);
  assert.ok(cand.steps.length > 0, 'e2e: executable candidate derived');
  const planned = validatePlan(cand.steps);

  const wfId = 'wf-e2e-learning';
  const workflow: any = {
    id: wfId,
    name: 'E2E learned routine',
    intent: cand.intent,
    frequency: found[0].frequency,
    success_rate: 1,
    confidence_score: found[0].confidence,
    risk_level: 'low',
    approval_status: 'pending',
    trigger_type: 'event',
    trigger_config: {
      mined_signature: found[0].signature,
      mined_confidence: found[0].confidence,
    },
    created_at: new Date().toISOString(),
    steps: planned.map((s: any, i: number) => ({
      id: `${wfId}-s${i + 1}`,
      workflow_id: wfId,
      step_order: i + 1,
      action_name: s.action_name,
      target_element: s.target_element,
      parameters: s.parameters,
      expected_result: s.expected_result,
      verification_type: s.verification_type,
      timeout_sec: s.timeout_sec,
    })),
  };

  const store = new TriggerStore();
  const runner = new WorkflowRunner('simulation');
  const controlState = { isEmergencyStop: () => false, isPaused: () => false };
  const engine = new TriggerEngine({
    store,
    workflowRunner: runner,
    workflowLookup: (id: string) => (id === wfId ? workflow : undefined),
    controlState,
  });

  // Approval gate: pending workflows never dispatch.
  store.addTrigger({
    id: 'tr-e2e',
    workflow_id: wfId,
    name: 'E2E app trigger',
    enabled: true,
    trigger_type: 'event',
    condition_tree: { type: 'application_active', application: 'notepad' },
  } as any);
  await engine.handleEvent(
    { application: 'notepad.exe', window_title: 'Notepad', action_type: 'focus' },
    { active_application: 'notepad.exe', active_window_title: 'Notepad' }
  );
  const statusAfterPending = engine.getEngineStatus();
  assert.equal(statusAfterPending.last_triggered_at, undefined, 'e2e: pending workflow blocked');

  // Approve, then the same real condition dispatches through the stack.
  workflow.approval_status = 'approved';
  await engine.handleEvent(
    { application: 'notepad.exe', window_title: 'Notepad', action_type: 'focus' },
    { active_application: 'notepad.exe', active_window_title: 'Notepad' }
  );
  const statusAfterApproved = engine.getEngineStatus();
  assert.ok(statusAfterApproved.last_triggered_at, 'e2e: approved workflow dispatched on trigger');

  // Feedback consumes the recorded history: one success + zero prior.
  const update = computeLearningUpdate(
    found[0].confidence,
    { total: 1, success: statusAfterApproved.last_triggered_at ? 1 : 0 },
    { success_rate: 1, confidence_score: found[0].confidence, frequency: found[0].frequency }
  );
  assert.equal(update.changed, true, 'e2e: execution history changes learning state');
  assert.equal(update.frequency, 1, 'e2e: frequency tracks executions');

  // Future mining sees the workflow and suppresses the duplicate.
  const suppression = shouldSuppressCandidate(found[0].signature, [
    { signature: found[0].signature, approval_status: 'approved' },
  ]);
  assert.equal(suppression.suppress, true, 'e2e: history suppresses re-mining');

  // Mined steps are never destructive: the mapper emits no destructive or
  // confirmation-gated actions.
  for (const step of cand.steps) {
    const def = ActionRegistry.get(step.action_name);
    assert.equal(def?.securityPolicy?.isDestructive, false, `non-destructive: ${step.action_name}`);
    assert.equal(def?.requiresConfirmation, false, `no confirmation gate: ${step.action_name}`);
  }
}

// ============================================================
// 7. WORKFLOW INSTANCES — a day is not one workflow
// ============================================================

{
  // One day, three separate instances (4h/6h gaps): the routine is found
  // with each occurrence attributed to its own instance — never merged
  // into one day-long workflow.
  const day = [
    evt('chrome.exe', 'window_focus', 'C', '2026-09-01T08:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-01T08:01:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-01T12:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-01T12:01:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-01T18:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-01T18:01:00.000Z'),
  ];
  const found = minePatterns(day);
  const routine = found.find((p) => p.occurrences === 3);
  assert.ok(routine, 'routine split across instances still detected');
  assert.equal(routine.distinctInstances, 3, 'occurrences attributed to separate instances');
  for (const p of found) {
    assert.ok(p.occurrences >= 2, 'every emitted pattern repeats');
  }
}

{
  // Same shape at widely scattered times fails to qualify: temporal
  // inconsistency is real evidence against routineness.
  const scattered = minePatterns([
    evt('chrome.exe', 'window_focus', 'C', '2026-09-01T02:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-01T02:01:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-01T14:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-01T14:01:00.000Z'),
  ]);
  assert.deepEqual(scattered, [], 'scattered-time repetition does not qualify');
}

assert.deepEqual(
  segmentInstances(
    [0, 60_000, 3_700_000].map((t) => t),
    1800
  ),
  [0, 0, 1],
  'gaps beyond the instance window start a new instance'
);

// ============================================================
// 8. CONFLICTS AND PARTIALS —order violations penalize
// ============================================================

{
  // A→B twice, B→A twice: conflicting-order evidence.
  const conflicted: SemanticObservation[] = [
    evt('chrome.exe', 'window_focus', 'C', '2026-09-01T08:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-01T08:01:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-02T08:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-02T08:01:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-03T08:00:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-03T08:01:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-04T08:00:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-04T08:01:00.000Z'),
  ];
  const found = minePatterns(conflicted);
  const ab = found.find((p) => p.sequence[0].action_type === 'window_focus');
  assert.ok(ab, 'dominant order still detected');
  assert.equal(ab.orderConsistency, 0.5, 'conflicting order recorded');
  assert.ok(ab.confidence < 0.87, 'conflicts penalize below the clean equivalent');
}

{
  // ABC twice plus standalone AB twice: partial evidence penalizes ABC.
  const withPartials: SemanticObservation[] = [
    evt('chrome.exe', 'window_focus', 'C', '2026-09-01T08:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-01T08:01:00.000Z'),
    evt('chrome.exe', 'focus_channel', 'H', '2026-09-01T08:02:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-02T08:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-02T08:01:00.000Z'),
    evt('chrome.exe', 'focus_channel', 'H', '2026-09-02T08:02:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-03T08:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-03T08:01:00.000Z'),
    evt('chrome.exe', 'window_focus', 'C', '2026-09-04T08:00:00.000Z'),
    evt('chrome.exe', 'navigate_page', 'E', '2026-09-04T08:01:00.000Z'),
  ];
  const found = minePatterns(withPartials);
  const abc = found.find((p) => p.sequence.length === 3);
  assert.ok(abc, 'full sequence detected despite partials');
  const clean = minePatterns(withPartials.slice(0, 6));
  const abcClean = clean.find((p) => p.sequence.length === 3);
  assert.ok(
    abc && abcClean && abc.confidence < abcClean.confidence,
    'partial evidence penalizes the full pattern'
  );
  // The standalone AB behavior survives as its own candidate (overlap
  // subsumption only drops fully redundant patterns).
  assert.ok(
    found.some((p) => p.sequence.length === 2),
    'standalone repetitions are preserved alongside longer patterns'
  );
}

// ============================================================
// 9. CONTEXT AND TEMPORAL FIELDS
// ============================================================

{
  // find() on section-1 history: covered there; here varying titles.
  const varied = minePatterns([
    evt('notepad.exe', 'window_focus', 'DocA', '2026-09-01T08:00:00.000Z'),
    evt('notepad.exe', 'window_focus', 'DocA', '2026-09-01T08:01:00.000Z'),
    evt('notepad.exe', 'window_focus', 'DocB', '2026-09-02T08:00:00.000Z'),
    evt('notepad.exe', 'window_focus', 'DocB', '2026-09-02T08:01:00.000Z'),
  ]);
  // Titles differ per occurrence pair, so no single ordered pair repeats:
  // DocA>>DocA occurs once, DocB>>DocB occurs once.
  assert.equal(varied.length, 0, 'context-sensitive signatures do not merge across titles');
  const same = minePatterns([
    evt('notepad.exe', 'window_focus', 'Notes', '2026-09-01T08:00:00.000Z'),
    evt('notepad.exe', 'window_focus', 'Notes', '2026-09-01T08:01:00.000Z'),
    evt('notepad.exe', 'window_focus', 'Notes', '2026-09-02T08:00:00.000Z'),
    evt('notepad.exe', 'window_focus', 'Notes', '2026-09-02T08:01:00.000Z'),
  ])[0];
  assert.equal(same.contextConsistency, 1, 'identical titles agree fully');
}

// ============================================================
// 10. EXECUTION HISTORY RESHAPES MINING SCORES
// ============================================================

{
  const base = minePatterns(morningRoutine(['2026-09-01', '2026-09-02']))[0];
  const sig = base.signature;
  const good = minePatterns(morningRoutine(['2026-09-01', '2026-09-02']), {
    executionHistory: { [sig]: { total: 6, success: 6 } },
  })[0];
  const bad = minePatterns(morningRoutine(['2026-09-01', '2026-09-02']), {
    executionHistory: { [sig]: { total: 6, success: 0 } },
  })[0];
  assert.ok(good.confidence > base.confidence, 'clean history raises the score');
  assert.ok(bad.confidence < base.confidence, 'failing history lowers the score');
}

console.log('Learning-loop tests passed.');

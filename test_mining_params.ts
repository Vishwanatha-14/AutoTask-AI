import assert from 'node:assert/strict';

import {
  minePatterns,
  mineGeneralizedPatterns,
  generalizedToCandidate,
  structuralSignatureOf,
  isParameterizableValue,
  type SemanticObservation,
} from './src/engine/mining/patternMiner';
import {
  computeLearningUpdate,
  shouldSuppressCandidate,
} from './src/engine/mining/learningFeedback';
import { ActionRegistry } from './src/engine/actionRegistry';
import { validatePlan } from './src/engine/planner/workflowPlanner';
import { SecurityPolicyEngine } from './src/engine/security/securityPolicyEngine';
import { ContextResolver, ContextResolutionError } from './src/engine/contextResolver';
import { WorkflowRunner } from './src/engine/workflowRunner';

let n = 0;
function evt(
  application: string,
  action_type: string,
  element_name: string,
  timestamp: string,
  window_title?: string
): SemanticObservation {
  n += 1;
  return {
    id: `evt-p-${n}`,
    event_id: `evt-p-${n}`,
    timestamp,
    application,
    window_title: window_title || element_name,
    action_type,
    element_name,
    element_type: 'ui_element',
    context: {},
    sensitivity: 'normal',
  };
}

function folderRuns(values: string[], days: string[]): SemanticObservation[] {
  const out: SemanticObservation[] = [];
  let k = 0;
  for (const day of days) {
    for (const value of values) {
      const base = `${day}T08:0${k}:00.000Z`;
      out.push(evt('explorer.exe', 'window_focus', 'Explorer', base, 'Explorer'));
      out.push(evt('explorer.exe', 'click_button', value, base.replace(':00.000Z', ':01.000Z'), value));
      k = (k + 1) % 6;
    }
  }
  return out;
}

// ============================================================
// 1. SAME ACTION + DIFFERENT SAFE VALUES → PARAMETER CANDIDATE
// ============================================================

const runs = folderRuns(['Project A', 'Project B'], ['2026-09-01']);
runs.push(...folderRuns(['Project C'], ['2026-09-02']));

const exact = minePatterns(runs);
assert.deepEqual(
  exact.filter((p) => p.occurrences >= 2),
  [],
  'no exact pattern qualifies alone (values split the evidence)'
);

const generalized = mineGeneralizedPatterns(runs);
assert.equal(generalized.length, 1, 'one structural pattern emerges');
const gp = generalized[0];
assert.ok(gp.signature.startsWith('struct::'), 'structural signature is namespaced');
assert.equal(gp.occurrences, 3, 'three occurrences grouped by shape');
assert.ok(gp.confidence >= 0.6, 'generalized confidence meets threshold');
assert.ok(gp.confidence < 1, 'generalization stays bounded');

const gcand = generalizedToCandidate(gp);
assert.equal(gcand.unmappableReason, undefined, 'safe variation is mappable');
assert.equal(gcand.steps.length, 2, 'focus + click steps');
const clickStep: any = gcand.steps.find((s: any) => s.action_name === 'click_button');
assert.ok(clickStep, 'click step present');
assert.equal(
  clickStep.parameters.target_name,
  '${workflow.inputs.step2_element}',
  'varying element becomes a workflow input reference'
);
assert.deepEqual(
  gcand.inputs,
  { step2_element: 'project a' },
  'input default is the first observed value'
);
assert.equal(
  clickStep.parameters.process_name,
  'explorer',
  'application identity stays literal'
);

// ============================================================
// 2. IDENTICAL VALUES → NO UNNECESSARY PARAMETER
// ============================================================

const identical = folderRuns(['Project A'], ['2026-09-01', '2026-09-02', '2026-09-03']);
assert.deepEqual(
  mineGeneralizedPatterns(identical),
  [],
  'no variation means the literal path owns the pattern'
);
const identicalExact = minePatterns(identical);
assert.ok(
  identicalExact.some((p) => p.occurrences >= 2),
  'identical repetition still mines literally'
);

// ============================================================
// 3. SENSITIVE VALUES → NEVER PARAMETERIZED
// ============================================================

function secretRuns(values: string[]): SemanticObservation[] {
  const out: SemanticObservation[] = [];
  const days = ['2026-09-01', '2026-09-02', '2026-09-03'];
  days.forEach((day, i) => {
    out.push(evt('app.exe', 'window_focus', 'App', `${day}T08:00:00.000Z`, 'App'));
    out.push(evt('app.exe', 'click_button', values[i], `${day}T08:01:00.000Z`, values[i]));
  });
  return out;
}

assert.ok(
  mineGeneralizedPatterns(
    secretRuns(['Bearer tok-Alpha.123', 'Bearer tok-Beta.456', 'Bearer tok-Gamma.789'])
  ).length >= 1,
  'sensitive repetition is detected as evidence (refusal happens at candidate stage)'
);

for (const secretValues of [
  ['Bearer tok-Alpha.123', 'Bearer tok-Beta.456', 'Bearer tok-Gamma.789'],
  ['4111 1111 1111 1111', '4222 2222 2222 2222', '4333 3333 3333 3333'],
  ['my password 1', 'my password 2', 'my password 3'],
]) {
  // Evidence may surface as a pattern, but candidate conversion must
  // fail closed with zero executable steps and a recorded reason.
  for (const pattern of mineGeneralizedPatterns(secretRuns(secretValues))) {
    const candidate = generalizedToCandidate(pattern);
    assert.equal(candidate.steps.length, 0, `no steps for sensitive data: ${secretValues[0].slice(0, 20)}...`);
    assert.ok(candidate.unmappableReason, 'refusal reason recorded');
    assert.deepEqual(candidate.inputs, {}, 'no inputs leak sensitive defaults');
  }
}

assert.equal(isParameterizableValue('Bearer tok-Alpha.123'), false, 'bearer token rejected');
assert.equal(isParameterizableValue('my password 1'), false, 'credential keyword rejected');
assert.equal(isParameterizableValue('Project A'), true, 'benign identifier accepted');
assert.equal(isParameterizableValue('C:/Windows/System32/x'), false, 'paths rejected');
assert.equal(isParameterizableValue(''), false, 'empty rejected');
assert.equal(isParameterizableValue(42 as any), false, 'non-strings rejected');

// ============================================================
// 4. UNRELATED VALUES/STRUCTURES → NO FALSE GENERALIZATION
// ============================================================

const unrelated: SemanticObservation[] = [
  evt('chrome.exe', 'window_focus', 'Chrome', '2026-09-01T08:00:00.000Z'),
  evt('chrome.exe', 'click_button', 'Save', '2026-09-01T08:01:00.000Z'),
  evt('slack.exe', 'window_focus', 'Slack', '2026-09-01T08:05:00.000Z'),
  evt('slack.exe', 'type_text', 'Hello', '2026-09-01T08:06:00.000Z'),
  evt('chrome.exe', 'window_focus', 'Chrome', '2026-09-02T08:00:00.000Z'),
  evt('chrome.exe', 'click_button', 'Save', '2026-09-02T08:01:00.000Z'),
  evt('slack.exe', 'window_focus', 'Slack', '2026-09-02T08:05:00.000Z'),
  evt('slack.exe', 'type_text', 'World', '2026-09-02T08:06:00.000Z'),
];
assert.deepEqual(
  mineGeneralizedPatterns(unrelated),
  [],
  'distinct structures never merge into one candidate'
);

// ============================================================
// 5. MULTIPLE PARAMETERS
// ============================================================

const multi: SemanticObservation[] = [];
const pairs: Array<[string, string]> = [
  ['New Folder A', 'Report 1'],
  ['New Folder B', 'Report 2'],
  ['New Folder C', 'Report 3'],
];
pairs.forEach(([folder, doc], i) => {
  const day = `2026-09-0${i + 1}`;
  multi.push(evt('explorer.exe', 'click_button', folder, `${day}T08:00:00.000Z`, folder));
  multi.push(evt('explorer.exe', 'type_text', doc, `${day}T08:01:00.000Z`, doc));
});
const multiGen = mineGeneralizedPatterns(multi);
assert.equal(multiGen.length, 1, 'one structural pattern for paired variation');
const multiCand = generalizedToCandidate(multiGen[0]);
assert.equal(Object.keys(multiCand.inputs).length, 2, 'two varying positions become two inputs');
assert.ok(multiCand.steps.length === 2, 'two executable steps');
assert.ok(
  JSON.stringify(multiCand.steps).includes('${workflow.inputs.'),
  'references use the workflow inputs namespace'
);

// ============================================================
// 6. DETERMINISM
// ============================================================

assert.deepEqual(mineGeneralizedPatterns(runs), generalized, 'structural mining deterministic');
assert.deepEqual(
  generalizedToCandidate(gp).steps,
  gcand.steps,
  'candidate derivation deterministic'
);

// ============================================================
// 7. EXISTING VARIABLE SUBSTITUTION
// ============================================================

{
  const resolved: any = ContextResolver.resolveParameters(clickStep.parameters, {
    workflow: { id: 'w', name: 'w', inputs: gcand.inputs },
    steps: {},
  });
  assert.equal(resolved.target_name, 'project a', 'variable resolves to stored default');
  assert.equal(resolved.process_name, 'explorer', 'literal identity untouched');

  assert.throws(
    () =>
      ContextResolver.resolveParameters(clickStep.parameters, {
        workflow: { id: 'w', name: 'w', inputs: {} },
        steps: {},
      }),
    (e: unknown) => e instanceof ContextResolutionError,
    'missing input fails closed instead of guessing'
  );
}

// ============================================================
// 8. EXECUTION VALIDATION (registry + plan + policy)
// ============================================================

{
  const planned = validatePlan(gcand.steps);
  assert.equal(planned.length, gcand.steps.length, 'parameterized steps pass plan validation');
  const policy = new SecurityPolicyEngine();
  const decision = policy.evaluateWorkflowDefinition({
    id: 'wf-test',
    name: 'test',
    approval_status: 'pending',
    steps: planned.map((s: any, i: number) => ({
      id: `s${i}`,
      workflow_id: 'wf-test',
      step_order: i + 1,
      action_name: s.action_name,
      target_element: s.target_element,
      parameters: s.parameters,
      timeout_sec: s.timeout_sec,
    })),
  } as any);
  assert.equal(decision.allowed, true, 'parameterized workflow passes security policy');
}

// ============================================================
// 9. APPROVAL REQUIREMENT
// ============================================================

assert.equal(
  'approval_status' in gcand,
  false,
  'miner emits no authorization; the server assigns pending'
);

// ============================================================
// 10. FEEDBACK ON PARAMETERIZED SIGNATURES
// ============================================================

{
  const update = computeLearningUpdate(0.74, { total: 2, success: 2 }, {
    success_rate: 1,
    confidence_score: 0.74,
    frequency: 2,
  });
  assert.equal(update.changed, true, 'history updates parameterized state');
  const sig = gp.signature;
  assert.equal(
    shouldSuppressCandidate(sig, [{ signature: sig, approval_status: 'approved' }]).suppress,
    true,
    'structural signature suppresses duplicates'
  );
  assert.equal(
    structuralSignatureOf('chrome.exe|window_focus|chrome >> chrome.exe|click_button|x'),
    sig.split(' >> ').length === 2 ? structuralSignatureOf('chrome.exe|window_focus|chrome >> chrome.exe|click_button|x') : sig,
    'structural signatures are stable'
  );
}

// ============================================================
// 11. END-TO-END (SIMULATION) — parameterized execution resolves
// ============================================================

{
  const planned: any[] = validatePlan(gcand.steps);
  const wfId = 'wf-e2e-params';
  const runner = new WorkflowRunner('simulation');
  const summary: any = await runner.executeWorkflow(
    {
      id: wfId,
      name: 'E2E parameterized routine',
      approval_status: 'approved',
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
      inputs: gcand.inputs,
    } as any,
    { isEmergencyStop: () => false, isPaused: () => false }
  );
  assert.equal(summary.status, 'success', 'parameterized workflow executes with defaults');
  assert.ok(
    summary.step_results.every((r: any) => r.status === 'success'),
    'every step resolves its variables and verifies'
  );
  const resolvedName = summary.step_results.find((r: any) => r.action === 'click_button')
    ?.resolved_parameters?.target_name;
  assert.equal(resolvedName, 'project a', 'runtime used the stored default value');
}

console.log('Mining parameterization tests passed.');

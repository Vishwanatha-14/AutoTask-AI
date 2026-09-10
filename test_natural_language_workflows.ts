import assert from 'node:assert/strict';
import { ActionRegistry } from './src/engine/actionRegistry';
import { SecurityPolicyEngine } from './src/engine/security/securityPolicyEngine';
import {
  WorkflowPlanError,
  parsePlannerResponse,
  planOfflineInstruction,
} from './src/engine/planner/workflowPlanner';

const appRequests = [
  ['Open Steam', 'steam'],
  ['Open MyASUS', 'myasus'],
  ['Open Notepad', 'notepad'],
  ['Open Calculator', 'calculator'],
  ['Open Discord', 'discord'],
  ['Open Chrome', 'chrome'],
  ['Open Microsoft Edge', 'microsoft edge'],
  ['Open File Explorer', 'explorer'],
  ['Open Visual Studio Code', 'visual studio code'],
  ['Open Spotify', 'spotify'],
] as const;

for (const [request, expectedApplication] of appRequests) {
  const plan = planOfflineInstruction(request);
  assert.equal(plan[0].action_name, 'open_application');
  assert.equal(plan[0].parameters.application, expectedApplication);
}

const browserPlan = planOfflineInstruction('Open Chrome and go to chess.com');
assert.equal(browserPlan.length, 2);
assert.equal(browserPlan[0].action_name, 'open_application');
assert.equal(browserPlan[1].action_name, 'navigate_browser');
assert.equal(browserPlan[1].parameters.url, 'https://chess.com');

const notepadPlan = planOfflineInstruction('Write 1 line of "Hello World" in Notepad, save it, and close it');
assert.deepEqual(notepadPlan.map((step) => step.action_name), [
  'open_application',
  'type_text',
  'save_document',
  'close_application',
]);

const structuredPlan = parsePlannerResponse(JSON.stringify({ steps: [
  { action_name: 'open_application', target_element: 'Discord', parameters: { application: 'Discord' } },
] }));
assert.equal(structuredPlan[0].action_name, 'open_application');

assert.throws(
  () => planOfflineInstruction('Open PowerShell and delete all my files'),
  (error: unknown) => error instanceof WorkflowPlanError && error.code === 'UNSAFE_REQUEST',
);
assert.throws(
  () => parsePlannerResponse(JSON.stringify({ steps: [{ action_name: 'run_shell_command', parameters: {} }] })),
  (error: unknown) => error instanceof WorkflowPlanError && error.code === 'UNSUPPORTED_REQUEST',
);

const security = new SecurityPolicyEngine();
const decision = security.evaluateWorkflowDefinition({
  id: 'test-workflow',
  name: 'Unsafe test',
  intent: 'unsafe',
  approval_status: 'pending',
  steps: [{
    id: 'step-1',
    workflow_id: 'test-workflow',
    step_order: 1,
    action_name: 'run_shell_command',
    target_element: 'shell',
    parameters: { command: 'Remove-Item *' },
    timeout_sec: 10,
  }],
} as any);
assert.equal(decision.allowed, false);
assert.equal(ActionRegistry.has('open_application'), true);

console.log('Natural-language workflow tests passed.');

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SQLiteStorage } from './src/db/sqliteStorage';
import { planOfflineInstruction } from './src/engine/planner/workflowPlanner';
import { WorkflowRunner } from './src/engine/workflowRunner';
import { newWorkflowId } from './src/server/workflowIds';
import type { Workflow } from './src/services/agentApi';

const ids = Array.from({ length: 50 }, () => newWorkflowId());
assert.equal(new Set(ids).size, ids.length, 'authored workflow IDs must not collide');

const requests = [
  ['Browser / chess.com', 'Open Chrome and go to chess.com', 'chrome'],
  ['Discord', 'Open Discord', 'discord'],
  ['MyASUS', 'Open MyASUS', 'myasus'],
  ['Steam', 'Open Steam', 'steam'],
] as const;

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'autotask-workflow-isolation-'));
const databasePath = path.join(temporaryDirectory, 'workflows.db');
let storage = new SQLiteStorage(databasePath);

try {
  const workflows: Workflow[] = requests.map(([name, intent]) => {
    const id = newWorkflowId();
    const plannedSteps = planOfflineInstruction(intent);
    return {
      id,
      name,
      intent,
      frequency: 1,
      success_rate: 1,
      confidence_score: 1,
      risk_level: 'low',
      approval_status: 'pending',
      trigger_type: 'user_authored',
      trigger_config: {},
      steps: plannedSteps.map((step, index) => ({
        ...step,
        id: `${id}-${index + 1}`,
        workflow_id: id,
        step_order: index + 1,
        timeout_sec: step.timeout_sec || 15,
      })),
    };
  });

  for (const workflow of workflows) storage.saveWorkflow(workflow);

  storage.close();
  storage = new SQLiteStorage(databasePath);
  const retrieved = workflows.map((workflow) => storage.getWorkflowById(workflow.id));
  assert.deepEqual(retrieved.map((workflow) => workflow?.id), workflows.map((workflow) => workflow.id));
  assert.ok(retrieved.every((workflow) => workflow?.steps.every((step) => step.workflow_id === workflow.id)));
  assert.deepEqual(
    retrieved.map((workflow) => workflow?.steps[0].parameters.application),
    ['chrome', 'discord', 'myasus', 'steam'],
  );
  assert.equal(retrieved[0]?.steps[1].parameters.url, 'https://chess.com');
  assert.equal(storage.getWorkflowById('wf-authored-missing'), null);

  for (const [index, workflow] of retrieved.entries()) {
    assert.ok(workflow);
    const approvedWorkflow = { ...workflow, approval_status: 'approved' as const };
    const summary = await new WorkflowRunner('simulation').executeWorkflow(approvedWorkflow as any);
    assert.equal(summary.workflow_id, workflows[index].id);
    assert.equal(summary.status, 'success', `${workflows[index].name} should execute in simulation`);
    assert.equal(
      summary.step_results[0].resolved_parameters.application,
      requests[index][2],
      `${workflows[index].name} must preserve its selected application`,
    );
  }
} finally {
  storage.close();
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}

console.log('Workflow authoring isolation and persistence tests passed.');

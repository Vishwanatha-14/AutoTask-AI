import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SQLiteStorage } from './src/db/sqliteStorage';
import type { Workflow, AuditLog } from './src/services/agentApi';

const dbPath = path.join(process.cwd(), 'data', 'test_workflow_removal.db');
for (const suffix of ['', '-shm', '-wal']) {
  try { fs.unlinkSync(`${dbPath}${suffix}`); } catch {}
}

const storage = new SQLiteStorage(dbPath);
const workflow: Workflow = {
  id: 'wf-remove-test',
  name: 'Removal test workflow',
  intent: 'Test deletion',
  frequency: 1,
  success_rate: 1,
  confidence_score: 1,
  risk_level: 'low',
  approval_status: 'pending',
  trigger_type: 'manual',
  trigger_config: {},
  steps: [],
};

storage.saveWorkflow(workflow);
storage.saveWorkflow({ ...workflow, id: 'wf-keep-test', name: 'Keep this workflow' });
storage.saveTrigger({
  id: 'trigger-remove-test',
  workflow_id: workflow.id,
  name: 'Removal trigger',
  description: '',
  enabled: false,
  trigger_type: 'schedule',
  schedule_config: { type: 'daily', time: '18:00' },
  cooldown_seconds: 0,
  debounce_ms: 0,
  max_concurrent_runs: 1,
});

const result = storage.deleteWorkflow(workflow.id);
assert.deepEqual(result, { deleted: true, triggerIds: ['trigger-remove-test'] });
assert.equal(storage.getWorkflowById(workflow.id), null);
assert.equal(storage.getWorkflowById('wf-keep-test')?.name, 'Keep this workflow');
assert.equal(storage.getTriggers().some((trigger) => trigger.workflow_id === workflow.id), false);
assert.deepEqual(storage.deleteWorkflow('missing-workflow'), { deleted: false, triggerIds: [] });

const audit: AuditLog = {
  id: 'audit-removal-test',
  timestamp: new Date().toISOString(),
  event_type: 'WORKFLOW_REMOVED',
  actor: 'USER_OPERATOR',
  details: 'Removal test',
  severity: 'info',
};
storage.saveAuditLog(audit);
assert.equal(storage.getAuditLogs().some((log) => log.event_type === 'WORKFLOW_REMOVED'), true);
storage.close();
for (const suffix of ['', '-shm', '-wal']) {
  try { fs.unlinkSync(`${dbPath}${suffix}`); } catch {}
}
console.log('Workflow removal persistence tests passed.');

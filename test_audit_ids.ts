import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

import { newAuditId } from './src/server/auditIds';
import { SQLiteStorage } from './src/db/sqliteStorage';

// ============================================================
// Audit-ID collision reliability: burst writes must never
// overwrite each other (previously `audit-${Date.now()}` lost
// same-millisecond rows under INSERT OR REPLACE).
// ============================================================

// ---- 1. ID shape and uniqueness (no sleeping, worst case) ----
{
  const ids = new Set<string>();
  for (let i = 0; i < 1000; i++) {
    const id = newAuditId();
    assert.ok(id.startsWith('audit-'), 'audit id prefix preserved');
    assert.ok(!ids.has(id), 'audit id globally unique across burst');
    ids.add(id);
  }
  const custom = newAuditId('audit-learn');
  assert.ok(custom.startsWith('audit-learn-'), 'custom prefix preserved');
  const uuidPart = custom.slice('audit-learn-'.length).split('-').slice(1).join('-');
  assert.match(
    uuidPart,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    'random suffix is a UUID'
  );
}

// ---- 2. Burst persistence: 300 back-to-back rows, zero loss ----
{
  const dbPath = path.join(os.tmpdir(), `autotask-audit-burst-${Date.now()}.db`);
  const storage = new SQLiteStorage(dbPath);
  const COUNT = 300;
  const expected = new Map<string, string>();
  for (let i = 0; i < COUNT; i++) {
    const id = newAuditId();
    const details = `burst payload ${i}`;
    expected.set(id, details);
    storage.saveAuditLog({
      id,
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: i % 2 === 0 ? 'TRIGGER_DISPATCHED' : 'TRIGGER_FAILED',
      actor: 'BURST_TEST',
      details,
      severity: 'info',
    });
  }

  const retrieved = storage.getAuditLogs(1000);
  const retrievedById = new Map(retrieved.map((r) => [r.id, r.details]));
  assert.equal(retrievedById.size, COUNT, 'every burst row persisted exactly once');
  for (const [id, details] of expected) {
    assert.equal(retrievedById.get(id), details, `payload intact for ${id.slice(0, 24)}...`);
  }
}

// ---- 3. Normal audit path unchanged ----
{
  const dbPath = path.join(os.tmpdir(), `autotask-audit-normal-${Date.now()}.db`);
  const storage = new SQLiteStorage(dbPath);
  storage.saveAuditLog({
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'WORKFLOW_APPROVED',
    actor: 'USER_OPERATOR',
    details: 'approved for automation',
    severity: 'info',
  });
  const logs = storage.getAuditLogs(10);
  assert.equal(logs.length, 1, 'single audit round-trips');
  assert.equal(logs[0].event_type, 'WORKFLOW_APPROVED', 'event type preserved');
  assert.equal(logs[0].severity, 'info', 'severity preserved');
}

console.log('Audit-ID collision tests passed.');

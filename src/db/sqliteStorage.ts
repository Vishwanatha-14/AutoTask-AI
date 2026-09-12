/**
 * AutoTask AI - Local SQLite Persistence Layer
 * 
 * Provides durable local storage for:
 * - Workflows & workflow steps
 * - Semantic observation events
 * - Triggers & condition trees
 * - Audit logs & telemetry
 * - Workflow execution history
 * - Security & privacy settings
 * - Agent state
 */

import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { Workflow, SemanticEvent, AuditLog } from '../services/agentApi';
import { TriggerDefinition } from '../engine/triggers/types';

export interface WorkflowExecutionRecord {
  id: string;
  workflow_id: string;
  execution_status: string;
  total_duration_ms: number;
  completed_steps: number;
  total_steps: number;
  error?: any;
  results?: any[];
  executed_at: string;
}

function extractSavedMinutes(serializedResults: string | null): number {
  if (!serializedResults) return 0;
  try {
    const value = JSON.parse(serializedResults);
    const visit = (entry: any): number => {
      if (!entry || typeof entry !== 'object') return 0;
      let minutes = Number(entry.time_saved_minutes ?? entry.timeSavedMinutes ?? 0);
      if (!Number.isFinite(minutes) || minutes < 0) minutes = 0;
      for (const child of Object.values(entry)) minutes += visit(child);
      return minutes;
    };
    return visit(value);
  } catch {
    return 0;
  }
}

export class SQLiteStorage {
  private db: DatabaseSync;
  private dbPath: string;

  constructor(customPath?: string) {
    const dataDir = customPath ? path.dirname(customPath) : process.env.AUTOTASK_DATA_DIR || path.join(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    this.dbPath = customPath || path.join(dataDir, 'autotask_local.db');
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    // Enable WAL mode for better concurrency and performance
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        intent TEXT NOT NULL,
        frequency INTEGER DEFAULT 1,
        success_rate REAL DEFAULT 1.0,
        confidence_score REAL DEFAULT 1.0,
        risk_level TEXT DEFAULT 'low',
        approval_status TEXT DEFAULT 'pending',
        trigger_type TEXT DEFAULT 'manual',
        trigger_config_json TEXT DEFAULT '{}',
        steps_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS semantic_events (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        application TEXT NOT NULL,
        window_title TEXT DEFAULT '',
        action_type TEXT NOT NULL,
        element_name TEXT DEFAULT '',
        element_type TEXT DEFAULT '',
        context_json TEXT DEFAULT '{}',
        sensitivity TEXT DEFAULT 'normal'
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        details TEXT NOT NULL,
        severity TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        enabled INTEGER DEFAULT 1,
        trigger_type TEXT NOT NULL,
        condition_tree_json TEXT,
        schedule_config_json TEXT,
        cooldown_seconds INTEGER DEFAULT 0,
        debounce_ms INTEGER DEFAULT 0,
        max_concurrent_runs INTEGER DEFAULT 1,
        last_triggered_at TEXT,
        last_evaluated_at TEXT,
        execution_count INTEGER DEFAULT 0,
        error_count INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_executions (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        execution_status TEXT NOT NULL,
        total_duration_ms INTEGER DEFAULT 0,
        completed_steps INTEGER DEFAULT 0,
        total_steps INTEGER DEFAULT 0,
        error_json TEXT,
        results_json TEXT,
        executed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_timestamp ON semantic_events (timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs (timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_triggers_workflow ON triggers (workflow_id);
    `);

    // Schema evolution: workflow inputs for parameterized mined workflows.
    // Guarded so pre-existing databases migrate without data loss.
    const workflowColumns: any[] = this.db
      .prepare('PRAGMA table_info(workflows)')
      .all();
    if (!workflowColumns.some((c) => c.name === 'inputs_json')) {
      this.db.exec(`ALTER TABLE workflows ADD COLUMN inputs_json TEXT DEFAULT '{}'`);
    }
  }

  // --- Workflows ---

  public getWorkflows(statusFilter?: string): Workflow[] {
    let rows: any[];
    if (statusFilter && statusFilter !== 'all') {
      const stmt = this.db.prepare('SELECT * FROM workflows WHERE approval_status = ? ORDER BY created_at DESC');
      rows = stmt.all(statusFilter);
    } else {
      const stmt = this.db.prepare('SELECT * FROM workflows ORDER BY created_at DESC');
      rows = stmt.all();
    }

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      intent: r.intent,
      frequency: Number(r.frequency),
      success_rate: Number(r.success_rate),
      confidence_score: Number(r.confidence_score),
      risk_level: r.risk_level,
      approval_status: r.approval_status,
      trigger_type: r.trigger_type,
      trigger_config: JSON.parse(r.trigger_config_json || '{}'),
      created_at: r.created_at,
      steps: JSON.parse(r.steps_json || '[]'),
      inputs: JSON.parse(r.inputs_json || '{}'),
    }));
  }

  public getWorkflowById(id: string): Workflow | null {
    const stmt = this.db.prepare('SELECT * FROM workflows WHERE id = ?');
    const r: any = stmt.get(id);
    if (!r) return null;

    return {
      id: r.id,
      name: r.name,
      intent: r.intent,
      frequency: Number(r.frequency),
      success_rate: Number(r.success_rate),
      confidence_score: Number(r.confidence_score),
      risk_level: r.risk_level,
      approval_status: r.approval_status,
      trigger_type: r.trigger_type,
      trigger_config: JSON.parse(r.trigger_config_json || '{}'),
      created_at: r.created_at,
      steps: JSON.parse(r.steps_json || '[]'),
      inputs: JSON.parse(r.inputs_json || '{}'),
    };
  }

  public saveWorkflow(wf: Workflow): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO workflows (
        id, name, intent, frequency, success_rate, confidence_score,
        risk_level, approval_status, trigger_type, trigger_config_json,
        inputs_json, steps_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        intent = excluded.intent,
        frequency = excluded.frequency,
        success_rate = excluded.success_rate,
        confidence_score = excluded.confidence_score,
        risk_level = excluded.risk_level,
        approval_status = excluded.approval_status,
        trigger_type = excluded.trigger_type,
        trigger_config_json = excluded.trigger_config_json,
        inputs_json = excluded.inputs_json,
        steps_json = excluded.steps_json,
        updated_at = excluded.updated_at
    `);

    stmt.run(
      wf.id,
      wf.name,
      wf.intent,
      wf.frequency ?? 1,
      wf.success_rate ?? 1.0,
      wf.confidence_score ?? 1.0,
      wf.risk_level || 'low',
      wf.approval_status || 'pending',
      wf.trigger_type || 'manual',
      JSON.stringify(wf.trigger_config || {}),
      JSON.stringify(wf.inputs || {}),
      JSON.stringify(wf.steps || []),
      wf.created_at || now,
      now
    );
  }

  public updateWorkflowApproval(id: string, status: 'approved' | 'rejected' | 'pending'): boolean {
    const stmt = this.db.prepare('UPDATE workflows SET approval_status = ?, updated_at = ? WHERE id = ?');
    const info: any = stmt.run(status, new Date().toISOString(), id);
    return info.changes > 0;
  }

  public deleteWorkflow(id: string): { deleted: boolean; triggerIds: string[] } {
    const workflow = this.db.prepare('SELECT id FROM workflows WHERE id = ?').get(id) as any;
    if (!workflow) return { deleted: false, triggerIds: [] };

    const triggerRows: any[] = this.db.prepare('SELECT id FROM triggers WHERE workflow_id = ?').all(id);
    const triggerIds = triggerRows.map((row) => String(row.id));

    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM triggers WHERE workflow_id = ?').run(id);
      this.db.prepare('DELETE FROM workflow_executions WHERE workflow_id = ?').run(id);
      this.db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return { deleted: true, triggerIds };
  }

  public getWorkflowCount(status?: string): number {
    if (status) {
      const stmt = this.db.prepare('SELECT COUNT(*) as count FROM workflows WHERE approval_status = ?');
      const res: any = stmt.get(status);
      return Number(res?.count || 0);
    }
    const stmt = this.db.prepare('SELECT COUNT(*) as count FROM workflows');
    const res: any = stmt.get();
    return Number(res?.count || 0);
  }

  // --- Semantic Events ---

  public saveSemanticEvent(evt: SemanticEvent, maxLimit: number = 500): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO semantic_events (
        id, event_id, timestamp, application, window_title,
        action_type, element_name, element_type, context_json, sensitivity
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      evt.id || evt.event_id,
      evt.event_id || evt.id,
      evt.timestamp || new Date().toISOString(),
      evt.application,
      evt.window_title || '',
      evt.action_type,
      evt.element_name || '',
      evt.element_type || 'ui_element',
      JSON.stringify(evt.context || {}),
      evt.sensitivity || 'normal'
    );

    // Prune excess old events to enforce buffer bounds
    const countStmt = this.db.prepare('SELECT COUNT(*) as count FROM semantic_events');
    const countRes: any = countStmt.get();
    if (countRes && countRes.count > maxLimit) {
      const pruneStmt = this.db.prepare(`
        DELETE FROM semantic_events WHERE id NOT IN (
          SELECT id FROM semantic_events ORDER BY timestamp DESC LIMIT ?
        )
      `);
      pruneStmt.run(maxLimit);
    }
  }

  public getSemanticEvents(limit: number = 100): SemanticEvent[] {
    const stmt = this.db.prepare('SELECT * FROM semantic_events ORDER BY timestamp DESC LIMIT ?');
    const rows: any[] = stmt.all(limit);

    return rows.map((r) => ({
      id: r.id,
      event_id: r.event_id,
      timestamp: r.timestamp,
      application: r.application,
      window_title: r.window_title,
      action_type: r.action_type,
      element_name: r.element_name,
      element_type: r.element_type,
      context: JSON.parse(r.context_json || '{}'),
      sensitivity: r.sensitivity,
    }));
  }

  public getSemanticEventCount(): number {
    const stmt = this.db.prepare('SELECT COUNT(*) as count FROM semantic_events');
    const res: any = stmt.get();
    return Number(res?.count || 0);
  }

  // --- Audit Logs ---

  public saveAuditLog(log: AuditLog, maxLimit: number = 500): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO audit_logs (id, timestamp, event_type, actor, details, severity)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      log.id,
      log.timestamp,
      log.event_type,
      log.actor,
      log.details,
      log.severity
    );

    const countStmt = this.db.prepare('SELECT COUNT(*) as count FROM audit_logs');
    const countRes: any = countStmt.get();
    if (countRes && countRes.count > maxLimit) {
      const pruneStmt = this.db.prepare(`
        DELETE FROM audit_logs WHERE id NOT IN (
          SELECT id FROM audit_logs ORDER BY timestamp DESC LIMIT ?
        )
      `);
      pruneStmt.run(maxLimit);
    }
  }

  public getAuditLogs(limit: number = 200): AuditLog[] {
    const stmt = this.db.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ?');
    const rows: any[] = stmt.all(limit);

    return rows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      event_type: r.event_type,
      actor: r.actor,
      details: r.details,
      severity: r.severity,
    }));
  }

  // --- Triggers ---

  public saveTrigger(tr: TriggerDefinition): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO triggers (
        id, workflow_id, name, description, enabled, trigger_type,
        condition_tree_json, schedule_config_json, cooldown_seconds,
        debounce_ms, max_concurrent_runs, last_triggered_at, last_evaluated_at,
        execution_count, error_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workflow_id = excluded.workflow_id,
        name = excluded.name,
        description = excluded.description,
        enabled = excluded.enabled,
        trigger_type = excluded.trigger_type,
        condition_tree_json = excluded.condition_tree_json,
        schedule_config_json = excluded.schedule_config_json,
        cooldown_seconds = excluded.cooldown_seconds,
        debounce_ms = excluded.debounce_ms,
        max_concurrent_runs = excluded.max_concurrent_runs,
        last_triggered_at = excluded.last_triggered_at,
        last_evaluated_at = excluded.last_evaluated_at,
        execution_count = excluded.execution_count,
        error_count = excluded.error_count,
        updated_at = excluded.updated_at
    `);

    stmt.run(
      tr.id,
      tr.workflow_id,
      tr.name,
      tr.description || '',
      tr.enabled ? 1 : 0,
      tr.trigger_type,
      tr.condition_tree ? JSON.stringify(tr.condition_tree) : null,
      tr.schedule_config ? JSON.stringify(tr.schedule_config) : null,
      tr.cooldown_seconds || 0,
      tr.debounce_ms || 0,
      tr.max_concurrent_runs || 1,
      tr.last_triggered_at || null,
      tr.last_evaluated_at || null,
      (tr as any).execution_count || 0,
      (tr as any).error_count || 0,
      tr.created_at || now,
      now
    );
  }

  public getTriggers(): TriggerDefinition[] {
    const stmt = this.db.prepare('SELECT * FROM triggers ORDER BY created_at ASC');
    const rows: any[] = stmt.all();

    return rows.map((r) => ({
      id: r.id,
      workflow_id: r.workflow_id,
      name: r.name,
      description: r.description,
      enabled: r.enabled === 1,
      trigger_type: r.trigger_type,
      condition_tree: r.condition_tree_json ? JSON.parse(r.condition_tree_json) : undefined,
      schedule_config: r.schedule_config_json ? JSON.parse(r.schedule_config_json) : undefined,
      cooldown_seconds: Number(r.cooldown_seconds || 0),
      debounce_ms: Number(r.debounce_ms || 0),
      max_concurrent_runs: Number(r.max_concurrent_runs || 1),
      last_triggered_at: r.last_triggered_at,
      last_evaluated_at: r.last_evaluated_at,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
  }

  public getTriggerById(id: string): TriggerDefinition | null {
    const stmt = this.db.prepare('SELECT * FROM triggers WHERE id = ?');
    const r: any = stmt.get(id);
    if (!r) return null;

    return {
      id: r.id,
      workflow_id: r.workflow_id,
      name: r.name,
      description: r.description,
      enabled: r.enabled === 1,
      trigger_type: r.trigger_type,
      condition_tree: r.condition_tree_json ? JSON.parse(r.condition_tree_json) : undefined,
      schedule_config: r.schedule_config_json ? JSON.parse(r.schedule_config_json) : undefined,
      cooldown_seconds: Number(r.cooldown_seconds || 0),
      debounce_ms: Number(r.debounce_ms || 0),
      max_concurrent_runs: Number(r.max_concurrent_runs || 1),
      last_triggered_at: r.last_triggered_at,
      last_evaluated_at: r.last_evaluated_at,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  public deleteTrigger(id: string): boolean {
    const stmt = this.db.prepare('DELETE FROM triggers WHERE id = ?');
    const info: any = stmt.run(id);
    return info.changes > 0;
  }

  // --- Executions History ---

  public saveExecution(record: WorkflowExecutionRecord): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO workflow_executions (
        id, workflow_id, execution_status, total_duration_ms,
        completed_steps, total_steps, error_json, results_json, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      record.id,
      record.workflow_id,
      record.execution_status,
      record.total_duration_ms,
      record.completed_steps,
      record.total_steps,
      record.error ? JSON.stringify(record.error) : null,
      record.results ? JSON.stringify(record.results) : null,
      record.executed_at || new Date().toISOString()
    );
  }

  public getExecutionsByWorkflow(workflowId: string): WorkflowExecutionRecord[] {
    const stmt = this.db.prepare(
      'SELECT * FROM workflow_executions WHERE workflow_id = ? ORDER BY executed_at ASC'
    );
    const rows: any[] = stmt.all(workflowId);

    return rows.map((r) => ({
      id: r.id,
      workflow_id: r.workflow_id,
      execution_status: r.execution_status,
      total_duration_ms: Number(r.total_duration_ms),
      completed_steps: Number(r.completed_steps),
      total_steps: Number(r.total_steps),
      error: r.error_json ? JSON.parse(r.error_json) : undefined,
      results: r.results_json ? JSON.parse(r.results_json) : undefined,
      executed_at: r.executed_at,
    }));
  }

  public getExecutions(limit: number = 50): WorkflowExecutionRecord[] {
    const stmt = this.db.prepare('SELECT * FROM workflow_executions ORDER BY executed_at DESC LIMIT ?');
    const rows: any[] = stmt.all(limit);

    return rows.map((r) => ({
      id: r.id,
      workflow_id: r.workflow_id,
      execution_status: r.execution_status,
      total_duration_ms: Number(r.total_duration_ms),
      completed_steps: Number(r.completed_steps),
      total_steps: Number(r.total_steps),
      error: r.error_json ? JSON.parse(r.error_json) : undefined,
      results: r.results_json ? JSON.parse(r.results_json) : undefined,
      executed_at: r.executed_at,
    }));
  }

  public getExecutionMetrics(): {
    total: number;
    completed: number;
    failed: number;
    totalDurationMs: number;
    trackedSavedMinutes: number;
    byDay: Record<string, { total: number; completed: number; failed: number; savedMinutes: number }>;
  } {
    const stmt = this.db.prepare(`
      SELECT execution_status, total_duration_ms, results_json, executed_at
      FROM workflow_executions
      ORDER BY executed_at ASC
    `);
    const rows: any[] = stmt.all();
    const byDay: Record<string, { total: number; completed: number; failed: number; savedMinutes: number }> = {};
    let completed = 0;
    let failed = 0;
    let totalDurationMs = 0;
    let trackedSavedMinutes = 0;

    for (const row of rows) {
      const status = String(row.execution_status || '').toLowerCase();
      const day = String(row.executed_at || '').slice(0, 10);
      if (!byDay[day]) byDay[day] = { total: 0, completed: 0, failed: 0, savedMinutes: 0 };
      byDay[day].total += 1;
      if (status === 'success' || status === 'completed') {
        completed += 1;
        byDay[day].completed += 1;
      } else {
        failed += 1;
        byDay[day].failed += 1;
      }
      totalDurationMs += Number(row.total_duration_ms || 0);
      const savedMinutes = extractSavedMinutes(row.results_json);
      trackedSavedMinutes += savedMinutes;
      byDay[day].savedMinutes += savedMinutes;
    }

    return { total: rows.length, completed, failed, totalDurationMs, trackedSavedMinutes, byDay };
  }

  public removeDemoSeedData(): void {
    this.db.prepare("DELETE FROM semantic_events WHERE id IN ('evt-001', 'evt-002', 'evt-003', 'evt-004', 'evt-005')").run();
    this.db.prepare("DELETE FROM audit_logs WHERE id IN ('audit-001', 'audit-002', 'audit-003', 'audit-004')").run();
    this.db.prepare("DELETE FROM workflows WHERE id IN ('wf-sales-sync', 'wf-invoice-aggr', 'wf-expense-scanner', 'wf-browser-lead-gen')").run();
  }

  // --- Settings & State ---

  public getSetting<T>(key: string, defaultValue: T): T {
    const stmt = this.db.prepare('SELECT value_json FROM app_settings WHERE key = ?');
    const r: any = stmt.get(key);
    if (!r) return defaultValue;
    try {
      return JSON.parse(r.value_json);
    } catch {
      return defaultValue;
    }
  }

  public setSetting<T>(key: string, value: T): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO app_settings (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `);
    stmt.run(key, JSON.stringify(value), now);
  }

  public close(): void {
    this.db.close();
  }
}

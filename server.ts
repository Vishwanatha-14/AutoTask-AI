import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { WebSocketServer } from 'ws';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import {
  WorkflowRunner,
  WorkflowExecutionSummary,
  WorkflowDefinition,
  ExecutionControlState,
  ExecutionErrorCategory,
  Sanitizer,
  TriggerEngine,
  TriggerStore,
  TriggerDefinition,
  TriggerErrorCategory,
  SecurityPolicyEngine,
  PathValidator,
  PrivacyFilter,
  AIPromptBoundary,
  ActionRegistry,
  ActionRiskLevel,
  ObservationEngineManager,
  WindowsDesktopObserver,
  SimulationObserver,
  IObservationProvider,
  minePatterns,
  mineGeneralizedPatterns,
  patternToCandidate,
  generalizedToCandidate,
  structuralSignatureOf,
  computeLearningUpdate,
  shouldSuppressCandidate,
  summarizeExecutions,
  isFailureSuppressed,
  rankScore,
  MinedCandidate,
} from './src/engine';
import {
  WorkflowPlanError,
  parsePlannerResponse,
  planOfflineInstruction,
  validatePlan,
  PlannedStep,
} from './src/engine/planner/workflowPlanner';
import { SQLiteStorage } from './src/db/sqliteStorage';
import { localAuth, LocalAuthManager, SESSION_TTL_MS } from './src/server/localAuth';
import { securityHeaders, isLoopbackBindAddress } from './src/server/httpHardening';
import { newAuditId } from './src/server/auditIds';
import { newWorkflowId } from './src/server/workflowIds';
import {
  OBSERVATION_ENABLED_KEY,
  isObservationEnabled,
  setObservationEnabled,
  applyObservationPreference,
} from './src/server/observationPrefs';
import { broadcastWebSocketEvent } from './src/server/webSocketBroadcast';

dotenv.config();

const app = express();
app.use(express.json({ limit: '10mb' }));
const PORT = Number(process.env.PORT || 3000);
// Desktop security model: the API must remain bound to loopback.
// See BIND_HOST guard before listen() and .env.example documentation.
const BIND_HOST = process.env.BIND_HOST || '127.0.0.1';

app.use(securityHeaders);

// Bound mutating API requests to reduce local-service abuse and accidental loops.
const mutationBuckets = new Map<string, { count: number; resetAt: number }>();
const MUTATION_WINDOW_MS = 60_000;
const MUTATION_LIMIT = 120;
app.use('/api/agent', (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return next();
  }
  const key = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = mutationBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    mutationBuckets.set(key, { count: 1, resetAt: now + MUTATION_WINDOW_MS });
    return next();
  }
  if (bucket.count >= MUTATION_LIMIT) {
    res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000));
    return res.status(429).json({ detail: 'Too many mutation requests. Please wait before retrying.' });
  }
  bucket.count += 1;
  return next();
});

// Origin/Host validation for every route (localhost desktop service;
// malicious websites are rejected here, native clients omit Origin).
app.use(localAuth.originHostGuard);

// Gemini API key ownership (backend only — never exposed to the frontend).
// Precedence: GEMINI_API_KEY environment variable, then the per-user stored
// key under AUTOTASK_DATA_DIR. The stored file holds the raw key with
// owner-only permissions; only masked representations ever leave the backend.
function geminiKeyPath(): string {
  const dir = process.env.AUTOTASK_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dir, '.gemini_key');
}

function readStoredGeminiKey(): string | null {
  try {
    const raw = fs.readFileSync(geminiKeyPath(), 'utf8').trim();
    return raw.length >= 8 ? raw : null;
  } catch {
    return null;
  }
}

function getGeminiKeySource(): 'environment' | 'stored' | null {
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length >= 8) {
    return 'environment';
  }
  return readStoredGeminiKey() ? 'stored' : null;
}

function maskGeminiKey(key: string | null): string | null {
  if (!key) {
    return null;
  }
  return `••••••••${key.slice(-4)}`;
}

// Lazy initialize Gemini API client
let genAIClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const key =
    (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) || readStoredGeminiKey();
  if (!genAIClient && key) {
    genAIClient = new GoogleGenAI({ apiKey: key });
  }
  return genAIClient;
}

function resetGeminiClient(): void {
  genAIClient = null;
}

// Interfaces
interface AgentStatus {
  state: string; // 'idle' | 'observing' | 'executing' | 'paused'
  emergency_stop: boolean;
  pause_learning: boolean;
  active_workflow_id: string | null;
  events_captured_count: number;
  detected_workflows_count: number;
  approved_workflows_count: number;
  executions_completed_count: number;
  executions_failed_count: number;
}

interface WorkflowStep {
  id: string;
  workflow_id: string;
  step_order: number;
  action_name: string;
  target_element: string;
  parameters: Record<string, any>;
  expected_result?: string;
  verification_type?: string;
  timeout_sec: number;
}

interface Workflow {
  id: string;
  name: string;
  intent: string;
  frequency: number;
  success_rate: number;
  confidence_score: number;
  risk_level: 'low' | 'medium' | 'high';
  approval_status: 'pending' | 'approved' | 'rejected' | 'ignored';
  trigger_type: string;
  trigger_config: Record<string, any>;
  created_at?: string;
  steps: WorkflowStep[];
  /** Workflow inputs for ${workflow.inputs.*} variables (persisted). */
  inputs?: Record<string, any>;
}

interface SemanticEvent {
  id: string;
  event_id: string;
  timestamp: string;
  application: string;
  window_title: string;
  action_type: string;
  element_name: string;
  element_type: string;
  context: Record<string, any>;
  sensitivity: string;
}

interface AuditLog {
  id: string;
  timestamp: string;
  event_type: string;
  actor: string;
  details: string;
  severity: 'info' | 'warning' | 'critical';
}

// Durable SQLite Storage Instance
const storage = new SQLiteStorage(process.env.AUTOTASK_DB_PATH);

// Security-gate audit sink: records ORIGIN_HOST_REJECTED / AUTH_REJECTED
// with metadata only (never tokens, cookies, or header values). A short
// per-key quiet window prevents audit-log flooding from repeated probes.
const auditThrottle = new Map<string, number>();
localAuth.setAuditSink(({ event, path, method, reason }) => {
  try {
    const key = `${event}|${method}|${path}`;
    const now = Date.now();
    if (now - (auditThrottle.get(key) || 0) < 10000) {
      return;
    }
    auditThrottle.set(key, now);
    storage.saveAuditLog({
      id: newAuditId(),
      timestamp: new Date(now).toISOString().replace('T', ' ').slice(0, 19),
      event_type: event,
      actor: 'SECURITY_GATE',
      details: `${event}: ${method || '?'} ${path || '?'} (${reason || 'denied'})`,
      severity: 'warning',
    });
  } catch {
    // Audit must never break request handling.
  }
});

// In-Memory Runtime Operational State
const agentState = {
  state: 'idle',
  emergency_stop: false,
  pause_learning: false,
  active_workflow_id: null as string | null,
};

// Seed initial database state if empty
const defaultWorkflows: Workflow[] = [
  {
    id: 'wf-sales-sync',
    name: 'Sales Data Sync to CRM',
    intent: 'Extract new records from CSV export folder and push into CRM Leads table',
    frequency: 34,
    success_rate: 0.99,
    confidence_score: 0.96,
    risk_level: 'low',
    approval_status: 'approved',
    trigger_type: 'file_creation',
    trigger_config: { path: 'C:/Downloads/leads_*.csv' },
    created_at: new Date(Date.now() - 86400000 * 3).toISOString(),
    steps: [
      {
        id: 'step-1',
        workflow_id: 'wf-sales-sync',
        step_order: 1,
        action_name: 'open_application',
        target_element: 'Salesforce CRM / Chrome',
        parameters: { url: 'https://salesforce.internal/leads' },
        expected_result: 'Leads page loaded with 200 OK',
        verification_type: 'dom_element_presence',
        timeout_sec: 15,
      },
      {
        id: 'step-2',
        workflow_id: 'wf-sales-sync',
        step_order: 2,
        action_name: 'click_button',
        target_element: 'Import CSV Button',
        parameters: { selector: '#btn-import-csv' },
        expected_result: 'File upload modal visible',
        verification_type: 'modal_visibility',
        timeout_sec: 10,
      },
      {
        id: 'step-3',
        workflow_id: 'wf-sales-sync',
        step_order: 3,
        action_name: 'file_upload',
        target_element: 'Upload Zone',
        parameters: { path: 'latest_leads.csv' },
        expected_result: 'File processed, 45 rows validated',
        verification_type: 'status_text_match',
        timeout_sec: 30,
      },
      {
        id: 'step-4',
        workflow_id: 'wf-sales-sync',
        step_order: 4,
        action_name: 'submit_and_verify',
        target_element: 'Confirm Ingestion',
        parameters: { dry_run: false },
        expected_result: 'Batch completed successfully',
        verification_type: 'toast_notification',
        timeout_sec: 20,
      },
    ],
  },
  {
    id: 'wf-invoice-aggr',
    name: 'Weekly Invoice Aggregation',
    intent: 'Aggregate PDF invoices from Outlook into Financial Accounting Spreadsheet',
    frequency: 18,
    success_rate: 0.95,
    confidence_score: 0.88,
    risk_level: 'medium',
    approval_status: 'pending',
    trigger_type: 'schedule',
    trigger_config: { cron: '0 9 * * 1' },
    created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
    steps: [
      {
        id: 'step-inv-1',
        workflow_id: 'wf-invoice-aggr',
        step_order: 1,
        action_name: 'scan_inbox_attachments',
        target_element: 'Microsoft Outlook - Invoices Folder',
        parameters: { filter: 'has:attachment invoice' },
        expected_result: 'Found 12 unread invoice items',
        verification_type: 'item_count_gt_zero',
        timeout_sec: 20,
      },
      {
        id: 'step-inv-2',
        workflow_id: 'wf-invoice-aggr',
        step_order: 2,
        action_name: 'extract_table_data',
        target_element: 'PDF OCR Engine',
        parameters: { fields: ['Vendor', 'Amount', 'Date', 'TaxID'] },
        expected_result: 'Extracted 12 structured JSON records',
        verification_type: 'schema_validation',
        timeout_sec: 45,
      },
      {
        id: 'step-inv-3',
        workflow_id: 'wf-invoice-aggr',
        step_order: 3,
        action_name: 'append_spreadsheet_row',
        target_element: 'Excel / Accounting Workbook.xlsx',
        parameters: { sheet: 'Q3 Invoices' },
        expected_result: 'Rows appended without formula overwrites',
        verification_type: 'file_hash_changed',
        timeout_sec: 15,
      },
    ],
  },
  {
    id: 'wf-expense-scanner',
    name: 'Expense Receipt Categorization',
    intent: 'Scan downloaded receipts, classify tax deductibles, and draft expense report',
    frequency: 12,
    success_rate: 0.92,
    confidence_score: 0.82,
    risk_level: 'low',
    approval_status: 'approved',
    trigger_type: 'manual',
    trigger_config: {},
    created_at: new Date(Date.now() - 86400000 * 5).toISOString(),
    steps: [
      {
        id: 'step-exp-1',
        workflow_id: 'wf-expense-scanner',
        step_order: 1,
        action_name: 'read_receipt_directory',
        target_element: 'Local Directory /Receipts',
        parameters: { extensions: ['.png', '.jpg', '.pdf'] },
        expected_result: 'Scanned 8 files',
        verification_type: 'directory_listing',
        timeout_sec: 10,
      },
      {
        id: 'step-exp-2',
        workflow_id: 'wf-expense-scanner',
        step_order: 2,
        action_name: 'categorize_items_gemini',
        target_element: 'Gemini AI Vision & Categorizer',
        parameters: { categories: ['Travel', 'Meals', 'Office Supplies', 'Software'] },
        expected_result: 'All items classified with high confidence',
        verification_type: 'classification_complete',
        timeout_sec: 30,
      },
    ],
  },
  {
    id: 'wf-browser-lead-gen',
    name: 'LinkedIn Talent Pipeline Sync',
    intent: 'Sync prospect profiles from search results into internal recruiting dashboard',
    frequency: 8,
    success_rate: 0.85,
    confidence_score: 0.72,
    risk_level: 'high',
    approval_status: 'pending',
    trigger_type: 'manual',
    trigger_config: {},
    created_at: new Date(Date.now() - 86400000).toISOString(),
    steps: [
      {
        id: 'step-lg-1',
        workflow_id: 'wf-browser-lead-gen',
        step_order: 1,
        action_name: 'capture_active_page_profiles',
        target_element: 'Chrome Browser / Talent Hub',
        parameters: { page_count: 3 },
        expected_result: 'Captured 25 profile records',
        verification_type: 'record_count',
        timeout_sec: 25,
      },
      {
        id: 'step-lg-2',
        workflow_id: 'wf-browser-lead-gen',
        step_order: 2,
        action_name: 'sanitize_and_store',
        target_element: 'Internal ATS Database',
        parameters: { deduplicate: true },
        expected_result: '18 new candidates saved',
        verification_type: 'db_insert_count',
        timeout_sec: 15,
      },
    ],
  },
];

if (process.env.AUTOTASK_SEED_DEMO === 'true' && storage.getWorkflowCount() === 0) {
  for (const wf of defaultWorkflows) {
    storage.saveWorkflow(wf);
  }
}

if (process.env.AUTOTASK_SEED_DEMO === 'true' && storage.getAuditLogs().length === 0) {
  const initialLogs: AuditLog[] = [
    {
      id: 'audit-001',
      timestamp: new Date(Date.now() - 3600000 * 4).toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'AGENT_INITIALIZED',
      actor: 'SYSTEM',
      details: 'AutoTask AI Desktop Automation Core initialized in local sandboxed environment.',
      severity: 'info',
    },
    {
      id: 'audit-002',
      timestamp: new Date(Date.now() - 3600000 * 3).toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_MINED',
      actor: 'PATTERN_MINER',
      details: "Discovered pattern 'Weekly Sales Report Export' with 94% confidence score.",
      severity: 'info',
    },
    {
      id: 'audit-003',
      timestamp: new Date(Date.now() - 3600000 * 2).toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'GUARDRAIL_CHECK_PASSED',
      actor: 'GUARDRAILS',
      details: 'Verification successful: Low risk automation verified without privilege escalation.',
      severity: 'info',
    },
    {
      id: 'audit-004',
      timestamp: new Date(Date.now() - 3600000 * 1).toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_APPROVED',
      actor: 'USER_OPERATOR',
      details: "User approved automation workflow 'Weekly Sales Report Export' for scheduled execution.",
      severity: 'info',
    },
  ];
  for (const log of initialLogs) {
    storage.saveAuditLog(log);
  }
}

if (process.env.AUTOTASK_SEED_DEMO === 'true' && storage.getSemanticEventCount() === 0) {
  const initialEvents: SemanticEvent[] = [
    {
      id: 'evt-001',
      event_id: 'evt-001',
      timestamp: new Date(Date.now() - 150000).toISOString(),
      application: 'EXCEL.EXE',
      window_title: 'Q3_Operations_Financials.xlsx',
      action_type: 'edit_cell',
      element_name: 'Cell [D14]',
      element_type: 'spreadsheet_cell',
      context: { formula: '=SUM(D2:D13)', previous_value: '14,200', entered_value: '15,850' },
      sensitivity: 'normal',
    },
    {
      id: 'evt-002',
      event_id: 'evt-002',
      timestamp: new Date(Date.now() - 120000).toISOString(),
      application: 'chrome.exe',
      window_title: 'Salesforce Enterprise CRM - Leads',
      action_type: 'click_button',
      element_name: 'Export CSV Button',
      element_type: 'button',
      context: { button_id: 'btn-export-records', filter: 'active_leads' },
      sensitivity: 'normal',
    },
    {
      id: 'evt-003',
      event_id: 'evt-003',
      timestamp: new Date(Date.now() - 90000).toISOString(),
      application: 'OUTLOOK.EXE',
      window_title: 'Invoice_Vendor_Q3_Statement.pdf - Mail',
      action_type: 'download_attachment',
      element_name: 'Attachment: Statement_8920.pdf',
      element_type: 'attachment_icon',
      context: { file_size: '245KB', destination: 'C:/Downloads/' },
      sensitivity: 'normal',
    },
    {
      id: 'evt-004',
      event_id: 'evt-004',
      timestamp: new Date(Date.now() - 60000).toISOString(),
      application: 'chrome.exe',
      window_title: 'Internal Billing Portal - New Ingestion',
      action_type: 'fill_input',
      element_name: 'Invoice Reference Number',
      element_type: 'input_text',
      context: { entered_value: 'INV-2026-99218' },
      sensitivity: 'normal',
    },
    {
      id: 'evt-005',
      event_id: 'evt-005',
      timestamp: new Date(Date.now() - 30000).toISOString(),
      application: 'Slack.exe',
      window_title: '#finance-sync | Slack',
      action_type: 'send_message',
      element_name: 'Message Input Field',
      element_type: 'rich_text_input',
      context: { entered_value: 'Weekly reconciliation complete.' },
      sensitivity: 'normal',
    },
  ];
  for (const evt of initialEvents) {
    storage.saveSemanticEvent(evt);
  }
}

storage.removeDemoSeedData();

const sampleApplications = [
  { app: 'EXCEL.EXE', title: 'Q3_Operations_Financials.xlsx - Microsoft Excel', actions: ['edit_cell', 'apply_formula', 'save_workbook'] },
  { app: 'chrome.exe', title: 'Salesforce Enterprise CRM - Leads Dashboard', actions: ['click_button', 'fill_input', 'export_csv'] },
  { app: 'OUTLOOK.EXE', title: 'Inbox - Enterprise Mail Client', actions: ['read_message', 'download_attachment', 'move_folder'] },
  { app: 'Slack.exe', title: '#operations-daily-updates | Slack', actions: ['send_message', 'react_emoji', 'copy_link'] },
  { app: 'Notepad.exe', title: 'meeting_notes_action_items.txt - Notepad', actions: ['type_text', 'save_file'] },
];

const defaultPrivacySettings = {
  ignored_apps: ['1Password.exe', 'KeePass.exe', 'Bitwarden.exe', 'banking-portal.internal', 'Signal.exe'],
  redact_sensitive_inputs: true,
  threshold_suggest: 0.75,
  threshold_approval_needed: 0.85,
  threshold_auto_execute: 0.95,
};

let privacySettings = storage.getSetting('privacy_settings', defaultPrivacySettings);

function getAgentStatus(): AgentStatus {
  const executionMetrics = storage.getExecutionMetrics();
  return {
    state: agentState.state,
    emergency_stop: agentState.emergency_stop,
    pause_learning: agentState.pause_learning,
    active_workflow_id: agentState.active_workflow_id,
    events_captured_count: storage.getSemanticEventCount(),
    detected_workflows_count: storage.getWorkflowCount(),
    approved_workflows_count: storage.getWorkflowCount('approved'),
    executions_completed_count: executionMetrics.completed,
    executions_failed_count: executionMetrics.failed,
  };
}

function getOperationalMetrics() {
  const executionMetrics = storage.getExecutionMetrics();
  const executionsByDay = Object.entries(executionMetrics.byDay).map(([date, values]) => ({
    date,
    automations: values.total,
    completed: values.completed,
    failed: values.failed,
    saved_hours: values.savedMinutes / 60,
  }));

  return {
    automations_run: executionMetrics.total,
    tasks_completed: executionMetrics.completed,
    errors_caught: executionMetrics.failed,
    success_rate: executionMetrics.total === 0 ? null : (executionMetrics.completed / executionMetrics.total) * 100,
    hours_saved: executionMetrics.trackedSavedMinutes > 0 ? executionMetrics.trackedSavedMinutes / 60 : null,
    hours_saved_tracked: executionMetrics.trackedSavedMinutes > 0,
    events_captured: storage.getSemanticEventCount(),
    workflows_detected: storage.getWorkflowCount(),
    approved_workflows: storage.getWorkflowCount('approved'),
    executions_by_day: executionsByDay,
  };
}

// Create HTTP Server & WebSocket Server
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/agent' });

function broadcast(type: string, data: any) {
  broadcastWebSocketEvent(wss.clients, type, data);
}

wss.on('connection', (ws, req) => {
  if (!localAuth.verifyWebSocketConnection(req)) {
    ws.close(4001, 'Unauthorized local access');
    return;
  }

  // Send initial handshake with authoritative status
  ws.send(JSON.stringify({
    type: 'CONNECTION_ESTABLISHED',
    data: { message: 'AutoTask AI Telemetry Stream Connected', status: getAgentStatus() },
  }));

  ws.on('message', (msgData) => {
    try {
      const parsed = JSON.parse(msgData.toString());
      if (parsed.type === 'PING') {
        ws.send(JSON.stringify({ type: 'PONG', data: { timestamp: Date.now() } }));
      }
    } catch {
      // ignore
    }
  });
});

// Core Control & Security Engines
const controlState: ExecutionControlState = {
  isEmergencyStop: () => agentState.emergency_stop,
  isPaused: () => agentState.pause_learning,
};

const securityPolicyEngine = new SecurityPolicyEngine();
const executionMode: 'native' | 'simulation' =
  (process.env.EXECUTION_MODE as any) || (process.platform === 'win32' ? 'native' : 'simulation');
const workflowRunner = new WorkflowRunner(executionMode);

// Initialize Unified Observation Engine (Windows Desktop Production vs Scripted Simulation)
const observationManager = ObservationEngineManager.getInstance({
  mode: (process.env.OBSERVATION_MODE as any) || (process.platform === 'win32' ? 'production' : 'simulation'),
  pollingIntervalMs: 1500,
  ignoredApps: privacySettings.ignored_apps,
});

const activeObserver = observationManager.getProvider();

// Helper to handle incoming raw or observed semantic events through the strict pipeline:
// Windows observation -> Privacy filter -> Semantic normalization -> Context extraction -> Trigger engine -> Persistence -> WebSocket telemetry
function handleObservedSemanticEvent(event: SemanticEvent) {
  if (agentState.state !== 'observing' || agentState.emergency_stop || agentState.pause_learning) {
    return;
  }

  // 1. Privacy filter & sanitization pass before persistence
  const sanitized = PrivacyFilter.sanitize(event) as SemanticEvent;

  // 2. Persist to local SQLite
  storage.saveSemanticEvent(sanitized);

  // 3. Broadcast real-time telemetry over WebSocket
  broadcast('NEW_SEMANTIC_EVENT', sanitized);

  // 4. Autonomous Trigger Engine Dispatch (Phase 8)
  if (typeof triggerEngine !== 'undefined') {
    triggerEngine
      .handleEvent(sanitized, {
        active_application: sanitized.application,
        active_window_title: sanitized.window_title,
      })
      .catch((err) => {
        console.error('[TriggerEngine] Event handling error:', err);
      });
  }
}

// Autonomous Trigger Engine (Phase 8)
const triggerStore = new TriggerStore();

// Seed or load triggers from SQLite
const initialTriggers: TriggerDefinition[] = [
  {
    id: 'tr-sales-sync',
    workflow_id: 'wf-sales-sync',
    name: 'New Leads File Detected',
    description: 'Triggers when a new leads CSV file is downloaded or modified in Downloads folder.',
    enabled: true,
    trigger_type: 'event',
    condition_tree: {
      type: 'file_changed',
      path: 'C:/Downloads/leads_*.csv',
    },
    cooldown_seconds: 60,
    debounce_ms: 300,
    max_concurrent_runs: 1,
  },
  {
    id: 'tr-invoice-cron',
    workflow_id: 'wf-invoice-aggr',
    name: 'Monday Morning Invoice Aggregation',
    description: 'Scheduled weekly trigger to batch process supplier invoice attachments.',
    enabled: true,
    trigger_type: 'schedule',
    schedule_config: {
      type: 'weekly',
      days: ['MONDAY'],
      time: '09:00',
    },
    cooldown_seconds: 120,
  },
  {
    id: 'tr-daily-crm-sync',
    workflow_id: 'wf-sales-sync',
    name: 'Daily Evening CRM Sync',
    description: 'End-of-day reconciliation trigger at 18:00.',
    enabled: false,
    trigger_type: 'schedule',
    schedule_config: {
      type: 'daily',
      time: '18:00',
    },
  },
];

const persistedTriggers = storage.getTriggers();
if (persistedTriggers.length === 0) {
  for (const tr of initialTriggers) {
    storage.saveTrigger(tr);
    try {
      triggerStore.addTrigger(tr);
    } catch (err) {
      console.error('Failed to seed trigger:', err);
    }
  }
} else {
  for (const tr of persistedTriggers) {
    try {
      triggerStore.addTrigger(tr);
    } catch (err) {
      console.error('Failed to load trigger from database:', err);
    }
  }
}

/**
 * Learning feedback: recompute a workflow's success_rate / confidence_score /
 * frequency from its stored execution history after every completed
 * execution (manual or trigger-dispatched). Never throws into callers.
 */
function applyExecutionFeedback(workflowId: string): void {
  try {
    const wf = storage.getWorkflowById(workflowId);
    if (!wf) {
      return;
    }
    const executions = storage.getExecutionsByWorkflow(workflowId);
    const total = executions.length;
    if (total === 0) {
      return;
    }
    const success = executions.filter((e) => e.execution_status === 'success').length;
    const minedBase = Number(
      (wf.trigger_config as any)?.mined_confidence ?? wf.confidence_score
    );
    const update = computeLearningUpdate(
      minedBase,
      { total, success },
      {
        success_rate: wf.success_rate,
        confidence_score: wf.confidence_score,
        frequency: wf.frequency,
      }
    );
    if (!update.changed) {
      return;
    }
    wf.success_rate = update.success_rate;
    wf.confidence_score = update.confidence_score;
    wf.frequency = update.frequency;
    storage.saveWorkflow(wf);
    // Unique id: audit ids are millisecond timestamps, and a trigger
    // dispatch writes DISPATCHED/FAILED rows within the same millisecond —
    // INSERT OR REPLACE would silently clobber this row on collision.
    storage.saveAuditLog({
      id: newAuditId('audit-learn'),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_LEARNING_UPDATED',
      actor: 'AUTOMATION_RUNNER',
      details: `Workflow '${wf.name}' learning state updated from ${total} execution(s): success_rate ${(update.success_rate * 100).toFixed(1)}%, confidence ${(update.confidence_score * 100).toFixed(0)}%.`,
      severity: 'info',
    });
  } catch (err) {
    console.error('[Learning] Feedback update failed:', err);
  }
}

const triggerEngine = new TriggerEngine({
  store: triggerStore,
  workflowRunner,
  workflowLookup: (id) => storage.getWorkflowById(id) as any,
  controlState,
  onExecutionComplete: (summary) => {
    // Trigger-dispatched executions bypass the manual execute route, so
    // their records must be persisted here — otherwise feedback (and the
    // audit trail) would only ever see manual runs.
    try {
      storage.saveExecution({
        id: summary.execution_id,
        workflow_id: summary.workflow_id,
        execution_status: summary.status,
        total_duration_ms: summary.total_duration_ms,
        completed_steps: summary.completed_steps,
        total_steps: summary.total_steps,
        error: (summary as any).error,
        results: summary.step_results,
        executed_at: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[Learning] Trigger execution record failed:', err);
    }
    applyExecutionFeedback(summary.workflow_id);
  },
  onTelemetry: (telemetry) => {
    broadcast('TRIGGER_EVENT', telemetry);
    if (
      telemetry.event_type === 'TRIGGER_DISPATCHED' ||
      telemetry.event_type === 'TRIGGER_BLOCKED_APPROVAL' ||
      telemetry.event_type === 'TRIGGER_BLOCKED_EMERGENCY_STOP' ||
      telemetry.event_type === 'TRIGGER_FAILED'
    ) {
      const logEntry: AuditLog = {
        id: newAuditId(),
        timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
        event_type: telemetry.event_type,
        actor: 'TRIGGER_ENGINE',
        details: `Trigger '${telemetry.trigger_name || telemetry.trigger_id}': ${telemetry.reason || ''}`,
        severity: telemetry.event_type === 'TRIGGER_FAILED' ? 'warning' : 'info',
      };
      storage.saveAuditLog(logEntry);
    }
  },
  enablePeriodicTick: true,
  tickIntervalMs: 2000,
});

// REST API Routes

// 1. Health check (public unauthenticated endpoint)
// `instance` identifies the backend process that answered, so launchers
// can distinguish their own backend from foreign port occupants.
app.get(['/health', '/api/health'], (req, res) => {
  res.json({
    status: 'ok',
    app: 'AutoTask AI',
    version: '1.1.0',
    instance: process.env.AUTOTASK_INSTANCE_ID || null,
  });
});

// 2. Local Session Handshake
app.get('/api/auth/session', (req, res) => {
  const isLoop = localAuth.isLoopback(req);
  if (!isLoop) {
    return res.status(403).json({ detail: 'Local session issuance requires a loopback connection.' });
  }
  const sessionToken = localAuth.generateSessionToken();
  res.cookie('autotask_session', sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: false,
    maxAge: SESSION_TTL_MS,
  });
  res.json({
    status: 'ok',
    session_token: sessionToken,
    is_loopback: isLoop,
  });
});

// Apply Local Authentication Gatekeeper to all /api/agent routes
app.use('/api/agent', localAuth.authMiddleware);

// 3. Agent Status & Controls
app.get('/api/agent/status', (req, res) => {
  res.json(getAgentStatus());
});

app.get('/api/agent/metrics', (req, res) => {
  res.json(getOperationalMetrics());
});

app.post(['/api/agent/start', '/api/agent/observation/start'], async (req, res) => {
  if (agentState.emergency_stop) {
    return res.status(400).json({
      detail: 'Cannot start agent while Emergency Stop is engaged. Reset emergency stop first.',
    });
  }
  agentState.state = 'observing';
  agentState.pause_learning = false;
  // Persist user intent: observation resumes automatically on next startup.
  setObservationEnabled(
    (key, value) => storage.setSetting(key, value),
    true
  );

  try {
    // Start unified observation provider (Windows Desktop native or Simulation)
    await activeObserver.start(
      (event) => {
        handleObservedSemanticEvent(event);
      },
      (err) => {
        console.error('[ObservationEngine] Error during desktop observation:', err);
      }
    );
  } catch (err: any) {
    console.warn('[ObservationEngine] Observation startup note:', err.message);
  }

  const log: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'OBSERVATION_STARTED',
    actor: 'USER_OPERATOR',
    details: `User initiated active desktop observation [Mode: ${activeObserver.mode}, Engine: ${activeObserver.engineName}].`,
    severity: 'info',
  };
  storage.saveAuditLog(log);

  broadcast('AGENT_STATUS_CHANGED', { state: agentState.state, emergency_stop: false });
  res.json({
    status: 'ok',
    message: 'Agent observation started.',
    state: agentState.state,
    observer: activeObserver.getStatus(),
  });
});

app.post(['/api/agent/pause', '/api/agent/observation/pause'], async (req, res) => {
  agentState.state = 'paused';
  agentState.pause_learning = true;
  // Persist user intent: a paused observer stays paused across restarts.
  setObservationEnabled(
    (key, value) => storage.setSetting(key, value),
    false
  );

  try {
    await activeObserver.stop();
  } catch (err) {
    console.error('[ObservationEngine] Error stopping observer on pause:', err);
  }

  const log: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'OBSERVATION_PAUSED',
    actor: 'USER_OPERATOR',
    details: 'User paused agent observation and learning loop.',
    severity: 'info',
  };
  storage.saveAuditLog(log);

  broadcast('AGENT_STATUS_CHANGED', { state: agentState.state, pause_learning: true });
  res.json({
    status: 'ok',
    message: 'Agent paused.',
    state: agentState.state,
    observer: activeObserver.getStatus(),
  });
});

app.post(['/api/agent/stop', '/api/agent/emergency-stop'], async (req, res) => {
  agentState.state = 'idle';
  agentState.emergency_stop = true;
  agentState.active_workflow_id = null;
  // An explicit stop clears the persisted intent: the observer must not
  // silently resume after an emergency stop and restart.
  setObservationEnabled(
    (key, value) => storage.setSetting(key, value),
    false
  );

  try {
    await activeObserver.stop();
  } catch (err) {
    console.error('[ObservationEngine] Error stopping observer on emergency stop:', err);
  }

  const log: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'EMERGENCY_KILLSWITCH_TRIGGERED',
    actor: 'USER_OPERATOR',
    details: 'CRITICAL: Emergency killswitch engaged. All active executions and observation severed immediately.',
    severity: 'critical',
  };
  storage.saveAuditLog(log);

  broadcast('EMERGENCY_STOP_TRIGGERED', { state: 'idle', emergency_stop: true });
  res.json({
    status: 'ok',
    message: 'EMERGENCY STOP ENGAGED. All execution and observation terminated immediately.',
    state: 'idle',
    observer: activeObserver.getStatus(),
  });
});

app.post(['/api/agent/reset-emergency-stop', '/api/agent/emergency-stop/reset'], (req, res) => {
  agentState.emergency_stop = false;
  agentState.state = 'idle';

  const log: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'EMERGENCY_STOP_DISENGAGED',
    actor: 'USER_OPERATOR',
    details: 'Emergency stop disengaged. Guardrails verified and returned to idle baseline.',
    severity: 'warning',
  };
  storage.saveAuditLog(log);

  broadcast('AGENT_STATUS_CHANGED', { state: 'idle', emergency_stop: false });
  res.json({
    status: 'ok',
    message: 'Emergency stop disengaged. Agent returned to idle state.',
    observer: activeObserver.getStatus(),
  });
});

// 4. Workflows Management & Task Mining
app.get('/api/agent/workflows', (req, res) => {
  const { status } = req.query;
  const statusStr = typeof status === 'string' ? status : undefined;
  const list = storage.getWorkflows(statusStr);
  res.json(list);
});

app.get('/api/agent/workflows/:id', (req, res) => {
  const wf = storage.getWorkflowById(req.params.id);
  if (!wf) {
    return res.status(404).json({ detail: `Workflow ${req.params.id} not found` });
  }
  res.json(wf);
});

app.delete('/api/agent/workflows/:id', (req, res) => {
  const workflowId = req.params.id;
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(workflowId)) {
    return res.status(400).json({ detail: 'Invalid workflow ID.' });
  }
  if (agentState.active_workflow_id === workflowId) {
    return res.status(409).json({ detail: 'Unable to remove a workflow while it is executing.' });
  }
  if (!storage.getWorkflowById(workflowId)) {
    return res.status(404).json({ detail: 'Workflow not found.' });
  }

  try {
    const result = storage.deleteWorkflow(workflowId);
    for (const triggerId of result.triggerIds) {
      triggerStore.deleteTrigger(triggerId);
    }

    storage.saveAuditLog({
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_REMOVED',
      actor: 'USER_OPERATOR',
      details: `Workflow '${workflowId}' was permanently removed with ${result.triggerIds.length} dependent trigger(s).`,
      severity: 'info',
    });
    broadcast('WORKFLOW_REMOVED', { workflow_id: workflowId, trigger_ids: result.triggerIds });
    return res.json({ status: 'ok', workflow_id: workflowId, deleted_trigger_ids: result.triggerIds });
  } catch (error: any) {
    console.error('Failed to remove workflow:', error);
    return res.status(500).json({ detail: 'Unable to remove workflow. Please try again.' });
  }
});

function createWorkflowFromSteps(
  instruction: string,
  steps: PlannedStep[],
  name?: string,
  options?: { idPrefix?: string; id?: string; triggerType?: string; inputs?: Record<string, any> }
): Workflow {
  const workflowId = options?.id || newWorkflowId(options?.idPrefix || 'wf-authored');
  const normalizedSteps = validatePlan(steps).map((step, index) => ({
    id: `${workflowId}-${index + 1}`,
    workflow_id: workflowId,
    step_order: index + 1,
    action_name: String(step.action_name || '').trim(),
    target_element: String(step.target_element || step.action_name || 'Desktop target'),
    parameters: step.parameters && typeof step.parameters === 'object' ? step.parameters : {},
    expected_result: String(step.expected_result || 'Step completed successfully'),
    verification_type: String(step.verification_type || 'schema_validation'),
    timeout_sec: Number(step.timeout_sec || 15),
  }));

  return {
    id: workflowId,
    name: name || `User workflow: ${instruction.slice(0, 50)}`,
    intent: instruction,
    frequency: 1,
    success_rate: 1,
    confidence_score: 1,
    risk_level: 'low',
    approval_status: 'pending',
    trigger_type: options?.triggerType || 'user_authored',
    trigger_config: {},
    created_at: new Date().toISOString(),
    steps: normalizedSteps,
    inputs: options?.inputs || {},
  };
}

async function buildWorkflowFromInstruction(instruction: string): Promise<Workflow> {
  let plan: PlannedStep[];
  try {
    plan = planOfflineInstruction(instruction);
  } catch (offlineError) {
    if (!(offlineError instanceof WorkflowPlanError) || offlineError.code === 'UNSAFE_REQUEST') throw offlineError;
    const client = getGeminiClient();
    if (!client) {
      throw new WorkflowPlanError('AI_UNAVAILABLE', 'AI planning is temporarily unavailable. Check your Gemini configuration.');
    }
    const response = await client.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `Convert this desktop automation request into JSON only. Use only safe registered actions: ${ActionRegistry.listActionNames().join(', ')}. Never use shell commands, scripts, arbitrary executable paths, credential access, destructive filesystem actions, registry changes, security bypasses, or privilege escalation. Each step must contain action_name, target_element, parameters, verification_type, timeout_sec. Request:${AIPromptBoundary.wrapUntrustedContent(instruction)}`,
      config: { responseMimeType: 'application/json' },
    });
    plan = parsePlannerResponse(response.text || '');
  }

  const boundaryResult = AIPromptBoundary.validateGeneratedPlan({ steps: plan }, securityPolicyEngine);
  if (!boundaryResult.valid || !boundaryResult.sanitizedWorkflow) {
    throw new WorkflowPlanError('UNSAFE_REQUEST', boundaryResult.securityDecision.message);
  }

  const workflow = createWorkflowFromSteps(
    instruction,
    boundaryResult.sanitizedWorkflow.steps as PlannedStep[],
  );
  const workflowSecurity = securityPolicyEngine.evaluateWorkflowDefinition(workflow as any);
  if (!workflowSecurity.allowed) {
    throw new WorkflowPlanError('UNSAFE_REQUEST', workflowSecurity.message);
  }
  return workflow;
}

function respondToWorkflowPlanError(res: express.Response, err: any) {
  const code = err instanceof WorkflowPlanError ? err.code : 'MALFORMED_PLAN';
  const status = code === 'AI_UNAVAILABLE' ? 503 : code === 'UNSAFE_REQUEST' ? 403 : 400;
  return res.status(status).json({
    code,
    detail: err.message || 'Could not create a safe executable workflow.',
  });
}

function persistAuthoredWorkflow(workflow: Workflow): void {
  storage.saveWorkflow(workflow);
  storage.saveAuditLog({
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'WORKFLOW_AUTHORED',
    actor: 'USER_OPERATOR',
    details: `User authored workflow '${workflow.name}' and it is awaiting approval.`,
    severity: 'info',
  });
  broadcast('WORKFLOW_DETECTED', workflow);
}

app.post('/api/agent/workflows/preview', async (req, res) => {
  const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim() : '';
  if (!instruction || instruction.length > 1000) {
    return res.status(400).json({ detail: 'Enter an instruction between 1 and 1000 characters.' });
  }

  try {
    return res.json(await buildWorkflowFromInstruction(instruction));
  } catch (err: any) {
    return respondToWorkflowPlanError(res, err);
  }
});

app.post('/api/agent/workflows/:id/save', (req, res) => {
  const workflowId = req.params.id;
  if (!/^wf-authored-[A-Za-z0-9._:-]{1,200}$/.test(workflowId)) {
    return res.status(400).json({ detail: 'Invalid workflow ID.' });
  }
  if (storage.getWorkflowById(workflowId)) {
    return res.status(409).json({ detail: 'A workflow with this ID already exists. Generate a new preview before saving.' });
  }

  const draft = req.body?.workflow;
  const instruction = typeof draft?.intent === 'string' ? draft.intent.trim() : '';
  if (
    !draft ||
    draft.id !== workflowId ||
    draft.trigger_type !== 'user_authored' ||
    !instruction ||
    instruction.length > 1000
  ) {
    return res.status(400).json({ detail: 'The workflow draft is invalid or does not match the requested ID.' });
  }

  let workflow: Workflow;
  try {
    const plan = validatePlan(draft.steps);
    const boundaryResult = AIPromptBoundary.validateGeneratedPlan({ steps: plan }, securityPolicyEngine);
    if (!boundaryResult.valid || !boundaryResult.sanitizedWorkflow) {
      throw new WorkflowPlanError('UNSAFE_REQUEST', boundaryResult.securityDecision.message);
    }

    const name = typeof draft.name === 'string' ? draft.name.trim().slice(0, 100) : '';
    workflow = createWorkflowFromSteps(
      instruction,
      boundaryResult.sanitizedWorkflow.steps as PlannedStep[],
      name || undefined,
      { id: workflowId },
    );
    const workflowSecurity = securityPolicyEngine.evaluateWorkflowDefinition(workflow as any);
    if (!workflowSecurity.allowed) {
      throw new WorkflowPlanError('UNSAFE_REQUEST', workflowSecurity.message);
    }
  } catch (err: any) {
    return respondToWorkflowPlanError(res, err);
  }

  try {
    persistAuthoredWorkflow(workflow);
    return res.status(201).json(workflow);
  } catch (err: any) {
    console.error('Failed to save authored workflow:', err);
    return res.status(500).json({ detail: 'The validated workflow could not be saved.' });
  }
});

app.post('/api/agent/workflows/from-instruction', async (req, res) => {
  const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim() : '';
  if (!instruction || instruction.length > 1000) {
    return res.status(400).json({ detail: 'Enter an instruction between 1 and 1000 characters.' });
  }

  let workflow: Workflow;
  try {
    workflow = await buildWorkflowFromInstruction(instruction);
  } catch (err: any) {
    if (!(err instanceof WorkflowPlanError)) {
      console.error('Failed to create workflow from instruction:', err);
    }
    return respondToWorkflowPlanError(res, err);
  }

  try {
    persistAuthoredWorkflow(workflow);
    return res.status(201).json(workflow);
  } catch (err: any) {
    console.error('Failed to save workflow from instruction:', err);
    return res.status(500).json({ detail: 'The validated workflow could not be saved.' });
  }
});

app.post(['/api/agent/mine-workflows', '/api/agent/workflows/mine'], (req, res) => {
  // Deterministic observation-driven mining: repeated sequences found in
  // persisted semantic events become executable, registry-validated,
  // pending-approval candidates. No randomness anywhere in this path.
  const storedEvents = storage.getSemanticEvents(500);
  // Execution history feeds mining scores and ranking: signatures with
  // successful runs rank higher, failing ones rank lower, repeated
  // failures suppress rediscovery (learningFeedback consumers). Raw
  // record lists are kept for full statistics (streaks, recency).
  const executionHistory: Record<string, { total: number; success: number }> = {};
  const executionRecordsBySig: Record<
    string,
    Array<{ execution_status: string; executed_at?: string }>
  > = {};
  try {
    for (const wf of storage.getWorkflows()) {
      const sig = (wf.trigger_config as any)?.mined_signature;
      if (typeof sig !== 'string' || !sig) {
        continue;
      }
      const execs = storage.getExecutionsByWorkflow(wf.id);
      if (execs.length === 0) {
        continue;
      }
      const entry = executionHistory[sig] || { total: 0, success: 0 };
      entry.total += execs.length;
      entry.success += execs.filter((e) => e.execution_status === 'success').length;
      executionHistory[sig] = entry;
      const records = executionRecordsBySig[sig] || [];
      for (const e of execs) {
        records.push({ execution_status: e.execution_status, executed_at: e.executed_at });
      }
      executionRecordsBySig[sig] = records;
      // Generalized candidates score under structural signatures, so the
      // same history must be visible there too.
      const structSig = structuralSignatureOf(sig);
      if (structSig !== sig) {
        const structEntry = executionHistory[structSig] || { total: 0, success: 0 };
        structEntry.total += execs.length;
        structEntry.success += execs.filter((e) => e.execution_status === 'success').length;
        executionHistory[structSig] = structEntry;
        const structRecords = executionRecordsBySig[structSig] || [];
        for (const e of execs) {
          structRecords.push({ execution_status: e.execution_status, executed_at: e.executed_at });
        }
        executionRecordsBySig[structSig] = structRecords;
      }
    }
  } catch (err) {
    console.error('[Mining] Execution history aggregation failed:', err);
  }

  // Ranking helpers: statistics per signature, failure suppression, and
  // deterministic rank ordering. Ranking changes creation order only —
  // never approval, policy, or gates.
  const rankNowMs = Date.now();
  const statsFor = (signature: string) =>
    summarizeExecutions(executionRecordsBySig[signature] || []);
  const rankOf = (signature: string, confidence: number): number =>
    rankScore({ confidence, stats: statsFor(signature), nowMs: rankNowMs });
  const failureSuppressed = (signature: string): boolean =>
    isFailureSuppressed(statsFor(signature));

  const patterns = minePatterns(storedEvents as any, { executionHistory });
  patterns.sort((a, b) => rankOf(b.signature, b.confidence) - rankOf(a.signature, a.confidence));

  const knownSignatures = storage.getWorkflows().map((w) => ({
    signature: (w.trigger_config as any)?.mined_signature as string | undefined,
    approval_status: w.approval_status,
    rejected_at: (w.trigger_config as any)?.rejected_at as string | undefined,
  }));

  let created = 0;
  let suppressed = 0;
  let unmappable = 0;

  // Shared persistence path for exact and generalized candidates:
  // validate → policy gate → persist workflow → persist trigger → audit.
  // Approval always stays pending; mining never authorizes execution.
  const persistMinedCandidate = (
    signature: string,
    occurrences: number,
    confidence: number,
    frequency: number,
    candidate: Pick<
      MinedCandidate,
      'intent' | 'workflowName' | 'steps' | 'inputs' | 'suggestedTrigger' | 'triggerDerivation'
    >
  ): void => {
    if (candidate.steps.length === 0) {
      unmappable++;
      return;
    }

    let workflow: Workflow;
    try {
      workflow = createWorkflowFromSteps(candidate.intent, candidate.steps as any, candidate.workflowName, {
        idPrefix: 'wf-mined',
        triggerType: 'pattern_mined',
        inputs: candidate.inputs,
      });
    } catch (err: any) {
      // Registry/parameter validation failed: fail closed, never persist.
      unmappable++;
      return;
    }

    workflow.frequency = frequency;
    workflow.success_rate = 1;
    workflow.confidence_score = confidence;
    workflow.risk_level = workflow.steps.some(
      (s) =>
        ActionRegistry.get(s.action_name)?.riskLevel === ActionRiskLevel.MEDIUM ||
        ActionRegistry.get(s.action_name)?.riskLevel === ActionRiskLevel.HIGH ||
        ActionRegistry.get(s.action_name)?.riskLevel === ActionRiskLevel.CRITICAL
    )
      ? 'medium'
      : 'low';
    workflow.trigger_config = {
      mined_signature: signature,
      mined_confidence: confidence,
      mined_occurrences: occurrences,
      mined_rank_score: rankOf(signature, confidence),
    };

    const workflowSecurity = securityPolicyEngine.evaluateWorkflowDefinition(workflow as any);
    if (!workflowSecurity.allowed) {
      const blockLog: AuditLog = {
        id: newAuditId(),
        timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
        event_type: 'SECURITY_POLICY_BLOCKED',
        actor: 'PATTERN_MINER',
        details: `Mined candidate '${workflow.name}' rejected by security policy: ${workflowSecurity.message}`,
        severity: 'warning',
      };
      storage.saveAuditLog(blockLog);
      unmappable++;
      return;
    }

    storage.saveWorkflow(workflow);
    knownSignatures.push({
      signature,
      approval_status: workflow.approval_status,
      rejected_at: undefined,
    });

    // Derive and persist a trigger when the evidence supports one.
    // Manual candidates (no safe trigger) remain pending/manual.
    if (candidate.suggestedTrigger) {
      try {
        const triggerDef: TriggerDefinition = {
          id: `tr-mined-${Date.now()}-${created}`,
          workflow_id: workflow.id,
          name: `Learned: ${workflow.name}`.slice(0, 100),
          description: `Derived from ${occurrences} observed repetition(s) (${candidate.triggerDerivation}).`,
          enabled: true,
          cooldown_seconds: 300,
          ...candidate.suggestedTrigger,
        } as TriggerDefinition;
        const validation = TriggerStore.validateTrigger(triggerDef);
        if (validation.valid) {
          const createdTrigger = triggerStore.addTrigger(triggerDef);
          storage.saveTrigger(createdTrigger);
        }
      } catch (err) {
        console.error('[Mining] Trigger derivation failed safely:', err);
      }
    }

    const log: AuditLog = {
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_MINED',
      actor: 'PATTERN_MINER',
      details: `Task mining discovered '${workflow.name}' from ${occurrences} observed repetition(s) with ${(confidence * 100).toFixed(0)}% confidence; awaiting approval.`,
      severity: 'info',
    };
    storage.saveAuditLog(log);

    broadcast('WORKFLOW_DETECTED', workflow);
    created++;
  };

  for (const pattern of patterns) {
    const suppression = shouldSuppressCandidate(pattern.signature, knownSignatures);
    if (suppression.suppress) {
      suppressed++;
      continue;
    }
    if (failureSuppressed(pattern.signature)) {
      suppressed++;
      continue;
    }

    const candidate = patternToCandidate(pattern);
    persistMinedCandidate(
      pattern.signature,
      pattern.occurrences,
      pattern.confidence,
      pattern.frequency,
      candidate
    );
  }

  // Generalized pass: same action structures with safely-varying values
  // become parameterized candidates sharing the persistence path above.
  const generalized = mineGeneralizedPatterns(storedEvents as any, { executionHistory });
  generalized.sort((a, b) => rankOf(b.signature, b.confidence) - rankOf(a.signature, a.confidence));
  for (const gpattern of generalized) {
    const suppression = shouldSuppressCandidate(gpattern.signature, knownSignatures);
    if (suppression.suppress) {
      suppressed++;
      continue;
    }
    if (failureSuppressed(gpattern.signature)) {
      suppressed++;
      continue;
    }
    const candidate = generalizedToCandidate(gpattern);
    persistMinedCandidate(
      gpattern.signature,
      gpattern.occurrences,
      gpattern.confidence,
      gpattern.occurrences,
      candidate
    );
  }

  if (created === 0) {
    const emptyLog: AuditLog = {
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_MINED',
      actor: 'PATTERN_MINER',
      details: `Mining pass over ${storedEvents.length} stored event(s): no new executable candidates (created 0, suppressed ${suppressed}, unmappable ${unmappable}).`,
      severity: 'info',
    };
    storage.saveAuditLog(emptyLog);
  }

  res.json(storage.getWorkflows());
});

app.post('/api/agent/workflows/:id/approve', (req, res) => {
  const wf = storage.getWorkflowById(req.params.id);
  if (!wf) {
    return res.status(404).json({ detail: `Workflow ${req.params.id} not found` });
  }

  storage.updateWorkflowApproval(req.params.id, 'approved');

  const log: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'WORKFLOW_APPROVED',
    actor: 'USER_OPERATOR',
    details: `Workflow '${wf.name}' granted execution authorization.`,
    severity: 'info',
  };
  storage.saveAuditLog(log);

  broadcast('WORKFLOW_APPROVED', { workflow_id: wf.id, name: wf.name });
  res.json({ status: 'ok', message: `Workflow '${wf.name}' approved for automation.`, workflow_id: wf.id });
});

app.post('/api/agent/workflows/:id/reject', (req, res) => {
  const wf = storage.getWorkflowById(req.params.id);
  if (!wf) {
    return res.status(404).json({ detail: `Workflow ${req.params.id} not found` });
  }

  storage.updateWorkflowApproval(req.params.id, 'rejected');

  // Stamp the rejection time on the workflow so future mining runs can
  // suppress re-proposing recently rejected candidates.
  try {
    const rejected = storage.getWorkflowById(req.params.id);
    if (rejected) {
      rejected.trigger_config = {
        ...(rejected.trigger_config || {}),
        rejected_at: new Date().toISOString(),
      };
      storage.saveWorkflow(rejected);
    }
  } catch (err) {
    console.error('[Mining] Failed to stamp rejection time:', err);
  }

  const log: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'WORKFLOW_REJECTED',
    actor: 'USER_OPERATOR',
    details: `Workflow '${wf.name}' rejected by operator.`,
    severity: 'info',
  };
  storage.saveAuditLog(log);

  broadcast('WORKFLOW_REJECTED', { workflow_id: wf.id, name: wf.name });
  res.json({ status: 'ok', message: `Workflow '${wf.name}' rejected.`, workflow_id: wf.id });
});

app.post('/api/agent/workflows/:id/execute', async (req, res) => {
  if (agentState.emergency_stop) {
    return res.status(400).json({ detail: 'Cannot execute workflow while Emergency Stop is engaged.' });
  }

  const wf = storage.getWorkflowById(req.params.id);
  if (!wf) {
    return res.status(404).json({ detail: `Workflow ${req.params.id} not found` });
  }

  if (wf.approval_status !== 'approved') {
    return res.status(400).json({
      detail: `Execution blocked: Workflow '${wf.name}' is not approved (current status: '${wf.approval_status}'). Please approve the workflow first.`,
    });
  }

  // Security Policy Check
  const securityDecision = securityPolicyEngine.evaluateWorkflowDefinition(wf as any);
  if (!securityDecision.allowed) {
    const log: AuditLog = {
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'SECURITY_POLICY_BLOCKED',
      actor: 'SECURITY_GUARD',
      details: `Execution rejected: ${securityDecision.message} [${securityDecision.reason_code}]`,
      severity: 'warning',
    };
    storage.saveAuditLog(log);
    return res.status(403).json({
      detail: `Execution rejected by security policy: ${securityDecision.message}`,
      reason_code: securityDecision.reason_code,
    });
  }

  const prevState = agentState.state;
  agentState.state = 'executing';
  agentState.active_workflow_id = wf.id;

  broadcast('EXECUTION_STARTED', { workflow_id: wf.id, name: wf.name });

  const startLog: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'WORKFLOW_EXECUTION_STARTED',
    actor: 'AUTOMATION_RUNNER',
    details: `Started automation execution for '${wf.name}' with ${wf.steps.length} steps.`,
    severity: 'info',
  };
  storage.saveAuditLog(startLog);

  const executionStartedAt = Date.now();
  let summary: WorkflowExecutionSummary;
  try {
    summary = await workflowRunner.executeWorkflow(
      wf as any,
      controlState,
      {
        onStepStart: (order, action, target) => {
          broadcast('STEP_STARTED', { workflow_id: wf.id, step_order: order, action, target });
        },
        onStepComplete: (stepRes) => {
          broadcast('STEP_COMPLETED', {
            workflow_id: wf.id,
            step_id: stepRes.step_id,
            step_order: stepRes.step_order,
            action: stepRes.action,
            status: stepRes.status,
            attempts: stepRes.attempts,
            duration_ms: stepRes.duration_ms,
          });
        },
      }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    summary = {
      execution_id: `exec-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      workflow_id: wf.id,
      workflow_name: wf.name,
      status: 'failed',
      total_duration_ms: Date.now() - executionStartedAt,
      total_steps: wf.steps.length,
      completed_steps: 0,
      step_results: [],
      error: {
        failed_step_id: 'unknown',
        failed_step_order: 0,
        category: ExecutionErrorCategory.ACTION_FAILED,
        message: message || 'Workflow execution threw an error.',
      },
      context: {
        workflow: { id: wf.id, name: wf.name, inputs: wf.inputs || {} },
        steps: {},
      },
    };
  }

  agentState.state = prevState === 'executing' ? 'idle' : prevState;
  agentState.active_workflow_id = null;

  // Persist execution summary to SQLite
  storage.saveExecution({
    id: summary.execution_id,
    workflow_id: wf.id,
    execution_status: summary.status,
    total_duration_ms: summary.total_duration_ms,
    completed_steps: summary.completed_steps,
    total_steps: summary.total_steps,
    error: summary.error,
    results: summary.step_results,
    executed_at: new Date().toISOString(),
  });

  // Learning feedback: execution history updates future confidence.
  applyExecutionFeedback(wf.id);

  if (summary.status === 'success') {
    const completeLog: AuditLog = {
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_EXECUTION_COMPLETED',
      actor: 'AUTOMATION_RUNNER',
      details: `Successfully completed execution of '${wf.name}' in ${summary.total_duration_ms}ms (${summary.completed_steps}/${summary.total_steps} steps).`,
      severity: 'info',
    };
    storage.saveAuditLog(completeLog);

    broadcast('EXECUTION_COMPLETED', {
      workflow_id: wf.id,
      name: wf.name,
      status: 'success',
      results: summary.step_results,
    });

    res.json({
      status: 'ok',
      message: `Execution for '${wf.name}' completed with status 'success'.`,
      execution_id: summary.execution_id,
      workflow_id: wf.id,
      execution_status: 'success',
      total_duration_ms: summary.total_duration_ms,
      results: summary.step_results,
    });
  } else {
    const errorDetail = summary.error?.message || 'Workflow execution failed.';
    const errorCategory = summary.error?.category || ExecutionErrorCategory.ACTION_FAILED;

    const failLog: AuditLog = {
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'WORKFLOW_EXECUTION_FAILED',
      actor: 'AUTOMATION_RUNNER',
      details: `Execution failed for '${wf.name}' at step ${summary.error?.failed_step_order || 'unknown'} [${errorCategory}]: ${errorDetail}`,
      severity: 'warning',
    };
    storage.saveAuditLog(failLog);

    broadcast('EXECUTION_FAILED', {
      workflow_id: wf.id,
      name: wf.name,
      status: summary.status,
      error: summary.error,
      results: summary.step_results,
    });

    res.status(500).json({
      status: 'error',
      message: `Execution failed: ${errorDetail}`,
      execution_id: summary.execution_id,
      workflow_id: wf.id,
      execution_status: summary.status,
      error: summary.error,
      results: summary.step_results,
    });
  }
});

// 5. Autonomous Trigger Engine (Phase 8 API)
app.get('/api/agent/triggers', (req, res) => {
  const { workflow_id, enabled } = req.query;
  let list = triggerStore.listTriggers();

  if (workflow_id && typeof workflow_id === 'string') {
    list = list.filter((t) => t.workflow_id === workflow_id);
  }

  if (enabled !== undefined) {
    const isEnabled = enabled === 'true' || enabled === '1';
    list = list.filter((t) => t.enabled === isEnabled);
  }

  res.json(list);
});

app.get('/api/agent/triggers/status', (req, res) => {
  res.json(triggerEngine.getEngineStatus());
});

app.get('/api/agent/triggers/:id', (req, res) => {
  const trigger = triggerStore.getTrigger(req.params.id);
  if (!trigger) {
    return res.status(404).json({ detail: `Trigger '${req.params.id}' not found.` });
  }
  res.json(trigger);
});

app.post('/api/agent/triggers', (req, res) => {
  try {
    const newTriggerDef: TriggerDefinition = {
      ...req.body,
      id: req.body.id || `tr-${Date.now()}`,
    };

    const created = triggerStore.addTrigger(newTriggerDef);
    storage.saveTrigger(created);

    const log: AuditLog = {
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'TRIGGER_CREATED',
      actor: 'USER_OPERATOR',
      details: `Created trigger '${created.name}' for workflow '${created.workflow_id}'.`,
      severity: 'info',
    };
    storage.saveAuditLog(log);

    broadcast('TRIGGER_CREATED', created);
    res.status(201).json(created);
  } catch (err: any) {
    res.status(400).json({ detail: err.message });
  }
});

app.put('/api/agent/triggers/:id', (req, res) => {
  try {
    const updated = triggerStore.updateTrigger(req.params.id, req.body);
    storage.saveTrigger(updated);
    broadcast('TRIGGER_UPDATED', updated);
    res.json(updated);
  } catch (err: any) {
    res.status(400).json({ detail: err.message });
  }
});

app.delete('/api/agent/triggers/:id', (req, res) => {
  const success = triggerStore.deleteTrigger(req.params.id);
  if (!success) {
    return res.status(404).json({ detail: `Trigger '${req.params.id}' not found.` });
  }
  storage.deleteTrigger(req.params.id);

  broadcast('TRIGGER_DELETED', { id: req.params.id });
  res.json({ status: 'ok', message: `Trigger '${req.params.id}' deleted.` });
});

app.post('/api/agent/triggers/:id/enable', (req, res) => {
  try {
    const enabled = triggerStore.updateTrigger(req.params.id, { enabled: true });
    storage.saveTrigger(enabled);
    broadcast('TRIGGER_ENABLED', enabled);
    res.json(enabled);
  } catch (err: any) {
    res.status(404).json({ detail: err.message });
  }
});

app.post('/api/agent/triggers/:id/disable', (req, res) => {
  try {
    const disabled = triggerStore.updateTrigger(req.params.id, { enabled: false });
    storage.saveTrigger(disabled);
    broadcast('TRIGGER_DISABLED', disabled);
    res.json(disabled);
  } catch (err: any) {
    res.status(404).json({ detail: err.message });
  }
});

app.post('/api/agent/triggers/:id/test', (req, res) => {
  try {
    const context = req.body || {};
    const result = triggerEngine.testTrigger(req.params.id, context);
    res.json(result);
  } catch (err: any) {
    res.status(404).json({ detail: err.message });
  }
});

// 6. Semantic Events & Audit Logs
app.get(['/api/agent/semantic-events', '/api/agent/events'], (req, res) => {
  res.json(storage.getSemanticEvents(100));
});

app.post('/api/agent/events', (req, res) => {
  // Same pattern as the observer path: sanitize before persistence,
  // broadcast, or trigger dispatch so credentials/tokens never flow
  // downstream raw.
  const event = PrivacyFilter.sanitize(req.body);
  if (!event || !event.application) {
    return res.status(400).json({ detail: 'Invalid event payload' });
  }

  const normalized: SemanticEvent = {
    id: event.id || event.event_id || `evt-${Date.now()}`,
    event_id: event.event_id || event.id || `evt-${Date.now()}`,
    timestamp: event.timestamp || new Date().toISOString(),
    application: event.application,
    window_title: event.window_title || '',
    element_type: event.element_type || 'element',
    element_name: event.element_name || '',
    action_type: event.action_type || 'click',
    context: event.context || {},
    sensitivity: event.sensitivity || 'normal',
  };

  storage.saveSemanticEvent(normalized);
  broadcast('NEW_SEMANTIC_EVENT', normalized);

  if (typeof triggerEngine !== 'undefined') {
    triggerEngine
      .handleEvent(normalized, {
        active_application: normalized.application,
        active_window_title: normalized.window_title,
      })
      .catch((err) => {
        console.error('[TriggerEngine] Event handling error:', err);
      });
  }

  res.json({ status: 'ok', event: normalized });
});

app.get('/api/agent/audit-logs', (req, res) => {
  res.json(storage.getAuditLogs(200));
});

// 7. Settings & Privacy
app.get('/api/agent/privacy-settings', (req, res) => {
  res.json(privacySettings);
});

// 7b. Gemini AI key onboarding (backend-owned storage).
// The full key is never returned, logged, or sent to the frontend.
app.get('/api/agent/ai/status', (req, res) => {
  const source = getGeminiKeySource();
  const key =
    (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) || readStoredGeminiKey();
  res.json({
    configured: source !== null,
    source,
    masked: maskGeminiKey(key),
    fallback: 'AI features degrade to local fallback when no key is configured.',
  });
});

app.post('/api/agent/ai/key', (req, res) => {
  const candidate = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
  if (!candidate || candidate.length < 8 || candidate.length > 500 || /\s/.test(candidate)) {
    return res.status(400).json({ detail: 'Provide a valid Gemini API key (8-500 non-whitespace characters).' });
  }
  try {
    const dir = process.env.AUTOTASK_DATA_DIR || path.join(process.cwd(), 'data');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(geminiKeyPath(), candidate, { mode: 0o600, encoding: 'utf8' });
  } catch (err: any) {
    return res.status(500).json({ detail: 'Unable to store the API key. Please try again.' });
  }
  resetGeminiClient();
  storage.saveAuditLog({
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'AI_KEY_CONFIGURED',
    actor: 'USER_OPERATOR',
    details: `Gemini API key stored (masked: ${maskGeminiKey(candidate)}).`,
    severity: 'info',
  });
  res.json({ status: 'ok', message: 'Gemini API key stored.', masked: maskGeminiKey(candidate) });
});

app.delete('/api/agent/ai/key', (req, res) => {
  try {
    if (fs.existsSync(geminiKeyPath())) {
      fs.unlinkSync(geminiKeyPath());
    }
  } catch (err: any) {
    return res.status(500).json({ detail: 'Unable to remove the API key. Please try again.' });
  }
  resetGeminiClient();
  storage.saveAuditLog({
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'AI_KEY_REMOVED',
    actor: 'USER_OPERATOR',
    details: 'Stored Gemini API key removed; AI features use local fallback.',
    severity: 'info',
  });
  res.json({ status: 'ok', message: 'Gemini API key removed.' });
});

// Phase 9: Security Policy & Sandboxing API
app.get('/api/agent/security/status', (req, res) => {
  res.json(securityPolicyEngine.getStatusReport(agentState.emergency_stop));
});

app.get('/api/agent/security/policy', (req, res) => {
  res.json(securityPolicyEngine.getConfig());
});

app.put('/api/agent/security/policy', (req, res) => {
  // Strong authorization: loopback presence and session cookies are NOT
  // sufficient for security-policy mutation. The local security secret is
  // required on every request.
  const authz = localAuth.authorizePolicyMutation(req);
  if (!authz.authorized) {
    storage.saveAuditLog({
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'POLICY_UPDATE_DENIED',
      actor: 'SECURITY_GUARD',
      details: `Rejected security policy mutation without the local security secret (${authz.reason}).`,
      severity: 'warning',
    });
    return res.status(403).json({
      error: 'POLICY_MUTATION_FORBIDDEN',
      detail: authz.reason,
    });
  }

  // getConfig() returns the live object: snapshot by value, otherwise
  // before/after alias the same reference and downgrades are invisible.
  const before = { ...securityPolicyEngine.getConfig() };
  if (req.body && typeof req.body === 'object') {
    securityPolicyEngine.updateConfig(req.body);
  }
  const after = { ...securityPolicyEngine.getConfig() };
  const { downgrade, changedKeys } = LocalAuthManager.isPolicyDowngrade(before as any, after as any);
  if (downgrade) {
    storage.saveAuditLog({
      id: newAuditId(),
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      event_type: 'POLICY_DOWNGRADED',
      actor: 'SECURITY_GUARD',
      details: `Security policy downgraded with local-secret authorization. Changed keys: ${changedKeys.join(', ') || 'none'}.`,
      severity: 'critical',
    });
  }
  res.json({
    status: 'ok',
    message: 'Security policy updated successfully.',
    policy: securityPolicyEngine.getConfig(),
  });
});

app.post('/api/agent/security/validate-path', (req, res) => {
  const { path: rawPath, operation } = req.body || {};
  const decision = PathValidator.validatePath(
    rawPath,
    operation || 'read',
    securityPolicyEngine.getConfig().filesystem
  );
  res.json(decision);
});

app.post('/api/agent/security/sanitize', (req, res) => {
  const sanitized = PrivacyFilter.sanitize(req.body);
  res.json({ sanitized, classification: PrivacyFilter.classify(req.body) });
});

// Phase 10: Observation Engine Diagnostic & Windows Inspection API
app.get('/api/agent/observer/status', (req, res) => {
  res.json(observationManager.getStatus());
});

app.get('/api/agent/observer/active-window', async (req, res) => {
  try {
    const win = await observationManager.getProvider().getActiveWindow();
    res.json({ status: 'ok', window: win });
  } catch (err: any) {
    res.status(500).json({ status: 'error', error: err.message });
  }
});

app.post('/api/agent/observer/mode', (req, res) => {
  const { mode, polling_interval_ms } = req.body || {};
  if (mode !== 'production' && mode !== 'simulation') {
    return res.status(400).json({ detail: "Mode must be either 'production' or 'simulation'" });
  }

  observationManager.setMode(mode, {
    pollingIntervalMs: polling_interval_ms,
    ignoredApps: privacySettings.ignored_apps,
  });

  const log: AuditLog = {
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'OBSERVER_MODE_CHANGED',
    actor: 'USER_OPERATOR',
    details: `Observer mode switched to ${mode}. Engine: ${observationManager.getProvider().engineName}`,
    severity: 'info',
  };
  storage.saveAuditLog(log);

  res.json({
    status: 'ok',
    message: `Observation mode changed to ${mode}`,
    observer: observationManager.getStatus(),
  });
});

app.get('/api/agent/settings', (req, res) => {
  res.json({
    app_name: 'AutoTask AI',
    version: '1.0.3',
    ...privacySettings,
    pause_learning: agentState.pause_learning,
    emergency_stop: agentState.emergency_stop,
  });
});

app.put('/api/agent/settings', (req, res) => {
  if (req.body && typeof req.body === 'object') {
    Object.assign(privacySettings, req.body);
    storage.setSetting('privacy_settings', privacySettings);
  }
  res.json({ status: 'ok', message: 'Settings updated successfully.', settings: privacySettings });
});

// 8. AI Intelligence Report Generation
app.post('/api/agent/report', async (req, res) => {
  // Sanitize before any third-party processing: only redacted data may
  // enter the Gemini prompt. Classification is audited without values.
  const statsData = PrivacyFilter.prepareForGemini(req.body || {});
  storage.saveAuditLog({
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'GEMINI_PROMPT_SANITIZED',
    actor: 'PRIVACY_FILTER',
    details: `Report payload sanitized before Gemini processing (classification: ${PrivacyFilter.classify(req.body || {})}).`,
    severity: 'info',
  });

  const client = getGeminiClient();
  if (client) {
    try {
      const prompt = `You are a high-level AI operations reporter for AutoTask AI.
Analyze these productivity automation statistics:
${JSON.stringify(statsData, null, 2)}

Provide a concise, professional markdown Intelligence Briefing report with:
1. Executive Summary (Key Metrics, Hours Saved)
2. Workflow ROI Breakdown
3. Anomaly & Safety Audit (Guardrail performance, zero data leaks)
4. Strategic Automation Opportunities (Next high-value patterns to automate)`;

      const response = await client.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: {
          systemInstruction: 'You are the intelligence reporter for AutoTask AI autonomous desktop agent.',
        },
      });

      if (response.text) {
        return res.json({ status: 'ok', report: response.text });
      }
    } catch (err: any) {
      console.warn('Gemini report generation error, using fallback synthesis:', err.message);
    }
  }

  // Fallback high-quality structured briefing report
  const metrics = statsData.metrics || {};
  const fallbackReport = `# Operational Intelligence Briefing

## Executive Summary
- **Automations Run**: ${metrics.automations_run ?? 0}
- **Tasks Completed**: ${metrics.tasks_completed ?? 0}
- **Execution Reliability**: ${metrics.success_rate === null || metrics.success_rate === undefined ? 'Not available until an execution is recorded' : `${Number(metrics.success_rate).toFixed(1)}%`}
- **Tracked Hours Saved**: ${metrics.hours_saved === null || metrics.hours_saved === undefined ? 'Not tracked by the current execution records' : `${metrics.hours_saved} hrs`}

---

## 1. Productivity & ROI Breakdown
Recorded executions and observation events are the only sources used in this briefing. No savings estimate is produced without an explicit savings measurement.

## 2. Safety, Privacy & Guardrail Verification
* **Audit Records**: ${Array.isArray(statsData.logs) ? statsData.logs.length : 0} records returned by the local audit store.
* **Credential Handling**: Sensitive values remain subject to the configured privacy filters.
* **Execution Authorization**: Workflow approval is required before runtime execution.

## 3. High-Value Automation Recommendations
1. Review the recorded telemetry stream for repeated user actions.
2. Record a baseline duration when measuring time saved so future ROI reporting is evidence-based.`;

  return res.json({ status: 'ok', report: fallbackReport });
});

// 9. AI Workflow Planning
app.post('/api/agent/plan', async (req, res) => {
  // Sanitize before any third-party processing: only redacted data may
  // enter the Gemini prompt.
  const candidate = PrivacyFilter.prepareForGemini(req.body);
  storage.saveAuditLog({
    id: newAuditId(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    event_type: 'GEMINI_PROMPT_SANITIZED',
    actor: 'PRIVACY_FILTER',
    details: `Plan candidate sanitized before Gemini processing (classification: ${PrivacyFilter.classify(req.body)}).`,
    severity: 'info',
  });
  const client = getGeminiClient();

  if (client) {
    try {
      const prompt = `Decompose this candidate automation task into an ordered sequence of verified desktop UI steps:
${JSON.stringify(candidate, null, 2)}

Output a clean structured plan with step_order, action_name, target_element, verification_type, and timeout_sec.`;

      const response = await client.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
      });

      return res.json({ status: 'ok', plan: response.text });
    } catch (err: any) {
      console.warn('Gemini planning error, using fallback plan:', err.message);
    }
  }

  res.json({
    status: 'ok',
    plan: {
      intent: candidate?.intent || 'Custom Automation Task',
      steps: [
        { step_order: 1, action_name: 'focus_target_window', target_element: 'Active Application', verification_type: 'window_focused' },
        { step_order: 2, action_name: 'execute_batch_action', target_element: 'UI Input Element', verification_type: 'data_verified' },
        { step_order: 3, action_name: 'assert_completion', target_element: 'Confirmation Toast', verification_type: 'toast_visible' },
      ],
    },
  });
});

// Setup Vite middleware (development only) or static serving (production).
// Vite is dynamically imported so the production bundle never requires
// build tooling at runtime.
async function startApp() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = process.env.AUTOTASK_DIST_DIR || path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Resume persisted observation intent (Phase 1 autonomous loop). Runs
  // after security/privacy initialization above, reuses the single
  // ObservationEngineManager provider and the existing privacy-filtered
  // event pipeline — no second observer, no alternate path. Fresh installs
  // default to disabled (opt-in via the Start control, which persists).
  try {
    const enabled = isObservationEnabled((key, fallback) =>
      storage.getSetting(key, fallback)
    );
    const alreadyRunning = activeObserver.getStatus()?.is_running === true;
    const outcome = await applyObservationPreference({
      enabled,
      alreadyRunning,
      starter: async () => {
        agentState.state = 'observing';
        agentState.pause_learning = false;
        await activeObserver.start(
          (event) => {
            handleObservedSemanticEvent(event);
          },
          (err) => {
            console.error('[ObservationEngine] Error during desktop observation:', err);
          }
        );
      },
    });
    if (outcome === 'started') {
      storage.saveAuditLog({
        id: newAuditId(),
        timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
        event_type: 'OBSERVATION_RESUMED',
        actor: 'SYSTEM',
        details: `Observation resumed from persisted preference [Mode: ${activeObserver.mode}, Engine: ${activeObserver.engineName}].`,
        severity: 'info',
      });
      broadcast('AGENT_STATUS_CHANGED', { state: agentState.state, emergency_stop: false });
    } else if (outcome === 'failed') {
      console.warn('[ObservationEngine] Autostart failed; observation remains idle.');
    }
  } catch (err: any) {
    console.warn('[ObservationEngine] Autostart note:', err?.message || err);
  }

  // Desktop secure default: refuse to expose the local API on non-loopback
  // interfaces in production. Loopback-only binding is a load-bearing
  // assumption of the local authentication model.
  const productionBind = process.env.NODE_ENV === 'production';
  if (productionBind && !isLoopbackBindAddress(BIND_HOST)) {
    console.error(
      `[security] Refusing to start: BIND_HOST='${BIND_HOST}' is not loopback. ` +
      `The desktop API must remain localhost-only (127.0.0.1).`
    );
    process.exit(1);
  }

  // A port conflict must never silently kill another process or start a
  // second backend: exit with a distinct code the launcher recognizes.
  // Attached to both the HTTP server and the WebSocket server, because the
  // ws layer re-emits listen errors on its own instance.
  const handleListenError = (err: any) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(
        `[startup] Port ${PORT} on ${BIND_HOST} is already occupied by another process. Exiting without touching it.`
      );
      process.exit(2);
    }
    console.error(`[startup] Server error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  };
  server.on('error', handleListenError);
  wss.on('error', handleListenError);

  server.listen(PORT, BIND_HOST, () => {
    console.log(`AutoTask AI Local Server running on http://${BIND_HOST}:${PORT}`);
  });
}

startApp();

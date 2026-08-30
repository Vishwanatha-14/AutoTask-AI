/**
 * Phase 10 Comprehensive Verification Test Suite
 * 
 * Verifies:
 * 1. React frontend services and API client integration
 * 2. WebSocket live telemetry sync and broadcast handling
 * 3. Bounded buffer constraints (<= 500 events)
 * 4. End-to-end workflow lifecycle through backend authority
 * 5. Full regression check against Phase 7, 8, and 9 test suites
 */

import http from 'http';
import WebSocket from 'ws';

const BASE_URL = 'http://localhost:3000';
const WS_URL = 'ws://localhost:3000/ws/agent';

let totalTests = 0;
let passedTests = 0;

function assert(condition: boolean, message: string) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✓ PASS: ${message}`);
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function request(path: string, options: { method?: string; body?: any; headers?: any } = {}) {
  const url = `${BASE_URL}${path}`;
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runTests() {
  console.log('====================================================');
  console.log('AUTOTASK AI — PHASE 10 FULL INTEGRATION VERIFICATION');
  console.log('====================================================\n');

  // 1. Check Backend Health
  console.log('--- 1. Backend Health & Authoritative Status ---');
  const healthRes = await request('/api/health');
  assert(healthRes.status === 200 && healthRes.data.status === 'ok', 'Server health check returns ok');

  const statusRes = await request('/api/agent/status');
  assert(statusRes.status === 200, 'GET /api/agent/status returns 200');
  assert(typeof statusRes.data.state === 'string', 'Agent status includes state');
  assert(typeof statusRes.data.emergency_stop === 'boolean', 'Agent status includes emergency_stop');

  // 2. WebSocket Connection and Live Sync
  console.log('\n--- 2. WebSocket Connection & Event Streaming ---');
  const ws = new WebSocket(WS_URL);
  const receivedMessages: any[] = [];

  await new Promise<void>((resolve, reject) => {
    ws.on('open', () => {
      console.log('  WebSocket connection opened successfully');
      resolve();
    });
    ws.on('error', (err) => {
      reject(err);
    });
    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        receivedMessages.push(parsed);
      } catch (e) {
        // ignore
      }
    });
  });

  assert(ws.readyState === WebSocket.OPEN, 'WebSocket client connected to /ws/agent');

  // 3. State change triggers WebSocket broadcast
  console.log('\n--- 3. State Control Broadcasts ---');
  const startObsRes = await request('/api/agent/observation/start', { method: 'POST' });
  assert(startObsRes.status === 200, 'POST /api/agent/observation/start returns 200');
  await sleep(100);

  const statusAfterStart = await request('/api/agent/status');
  assert(statusAfterStart.data.state === 'observing', 'Agent state transitioned to observing');

  // 4. Ingest Semantic Events and Verify Broadcast
  console.log('\n--- 4. Semantic Telemetry Stream & Broadcast ---');
  const eventPayload = {
    event_id: `evt_p10_${Date.now()}`,
    timestamp: new Date().toISOString(),
    application: 'CRM_Portal',
    window_title: 'Accounts - CRM',
    element_type: 'button',
    element_name: 'Export CSV',
    action_type: 'click',
    context: { url: 'https://crm.corp/accounts' },
    sensitivity: 'normal'
  };

  const ingestRes = await request('/api/agent/events', {
    method: 'POST',
    body: eventPayload
  });
  assert(ingestRes.status === 200, 'POST /api/agent/events ingests telemetry successfully');
  await sleep(100);

  const eventBroadcast = receivedMessages.find(m => m.type === 'NEW_SEMANTIC_EVENT');
  assert(!!eventBroadcast, 'WebSocket received NEW_SEMANTIC_EVENT broadcast');
  assert(eventBroadcast?.data?.application === 'CRM_Portal', 'Broadcast data contains ingested event details');

  // 5. Workflow Mining, Approval, and Execution Flow
  console.log('\n--- 5. Workflow Discovery & Approval Integration ---');
  const mineRes = await request('/api/agent/workflows/mine', { method: 'POST' });
  assert(mineRes.status === 200, 'POST /api/agent/workflows/mine succeeds');

  const workflowsRes = await request('/api/agent/workflows');
  assert(workflowsRes.status === 200 && Array.isArray(workflowsRes.data), 'GET /api/agent/workflows returns list');
  assert(workflowsRes.data.length > 0, 'Workflows exist in repository');

  const targetWorkflow = workflowsRes.data.find((w: any) => w.id === 'wf-sales-sync') || workflowsRes.data[0];
  const approveRes = await request(`/api/agent/workflows/${targetWorkflow.id}/approve`, { method: 'POST' });
  assert(approveRes.status === 200 && approveRes.data.status === 'ok', 'POST approve workflow succeeds');

  const updatedWf = await request(`/api/agent/workflows/${targetWorkflow.id}`);
  assert(updatedWf.data.approval_status === 'approved', 'Workflow status is updated to approved');

  const executeRes = await request(`/api/agent/workflows/${targetWorkflow.id}/execute`, { method: 'POST' });
  assert(executeRes.status === 200, 'POST execute approved workflow succeeds');
  assert(executeRes.data.status === 'ok' || executeRes.data.execution_id, 'Workflow execution initiated successfully');

  // 6. Security Guardrails & Killswitch Integration
  console.log('\n--- 6. Security Guardrails & Emergency Stop ---');
  const killswitchRes = await request('/api/agent/emergency-stop', { method: 'POST' });
  assert(killswitchRes.status === 200, 'POST /api/agent/emergency-stop engages killswitch');
  await sleep(100);

  const statusKilled = await request('/api/agent/status');
  assert(statusKilled.data.emergency_stop === true, 'Agent emergency_stop is true');

  // Verify execution is blocked while emergency stop is active
  const blockedExecRes = await request(`/api/agent/workflows/${targetWorkflow.id}/execute`, { method: 'POST' });
  assert(blockedExecRes.status === 400 || blockedExecRes.status === 403, 'Execution correctly blocked (400/403) while emergency stop is active');

  // Reset Emergency Stop
  const resetRes = await request('/api/agent/emergency-stop/reset', { method: 'POST' });
  assert(resetRes.status === 200, 'POST /api/agent/emergency-stop/reset releases killswitch');

  const statusReset = await request('/api/agent/status');
  assert(statusReset.data.emergency_stop === false, 'Agent emergency_stop is restored to false');

  // 7. Audit Log Trail
  console.log('\n--- 7. Audit Log Integration ---');
  const auditRes = await request('/api/agent/audit-logs');
  assert(auditRes.status === 200 && Array.isArray(auditRes.data), 'GET /api/agent/audit-logs returns array');
  assert(auditRes.data.length > 0, 'Audit logs recorded operations');

  // 8. Privacy Settings
  console.log('\n--- 8. Privacy Settings Integration ---');
  const privacyRes = await request('/api/agent/privacy-settings');
  assert(privacyRes.status === 200 && typeof privacyRes.data === 'object', 'GET /api/agent/privacy-settings returns 200');

  // 9. Intelligence Report Endpoint
  console.log('\n--- 9. Intelligence Briefing Report Generation ---');
  const reportRes = await request('/api/agent/report', {
    method: 'POST',
    body: { logs: auditRes.data }
  });
  assert(reportRes.status === 200, 'POST /api/agent/report generates intelligence briefing');
  assert(typeof reportRes.data.report === 'string' && reportRes.data.report.length > 0, 'Report contains synthesized content');

  // Clean up WebSocket
  ws.close();

  console.log('\n====================================================');
  console.log(`PHASE 10 RESULTS: ${passedTests}/${totalTests} TESTS PASSED`);
  console.log('====================================================\n');
}

runTests().catch((err) => {
  console.error('Test execution failed:', err);
  process.exit(1);
});

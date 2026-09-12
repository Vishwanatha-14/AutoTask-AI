import assert from 'node:assert/strict';

import { PrivacyFilter } from './src/engine/security/privacyFilter';

// ============================================================
// M2 — statsData/candidate sanitized before Gemini.
// M3 — /events payload sanitized before downstream use.
// ============================================================

function leaked(value: any, needles: string[]): string[] {
  const text = JSON.stringify(value);
  return needles.filter((n) => text.includes(n));
}

// ---- Report-shaped payload (Attack 7 pattern) ----
const reportPayload = {
  metrics: { automations_run: 12, success_rate: 91.4 },
  logs: [{ action: 'sync', status: 'success' }],
  credentials: {
    api_key: 'AIzaSyD-7391823719827391823719283719283',
    bearer_token: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.sig',
    password: 'hunter2-hunter2',
  },
};

{
  const prepared = PrivacyFilter.prepareForGemini(reportPayload);
  const found = leaked(prepared, [
    'AIzaSyD-7391823719827391823719283719283',
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'hunter2-hunter2',
  ]);
  assert.deepEqual(found, [], 'report payload secrets redacted before Gemini');
  assert.equal(prepared.metrics.automations_run, 12, 'non-sensitive metrics preserved');
  assert.equal(prepared.metrics.success_rate, 91.4, 'numeric telemetry preserved');
}

// ---- Candidate-shaped payload ----
const candidate = {
  intent: 'Sync dashboard widgets',
  context: { session_cookie: 'sess_abc123xyz', window_title: 'Sales Dashboard' },
};

{
  const prepared = PrivacyFilter.prepareForGemini(candidate);
  assert.ok(
    !JSON.stringify(prepared).includes('sess_abc123xyz'),
    'candidate session value redacted before Gemini',
  );
  assert.equal(prepared.context.window_title, 'Sales Dashboard', 'benign context preserved');
  assert.equal(prepared.intent, 'Sync dashboard widgets', 'intent preserved');
}

// ---- Event-shaped payload (Attack 6 pattern) ----
const eventPayload = {
  application: 'chrome.exe',
  window_title: 'Vault Login',
  action_type: 'fill_input',
  element_name: 'Password field',
  context: { entered_value: 'Bearer secret-token-value-12345', button_id: 'login-btn' },
};

{
  const sanitized = PrivacyFilter.sanitize(eventPayload);
  assert.ok(
    !JSON.stringify(sanitized).includes('secret-token-value-12345'),
    'event token redacted before storage/broadcast/trigger flows',
  );
  assert.equal(sanitized.application, 'chrome.exe', 'event routing fields intact');
  assert.equal(sanitized.action_type, 'fill_input', 'event action intact');
  const classification = PrivacyFilter.classify(eventPayload);
  assert.notEqual(classification, undefined, 'event classifiable for safe logging');
}

// ---- Originals must not be mutated by sanitization ----
{
  const before = JSON.stringify(reportPayload);
  PrivacyFilter.prepareForGemini(reportPayload);
  assert.equal(JSON.stringify(reportPayload), before, 'sanitize does not mutate caller payload');
}

console.log('Gemini/event privacy sanitization tests passed.');

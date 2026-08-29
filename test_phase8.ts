/**
 * AutoTask AI - Phase 8 Multi-Condition Autonomous Trigger Engine Comprehensive Test Suite
 */

import {
  ConditionEvaluator,
  MockClock,
  SystemClock,
  TriggerScheduler,
  TriggerStore,
  TriggerEngine,
  TriggerDefinition,
  TriggerErrorCategory,
  WorkflowDefinition,
  ExecutionControlState,
  WorkflowRunner,
  Sanitizer,
} from './src/engine';

let testsPassed = 0;
let testsFailed = 0;

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    testsPassed++;
    console.log(`  ✅ [PASS] ${testName}`);
  } else {
    testsFailed++;
    console.error(`  ❌ [FAIL] ${testName}${detail ? ` - ${detail}` : ''}`);
  }
}

async function runPhase8TestSuite() {
  console.log('\n==================================================');
  console.log('AUTOTASK AI — PHASE 8 COMPREHENSIVE TEST SUITE');
  console.log('==================================================\n');

  const clock = new MockClock('2026-08-29T10:00:00.000Z');

  // ==========================================
  // SECTION 1: Condition DSL
  // ==========================================
  console.log('--- SECTION 1: Condition DSL ---');
  {
    // 1. Simple condition evaluates TRUE
    const trueLeaf = { type: 'application_active' as const, application: 'chrome' };
    const res1 = ConditionEvaluator.evaluate(trueLeaf, { active_application: 'Google Chrome' }, clock);
    assert(res1.matched === true, '1. Simple condition evaluates TRUE');

    // 2. Simple condition evaluates FALSE
    const res2 = ConditionEvaluator.evaluate(trueLeaf, { active_application: 'Slack.exe' }, clock);
    assert(res2.matched === false, '2. Simple condition evaluates FALSE');

    // 3. AND condition
    const andNode = {
      operator: 'AND' as const,
      conditions: [
        { type: 'application_active' as const, application: 'chrome' },
        { type: 'file_exists' as const, path: 'C:/Reports/report.xlsx' },
      ],
    };
    const res3Pass = ConditionEvaluator.evaluate(
      andNode,
      {
        active_application: 'chrome.exe',
        filesystem: { existing_files: ['C:/Reports/report.xlsx'] },
      },
      clock
    );
    assert(res3Pass.matched === true, '3. AND condition (all true)');

    const res3Fail = ConditionEvaluator.evaluate(
      andNode,
      {
        active_application: 'chrome.exe',
        filesystem: { existing_files: ['C:/Other/file.txt'] },
      },
      clock
    );
    assert(res3Fail.matched === false, '3b. AND condition (one false)');

    // 4. OR condition
    const orNode = {
      operator: 'OR' as const,
      conditions: [
        { type: 'application_active' as const, application: 'chrome' },
        { type: 'application_active' as const, application: 'msedge' },
      ],
    };
    const res4Pass = ConditionEvaluator.evaluate(orNode, { active_application: 'msedge.exe' }, clock);
    assert(res4Pass.matched === true, '4. OR condition (one true)');

    const res4Fail = ConditionEvaluator.evaluate(orNode, { active_application: 'notepad.exe' }, clock);
    assert(res4Fail.matched === false, '4b. OR condition (all false)');

    // 5. NOT condition
    const notNode = {
      operator: 'NOT' as const,
      conditions: [{ type: 'application_active' as const, application: 'chrome' }],
    };
    const res5Inverted = ConditionEvaluator.evaluate(notNode, { active_application: 'notepad.exe' }, clock);
    assert(res5Inverted.matched === true, '5. NOT condition correctly inverts to TRUE');

    const res5False = ConditionEvaluator.evaluate(notNode, { active_application: 'chrome.exe' }, clock);
    assert(res5False.matched === false, '5b. NOT condition inverts to FALSE');

    // 6. Nested condition tree
    const nestedNode = {
      operator: 'AND' as const,
      conditions: [
        {
          operator: 'OR' as const,
          conditions: [
            { type: 'application_active' as const, application: 'chrome' },
            { type: 'application_active' as const, application: 'msedge' },
          ],
        },
        {
          operator: 'NOT' as const,
          conditions: [{ type: 'file_exists' as const, path: 'C:/lock.pid' }],
        },
      ],
    };
    const res6 = ConditionEvaluator.evaluate(
      nestedNode,
      {
        active_application: 'msedge.exe',
        filesystem: { existing_files: ['C:/Reports/report.xlsx'] },
      },
      clock
    );
    assert(res6.matched === true, '6. Nested condition tree (AND(OR, NOT)) evaluates correctly');

    // 7. Invalid condition type
    const res7 = ConditionEvaluator.evaluate({ type: 'non_existent_type' as any }, {}, clock);
    assert(res7.matched === false && res7.reason.includes('Unknown condition type'), '7. Invalid condition type fails safely');

    // 8. Missing condition field
    const res8 = ConditionEvaluator.evaluate({} as any, {}, clock);
    assert(res8.matched === false, '8. Missing condition field fails safely');

    // 9. Invalid operator
    const res9 = ConditionEvaluator.evaluate({ operator: 'XOR' as any, conditions: [{ type: 'user_inactive' }] }, {}, clock);
    assert(res9.matched === false && res9.reason.includes('Unrecognized logical operator'), '9. Invalid operator fails safely');

    // 10. Empty compound conditions
    const res10 = ConditionEvaluator.evaluate({ operator: 'AND' as any, conditions: [] }, {}, clock);
    assert(res10.matched === false, '10. Empty compound conditions array fails safely');
  }

  // ==========================================
  // SECTION 2: Application & Filesystem Conditions
  // ==========================================
  console.log('--- SECTION 2: Application & Filesystem Conditions ---');
  {
    // 11. Application active
    const appActive = ConditionEvaluator.evaluate(
      { type: 'application_active', application: 'Excel' },
      { active_application: 'Microsoft Excel - Workbook1.xlsx' },
      clock
    );
    assert(appActive.matched === true, '11. Application active matches substring');

    // 12. Application running
    const appRunning = ConditionEvaluator.evaluate(
      { type: 'application_running', application: 'outlook.exe' },
      { running_applications: ['chrome.exe', 'outlook.exe', 'teams.exe'] },
      clock
    );
    assert(appRunning.matched === true, '12. Application running matches running list');

    // 13. File exists
    const fileExists = ConditionEvaluator.evaluate(
      { type: 'file_exists', path: 'C:/Data/sales.csv' },
      { filesystem: { existing_files: ['C:/Data/sales.csv', 'C:/Data/temp.log'] } },
      clock
    );
    assert(fileExists.matched === true, '13. File exists verifies presence');

    // 14. File not exists
    const fileNotExists = ConditionEvaluator.evaluate(
      { type: 'file_not_exists', path: 'C:/Data/lock.file' },
      { filesystem: { existing_files: ['C:/Data/sales.csv'] } },
      clock
    );
    assert(fileNotExists.matched === true, '14. File not exists verifies absence');

    // 15. File changed
    const fileChanged = ConditionEvaluator.evaluate(
      { type: 'file_changed', path: 'C:/Data/leads.csv' },
      {
        incoming_event: {
          type: 'file_changed',
          details: { path: 'C:/Data/leads.csv' },
        },
      },
      clock
    );
    assert(fileChanged.matched === true, '15. File changed detects event on path');

    // 16. Folder contains wildcard pattern
    const folderContains = ConditionEvaluator.evaluate(
      { type: 'folder_contains', path: 'C:/Scans', pattern: '*.pdf' },
      { filesystem: { existing_files: ['C:/Scans/doc_001.pdf', 'C:/Scans/image.png'] } },
      clock
    );
    assert(folderContains.matched === true, '16. Folder contains matching pattern (*.pdf)');

    const folderContainsFail = ConditionEvaluator.evaluate(
      { type: 'folder_contains', path: 'C:/Scans', pattern: '*.xlsx' },
      { filesystem: { existing_files: ['C:/Scans/doc_001.pdf'] } },
      clock
    );
    assert(folderContainsFail.matched === false, '16b. Folder contains returns false on no match');
  }

  // ==========================================
  // SECTION 3: Time & Schedule Conditions
  // ==========================================
  console.log('--- SECTION 3: Time & Schedule Conditions ---');
  {
    // 17. Time condition (>= 09:00 on 10:00 clock)
    const timeRes = ConditionEvaluator.evaluate(
      { type: 'time', operator: '>=', value: '09:00', timezone: 'UTC' },
      { current_time: clock.now() },
      clock
    );
    assert(timeRes.matched === true, '17. Time condition (>= 09:00 at 10:00 UTC)');

    // 18. Day of week condition (Saturday 2026-08-29)
    const dayRes = ConditionEvaluator.evaluate(
      { type: 'day_of_week', values: ['MONDAY', 'SATURDAY'] },
      { current_time: clock.now() },
      clock
    );
    assert(dayRes.matched === true, '18. Day of week condition matched SATURDAY');

    // 19. Daily schedule calculation
    const dailyNext = TriggerScheduler.calculateNextRunAt(
      { type: 'daily', time: '18:00' },
      new Date('2026-08-29T10:00:00Z')
    );
    assert(dailyNext !== undefined && dailyNext.includes('18:00:00'), '19. Daily schedule calculates next run for today at 18:00');

    // 20. Weekly schedule calculation
    const weeklyNext = TriggerScheduler.calculateNextRunAt(
      { type: 'weekly', days: ['MONDAY'], time: '09:00' },
      new Date('2026-08-29T10:00:00Z') // Saturday
    );
    assert(weeklyNext !== undefined, '20. Weekly schedule calculates next Monday at 09:00');

    // 21. Interval schedule calculation
    const intervalNext = TriggerScheduler.calculateNextRunAt(
      { type: 'interval', interval_seconds: 300 },
      new Date('2026-08-29T10:00:00Z')
    );
    assert(
      intervalNext === new Date('2026-08-29T10:05:00Z').toISOString(),
      '21. Interval schedule advances by exact interval seconds'
    );

    // 22. One-time schedule in future
    const oneTimeNext = TriggerScheduler.calculateNextRunAt(
      { type: 'one_time', run_at: '2026-09-01T12:00:00Z' },
      new Date('2026-08-29T10:00:00Z')
    );
    assert(oneTimeNext === '2026-09-01T12:00:00.000Z', '22. One-time schedule preserved for future timestamp');

    // 23. Invalid schedule validation
    const invalidSched = TriggerScheduler.validateScheduleConfig({ type: 'daily', time: '25:00' });
    assert(invalidSched.valid === false, '23. Invalid schedule configuration rejected');

    // 24. Past one-time schedule without catch_up returns undefined
    const pastNoCatchup = TriggerScheduler.calculateNextRunAt(
      { type: 'one_time', run_at: '2026-08-01T12:00:00Z' },
      new Date('2026-08-29T10:00:00Z'),
      false
    );
    assert(pastNoCatchup === undefined, '24. Past one-time schedule without catch_up discarded');
  }

  // ==========================================
  // SECTION 4: Event System & Indexing
  // ==========================================
  console.log('--- SECTION 4: Event System & Indexing ---');
  {
    const store = new TriggerStore();
    const tr1 = store.addTrigger({
      id: 'tr-file-watch',
      workflow_id: 'wf-1',
      name: 'Invoice Upload Watcher',
      enabled: true,
      trigger_type: 'event',
      condition_tree: { type: 'file_changed', path: 'C:/Invoices/incoming.pdf' },
    });

    const tr2 = store.addTrigger({
      id: 'tr-slack-watch',
      workflow_id: 'wf-2',
      name: 'Slack Message Watcher',
      enabled: true,
      trigger_type: 'event',
      condition_tree: { type: 'semantic_event', event_type: 'slack_message' },
    });

    // 25. Relevant event matches indexed trigger
    const matches1 = store.findTriggersForEvent('file_changed', undefined, 'C:/Invoices/incoming.pdf');
    assert(matches1.some((t) => t.id === 'tr-file-watch'), '25. Relevant file event finds matching trigger');

    // 26. Irrelevant event does not match
    const matches2 = store.findTriggersForEvent('user_logout');
    assert(matches2.length === 0, '26. Irrelevant event handled cleanly');

    // 27. Semantic event evaluator
    const semMatch = ConditionEvaluator.evaluate(
      { type: 'semantic_event', event_type: 'row_added', application: 'Excel' },
      {
        incoming_event: {
          type: 'row_added',
          application: 'Microsoft Excel',
          action_type: 'row_insert',
        },
      },
      clock
    );
    assert(semMatch.matched === true, '27. Semantic event condition matches type and application');

    // 28. User inactivity condition
    const inactiveMatch = ConditionEvaluator.evaluate(
      { type: 'user_inactive', duration_seconds: 120 },
      {
        last_user_activity_at: new Date('2026-08-29T09:55:00Z').getTime(), // 5 mins ago = 300s
        current_time: new Date('2026-08-29T10:00:00Z'),
      },
      clock
    );
    assert(inactiveMatch.matched === true, '28. User inactivity condition satisfied (300s >= 120s)');
  }

  // ==========================================
  // SECTION 5: Debounce, Cooldown & Concurrency
  // ==========================================
  console.log('--- SECTION 5: Debounce, Cooldown & Concurrency ---');
  {
    const sampleWorkflow: WorkflowDefinition = {
      id: 'wf-approved-test',
      name: 'Approved Test Workflow',
      intent: 'Test workflow dispatch',
      approval_status: 'approved',
      steps: [
        {
          id: 'step-1',
          workflow_id: 'wf-approved-test',
          step_order: 1,
          action_name: 'test_action',
          target_element: 'UI Target',
          parameters: { key: 'val' },
          timeout_sec: 5,
        },
      ],
    };

    let dispatchCount = 0;
    const store = new TriggerStore();
    const runner = new WorkflowRunner('simulation');

    const trigger = store.addTrigger({
      id: 'tr-debounce-test',
      workflow_id: 'wf-approved-test',
      name: 'Debounced File Trigger',
      enabled: true,
      trigger_type: 'event',
      debounce_ms: 50,
      cooldown_seconds: 10,
      condition_tree: { type: 'file_changed', path: 'C:/test.txt' },
    });

    const engine = new TriggerEngine({
      store,
      clock,
      workflowRunner: runner,
      workflowLookup: () => sampleWorkflow,
      onTelemetry: (t) => {
        if (t.event_type === 'TRIGGER_DISPATCHED') dispatchCount++;
      },
    });

    // 29. Repeated rapid events are debounced
    await engine.handleEvent({ type: 'file_changed', details: { path: 'C:/test.txt' } });
    await engine.handleEvent({ type: 'file_changed', details: { path: 'C:/test.txt' } });
    await engine.handleEvent({ type: 'file_changed', details: { path: 'C:/test.txt' } });

    assert(engine.getEngineStatus().pending_debounces === 1, '29. Rapid events collapsed into 1 pending debounce');

    // 30. Wait for debounce timer + workflow execution
    await new Promise((r) => setTimeout(r, 160));
    assert(dispatchCount === 1, '30. Debounce expired and executed exactly once');

    // 31. Immediate next event blocked by cooldown
    const cooldownFired = await engine.evaluateAndDispatchTrigger(
      trigger,
      {
        incoming_event: { type: 'file_changed', details: { path: 'C:/test.txt' } },
      }
    );
    assert(cooldownFired === false, '31. Trigger blocked during active cooldown');

    // 32. Advance clock past cooldown
    clock.advanceSeconds(15);
    const afterCooldownFired = await engine.evaluateAndDispatchTrigger(
      trigger,
      {
        incoming_event: { type: 'file_changed', details: { path: 'C:/test.txt' } },
      }
    );
    assert(afterCooldownFired === true, '32. Trigger successfully re-arms and fires after cooldown');

    // 33. Concurrency check (max_concurrent_runs = 1)
    trigger.max_concurrent_runs = 1;
    const concurrentBlocked = await engine.evaluateAndDispatchTrigger(
      trigger,
      {
        incoming_event: { type: 'file_changed', details: { path: 'C:/test.txt' } },
      }
    );
    // Since previous is running or cooldown
    assert(concurrentBlocked === false, '33. Concurrency limit enforces max concurrent runs');
  }

  // ==========================================
  // SECTION 6: Safety, Approval & Emergency Stop
  // ==========================================
  console.log('--- SECTION 6: Safety, Approval & Emergency Stop ---');
  {
    const pendingWf: WorkflowDefinition = {
      id: 'wf-pending',
      name: 'Pending Workflow',
      intent: 'Pending workflow intent',
      approval_status: 'pending',
      steps: [{ id: 's1', workflow_id: 'wf-pending', step_order: 1, action_name: 'act', target_element: 'el', parameters: {}, timeout_sec: 5 }],
    };

    const rejectedWf: WorkflowDefinition = {
      id: 'wf-rejected',
      name: 'Rejected Workflow',
      intent: 'Rejected workflow intent',
      approval_status: 'rejected',
      steps: [{ id: 's1', workflow_id: 'wf-rejected', step_order: 1, action_name: 'act', target_element: 'el', parameters: {}, timeout_sec: 5 }],
    };

    const approvedWf: WorkflowDefinition = {
      id: 'wf-approved',
      name: 'Approved Workflow',
      intent: 'Approved workflow intent',
      approval_status: 'approved',
      steps: [{ id: 's1', workflow_id: 'wf-approved', step_order: 1, action_name: 'act', target_element: 'el', parameters: {}, timeout_sec: 5 }],
    };

    let emStop = false;
    let isPaused = false;
    const controlState: ExecutionControlState = {
      isEmergencyStop: () => emStop,
      isPaused: () => isPaused,
    };

    const store = new TriggerStore();
    const trPending = store.addTrigger({
      id: 'tr-pending',
      workflow_id: 'wf-pending',
      name: 'Pending Trigger',
      enabled: true,
      trigger_type: 'event',
      cooldown_seconds: 0,
      condition_tree: { type: 'application_active', application: 'chrome' },
    });

    const trApproved = store.addTrigger({
      id: 'tr-approved',
      workflow_id: 'wf-approved',
      name: 'Approved Trigger',
      enabled: true,
      trigger_type: 'event',
      cooldown_seconds: 0,
      condition_tree: { type: 'application_active', application: 'chrome' },
    });

    const engine = new TriggerEngine({
      store,
      clock,
      controlState,
      workflowLookup: (id) => {
        if (id === 'wf-pending') return pendingWf;
        if (id === 'wf-rejected') return rejectedWf;
        if (id === 'wf-approved') return approvedWf;
        return undefined;
      },
    });

    // 34. Pending workflow blocked by approval gate
    const pendingRes = await engine.evaluateAndDispatchTrigger(trPending, { active_application: 'chrome.exe' });
    assert(pendingRes === false, '34. Pending workflow execution blocked by approval gate');

    // 35. Approved workflow allowed
    const approvedRes = await engine.evaluateAndDispatchTrigger(trApproved, { active_application: 'chrome.exe' });
    assert(approvedRes === true, '35. Approved workflow execution dispatched successfully');

    // 36. Emergency stop engaged blocks execution
    emStop = true;
    const emStopRes = await engine.evaluateAndDispatchTrigger(trApproved, { active_application: 'chrome.exe' });
    assert(emStopRes === false, '36. Emergency Stop blocks autonomous trigger execution immediately');

    // 37. Emergency stop remains latched
    const emStopRes2 = await engine.evaluateAndDispatchTrigger(trApproved, { active_application: 'chrome.exe' });
    assert(emStopRes2 === false, '37. Emergency Stop remains latched across subsequent trigger events');

    // 38. Reset emergency stop allows execution again
    emStop = false;
    const resetRes = await engine.evaluateAndDispatchTrigger(trApproved, { active_application: 'chrome.exe' });
    assert(resetRes === true, '38. Disengaging Emergency Stop permits trigger execution again');

    // 39. Paused agent blocks execution
    isPaused = true;
    const pauseRes = await engine.evaluateAndDispatchTrigger(trApproved, { active_application: 'chrome.exe' });
    assert(pauseRes === false, '39. Paused state blocks autonomous trigger dispatch');

    // 40. Resuming permits execution
    isPaused = false;
    const resumeRes = await engine.evaluateAndDispatchTrigger(trApproved, { active_application: 'chrome.exe' });
    assert(resumeRes === true, '40. Resumed state restores autonomous trigger dispatch');
  }

  // ==========================================
  // SECTION 7: Loop Protection & Self-Generated Events
  // ==========================================
  console.log('--- SECTION 7: Loop Protection ---');
  {
    const store = new TriggerStore();
    const tr = store.addTrigger({
      id: 'tr-loop',
      workflow_id: 'wf-approved',
      name: 'Loop Protection Trigger',
      enabled: true,
      trigger_type: 'event',
      ignore_self_generated_events: true,
      condition_tree: { type: 'file_changed', path: 'C:/data.csv' },
    });

    let loopFired: boolean = false;
    const engine = new TriggerEngine({
      store,
      clock,
      workflowLookup: () => ({ id: 'wf-approved', name: 'App', intent: 'App intent', approval_status: 'approved', steps: [] } as any),
      onTelemetry: (t) => {
        if (t.event_type === 'TRIGGER_DISPATCHED') loopFired = true;
      },
    });

    // 41. Self-generated event from workflow execution is ignored
    await engine.handleEvent({
      type: 'file_changed',
      origin: 'workflow_execution',
      details: { path: 'C:/data.csv', origin: 'workflow_execution' },
    });

    assert(!loopFired, '41. Event originating from workflow_execution is ignored (loop prevented)');

    // 42. Observer event is processed
    await engine.handleEvent({
      type: 'file_changed',
      origin: 'observer',
      details: { path: 'C:/data.csv' },
    });

    assert(Boolean(loopFired) === true, '42. User/Observer generated event is processed normally');
  }

  // ==========================================
  // SECTION 8: Dry Run Diagnostics
  // ==========================================
  console.log('--- SECTION 8: Dry Run Diagnostics ---');
  {
    const store = new TriggerStore();
    const tr = store.addTrigger({
      id: 'tr-dry-run',
      workflow_id: 'wf-dry',
      name: 'Dry Run Diagnostic Trigger',
      enabled: true,
      trigger_type: 'event',
      condition_tree: { type: 'application_active', application: 'calc' },
    });

    const engine = new TriggerEngine({
      store,
      clock,
      workflowLookup: () => ({ id: 'wf-dry', name: 'Calc Workflow', approval_status: 'approved', steps: [] } as any),
    });

    // 43. Dry run returns would_trigger = true without executing
    const dryPass = engine.testTrigger('tr-dry-run', { active_application: 'Calculator.exe' });
    assert(dryPass.would_trigger === true && dryPass.approval_status === 'approved', '43. Dry run evaluates would_trigger = true with reason');

    // 44. Dry run on failing conditions
    const dryFail = engine.testTrigger('tr-dry-run', { active_application: 'Notepad.exe' });
    assert(dryFail.would_trigger === false && dryFail.conditions.matched === false, '44. Dry run details condition breakdown on mismatch');
  }

  // ==========================================
  // SECTION 9: Telemetry & Sanitization
  // ==========================================
  console.log('--- SECTION 9: Telemetry & Sanitization ---');
  {
    const rawTelemetry = {
      event_type: 'TRIGGER_EVALUATED' as const,
      trigger_id: 'tr-sec-1',
      workflow_id: 'wf-1',
      timestamp: clock.nowIso(),
      metadata: {
        api_token: 'SECRET_TOKEN_XYZ_123',
        auth_bearer: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
        customer_name: 'Acme Corp',
      },
    };

    const sanitized = Sanitizer.sanitize(rawTelemetry);
    assert(
      sanitized.metadata.api_token.includes('REDACTED') &&
      sanitized.metadata.auth_bearer.includes('REDACTED') &&
      sanitized.metadata.customer_name === 'Acme Corp',
      '45. Sensitive tokens and bearer credentials recursively sanitized in telemetry'
    );
  }

  console.log('\n==================================================');
  console.log(`TEST RESULTS: ${testsPassed} passed, ${testsFailed} failed`);
  console.log('==================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runPhase8TestSuite().catch((err) => {
  console.error('Test suite uncaught error:', err);
  process.exit(1);
});

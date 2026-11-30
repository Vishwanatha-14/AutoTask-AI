/**
 * AutoTask AI - Native Execution Driver & Windows Desktop Automation Verification Suite
 */

import {
  AppAllowlist,
  ActionRegistry,
  ExecutionSecurityGuard,
  SecurityPolicyEngine,
  SecurityReasonCode,
  ActionRiskLevel,
  WorkflowRunner,
  StepExecutor,
  NativeDriver,
  SimulationDriver,
  ExecutionErrorCategory,
  WorkflowDefinition,
} from '../src/engine/index';
import { SQLiteStorage } from '../src/db/sqliteStorage';

async function runTests() {
  console.log('====================================================');
  console.log(' AutoTask AI - Native Execution & Security Test Suite');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`  ✓ PASS: ${testName}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${testName} ${detail ? `(${detail})` : ''}`);
      failed++;
    }
  }

  // ----------------------------------------------------
  // TEST SECTION 1: Application Allowlist & Shell Defense
  // ----------------------------------------------------
  console.log('\n[1] Windows Desktop Application Allowlist & Injection Defense');
  {
    assert(AppAllowlist.isAllowed('notepad.exe'), 'notepad.exe is allowed');
    assert(AppAllowlist.isAllowed('calc.exe'), 'calc.exe is allowed');
    assert(AppAllowlist.isAllowed('excel.exe'), 'excel.exe is allowed');
    assert(AppAllowlist.isAllowed('msedge.exe'), 'msedge.exe is allowed');
    assert(AppAllowlist.isAllowed('chrome.exe'), 'chrome.exe is allowed');
    assert(AppAllowlist.isAllowed('explorer.exe'), 'explorer.exe is allowed');
    assert(AppAllowlist.isAllowed('C:\\Windows\\System32\\notepad.exe'), 'Full path to notepad.exe is allowed');

    // Forbidden shells & dangerous system utilities
    assert(!AppAllowlist.isAllowed('cmd.exe'), 'cmd.exe is strictly prohibited');
    assert(!AppAllowlist.isAllowed('powershell.exe'), 'powershell.exe is strictly prohibited');
    assert(!AppAllowlist.isAllowed('pwsh.exe'), 'pwsh.exe is strictly prohibited');
    assert(!AppAllowlist.isAllowed('wscript.exe'), 'wscript.exe is strictly prohibited');
    assert(!AppAllowlist.isAllowed('cscript.exe'), 'cscript.exe is strictly prohibited');
    assert(!AppAllowlist.isAllowed('bash.exe'), 'bash.exe is strictly prohibited');
    assert(!AppAllowlist.isAllowed('regedit.exe'), 'regedit.exe is strictly prohibited');
    assert(!AppAllowlist.isAllowed('vssadmin.exe'), 'vssadmin.exe is strictly prohibited');

    // Metacharacter injection attempts
    assert(!AppAllowlist.isAllowed('notepad.exe; calc.exe'), 'Chained command injection is rejected');
    assert(!AppAllowlist.isAllowed('notepad.exe & powershell.exe'), 'Ampersand command injection is rejected');
    assert(!AppAllowlist.isAllowed('notepad.exe | cmd.exe'), 'Pipe command injection is rejected');

    const cleanArgs = AppAllowlist.sanitizeArguments(['--safe-flag', 'valid_file.txt', 'danger;cmd', 'valid_2.txt']);
    assert(cleanArgs.length === 3 && !cleanArgs.includes('danger;cmd'), 'Argument sanitizer strips dangerous injection parameters');
  }

  // ----------------------------------------------------
  // TEST SECTION 2: Action Registry & Schema Validation
  // ----------------------------------------------------
  console.log('\n[2] Action Registry Audit & Parameter Schema Validation');
  {
    const registeredActions = ActionRegistry.listActionNames();
    assert(registeredActions.includes('open_application'), 'open_application is registered');
    assert(registeredActions.includes('focus_window'), 'focus_window is registered');
    assert(registeredActions.includes('click_button'), 'click_button is registered');
    assert(registeredActions.includes('fill_input'), 'fill_input is registered');
    assert(registeredActions.includes('read_ui_state'), 'read_ui_state is registered');
    assert(registeredActions.includes('close_application'), 'close_application is registered');
    assert(registeredActions.includes('delete_file'), 'delete_file is registered');

    // Reject unknown action
    assert(!ActionRegistry.has('arbitrary_bash_exec'), 'Unregistered action is rejected');

    // Schema validation - valid parameters
    const validParams = ActionRegistry.validateParameters('open_application', { application: 'notepad.exe', args: ['doc.txt'] });
    assert(validParams.valid, 'Valid parameters pass schema check');

    // Schema validation - type mismatch
    const invalidType = ActionRegistry.validateParameters('open_application', { application: 12345 as any });
    assert(!invalidType.valid && invalidType.errors.length > 0, 'Type mismatch parameter fails schema check');

    // Verification requirement metadata
    const clickDef = ActionRegistry.get('click_button');
    assert(clickDef !== undefined && clickDef.riskLevel === ActionRiskLevel.LOW, 'click_button has LOW risk level');

    const deleteDef = ActionRegistry.get('delete_file');
    assert(deleteDef !== undefined && deleteDef.requiresConfirmation === true, 'delete_file requires explicit confirmation');
  }

  // ----------------------------------------------------
  // TEST SECTION 3: Multi-Layer Execution Security Guard
  // ----------------------------------------------------
  console.log('\n[3] Defense-In-Depth Execution Security Guard Validation');
  {
    const guard = new ExecutionSecurityGuard();

    // 1. Emergency Stop Check
    const emDecision = guard.verifyPreExecution('click_button', 'Submit Button', {}, { isEmergencyStop: true });
    assert(!emDecision.allowed && emDecision.reason_code === SecurityReasonCode.EMERGENCY_STOP_ACTIVE, 'Security Guard blocks on Emergency Stop');

    // 2. Paused State Check
    const pauseDecision = guard.verifyPreExecution('click_button', 'Submit Button', {}, { isPaused: true });
    assert(!pauseDecision.allowed && pauseDecision.reason_code === SecurityReasonCode.AGENT_PAUSED, 'Security Guard blocks on Agent Paused');

    // 3. Action Allowlist Check
    const unlistedDecision = guard.verifyPreExecution('spawn_shell_process', 'Terminal', {});
    assert(!unlistedDecision.allowed && unlistedDecision.reason_code === SecurityReasonCode.ACTION_NOT_ALLOWED, 'Security Guard blocks unlisted action');

    // 4. Prohibited Application Launch Check
    const badAppDecision = guard.verifyPreExecution('open_application', 'cmd.exe', { application: 'cmd.exe' });
    assert(!badAppDecision.allowed, 'Security Guard blocks launching unauthorized cmd.exe');

    // 5. Path Traversal & Sandbox Check
    const badPathDecision = guard.verifyPreExecution('delete_file', 'Target File', { file_path: 'C:/Windows/System32/drivers/etc/hosts', confirmed: true });
    assert(!badPathDecision.allowed, 'Security Guard blocks destructive actions outside allowed sandbox');

    // 6. Workflow Approval Check
    const unapprovedDecision = guard.verifyPreExecution('click_button', 'Submit', {}, { workflowApprovalStatus: 'pending' });
    assert(!unapprovedDecision.allowed && unapprovedDecision.reason_code === SecurityReasonCode.WORKFLOW_NOT_APPROVED, 'Security Guard blocks unapproved workflow');

    // 7. Confirmation Requirement for High Risk
    const unconfirmedDelete = guard.verifyPreExecution('delete_file', 'File', { file_path: 'C:/temp/report_draft.csv' }, { userConfirmed: false });
    assert(!unconfirmedDelete.allowed && unconfirmedDelete.reason_code === SecurityReasonCode.ACTION_CONFIRMATION_REQUIRED, 'Security Guard blocks unconfirmed high-risk action');

    // 8. Legitimate Compliant Action
    const allowedDecision = guard.verifyPreExecution('open_application', 'Notepad', { application: 'notepad.exe' }, { workflowApprovalStatus: 'approved' });
    assert(allowedDecision.allowed && allowedDecision.reason_code === SecurityReasonCode.ALLOWED, 'Security Guard permits legitimate allowed action');
  }

  // ----------------------------------------------------
  // TEST SECTION 4: NativeDriver vs SimulationDriver Separation
  // ----------------------------------------------------
  console.log('\n[4] Execution Driver Separation & Result Semantics');
  {
    const simDriver = new SimulationDriver();
    assert(simDriver.name === 'simulation', 'SimulationDriver name is simulation');

    const nativeDriver = new NativeDriver();
    assert(nativeDriver.name === 'native', 'NativeDriver name is native');

    // Test simulation driver execution
    const simResult = await simDriver.execute('click_button', 'Test Button', {}, 5000);
    assert(simResult.status === 'success', 'SimulationDriver returns success in simulation mode');

    // Test native driver on host platform
    const nativeResult = await nativeDriver.execute('open_application', 'notepad.exe', { application: 'notepad.exe' }, 5000);
    if (process.platform === 'win32') {
      assert(nativeResult.status === 'success', 'NativeDriver executes on Windows');
    } else {
      assert(
        nativeResult.status === 'native_api_error' && nativeResult.details === 'UNSUPPORTED_PLATFORM',
        'NativeDriver does NOT silently fall back to simulation on non-Windows host and returns UNSUPPORTED_PLATFORM'
      );
    }
  }

  // ----------------------------------------------------
  // TEST SECTION 5: End-to-End Workflow Execution
  // ----------------------------------------------------
  console.log('\n[5] End-to-End Workflow Execution & Circuit Breakers');
  {
    const runner = new WorkflowRunner('simulation');

    const sampleWorkflow: WorkflowDefinition = {
      id: 'wf-test-001',
      name: 'Smoke Test Automation Workflow',
      intent: 'Execute non-destructive workflow steps in simulation mode',
      approval_status: 'approved',
      steps: [
        {
          id: 'step-1',
          workflow_id: 'wf-test-001',
          step_order: 1,
          action_name: 'open_application',
          target_element: 'notepad.exe',
          parameters: { application: 'notepad.exe' },
          expected_result: 'Notepad opened',
          verification_type: 'schema_validation',
          timeout_sec: 10,
        },
        {
          id: 'step-2',
          workflow_id: 'wf-test-001',
          step_order: 2,
          action_name: 'fill_input',
          target_element: 'Editor Content',
          parameters: { text: 'Automated test note content.', control_name: 'Editor Content' },
          expected_result: 'Text entered',
          verification_type: 'schema_validation',
          timeout_sec: 10,
        },
        {
          id: 'step-3',
          workflow_id: 'wf-test-001',
          step_order: 3,
          action_name: 'read_ui_state',
          target_element: 'Editor Content',
          parameters: { control_name: 'Editor Content' },
          expected_result: 'UI State read',
          verification_type: 'schema_validation',
          timeout_sec: 10,
        },
      ],
    };

    let stepStarts = 0;
    let stepCompletions = 0;

    const summary = await runner.executeWorkflow(
      sampleWorkflow,
      { isEmergencyStop: () => false, isPaused: () => false },
      {
        onStepStart: () => { stepStarts++; },
        onStepComplete: () => { stepCompletions++; },
      }
    );

    assert(summary.status === 'success', 'Multi-step workflow completes successfully');
    assert(summary.completed_steps === 3, 'All 3 steps executed');
    assert(stepStarts === 3 && stepCompletions === 3, 'Callbacks fired for all steps');
    assert(summary.context.steps['step-1']?.status === 'success', 'Context contains step 1 result');
    assert(summary.context.steps['step-2']?.status === 'success', 'Context contains step 2 result');
    assert(summary.context.steps['step-3']?.status === 'success', 'Context contains step 3 result');

    // Test unapproved workflow rejection
    const unapprovedWf: WorkflowDefinition = {
      ...sampleWorkflow,
      id: 'wf-unapproved',
      approval_status: 'pending',
    };

    const unapprovedSummary = await runner.executeWorkflow(unapprovedWf);
    assert(unapprovedSummary.status === 'failed', 'Unapproved workflow execution is rejected');

    const emptySummary = await runner.executeWorkflow({ ...sampleWorkflow, steps: [] });
    assert(emptySummary.status === 'failed', 'Workflow with no steps is not reported as completed');

    const partialWorkflow: WorkflowDefinition = {
      ...sampleWorkflow,
      id: 'wf-partial',
      steps: sampleWorkflow.steps.slice(0, 2),
    };
    const failingDriver = new SimulationDriver();
    failingDriver.setOverride('fill_input', { shouldFail: true, failAttemptsCount: 1, errorMessage: 'Step failed' });
    const partialSummary = await new WorkflowRunner('simulation', failingDriver).executeWorkflow(partialWorkflow);
    assert(partialSummary.status === 'failed', 'Partial execution is not reported as completed');
    assert(partialSummary.completed_steps === 1 && partialSummary.step_results.length === 2, 'Partial execution preserves step results');

    class ThrowingSimulationDriver extends SimulationDriver {
      override async execute(
        actionName: string,
        targetElement: string,
        parameters: Record<string, any>,
        timeoutMs: number,
        abortSignal?: AbortSignal
      ) {
        if (actionName === 'fill_input') throw new Error('Driver threw during execution');
        return super.execute(actionName, targetElement, parameters, timeoutMs, abortSignal);
      }
    }
    const thrownSummary = await new WorkflowRunner('simulation', new ThrowingSimulationDriver())
      .executeWorkflow(partialWorkflow);
    assert(thrownSummary.status === 'failed', 'Thrown execution error fails the workflow');
    assert(thrownSummary.error?.message === 'Driver threw during execution', 'Thrown execution error is retained in the result');
    assert(thrownSummary.completed_steps === 1, 'Thrown execution error preserves earlier successful steps');
  }

  // ----------------------------------------------------
  // TEST SECTION 6: Run-level Error Count Idempotency
  // ----------------------------------------------------
  {
    const storage = new SQLiteStorage(':memory:');
    const failedRun = {
      id: 'exec-duplicate-result',
      workflow_id: 'wf-test-001',
      execution_status: 'failed',
      total_duration_ms: 10,
      completed_steps: 1,
      total_steps: 2,
      executed_at: new Date().toISOString(),
    };
    storage.saveExecution(failedRun);
    storage.saveExecution(failedRun);
    assert(storage.getExecutionMetrics().failed === 1, 'Duplicate result for one run increments the error count once');

    storage.saveExecution({
      ...failedRun,
      id: 'exec-success',
      execution_status: 'success',
      completed_steps: 2,
      total_steps: 2,
    });
    const metrics = storage.getExecutionMetrics();
    assert(metrics.failed === 1 && metrics.completed === 1, 'Successful run does not increment the error count');
  }

  console.log('\n====================================================');
  console.log(` Test Run Completed: ${passed} Passed, ${failed} Failed`);
  console.log('====================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});

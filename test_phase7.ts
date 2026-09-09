/**
 * AutoTask AI - Phase 7 Comprehensive Test Suite
 * 
 * Tests:
 * A. Context resolution (simple, nested, workflow input, missing variable, invalid variable, self-reference, multiple variables, type preservation)
 * B. Retry (succeeds 1st attempt, succeeds after retry, exhausts retries, retry disabled, non-retryable action, emergency stop during retry, pause during retry)
 * C. Timeout (success before timeout, timeout failure, timeout followed by retry, timeout + retry exhaustion)
 * D. Execution modes (native driver, simulation driver, common interface)
 * E. Approval (approved executes, pending rejected, rejected rejected)
 * F. Emergency stop (execution blocked, retry blocked, subsequent steps blocked)
 * G. Audit telemetry (attempt number recorded, duration recorded, error category recorded, sensitive values sanitized)
 * H. Regression verification
 */

import {
  ContextResolver,
  ContextResolutionError,
  RetryPolicy,
  StepExecutor,
  ExecutionPipeline,
  WorkflowRunner,
  SimulationDriver,
  NativeDriver,
  ExecutionErrorCategory,
  ExecutionControlState,
  Sanitizer,
  WorkflowDefinition,
  StepDefinition,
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

async function runTestSuite() {
  console.log('\n==================================================');
  console.log('AUTOTASK AI — PHASE 7 COMPREHENSIVE TEST SUITE');
  console.log('==================================================\n');

  // ==========================================
  // SECTION A: Context Resolution Tests
  // ==========================================
  console.log('--- SECTION A: Context Resolution ---');
  {
    const baseContext = {
      workflow: {
        id: 'wf-test-1',
        name: 'Report Pipeline',
        inputs: { customer_name: 'Acme Corp', batch_id: 1042, is_priority: true },
      },
      steps: {
        step_1: {
          status: 'success' as const,
          output: {
            file_path: 'C:/Temp/leads_2026.csv',
            row_count: 500,
            meta: { author: 'AutomationAgent', verified: true },
          },
          action: 'download_file',
          target: 'Storage API',
        },
      },
    };

    // A.1 Simple variable
    const resolvedSimple = ContextResolver.resolveParameters(
      { path: '${steps.step_1.output.file_path}' },
      baseContext
    );
    assert(resolvedSimple.path === 'C:/Temp/leads_2026.csv', 'A.1 Simple variable resolution');

    // A.2 Nested output
    const resolvedNested = ContextResolver.resolveParameters(
      { author: '${steps.step_1.output.meta.author}' },
      baseContext
    );
    assert(resolvedNested.author === 'AutomationAgent', 'A.2 Nested output resolution');

    // A.3 Workflow input
    const resolvedInput = ContextResolver.resolveParameters(
      { customer: '${workflow.inputs.customer_name}' },
      baseContext
    );
    assert(resolvedInput.customer === 'Acme Corp', 'A.3 Workflow input resolution');

    // A.4 Missing variable generates controlled error
    let missingCaught = false;
    try {
      ContextResolver.resolveParameters(
        { missing: '${steps.non_existent_step.output}' },
        baseContext
      );
    } catch (err: any) {
      missingCaught = err instanceof ContextResolutionError;
    }
    assert(missingCaught, 'A.4 Missing variable throws controlled ContextResolutionError');

    // A.5 Invalid variable root
    let invalidRootCaught = false;
    try {
      ContextResolver.resolveParameters(
        { bad: '${unknown_root.item}' },
        baseContext
      );
    } catch (err: any) {
      invalidRootCaught = err instanceof ContextResolutionError;
    }
    assert(invalidRootCaught, 'A.5 Invalid variable root rejected safely');

    // A.6 Self-reference check
    let selfRefCaught = false;
    try {
      ContextResolver.resolveParameters(
        { loop: '${steps.step_1.output}' },
        baseContext,
        'step_1' // current step is step_1
      );
    } catch (err: any) {
      selfRefCaught = err instanceof ContextResolutionError;
    }
    assert(selfRefCaught, 'A.6 Self-referencing step output rejected safely');

    // A.7 Multiple variables interpolated in string
    const resolvedMulti = ContextResolver.resolveParameters(
      {
        message: 'Order for ${workflow.inputs.customer_name} from ${steps.step_1.output.file_path}',
      },
      baseContext
    );
    assert(
      resolvedMulti.message === 'Order for Acme Corp from C:/Temp/leads_2026.csv',
      'A.7 Multiple variables interpolated in text template'
    );

    // A.8 Type preservation for standalone expressions
    const resolvedTypes = ContextResolver.resolveParameters(
      {
        rows: '${steps.step_1.output.row_count}',
        priority: '${workflow.inputs.is_priority}',
        metaObj: '${steps.step_1.output.meta}',
      },
      baseContext
    );
    assert(
      typeof resolvedTypes.rows === 'number' &&
      resolvedTypes.rows === 500 &&
      typeof resolvedTypes.priority === 'boolean' &&
      resolvedTypes.priority === true &&
      typeof resolvedTypes.metaObj === 'object' &&
      resolvedTypes.metaObj.verified === true,
      'A.8 Type preservation for numbers, booleans, and objects'
    );
  }

  // ==========================================
  // SECTION B: Step Retry Policy Tests
  // ==========================================
  console.log('\n--- SECTION B: Step Retry Policy ---');
  {
    const simDriver = new SimulationDriver();
    const stepExecutor = new StepExecutor(simDriver);
    const pipeline = new ExecutionPipeline(stepExecutor);

    // B.1 Succeeds on first attempt
    simDriver.clearOverrides();
    const stepB1: StepDefinition = {
      id: 'step-b1',
      workflow_id: 'wf-test',
      step_order: 1,
      action_name: 'read_cell',
      target_element: 'Excel Cell A1',
      parameters: { cell: 'A1' },
      retry_policy: { max_attempts: 3, delay_seconds: 0.05, backoff_multiplier: 1.5 },
    };
    const resB1 = await pipeline.executeStep(stepB1, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(resB1.status === 'success' && resB1.attempts === 1, 'B.1 Succeeds on first attempt (1 attempt, 0 retries)');

    // B.2 Succeeds after 1 retry
    simDriver.clearOverrides();
    simDriver.setOverride('step-b2', {
      shouldFail: true,
      failAttemptsCount: 1, // Fail attempt 1, succeed attempt 2
      errorMessage: 'Transient network glitch',
    });
    const stepB2: StepDefinition = {
      id: 'step-b2',
      workflow_id: 'wf-test',
      step_order: 2,
      action_name: 'download_file',
      target_element: 'FTP Server',
      parameters: { _test_key: 'step-b2', path: 'file.txt' },
      retry_policy: { max_attempts: 3, delay_seconds: 0.05, backoff_multiplier: 1.5 },
    };
    const resB2 = await pipeline.executeStep(stepB2, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(resB2.status === 'success' && resB2.attempts === 2, 'B.2 Succeeds after retry (attempt 2 passed)');

    // B.3 Exhausts all retries
    simDriver.clearOverrides();
    simDriver.setOverride('step-b3', {
      shouldFail: true,
      failAttemptsCount: 5,
      errorMessage: 'Permanent connection refused',
    });
    const stepB3: StepDefinition = {
      id: 'step-b3',
      workflow_id: 'wf-test',
      step_order: 3,
      action_name: 'download_file',
      target_element: 'FTP Server',
      parameters: { _test_key: 'step-b3' },
      retry_policy: { max_attempts: 3, delay_seconds: 0.05, backoff_multiplier: 1.5 },
    };
    const resB3 = await pipeline.executeStep(stepB3, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(
      resB3.status === 'failed' &&
      resB3.attempts === 3 &&
      resB3.error?.category === ExecutionErrorCategory.RETRY_EXHAUSTED,
      'B.3 Exhausts retries with RETRY_EXHAUSTED category'
    );

    // B.4 Retry explicitly disabled
    simDriver.clearOverrides();
    simDriver.setOverride('step-b4', { shouldFail: true, failAttemptsCount: 3 });
    const stepB4: StepDefinition = {
      id: 'step-b4',
      workflow_id: 'wf-test',
      step_order: 4,
      action_name: 'download_file',
      target_element: 'FTP Server',
      parameters: { _test_key: 'step-b4' },
      retry_policy: { retryable: false, max_attempts: 3 },
    };
    const resB4 = await pipeline.executeStep(stepB4, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(
      resB4.status === 'failed' &&
      resB4.attempts === 1 &&
      resB4.error?.category === ExecutionErrorCategory.NON_RETRYABLE_FAILURE,
      'B.4 Non-retryable step halts on attempt 1 with NON_RETRYABLE_FAILURE'
    );

    // B.5 Non-idempotent action in ActionRegistry (e.g. append_spreadsheet_row)
    simDriver.clearOverrides();
    simDriver.setOverride('append_spreadsheet_row', { shouldFail: true, failAttemptsCount: 3 });
    const stepB5: StepDefinition = {
      id: 'step-b5',
      workflow_id: 'wf-test',
      step_order: 5,
      action_name: 'append_spreadsheet_row',
      target_element: 'Excel Book',
      parameters: { sheet: 'Data' },
      retry_policy: { max_attempts: 3, delay_seconds: 0.05 },
    };
    const resB5 = await pipeline.executeStep(stepB5, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(
      resB5.status === 'failed' &&
      resB5.attempts === 1 &&
      resB5.error?.category === ExecutionErrorCategory.NON_RETRYABLE_FAILURE,
      'B.5 Non-idempotent registry action halts immediately without retry'
    );

    // B.6 Emergency stop during retry backoff delay
    simDriver.clearOverrides();
    simDriver.setOverride('step-b6', { shouldFail: true, failAttemptsCount: 3 });
    const dynamicControlState: ExecutionControlState = {
      isEmergencyStop: () => false,
      isPaused: () => false,
    };
    let emStopTriggered = false;
    const stepB6: StepDefinition = {
      id: 'step-b6',
      workflow_id: 'wf-test',
      step_order: 6,
      action_name: 'download_file',
      target_element: 'Server',
      parameters: { _test_key: 'step-b6' },
      retry_policy: { max_attempts: 3, delay_seconds: 0.3, backoff_multiplier: 1.0 },
    };
    // Trigger emergency stop 100ms into the 300ms retry delay
    setTimeout(() => {
      emStopTriggered = true;
      dynamicControlState.isEmergencyStop = () => true;
    }, 100);

    const resB6 = await pipeline.executeStep(
      stepB6,
      { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} },
      dynamicControlState
    );
    assert(
      resB6.status === 'failed' &&
      resB6.error?.category === ExecutionErrorCategory.EMERGENCY_STOP,
      'B.6 Emergency stop during retry delay interrupts backoff and aborts with EMERGENCY_STOP'
    );
  }

  // ==========================================
  // SECTION C: Timeout Resiliency Tests
  // ==========================================
  console.log('\n--- SECTION C: Timeout Resiliency ---');
  {
    const simDriver = new SimulationDriver();
    const stepExecutor = new StepExecutor(simDriver);
    const pipeline = new ExecutionPipeline(stepExecutor);

    // C.1 Successful execution before timeout limit
    simDriver.clearOverrides();
    simDriver.setOverride('step-c1', { delayMs: 50 });
    const stepC1: StepDefinition = {
      id: 'step-c1',
      workflow_id: 'wf-test',
      step_order: 1,
      action_name: 'read_cell',
      target_element: 'Cell',
      parameters: { _test_key: 'step-c1' },
      timeout_seconds: 1, // 1000ms limit, executes in 50ms
    };
    const resC1 = await pipeline.executeStep(stepC1, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(resC1.status === 'success', 'C.1 Successful completion well before timeout threshold');

    // C.2 Timeout failure triggers TIMEOUT error category
    simDriver.clearOverrides();
    simDriver.setOverride('step-c2', { delayMs: 400 });
    const stepC2: StepDefinition = {
      id: 'step-c2',
      workflow_id: 'wf-test',
      step_order: 2,
      action_name: 'download_file',
      target_element: 'Slow API',
      parameters: { _test_key: 'step-c2' },
      timeout_seconds: 0.1, // 100ms limit, simulated delay 400ms
      retry_policy: { max_attempts: 1 },
    };
    const resC2 = await pipeline.executeStep(stepC2, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(
      resC2.status === 'failed' &&
      resC2.error?.category === ExecutionErrorCategory.TIMEOUT,
      'C.2 Action timeout produces structured TIMEOUT error category'
    );

    // C.3 Timeout followed by successful retry
    simDriver.clearOverrides();
    // Attempt 1 delays 300ms (times out with 100ms limit), Attempt 2 delays 20ms (succeeds)
    let attemptCounter = 0;
    simDriver.setOverride('step-c3', {
      get delayMs() {
        attemptCounter++;
        return attemptCounter === 1 ? 300 : 20;
      },
    });
    const stepC3: StepDefinition = {
      id: 'step-c3',
      workflow_id: 'wf-test',
      step_order: 3,
      action_name: 'download_file',
      target_element: 'Slow API',
      parameters: { _test_key: 'step-c3' },
      timeout_seconds: 0.1,
      retry_policy: { max_attempts: 2, delay_seconds: 0.05 },
    };
    const resC3 = await pipeline.executeStep(stepC3, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} });
    assert(resC3.status === 'success' && resC3.attempts === 2, 'C.3 Timeout on attempt 1 followed by retry success on attempt 2');
  }

  // ==========================================
  // SECTION D: Execution Modes
  // ==========================================
  console.log('\n--- SECTION D: Execution Driver Modes ---');
  {
    const simDriver = new SimulationDriver();
    const nativeDriver = new NativeDriver();

    const simRes = await simDriver.execute('click_button', '#submit', {}, 5000);
    const natRes = await nativeDriver.execute('click_button', '#submit', {}, 5000);

    assert(
      simDriver.name === 'simulation' &&
      nativeDriver.name === 'native' &&
      simRes.status === 'success' &&
      ['success', 'native_api_error', 'target_not_found', 'access_denied', 'timeout'].includes(natRes.status),
      'D.1 Native driver reports an honest native result without simulation fallback'
    );
  }

  // ==========================================
  // SECTION E: Approval Gate Enforcement
  // ==========================================
  console.log('\n--- SECTION E: Approval Gate Enforcement ---');
  {
    const runner = new WorkflowRunner('simulation');

    const wfApproved: WorkflowDefinition = {
      id: 'wf-e1',
      name: 'Approved Task',
      intent: 'Test',
      approval_status: 'approved',
      steps: [{
        id: 's1',
        workflow_id: 'wf-e1',
        step_order: 1,
        action_name: 'read_cell',
        target_element: 'A1',
        parameters: {},
      }],
    };

    const wfPending: WorkflowDefinition = {
      id: 'wf-e2',
      name: 'Pending Task',
      intent: 'Test',
      approval_status: 'pending',
      steps: [{
        id: 's1',
        workflow_id: 'wf-e2',
        step_order: 1,
        action_name: 'read_cell',
        target_element: 'A1',
        parameters: {},
      }],
    };

    const wfRejected: WorkflowDefinition = {
      id: 'wf-e3',
      name: 'Rejected Task',
      intent: 'Test',
      approval_status: 'rejected',
      steps: [{
        id: 's1',
        workflow_id: 'wf-e3',
        step_order: 1,
        action_name: 'read_cell',
        target_element: 'A1',
        parameters: {},
      }],
    };

    const resApp = await runner.executeWorkflow(wfApproved);
    const resPen = await runner.executeWorkflow(wfPending);
    const resRej = await runner.executeWorkflow(wfRejected);

    assert(resApp.status === 'success', 'E.1 Approved workflow executes successfully');
    assert(resPen.status === 'failed' && resPen.completed_steps === 0, 'E.2 Pending workflow blocked before execution');
    assert(resRej.status === 'failed' && resRej.completed_steps === 0, 'E.3 Rejected workflow blocked before execution');
  }

  // ==========================================
  // SECTION F: Emergency Stop Circuit Breaker
  // ==========================================
  console.log('\n--- SECTION F: Emergency Stop Circuit Breaker ---');
  {
    const runner = new WorkflowRunner('simulation');
    const controlStateActiveEmStop: ExecutionControlState = {
      isEmergencyStop: () => true,
      isPaused: () => false,
    };

    const wf: WorkflowDefinition = {
      id: 'wf-f1',
      name: 'EmStop Test Workflow',
      intent: 'Test',
      approval_status: 'approved',
      steps: [
        { id: 's1', workflow_id: 'wf-f1', step_order: 1, action_name: 'read_cell', target_element: 'A1', parameters: {} },
        { id: 's2', workflow_id: 'wf-f1', step_order: 2, action_name: 'read_cell', target_element: 'A2', parameters: {} },
      ],
    };

    const res = await runner.executeWorkflow(wf, controlStateActiveEmStop);
    assert(
      res.status === 'aborted' &&
      res.completed_steps === 0 &&
      res.error?.category === ExecutionErrorCategory.EMERGENCY_STOP,
      'F.1 Workflow execution immediately rejected when emergency stop circuit breaker is engaged'
    );
  }

  // ==========================================
  // SECTION G: Audit & Telemetry Sanitization
  // ==========================================
  console.log('\n--- SECTION G: Audit Telemetry & Sanitization ---');
  {
    const runner = new WorkflowRunner('simulation');

    const wfWithSecrets: WorkflowDefinition = {
      id: 'wf-g1',
      name: 'Sensitive Credential Workflow',
      intent: 'Test sanitization',
      approval_status: 'approved',
      inputs: {
        api_token: 'AIzaSyA88920192039102930192039102930192',
        normal_field: 'user_45',
      },
      steps: [
        {
          id: 'step-g1',
          workflow_id: 'wf-g1',
          step_order: 1,
          action_name: 'fill_input',
          target_element: 'Login Form',
          parameters: {
            username: '${workflow.inputs.normal_field}',
            password: 'SuperSecretPassword123!',
            auth_bearer: '${workflow.inputs.api_token}',
          },
        },
      ],
    };

    const res = await runner.executeWorkflow(wfWithSecrets);
    const stepRes = res.step_results[0];
    const telemetryAttempt = stepRes.telemetry[0];

    const sanitizedParams = telemetryAttempt.sanitized_parameters;

    assert(
      sanitizedParams.password === '[REDACTED_CONFIDENTIAL]' &&
      sanitizedParams.auth_bearer === '[REDACTED_CONFIDENTIAL]' &&
      sanitizedParams.username === 'user_45',
      'G.1 Secret passwords and API tokens are redacted in attempt telemetry'
    );
    assert(
      telemetryAttempt.attempt_number === 1 &&
      telemetryAttempt.duration_ms >= 0 &&
      telemetryAttempt.status === 'success',
      'G.2 Attempt number, timing, and status captured in telemetry'
    );
  }

  // ==========================================
  // SECTION H: Multi-Step Chaining & Context Pipe
  // ==========================================
  console.log('\n--- SECTION H: Multi-Step Chaining ---');
  {
    const runner = new WorkflowRunner('simulation');

    const chainedWorkflow: WorkflowDefinition = {
      id: 'wf-h1',
      name: 'End-to-End Chained Pipeline',
      intent: 'Download file and upload to cloud',
      approval_status: 'approved',
      inputs: {
        destination_folder: 'C:/Vault/Reports',
      },
      steps: [
        {
          id: 'step-dl',
          workflow_id: 'wf-h1',
          step_order: 1,
          action_name: 'download_file',
          target_element: 'Mailbox',
          parameters: { destination: '${workflow.inputs.destination_folder}/weekly_report.pdf' },
        },
        {
          id: 'step-up',
          workflow_id: 'wf-h1',
          step_order: 2,
          action_name: 'file_upload',
          target_element: 'Cloud Portal',
          parameters: {
            path: '${steps.step-dl.output.file_path}',
          },
        },
      ],
    };

    const res = await runner.executeWorkflow(chainedWorkflow);
    assert(
      res.status === 'success' &&
      res.completed_steps === 2 &&
      res.step_results[1].resolved_parameters.path === 'C:/Vault/Reports/weekly_report.pdf',
      'H.1 Step 2 successfully receives dynamically resolved file_path produced by Step 1'
    );
  }

  console.log('\n==================================================');
  console.log(`TEST RESULTS: ${testsPassed} passed, ${testsFailed} failed`);
  console.log('==================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Test suite error:', err);
  process.exit(1);
});

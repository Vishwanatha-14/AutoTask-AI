/**
 * AutoTask AI - Phase 7-9 Execution Engine Types & Error Categories
 */

export enum ExecutionErrorCategory {
  ACTION_FAILED = 'ACTION_FAILED',
  TIMEOUT = 'TIMEOUT',
  VERIFICATION_FAILED = 'VERIFICATION_FAILED',
  INVALID_PARAMETER = 'INVALID_PARAMETER',
  VARIABLE_RESOLUTION_FAILED = 'VARIABLE_RESOLUTION_FAILED',
  RETRY_EXHAUSTED = 'RETRY_EXHAUSTED',
  EMERGENCY_STOP = 'EMERGENCY_STOP',
  EXECUTION_PAUSED = 'EXECUTION_PAUSED',
  NON_RETRYABLE_FAILURE = 'NON_RETRYABLE_FAILURE',
  SECURITY_POLICY_VIOLATION = 'SECURITY_POLICY_VIOLATION',
}

export interface StepRetryConfig {
  max_attempts?: number;       // e.g. 3 (1 initial + 2 retries)
  delay_seconds?: number;      // e.g. 1
  backoff_multiplier?: number; // e.g. 2.0
  retryable?: boolean;         // default true for idempotent actions
}

export interface StepDefinition {
  id: string;
  workflow_id: string;
  step_order: number;
  action_name: string;
  target_element: string;
  parameters: Record<string, any>;
  expected_result?: string;
  verification_type?: string;
  timeout_sec?: number;
  timeout_seconds?: number;
  retry_policy?: StepRetryConfig;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  intent: string;
  frequency?: number;
  success_rate?: number;
  confidence_score?: number;
  risk_level?: 'low' | 'medium' | 'high';
  approval_status: 'pending' | 'approved' | 'rejected' | 'ignored';
  trigger_type?: string;
  trigger_config?: Record<string, any>;
  inputs?: Record<string, any>;
  created_at?: string;
  steps: StepDefinition[];
}

export interface StepAttemptTelemetry {
  attempt_number: number;
  start_time: string;
  end_time: string;
  duration_ms: number;
  status: 'success' | 'failed';
  error_category?: ExecutionErrorCategory;
  error_message?: string;
  sanitized_parameters?: Record<string, any>;
  sanitized_output?: any;
}

export interface StepExecutionResult {
  step_id: string;
  step_order: number;
  action: string;
  target: string;
  status: 'success' | 'failed';
  duration_ms: number;
  attempts: number;
  output: any;
  resolved_parameters: Record<string, any>;
  error: {
    category: ExecutionErrorCategory;
    message: string;
    attempt: number;
  } | null;
  verification: {
    status: 'passed' | 'failed' | 'skipped';
    details?: string;
  };
  telemetry: StepAttemptTelemetry[];
}

export interface WorkflowExecutionContext {
  workflow: {
    id: string;
    name: string;
    inputs: Record<string, any>;
  };
  steps: Record<string, {
    status: 'success' | 'failed';
    output: any;
    action: string;
    target: string;
  }>;
}

export interface ExecutionDriverResult {
  status: 'success' | 'failed';
  output: any;
  error?: string;
  details?: string;
}

export interface IExecutionDriver {
  name: string;
  execute(
    actionName: string,
    targetElement: string,
    parameters: Record<string, any>,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<ExecutionDriverResult>;
}

export interface ExecutionControlState {
  isEmergencyStop(): boolean;
  isPaused(): boolean;
}

/**
 * AutoTask AI - Workflow Runner
 * 
 * Coordinates multi-step workflow execution, context chaining, and lifecycle hooks.
 */

import {
  WorkflowDefinition,
  StepExecutionResult,
  WorkflowExecutionContext,
  ExecutionErrorCategory,
  ExecutionControlState,
  IExecutionDriver,
} from './types';
import { StepExecutor } from './stepExecutor';
import { ExecutionPipeline } from './executionPipeline';
import { SimulationDriver } from './drivers/simulationDriver';
import { NativeDriver } from './drivers/nativeDriver';

export interface WorkflowExecutionSummary {
  execution_id: string;
  workflow_id: string;
  workflow_name: string;
  status: 'success' | 'failed' | 'aborted';
  total_duration_ms: number;
  total_steps: number;
  completed_steps: number;
  step_results: StepExecutionResult[];
  error?: {
    failed_step_id: string;
    failed_step_order: number;
    category: ExecutionErrorCategory;
    message: string;
  };
  context: WorkflowExecutionContext;
}

export interface WorkflowRunnerCallbacks {
  onStepStart?: (stepOrder: number, action: string, target: string) => void;
  onStepComplete?: (result: StepExecutionResult) => void;
  onWorkflowComplete?: (summary: WorkflowExecutionSummary) => void;
}

export class WorkflowRunner {
  private pipeline: ExecutionPipeline;
  private stepExecutor: StepExecutor;
  private driver: IExecutionDriver;

  constructor(mode: 'simulation' | 'native' = 'native', customDriver?: IExecutionDriver) {
    if (customDriver) {
      this.driver = customDriver;
    } else {
      this.driver = mode === 'native' ? new NativeDriver() : new SimulationDriver();
    }
    this.stepExecutor = new StepExecutor(this.driver);
    this.pipeline = new ExecutionPipeline(this.stepExecutor);
  }

  public getDriver(): IExecutionDriver {
    return this.driver;
  }

  public setDriver(driver: IExecutionDriver): void {
    this.driver = driver;
    this.stepExecutor.setDriver(driver);
  }

  /**
   * Executes a workflow definition with context piping across steps
   */
  public async executeWorkflow(
    workflow: WorkflowDefinition,
    controlState?: ExecutionControlState,
    callbacks?: WorkflowRunnerCallbacks
  ): Promise<WorkflowExecutionSummary> {
    const startTime = Date.now();
    const executionId = `exec-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    // 1. Approval Gate Enforcement
    if (workflow.approval_status !== 'approved') {
      const summary: WorkflowExecutionSummary = {
        execution_id: executionId,
        workflow_id: workflow.id,
        workflow_name: workflow.name,
        status: 'failed',
        total_duration_ms: 0,
        total_steps: workflow.steps.length,
        completed_steps: 0,
        step_results: [],
        error: {
          failed_step_id: 'none',
          failed_step_order: 0,
          category: ExecutionErrorCategory.NON_RETRYABLE_FAILURE,
          message: `Execution blocked: Workflow '${workflow.name}' is not approved (status: '${workflow.approval_status}').`,
        },
        context: {
          workflow: { id: workflow.id, name: workflow.name, inputs: workflow.inputs || {} },
          steps: {},
        },
      };
      callbacks?.onWorkflowComplete?.(summary);
      return summary;
    }

    // 2. Emergency Stop Circuit Breaker Check
    if (controlState?.isEmergencyStop()) {
      const summary: WorkflowExecutionSummary = {
        execution_id: executionId,
        workflow_id: workflow.id,
        workflow_name: workflow.name,
        status: 'aborted',
        total_duration_ms: 0,
        total_steps: workflow.steps.length,
        completed_steps: 0,
        step_results: [],
        error: {
          failed_step_id: 'none',
          failed_step_order: 0,
          category: ExecutionErrorCategory.EMERGENCY_STOP,
          message: 'Execution rejected: Emergency stop circuit breaker is active.',
        },
        context: {
          workflow: { id: workflow.id, name: workflow.name, inputs: workflow.inputs || {} },
          steps: {},
        },
      };
      callbacks?.onWorkflowComplete?.(summary);
      return summary;
    }

    // 3. Initialize Runtime Context
    const context: WorkflowExecutionContext = {
      workflow: {
        id: workflow.id,
        name: workflow.name,
        inputs: workflow.inputs || {},
      },
      steps: {},
    };

    const stepResults: StepExecutionResult[] = [];
    const sortedSteps = [...workflow.steps].sort((a, b) => a.step_order - b.step_order);
    let failureInfo: WorkflowExecutionSummary['error'] | undefined;

    if (sortedSteps.length === 0) {
      failureInfo = {
        failed_step_id: 'none',
        failed_step_order: 0,
        category: ExecutionErrorCategory.NON_RETRYABLE_FAILURE,
        message: 'Workflow contains no steps to execute.',
      };
    }

    // 4. Sequential Step Execution Loop
    for (const step of sortedSteps) {
      // Re-verify circuit breaker before dispatching each step
      if (controlState?.isEmergencyStop()) {
        failureInfo = {
          failed_step_id: step.id,
          failed_step_order: step.step_order,
          category: ExecutionErrorCategory.EMERGENCY_STOP,
          message: 'Execution severed: Emergency stop engaged during workflow loop.',
        };
        break;
      }

      callbacks?.onStepStart?.(step.step_order, step.action_name, step.target_element);

      let stepResult: StepExecutionResult;
      try {
        stepResult = await this.pipeline.executeStep(
          step,
          context,
          controlState,
          workflow.approval_status
        );
      } catch (error) {
        stepResult = {
          step_id: step.id,
          step_order: step.step_order,
          action: step.action_name,
          target: step.target_element,
          status: 'failed',
          outcome: 'FAILED',
          duration_ms: 0,
          attempts: 0,
          output: null,
          resolved_parameters: {},
          error: {
            category: ExecutionErrorCategory.ACTION_FAILED,
            message: error instanceof Error ? error.message : String(error),
            attempt: 0,
          },
          verification: { status: 'failed', details: 'Execution stopped before verification completed.' },
          telemetry: [],
        };
      }
      stepResults.push(stepResult);
      callbacks?.onStepComplete?.(stepResult);

      if (stepResult.status === 'success') {
        // Record step in context by step_id and by step_<order> alias
        const stepContextRecord = {
          status: 'success' as const,
          output: stepResult.output,
          action: step.action_name,
          target: step.target_element,
        };

        context.steps[step.id] = stepContextRecord;
        context.steps[`step_${step.step_order}`] = stepContextRecord;
        if (step.id.startsWith('step-') || step.id.startsWith('step_')) {
          const rawId = step.id.replace(/^step[-_]/, '');
          context.steps[rawId] = stepContextRecord;
        }
      } else {
        // Step failed — halt workflow immediately
        failureInfo = {
          failed_step_id: step.id,
          failed_step_order: step.step_order,
          category: stepResult.error?.category || ExecutionErrorCategory.ACTION_FAILED,
          message: stepResult.error?.message || `Step ${step.step_order} (${step.action_name}) failed.`,
        };
        break;
      }
    }

    const totalDuration = Date.now() - startTime;
    const isOverallSuccess =
      sortedSteps.length > 0 &&
      stepResults.length === sortedSteps.length &&
      !failureInfo &&
      stepResults.every((r) => r.status === 'success');

    const summary: WorkflowExecutionSummary = {
      execution_id: executionId,
      workflow_id: workflow.id,
      workflow_name: workflow.name,
      status: isOverallSuccess ? 'success' : failureInfo?.category === ExecutionErrorCategory.EMERGENCY_STOP ? 'aborted' : 'failed',
      total_duration_ms: totalDuration,
      total_steps: sortedSteps.length,
      completed_steps: stepResults.filter((r) => r.status === 'success').length,
      step_results: stepResults,
      error: failureInfo,
      context,
    };

    callbacks?.onWorkflowComplete?.(summary);
    return summary;
  }
}

/**
 * AutoTask AI - Execution Pipeline (Single Step Lifecycle Coordinator)
 */

import {
  StepDefinition,
  StepExecutionResult,
  StepAttemptTelemetry,
  WorkflowExecutionContext,
  ExecutionErrorCategory,
  ExecutionControlState,
} from './types';
import { ContextResolver, ContextResolutionError } from './contextResolver';
import { StepExecutor } from './stepExecutor';
import { StepVerifier } from './stepVerifier';
import { RetryPolicy } from './retryPolicy';
import { Sanitizer } from './sanitizer';
import { ActionRegistry } from './actionRegistry';
import { IStateProbe } from './verification/types';
import { WindowsStateProbe } from './verification/windowsStateProbe';
import { SimulationStateProbe } from './verification/simulationStateProbe';
import { SimulationDriver } from './drivers/simulationDriver';
import { SafeHealer, HealStrategyName } from './recovery/safeHealer';

export class ExecutionPipeline {
  private stepExecutor: StepExecutor;
  private stateProbe: IStateProbe;

  constructor(stepExecutor: StepExecutor, stateProbe?: IStateProbe) {
    this.stepExecutor = stepExecutor;
    const driver = stepExecutor.getDriver();
    this.stateProbe = stateProbe || (driver instanceof SimulationDriver
      ? new SimulationStateProbe(driver.getStateStore())
      : new WindowsStateProbe(stepExecutor.getSecurityGuard().getPolicyEngine().getConfig().filesystem));
  }

  /**
   * Executes the complete lifecycle of a single workflow step
   */
  public async executeStep(
  step: StepDefinition,
  context: WorkflowExecutionContext,
  controlState?: ExecutionControlState,
  workflowApprovalStatus?: string
  ): Promise<StepExecutionResult> {
    const stepStartTime = Date.now();
    const telemetry: StepAttemptTelemetry[] = [];
    let resolvedParameters: Record<string, any> = {};
    let finalOutput: any = null;
    let finalError: { category: ExecutionErrorCategory; message: string; attempt: number } | null = null;
    let verificationResult: StepExecutionResult['verification'] = {
      status: 'skipped',
      details: '',
    };
    let outcome: StepExecutionResult['outcome'] = 'EXECUTED';
    const recoveryAttempts: string[] = [];

    // 1. Circuit breaker: Check emergency stop / pause before starting step
    if (controlState?.isEmergencyStop()) {
      return {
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
          category: ExecutionErrorCategory.EMERGENCY_STOP,
          message: 'Execution aborted: Emergency stop is active.',
          attempt: 0,
        },
        verification: { status: 'skipped' },
        telemetry: [],
      };
    }

    if (controlState?.isPaused()) {
      return {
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
          category: ExecutionErrorCategory.EXECUTION_PAUSED,
          message: 'Execution halted: Agent learning and execution is paused.',
          attempt: 0,
        },
        verification: { status: 'skipped' },
        telemetry: [],
      };
    }

    // 2. Dynamic parameter resolution
    try {
      resolvedParameters = ContextResolver.resolveParameters(
        step.parameters || {},
        context,
        step.id
      );
    } catch (err: any) {
      const errorMsg = err instanceof ContextResolutionError ? err.message : `Parameter resolution failed: ${err.message}`;
      const totalDuration = Date.now() - stepStartTime;
      return {
        step_id: step.id,
        step_order: step.step_order,
        action: step.action_name,
        target: step.target_element,
        status: 'failed',
        outcome: 'FAILED',
        duration_ms: totalDuration,
        attempts: 0,
        output: null,
        resolved_parameters: {},
        error: {
          category: ExecutionErrorCategory.VARIABLE_RESOLUTION_FAILED,
          message: errorMsg,
          attempt: 0,
        },
        verification: { status: 'skipped' },
        telemetry: [],
      };
    }

    // 3. Retry loop setup
    const timeoutSec = step.timeout_sec || step.timeout_seconds || ActionRegistry.getDefaultTimeout(step.action_name);
    const retryConfig = step.retry_policy;
    const maxAttempts = retryConfig?.max_attempts ?? RetryPolicy.DEFAULT_MAX_ATTEMPTS;

    let currentAttempt = 1;
    let isSuccess = false;
    const usedHealStrategies: HealStrategyName[] = [];

    while (currentAttempt <= maxAttempts) {
      // Re-verify circuit breaker before each attempt
      if (controlState?.isEmergencyStop()) {
        finalError = {
          category: ExecutionErrorCategory.EMERGENCY_STOP,
          message: 'Execution aborted: Emergency stop triggered.',
          attempt: currentAttempt,
        };
        break;
      }

      if (controlState?.isPaused()) {
        finalError = {
          category: ExecutionErrorCategory.EXECUTION_PAUSED,
          message: 'Execution halted: Agent paused.',
          attempt: currentAttempt,
        };
        break;
      }

      const attemptStart = Date.now();
      const controlOptions = {
        isEmergencyStop: controlState?.isEmergencyStop() ?? false,
        isPaused: controlState?.isPaused() ?? false,
        workflowApprovalStatus,
        userConfirmed: controlState?.isUserConfirmed?.() ?? false,
      };
      const filePath = resolvedParameters.file_path || resolvedParameters.path || resolvedParameters.destination;
      const preFileHash = filePath ? (await this.stateProbe.probeFile(filePath)).hash : undefined;
      const attemptResult = await this.stepExecutor.executeAttempt(
        step.action_name,
        step.target_element,
        resolvedParameters,
        timeoutSec,
        controlOptions
      );

      const attemptEnd = Date.now();

      // Record attempt telemetry
      const attemptTelemetryItem: StepAttemptTelemetry = {
        attempt_number: currentAttempt,
        start_time: new Date(attemptStart).toISOString(),
        end_time: new Date(attemptEnd).toISOString(),
        duration_ms: attemptResult.durationMs,
        status: attemptResult.success ? 'success' : 'failed',
        error_category: attemptResult.errorCategory,
        error_message: attemptResult.errorMessage,
        sanitized_parameters: Sanitizer.sanitize(resolvedParameters),
        sanitized_output: Sanitizer.sanitize(attemptResult.output),
      };
      telemetry.push(attemptTelemetryItem);

      if (attemptResult.success) {
        // Step execution succeeded, run verification
        finalOutput = attemptResult.output;
        const verif = await StepVerifier.verify({
          actionName: step.action_name,
          targetElement: step.target_element,
          parameters: resolvedParameters,
          verificationType: step.verification_type,
          expectedResult: step.expected_result,
          verification: step.verification,
          driverOutput: finalOutput,
          preFileHash,
        }, this.stateProbe);
        verificationResult = verif;

        if (verif.status === 'executed_unverified') {
          outcome = 'EXECUTED_UNVERIFIED';
          finalError = {
            category: ExecutionErrorCategory.VERIFICATION_FAILED,
            message: verif.details || 'Action executed without a meaningful postcondition.',
            attempt: currentAttempt,
          };
          break;
        }

        if (verif.status === 'failed') {
          const heal = SafeHealer.nextStrategy(
            usedHealStrategies,
            ExecutionErrorCategory.VERIFICATION_FAILED,
            step.action_name,
            resolvedParameters,
            step.target_element,
            context
          );
          if (heal) {
            usedHealStrategies.push(heal.strategy);
            recoveryAttempts.push(heal.strategy);
            // A healing operation is observable and audited just like a step attempt.
            telemetry.push({
              attempt_number: currentAttempt,
              start_time: new Date().toISOString(),
              end_time: new Date().toISOString(),
              duration_ms: 0,
              status: 'failed',
              sanitized_parameters: Sanitizer.sanitize(heal.parameterPatches),
              heal_strategy: heal.strategy,
            });
            try {
              await RetryPolicy.waitWithCancellation(heal.delayMs, controlState);
              if (heal.strategy === 'wait_and_reprobe') {
                verificationResult = await StepVerifier.verify({
                  actionName: step.action_name, targetElement: step.target_element,
                  parameters: resolvedParameters, verificationType: step.verification_type,
                  expectedResult: step.expected_result, driverOutput: finalOutput, preFileHash,
                  verification: step.verification,
                }, this.stateProbe);
                if (verificationResult.status === 'passed') { isSuccess = true; outcome = 'RECOVERED'; break; }
              } else if (heal.focusTarget) {
                const focus = await this.stepExecutor.executeAttempt(
                  'focus_window', heal.focusTarget.window_title || step.target_element,
                  heal.focusTarget, timeoutSec, controlOptions
                );
                if (!focus.success) {
                  finalError = { category: focus.errorCategory || ExecutionErrorCategory.ACTION_FAILED, message: focus.errorMessage || 'Safe refocus failed.', attempt: currentAttempt };
                  break;
                }
              }
              resolvedParameters = { ...resolvedParameters, ...heal.parameterPatches };
              currentAttempt++;
              continue;
            } catch (waitErr: any) {
              finalError = { category: waitErr.message === 'EMERGENCY_STOP_TRIGGERED' ? ExecutionErrorCategory.EMERGENCY_STOP : ExecutionErrorCategory.EXECUTION_PAUSED, message: waitErr.message, attempt: currentAttempt };
              break;
            }
          }
          // Verification failed on this attempt
          const verifErrorCat = ExecutionErrorCategory.VERIFICATION_FAILED;
          const retryDecision = RetryPolicy.shouldRetry(
            currentAttempt,
            step.action_name,
            verifErrorCat,
            retryConfig
          );

          if (retryDecision.canRetry) {
            const delayMs = RetryPolicy.calculateDelayMs(currentAttempt, retryConfig);
            try {
              await RetryPolicy.waitWithCancellation(delayMs, controlState);
            } catch (waitErr: any) {
              finalError = {
                category: waitErr.message === 'EMERGENCY_STOP_TRIGGERED'
                  ? ExecutionErrorCategory.EMERGENCY_STOP
                  : ExecutionErrorCategory.EXECUTION_PAUSED,
                message: waitErr.message,
                attempt: currentAttempt,
              };
              break;
            }
            currentAttempt++;
            continue;
          } else {
            finalError = {
              category: currentAttempt >= maxAttempts && maxAttempts > 1
                ? ExecutionErrorCategory.RETRY_EXHAUSTED
                : ExecutionErrorCategory.VERIFICATION_FAILED,
              message: verif.details || 'Verification assertion failed.',
              attempt: currentAttempt,
            };
            break;
          }
        }

        // Both execution and verification passed
        isSuccess = true;
        outcome = usedHealStrategies.length > 0 || currentAttempt > 1 ? 'RECOVERED' : 'VERIFIED';
        break;
      } else {
        // Execution attempt failed
        const errCat = attemptResult.errorCategory || ExecutionErrorCategory.ACTION_FAILED;
        const retryDecision = RetryPolicy.shouldRetry(
          currentAttempt,
          step.action_name,
          errCat,
          retryConfig
        );

        if (retryDecision.canRetry) {
          const delayMs = RetryPolicy.calculateDelayMs(currentAttempt, retryConfig);
          try {
            await RetryPolicy.waitWithCancellation(delayMs, controlState);
          } catch (waitErr: any) {
            finalError = {
              category: waitErr.message === 'EMERGENCY_STOP_TRIGGERED'
                ? ExecutionErrorCategory.EMERGENCY_STOP
                : ExecutionErrorCategory.EXECUTION_PAUSED,
              message: waitErr.message,
              attempt: currentAttempt,
            };
            break;
          }
          currentAttempt++;
        } else {
          finalError = {
            category: currentAttempt >= maxAttempts && maxAttempts > 1
              ? ExecutionErrorCategory.RETRY_EXHAUSTED
              : (retryConfig?.retryable === false || !ActionRegistry.isActionRetryable(step.action_name))
                ? ExecutionErrorCategory.NON_RETRYABLE_FAILURE
                : errCat,
            message: attemptResult.errorMessage || `Step execution failed on attempt ${currentAttempt}.`,
            attempt: currentAttempt,
          };
          break;
        }
      }
    }

    const totalDuration = Date.now() - stepStartTime;

    return {
      step_id: step.id,
      step_order: step.step_order,
      action: step.action_name,
      target: step.target_element,
      status: isSuccess ? 'success' : 'failed',
      outcome: isSuccess ? outcome : outcome === 'EXECUTED_UNVERIFIED' ? outcome : 'FAILED',
      duration_ms: totalDuration,
      attempts: telemetry.length,
      output: finalOutput,
      resolved_parameters: resolvedParameters,
      error: isSuccess ? null : finalError,
      verification: {
        ...verificationResult,
        diagnostics: {
          action_attempted: step.action_name,
          verification_attempted: step.verification?.type || step.verification_type || ActionRegistry.getDefaultVerificationType(step.action_name) || 'none',
          verification_result: verificationResult.status,
          recovery_attempted: recoveryAttempts,
          final_result: isSuccess ? outcome : outcome === 'EXECUTED_UNVERIFIED' ? outcome : 'FAILED',
        },
      },
      telemetry,
    };
  }
}

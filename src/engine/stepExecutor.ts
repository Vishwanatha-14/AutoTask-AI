/**
 * AutoTask AI - Step Executor with Defense-in-Depth Execution Security Guard
 * 
 * Executes a single attempt of an action against an execution driver with:
 * - Pre-execution security guard verification
 * - Strict timeout bounds & cancellation
 * - Granular error categorization and status preservation
 */

import {
  IExecutionDriver,
  ExecutionErrorCategory,
  DriverExecutionStatus,
} from './types';
import { ActionRegistry } from './actionRegistry';
import { ExecutionSecurityGuard } from './security/executionSecurityGuard';

export interface SingleAttemptResult {
  success: boolean;
  driverStatus?: DriverExecutionStatus;
  output: any;
  errorCategory?: ExecutionErrorCategory;
  errorMessage?: string;
  durationMs: number;
}

export class StepExecutor {
  private driver: IExecutionDriver;
  private securityGuard: ExecutionSecurityGuard;

  constructor(driver: IExecutionDriver, securityGuard?: ExecutionSecurityGuard) {
    this.driver = driver;
    this.securityGuard = securityGuard || new ExecutionSecurityGuard();
  }

  public getDriver(): IExecutionDriver {
    return this.driver;
  }

  public setDriver(driver: IExecutionDriver): void {
    this.driver = driver;
  }

  public getSecurityGuard(): ExecutionSecurityGuard {
    return this.securityGuard;
  }

  public setSecurityGuard(guard: ExecutionSecurityGuard): void {
    this.securityGuard = guard;
  }

  /**
   * Executes a single attempt of an action with security guarding and timeout monitoring
   */
  public async executeAttempt(
    actionName: string,
    targetElement: string,
    parameters: Record<string, any>,
    timeoutSeconds: number,
    controlOptions: {
      isEmergencyStop?: boolean;
      isPaused?: boolean;
      workflowApprovalStatus?: string;
      userConfirmed?: boolean;
    } = {}
  ): Promise<SingleAttemptResult> {
    const startTime = Date.now();

    const availability = ActionRegistry.getAvailability(actionName);
    if (this.driver.name === 'native' && !availability.available) {
      const durationMs = Date.now() - startTime;
      return {
        success: false,
        driverStatus: availability.status === 'UNSUPPORTED_PLATFORM' ? 'native_api_error' : 'failed',
        output: null,
        errorCategory: availability.status === 'UNSUPPORTED_PLATFORM'
          ? ExecutionErrorCategory.NATIVE_API_ERROR
          : ExecutionErrorCategory.NON_RETRYABLE_FAILURE,
        errorMessage: JSON.stringify({
          action: actionName,
          implementationStatus: availability.status,
          platform: process.platform,
          reason: availability.reason,
          alternative: availability.alternative,
        }),
        durationMs,
      };
    }

    // 1. Execution Security Guard Check (Immediate Pre-Execution Barrier)
    const securityCheck = this.securityGuard.verifyPreExecution(
      actionName,
      targetElement,
      parameters,
      controlOptions
    );

    if (!securityCheck.allowed) {
      const durationMs = Date.now() - startTime;
      const errorCat =
        securityCheck.reason_code === 'EMERGENCY_STOP_ACTIVE'
          ? ExecutionErrorCategory.EMERGENCY_STOP
          : securityCheck.reason_code === 'AGENT_PAUSED'
          ? ExecutionErrorCategory.EXECUTION_PAUSED
          : ExecutionErrorCategory.SECURITY_POLICY_VIOLATION;

      return {
        success: false,
        driverStatus: 'security_blocked',
        output: null,
        errorCategory: errorCat,
        errorMessage: securityCheck.message,
        durationMs,
      };
    }

    const timeoutMs = (timeoutSeconds || ActionRegistry.getDefaultTimeout(actionName)) * 1000;
    const abortController = new AbortController();
    let timeoutTimer: NodeJS.Timeout | null = null;

    try {
      const executionPromise = this.driver.execute(
        actionName,
        targetElement,
        parameters,
        timeoutMs,
        abortController.signal
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutTimer = setTimeout(() => {
          abortController.abort();
          const err = new Error(`Action '${actionName}' timed out after ${timeoutSeconds}s`);
          err.name = 'TimeoutError';
          reject(err);
        }, timeoutMs);
      });

      const driverResult = await Promise.race([executionPromise, timeoutPromise]);

      if (timeoutTimer) clearTimeout(timeoutTimer);
      const durationMs = Date.now() - startTime;

      if (driverResult.status !== 'success') {
        let cat = driverResult.errorCategory;
        if (!cat) {
          switch (driverResult.status) {
            case 'target_not_found':
              cat = ExecutionErrorCategory.TARGET_NOT_FOUND;
              break;
            case 'timeout':
              cat = ExecutionErrorCategory.TIMEOUT;
              break;
            case 'access_denied':
              cat = ExecutionErrorCategory.ACCESS_DENIED;
              break;
            case 'cancelled':
              cat = ExecutionErrorCategory.CANCELLED;
              break;
            case 'verification_failed':
              cat = ExecutionErrorCategory.VERIFICATION_FAILED;
              break;
            case 'security_blocked':
              cat = ExecutionErrorCategory.SECURITY_POLICY_VIOLATION;
              break;
            case 'native_api_error':
              cat = ExecutionErrorCategory.NATIVE_API_ERROR;
              break;
            default:
              cat = ExecutionErrorCategory.ACTION_FAILED;
              break;
          }
        }

        return {
          success: false,
          driverStatus: driverResult.status,
          output: driverResult.output,
          errorCategory: cat,
          errorMessage: driverResult.error || `Action '${actionName}' returned status '${driverResult.status}'.`,
          durationMs,
        };
      }

      return {
        success: true,
        driverStatus: 'success',
        output: driverResult.output,
        durationMs,
      };
    } catch (err: any) {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      const durationMs = Date.now() - startTime;

      if (err.name === 'TimeoutError' || abortController.signal.aborted) {
        return {
          success: false,
          driverStatus: 'timeout',
          output: null,
          errorCategory: ExecutionErrorCategory.TIMEOUT,
          errorMessage: `Action '${actionName}' exceeded attempt timeout limit (${timeoutSeconds}s).`,
          durationMs,
        };
      }

      return {
        success: false,
        driverStatus: 'failed',
        output: null,
        errorCategory: ExecutionErrorCategory.ACTION_FAILED,
        errorMessage: err.message || `Unhandled error during action execution.`,
        durationMs,
      };
    }
  }
}

/**
 * AutoTask AI - Step Executor
 * 
 * Executes a single attempt of an action against an execution driver with strict timeout bounds.
 */

import {
  IExecutionDriver,
  ExecutionErrorCategory,
} from './types';
import { ActionRegistry } from './actionRegistry';

export interface SingleAttemptResult {
  success: boolean;
  output: any;
  errorCategory?: ExecutionErrorCategory;
  errorMessage?: string;
  durationMs: number;
}

export class StepExecutor {
  private driver: IExecutionDriver;

  constructor(driver: IExecutionDriver) {
    this.driver = driver;
  }

  public getDriver(): IExecutionDriver {
    return this.driver;
  }

  public setDriver(driver: IExecutionDriver): void {
    this.driver = driver;
  }

  /**
   * Executes a single attempt of an action with timeout monitoring
   */
  public async executeAttempt(
    actionName: string,
    targetElement: string,
    parameters: Record<string, any>,
    timeoutSeconds: number
  ): Promise<SingleAttemptResult> {
    const startTime = Date.now();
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

      if (driverResult.status === 'failed') {
        return {
          success: false,
          output: driverResult.output,
          errorCategory: ExecutionErrorCategory.ACTION_FAILED,
          errorMessage: driverResult.error || `Action '${actionName}' failed.`,
          durationMs,
        };
      }

      return {
        success: true,
        output: driverResult.output,
        durationMs,
      };
    } catch (err: any) {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      const durationMs = Date.now() - startTime;

      if (err.name === 'TimeoutError' || abortController.signal.aborted) {
        return {
          success: false,
          output: null,
          errorCategory: ExecutionErrorCategory.TIMEOUT,
          errorMessage: `Action '${actionName}' exceeded attempt timeout limit (${timeoutSeconds}s).`,
          durationMs,
        };
      }

      return {
        success: false,
        output: null,
        errorCategory: ExecutionErrorCategory.ACTION_FAILED,
        errorMessage: err.message || `Unhandled error during action execution.`,
        durationMs,
      };
    }
  }
}

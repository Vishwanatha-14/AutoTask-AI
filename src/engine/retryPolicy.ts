/**
 * AutoTask AI - Configurable Step Retry Policy
 */

import { StepRetryConfig, ExecutionErrorCategory, ExecutionControlState } from './types';
import { ActionRegistry } from './actionRegistry';

export class RetryPolicy {
  public static readonly DEFAULT_MAX_ATTEMPTS = 1;
  public static readonly DEFAULT_DELAY_SECONDS = 1;
  public static readonly DEFAULT_BACKOFF_MULTIPLIER = 2.0;

  /**
   * Determines if a step failure can and should be retried.
   */
  public static shouldRetry(
    attempt: number,
    actionName: string,
    errorCategory: ExecutionErrorCategory,
    config?: StepRetryConfig
  ): { canRetry: boolean; reason?: string } {
    // Non-retryable error categories
    if (
      errorCategory === ExecutionErrorCategory.EMERGENCY_STOP ||
      errorCategory === ExecutionErrorCategory.EXECUTION_PAUSED ||
      errorCategory === ExecutionErrorCategory.VARIABLE_RESOLUTION_FAILED ||
      errorCategory === ExecutionErrorCategory.INVALID_PARAMETER ||
      errorCategory === ExecutionErrorCategory.NON_RETRYABLE_FAILURE
    ) {
      return {
        canRetry: false,
        reason: `Failure category '${errorCategory}' is non-retryable.`,
      };
    }

    // Step-level explicit override
    if (config?.retryable === false) {
      return {
        canRetry: false,
        reason: 'Step is explicitly configured as non-retryable (retryable=false).',
      };
    }

    // Check ActionRegistry default idempotency
    if (!ActionRegistry.isActionRetryable(actionName) && config?.retryable !== true) {
      return {
        canRetry: false,
        reason: `Action '${actionName}' is marked non-idempotent in ActionRegistry.`,
      };
    }

    const maxAttempts = config?.max_attempts ?? RetryPolicy.DEFAULT_MAX_ATTEMPTS;

    if (attempt >= maxAttempts) {
      return {
        canRetry: false,
        reason: `Max retry attempts reached (${attempt}/${maxAttempts}).`,
      };
    }

    return {
      canRetry: true,
      reason: `Attempt ${attempt} of ${maxAttempts} failed. Eligible for retry.`,
    };
  }

  /**
   * Calculates exponential backoff delay in milliseconds.
   */
  public static calculateDelayMs(attempt: number, config?: StepRetryConfig): number {
    const baseDelaySec = config?.delay_seconds ?? RetryPolicy.DEFAULT_DELAY_SECONDS;
    const multiplier = config?.backoff_multiplier ?? RetryPolicy.DEFAULT_BACKOFF_MULTIPLIER;
    const exponent = Math.max(0, attempt - 1);
    const delaySec = baseDelaySec * Math.pow(multiplier, exponent);
    return Math.round(delaySec * 1000);
  }

  /**
   * Waits for the specified backoff delay while monitoring emergency stop and pause signals.
   */
  public static async waitWithCancellation(
    delayMs: number,
    controlState?: ExecutionControlState,
    abortSignal?: AbortSignal
  ): Promise<void> {
    const stepIntervalMs = 50;
    let elapsed = 0;

    while (elapsed < delayMs) {
      if (controlState?.isEmergencyStop()) {
        throw new Error('EMERGENCY_STOP_TRIGGERED');
      }

      if (controlState?.isPaused()) {
        throw new Error('EXECUTION_PAUSED');
      }

      if (abortSignal?.aborted) {
        throw new Error('TIMEOUT_OR_ABORTED');
      }

      const nextSleep = Math.min(stepIntervalMs, delayMs - elapsed);
      await new Promise((r) => setTimeout(r, nextSleep));
      elapsed += nextSleep;
    }
  }
}

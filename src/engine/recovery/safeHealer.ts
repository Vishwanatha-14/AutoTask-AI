/**
 * AutoTask AI - Bounded, allowlisted self-healing
 *
 * Healing never skips security, never invents locators from a model, and never
 * replays destructive / confirmation-required / non-idempotent actions.
 */

import { ActionRegistry } from '../actionRegistry';
import { ExecutionErrorCategory, WorkflowExecutionContext } from '../types';

export type HealStrategyName =
  | 'wait_and_reprobe'
  | 'refocus_window'
  | 'locator_fallback'
  | 'refill_if_mismatch';

export interface HealDecision {
  strategy: HealStrategyName;
  reExecute: boolean;
  delayMs: number;
  parameterPatches: Record<string, any>;
  focusTarget?: {
    window_title?: string;
    process_name?: string;
    hwnd?: number;
  };
}

export class SafeHealer {
  public static readonly MAX_STRATEGIES_PER_STEP = 2;
  public static readonly WAIT_REPROBE_MS = 150;

  public static isErrorEligible(category: ExecutionErrorCategory, errorMessage?: string): boolean {
    if (errorMessage && /does not implement|NOT_IMPLEMENTED/i.test(errorMessage)) {
      return false;
    }
    return (
      category === ExecutionErrorCategory.TARGET_NOT_FOUND ||
      category === ExecutionErrorCategory.VERIFICATION_FAILED ||
      category === ExecutionErrorCategory.NATIVE_API_ERROR
    );
  }

  public static isActionEligible(actionName: string): boolean {
    const def = ActionRegistry.get(actionName);
    if (!def) return false;
    if (!def.isRetryableByDefault) return false;
    if (def.securityPolicy?.isDestructive) return false;
    if (def.requiresConfirmation) return false;
    return true;
  }

  public static nextStrategy(
    usedStrategies: HealStrategyName[],
    errorCategory: ExecutionErrorCategory,
    actionName: string,
    parameters: Record<string, any>,
    targetElement: string,
    context?: WorkflowExecutionContext
  ): HealDecision | null {
    if (usedStrategies.length >= SafeHealer.MAX_STRATEGIES_PER_STEP) {
      return null;
    }
    if (!SafeHealer.isActionEligible(actionName)) {
      return null;
    }
    if (!SafeHealer.isErrorEligible(errorCategory)) {
      return null;
    }

    const remaining = (
      [
        'wait_and_reprobe',
        'refocus_window',
        'locator_fallback',
        'refill_if_mismatch',
      ] as HealStrategyName[]
    ).filter((s) => !usedStrategies.includes(s));

    const windowHint = SafeHealer.resolveWindowHint(parameters, context);

    for (const strategy of remaining) {
      if (strategy === 'wait_and_reprobe' && errorCategory === ExecutionErrorCategory.VERIFICATION_FAILED) {
        return {
          strategy,
          reExecute: false,
          delayMs: SafeHealer.WAIT_REPROBE_MS,
          parameterPatches: {},
        };
      }

      if (strategy === 'refocus_window' && windowHint) {
        return {
          strategy,
          reExecute: true,
          delayMs: 80,
          parameterPatches: {
            ...(windowHint.window_title ? { window_title: windowHint.window_title } : {}),
            ...(windowHint.process_name ? { process_name: windowHint.process_name } : {}),
            ...(windowHint.hwnd ? { hwnd: windowHint.hwnd } : {}),
          },
          focusTarget: windowHint,
        };
      }

      if (strategy === 'locator_fallback' && errorCategory === ExecutionErrorCategory.TARGET_NOT_FOUND) {
        const patches: Record<string, any> = {};
        const name = parameters.target_name || parameters.control_name || targetElement;
        if (!parameters.control_name && name) {
          patches.control_name = String(name).replace(/^#/, '');
        }
        if (!parameters.target_name && name) {
          patches.target_name = String(name).replace(/^#/, '');
        }
        if (!parameters.automation_id && targetElement) {
          patches.automation_id = String(targetElement).replace(/^#/, '');
        }
        if (Object.keys(patches).length === 0) {
          continue;
        }
        return {
          strategy,
          reExecute: true,
          delayMs: 50,
          parameterPatches: patches,
        };
      }

      if (
        strategy === 'refill_if_mismatch' &&
        (actionName === 'fill_input' || actionName === 'type_text') &&
        errorCategory === ExecutionErrorCategory.VERIFICATION_FAILED
      ) {
        return {
          strategy,
          reExecute: true,
          delayMs: 50,
          parameterPatches: { clear_existing: true },
        };
      }
    }

    return null;
  }

  public static resolveWindowHint(
    parameters: Record<string, any>,
    context?: WorkflowExecutionContext
  ): { window_title?: string; process_name?: string; hwnd?: number } | null {
    if (parameters.window_title || parameters.process_name || parameters.hwnd) {
      return {
        window_title: parameters.window_title,
        process_name: parameters.process_name,
        hwnd: parameters.hwnd,
      };
    }
    if (!context?.steps) return null;
    const records = Object.values(context.steps);
    for (let i = records.length - 1; i >= 0; i--) {
      const output = records[i]?.output;
      if (!output || typeof output !== 'object') continue;
      if (output.hwnd || output.window_title || output.process_name) {
        return {
          window_title: output.window_title,
          process_name: output.process_name,
          hwnd: output.hwnd,
        };
      }
    }
    return null;
  }
}

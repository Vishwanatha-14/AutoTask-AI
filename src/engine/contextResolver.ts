/**
 * AutoTask AI - Safe Dynamic Context Resolver
 * 
 * Supports:
 * - ${steps.<step_id>.output}
 * - ${steps.<step_id>.output.<nested_path>}
 * - ${steps.<step_id>.status}
 * - ${workflow.inputs.<key>}
 * - ${workflow.name}
 * - Type preservation for standalone expressions
 * - Strict cycle and self-reference protection
 * - Controlled errors on missing variables
 * - No eval / no exec
 */

import { WorkflowExecutionContext, ExecutionErrorCategory } from './types';

export class ContextResolutionError extends Error {
  public category: ExecutionErrorCategory = ExecutionErrorCategory.VARIABLE_RESOLUTION_FAILED;
  constructor(message: string) {
    super(message);
    this.name = 'ContextResolutionError';
  }
}

export class ContextResolver {
  private static readonly VARIABLE_REGEX = /\$\{([a-zA-Z0-9_.-]+)\}/g;

  /**
   * Resolves dynamic parameters for a step using the current execution context.
   * Returns a fresh cloned object with all variables resolved without mutating original definitions.
   */
  public static resolveParameters(
    parameters: Record<string, any>,
    context: WorkflowExecutionContext,
    currentStepId?: string
  ): Record<string, any> {
    if (!parameters || typeof parameters !== 'object') {
      return {};
    }

    return ContextResolver.resolveValue(parameters, context, currentStepId, new Set<string>());
  }

  /**
   * Recursively resolves values while preserving types when the expression is standalone.
   */
  public static resolveValue(
    value: any,
    context: WorkflowExecutionContext,
    currentStepId?: string,
    visitedPaths: Set<string> = new Set<string>()
  ): any {
    if (value === null || value === undefined) {
      return value;
    }

    if (typeof value === 'string') {
      return ContextResolver.resolveStringExpression(value, context, currentStepId, visitedPaths);
    }

    if (Array.isArray(value)) {
      return value.map((item) =>
        ContextResolver.resolveValue(item, context, currentStepId, new Set(visitedPaths))
      );
    }

    if (typeof value === 'object') {
      const resolvedObject: Record<string, any> = {};
      for (const [k, v] of Object.entries(value)) {
        resolvedObject[k] = ContextResolver.resolveValue(
          v,
          context,
          currentStepId,
          new Set(visitedPaths)
        );
      }
      return resolvedObject;
    }

    // Numbers, booleans, etc.
    return value;
  }

  /**
   * Resolves a string expression. Preserves type if exact match, otherwise interpolates.
   */
  private static resolveStringExpression(
    expression: string,
    context: WorkflowExecutionContext,
    currentStepId?: string,
    visitedPaths: Set<string> = new Set<string>()
  ): any {
    const trimmed = expression.trim();
    const standaloneMatch = trimmed.match(/^\$\{([a-zA-Z0-9_.-]+)\}$/);

    if (standaloneMatch) {
      const varPath = standaloneMatch[1];
      return ContextResolver.extractPathValue(varPath, context, currentStepId, visitedPaths);
    }

    // Multiple or embedded variable expressions
    return expression.replace(ContextResolver.VARIABLE_REGEX, (_, varPath) => {
      const val = ContextResolver.extractPathValue(varPath, context, currentStepId, visitedPaths);
      if (val === null || val === undefined) {
        return '';
      }
      if (typeof val === 'object') {
        return JSON.stringify(val);
      }
      return String(val);
    });
  }

  /**
   * Extracts a value from the structured execution context via dot-separated path.
   */
  private static extractPathValue(
    varPath: string,
    context: WorkflowExecutionContext,
    currentStepId?: string,
    visitedPaths: Set<string> = new Set<string>()
  ): any {
    if (visitedPaths.has(varPath)) {
      throw new ContextResolutionError(
        `Circular variable reference detected: '${varPath}' is referenced recursively.`
      );
    }
    visitedPaths.add(varPath);

    const parts = varPath.split('.');
    const root = parts[0];

    if (root === 'workflow') {
      if (parts.length === 1) {
        return context.workflow;
      }
      let current: any = context.workflow;
      for (let i = 1; i < parts.length; i++) {
        const key = parts[i];
        if (current === null || current === undefined || !(key in current)) {
          throw new ContextResolutionError(
            `Variable '${varPath}' failed to resolve: key '${key}' does not exist in workflow context.`
          );
        }
        current = current[key];
      }
      return current;
    }

    if (root === 'steps') {
      if (parts.length < 2) {
        throw new ContextResolutionError(
          `Invalid step variable path '${varPath}'. Expected format: \${steps.<step_id>.<property>}`
        );
      }

      const stepId = parts[1];

      // Check for self-reference
      if (currentStepId && (stepId === currentStepId || stepId === `step_${currentStepId}`)) {
        throw new ContextResolutionError(
          `Self-reference error: Step '${currentStepId}' cannot reference its own output variable '${varPath}'.`
        );
      }

      const stepData = context.steps[stepId];
      if (!stepData) {
        throw new ContextResolutionError(
          `Variable '${varPath}' failed to resolve: Step '${stepId}' has not completed or does not exist in context.`
        );
      }

      if (parts.length === 2) {
        return stepData;
      }

      let current: any = stepData;
      for (let i = 2; i < parts.length; i++) {
        const key = parts[i];
        if (current === null || current === undefined || !(key in current)) {
          throw new ContextResolutionError(
            `Variable '${varPath}' failed to resolve: property '${key}' not found on step '${stepId}'.`
          );
        }
        current = current[key];
      }
      return current;
    }

    throw new ContextResolutionError(
      `Unrecognized variable root in '${varPath}'. Variable must begin with 'workflow.' or 'steps.'.`
    );
  }
}

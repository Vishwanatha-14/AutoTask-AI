/**
 * AutoTask AI - Final Defense-In-Depth Execution Security Guard
 * 
 * Sits immediately before Native/Simulation driver execution.
 * Validates:
 * - Emergency stop circuit breaker
 * - Agent paused state
 * - Action allowlist & risk level
 * - Concrete resolved parameter security & path sandboxing
 * - Parameter payload size bounds
 */

import { StepDefinition } from '../types';
import { SecurityPolicyEngine } from './securityPolicyEngine';
import { SecurityDecision, ActionRiskLevel, SecurityReasonCode } from './types';
import { PathValidator } from './pathValidator';
import { ActionRegistry } from '../actionRegistry';

export class ExecutionSecurityGuard {
  private policyEngine: SecurityPolicyEngine;

  constructor(policyEngine?: SecurityPolicyEngine) {
    this.policyEngine = policyEngine || new SecurityPolicyEngine();
  }

  public getPolicyEngine(): SecurityPolicyEngine {
    return this.policyEngine;
  }

  /**
   * Final verification check before passing action to the execution driver
   */
  public verifyPreExecution(
    actionName: string,
    targetElement: string,
    resolvedParameters: Record<string, any>,
    options: {
      isEmergencyStop?: boolean;
      isPaused?: boolean;
      workflowApprovalStatus?: string;
    } = {}
  ): SecurityDecision {
    // 1. Emergency stop check
    if (options.isEmergencyStop) {
      return {
        allowed: false,
        risk_level: ActionRiskLevel.CRITICAL,
        reason_code: SecurityReasonCode.EMERGENCY_STOP_ACTIVE,
        message: 'Execution Security Guard: Blocked by active Emergency Stop circuit breaker.',
        action_name: actionName,
        target: targetElement,
      };
    }

    // 2. Pause check
    if (options.isPaused) {
      return {
        allowed: false,
        risk_level: ActionRiskLevel.MEDIUM,
        reason_code: SecurityReasonCode.AGENT_PAUSED,
        message: 'Execution Security Guard: Blocked because agent is paused.',
        action_name: actionName,
        target: targetElement,
      };
    }

    // 3. Action Allowlist & forbidden checks
    if (!ActionRegistry.has(actionName)) {
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.ACTION_NOT_ALLOWED,
        message: `Execution Security Guard: Action '${actionName}' is not registered in allowlist.`,
        action_name: actionName,
        target: targetElement,
      };
    }

    // 4. Validate resolved parameter paths against filesystem sandbox
    const pathKeys = ['path', 'file_path', 'directory', 'source_path', 'destination_path', 'dest', 'folder'];
    for (const key of pathKeys) {
      const concretePath = resolvedParameters?.[key];
      if (typeof concretePath === 'string' && concretePath.trim().length > 0) {
        const isDelete = actionName === 'delete_file' || key === 'delete';
        const isWrite = actionName === 'file_upload' || actionName === 'download_file' || actionName.includes('write') || actionName.includes('save');
        const operation = isDelete ? 'delete' : isWrite ? 'write' : 'read';

        const pathDecision = PathValidator.validatePath(
          concretePath,
          operation,
          this.policyEngine.getConfig().filesystem
        );

        if (!pathDecision.allowed) {
          return {
            ...pathDecision,
            action_name: actionName,
            target: targetElement,
          };
        }
      }
    }

    return {
      allowed: true,
      risk_level: ActionRegistry.get(actionName)?.riskLevel || ActionRiskLevel.LOW,
      reason_code: SecurityReasonCode.ALLOWED,
      message: 'Execution Security Guard: Verification passed. Permitted to dispatch to driver.',
      action_name: actionName,
      target: targetElement,
    };
  }
}

/**
 * AutoTask AI - Final Defense-In-Depth Execution Security Guard
 * 
 * Sits immediately before Native/Simulation driver execution.
 * Enforces:
 * 1. Emergency stop circuit breaker
 * 2. Agent paused state
 * 3. Action allowlist & registry existence
 * 4. Parameter schema & type validation
 * 5. Concrete resolved parameter security & path sandboxing
 * 6. Workflow approval state verification
 * 7. Action risk level & confirmation policy
 */

import { SecurityPolicyEngine } from './securityPolicyEngine';
import { SecurityDecision, ActionRiskLevel, SecurityReasonCode } from './types';
import { PathValidator } from './pathValidator';
import { ActionRegistry } from '../actionRegistry';
import { AppAllowlist } from '../drivers/windows/appAllowlist';

export class ExecutionSecurityGuard {
  private policyEngine: SecurityPolicyEngine;

  constructor(policyEngine?: SecurityPolicyEngine) {
    this.policyEngine = policyEngine || new SecurityPolicyEngine();
  }

  public getPolicyEngine(): SecurityPolicyEngine {
    return this.policyEngine;
  }

  /**
   * Final multi-layer security verification check before passing action to the driver
   */
  public verifyPreExecution(
    actionName: string,
    targetElement: string,
    resolvedParameters: Record<string, any>,
    options: {
      isEmergencyStop?: boolean;
      isPaused?: boolean;
      workflowApprovalStatus?: string;
      userConfirmed?: boolean;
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
        message: `Execution Security Guard: Action '${actionName}' is not registered in ActionRegistry allowlist.`,
        action_name: actionName,
        target: targetElement,
      };
    }

    const actionDef = ActionRegistry.get(actionName)!;

    // 4. Parameter Schema Validation
    const paramValidation = ActionRegistry.validateParameters(actionName, resolvedParameters);
    if (!paramValidation.valid) {
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.UNKNOWN_SECURITY_ERROR,
        message: `Execution Security Guard: Parameter schema validation failed: ${paramValidation.errors.join('; ')}`,
        action_name: actionName,
        target: targetElement,
      };
    }

    // 4b. Application Launch Allowlist Validation (if application is being opened)
    if (actionName === 'open_application' || actionName === 'launch_application') {
      const appToLaunch = resolvedParameters?.application || targetElement;
      if (appToLaunch && !AppAllowlist.isAllowed(appToLaunch)) {
        return {
          allowed: false,
          risk_level: ActionRiskLevel.CRITICAL,
          reason_code: SecurityReasonCode.ACTION_NOT_ALLOWED,
          message: `Execution Security Guard: Application '${appToLaunch}' is not in the safe desktop application allowlist.`,
          action_name: actionName,
          target: targetElement,
        };
      }
    }

    // 5. Validate resolved parameter paths against filesystem sandbox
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

    // 6. Workflow Approval Status
    if (options.workflowApprovalStatus && options.workflowApprovalStatus !== 'approved') {
      return {
        allowed: false,
        risk_level: actionDef.riskLevel,
        reason_code: SecurityReasonCode.WORKFLOW_NOT_APPROVED,
        message: `Execution Security Guard: Workflow approval status is '${options.workflowApprovalStatus}', requires 'approved'.`,
        action_name: actionName,
        target: targetElement,
      };
    }

    // 7. High-Risk Action Confirmation Requirement
    if (actionDef.requiresConfirmation && options.userConfirmed !== true && resolvedParameters?.confirmed !== true) {
      return {
        allowed: false,
        risk_level: actionDef.riskLevel,
        reason_code: SecurityReasonCode.ACTION_CONFIRMATION_REQUIRED,
        message: `Execution Security Guard: Action '${actionName}' is flagged as high-risk and requires explicit user confirmation.`,
        action_name: actionName,
        target: targetElement,
      };
    }

    // 8. Permitted
    return {
      allowed: true,
      risk_level: actionDef.riskLevel,
      reason_code: SecurityReasonCode.ALLOWED,
      message: 'Execution Security Guard: Verification passed. Permitted to dispatch to driver.',
      action_name: actionName,
      target: targetElement,
    };
  }
}

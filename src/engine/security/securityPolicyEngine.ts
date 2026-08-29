/**
 * AutoTask AI - Central Security Policy Engine
 * 
 * Defense-in-depth policy verification:
 * - Action allowlist verification
 * - Parameter and payload validation
 * - Filesystem sandbox & path checks
 * - Resource and complexity limits (max steps, max condition depth, max parameters)
 * - Emergency stop & pause awareness
 * - Workflow integrity protection
 * - Return structured SecurityDecision with reason codes
 */

import {
  ActionRiskLevel,
  SecurityReasonCode,
  SecurityDecision,
  SecurityPolicyConfig,
  SecurityStatusReport,
} from './types';
import { PathValidator } from './pathValidator';
import { ActionRegistry } from '../actionRegistry';
import { WorkflowDefinition, StepDefinition } from '../types';
import { ConditionNode } from '../triggers/types';

export class SecurityPolicyEngine {
  private config: SecurityPolicyConfig;
  private blockedActionsCount: number = 0;
  private lastSecurityEventAt?: string;

  // Default hardcoded forbidden actions
  private static FORBIDDEN_ACTIONS = new Set([
    'run_shell_command',
    'execute_powershell',
    'exec',
    'eval',
    'spawn_child_process',
    'modify_security_policy',
    'reset_emergency_stop',
    'override_approval',
    'disable_safety_controls',
    'elevate_privileges',
  ]);

  constructor(customConfig?: Partial<SecurityPolicyConfig>) {
    this.config = {
      enabled: customConfig?.enabled ?? true,
      approvalRequired: customConfig?.approvalRequired ?? true,
      filesystem: {
        allowedRoots: customConfig?.filesystem?.allowedRoots ?? [
          'c:/users/user/autotask',
          'c:/downloads',
          'c:/scans',
          'c:/reports',
          'c:/receipts',
          'c:/vault/reports',
          'c:/temp',
          '/tmp/autotask',
        ],
        deniedRoots: customConfig?.filesystem?.deniedRoots ?? [
          'c:/windows',
          'c:/windows/system32',
          '/etc',
          '/bin',
          '/sbin',
          '/root',
        ],
        readOnlyRoots: customConfig?.filesystem?.readOnlyRoots ?? [],
      },
      limits: {
        maxWorkflowSteps: customConfig?.limits?.maxWorkflowSteps ?? 50,
        maxConditionDepth: customConfig?.limits?.maxConditionDepth ?? 10,
        maxConditionsPerTrigger: customConfig?.limits?.maxConditionsPerTrigger ?? 30,
        maxTriggerQueueSize: customConfig?.limits?.maxTriggerQueueSize ?? 20,
        maxPayloadSizeBytes: customConfig?.limits?.maxPayloadSizeBytes ?? 1024 * 1024, // 1MB
        maxParametersSizeBytes: customConfig?.limits?.maxParametersSizeBytes ?? 64 * 1024, // 64KB
      },
      allowedActions: customConfig?.allowedActions ?? ActionRegistry.listActionNames(),
      denyHighRiskWithoutConfirmation: customConfig?.denyHighRiskWithoutConfirmation ?? false,
    };
  }

  public getConfig(): SecurityPolicyConfig {
    return this.config;
  }

  public updateConfig(updates: Partial<SecurityPolicyConfig>): void {
    if (updates.enabled !== undefined) this.config.enabled = updates.enabled;
    if (updates.approvalRequired !== undefined) this.config.approvalRequired = updates.approvalRequired;
    if (updates.filesystem) {
      this.config.filesystem = { ...this.config.filesystem, ...updates.filesystem };
    }
    if (updates.limits) {
      this.config.limits = { ...this.config.limits, ...updates.limits };
    }
    if (updates.allowedActions) {
      this.config.allowedActions = [...updates.allowedActions];
    }
  }

  /**
   * Validates a step action, target, and parameters against the security policy
   */
  public evaluateStep(
    step: StepDefinition,
    options: {
      workflowApprovalStatus?: string;
      isEmergencyStop?: boolean;
      isPaused?: boolean;
    } = {}
  ): SecurityDecision {
    const actionName = (step.action_name || '').trim();

    // 1. Check Emergency Stop
    if (options.isEmergencyStop) {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.CRITICAL,
        reason_code: SecurityReasonCode.EMERGENCY_STOP_ACTIVE,
        message: 'Step execution blocked: Emergency Stop is actively engaged.',
        action_name: actionName,
        target: step.target_element,
      };
    }

    // 2. Check Agent Pause
    if (options.isPaused) {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.MEDIUM,
        reason_code: SecurityReasonCode.AGENT_PAUSED,
        message: 'Step execution halted: Agent is paused.',
        action_name: actionName,
        target: step.target_element,
      };
    }

    // 3. Approval status check
    if (this.config.approvalRequired && options.workflowApprovalStatus && options.workflowApprovalStatus !== 'approved') {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.WORKFLOW_NOT_APPROVED,
        message: `Step execution rejected: Workflow is not approved (status: '${options.workflowApprovalStatus}').`,
        action_name: actionName,
        target: step.target_element,
      };
    }

    // 4. Forbidden Action Check
    if (SecurityPolicyEngine.FORBIDDEN_ACTIONS.has(actionName.toLowerCase())) {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.CRITICAL,
        reason_code: SecurityReasonCode.ACTION_NOT_ALLOWED,
        message: `Action '${actionName}' is strictly prohibited by security policy.`,
        action_name: actionName,
        target: step.target_element,
      };
    }

    // 5. Action Allowlist Check
    const isRegistered = ActionRegistry.has(actionName);
    const isAllowedInConfig = this.config.allowedActions.includes(actionName);

    if (!isRegistered || !isAllowedInConfig) {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.ACTION_NOT_ALLOWED,
        message: `Unknown or unregistered action '${actionName}' is not in the approved action allowlist.`,
        action_name: actionName,
        target: step.target_element,
      };
    }

    const actionDef = ActionRegistry.get(actionName);
    const riskLevel = actionDef?.riskLevel || ActionRiskLevel.LOW;

    // 6. Parameter Size Limit Check
    if (step.parameters) {
      const paramStr = JSON.stringify(step.parameters);
      if (paramStr.length > this.config.limits.maxParametersSizeBytes) {
        this.recordBlockedAction();
        return {
          allowed: false,
          risk_level: ActionRiskLevel.HIGH,
          reason_code: SecurityReasonCode.PAYLOAD_SIZE_EXCEEDED,
          message: `Step parameters exceed maximum permitted size limit (${paramStr.length} > ${this.config.limits.maxParametersSizeBytes} bytes).`,
          action_name: actionName,
          target: step.target_element,
        };
      }
    }

    // 7. Filesystem Path Security Validation for file-related parameters or actions
    const pathKeys = ['path', 'file_path', 'directory', 'source_path', 'destination_path', 'dest', 'folder'];
    for (const key of pathKeys) {
      const rawPath = step.parameters?.[key];
      if (typeof rawPath === 'string' && rawPath.trim().length > 0) {
        // Skip template variables like ${step_1.output.file_path} for static check, but validate concrete paths
        if (rawPath.includes('${') && rawPath.includes('}')) {
          continue;
        }

        const isDelete = actionName === 'delete_file' || key === 'delete';
        const isWrite = actionName === 'file_upload' || actionName === 'download_file' || actionName.includes('write') || actionName.includes('save');
        const operation = isDelete ? 'delete' : isWrite ? 'write' : 'read';

        const pathDecision = PathValidator.validatePath(rawPath, operation, this.config.filesystem);
        if (!pathDecision.allowed) {
          this.recordBlockedAction();
          return {
            ...pathDecision,
            action_name: actionName,
          };
        }
      }
    }

    return {
      allowed: true,
      risk_level: riskLevel,
      reason_code: SecurityReasonCode.ALLOWED,
      message: `Step action '${actionName}' passed all security policy verifications.`,
      action_name: actionName,
      target: step.target_element,
    };
  }

  /**
   * Validates an entire workflow definition structure, steps limit, and integrity
   */
  public evaluateWorkflowDefinition(workflow: WorkflowDefinition): SecurityDecision {
    if (!workflow.steps || !Array.isArray(workflow.steps)) {
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.WORKFLOW_INTEGRITY_VIOLATION,
        message: 'Workflow definition must contain a valid array of steps.',
      };
    }

    if (workflow.steps.length > this.config.limits.maxWorkflowSteps) {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.WORKFLOW_STEP_LIMIT_EXCEEDED,
        message: `Workflow exceeds maximum step count limit (${workflow.steps.length} > ${this.config.limits.maxWorkflowSteps}).`,
      };
    }

    // Evaluate each step in workflow
    for (const step of workflow.steps) {
      const stepDecision = this.evaluateStep(step);
      if (!stepDecision.allowed) {
        return stepDecision;
      }
    }

    return {
      allowed: true,
      risk_level: ActionRiskLevel.LOW,
      reason_code: SecurityReasonCode.ALLOWED,
      message: `Workflow '${workflow.name}' passed security integrity validation.`,
    };
  }

  /**
   * Evaluates condition tree depth and total condition count against resource limits
   */
  public evaluateConditionTreeLimits(conditionTree: ConditionNode): SecurityDecision {
    let count = 0;

    const measureDepth = (node: ConditionNode, currentDepth = 1): number => {
      count++;
      if (currentDepth > this.config.limits.maxConditionDepth) {
        return currentDepth;
      }
      if ('conditions' in node && Array.isArray(node.conditions)) {
        let maxSub = currentDepth;
        for (const child of node.conditions) {
          const d = measureDepth(child, currentDepth + 1);
          if (d > maxSub) maxSub = d;
        }
        return maxSub;
      }
      return currentDepth;
    };

    const maxDepth = measureDepth(conditionTree);

    if (maxDepth > this.config.limits.maxConditionDepth) {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.TRIGGER_CONDITION_DEPTH_EXCEEDED,
        message: `Trigger condition tree exceeds maximum nesting depth (${maxDepth} > ${this.config.limits.maxConditionDepth}).`,
      };
    }

    if (count > this.config.limits.maxConditionsPerTrigger) {
      this.recordBlockedAction();
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.TRIGGER_CONDITION_COUNT_EXCEEDED,
        message: `Trigger condition tree exceeds maximum conditions count (${count} > ${this.config.limits.maxConditionsPerTrigger}).`,
      };
    }

    return {
      allowed: true,
      risk_level: ActionRiskLevel.LOW,
      reason_code: SecurityReasonCode.ALLOWED,
      message: 'Trigger conditions within resource limits.',
    };
  }

  public getStatusReport(emergencyStopState: boolean = false): SecurityStatusReport {
    return {
      security_enabled: this.config.enabled,
      emergency_stop: emergencyStopState,
      approval_required: this.config.approvalRequired,
      active_policy_version: '1.0.0',
      blocked_actions_count: this.blockedActionsCount,
      active_allowed_roots_count: this.config.filesystem.allowedRoots.length,
      registered_actions_count: ActionRegistry.listActionNames().length,
      last_security_event_at: this.lastSecurityEventAt,
    };
  }

  private recordBlockedAction(): void {
    this.blockedActionsCount++;
    this.lastSecurityEventAt = new Date().toISOString();
  }
}

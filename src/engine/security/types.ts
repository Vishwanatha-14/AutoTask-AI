/**
 * AutoTask AI - Phase 9 Security & Privacy Types, Enums & Interfaces
 * 
 * Central definitions for:
 * - Action Risk Levels & Allowlist metadata
 * - Filesystem Sandboxing & Path Policy
 * - Data Sensitivity Classification
 * - Structured Security Decisions & Reason Codes
 * - Security Policy Configuration & Limits
 */

export enum ActionRiskLevel {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  CRITICAL = 'CRITICAL',
}

export enum DataSensitivity {
  PUBLIC = 'PUBLIC',
  INTERNAL = 'INTERNAL',
  SENSITIVE = 'SENSITIVE',
  SECRET = 'SECRET',
}

export enum SecurityReasonCode {
  ALLOWED = 'ALLOWED',
  ACTION_NOT_ALLOWED = 'ACTION_NOT_ALLOWED',
  ACTION_RISK_EXCEEDS_POLICY = 'ACTION_RISK_EXCEEDS_POLICY',
  ACTION_CONFIRMATION_REQUIRED = 'ACTION_CONFIRMATION_REQUIRED',
  PATH_OUTSIDE_ALLOWED_SCOPE = 'PATH_OUTSIDE_ALLOWED_SCOPE',
  PATH_TRAVERSAL_DETECTED = 'PATH_TRAVERSAL_DETECTED',
  PATH_DENIED_ROOT = 'PATH_DENIED_ROOT',
  PATH_INVALID_FORMAT = 'PATH_INVALID_FORMAT',
  PATH_WRITE_DENIED = 'PATH_WRITE_DENIED',
  PATH_READ_DENIED = 'PATH_READ_DENIED',
  EMERGENCY_STOP_ACTIVE = 'EMERGENCY_STOP_ACTIVE',
  AGENT_PAUSED = 'AGENT_PAUSED',
  WORKFLOW_NOT_APPROVED = 'WORKFLOW_NOT_APPROVED',
  WORKFLOW_INTEGRITY_VIOLATION = 'WORKFLOW_INTEGRITY_VIOLATION',
  WORKFLOW_STEP_LIMIT_EXCEEDED = 'WORKFLOW_STEP_LIMIT_EXCEEDED',
  TRIGGER_CONDITION_DEPTH_EXCEEDED = 'TRIGGER_CONDITION_DEPTH_EXCEEDED',
  TRIGGER_CONDITION_COUNT_EXCEEDED = 'TRIGGER_CONDITION_COUNT_EXCEEDED',
  TRIGGER_QUEUE_LIMIT_EXCEEDED = 'TRIGGER_QUEUE_LIMIT_EXCEEDED',
  PAYLOAD_SIZE_EXCEEDED = 'PAYLOAD_SIZE_EXCEEDED',
  UNTRUSTED_AI_CODE_INJECTION = 'UNTRUSTED_AI_CODE_INJECTION',
  RATE_LIMIT_EXCEEDED = 'RATE_LIMIT_EXCEEDED',
  UNKNOWN_SECURITY_ERROR = 'UNKNOWN_SECURITY_ERROR',
}

export interface SecurityDecision {
  allowed: boolean;
  risk_level: ActionRiskLevel;
  reason_code: SecurityReasonCode;
  message: string;
  target?: string;
  action_name?: string;
  metadata?: Record<string, any>;
}

export interface FilesystemPolicy {
  allowedRoots: string[];
  deniedRoots: string[];
  readOnlyRoots?: string[];
  allowWildcardPatterns?: boolean;
}

export interface SecurityLimitsConfig {
  maxWorkflowSteps: number;
  maxConditionDepth: number;
  maxConditionsPerTrigger: number;
  maxTriggerQueueSize: number;
  maxPayloadSizeBytes: number;
  maxParametersSizeBytes: number;
}

export interface SecurityPolicyConfig {
  enabled: boolean;
  approvalRequired: boolean;
  filesystem: FilesystemPolicy;
  limits: SecurityLimitsConfig;
  allowedActions: string[];
  denyHighRiskWithoutConfirmation?: boolean;
}

export interface SecurityStatusReport {
  security_enabled: boolean;
  emergency_stop: boolean;
  approval_required: boolean;
  active_policy_version: string;
  blocked_actions_count: number;
  active_allowed_roots_count: number;
  registered_actions_count: number;
  last_security_event_at?: string;
}

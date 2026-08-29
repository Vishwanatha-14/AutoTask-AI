/**
 * AutoTask AI - Phase 8 Multi-Condition Autonomous Trigger Engine Types
 */

import { ExecutionControlState } from '../types';

export type TriggerStatus = 'disabled' | 'armed' | 'evaluating' | 'triggered' | 'cooldown' | 'failed';

export type TriggerType = 'event' | 'schedule' | 'hybrid';

export type ConcurrencyPolicy = 'skip' | 'queue' | 'reject';

export enum TriggerErrorCategory {
  TRIGGER_INVALID_CONFIGURATION = 'TRIGGER_INVALID_CONFIGURATION',
  CONDITION_EVALUATION_FAILED = 'CONDITION_EVALUATION_FAILED',
  SCHEDULE_ERROR = 'SCHEDULE_ERROR',
  TRIGGER_BLOCKED_APPROVAL = 'TRIGGER_BLOCKED_APPROVAL',
  TRIGGER_BLOCKED_EMERGENCY_STOP = 'TRIGGER_BLOCKED_EMERGENCY_STOP',
  TRIGGER_BLOCKED_PAUSED = 'TRIGGER_BLOCKED_PAUSED',
  TRIGGER_BLOCKED_CONCURRENCY = 'TRIGGER_BLOCKED_CONCURRENCY',
  TRIGGER_COOLDOWN = 'TRIGGER_COOLDOWN',
  TRIGGER_DEBOUNCED = 'TRIGGER_DEBOUNCED',
  TRIGGER_DISPATCH_FAILED = 'TRIGGER_DISPATCH_FAILED',
}

export type ConditionType =
  | 'application_active'
  | 'application_running'
  | 'file_exists'
  | 'file_not_exists'
  | 'file_changed'
  | 'folder_contains'
  | 'time'
  | 'day_of_week'
  | 'semantic_event'
  | 'user_inactive';

export type LogicalOperator = 'AND' | 'OR' | 'NOT';

export interface BaseConditionLeaf {
  type: ConditionType;
  [key: string]: any;
}

export interface CompoundConditionNode {
  operator: LogicalOperator;
  conditions: ConditionNode[];
}

export type ConditionNode = BaseConditionLeaf | CompoundConditionNode;

export type DayOfWeekName =
  | 'MONDAY'
  | 'TUESDAY'
  | 'WEDNESDAY'
  | 'THURSDAY'
  | 'FRIDAY'
  | 'SATURDAY'
  | 'SUNDAY';

export type ScheduleType = 'one_time' | 'interval' | 'daily' | 'weekly';

export interface OneTimeScheduleConfig {
  type: 'one_time';
  run_at: string; // ISO 8601 string
  timezone?: string;
}

export interface IntervalScheduleConfig {
  type: 'interval';
  interval_seconds: number;
}

export interface DailyScheduleConfig {
  type: 'daily';
  time: string; // HH:MM in 24h format, e.g. "18:00"
  timezone?: string;
}

export interface WeeklyScheduleConfig {
  type: 'weekly';
  days: DayOfWeekName[];
  time: string; // HH:MM in 24h format
  timezone?: string;
}

export type ScheduleConfig =
  | OneTimeScheduleConfig
  | IntervalScheduleConfig
  | DailyScheduleConfig
  | WeeklyScheduleConfig;

export interface TriggerDefinition {
  id: string;
  workflow_id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger_type: TriggerType;
  condition_tree?: ConditionNode;
  schedule_config?: ScheduleConfig;
  cooldown_seconds?: number; // default 60s
  debounce_ms?: number; // default 0 (no debounce)
  max_concurrent_runs?: number; // default 1
  concurrency_policy?: ConcurrencyPolicy; // default 'skip'
  ignore_self_generated_events?: boolean; // default true
  catch_up?: boolean; // default false
  status?: TriggerStatus;
  last_evaluated_at?: string;
  last_triggered_at?: string;
  next_run_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ConditionEvaluationResult {
  matched: boolean;
  condition_type?: string;
  operator?: LogicalOperator;
  reason: string;
  evaluated_at: string;
  children?: ConditionEvaluationResult[];
  metadata?: Record<string, any>;
}

export interface SystemObservationContext {
  active_application?: string;
  active_window_title?: string;
  running_applications?: string[];
  filesystem?: {
    existing_files?: string[];
    file_hashes?: Record<string, string>;
    folder_contents?: Record<string, string[]>;
  };
  last_user_activity_at?: string | number | Date;
  current_time?: Date;
  incoming_event?: {
    id?: string;
    event_id?: string;
    type?: string;
    action_type?: string;
    application?: string;
    window_title?: string;
    element_name?: string;
    origin?: 'observer' | 'workflow_execution' | 'user' | 'system';
    workflow_id?: string;
    timestamp?: string;
    details?: any;
  };
}

export interface TriggerDryRunResult {
  trigger_id: string;
  workflow_id: string;
  workflow_name?: string;
  would_trigger: boolean;
  approval_status: string;
  emergency_stop: boolean;
  is_paused: boolean;
  is_in_cooldown: boolean;
  concurrency_blocked: boolean;
  conditions: ConditionEvaluationResult;
  schedule_valid?: boolean;
  next_run_at?: string;
  reason: string;
}

export interface TriggerEngineTelemetryEvent {
  event_type:
    | 'TRIGGER_CREATED'
    | 'TRIGGER_ENABLED'
    | 'TRIGGER_DISABLED'
    | 'TRIGGER_UPDATED'
    | 'TRIGGER_DELETED'
    | 'TRIGGER_EVALUATED'
    | 'TRIGGER_MATCHED'
    | 'TRIGGER_NOT_MATCHED'
    | 'TRIGGER_DEBOUNCED'
    | 'TRIGGER_COOLDOWN'
    | 'TRIGGER_BLOCKED_APPROVAL'
    | 'TRIGGER_BLOCKED_EMERGENCY_STOP'
    | 'TRIGGER_BLOCKED_PAUSED'
    | 'TRIGGER_BLOCKED_CONCURRENCY'
    | 'TRIGGER_DISPATCHED'
    | 'TRIGGER_FAILED';
  trigger_id: string;
  workflow_id: string;
  timestamp: string;
  trigger_name?: string;
  trigger_type?: TriggerType;
  condition_result?: ConditionEvaluationResult;
  reason?: string;
  execution_id?: string;
  error_category?: TriggerErrorCategory;
  metadata?: Record<string, any>;
}

export interface IClock {
  now(): Date;
  nowMs(): number;
  nowIso(): string;
}

export interface TriggerEngineStatus {
  running: boolean;
  total_triggers: number;
  armed_triggers: number;
  cooldown_triggers: number;
  disabled_triggers: number;
  scheduled_triggers: number;
  active_workflow_runs: number;
  last_event_at?: string;
  last_triggered_at?: string;
  pending_debounces: number;
}

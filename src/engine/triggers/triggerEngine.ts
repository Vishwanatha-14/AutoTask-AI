/**
 * AutoTask AI - Autonomous Trigger Engine (Phase 8)
 * 
 * Coordinates:
 * - Event-driven trigger matching & indexing
 * - Centralized schedule ticks
 * - Per-trigger event debouncing
 * - Post-trigger cooldown enforcement
 * - Concurrency gating per workflow
 * - Self-trigger loop protection
 * - Strict Approval Gate & Emergency Stop safety integration
 * - Safe workflow handoff to existing WorkflowRunner
 * - Dry-run / Diagnostic testing
 * - Telemetry & WebSocket broadcasts
 */

import {
  TriggerDefinition,
  TriggerStatus,
  TriggerErrorCategory,
  ConditionEvaluationResult,
  SystemObservationContext,
  TriggerDryRunResult,
  TriggerEngineTelemetryEvent,
  TriggerEngineStatus,
  IClock,
} from './types';
import type { WorkflowExecutionSummary } from '../workflowRunner';
import { SystemClock, ConditionEvaluator } from './conditionEvaluator';
import { TriggerScheduler } from './scheduler';
import { TriggerStore } from './triggerStore';
import {
  WorkflowRunner,
  WorkflowDefinition,
  ExecutionControlState,
  Sanitizer,
} from '../index';

export type WorkflowLookupFn = (workflowId: string) => WorkflowDefinition | undefined;

export interface TriggerEngineOptions {
  store?: TriggerStore;
  clock?: IClock;
  workflowRunner?: WorkflowRunner;
  workflowLookup?: WorkflowLookupFn;
  controlState?: ExecutionControlState;
  onTelemetry?: (event: TriggerEngineTelemetryEvent) => void;
  /**
   * Optional learning hook: invoked with every completed trigger-dispatched
   * execution summary (success or failure) so execution history can feed
   * future decisions. Must never throw into dispatch; wrap in try/catch.
   */
  onExecutionComplete?: (summary: WorkflowExecutionSummary) => void;
  enablePeriodicTick?: boolean;
  tickIntervalMs?: number;
}

export class TriggerEngine {
  private store: TriggerStore;
  private clock: IClock;
  private workflowRunner: WorkflowRunner;
  private workflowLookup: WorkflowLookupFn;
  private controlState: ExecutionControlState;
  private onTelemetry?: (event: TriggerEngineTelemetryEvent) => void;
  private onExecutionComplete?: (summary: WorkflowExecutionSummary) => void;

  private isRunning: boolean = false;
  private tickTimer: NodeJS.Timeout | null = null;
  private tickIntervalMs: number;

  // Runtime State
  private activeRuns: Map<string, number> = new Map(); // workflow_id -> count of running executions
  private debounceBuffers: Map<
    string,
    { timer: any; event: any; context: SystemObservationContext; lastTimestamp: number }
  > = new Map();

  private lastEventTimestamp: string | undefined;
  private lastTriggeredTimestamp: string | undefined;

  constructor(options: TriggerEngineOptions = {}) {
    this.store = options.store || new TriggerStore();
    this.clock = options.clock || new SystemClock();
    this.workflowRunner = options.workflowRunner || new WorkflowRunner('simulation');
    this.workflowLookup = options.workflowLookup || (() => undefined);
    this.controlState = options.controlState || {
      isEmergencyStop: () => false,
      isPaused: () => false,
    };
    this.onTelemetry = options.onTelemetry;
    this.onExecutionComplete = options.onExecutionComplete;
    this.tickIntervalMs = options.tickIntervalMs || 1000;

    if (options.enablePeriodicTick) {
      this.start();
    }
  }

  public getStore(): TriggerStore {
    return this.store;
  }

  public getClock(): IClock {
    return this.clock;
  }

  public setClock(clock: IClock): void {
    this.clock = clock;
  }

  public setWorkflowLookup(fn: WorkflowLookupFn): void {
    this.workflowLookup = fn;
  }

  public setControlState(state: ExecutionControlState): void {
    this.controlState = state;
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    // Arm enabled triggers
    for (const tr of this.store.listTriggers()) {
      if (tr.enabled) {
        tr.status = 'armed';
        if (tr.schedule_config && !tr.next_run_at) {
          tr.next_run_at = TriggerScheduler.calculateNextRunAt(
            tr.schedule_config,
            this.clock.now(),
            tr.catch_up
          );
        }
      }
    }

    if (this.tickIntervalMs > 0 && typeof setInterval !== 'undefined') {
      this.tickTimer = setInterval(() => {
        this.tick().catch((err) => {
          console.error('[TriggerEngine] Tick error:', err);
        });
      }, this.tickIntervalMs);
    }
  }

  public stop(): void {
    this.isRunning = false;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }

    // Clear debounce timers
    for (const item of this.debounceBuffers.values()) {
      if (item.timer) clearTimeout(item.timer);
    }
    this.debounceBuffers.clear();
  }

  public getEngineStatus(): TriggerEngineStatus {
    const all = this.store.listTriggers();
    const nowMs = this.clock.nowMs();

    let armed = 0;
    let inCooldown = 0;
    let disabled = 0;
    let scheduled = 0;

    for (const tr of all) {
      if (!tr.enabled) {
        disabled++;
        continue;
      }
      if (tr.schedule_config) {
        scheduled++;
      }

      // Check if in cooldown
      if (tr.last_triggered_at && tr.cooldown_seconds) {
        const elapsedSec = (nowMs - new Date(tr.last_triggered_at).getTime()) / 1000;
        if (elapsedSec < tr.cooldown_seconds) {
          inCooldown++;
          continue;
        }
      }

      armed++;
    }

    let activeRunsCount = 0;
    for (const count of this.activeRuns.values()) {
      activeRunsCount += count;
    }

    return {
      running: this.isRunning,
      total_triggers: all.length,
      armed_triggers: armed,
      cooldown_triggers: inCooldown,
      disabled_triggers: disabled,
      scheduled_triggers: scheduled,
      active_workflow_runs: activeRunsCount,
      last_event_at: this.lastEventTimestamp,
      last_triggered_at: this.lastTriggeredTimestamp,
      pending_debounces: this.debounceBuffers.size,
    };
  }

  /**
   * Primary Event Processing Ingress
   */
  public async handleEvent(
    event: any,
    observationContext: SystemObservationContext = {}
  ): Promise<void> {
    this.lastEventTimestamp = this.clock.nowIso();

    const mergedContext: SystemObservationContext = {
      ...observationContext,
      incoming_event: event,
      current_time: observationContext.current_time || this.clock.now(),
    };

    const eventType = event.type || event.action_type;
    const application = event.application || observationContext.active_application;
    const filePath = event.details?.path || event.details?.file_path || event.element_name;

    const matchingTriggers = this.store.findTriggersForEvent(eventType, application, filePath);

    for (const trigger of matchingTriggers) {
      // Loop protection: Check if event was generated by our own workflow
      if (
        trigger.ignore_self_generated_events !== false &&
        (event.origin === 'workflow_execution' || event.details?.origin === 'workflow_execution')
      ) {
        continue;
      }

      if (trigger.debounce_ms && trigger.debounce_ms > 0) {
        this.scheduleDebounce(trigger, event, mergedContext);
      } else {
        await this.evaluateAndDispatchTrigger(trigger, mergedContext);
      }
    }
  }

  /**
   * Debounce buffering to collapse burst events
   */
  private scheduleDebounce(
    trigger: TriggerDefinition,
    event: any,
    context: SystemObservationContext
  ): void {
    const existing = this.debounceBuffers.get(trigger.id);
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(async () => {
      this.debounceBuffers.delete(trigger.id);
      await this.evaluateAndDispatchTrigger(trigger, context);
    }, trigger.debounce_ms);

    this.debounceBuffers.set(trigger.id, {
      timer,
      event,
      context,
      lastTimestamp: this.clock.nowMs(),
    });

    this.emitTelemetry({
      event_type: 'TRIGGER_DEBOUNCED',
      trigger_id: trigger.id,
      workflow_id: trigger.workflow_id,
      trigger_name: trigger.name,
      timestamp: this.clock.nowIso(),
      reason: `Event debounced for ${trigger.debounce_ms}ms window.`,
    });
  }

  /**
   * Periodic scheduler tick (evaluates scheduled and interval triggers)
   */
  public async tick(fromTime?: Date): Promise<void> {
    const now = fromTime || this.clock.now();
    const dueTriggers = this.store.findDueScheduledTriggers(now);

    for (const trigger of dueTriggers) {
      // Recalculate next_run_at first to avoid infinite re-triggering on tick
      trigger.next_run_at = TriggerScheduler.calculateNextRunAt(
        trigger.schedule_config,
        now,
        trigger.catch_up
      );

      const context: SystemObservationContext = {
        current_time: now,
      };

      await this.evaluateAndDispatchTrigger(trigger, context, true);
    }
  }

  /**
   * Evaluates a trigger and dispatches workflow if conditions, safety, and gates pass
   */
  public async evaluateAndDispatchTrigger(
    trigger: TriggerDefinition,
    context: SystemObservationContext,
    isScheduledInvocation = false
  ): Promise<boolean> {
    const nowIso = this.clock.nowIso();
    const nowMs = this.clock.nowMs();
    trigger.last_evaluated_at = nowIso;

    // 1. Condition evaluation
    let conditionResult: ConditionEvaluationResult;
    if (trigger.condition_tree) {
      conditionResult = ConditionEvaluator.evaluate(trigger.condition_tree, context, this.clock);
    } else {
      conditionResult = {
        matched: true,
        reason: 'Unconditional trigger',
        evaluated_at: nowIso,
      };
    }

    this.emitTelemetry({
      event_type: conditionResult.matched ? 'TRIGGER_MATCHED' : 'TRIGGER_NOT_MATCHED',
      trigger_id: trigger.id,
      workflow_id: trigger.workflow_id,
      trigger_name: trigger.name,
      trigger_type: trigger.trigger_type,
      timestamp: nowIso,
      condition_result: conditionResult,
      reason: conditionResult.reason,
    });

    if (!conditionResult.matched) {
      return false;
    }

    // 2. Cooldown check
    if (trigger.last_triggered_at && trigger.cooldown_seconds) {
      const elapsedSec = (nowMs - new Date(trigger.last_triggered_at).getTime()) / 1000;
      if (elapsedSec < trigger.cooldown_seconds) {
        trigger.status = 'cooldown';
        this.emitTelemetry({
          event_type: 'TRIGGER_COOLDOWN',
          trigger_id: trigger.id,
          workflow_id: trigger.workflow_id,
          trigger_name: trigger.name,
          timestamp: nowIso,
          reason: `Trigger is in cooldown (${elapsedSec.toFixed(1)}s / ${trigger.cooldown_seconds}s elapsed).`,
          error_category: TriggerErrorCategory.TRIGGER_COOLDOWN,
        });
        return false;
      }
    }

    // 3. Concurrency check
    const currentActiveRuns = this.activeRuns.get(trigger.workflow_id) || 0;
    const maxRuns = trigger.max_concurrent_runs || 1;
    if (currentActiveRuns >= maxRuns) {
      this.emitTelemetry({
        event_type: 'TRIGGER_BLOCKED_CONCURRENCY',
        trigger_id: trigger.id,
        workflow_id: trigger.workflow_id,
        trigger_name: trigger.name,
        timestamp: nowIso,
        reason: `Maximum concurrent runs reached (${currentActiveRuns}/${maxRuns}). Policy: ${trigger.concurrency_policy || 'skip'}`,
        error_category: TriggerErrorCategory.TRIGGER_BLOCKED_CONCURRENCY,
      });
      return false;
    }

    // 4. Safety Gates: Emergency Stop Check
    if (this.controlState.isEmergencyStop()) {
      this.emitTelemetry({
        event_type: 'TRIGGER_BLOCKED_EMERGENCY_STOP',
        trigger_id: trigger.id,
        workflow_id: trigger.workflow_id,
        trigger_name: trigger.name,
        timestamp: nowIso,
        reason: 'Autonomous trigger blocked: Emergency Stop is engaged.',
        error_category: TriggerErrorCategory.TRIGGER_BLOCKED_EMERGENCY_STOP,
      });
      return false;
    }

    // 5. Safety Gates: Pause State Check
    if (this.controlState.isPaused()) {
      this.emitTelemetry({
        event_type: 'TRIGGER_BLOCKED_PAUSED',
        trigger_id: trigger.id,
        workflow_id: trigger.workflow_id,
        trigger_name: trigger.name,
        timestamp: nowIso,
        reason: 'Autonomous trigger blocked: Agent is paused.',
        error_category: TriggerErrorCategory.TRIGGER_BLOCKED_PAUSED,
      });
      return false;
    }

    // 6. Approval Gate Enforcement
    const workflow = this.workflowLookup(trigger.workflow_id);
    if (!workflow || workflow.approval_status !== 'approved') {
      const statusDesc = workflow ? workflow.approval_status : 'not_found';
      this.emitTelemetry({
        event_type: 'TRIGGER_BLOCKED_APPROVAL',
        trigger_id: trigger.id,
        workflow_id: trigger.workflow_id,
        trigger_name: trigger.name,
        timestamp: nowIso,
        reason: `Autonomous trigger blocked: Workflow approval status is '${statusDesc}'. Only approved workflows may execute.`,
        error_category: TriggerErrorCategory.TRIGGER_BLOCKED_APPROVAL,
      });
      return false;
    }

    // 7. Dispatch to WorkflowRunner
    trigger.status = 'triggered';
    trigger.last_triggered_at = nowIso;
    this.lastTriggeredTimestamp = nowIso;

    // Attach trigger metadata to workflow inputs without modifying definition
    const workflowForExecution: WorkflowDefinition = {
      ...workflow,
      inputs: {
        ...(workflow.inputs || {}),
        _trigger_id: trigger.id,
        _trigger_name: trigger.name,
        _trigger_type: trigger.trigger_type,
        _triggered_at: nowIso,
      },
    };

    this.activeRuns.set(trigger.workflow_id, currentActiveRuns + 1);

    this.emitTelemetry({
      event_type: 'TRIGGER_DISPATCHED',
      trigger_id: trigger.id,
      workflow_id: trigger.workflow_id,
      trigger_name: trigger.name,
      timestamp: nowIso,
      reason: `Trigger conditions satisfied. Dispatching workflow '${workflow.name}' to execution engine.`,
    });

    // Execute via existing WorkflowRunner
    try {
      const summary = await this.workflowRunner.executeWorkflow(workflowForExecution, this.controlState);
      try {
        this.onExecutionComplete?.(summary);
      } catch (err) {
        console.error('[TriggerEngine] Learning hook error:', err);
      }
      const remaining = Math.max(0, (this.activeRuns.get(trigger.workflow_id) || 1) - 1);
      if (remaining === 0) {
        this.activeRuns.delete(trigger.workflow_id);
      } else {
        this.activeRuns.set(trigger.workflow_id, remaining);
      }

      if (summary.status === 'success') {
        trigger.status = trigger.cooldown_seconds ? 'cooldown' : 'armed';
      } else {
        trigger.status = 'failed';
        this.emitTelemetry({
          event_type: 'TRIGGER_FAILED',
          trigger_id: trigger.id,
          workflow_id: trigger.workflow_id,
          timestamp: this.clock.nowIso(),
          reason: summary.error?.message || 'Workflow execution returned failure.',
          error_category: TriggerErrorCategory.TRIGGER_DISPATCH_FAILED,
        });
      }
    } catch (err: any) {
      const remaining = Math.max(0, (this.activeRuns.get(trigger.workflow_id) || 1) - 1);
      if (remaining === 0) {
        this.activeRuns.delete(trigger.workflow_id);
      } else {
        this.activeRuns.set(trigger.workflow_id, remaining);
      }
      trigger.status = 'failed';
    }

    return true;
  }

  /**
   * Diagnostic Dry-Run / Test (NEVER executes the workflow)
   */
  public testTrigger(
    triggerId: string,
    observationContext: SystemObservationContext = {}
  ): TriggerDryRunResult {
    const trigger = this.store.getTrigger(triggerId);
    if (!trigger) {
      throw new Error(`Trigger '${triggerId}' does not exist.`);
    }

    const workflow = this.workflowLookup(trigger.workflow_id);
    const now = observationContext.current_time || this.clock.now();
    const nowMs = now.getTime();

    // 1. Evaluate condition tree
    let conditionsResult: ConditionEvaluationResult;
    if (trigger.condition_tree) {
      conditionsResult = ConditionEvaluator.evaluate(trigger.condition_tree, observationContext, this.clock);
    } else {
      conditionsResult = {
        matched: true,
        reason: 'Unconditional trigger',
        evaluated_at: this.clock.nowIso(),
      };
    }

    // 2. Cooldown status
    let isInCooldown = false;
    if (trigger.last_triggered_at && trigger.cooldown_seconds) {
      const elapsedSec = (nowMs - new Date(trigger.last_triggered_at).getTime()) / 1000;
      isInCooldown = elapsedSec < trigger.cooldown_seconds;
    }

    // 3. Concurrency status
    const currentActiveRuns = this.activeRuns.get(trigger.workflow_id) || 0;
    const maxRuns = trigger.max_concurrent_runs || 1;
    const concurrencyBlocked = currentActiveRuns >= maxRuns;

    // 4. Safety statuses
    const emStop = Boolean(this.controlState.isEmergencyStop());
    const isPaused = Boolean(this.controlState.isPaused());
    const approvalStatus = workflow ? workflow.approval_status : 'not_found';
    const isApproved = approvalStatus === 'approved';

    // 5. Schedule preview
    let scheduleValid: boolean | undefined;
    let nextRunAt: string | undefined;
    if (trigger.schedule_config) {
      const val = TriggerScheduler.validateScheduleConfig(trigger.schedule_config);
      scheduleValid = val.valid;
      nextRunAt = TriggerScheduler.calculateNextRunAt(trigger.schedule_config, now, trigger.catch_up);
    }

    const wouldTrigger =
      conditionsResult.matched &&
      !isInCooldown &&
      !concurrencyBlocked &&
      !emStop &&
      !isPaused &&
      isApproved &&
      trigger.enabled;

    let reason = 'All trigger conditions and safety checks satisfied.';
    if (!trigger.enabled) {
      reason = 'Trigger is currently disabled.';
    } else if (!conditionsResult.matched) {
      reason = `Conditions not met: ${conditionsResult.reason}`;
    } else if (isInCooldown) {
      reason = 'Trigger is currently in cooldown.';
    } else if (concurrencyBlocked) {
      reason = 'Blocked by max concurrent runs limit.';
    } else if (emStop) {
      reason = 'Blocked: Emergency Stop is engaged.';
    } else if (isPaused) {
      reason = 'Blocked: Agent is paused.';
    } else if (!isApproved) {
      reason = `Blocked: Workflow is not approved (status: '${approvalStatus}').`;
    }

    return {
      trigger_id: trigger.id,
      workflow_id: trigger.workflow_id,
      workflow_name: workflow?.name,
      would_trigger: wouldTrigger,
      approval_status: approvalStatus,
      emergency_stop: emStop,
      is_paused: isPaused,
      is_in_cooldown: isInCooldown,
      concurrency_blocked: concurrencyBlocked,
      conditions: conditionsResult,
      schedule_valid: scheduleValid,
      next_run_at: nextRunAt,
      reason,
    };
  }

  private emitTelemetry(event: TriggerEngineTelemetryEvent): void {
    const sanitized = Sanitizer.sanitize(event);
    if (this.onTelemetry) {
      try {
        this.onTelemetry(sanitized);
      } catch (err) {
        console.error('[TriggerEngine] Telemetry callback failed:', err);
      }
    }
  }
}

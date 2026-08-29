/**
 * AutoTask AI - Trigger Store & Fast Event Index
 * 
 * Provides:
 * - In-memory trigger registry with fast indexing
 * - Condition tree validation
 * - Querying triggers by event type, application, file path, or scheduled time
 */

import {
  TriggerDefinition,
  ConditionNode,
  CompoundConditionNode,
  BaseConditionLeaf,
  ScheduleConfig,
} from './types';
import { TriggerScheduler } from './scheduler';

export interface TriggerValidationResult {
  valid: boolean;
  errors: string[];
}

export class TriggerStore {
  private triggers: Map<string, TriggerDefinition> = new Map();

  // Fast reverse indexes
  private eventTypeIndex: Map<string, Set<string>> = new Map();
  private applicationIndex: Map<string, Set<string>> = new Map();
  private filePathIndex: Map<string, Set<string>> = new Map();
  private triggersWithSpecificFilters: Set<string> = new Set();

  /**
   * Validates a trigger definition before persistence
   */
  public static validateTrigger(trigger: Partial<TriggerDefinition>): TriggerValidationResult {
    const errors: string[] = [];

    if (!trigger.name || typeof trigger.name !== 'string' || !trigger.name.trim()) {
      errors.push('Trigger name is required and must be a non-empty string.');
    }

    if (!trigger.workflow_id || typeof trigger.workflow_id !== 'string') {
      errors.push('Workflow ID is required.');
    }

    const validTypes = ['event', 'schedule', 'hybrid'];
    if (!trigger.trigger_type || !validTypes.includes(trigger.trigger_type)) {
      errors.push(`trigger_type must be one of: ${validTypes.join(', ')}`);
    }

    if (trigger.cooldown_seconds !== undefined && (typeof trigger.cooldown_seconds !== 'number' || trigger.cooldown_seconds < 0)) {
      errors.push('cooldown_seconds must be a non-negative number.');
    }

    if (trigger.debounce_ms !== undefined && (typeof trigger.debounce_ms !== 'number' || trigger.debounce_ms < 0)) {
      errors.push('debounce_ms must be a non-negative number.');
    }

    if (trigger.max_concurrent_runs !== undefined && (typeof trigger.max_concurrent_runs !== 'number' || trigger.max_concurrent_runs < 1)) {
      errors.push('max_concurrent_runs must be an integer >= 1.');
    }

    // Validate Condition Tree if provided
    if (trigger.condition_tree) {
      TriggerStore.validateConditionNode(trigger.condition_tree, errors, 0);
    } else if (trigger.trigger_type === 'event') {
      errors.push("Event-driven triggers require a 'condition_tree' definition.");
    }

    // Validate Schedule if provided
    if (trigger.schedule_config) {
      const schedValid = TriggerScheduler.validateScheduleConfig(trigger.schedule_config);
      if (!schedValid.valid) {
        errors.push(schedValid.error || 'Invalid schedule configuration.');
      }
    } else if (trigger.trigger_type === 'schedule') {
      errors.push("Scheduled triggers require a 'schedule_config' definition.");
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  private static validateConditionNode(node: any, errors: string[], depth: number): void {
    if (depth > 12) {
      errors.push('Condition tree depth exceeded maximum allowed limit (12).');
      return;
    }

    if (!node || typeof node !== 'object') {
      errors.push('Condition node must be a structured object.');
      return;
    }

    if ('operator' in node) {
      const op = node.operator;
      if (!['AND', 'OR', 'NOT'].includes(op)) {
        errors.push(`Invalid logical operator '${op}'. Expected AND, OR, or NOT.`);
      }
      if (!Array.isArray(node.conditions) || node.conditions.length === 0) {
        errors.push(`Compound operator '${op}' must contain a non-empty 'conditions' array.`);
      } else {
        for (const child of node.conditions) {
          TriggerStore.validateConditionNode(child, errors, depth + 1);
        }
      }
      return;
    }

    if ('type' in node) {
      const validTypes = [
        'application_active',
        'application_running',
        'file_exists',
        'file_not_exists',
        'file_changed',
        'folder_contains',
        'time',
        'day_of_week',
        'semantic_event',
        'user_inactive',
      ];
      if (!validTypes.includes(node.type)) {
        errors.push(`Unknown condition type '${node.type}'.`);
      }
      return;
    }

    errors.push('Malformed condition node: must specify either an operator (AND/OR/NOT) or a condition type.');
  }

  public addTrigger(trigger: TriggerDefinition): TriggerDefinition {
    const val = TriggerStore.validateTrigger(trigger);
    if (!val.valid) {
      throw new Error(`Trigger validation failed: ${val.errors.join('; ')}`);
    }

    const fullTrigger: TriggerDefinition = {
      ...trigger,
      status: trigger.enabled ? trigger.status || 'armed' : 'disabled',
      cooldown_seconds: trigger.cooldown_seconds !== undefined ? trigger.cooldown_seconds : 60,
      debounce_ms: trigger.debounce_ms || 0,
      max_concurrent_runs: trigger.max_concurrent_runs || 1,
      concurrency_policy: trigger.concurrency_policy || 'skip',
      ignore_self_generated_events: trigger.ignore_self_generated_events !== false,
      catch_up: Boolean(trigger.catch_up),
      created_at: trigger.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // Calculate initial next_run_at if scheduled
    if (fullTrigger.schedule_config && fullTrigger.enabled) {
      fullTrigger.next_run_at = TriggerScheduler.calculateNextRunAt(
        fullTrigger.schedule_config,
        new Date(),
        fullTrigger.catch_up
      );
    }

    this.triggers.set(fullTrigger.id, fullTrigger);
    this.indexTrigger(fullTrigger);

    return fullTrigger;
  }

  public getTrigger(id: string): TriggerDefinition | undefined {
    return this.triggers.get(id);
  }

  public listTriggers(): TriggerDefinition[] {
    return Array.from(this.triggers.values());
  }

  public updateTrigger(id: string, updates: Partial<TriggerDefinition>): TriggerDefinition {
    const existing = this.triggers.get(id);
    if (!existing) {
      throw new Error(`Trigger '${id}' not found.`);
    }

    const merged: TriggerDefinition = {
      ...existing,
      ...updates,
      id: existing.id,
      updated_at: new Date().toISOString(),
    };

    const val = TriggerStore.validateTrigger(merged);
    if (!val.valid) {
      throw new Error(`Trigger update invalid: ${val.errors.join('; ')}`);
    }

    this.unindexTrigger(existing);
    this.triggers.set(id, merged);
    this.indexTrigger(merged);

    return merged;
  }

  public deleteTrigger(id: string): boolean {
    const existing = this.triggers.get(id);
    if (!existing) return false;

    this.unindexTrigger(existing);
    return this.triggers.delete(id);
  }

  public enableTrigger(id: string): TriggerDefinition {
    const existing = this.triggers.get(id);
    if (!existing) throw new Error(`Trigger '${id}' not found.`);

    existing.enabled = true;
    existing.status = 'armed';
    if (existing.schedule_config) {
      existing.next_run_at = TriggerScheduler.calculateNextRunAt(
        existing.schedule_config,
        new Date(),
        existing.catch_up
      );
    }
    existing.updated_at = new Date().toISOString();
    return existing;
  }

  public disableTrigger(id: string): TriggerDefinition {
    const existing = this.triggers.get(id);
    if (!existing) throw new Error(`Trigger '${id}' not found.`);

    existing.enabled = false;
    existing.status = 'disabled';
    existing.updated_at = new Date().toISOString();
    return existing;
  }

  /**
   * Efficiently finds triggers that should be evaluated for an incoming event
   */
  public findTriggersForEvent(
    eventType?: string,
    application?: string,
    filePath?: string
  ): TriggerDefinition[] {
    const candidateIds = new Set<string>();

    if (eventType && this.eventTypeIndex.has(eventType.toLowerCase())) {
      this.eventTypeIndex.get(eventType.toLowerCase())!.forEach((id) => candidateIds.add(id));
    }

    if (application && this.applicationIndex.has(application.toLowerCase())) {
      this.applicationIndex.get(application.toLowerCase())!.forEach((id) => candidateIds.add(id));
    }

    if (filePath) {
      const normPath = filePath.toLowerCase().replace(/\\/g, '/');
      for (const [indexedPath, ids] of this.filePathIndex.entries()) {
        if (normPath.includes(indexedPath) || indexedPath.includes(normPath)) {
          ids.forEach((id) => candidateIds.add(id));
        }
      }
    }

    // Only include triggers that have NO specific event/app/path filter
    for (const tr of this.triggers.values()) {
      if (tr.enabled && (tr.trigger_type === 'event' || tr.trigger_type === 'hybrid')) {
        if (!this.triggersWithSpecificFilters.has(tr.id)) {
          candidateIds.add(tr.id);
        }
      }
    }

    return Array.from(candidateIds)
      .map((id) => this.triggers.get(id)!)
      .filter((t) => t && t.enabled);
  }

  /**
   * Finds scheduled triggers that are due for execution at the given time
   */
  public findDueScheduledTriggers(now: Date): TriggerDefinition[] {
    const due: TriggerDefinition[] = [];
    const nowMs = now.getTime();

    for (const tr of this.triggers.values()) {
      if (!tr.enabled || tr.trigger_type === 'event') continue;
      if (!tr.next_run_at) continue;

      const nextMs = new Date(tr.next_run_at).getTime();
      if (nextMs <= nowMs) {
        due.push(tr);
      }
    }

    return due;
  }

  private indexTrigger(trigger: TriggerDefinition): void {
    if (!trigger.condition_tree) return;
    this.extractAndIndex(trigger.id, trigger.condition_tree);
  }

  private extractAndIndex(triggerId: string, node: ConditionNode): void {
    if ('operator' in node && Array.isArray(node.conditions)) {
      for (const child of node.conditions) {
        this.extractAndIndex(triggerId, child);
      }
      return;
    }

    if ('type' in node) {
      const leaf = node as BaseConditionLeaf;

      if (leaf.event_type) {
        this.addToIndex(this.eventTypeIndex, String(leaf.event_type).toLowerCase(), triggerId);
        this.triggersWithSpecificFilters.add(triggerId);
      }
      if (leaf.application) {
        this.addToIndex(this.applicationIndex, String(leaf.application).toLowerCase(), triggerId);
        this.triggersWithSpecificFilters.add(triggerId);
      }
      if (leaf.path) {
        const norm = String(leaf.path).toLowerCase().replace(/\\/g, '/');
        this.addToIndex(this.filePathIndex, norm, triggerId);
        this.triggersWithSpecificFilters.add(triggerId);
      }
    }
  }

  private unindexTrigger(trigger: TriggerDefinition): void {
    const id = trigger.id;
    for (const set of this.eventTypeIndex.values()) set.delete(id);
    for (const set of this.applicationIndex.values()) set.delete(id);
    for (const set of this.filePathIndex.values()) set.delete(id);
    this.triggersWithSpecificFilters.delete(id);
  }

  private addToIndex(indexMap: Map<string, Set<string>>, key: string, id: string): void {
    if (!indexMap.has(key)) {
      indexMap.set(key, new Set());
    }
    indexMap.get(key)!.add(id);
  }
}

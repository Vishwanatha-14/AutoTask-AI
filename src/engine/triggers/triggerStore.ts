/**
 * AutoTask AI - Trigger Store & Fast Event Index with Security Tree Depth Validation
 */

import {
  TriggerDefinition,
  ConditionNode,
  CompoundConditionNode,
  BaseConditionLeaf,
  ScheduleConfig,
} from './types';
import { TriggerScheduler } from './scheduler';
import { PathValidator } from '../security/pathValidator';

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
    if (depth > 10) {
      errors.push('Condition tree depth exceeded maximum allowed security limit (10).');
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

      // Validate filesystem paths in condition leaves
      if (node.path && typeof node.path === 'string') {
        const pathCheck = PathValidator.validatePath(node.path, 'read');
        if (!pathCheck.allowed && pathCheck.reason_code === 'PATH_TRAVERSAL_DETECTED') {
          errors.push(`Security violation in condition path: ${pathCheck.message}`);
        }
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

  public clear(): void {
    this.triggers.clear();
    this.eventTypeIndex.clear();
    this.applicationIndex.clear();
    this.filePathIndex.clear();
    this.triggersWithSpecificFilters.clear();
  }

  public size(): number {
    return this.triggers.size;
  }

  /**
   * Finds all armed triggers that should evaluate for the incoming event
   */
  public findTriggersForEvent(
    eventType?: string,
    application?: string,
    filePath?: string
  ): TriggerDefinition[] {
    const candidateIds = new Set<string>();

    // 1. Triggers indexed by exact event type
    if (eventType) {
      const ids = this.eventTypeIndex.get(eventType.toLowerCase());
      if (ids) ids.forEach((id) => candidateIds.add(id));
    }

    // 2. Triggers indexed by application. Uses the same substring
    // semantics as the condition evaluator ('notepad' must match an event
    // from 'notepad.exe'); otherwise application triggers whose leaf name
    // differs textually from the observed process name never fire.
    if (application) {
      const appLower = application.toLowerCase();
      this.applicationIndex.forEach((idsSet, appKey) => {
        if (appKey === appLower || appKey.includes(appLower) || appLower.includes(appKey)) {
          idsSet.forEach((id) => candidateIds.add(id));
        }
      });
    }

    // 3. Triggers indexed by file path
    if (filePath) {
      const normalizedPath = filePath.toLowerCase().replace(/\\/g, '/');
      const ids = this.filePathIndex.get(normalizedPath);
      if (ids) ids.forEach((id) => candidateIds.add(id));

      // Also check directory path match
      this.filePathIndex.forEach((idsSet, pathKey) => {
        if (normalizedPath.startsWith(pathKey) || pathKey.startsWith(normalizedPath)) {
          idsSet.forEach((id) => candidateIds.add(id));
        }
      });
    }

    // 4. Triggers without specific event indexing (evaluate universally)
    this.triggers.forEach((trigger, id) => {
      if (!this.triggersWithSpecificFilters.has(id)) {
        candidateIds.add(id);
      }
    });

    const results: TriggerDefinition[] = [];
    candidateIds.forEach((id) => {
      const t = this.triggers.get(id);
      if (t && t.enabled && (t.trigger_type === 'event' || t.trigger_type === 'hybrid')) {
        results.push(t);
      }
    });

    return results;
  }

  /**
   * Finds all scheduled or hybrid triggers that are due to execute at or before `fromTime`
   */
  public findDueScheduledTriggers(fromTime: Date = new Date()): TriggerDefinition[] {
    const nowIso = fromTime.toISOString();
    const due: TriggerDefinition[] = [];

    this.triggers.forEach((t) => {
      if (
        t.enabled &&
        (t.trigger_type === 'schedule' || t.trigger_type === 'hybrid') &&
        t.next_run_at &&
        t.next_run_at <= nowIso
      ) {
        due.push(t);
      }
    });

    return due;
  }

  // --- Index Management ---

  private indexTrigger(trigger: TriggerDefinition): void {
    if (!trigger.condition_tree) return;

    let hasIndexedFilter = false;
    const leaves = this.extractLeaves(trigger.condition_tree);

    for (const leaf of leaves) {
      if (leaf.type === 'application_active' || leaf.type === 'application_running') {
        const app = (leaf.application || leaf.value || '').toLowerCase();
        if (app) {
          this.addToIndex(this.applicationIndex, app, trigger.id);
          hasIndexedFilter = true;
        }
      }

      if (leaf.type === 'file_exists' || leaf.type === 'file_not_exists' || leaf.type === 'file_changed') {
        const path = (leaf.path || leaf.value || '').toLowerCase().replace(/\\/g, '/');
        if (path) {
          this.addToIndex(this.filePathIndex, path, trigger.id);
          hasIndexedFilter = true;
        }
      }

      if (leaf.type === 'semantic_event') {
        const eventType = (leaf.event_type || leaf.value || '').toLowerCase();
        if (eventType) {
          this.addToIndex(this.eventTypeIndex, eventType, trigger.id);
          hasIndexedFilter = true;
        }
      }
    }

    if (hasIndexedFilter) {
      this.triggersWithSpecificFilters.add(trigger.id);
    }
  }

  private unindexTrigger(trigger: TriggerDefinition): void {
    this.triggersWithSpecificFilters.delete(trigger.id);

    this.removeFromMapIndex(this.eventTypeIndex, trigger.id);
    this.removeFromMapIndex(this.applicationIndex, trigger.id);
    this.removeFromMapIndex(this.filePathIndex, trigger.id);
  }

  private addToIndex(map: Map<string, Set<string>>, key: string, id: string): void {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(id);
  }

  private removeFromMapIndex(map: Map<string, Set<string>>, id: string): void {
    map.forEach((set, key) => {
      set.delete(id);
      if (set.size === 0) {
        map.delete(key);
      }
    });
  }

  private extractLeaves(node: ConditionNode): BaseConditionLeaf[] {
    const leaves: BaseConditionLeaf[] = [];

    const traverse = (n: ConditionNode) => {
      if ('operator' in n && Array.isArray(n.conditions)) {
        n.conditions.forEach(traverse);
      } else if ('type' in n) {
        leaves.push(n as BaseConditionLeaf);
      }
    };

    traverse(node);
    return leaves;
  }
}

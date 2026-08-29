/**
 * AutoTask AI - Safe Recursive Condition DSL Evaluator
 * 
 * Supports:
 * - Compound operators: AND, OR, NOT (nested trees)
 * - Extensible condition evaluators
 * - Structured evaluation results for telemetry & dry-run inspection
 * - No eval / no exec
 */

import {
  ConditionNode,
  CompoundConditionNode,
  BaseConditionLeaf,
  ConditionEvaluationResult,
  SystemObservationContext,
  ConditionType,
  IClock,
  DayOfWeekName,
} from './types';

export class SystemClock implements IClock {
  public now(): Date {
    return new Date();
  }
  public nowMs(): number {
    return Date.now();
  }
  public nowIso(): string {
    return new Date().toISOString();
  }
}

export class MockClock implements IClock {
  private currentTime: Date;

  constructor(initialTime?: Date | string | number) {
    this.currentTime = initialTime ? new Date(initialTime) : new Date('2026-08-29T10:00:00.000Z');
  }

  public setTime(time: Date | string | number): void {
    this.currentTime = new Date(time);
  }

  public advanceMs(ms: number): void {
    this.currentTime = new Date(this.currentTime.getTime() + ms);
  }

  public advanceSeconds(sec: number): void {
    this.advanceMs(sec * 1000);
  }

  public now(): Date {
    return new Date(this.currentTime);
  }
  public nowMs(): number {
    return this.currentTime.getTime();
  }
  public nowIso(): string {
    return this.currentTime.toISOString();
  }
}

export type LeafConditionHandler = (
  leaf: BaseConditionLeaf,
  context: SystemObservationContext,
  clock: IClock
) => ConditionEvaluationResult;

export class ConditionEvaluator {
  private static leafHandlers: Map<ConditionType, LeafConditionHandler> = new Map();

  static {
    // 1. application_active
    ConditionEvaluator.registerHandler('application_active', (leaf, ctx, clock) => {
      const targetApp = (leaf.application || '').toLowerCase();
      const targetTitle = (leaf.window_title || '').toLowerCase();
      const currentApp = (ctx.active_application || ctx.incoming_event?.application || '').toLowerCase();
      const currentTitle = (ctx.active_window_title || ctx.incoming_event?.window_title || '').toLowerCase();

      let appMatch = true;
      if (targetApp) {
        appMatch = currentApp.includes(targetApp) || targetApp.includes(currentApp);
      }

      let titleMatch = true;
      if (targetTitle) {
        titleMatch = currentTitle.includes(targetTitle);
      }

      const matched = appMatch && titleMatch && (Boolean(currentApp) || Boolean(currentTitle));
      return {
        matched,
        condition_type: 'application_active',
        reason: matched
          ? `Application active matched: '${currentApp || currentTitle}'`
          : `Active application '${currentApp}' / '${currentTitle}' did not match target '${targetApp || targetTitle}'`,
        evaluated_at: clock.nowIso(),
        metadata: { currentApp, currentTitle, targetApp, targetTitle },
      };
    });

    // 2. application_running
    ConditionEvaluator.registerHandler('application_running', (leaf, ctx, clock) => {
      const targetApp = (leaf.application || '').toLowerCase();
      const running = (ctx.running_applications || []).map((a) => a.toLowerCase());
      const matched = running.some((a) => a.includes(targetApp) || targetApp.includes(a));

      return {
        matched,
        condition_type: 'application_running',
        reason: matched
          ? `Application '${targetApp}' is currently running.`
          : `Application '${targetApp}' is not in list of running applications.`,
        evaluated_at: clock.nowIso(),
        metadata: { running_count: running.length, targetApp },
      };
    });

    // 3. file_exists
    ConditionEvaluator.registerHandler('file_exists', (leaf, ctx, clock) => {
      const targetPath = (leaf.path || '').toLowerCase().replace(/\\/g, '/');
      const existing = (ctx.filesystem?.existing_files || []).map((p) => p.toLowerCase().replace(/\\/g, '/'));
      const matched = existing.includes(targetPath) || existing.some((p) => p.endsWith(targetPath) || targetPath.endsWith(p));

      return {
        matched,
        condition_type: 'file_exists',
        reason: matched
          ? `File '${leaf.path}' exists.`
          : `File '${leaf.path}' does not exist.`,
        evaluated_at: clock.nowIso(),
        metadata: { path: leaf.path },
      };
    });

    // 4. file_not_exists
    ConditionEvaluator.registerHandler('file_not_exists', (leaf, ctx, clock) => {
      const targetPath = (leaf.path || '').toLowerCase().replace(/\\/g, '/');
      const existing = (ctx.filesystem?.existing_files || []).map((p) => p.toLowerCase().replace(/\\/g, '/'));
      const exists = existing.includes(targetPath) || existing.some((p) => p.endsWith(targetPath) || targetPath.endsWith(p));
      const matched = !exists;

      return {
        matched,
        condition_type: 'file_not_exists',
        reason: matched
          ? `Verified file '${leaf.path}' does not exist.`
          : `File '${leaf.path}' unexpectedly exists.`,
        evaluated_at: clock.nowIso(),
        metadata: { path: leaf.path },
      };
    });

    // 5. file_changed
    ConditionEvaluator.registerHandler('file_changed', (leaf, ctx, clock) => {
      const targetPath = (leaf.path || '').toLowerCase().replace(/\\/g, '/');
      const eventDetails = ctx.incoming_event?.details || {};
      const eventPath = (eventDetails.path || eventDetails.file_path || ctx.incoming_event?.element_name || '')
        .toLowerCase()
        .replace(/\\/g, '/');

      const isPathMatch = eventPath && (eventPath === targetPath || eventPath.endsWith(targetPath) || targetPath.endsWith(eventPath));
      const isFileEvent = ctx.incoming_event?.type === 'file_changed' || ctx.incoming_event?.action_type === 'file_modified';

      const matched = Boolean(isPathMatch || (isFileEvent && !targetPath));

      return {
        matched,
        condition_type: 'file_changed',
        reason: matched
          ? `File change event detected on '${leaf.path || eventPath}'`
          : `No change detected for target file '${leaf.path}'`,
        evaluated_at: clock.nowIso(),
        metadata: { targetPath, eventPath },
      };
    });

    // 6. folder_contains
    ConditionEvaluator.registerHandler('folder_contains', (leaf, ctx, clock) => {
      const folderPath = (leaf.path || '').toLowerCase().replace(/\\/g, '/');
      const pattern = leaf.pattern || '*';
      const existing = ctx.filesystem?.existing_files || [];
      const folderFiles = existing
        .map((p) => p.replace(/\\/g, '/'))
        .filter((p) => p.toLowerCase().startsWith(folderPath));

      let matched = false;
      if (pattern === '*' || pattern === '*.*') {
        matched = folderFiles.length > 0;
      } else {
        const regexStr = '^' + pattern.replace(/\./g, '\\.').replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
        const regex = new RegExp(regexStr, 'i');
        matched = folderFiles.some((f) => {
          const fileName = f.split('/').pop() || '';
          return regex.test(fileName);
        });
      }

      return {
        matched,
        condition_type: 'folder_contains',
        reason: matched
          ? `Folder '${leaf.path}' contains files matching pattern '${pattern}' (found ${folderFiles.length} files).`
          : `Folder '${leaf.path}' does not contain files matching '${pattern}'.`,
        evaluated_at: clock.nowIso(),
        metadata: { folderPath, pattern, matching_count: folderFiles.length },
      };
    });

    // 7. time
    ConditionEvaluator.registerHandler('time', (leaf, ctx, clock) => {
      const now = ctx.current_time || clock.now();
      const targetTimeStr = leaf.value || leaf.time; // e.g. "18:00"
      const op = leaf.operator || '>=';

      if (!targetTimeStr || typeof targetTimeStr !== 'string') {
        return {
          matched: false,
          condition_type: 'time',
          reason: 'Invalid or missing time comparison value.',
          evaluated_at: clock.nowIso(),
        };
      }

      const [targetH, targetM] = targetTimeStr.split(':').map((n) => parseInt(n, 10));
      const targetMinutes = targetH * 60 + (targetM || 0);

      // Support timezone or default to UTC
      let currentMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
      if (leaf.timezone && leaf.timezone.toUpperCase() !== 'UTC') {
        try {
          const tzDateStr = now.toLocaleTimeString('en-GB', { timeZone: leaf.timezone, hour12: false });
          const [h, m] = tzDateStr.split(':').map((n) => parseInt(n, 10));
          currentMinutes = h * 60 + m;
        } catch {
          currentMinutes = now.getHours() * 60 + now.getMinutes();
        }
      }

      let matched = false;
      switch (op) {
        case '>=':
          matched = currentMinutes >= targetMinutes;
          break;
        case '<=':
          matched = currentMinutes <= targetMinutes;
          break;
        case '>':
          matched = currentMinutes > targetMinutes;
          break;
        case '<':
          matched = currentMinutes < targetMinutes;
          break;
        case '==':
        case '=':
          matched = currentMinutes === targetMinutes;
          break;
        default:
          matched = false;
      }

      const currentFormatted = `${String(Math.floor(currentMinutes / 60)).padStart(2, '0')}:${String(
        currentMinutes % 60
      ).padStart(2, '0')}`;

      return {
        matched,
        condition_type: 'time',
        reason: matched
          ? `Current time (${currentFormatted}) satisfied condition: '${op} ${targetTimeStr}'`
          : `Current time (${currentFormatted}) did not satisfy condition: '${op} ${targetTimeStr}'`,
        evaluated_at: clock.nowIso(),
        metadata: { currentMinutes, targetMinutes, op, timezone: leaf.timezone },
      };
    });

    // 8. day_of_week
    ConditionEvaluator.registerHandler('day_of_week', (leaf, ctx, clock) => {
      const now = ctx.current_time || clock.now();
      const daysMap: DayOfWeekName[] = [
        'SUNDAY',
        'MONDAY',
        'TUESDAY',
        'WEDNESDAY',
        'THURSDAY',
        'FRIDAY',
        'SATURDAY',
      ];
      const currentDay = daysMap[now.getDay()];
      const targetDays: DayOfWeekName[] = Array.isArray(leaf.values)
        ? leaf.values.map((d: string) => d.toUpperCase() as DayOfWeekName)
        : leaf.value
        ? [leaf.value.toUpperCase() as DayOfWeekName]
        : [];

      const matched = targetDays.includes(currentDay);

      return {
        matched,
        condition_type: 'day_of_week',
        reason: matched
          ? `Current day '${currentDay}' is in target days [${targetDays.join(', ')}]`
          : `Current day '${currentDay}' is not in target days [${targetDays.join(', ')}]`,
        evaluated_at: clock.nowIso(),
        metadata: { currentDay, targetDays },
      };
    });

    // 9. semantic_event
    ConditionEvaluator.registerHandler('semantic_event', (leaf, ctx, clock) => {
      const inc = ctx.incoming_event;
      if (!inc) {
        return {
          matched: false,
          condition_type: 'semantic_event',
          reason: 'No incoming semantic event in context.',
          evaluated_at: clock.nowIso(),
        };
      }

      const targetEventType = (leaf.event_type || leaf.action_type || '').toLowerCase();
      const targetApp = (leaf.application || '').toLowerCase();
      const incEventType = (inc.type || inc.action_type || '').toLowerCase();
      const incApp = (inc.application || '').toLowerCase();

      let eventTypeMatch = true;
      if (targetEventType) {
        eventTypeMatch = incEventType === targetEventType || incEventType.includes(targetEventType);
      }

      let appMatch = true;
      if (targetApp) {
        appMatch = incApp.includes(targetApp) || targetApp.includes(incApp);
      }

      const matched = eventTypeMatch && appMatch;

      return {
        matched,
        condition_type: 'semantic_event',
        reason: matched
          ? `Semantic event matched: type='${incEventType}', app='${incApp}'`
          : `Semantic event mismatch (incoming type='${incEventType}', app='${incApp}' vs target type='${targetEventType}', app='${targetApp}')`,
        evaluated_at: clock.nowIso(),
        metadata: { incEventType, incApp, targetEventType, targetApp },
      };
    });

    // 10. user_inactive
    ConditionEvaluator.registerHandler('user_inactive', (leaf, ctx, clock) => {
      const nowMs = (ctx.current_time ? ctx.current_time.getTime() : clock.nowMs());
      const requiredDurationSec = Number(leaf.duration_seconds || leaf.seconds || 300);

      let lastActivityMs = nowMs;
      if (ctx.last_user_activity_at) {
        lastActivityMs = typeof ctx.last_user_activity_at === 'number'
          ? ctx.last_user_activity_at
          : new Date(ctx.last_user_activity_at).getTime();
      }

      const inactiveSec = Math.max(0, (nowMs - lastActivityMs) / 1000);
      const matched = inactiveSec >= requiredDurationSec;

      return {
        matched,
        condition_type: 'user_inactive',
        reason: matched
          ? `User inactive for ${inactiveSec.toFixed(1)}s (threshold: >= ${requiredDurationSec}s)`
          : `User only inactive for ${inactiveSec.toFixed(1)}s (threshold: >= ${requiredDurationSec}s)`,
        evaluated_at: clock.nowIso(),
        metadata: { inactiveSec, requiredDurationSec },
      };
    });
  }

  public static registerHandler(type: ConditionType, handler: LeafConditionHandler): void {
    ConditionEvaluator.leafHandlers.set(type, handler);
  }

  /**
   * Recursively evaluates a condition tree against the given system context
   */
  public static evaluate(
    node: ConditionNode | undefined,
    context: SystemObservationContext = {},
    clock: IClock = new SystemClock()
  ): ConditionEvaluationResult {
    if (!node) {
      return {
        matched: true,
        reason: 'Empty or undefined condition tree evaluated as unconditional TRUE.',
        evaluated_at: clock.nowIso(),
      };
    }

    // Leaf node (has explicit type)
    if ('type' in node && node.type) {
      return ConditionEvaluator.evaluateLeaf(node as BaseConditionLeaf, context, clock);
    }

    // Check if compound node (operator: AND / OR / NOT)
    if ('operator' in node && node.operator) {
      return ConditionEvaluator.evaluateCompound(node as CompoundConditionNode, context, clock);
    }

    return {
      matched: false,
      reason: 'Malformed condition node: missing both operator and type fields.',
      evaluated_at: clock.nowIso(),
    };
  }

  private static evaluateCompound(
    compound: CompoundConditionNode,
    context: SystemObservationContext,
    clock: IClock
  ): ConditionEvaluationResult {
    const operator = compound.operator;
    const children = compound.conditions || [];

    if (!Array.isArray(children) || children.length === 0) {
      return {
        matched: false,
        operator,
        reason: `Compound '${operator}' node contains no child conditions.`,
        evaluated_at: clock.nowIso(),
        children: [],
      };
    }

    const childResults = children.map((c) => ConditionEvaluator.evaluate(c, context, clock));

    switch (operator) {
      case 'AND': {
        const allMatched = childResults.every((r) => r.matched);
        return {
          matched: allMatched,
          operator: 'AND',
          reason: allMatched
            ? `All ${childResults.length} conditions in AND block matched.`
            : `One or more conditions in AND block failed.`,
          evaluated_at: clock.nowIso(),
          children: childResults,
        };
      }

      case 'OR': {
        const anyMatched = childResults.some((r) => r.matched);
        return {
          matched: anyMatched,
          operator: 'OR',
          reason: anyMatched
            ? `At least one condition in OR block matched.`
            : `None of the ${childResults.length} conditions in OR block matched.`,
          evaluated_at: clock.nowIso(),
          children: childResults,
        };
      }

      case 'NOT': {
        const first = childResults[0];
        const inverted = !first.matched;
        return {
          matched: inverted,
          operator: 'NOT',
          reason: inverted
            ? `NOT block successfully inverted child condition to TRUE.`
            : `NOT block inverted child condition to FALSE.`,
          evaluated_at: clock.nowIso(),
          children: [first],
        };
      }

      default:
        return {
          matched: false,
          operator,
          reason: `Unrecognized logical operator '${operator}'. Supported operators: AND, OR, NOT.`,
          evaluated_at: clock.nowIso(),
          children: childResults,
        };
    }
  }

  private static evaluateLeaf(
    leaf: BaseConditionLeaf,
    context: SystemObservationContext,
    clock: IClock
  ): ConditionEvaluationResult {
    const handler = ConditionEvaluator.leafHandlers.get(leaf.type);
    if (!handler) {
      return {
        matched: false,
        condition_type: leaf.type,
        reason: `Unknown condition type '${leaf.type}'.`,
        evaluated_at: clock.nowIso(),
      };
    }

    try {
      return handler(leaf, context, clock);
    } catch (err: any) {
      return {
        matched: false,
        condition_type: leaf.type,
        reason: `Condition evaluation threw an error: ${err.message}`,
        evaluated_at: clock.nowIso(),
      };
    }
  }
}

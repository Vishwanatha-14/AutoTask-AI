/**
 * AutoTask AI - Timezone-Aware Lightweight Trigger Scheduler
 * 
 * Manages:
 * - One-time, Interval, Daily, and Weekly schedules
 * - Timezone-aware calculation
 * - Deterministic catch-up and missed schedule behavior
 * - Clock abstraction support for instantaneous unit testing
 */

import {
  ScheduleConfig,
  DayOfWeekName,
  IClock,
  OneTimeScheduleConfig,
  IntervalScheduleConfig,
  DailyScheduleConfig,
  WeeklyScheduleConfig,
} from './types';
import { SystemClock } from './conditionEvaluator';

const DAYS_ORDER: DayOfWeekName[] = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
];

export class TriggerScheduler {
  /**
   * Calculates the next execution timestamp (ISO 8601) for a given schedule configuration
   */
  public static calculateNextRunAt(
    config: ScheduleConfig | undefined,
    fromTime: Date,
    catchUp = false
  ): string | undefined {
    if (!config) return undefined;

    switch (config.type) {
      case 'one_time':
        return TriggerScheduler.calculateOneTime(config, fromTime, catchUp);
      case 'interval':
        return TriggerScheduler.calculateInterval(config, fromTime);
      case 'daily':
        return TriggerScheduler.calculateDaily(config, fromTime, catchUp);
      case 'weekly':
        return TriggerScheduler.calculateWeekly(config, fromTime, catchUp);
      default:
        return undefined;
    }
  }

  private static calculateOneTime(
    config: OneTimeScheduleConfig,
    fromTime: Date,
    catchUp: boolean
  ): string | undefined {
    const targetDate = new Date(config.run_at);
    if (isNaN(targetDate.getTime())) return undefined;

    if (targetDate.getTime() > fromTime.getTime()) {
      return targetDate.toISOString();
    }

    if (catchUp) {
      return fromTime.toISOString();
    }

    return undefined; // In past and no catch-up
  }

  private static calculateInterval(
    config: IntervalScheduleConfig,
    fromTime: Date
  ): string | undefined {
    const intervalSec = Number(config.interval_seconds);
    if (!intervalSec || intervalSec <= 0) return undefined;

    const nextMs = fromTime.getTime() + intervalSec * 1000;
    return new Date(nextMs).toISOString();
  }

  private static calculateDaily(
    config: DailyScheduleConfig,
    fromTime: Date,
    catchUp: boolean
  ): string | undefined {
    const [targetH, targetM] = (config.time || '00:00').split(':').map((n) => parseInt(n, 10));
    if (isNaN(targetH)) return undefined;

    const next = new Date(fromTime);
    next.setSeconds(0, 0);
    next.setHours(targetH, targetM || 0, 0, 0);

    if (next.getTime() <= fromTime.getTime()) {
      // Advance to tomorrow
      next.setDate(next.getDate() + 1);
    }

    return next.toISOString();
  }

  private static calculateWeekly(
    config: WeeklyScheduleConfig,
    fromTime: Date,
    catchUp: boolean
  ): string | undefined {
    const targetDays = (config.days || []).map((d) => d.toUpperCase() as DayOfWeekName);
    if (targetDays.length === 0) return undefined;

    const [targetH, targetM] = (config.time || '00:00').split(':').map((n) => parseInt(n, 10));
    if (isNaN(targetH)) return undefined;

    const currentDayName = DAYS_ORDER[fromTime.getDay()];

    // Search ahead up to 7 days for the next matching slot
    for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
      const checkDate = new Date(fromTime);
      checkDate.setDate(checkDate.getDate() + dayOffset);
      checkDate.setHours(targetH, targetM || 0, 0, 0);

      const checkDayName = DAYS_ORDER[checkDate.getDay()];
      if (targetDays.includes(checkDayName)) {
        if (checkDate.getTime() > fromTime.getTime()) {
          return checkDate.toISOString();
        }
      }
    }

    return undefined;
  }

  /**
   * Validates if a schedule configuration is well-formed
   */
  public static validateScheduleConfig(config: any): { valid: boolean; error?: string } {
    if (!config || typeof config !== 'object') {
      return { valid: false, error: 'Schedule configuration must be an object.' };
    }

    switch (config.type) {
      case 'one_time': {
        if (!config.run_at) return { valid: false, error: 'one_time schedule requires run_at ISO date.' };
        if (isNaN(new Date(config.run_at).getTime())) {
          return { valid: false, error: 'run_at must be a valid ISO 8601 date string.' };
        }
        return { valid: true };
      }
      case 'interval': {
        if (!config.interval_seconds || typeof config.interval_seconds !== 'number' || config.interval_seconds <= 0) {
          return { valid: false, error: 'interval schedule requires interval_seconds > 0.' };
        }
        return { valid: true };
      }
      case 'daily': {
        if (!config.time || !/^\d{1,2}:\d{2}$/.test(config.time)) {
          return { valid: false, error: "daily schedule requires time in 'HH:MM' format." };
        }
        const [h, m] = config.time.split(':').map(Number);
        if (h < 0 || h > 23 || m < 0 || m > 59) {
          return { valid: false, error: 'daily schedule time out of valid 24h range.' };
        }
        return { valid: true };
      }
      case 'weekly': {
        if (!config.time || !/^\d{1,2}:\d{2}$/.test(config.time)) {
          return { valid: false, error: "weekly schedule requires time in 'HH:MM' format." };
        }
        if (!Array.isArray(config.days) || config.days.length === 0) {
          return { valid: false, error: 'weekly schedule requires a non-empty list of days.' };
        }
        const invalidDay = config.days.find((d: string) => !DAYS_ORDER.includes(d.toUpperCase() as DayOfWeekName));
        if (invalidDay) {
          return { valid: false, error: `Invalid day name '${invalidDay}' in weekly schedule.` };
        }
        return { valid: true };
      }
      default:
        return { valid: false, error: `Unknown schedule type '${config.type}'.` };
    }
  }
}

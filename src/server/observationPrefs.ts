/**
 * AutoTask AI - Observation Autostart Preference (side-effect free)
 *
 * The user's observation intent persists in the existing settings storage
 * under OBSERVATION_ENABLED_KEY (default false: observation is opt-in).
 * The backend starts the production observer on boot only when enabled,
 * reuses the single ObservationEngineManager provider (no second
 * instance), and routes events through the existing privacy-filtered
 * pipeline. Stopping (pause / emergency stop) persists disabled.
 */

export const OBSERVATION_ENABLED_KEY = 'observation_enabled';

export function isObservationEnabled(
  readSetting: (key: string, defaultValue: boolean) => boolean
): boolean {
  try {
    return readSetting(OBSERVATION_ENABLED_KEY, false) === true;
  } catch {
    return false;
  }
}

export function setObservationEnabled(
  writeSetting: (key: string, value: boolean) => void,
  enabled: boolean
): void {
  writeSetting(OBSERVATION_ENABLED_KEY, enabled);
}

/**
 * Applies the persisted preference exactly once. Returns what happened so
 * callers can audit accurately. Never starts twice, never starts when
 * disabled, and surfaces starter failures without throwing.
 */
export async function applyObservationPreference(options: {
  enabled: boolean;
  alreadyRunning: boolean;
  starter: () => Promise<void>;
}): Promise<'started' | 'already-running' | 'disabled' | 'failed'> {
  if (!options.enabled) {
    return 'disabled';
  }
  if (options.alreadyRunning) {
    return 'already-running';
  }
  try {
    await options.starter();
    return 'started';
  } catch {
    return 'failed';
  }
}

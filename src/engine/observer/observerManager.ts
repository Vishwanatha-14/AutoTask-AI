/**
 * AutoTask AI - Observation Engine Factory & Lifecycle Manager
 * 
 * Selects between WindowsDesktopObserver (Production) and SimulationObserver (Testing)
 * based on OBSERVATION_MODE environment variable, host platform, and explicit test configuration.
 */

import { IObservationProvider, ObservationMode, ObserverDiagnosticStatus } from './types';
import { WindowsDesktopObserver, WindowsObserverOptions } from './windowsDesktopObserver';
import { SimulationObserver, SimulatedEventScriptItem } from './simulationObserver';

export interface ObserverFactoryConfig {
  mode?: ObservationMode;
  pollingIntervalMs?: number;
  ignoredApps?: string[];
  simulationScript?: SimulatedEventScriptItem[];
}

export class ObservationEngineManager {
  private static instance: ObservationEngineManager | null = null;
  private currentProvider: IObservationProvider;
  private mode: ObservationMode;

  constructor(config: ObserverFactoryConfig = {}) {
    // Mode determination: Check explicit config -> process.env.OBSERVATION_MODE -> default to production
    const envMode = (process.env.OBSERVATION_MODE || '').toLowerCase();
    const resolvedMode: ObservationMode =
      config.mode || (envMode === 'simulation' ? 'simulation' : 'production');

    this.mode = resolvedMode;

    if (this.mode === 'production') {
      this.currentProvider = new WindowsDesktopObserver({
        pollingIntervalMs: config.pollingIntervalMs || 1500,
        ignoredApps: config.ignoredApps,
      });
    } else {
      this.currentProvider = new SimulationObserver(config.simulationScript, config.pollingIntervalMs || 3000);
    }
  }

  public static getInstance(config?: ObserverFactoryConfig): ObservationEngineManager {
    if (!ObservationEngineManager.instance) {
      ObservationEngineManager.instance = new ObservationEngineManager(config);
    }
    return ObservationEngineManager.instance;
  }

  public static resetInstance(): void {
    if (ObservationEngineManager.instance) {
      ObservationEngineManager.instance.getProvider().stop().catch(() => {});
      ObservationEngineManager.instance = null;
    }
  }

  public getProvider(): IObservationProvider {
    return this.currentProvider;
  }

  public getMode(): ObservationMode {
    return this.mode;
  }

  public setMode(newMode: ObservationMode, config?: ObserverFactoryConfig): void {
    if (this.mode === newMode && this.currentProvider) return;

    this.currentProvider.stop().catch(() => {});
    this.mode = newMode;

    if (newMode === 'production') {
      this.currentProvider = new WindowsDesktopObserver({
        pollingIntervalMs: config?.pollingIntervalMs || 1500,
        ignoredApps: config?.ignoredApps,
      });
    } else {
      this.currentProvider = new SimulationObserver(config?.simulationScript, config?.pollingIntervalMs || 3000);
    }
  }

  public getStatus(): ObserverDiagnosticStatus {
    return this.currentProvider.getStatus();
  }
}

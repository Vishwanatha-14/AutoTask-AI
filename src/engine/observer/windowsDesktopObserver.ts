/**
 * AutoTask AI - Real Windows Desktop Observer (Windows 11 ARM64 / x64 Compatible)
 * 
 * Responsibilities:
 * - Real desktop observation using Windows native APIs (Win32 via WindowsNativeBridge)
 * - Polls and tracks foreground application / window transitions cleanly
 * - Runs through the strict 8-step privacy pipeline:
 *     Native Event -> Privacy Filter -> Semantic Normalization -> Context Extraction -> Event Pipeline -> Trigger Engine -> Persistence -> Telemetry
 * - Explicitly rejects secret extraction, passwords, credentials, and raw keystrokes
 * - Immediate safe error reporting if native APIs are unavailable (no fake events in production!)
 */

import {
  IObservationProvider,
  ObservationMode,
  NativeWindowInfo,
  ObserverDiagnosticStatus,
} from './types';
import { WindowsNativeBridge } from './windowsNativeBridge';
import { SemanticNormalizer } from './semanticNormalizer';
import { PrivacyFilter } from '../security/privacyFilter';
import { SemanticEvent } from '../../types';

export interface WindowsObserverOptions {
  pollingIntervalMs?: number;
  ignoredApps?: string[];
  redactSensitiveTitles?: boolean;
  queryActiveWindow?: () => Promise<NativeWindowInfo | null>;
}

export class WindowsDesktopObserver implements IObservationProvider {
  public readonly mode: ObservationMode = 'production';
  public readonly engineName: string = 'WindowsDesktopNativeObserver';

  private isRunning: boolean = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private lastPollStartedAt: number = 0;
  private pollingIntervalMs: number;
  private ignoredApps: Set<string>;
  private redactSensitiveTitles: boolean;
  private queryActiveWindow: () => Promise<NativeWindowInfo | null>;

  private lastWindow: NativeWindowInfo | null = null;
  private lastEventTimestamp: string | undefined;
  private eventsEmittedCount: number = 0;
  private lastError: string | null = null;

  private onEventCallback?: (event: SemanticEvent) => void;
  private onErrorCallback?: (error: Error) => void;
  private pollInFlight: boolean = false;

  constructor(options: WindowsObserverOptions = {}) {
    this.pollingIntervalMs = options.pollingIntervalMs || 1000;
    this.queryActiveWindow = options.queryActiveWindow || (() => WindowsNativeBridge.queryActiveWindow());
    this.ignoredApps = new Set(
      (options.ignoredApps || [
        '1password.exe',
        'keepass.exe',
        'bitwarden.exe',
        'signal.exe',
        'authenticator.exe',
      ]).map((a) => a.toLowerCase())
    );
    this.redactSensitiveTitles = options.redactSensitiveTitles !== false;
  }

  public get isSupported(): boolean {
    return WindowsNativeBridge.isSupported();
  }

  public updatePrivacyConfig(ignoredApps?: string[], redactTitles?: boolean): void {
    if (ignoredApps) {
      this.ignoredApps = new Set(ignoredApps.map((a) => a.toLowerCase()));
    }
    if (redactTitles !== undefined) {
      this.redactSensitiveTitles = redactTitles;
    }
  }

  public async getActiveWindow(): Promise<NativeWindowInfo | null> {
    return WindowsNativeBridge.queryActiveWindow();
  }

  public async start(
    onEvent: (event: SemanticEvent) => void,
    onError?: (error: Error) => void
  ): Promise<void> {
    if (this.isRunning) {
      return;
    }

    this.onEventCallback = onEvent;
    this.onErrorCallback = onError;

    if (!this.isSupported) {
      const err = new Error(
        `[AutoTask Observer] Production Windows desktop observation is not supported on platform '${process.platform}'. Native Windows APIs require Windows 11 ARM64 or x64.`
      );
      this.lastError = err.message;
      if (onError) onError(err);
      throw err;
    }

    this.isRunning = true;
    this.lastError = null;

    // Initial capture
    await this.pollOnce();

    // Start background polling loop
    this.scheduleNextPoll();
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.lastWindow = null;
  }

  private scheduleNextPoll(): void {
    if (!this.isRunning || this.pollTimer) return;

    const elapsedSincePollStart = Date.now() - this.lastPollStartedAt;
    const delay = Math.max(0, this.pollingIntervalMs - elapsedSincePollStart);
    this.pollTimer = setTimeout(async () => {
      this.pollTimer = null;
      await this.pollOnce();
      this.scheduleNextPoll();
    }, delay);
  }

  public getStatus(): ObserverDiagnosticStatus {
    const platformInfo = WindowsNativeBridge.getPlatformInfo();
    return {
      mode: this.mode,
      is_running: this.isRunning,
      is_supported: this.isSupported,
      engine_name: this.engineName,
      architecture: platformInfo.arch,
      platform: platformInfo.platform,
      events_emitted_count: this.eventsEmittedCount,
      last_event_at: this.lastEventTimestamp,
      last_window: this.lastWindow,
      last_error: this.lastError,
    };
  }

  /**
   * Internal polling cycle: Inspects foreground window, filters privacy, normalizes, emits
   */
  private async pollOnce(): Promise<void> {
    if (!this.isRunning || this.pollInFlight) return;

    this.pollInFlight = true;
    this.lastPollStartedAt = Date.now();

    try {
      const currentWin = await this.queryActiveWindow();
      if (!this.isRunning) return;
      this.lastError = null;
      if (!currentWin) {
        return;
      }

      // Check if window or process changed from last observation
      const isSameWindow =
        this.lastWindow &&
        this.lastWindow.process_id === currentWin.process_id &&
        this.lastWindow.window_title === currentWin.window_title &&
        (this.lastWindow.hwnd === undefined || currentWin.hwnd === undefined ||
          this.lastWindow.hwnd === currentWin.hwnd);

      if (isSameWindow) {
        return;
      }

      const procLower = currentWin.process_name.toLowerCase();

      // Step 1: Privacy Filter - Ignore password managers / sensitive apps
      if (this.ignoredApps.has(procLower)) {
        this.lastWindow = currentWin;
        return;
      }

      // Step 2: Privacy Filter - Redact sensitive titles (e.g. password reset / auth tokens)
      let cleanWin = { ...currentWin };
      if (this.redactSensitiveTitles) {
        cleanWin.window_title = PrivacyFilter.sanitize(cleanWin.window_title);
      }

      // Step 3: Semantic Normalization
      const semanticEvent = SemanticNormalizer.normalizeWindowTransition(
        cleanWin,
        this.lastWindow
      );

      // Step 4: Final Privacy Sanitization Pass on entire payload
      const sanitizedEvent = PrivacyFilter.sanitize(semanticEvent) as SemanticEvent;

      this.lastWindow = currentWin;
      this.lastEventTimestamp = sanitizedEvent.timestamp;
      this.eventsEmittedCount++;

      // Step 5: Emit event downstream
      if (this.onEventCallback) {
        this.onEventCallback(sanitizedEvent);
      }
    } catch (err: any) {
      if (!this.isRunning) return;
      const error = err instanceof Error ? err : new Error('Error during window poll');
      const errorMessage = error.message || 'Error during window poll';
      if (this.lastError !== errorMessage) {
        this.lastError = errorMessage;
        this.onErrorCallback?.(error);
      }
    } finally {
      this.pollInFlight = false;
    }
  }
}

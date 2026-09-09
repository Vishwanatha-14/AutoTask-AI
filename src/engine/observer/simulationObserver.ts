/**
 * AutoTask AI - Explicit Simulation Observer (Testing & Diagnostic Mode)
 * 
 * Generates deterministic or scripted test scenarios for integration tests
 * without calling physical OS APIs.
 */

import {
  IObservationProvider,
  ObservationMode,
  NativeWindowInfo,
  ObserverDiagnosticStatus,
} from './types';
import { SemanticEvent } from '../../types';
import { PrivacyFilter } from '../security/privacyFilter';

export interface SimulatedEventScriptItem {
  application: string;
  window_title: string;
  action_type: string;
  element_name: string;
  element_type: string;
  context?: Record<string, any>;
  delayMs?: number;
}

export class SimulationObserver implements IObservationProvider {
  public readonly mode: ObservationMode = 'simulation';
  public readonly isSupported: boolean = true;
  public readonly engineName: string = 'ScriptedSimulationObserver';

  private isRunning: boolean = false;
  private scriptTimer: NodeJS.Timeout | null = null;
  private script: SimulatedEventScriptItem[] = [];
  private currentScriptIndex: number = 0;
  private intervalMs: number = 3000;

  private activeMockWindow: NativeWindowInfo | null = null;
  private eventsEmittedCount: number = 0;
  private lastEventTimestamp: string | undefined;

  private onEventCallback?: (event: SemanticEvent) => void;
  private onErrorCallback?: (error: Error) => void;

  constructor(customScript?: SimulatedEventScriptItem[], intervalMs = 3000) {
    this.intervalMs = intervalMs;
    this.script = customScript || [
      {
        application: 'EXCEL.EXE',
        window_title: 'Q3_Operations_Financials.xlsx',
        action_type: 'focus_spreadsheet',
        element_name: 'Q3_Operations_Financials',
        element_type: 'spreadsheet_workbook',
        context: { file_path: 'C:/Finance/Q3_Operations_Financials.xlsx' },
      },
      {
        application: 'chrome.exe',
        window_title: 'Salesforce Enterprise CRM - Leads',
        action_type: 'navigate_page',
        element_name: 'Salesforce Enterprise CRM - Leads',
        element_type: 'browser_tab',
        context: { url: 'https://salesforce.internal/leads' },
      },
      {
        application: 'OUTLOOK.EXE',
        window_title: 'Invoice_Vendor_Q3_Statement.pdf - Mail',
        action_type: 'read_inbox',
        element_name: 'Invoice_Vendor_Q3_Statement.pdf',
        element_type: 'mail_client',
        context: { attachment: 'Statement.pdf' },
      },
    ];
  }

  public setScript(script: SimulatedEventScriptItem[]): void {
    this.script = script;
    this.currentScriptIndex = 0;
  }

  public async getActiveWindow(): Promise<NativeWindowInfo | null> {
    return this.activeMockWindow;
  }

  public async start(
    onEvent: (event: SemanticEvent) => void,
    onError?: (error: Error) => void
  ): Promise<void> {
    if (this.isRunning) return;

    this.isRunning = true;
    this.onEventCallback = onEvent;
    this.onErrorCallback = onError;

    // Emit initial event
    this.emitNext();

    this.scriptTimer = setInterval(() => {
      this.emitNext();
    }, this.intervalMs);
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    if (this.scriptTimer) {
      clearInterval(this.scriptTimer);
      this.scriptTimer = null;
    }
  }

  public getStatus(): ObserverDiagnosticStatus {
    return {
      mode: this.mode,
      is_running: this.isRunning,
      is_supported: this.isSupported,
      engine_name: this.engineName,
      architecture: process.arch,
      platform: process.platform,
      events_emitted_count: this.eventsEmittedCount,
      last_event_at: this.lastEventTimestamp,
      last_window: this.activeMockWindow,
      last_error: null,
    };
  }

  /**
   * Directly pushes a custom synthetic event through the observer pipeline (useful for unit tests)
   */
  public injectTestEvent(rawEvent: Partial<SemanticEvent>): void {
    const eventId = `evt-sim-${Date.now()}`;
    const fullEvent: SemanticEvent = {
      id: rawEvent.id || eventId,
      event_id: rawEvent.event_id || eventId,
      timestamp: rawEvent.timestamp || new Date().toISOString(),
      application: rawEvent.application || 'TEST_APP.EXE',
      window_title: rawEvent.window_title || 'Test Window',
      action_type: rawEvent.action_type || 'test_action',
      element_name: rawEvent.element_name || 'Test Element',
      element_type: rawEvent.element_type || 'test_element_type',
      context: rawEvent.context || {},
      sensitivity: rawEvent.sensitivity || 'normal',
    };

    const sanitized = PrivacyFilter.sanitize(fullEvent) as SemanticEvent;
    this.eventsEmittedCount++;
    this.lastEventTimestamp = sanitized.timestamp;

    if (this.onEventCallback) {
      this.onEventCallback(sanitized);
    }
  }

  private emitNext(): void {
    if (!this.isRunning || this.script.length === 0) return;

    const item = this.script[this.currentScriptIndex % this.script.length];
    this.currentScriptIndex++;

    this.activeMockWindow = {
      process_id: 1000 + this.currentScriptIndex,
      process_name: item.application,
      window_title: item.window_title,
      hwnd: 5000 + this.currentScriptIndex,
      timestamp: new Date().toISOString(),
    };

    const eventId = `evt-sim-${Date.now()}-${this.currentScriptIndex}`;
    const rawEvent: SemanticEvent = {
      id: eventId,
      event_id: eventId,
      timestamp: new Date().toISOString(),
      application: item.application,
      window_title: item.window_title,
      action_type: item.action_type,
      element_name: item.element_name,
      element_type: item.element_type,
      context: {
        ...item.context,
        simulated: true,
      },
      sensitivity: 'normal',
    };

    const sanitized = PrivacyFilter.sanitize(rawEvent) as SemanticEvent;
    this.eventsEmittedCount++;
    this.lastEventTimestamp = sanitized.timestamp;

    if (this.onEventCallback) {
      this.onEventCallback(sanitized);
    }
  }
}

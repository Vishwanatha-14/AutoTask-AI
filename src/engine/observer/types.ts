/**
 * AutoTask AI - Observation Engine Types & Contracts
 */

import { SemanticEvent } from '../../types';

export type ObservationMode = 'production' | 'simulation';

export interface NativeWindowInfo {
  process_id: number;
  process_name: string;        // e.g. "EXCEL.EXE", "chrome.exe", "msedge.exe"
  window_title: string;        // e.g. "Q3 Financials - Excel"
  class_name?: string;         // e.g. "XLMAIN", "Chrome_WidgetWin_1"
  hwnd?: number;               // Window handle integer
  timestamp: string;
}

export interface NativeUIContext {
  active_application: string;
  active_window_title: string;
  process_id?: number;
  ui_element_focused?: string;
  element_type?: string;
  interaction_type?: string;
}

export interface IObservationProvider {
  readonly mode: ObservationMode;
  readonly isSupported: boolean;
  readonly engineName: string;

  /**
   * Start desktop observation.
   * @param onEvent Callback receiving filtered & normalized SemanticEvents
   * @param onError Callback receiving fatal or recoverable observation errors
   */
  start(
    onEvent: (event: SemanticEvent) => void,
    onError?: (error: Error) => void
  ): Promise<void>;

  /**
   * Stop desktop observation cleanly.
   */
  stop(): Promise<void>;

  /**
   * Inspect current active foreground window / process state.
   */
  getActiveWindow(): Promise<NativeWindowInfo | null>;

  /**
   * Health and diagnostic status of the observer
   */
  getStatus(): ObserverDiagnosticStatus;
}

export interface ObserverDiagnosticStatus {
  mode: ObservationMode;
  is_running: boolean;
  is_supported: boolean;
  engine_name: string;
  architecture: string;
  platform: string;
  events_emitted_count: number;
  last_event_at?: string;
  last_window?: NativeWindowInfo | null;
  last_error?: string | null;
}

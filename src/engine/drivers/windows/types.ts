/**
 * AutoTask AI - Windows Native Automation Types
 */

export interface WindowsAutomationTarget {
  application?: string;
  process_name?: string;
  window_title?: string;
  hwnd?: number;
  automation_id?: string;
  control_type?: string;
  control_name?: string;
  class_name?: string;
  x?: number;
  y?: number;
  element_name?: string;
  window_class_name?: string;
  executable?: string;
  allow_coordinate_fallback?: boolean;
}

export interface WindowsElementDescriptor {
  automationId?: string;
  name?: string;
  controlType?: string;
  className?: string;
  processId?: number;
  processName?: string;
  executable?: string;
  windowTitle?: string;
  windowClassName?: string;
  automation_id?: string;
  control_name?: string;
  control_type?: string;
  window_title?: string;
}

export type WindowsActionStatus =
  | 'success'
  | 'target_not_found'
  | 'timeout'
  | 'access_denied'
  | 'cancelled'
  | 'verification_failed'
  | 'native_api_error'
  | 'security_blocked';

export interface WindowsWindowDetails {
  hwnd: number;
  title: string;
  process_id: number;
  process_name: string;
  bounds?: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
}

export interface WindowsElementDetails {
  name: string;
  automation_id: string;
  control_type: string;
  class_name: string;
  is_enabled: boolean;
  is_focused?: boolean;
  value?: string;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  process_id?: number;
}

export interface WindowsNativeResult {
  status: WindowsActionStatus;
  output: any;
  error?: string;
  details?: string;
  window?: WindowsWindowDetails;
  element?: WindowsElementDetails;
}

/**
 * AutoTask AI - Native Windows Desktop Execution Driver
 * 
 * Target Platform: Windows 11 ARM64 / x64
 * 
 * Provides direct Win32 & Microsoft UIAutomation desktop execution without binary
 * native addon fragility. Strictly separates native execution from simulation mode.
 * Never silently substitutes simulation for native execution in production.
 */

import * as fs from 'fs';
import * as path from 'path';
import { IExecutionDriver, ExecutionDriverResult, ExecutionErrorCategory } from '../types';
import { WindowsAutomationBridge } from './windows/windowsAutomationBridge';
import { WindowsAutomationTarget } from './windows/types';
import { AppAllowlist } from './windows/appAllowlist';
import { ActionRegistry } from '../actionRegistry';

export class NativeDriver implements IExecutionDriver {
  public readonly name = 'native';
  private isWindowsHost: boolean;

  constructor() {
    this.isWindowsHost = process.platform === 'win32';
  }

  public isSupported(): boolean {
    return this.isWindowsHost;
  }

  public async execute(
    actionName: string,
    targetElement: string,
    parameters: Record<string, any>,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<ExecutionDriverResult> {
    // 1. Platform capability check - Strictly reject non-Windows in native mode without silent simulation fallback
    if (!this.isWindowsHost) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows execution is unavailable on platform '${process.platform}'. Native driver requires Windows 11 ARM64 or x64. Switch execution mode to 'simulation' for sandboxed testing.`,
        errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
        details: 'UNSUPPORTED_PLATFORM',
      };
    }

    // 2. Abort signal check
    if (abortSignal?.aborted) {
      return {
        status: 'cancelled',
        output: null,
        error: 'Execution cancelled before dispatch to native driver.',
        errorCategory: ExecutionErrorCategory.CANCELLED,
      };
    }

    const availability = ActionRegistry.getAvailability(actionName);
    if (!availability.available) {
      return {
        status: 'native_api_error',
        output: null,
        error: JSON.stringify({
          action: actionName,
          implementationStatus: availability.status,
          platform: process.platform,
          reason: availability.reason,
          alternative: availability.alternative,
        }),
        errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
        details: 'ACTION_CAPABILITY_UNAVAILABLE',
      };
    }

    // 3. Dispatch to genuine native Windows automation
    try {
      switch (actionName) {
        // --- DESKTOP APP LIFECYCLE ---
        case 'open_application':
        case 'launch_application': {
          const appName = parameters.application || targetElement || '';
          const args = parameters.args || [];
          const res = await WindowsAutomationBridge.launchApplication(appName, args, timeoutMs, abortSignal);
          return {
            status: res.status,
            output: res.output,
            error: res.error,
            details: res.details,
            errorCategory: res.status === 'security_blocked' 
              ? ExecutionErrorCategory.SECURITY_POLICY_VIOLATION 
              : res.status !== 'success' 
              ? ExecutionErrorCategory.NATIVE_API_ERROR 
              : undefined,
          };
        }

        case 'navigate_browser': {
          const application = String(parameters.application || targetElement || '');
          const url = String(parameters.url || '');
          if (!/^https?:\/\//i.test(url) || /[\r\n\0;&|`$><!%^()]/.test(url)) {
            return {
              status: 'security_blocked',
              output: null,
              error: 'Browser navigation requires a valid HTTP or HTTPS URL.',
              errorCategory: ExecutionErrorCategory.SECURITY_POLICY_VIOLATION,
            };
          }
          const res = await WindowsAutomationBridge.launchApplication(application, [url], timeoutMs, abortSignal);
          return {
            status: res.status,
            output: res.output,
            error: res.error,
            details: res.details,
            errorCategory: res.status !== 'success' ? ExecutionErrorCategory.NATIVE_API_ERROR : undefined,
          };
        }

        case 'focus_window': {
          const target: WindowsAutomationTarget = {
            window_title: parameters.window_title || targetElement,
            process_name: parameters.process_name,
            hwnd: parameters.hwnd,
          };
          const res = await WindowsAutomationBridge.focusWindow(target, timeoutMs, abortSignal);
          return {
            status: res.status,
            output: res.output,
            error: res.error,
            details: res.details,
            errorCategory: res.status === 'target_not_found'
              ? ExecutionErrorCategory.TARGET_NOT_FOUND
              : res.status !== 'success'
              ? ExecutionErrorCategory.NATIVE_API_ERROR
              : undefined,
          };
        }

        case 'focus_element':
        case 'click_element':
        case 'click_button':
        case 'type_text':
        case 'read_ui_state':
        case 'select_element':
        case 'press_key':
        case 'scroll':
        case 'wait_for_element': {
          const descriptor = {
            automationId: parameters.automation_id,
            name: parameters.control_name || parameters.target_name || targetElement,
            controlType: parameters.control_type,
            className: parameters.class_name,
            processId: parameters.process_id,
            processName: parameters.process_name,
            executable: parameters.executable,
            windowTitle: parameters.window_title,
            windowClassName: parameters.window_class_name,
          };
          let res;
          if (actionName === 'focus_element') res = await WindowsAutomationBridge.focusElement(descriptor, timeoutMs, abortSignal);
          else if ((actionName === 'click_element' || actionName === 'click_button') && parameters.allow_coordinate_fallback === true && typeof parameters.x === 'number' && typeof parameters.y === 'number') {
            res = await WindowsAutomationBridge.clickElement({ ...descriptor, x: parameters.x, y: parameters.y, allow_coordinate_fallback: true }, timeoutMs, abortSignal);
          } else if (actionName === 'click_element' || actionName === 'click_button') res = await WindowsAutomationBridge.clickSemanticElement(descriptor, timeoutMs, abortSignal);
          else if (actionName === 'type_text') res = await WindowsAutomationBridge.typeText(descriptor, String(parameters.text ?? parameters.value ?? ''), parameters.clear_existing === true, timeoutMs, abortSignal);
          else if (actionName === 'read_ui_state') res = await WindowsAutomationBridge.readElement(descriptor, timeoutMs, abortSignal);
          else if (actionName === 'select_element') res = await WindowsAutomationBridge.selectElement(descriptor, timeoutMs, abortSignal);
          else if (actionName === 'press_key') res = await WindowsAutomationBridge.pressKey(descriptor, String(parameters.key || ''), timeoutMs, abortSignal);
          else if (actionName === 'scroll') res = await WindowsAutomationBridge.scroll(descriptor, String(parameters.direction || 'down'), timeoutMs, abortSignal);
          else res = await WindowsAutomationBridge.waitForElement(descriptor, timeoutMs, abortSignal);
          return {
            status: res.status,
            output: res.output,
            error: res.error,
            details: res.details,
            errorCategory: res.status === 'target_not_found' || res.status === 'timeout'
              ? ExecutionErrorCategory.TARGET_NOT_FOUND
              : res.status !== 'success' ? ExecutionErrorCategory.NATIVE_API_ERROR : undefined,
          };
        }

        case 'wait_for_window': {
          const target: WindowsAutomationTarget = {
            window_title: parameters.window_title || targetElement,
            process_name: parameters.process_name,
            hwnd: parameters.hwnd,
          };
          const res = await WindowsAutomationBridge.waitForWindow(target, timeoutMs, abortSignal);
          return { status: res.status, output: res.output, error: res.error, details: res.details, errorCategory: res.status !== 'success' ? ExecutionErrorCategory.TARGET_NOT_FOUND : undefined };
        }

        case 'close_application':
        case 'close_window': {
          const target: WindowsAutomationTarget = {
            window_title: parameters.window_title || targetElement,
            process_name: parameters.process_name,
            hwnd: parameters.hwnd,
          };
          const res = await WindowsAutomationBridge.closeWindow(target, parameters.force === true, timeoutMs, abortSignal);
          return {
            status: res.status,
            output: res.output,
            error: res.error,
            details: res.details,
            errorCategory: res.status === 'target_not_found'
              ? ExecutionErrorCategory.TARGET_NOT_FOUND
              : res.status !== 'success'
              ? ExecutionErrorCategory.NATIVE_API_ERROR
              : undefined,
          };
        }

        case 'fill_input':
        {
          const text = parameters.text !== undefined ? String(parameters.text) : parameters.value !== undefined ? String(parameters.value) : '';
          const target: WindowsAutomationTarget = {
            control_name: parameters.control_name || targetElement,
            automation_id: parameters.automation_id,
            control_type: parameters.control_type,
            window_title: parameters.window_title,
          };
          const res = await WindowsAutomationBridge.fillInput(
            target,
            text,
            parameters.clear_existing === true,
            timeoutMs,
            abortSignal
          );
          return {
            status: res.status,
            output: res.output,
            error: res.error,
            details: res.details,
            errorCategory: res.status !== 'success' ? ExecutionErrorCategory.NATIVE_API_ERROR : undefined,
          };
        }

        case 'save_document': {
          const target: WindowsAutomationTarget = {
            window_title: parameters.window_title || targetElement,
            process_name: parameters.process_name,
            hwnd: parameters.hwnd,
          };
          const res = await WindowsAutomationBridge.saveDocument(target, timeoutMs, abortSignal);
          return {
            status: res.status,
            output: res.output,
            error: res.error,
            details: res.details,
            errorCategory: res.status !== 'success' ? ExecutionErrorCategory.NATIVE_API_ERROR : undefined,
          };
        }

        // --- NATIVE FILESYSTEM OPERATIONS ---
        case 'read_receipt_directory': {
          const dir = parameters.directory || targetElement || '.';
          if (!fs.existsSync(dir)) {
            return {
              status: 'target_not_found',
              output: null,
              error: `Directory '${dir}' does not exist on filesystem.`,
              errorCategory: ExecutionErrorCategory.TARGET_NOT_FOUND,
            };
          }
          const files = fs.readdirSync(dir);
          return {
            status: 'success',
            output: {
              directory: dir,
              files,
              count: files.length,
            },
            details: `Read ${files.length} items from '${dir}'.`,
          };
        }

        case 'delete_file': {
          const filePath = parameters.file_path || targetElement;
          if (!filePath) {
            return {
              status: 'failed',
              output: null,
              error: 'Missing required parameter: file_path',
              errorCategory: ExecutionErrorCategory.INVALID_PARAMETER,
            };
          }
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            return {
              status: 'success',
              output: { deleted_path: filePath, unlinked_at: new Date().toISOString() },
              details: `File '${filePath}' unlinked successfully.`,
            };
          } else {
            return {
              status: 'target_not_found',
              output: null,
              error: `File '${filePath}' not found to delete.`,
              errorCategory: ExecutionErrorCategory.TARGET_NOT_FOUND,
            };
          }
        }

        case 'download_file': {
          return {
            status: 'native_api_error', output: null,
            error: "not_implemented: native download requires a concrete browser/network adapter.",
            errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
          };
        }

        case 'file_upload': {
          return {
            status: 'native_api_error', output: null,
            error: "not_implemented: native upload requires a concrete browser/network adapter.",
            errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
          };
        }

        case 'read_cell':
        case 'edit_cell':
        case 'append_spreadsheet_row': {
          return {
            status: 'native_api_error', output: null,
            error: `not_implemented: native ${actionName} has no spreadsheet adapter.`,
            errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
          };
        }

        case 'extract_table_data': {
          return {
            status: 'native_api_error', output: null,
            error: 'not_implemented: native table extraction has no document adapter.',
            errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
          };
        }

        case 'scan_inbox_attachments': {
          return {
            status: 'native_api_error', output: null,
            error: 'not_implemented: native inbox scanning has no mail adapter.',
            errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
          };
        }

        case 'categorize_items_gemini': {
          return {
            status: 'native_api_error', output: null,
            error: 'not_implemented: native classification requires an explicitly configured AI adapter.',
            errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
          };
        }

        case 'post_slack_webhook':
        case 'submit_and_verify':
        case 'execute_batch_action':
        case 'capture_active_page_profiles':
        case 'sanitize_and_store':
        default: {
          return {
            status: 'native_api_error', output: null,
            error: `not_implemented: native action '${actionName}' has no genuine implementation.`,
            errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
          };
        }
      }
    } catch (err: any) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows automation error: ${err.message}`,
        errorCategory: ExecutionErrorCategory.NATIVE_API_ERROR,
      };
    }
  }
}

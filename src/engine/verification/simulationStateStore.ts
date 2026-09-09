/**
 * AutoTask AI - In-memory desktop/filesystem world for simulation-mode verification
 */

import * as crypto from 'crypto';

export interface SimulatedWindow {
  title: string;
  process_name: string;
  process_id: number;
  hwnd: number;
  is_foreground: boolean;
}

export interface SimulatedElement {
  name: string;
  automation_id: string;
  control_type: string;
  is_enabled: boolean;
  value: string;
  window_title?: string;
  class_name?: string;
}

export interface SimulatedFile {
  path: string;
  content: string;
  size_bytes: number;
  hash: string;
}

export interface SimulatedActionApplyResult {
  status: 'success' | 'target_not_found' | 'failed';
  output: any;
  error?: string;
}

function normalizePath(p: string): string {
  return (p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export class SimulationStateStore {
  /**
   * When true, missing windows/elements are not invented. Used by Phase D tests.
   * When false, actions materialize targets so existing simulation workflows can complete.
   */
  public materializeMissingTargets = true;

  private windows: SimulatedWindow[] = [];
  private elements: SimulatedElement[] = [];
  private files: Map<string, SimulatedFile> = new Map();
  private nextHwnd = 1000;
  private nextPid = 4000;

  public clear(): void {
    this.windows = [];
    this.elements = [];
    this.files.clear();
    this.nextHwnd = 1000;
    this.nextPid = 4000;
  }

  public seedWindow(win: Partial<SimulatedWindow> & { title: string }): SimulatedWindow {
    const created: SimulatedWindow = {
      title: win.title,
      process_name: win.process_name || 'simulated',
      process_id: win.process_id || this.nextPid++,
      hwnd: win.hwnd || this.nextHwnd++,
      is_foreground: win.is_foreground ?? true,
    };
    if (created.is_foreground) {
      this.windows.forEach((w) => {
        w.is_foreground = false;
      });
    }
    this.windows.push(created);
    return created;
  }

  public seedElement(el: Partial<SimulatedElement> & { name: string }): SimulatedElement {
    const created: SimulatedElement = {
      name: el.name,
      automation_id: el.automation_id || '',
      control_type: el.control_type || 'ControlType.Edit',
      is_enabled: el.is_enabled ?? true,
      value: el.value ?? '',
      window_title: el.window_title,
      class_name: el.class_name || 'SimulatedControl',
    };
    this.elements.push(created);
    return created;
  }

  public seedFile(filePath: string, content: string = 'simulated-file'): SimulatedFile {
    const record: SimulatedFile = {
      path: filePath,
      content,
      size_bytes: Buffer.byteLength(content, 'utf8'),
      hash: hashContent(content),
    };
    this.files.set(normalizePath(filePath), record);
    return record;
  }

  public removeFile(filePath: string): boolean {
    return this.files.delete(normalizePath(filePath));
  }

  public getWindow(target: {
    window_title?: string;
    process_name?: string;
    hwnd?: number;
  }): SimulatedWindow | undefined {
    return this.windows.find((w) => {
      if (target.hwnd && w.hwnd === target.hwnd) return true;
      if (target.window_title && w.title.toLowerCase().includes(target.window_title.toLowerCase())) return true;
      if (target.process_name && w.process_name.toLowerCase().includes(target.process_name.toLowerCase())) return true;
      return false;
    });
  }

  public listWindows(): SimulatedWindow[] {
    return this.windows;
  }

  public getForegroundWindow(): SimulatedWindow | undefined {
    return this.windows.find((w) => w.is_foreground);
  }

  public getElement(target: {
    automation_id?: string;
    control_name?: string;
    control_type?: string;
    window_title?: string;
  }): SimulatedElement | undefined {
    return this.elements.find((el) => {
      if (target.window_title && el.window_title && !el.window_title.toLowerCase().includes(target.window_title.toLowerCase())) {
        return false;
      }
      if (target.automation_id && el.automation_id && el.automation_id === target.automation_id) return true;
      if (target.control_name && el.name.toLowerCase() === target.control_name.toLowerCase()) return true;
      if (target.control_type && el.control_type.toLowerCase().includes(target.control_type.toLowerCase()) && !target.automation_id && !target.control_name) {
        return true;
      }
      return false;
    });
  }

  public listElements(): SimulatedElement[] {
    return this.elements;
  }

  public getFile(filePath: string): SimulatedFile | undefined {
    return this.files.get(normalizePath(filePath));
  }

  public listDirectory(directory: string): SimulatedFile[] {
    const prefix = normalizePath(directory) + '/';
    const exact = normalizePath(directory);
    return Array.from(this.files.values()).filter((f) => {
      const p = normalizePath(f.path);
      return p.startsWith(prefix) || p === exact;
    });
  }

  public applyAction(
    actionName: string,
    targetElement: string,
    parameters: Record<string, any>
  ): SimulatedActionApplyResult {
    switch (actionName) {
      case 'open_application':
      case 'launch_application': {
        const app = String(parameters.application || targetElement || 'app');
        const win = this.seedWindow({
          title: parameters.window_title || app,
          process_name: app.replace(/\.exe$/i, ''),
          is_foreground: true,
        });
        return {
          status: 'success',
          output: {
            process_id: win.process_id,
            process_name: win.process_name,
            hwnd: win.hwnd,
            window_title: win.title,
            application: app,
          },
        };
      }

      case 'focus_window': {
        const win = this.getWindow({
          window_title: parameters.window_title || targetElement,
          process_name: parameters.process_name,
          hwnd: parameters.hwnd,
        });
        if (!win) {
          if (!this.materializeMissingTargets) {
            return { status: 'target_not_found', output: null, error: 'Simulated window not found.' };
          }
          const created = this.seedWindow({
            title: parameters.window_title || targetElement,
            process_name: parameters.process_name || 'simulated',
            hwnd: parameters.hwnd,
            is_foreground: true,
          });
          return {
            status: 'success',
            output: { hwnd: created.hwnd, window_title: created.title, process_name: created.process_name, process_id: created.process_id },
          };
        }
        this.windows.forEach((w) => {
          w.is_foreground = w.hwnd === win.hwnd;
        });
        return {
          status: 'success',
          output: {
            hwnd: win.hwnd,
            window_title: win.title,
            process_name: win.process_name,
            process_id: win.process_id,
          },
        };
      }

      case 'close_application':
      case 'close_window': {
        const win = this.getWindow({
          window_title: parameters.window_title || targetElement,
          process_name: parameters.process_name,
          hwnd: parameters.hwnd,
        });
        if (!win) {
          return { status: 'target_not_found', output: null, error: 'Simulated window not found to close.' };
        }
        this.windows = this.windows.filter((w) => w.hwnd !== win.hwnd);
        this.elements = this.elements.filter((el) => el.window_title !== win.title);
        return { status: 'success', output: { closed_processes: 1, closed_hwnd: win.hwnd } };
      }

      case 'click_button':
      case 'click_element': {
        const windowTitle = parameters.window_title;
        if (windowTitle) {
          const win = this.getWindow({ window_title: windowTitle });
          if (win && !win.is_foreground) {
            return {
              status: 'target_not_found',
              output: null,
              error: 'Target window is not in the foreground.',
            };
          }
        }
        let el = this.findClickable(parameters, targetElement);
        if (!el) {
          if (!this.materializeMissingTargets) {
            return { status: 'target_not_found', output: null, error: 'Simulated UI element not found.' };
          }
          el = this.seedElement({
            name: parameters.target_name || parameters.control_name || targetElement,
            automation_id: parameters.automation_id || '',
            control_type: parameters.control_type || 'ControlType.Button',
            window_title: windowTitle,
          });
        }
        return {
          status: 'success',
          output: {
            mechanism: 'SIMULATED_INVOKE',
            element_name: el.name,
            automation_id: el.automation_id,
            control_type: el.control_type,
          },
        };
      }

      case 'fill_input':
      case 'type_text': {
        const text = parameters.text !== undefined ? String(parameters.text) : parameters.value !== undefined ? String(parameters.value) : '';
        let el = this.findClickable(parameters, targetElement);
        if (!el) {
          if (!this.materializeMissingTargets) {
            return { status: 'target_not_found', output: null, error: 'Simulated input control not found.' };
          }
          el = this.seedElement({
            name: parameters.control_name || targetElement,
            automation_id: parameters.automation_id || '',
            control_type: 'ControlType.Edit',
            window_title: parameters.window_title,
            value: '',
          });
        }
        el.value = parameters.clear_existing === false ? `${el.value}${text}` : text;
        return {
          status: 'success',
          output: {
            mechanism: 'SIMULATED_VALUE_PATTERN',
            element_name: el.name,
            automation_id: el.automation_id,
            characters_written: text.length,
            value: el.value,
          },
        };
      }

      case 'read_ui_state': {
        const el = this.findClickable(parameters, targetElement);
        const win = this.getWindow({ window_title: parameters.window_title || targetElement }) || this.getForegroundWindow();
        if (el) {
          return {
            status: 'success',
            output: {
              element: {
                name: el.name,
                automation_id: el.automation_id,
                control_type: el.control_type,
                class_name: el.class_name,
                is_enabled: el.is_enabled,
                value: el.value,
              },
            },
          };
        }
        if (win) {
          return {
            status: 'success',
            output: { window: { name: win.title, class_name: 'SimulatedWindow', automation_id: '' } },
          };
        }
        if (!this.materializeMissingTargets) {
          return { status: 'target_not_found', output: null, error: 'No simulated UI state to read.' };
        }
        return {
          status: 'success',
          output: { window: { name: targetElement, class_name: 'SimulatedWindow', automation_id: '' } },
        };
      }

      case 'read_receipt_directory': {
        const dir = parameters.directory || targetElement || '.';
        const listed = this.listDirectory(dir);
        return {
          status: 'success',
          output: { directory: dir, files: listed.map((f) => f.path), count: listed.length },
        };
      }

      case 'delete_file': {
        const filePath = parameters.file_path || targetElement;
        if (!filePath || !this.getFile(filePath)) {
          return { status: 'target_not_found', output: null, error: `File '${filePath}' not found to delete.` };
        }
        this.removeFile(filePath);
        return { status: 'success', output: { deleted_path: filePath } };
      }

      case 'download_file': {
        const dest = parameters.destination || parameters.path || 'C:/Downloads/simulated_download.bin';
        const file = this.seedFile(dest, 'simulated-download-bytes');
        return {
          status: 'success',
          output: {
            destination: dest,
            file_path: dest,
            file_size_bytes: file.size_bytes,
            items_found: 1,
          },
        };
      }

      case 'file_upload': {
        const uploadPath = parameters.path || parameters.file_path || targetElement;
        if (uploadPath && !this.getFile(uploadPath) && this.materializeMissingTargets) {
          this.seedFile(uploadPath, 'simulated-upload-source');
        }
        if (uploadPath && !this.getFile(uploadPath)) {
          return { status: 'target_not_found', output: null, error: 'Source file not present in simulated store.' };
        }
        return {
          status: 'success',
          output: {
            uploaded_path: uploadPath,
            confirmation_code: `SIM-UP-${Date.now()}`,
            bytes_transferred: this.getFile(uploadPath)?.size_bytes || 0,
          },
        };
      }

      case 'read_cell':
        return {
          status: 'success',
          output: { cell: parameters.cell || 'A1', value: parameters.value || '45,200.00' },
        };

      case 'edit_cell':
      case 'append_spreadsheet_row':
        return {
          status: 'success',
          output: { target: targetElement, rows_affected: 1, cell: parameters.cell || 'A1', value: parameters.value || 'OK' },
        };

      case 'extract_table_data':
        return {
          status: 'success',
          output: {
            records_count: 2,
            records: [
              { vendor: 'Acme Cloud', amount: 450.0 },
              { vendor: 'DevTools Inc', amount: 120.0 },
            ],
          },
        };

      case 'scan_inbox_attachments':
        return {
          status: 'success',
          output: { items_found: 2, attachments: ['invoice_001.pdf', 'receipt_002.pdf'] },
        };

      case 'categorize_items_gemini': {
        const items = parameters.items || [];
        return {
          status: 'success',
          output: {
            categorized: items.map((item: any) => ({ item, category: 'Operational Expense', confidence: 0.95 })),
          },
        };
      }

      case 'submit_and_verify': {
        const toastName = parameters.toast_name || 'Batch completed successfully';
        this.seedElement({
          name: toastName,
          control_type: 'ControlType.Text',
          window_title: parameters.window_title,
        });
        return { status: 'success', output: { toast: toastName, submitted: true } };
      }

      default:
        return {
          status: 'success',
          output: { action: actionName, target: targetElement, executed_at: new Date().toISOString() },
        };
    }
  }

  private findClickable(parameters: Record<string, any>, targetElement: string): SimulatedElement | undefined {
    return this.getElement({
      automation_id: parameters.automation_id,
      control_name: parameters.target_name || parameters.control_name || targetElement,
      control_type: parameters.control_type,
      window_title: parameters.window_title,
    });
  }
}

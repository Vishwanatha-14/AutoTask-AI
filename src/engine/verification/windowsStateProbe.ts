/**
 * AutoTask AI - Windows UI / filesystem state probe
 *
 * Read-only observations. Filesystem reads are sandbox-gated.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import { PathValidator } from '../security/pathValidator';
import { FilesystemPolicy } from '../security/types';
import { WindowsAutomationBridge } from '../drivers/windows/windowsAutomationBridge';
import {
  DEFAULT_PROBE_FILESYSTEM_ROOTS,
  ElementProbeResult,
  FileProbeResult,
  IStateProbe,
  ProbeTarget,
  WindowProbeResult,
} from './types';

export class WindowsStateProbe implements IStateProbe {
  private filesystem: FilesystemPolicy;

  constructor(filesystem?: FilesystemPolicy) {
    this.filesystem = filesystem || {
      allowedRoots: DEFAULT_PROBE_FILESYSTEM_ROOTS,
      deniedRoots: [
        'c:/windows',
        'c:/windows/system32',
        '/etc',
        '/bin',
        '/sbin',
        '/root',
      ],
      readOnlyRoots: [],
    };
  }

  public async probeWindow(target: ProbeTarget): Promise<WindowProbeResult> {
    if (process.platform !== 'win32') {
      return { found: false };
    }
    const res = await WindowsAutomationBridge.queryWindow(
      {
        window_title: target.window_title,
        process_name: target.process_name,
        hwnd: target.hwnd,
      },
      8000
    );
    if (res.status !== 'success' || !res.window) {
      return { found: false };
    }
    return {
      found: true,
      is_foreground: Boolean((res.output as any)?.is_foreground),
      hwnd: res.window.hwnd,
      title: res.window.title,
      process_name: res.window.process_name,
      process_id: res.window.process_id,
    };
  }

  public async probeElement(target: ProbeTarget): Promise<ElementProbeResult> {
    if (process.platform !== 'win32') {
      return { found: false };
    }
    const res = await WindowsAutomationBridge.readElement(
      {
        control_name: target.control_name,
        automation_id: target.automation_id,
        control_type: target.control_type,
        className: target.class_name,
        processId: target.process_id,
        processName: target.process_name,
        executable: target.executable,
        window_title: target.window_title,
      },
      8000
    );
    if (res.status !== 'success' || !res.element) {
      return { found: false };
    }
    return {
      found: true,
      name: res.element.name,
      automation_id: res.element.automation_id,
      control_type: res.element.control_type,
      is_enabled: res.element.is_enabled,
      is_focused: (res.element as any).is_focused,
      value: res.element.value,
      class_name: res.element.class_name,
    };
  }

  public async probeFile(filePath: string): Promise<FileProbeResult> {
    if (!this.allowPath(filePath, 'read')) {
      return { exists: false, denied: true };
    }
    try {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return { exists: false };
      }
      const stat = fs.statSync(filePath);
      const hash = await this.hashFile(filePath);
      return { exists: true, size_bytes: stat.size, hash: hash || undefined };
    } catch {
      return { exists: false };
    }
  }

  public async probeDirectory(directory: string): Promise<FileProbeResult> {
    if (!this.allowPath(directory, 'read')) {
      return { exists: false, denied: true, count: 0, files: [] };
    }
    try {
      if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
        return { exists: false, count: 0, files: [] };
      }
      const files = fs.readdirSync(directory);
      return { exists: true, count: files.length, files };
    } catch {
      return { exists: false, count: 0, files: [] };
    }
  }

  private allowPath(rawPath: string, operation: 'read' | 'write' | 'delete'): boolean {
    const decision = PathValidator.validatePath(rawPath, operation, this.filesystem);
    return decision.allowed;
  }

  private hashFile(filePath: string): Promise<string | null> {
    return new Promise((resolve) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', () => resolve(null));
      stream.on('end', () => resolve(hash.digest('hex')));
    });
  }
}

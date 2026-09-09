/**
 * AutoTask AI - Simulation state probe (reads SimulationStateStore only)
 */

import { SimulationStateStore } from './simulationStateStore';
import {
  ElementProbeResult,
  FileProbeResult,
  IStateProbe,
  ProbeTarget,
  WindowProbeResult,
} from './types';

export class SimulationStateProbe implements IStateProbe {
  constructor(private store: SimulationStateStore) {}

  public getStore(): SimulationStateStore {
    return this.store;
  }

  public async probeWindow(target: ProbeTarget): Promise<WindowProbeResult> {
    const win = this.store.getWindow({
      window_title: target.window_title,
      process_name: target.process_name,
      hwnd: target.hwnd,
    });
    if (!win) {
      return { found: false };
    }
    return {
      found: true,
      is_foreground: win.is_foreground,
      hwnd: win.hwnd,
      title: win.title,
      process_name: win.process_name,
      process_id: win.process_id,
    };
  }

  public async probeElement(target: ProbeTarget): Promise<ElementProbeResult> {
    const el = this.store.getElement({
      automation_id: target.automation_id,
      control_name: target.control_name,
      control_type: target.control_type,
      window_title: target.window_title,
    });
    if (!el) {
      return { found: false };
    }
    return {
      found: true,
      name: el.name,
      automation_id: el.automation_id,
      control_type: el.control_type,
      is_enabled: el.is_enabled,
      value: el.value,
      class_name: el.class_name,
    };
  }

  public async probeFile(filePath: string): Promise<FileProbeResult> {
    const file = this.store.getFile(filePath);
    if (!file) {
      return { exists: false };
    }
    return {
      exists: true,
      size_bytes: file.size_bytes,
      hash: file.hash,
    };
  }

  public async probeDirectory(directory: string): Promise<FileProbeResult> {
    const files = this.store.listDirectory(directory);
    return {
      exists: files.length > 0,
      count: files.length,
      files: files.map((f) => f.path),
    };
  }
}

/**
 * AutoTask AI - Independent post-action state probes
 *
 * Probes observe UI / filesystem state. They must not treat driver status as proof.
 */

export interface ProbeTarget {
  window_title?: string;
  hwnd?: number;
  automation_id?: string;
  control_name?: string;
  control_type?: string;
  class_name?: string;
  process_id?: number;
  process_name?: string;
  executable?: string;
  file_path?: string;
  directory?: string;
}

export interface WindowProbeResult {
  found: boolean;
  is_foreground?: boolean;
  hwnd?: number;
  title?: string;
  process_name?: string;
  process_id?: number;
  denied?: boolean;
}

export interface ElementProbeResult {
  found: boolean;
  name?: string;
  automation_id?: string;
  control_type?: string;
  is_enabled?: boolean;
  value?: string;
  class_name?: string;
  is_focused?: boolean;
}

export interface FileProbeResult {
  exists: boolean;
  size_bytes?: number;
  hash?: string;
  count?: number;
  files?: string[];
  denied?: boolean;
}

export interface VerificationInput {
  actionName: string;
  targetElement: string;
  parameters: Record<string, any>;
  verificationType?: string;
  expectedResult?: string;
  driverOutput: any;
  preFileHash?: string;
  verification?: {
    type?: string;
    expectedValue?: string;
    parameters?: Record<string, any>;
  };
}

export interface IStateProbe {
  probeWindow(target: ProbeTarget): Promise<WindowProbeResult>;
  probeElement(target: ProbeTarget): Promise<ElementProbeResult>;
  probeFile(filePath: string): Promise<FileProbeResult>;
  probeDirectory(directory: string): Promise<FileProbeResult>;
}

export const DEFAULT_PROBE_FILESYSTEM_ROOTS = [
  'c:/users/user/autotask',
  'c:/downloads',
  'c:/scans',
  'c:/reports',
  'c:/receipts',
  'c:/vault/reports',
  'c:/temp',
  '/tmp/autotask',
];

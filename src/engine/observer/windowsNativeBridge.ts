/**
 * AutoTask AI - Safe ARM64-Compatible Windows Native Bridge
 * 
 * Invokes Windows Win32 / User32 APIs via native PowerShell core bindings without
 * unmanaged x64-only C++ native addons or fragile binary node-gyp builds.
 * Runs natively on Windows 11 ARM64 and x64 architectures.
 */

import { spawn } from 'child_process';
import { NativeWindowInfo } from './types';

// PowerShell Script using Add-Type with User32.dll GetForegroundWindow & GetWindowText
// This is 100% native on Windows 11 ARM64 (compiled on the fly by standard .NET / PowerShell)
const WIN32_FOREGROUND_SCRIPT = `
$code = @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public class Win32Helper {
  public class NativeWindowRecord {
    public long hwnd { get; set; }
    public uint process_id { get; set; }
    public string process_name { get; set; }
    public string window_title { get; set; }
    public string class_name { get; set; }
  }

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  public static NativeWindowRecord GetActiveWindowDetails() {
    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero) return null;

    StringBuilder titleSb = new StringBuilder(512);
    GetWindowText(hwnd, titleSb, 512);

    StringBuilder classSb = new StringBuilder(256);
    GetClassName(hwnd, classSb, 256);

    uint pid = 0;
    GetWindowThreadProcessId(hwnd, out pid);

    string procName = "unknown";
    try {
      var proc = System.Diagnostics.Process.GetProcessById((int)pid);
      procName = proc.ProcessName + ".exe";
    } catch {}

    return new NativeWindowRecord {
      hwnd = hwnd.ToInt64(),
      process_id = pid,
      process_name = procName,
      window_title = titleSb.ToString(),
      class_name = classSb.ToString()
    };
  }
}
"@

Add-Type -TypeDefinition $code -Language CSharp -ErrorAction Stop
$activeWindow = [Win32Helper]::GetActiveWindowDetails()
if ($null -eq $activeWindow) {
  '{}'
} else {
  $activeWindow | ConvertTo-Json -Compress
}
`;

export class WindowsNativeBridge {
  private static isWin32 = process.platform === 'win32';
  private static architecture = process.arch;

  public static isSupported(): boolean {
    return this.isWin32;
  }

  public static getPlatformInfo() {
    return {
      platform: process.platform,
      arch: process.arch,
      is_windows: this.isWin32,
      is_arm64: process.arch === 'arm64',
    };
  }

  /**
   * Fetches active foreground window from Windows Win32 APIs via safe native execution.
   */
  public static async queryActiveWindow(): Promise<NativeWindowInfo | null> {
    if (!this.isWin32) {
      return null;
    }

    return new Promise((resolve, reject) => {
      let output = '';
      let settled = false;
      let timeout: NodeJS.Timeout;

      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new Error(message));
      };

      const succeed = (windowInfo: NativeWindowInfo | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(windowInfo);
      };

      try {
        const ps = spawn('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          WIN32_FOREGROUND_SCRIPT,
        ]);

        timeout = setTimeout(() => {
          try {
            ps.kill();
          } catch {}
          fail('Windows foreground query timed out');
        }, 3000);

        ps.stdout.on('data', (data) => {
          output += data.toString();
        });

        ps.on('close', (code) => {
          if (code !== 0) {
            fail(`Windows foreground query exited with code ${code}`);
            return;
          }

          if (!output.trim()) {
            fail('Windows foreground query returned no output');
            return;
          }

          let parsed: any;
          try {
            parsed = JSON.parse(output.trim());
          } catch {
            fail('Windows foreground query returned invalid JSON');
            return;
          }

          if (parsed && typeof parsed === 'object' && (parsed.process_name || parsed.process_id)) {
            succeed({
              process_id: parsed.process_id || 0,
              process_name: parsed.process_name || 'unknown.exe',
              window_title: parsed.window_title || '',
              class_name: parsed.class_name || '',
              hwnd: parsed.hwnd || 0,
              timestamp: new Date().toISOString(),
            });
            return;
          }

          if (parsed && typeof parsed === 'object' && Object.keys(parsed).length === 0) {
            succeed(null);
            return;
          }

          fail('Windows foreground query returned an invalid window record');
        });

        ps.on('error', () => {
          fail('Unable to launch the Windows foreground query process');
        });
      } catch (err) {
        fail('Unable to start the Windows foreground query');
      }
    });
  }
}

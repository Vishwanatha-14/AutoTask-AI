/**
 * AutoTask AI - Windows Native Automation Bridge
 * 
 * Target Platform: Windows 11 ARM64 / x64
 * 
 * Provides direct Win32 & Microsoft UIAutomation desktop control via native Windows
 * .NET and User32 subsystem. Zero external native C++ node-gyp binaries, ensuring
 * seamless execution on Windows 11 ARM64 without architecture compilation mismatches.
 */

import { execFile } from 'child_process';
import { windowsApplicationResolver } from './windowsApplicationResolver';
import {
  WindowsAutomationTarget,
  WindowsElementDescriptor,
  WindowsNativeResult,
  WindowsWindowDetails,
  WindowsElementDetails,
} from './types';

export class WindowsAutomationBridge {
  private static isWindows = process.platform === 'win32';

  /**
   * Encodes a PowerShell script to UTF-16LE Base64 for safe CLI passing without escaping issues
   */
  private static encodeScript(script: string): string {
    return Buffer.from(script, 'utf16le').toString('base64');
  }

  /**
   * Executes a native Windows automation PowerShell script safely with timeout & cancellation
   */
  public static executePowerShellScript(
    script: string,
    timeoutMs: number = 10000,
    abortSignal?: AbortSignal
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      if (!this.isWindows) {
        return reject(
          new Error(`Native Windows automation requires Windows host OS (current platform: '${process.platform}').`)
        );
      }

      if (abortSignal?.aborted) {
        return reject(new Error('Automation operation was aborted prior to execution.'));
      }

      const encoded = this.encodeScript(script);
      const child = execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { timeout: Math.max(1000, timeoutMs) },
        (error, stdout, stderr) => {
          if (error) {
            if (error.killed || abortSignal?.aborted) {
              return reject(new Error(`Native automation timed out after ${timeoutMs}ms or was cancelled.`));
            }
            const rawMessage = stderr || error.message;
            const message = rawMessage.includes('#< CLIXML')
              ? 'Windows could not start the requested application. Verify that it is installed.'
              : rawMessage.replace(/#< CLIXML[\s\S]*/i, '').trim() || error.message;
            return reject(new Error(message));
          }
          resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
        }
      );

      if (abortSignal) {
        abortSignal.addEventListener('abort', () => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        });
      }
    });
  }

  /**
   * 1. Launch desktop application with strict Allowlist validation
   */
  public static async launchApplication(
    appName: string,
    args: string[] = [],
    timeoutMs: number = 15000,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    if (!this.isWindows) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows execution unavailable on '${process.platform}'. Switch to simulation mode for sandboxed testing.`,
        details: 'UNSUPPORTED_PLATFORM',
      };
    }

    const resolution = windowsApplicationResolver.resolve(appName);
    if (!resolution.success) {
      return {
        status: 'target_not_found',
        output: null,
        error: resolution.error || `Application '${appName}' could not be resolved.`,
        details: JSON.stringify(resolution.diagnostics),
      };
    }

    const sanitizedArgs = args.filter((item): item is string => typeof item === 'string')
      .map((item) => item.replace(/[\r\n\0]/g, '').trim())
      .filter((item) => item.length > 0 && !/[;&|`$><!%^()]/.test(item));
    const argsJson = JSON.stringify(sanitizedArgs);
    const resolvedPathJson = JSON.stringify(resolution.executablePath || '');
    const appUserModelIdJson = JSON.stringify(resolution.appUserModelId || '');
    const launchTypeJson = JSON.stringify(resolution.launchType);

    const script = `
$ErrorActionPreference = 'Stop'
Add-Type @"
  using System;
  using System.Runtime.InteropServices;
  public class Win32 {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
  }
"@

$launchType = ConvertFrom-Json '${launchTypeJson.replace(/'/g, "''")}'
$launchPath = ConvertFrom-Json '${resolvedPathJson.replace(/'/g, "''")}'
$appUserModelId = ConvertFrom-Json '${appUserModelIdJson.replace(/'/g, "''")}'
$argsList = ConvertFrom-Json '${argsJson.replace(/'/g, "''")}'

if ($launchType -eq 'appx') {
  $launchPath = 'explorer.exe'
  $argsList = @("shell:AppsFolder\\$appUserModelId")
}
if (-not $launchPath) { throw "Resolved application '${appName.replace(/'/g, "''")}' has no launch target." }
$processName = [System.IO.Path]::GetFileNameWithoutExtension($launchPath)

if ($argsList -and $argsList.Count -gt 0) {
  $proc = Start-Process -FilePath $launchPath -ArgumentList $argsList -PassThru
} else {
  $proc = Start-Process -FilePath $launchPath -PassThru
}
$null = $proc.WaitForInputIdle(5000)

$hwnd = [IntPtr]::Zero
$title = ''
for ($i = 0; $i -lt 20 -and $hwnd -eq [IntPtr]::Zero; $i++) {
  Start-Sleep -Milliseconds 250
  $proc.Refresh()
  if ($null -ne $proc.MainWindowHandle -and $proc.MainWindowHandle -ne [IntPtr]::Zero) {
    $hwnd = $proc.MainWindowHandle; $title = $proc.MainWindowTitle; break
  }
  # Some packaged applications hand off from the launcher process. Match only
  # its executable name and require a real, visible window handle.
  $visible = @(Get-Process -Name $processName -ErrorAction SilentlyContinue | Where-Object { $null -ne $_.MainWindowHandle -and $_.MainWindowHandle -ne [IntPtr]::Zero })
  if ($visible.Count -gt 0) { $hwnd = $visible[0].MainWindowHandle; $title = $visible[0].MainWindowTitle }
}

if ($hwnd -ne [IntPtr]::Zero) {
  $null = [Win32]::ShowWindow($hwnd, 9) # SW_RESTORE
  $null = [Win32]::SetForegroundWindow($hwnd)
}

if ($hwnd -eq [IntPtr]::Zero) {
  [PSCustomObject]@{ status = "target_not_found"; error = "Application started but no visible window was acquired." } | ConvertTo-Json -Compress
  exit 0
}

[PSCustomObject]@{
  status = "success"
  process_id = $proc.Id
  process_name = $processName
  hwnd = [int64]$hwnd
  window_title = $title
  application = $launchPath
} | ConvertTo-Json -Compress
`;

    try {
      const { stdout } = await this.executePowerShellScript(script, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      if (parsed.status !== 'success') {
        return { status: 'target_not_found', output: null, error: parsed.error || 'Launched application has no visible window.' };
      }
      return {
        status: 'success',
        output: {
          process_id: parsed.process_id,
          process_name: parsed.process_name,
          hwnd: parsed.hwnd,
          window_title: parsed.window_title,
          application: parsed.application,
        },
        window: {
          hwnd: parsed.hwnd,
          title: parsed.window_title,
          process_id: parsed.process_id,
          process_name: parsed.process_name,
        },
        details: `Application '${appName}' launched successfully with PID ${parsed.process_id}`,
      };
    } catch (err: any) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Failed to launch application '${appName}': ${err.message}`,
      };
    }
  }

  /**
   * 2. Focus window matching title, process, or HWND
   */
  public static async focusWindow(
    target: WindowsAutomationTarget,
    timeoutMs: number = 10000,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    if (!this.isWindows) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows execution unavailable on '${process.platform}'.`,
        details: 'UNSUPPORTED_PLATFORM',
      };
    }

    const titleFilter = (target.window_title || target.application || '').replace(/'/g, "''");
    const procFilter = (target.process_name || target.application || '').replace(/'/g, "''");
    const hwnd = target.hwnd || 0;

    const script = `
$ErrorActionPreference = 'Stop'
Add-Type @"
  using System;
  using System.Runtime.InteropServices;
  public class Win32Focus {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  }
"@

$targetTitle = '${titleFilter}'
$targetProc = '${procFilter}'
$targetHwnd = [IntPtr]${hwnd}

$foundHwnd = [IntPtr]::Zero
$foundTitle = ""
$foundProcName = ""
$foundProcId = 0

if ($targetHwnd -ne [IntPtr]::Zero) {
  $foundHwnd = $targetHwnd
  $proc = Get-Process | Where-Object { $_.MainWindowHandle -eq $targetHwnd } | Select-Object -First 1
  if ($proc) {
    $foundTitle = $proc.MainWindowTitle
    $foundProcName = $proc.ProcessName
    $foundProcId = $proc.Id
  }
} else {
  $procs = Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
  foreach ($p in $procs) {
    $matchTitle = ($targetTitle -ne "" -and $p.MainWindowTitle -like "*$targetTitle*")
    $matchProc = ($targetProc -ne "" -and ($p.ProcessName -like "*$targetProc*" -or "$($p.ProcessName).exe" -like "*$targetProc*"))
    if ($matchTitle -or $matchProc) {
      $foundHwnd = $p.MainWindowHandle
      $foundTitle = $p.MainWindowTitle
      $foundProcName = $p.ProcessName
      $foundProcId = $p.Id
      break
    }
  }
}

if ($foundHwnd -eq [IntPtr]::Zero) {
  [PSCustomObject]@{
    status = "target_not_found"
    error = "Window matching title '$targetTitle' or process '$targetProc' was not found."
  } | ConvertTo-Json -Compress
  exit 0
}

# Restore if minimized & bring to front
if ([Win32Focus]::IsIconic($foundHwnd)) {
  $null = [Win32Focus]::ShowWindow($foundHwnd, 9) # SW_RESTORE
}
$null = [Win32Focus]::SetForegroundWindow($foundHwnd)

$rect = New-Object Win32Focus+RECT
$null = [Win32Focus]::GetWindowRect($foundHwnd, [ref]$rect)

[PSCustomObject]@{
  status = "success"
  hwnd = [int64]$foundHwnd
  window_title = $foundTitle
  process_name = $foundProcName
  process_id = $foundProcId
  bounds = @{
    left = $rect.Left
    top = $rect.Top
    right = $rect.Right
    bottom = $rect.Bottom
    width = $rect.Right - $rect.Left
    height = $rect.Bottom - $rect.Top
  }
} | ConvertTo-Json -Compress
`;

    try {
      const { stdout } = await this.executePowerShellScript(script, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      if (parsed.status === 'target_not_found') {
        return {
          status: 'target_not_found',
          output: null,
          error: parsed.error,
        };
      }

      return {
        status: 'success',
        output: parsed,
        window: {
          hwnd: parsed.hwnd,
          title: parsed.window_title,
          process_id: parsed.process_id,
          process_name: parsed.process_name,
          bounds: parsed.bounds,
        },
      };
    } catch (err: any) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Failed to focus window: ${err.message}`,
      };
    }
  }

  /**
   * 3. Click UI Element via Microsoft UIAutomation with coordinate fallback
   */
  public static async clickElement(
    target: WindowsAutomationTarget,
    timeoutMs: number = 10000,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    if (!this.isWindows) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows execution unavailable on '${process.platform}'.`,
        details: 'UNSUPPORTED_PLATFORM',
      };
    }

    const autoId = (target.automation_id || '').replace(/'/g, "''");
    const controlName = (target.control_name || '').replace(/'/g, "''");
    const controlType = (target.control_type || '').replace(/'/g, "''");
    const windowTitle = (target.window_title || '').replace(/'/g, "''");
    const fallbackX = target.x ?? -1;
    const fallbackY = target.y ?? -1;
    const allowCoordinateFallback = target.allow_coordinate_fallback === true;

    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
  using System;
  using System.Runtime.InteropServices;
  public class Win32Input {
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  }
"@

$autoId = '${autoId}'
$ctrlName = '${controlName}'
$ctrlType = '${controlType}'
$winTitle = '${windowTitle}'
$fallbackX = ${fallbackX}
$fallbackY = ${fallbackY}
$allowCoordinateFallback = ${allowCoordinateFallback ? '$true' : '$false'}

$root = [System.Windows.Automation.AutomationElement]::RootElement

# Step 1: Find target window element
$targetWindow = $null
if ($winTitle -ne "") {
  $winCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $winTitle, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $targetWindow = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $winCond)
  if ($targetWindow -eq $null) {
    $targetWindow = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) |
      Where-Object { $_.Current.Name -like "*$winTitle*" } | Select-Object -First 1
  }
}

if ($targetWindow -eq $null) {
  $fgHwnd = [Win32Input]::GetForegroundWindow()
  if ($fgHwnd -ne [IntPtr]::Zero) {
    $targetWindow = [System.Windows.Automation.AutomationElement]::FromHandle($fgHwnd)
  }
}

if ($targetWindow -eq $null) {
  $targetWindow = $root
}

# Step 2: Search for element in UIAutomation tree
$targetElement = $null

if ($autoId -ne "") {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $autoId)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

if ($targetElement -eq $null -and $ctrlName -ne "") {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $ctrlName, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

if ($targetElement -eq $null -and '${(target.control_type || '').replace(/'/g, "''")}' -ne '') {
  $controlType = '${(target.control_type || '').replace(/'/g, "''")}'
  $typeCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::$controlType)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $typeCondition)
}

if ($targetElement -ne $null) {
  # Try InvokePattern first (cleanest native automation)
  $invokePattern = $null
  try {
    $invokePattern = $targetElement.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  } catch {}

  if ($invokePattern -ne $null) {
    $invokePattern.Invoke()
    [PSCustomObject]@{
      status = "success"
      mechanism = "UIA_INVOKE_PATTERN"
      element_name = $targetElement.Current.Name
      automation_id = $targetElement.Current.AutomationId
      control_type = $targetElement.Current.ControlType.ProgrammaticName
    } | ConvertTo-Json -Compress
    exit 0
  }

  # Fallback to physical click at center of element bounding box
  $rect = $targetElement.Current.BoundingRectangle
  $clickX = [int]($rect.X + ($rect.Width / 2))
  $clickY = [int]($rect.Y + ($rect.Height / 2))

  [Win32Input]::SetCursorPos($clickX, $clickY)
  Start-Sleep -Milliseconds 50
  [Win32Input]::mouse_event(0x0002, 0, 0, 0, 0) # LEFTDOWN
  [Win32Input]::mouse_event(0x0004, 0, 0, 0, 0) # LEFTUP

  [PSCustomObject]@{
    status = "success"
    mechanism = "UIA_BOUNDING_BOX_CLICK"
    element_name = $targetElement.Current.Name
    automation_id = $targetElement.Current.AutomationId
    control_type = $targetElement.Current.ControlType.ProgrammaticName
    x = $clickX
    y = $clickY
  } | ConvertTo-Json -Compress
  exit 0
}

# Step 3: Fallback to explicit coordinates if UIAutomation element not matched
if ($allowCoordinateFallback -and $fallbackX -ge 0 -and $fallbackY -ge 0) {
  [Win32Input]::SetCursorPos($fallbackX, $fallbackY)
  Start-Sleep -Milliseconds 50
  [Win32Input]::mouse_event(0x0002, 0, 0, 0, 0) # LEFTDOWN
  [Win32Input]::mouse_event(0x0004, 0, 0, 0, 0) # LEFTUP

  [PSCustomObject]@{
    status = "success"
    mechanism = "COORDINATE_FALLBACK_CLICK"
    x = $fallbackX
    y = $fallbackY
  } | ConvertTo-Json -Compress
  exit 0
}

[PSCustomObject]@{
  status = "target_not_found"
  error = "UI element matching automationId='$autoId', name='$ctrlName' could not be found."
} | ConvertTo-Json -Compress
`;

    try {
      const { stdout } = await this.executePowerShellScript(script, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      if (parsed.status === 'target_not_found') {
        return {
          status: 'target_not_found',
          output: null,
          error: parsed.error,
        };
      }

      return {
        status: 'success',
        output: parsed,
        element: parsed.element_name
          ? {
              name: parsed.element_name,
              automation_id: parsed.automation_id,
              control_type: parsed.control_type,
              class_name: '',
              is_enabled: true,
            }
          : undefined,
        details: `Clicked element via ${parsed.mechanism}`,
      };
    } catch (err: any) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Failed to click element: ${err.message}`,
      };
    }
  }

  /**
   * 4. Fill input / Type text via UIAutomation ValuePattern or SendKeys
   */
  public static async fillInput(
    target: WindowsAutomationTarget,
    text: string,
    clearExisting: boolean = false,
    timeoutMs: number = 10000,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    if (!this.isWindows) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows execution unavailable on '${process.platform}'.`,
        details: 'UNSUPPORTED_PLATFORM',
      };
    }

    const autoId = (target.automation_id || '').replace(/'/g, "''");
    const controlName = (target.control_name || '').replace(/'/g, "''");
    const winTitle = (target.window_title || '').replace(/'/g, "''");
    const textJson = JSON.stringify(text);

    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

$autoId = '${autoId}'
$ctrlName = '${controlName}'
$winTitle = '${winTitle}'
$rawText = ConvertFrom-Json '${textJson.replace(/'/g, "''")}'
$clearExisting = [bool]${clearExisting ? '$true' : '$false'}

$root = [System.Windows.Automation.AutomationElement]::RootElement

$targetWindow = $null
if ($winTitle -ne "") {
  $winCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $winTitle, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $targetWindow = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $winCond)
  if ($targetWindow -eq $null) {
    $targetWindow = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) |
      Where-Object { $_.Current.Name -like "*$winTitle*" } | Select-Object -First 1
  }
}

if ($targetWindow -eq $null) {
  $targetWindow = $root
}

$targetElement = $null
if ($autoId -ne "") {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $autoId)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

if ($targetElement -eq $null -and $ctrlName -ne "") {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $ctrlName, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

if ($targetElement -eq $null -and '${(target.control_type || '').replace(/'/g, "''")}' -ne '') {
  $controlType = '${(target.control_type || '').replace(/'/g, "''")}'
  $typeCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::$controlType)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $typeCondition)
}

# If element found, try UIAutomation ValuePattern
if ($targetElement -ne $null) {
  $targetElement.SetFocus()
  $valuePattern = $null
  try {
    $valuePattern = $targetElement.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  } catch {}

  if ($valuePattern -ne $null -and -not $valuePattern.Current.IsReadOnly) {
    $valToSet = if ($clearExisting) { $rawText } else { $valuePattern.Current.Value + $rawText }
    $valuePattern.SetValue($valToSet)

    [PSCustomObject]@{
      status = "success"
      mechanism = "UIA_VALUE_PATTERN"
      element_name = $targetElement.Current.Name
      automation_id = $targetElement.Current.AutomationId
      characters_written = $rawText.Length
    } | ConvertTo-Json -Compress
    exit 0
  }
}

[PSCustomObject]@{
  status = "target_not_found"
  error = "A writable UI Automation ValuePattern target is required; focusless SendKeys is disabled."
} | ConvertTo-Json -Compress
`;

    try {
      const { stdout } = await this.executePowerShellScript(script, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      if (parsed.status !== 'success') {
        return { status: 'target_not_found', output: null, error: parsed.error || 'Input target was not writable.' };
      }
      return {
        status: 'success',
        output: parsed,
        details: `Typed ${text.length} characters via ${parsed.mechanism}`,
      };
    } catch (err: any) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Failed to fill input: ${err.message}`,
      };
    }
  }

  /**
   * Save the focused document with the application's standard Ctrl+S command.
   */
  public static async saveDocument(
    target: WindowsAutomationTarget,
    timeoutMs: number = 10000,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    const focused = await this.focusWindow(target, timeoutMs, abortSignal);
    if (focused.status !== 'success') return focused;

    try {
      await this.executePowerShellScript(`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('^s')
Start-Sleep -Milliseconds 250
`, timeoutMs, abortSignal);
      return { status: 'success', output: { shortcut: 'CTRL+S' }, details: 'Document save command sent to the focused window.' };
    } catch (err: any) {
      return { status: 'native_api_error', output: null, error: `Failed to save document: ${err.message}` };
    }
  }

  /**
   * 5. Read UI State from Window or targeted UIAutomation element
   */
  public static async readUIState(
    target: WindowsAutomationTarget,
    timeoutMs: number = 10000,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    if (!this.isWindows) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows execution unavailable on '${process.platform}'.`,
        details: 'UNSUPPORTED_PLATFORM',
      };
    }

    const autoId = (target.automation_id || '').replace(/'/g, "''");
    const controlName = (target.control_name || '').replace(/'/g, "''");
    const winTitle = (target.window_title || '').replace(/'/g, "''");

    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$autoId = '${autoId}'
$ctrlName = '${controlName}'
$winTitle = '${winTitle}'

$root = [System.Windows.Automation.AutomationElement]::RootElement

$targetWindow = $null
if ($winTitle -ne "") {
  $winCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $winTitle, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $targetWindow = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $winCond)
}

if ($targetWindow -eq $null) {
  $targetWindow = $root
}

$targetElement = $null
if ($autoId -ne "") {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $autoId)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

if ($targetElement -eq $null -and $ctrlName -ne "") {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $ctrlName, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $targetElement = $targetWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

if ($targetElement -ne $null) {
  $val = ""
  try {
    $vp = $targetElement.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $val = $vp.Current.Value
  } catch {}

  $rect = $targetElement.Current.BoundingRectangle

  [PSCustomObject]@{
    status = "success"
    element = @{
      name = $targetElement.Current.Name
      automation_id = $targetElement.Current.AutomationId
      control_type = $targetElement.Current.ControlType.ProgrammaticName
      class_name = $targetElement.Current.ClassName
      is_enabled = $targetElement.Current.IsEnabled
      value = $val
      bounds = @{
        x = $rect.X
        y = $rect.Y
        width = $rect.Width
        height = $rect.Height
      }
    }
  } | ConvertTo-Json -Compress
  exit 0
}

# If window target, return window properties
[PSCustomObject]@{
  status = "success"
  window = @{
    name = $targetWindow.Current.Name
    class_name = $targetWindow.Current.ClassName
    automation_id = $targetWindow.Current.AutomationId
  }

} | ConvertTo-Json -Compress
`;

    try {
      const { stdout } = await this.executePowerShellScript(script, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      return {
        status: 'success',
        output: parsed,
        element: parsed.element,
      };
    } catch (err: any) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Failed to read UI state: ${err.message}`,
      };
    }
  }

  /** Read-only window lookup for verification; never focuses or mutates the desktop. */
  public static async queryWindow(target: WindowsAutomationTarget, timeoutMs: number = 8000): Promise<WindowsNativeResult> {
    if (!this.isWindows) return { status: 'native_api_error', output: null, error: `Native Windows execution unavailable on '${process.platform}'.` };
    const title = (target.window_title || '').replace(/'/g, "''"); const proc = (target.process_name || '').replace(/'/g, "''"); const hwnd = target.hwnd || 0;
    const script = `$ErrorActionPreference='Stop'; Add-Type @"\nusing System; using System.Runtime.InteropServices; public class ReadOnlyWin { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }\n"@\n$t='${title}';$n='${proc}';$h=[IntPtr]${hwnd};$p=Get-Process|Where-Object{$_.MainWindowHandle -ne [IntPtr]::Zero -and (($h -ne [IntPtr]::Zero -and $_.MainWindowHandle -eq $h) -or ($t -ne '' -and $_.MainWindowTitle -like "*$t*") -or ($n -ne '' -and $_.ProcessName -like "*$n*"))}|Select-Object -First 1;if(-not $p){@{status='target_not_found'}|ConvertTo-Json -Compress;exit 0};@{status='success';hwnd=[int64]$p.MainWindowHandle;window_title=$p.MainWindowTitle;process_name=$p.ProcessName;process_id=$p.Id;is_foreground=($p.MainWindowHandle -eq [ReadOnlyWin]::GetForegroundWindow())}|ConvertTo-Json -Compress`;
    try { const { stdout } = await this.executePowerShellScript(script, timeoutMs); const parsed = JSON.parse(stdout); if (parsed.status !== 'success') return { status: 'target_not_found', output: null }; return { status: 'success', output: parsed, window: { hwnd: parsed.hwnd, title: parsed.window_title, process_name: parsed.process_name, process_id: parsed.process_id } }; } catch (err: any) { return { status: 'native_api_error', output: null, error: err.message }; }
  }

  public static async getActiveWindow(timeoutMs: number = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    if (!this.isWindows) return { status: 'native_api_error', output: null, error: `Native Windows execution unavailable on '${process.platform}'.` };
    try {
      const { stdout } = await this.executePowerShellScript(`
$ErrorActionPreference='Stop'
Add-Type @"using System; using System.Runtime.InteropServices; public class ActiveWindow { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }"@
$h=[ActiveWindow]::GetForegroundWindow(); $p=Get-Process|Where-Object{$_.MainWindowHandle -eq $h}|Select-Object -First 1
if(-not $p){@{status='target_not_found';error='No active window is available.'}|ConvertTo-Json -Compress;exit 0}
@{status='success';hwnd=[int64]$h;window_title=$p.MainWindowTitle;process_name=$p.ProcessName;process_id=$p.Id}|ConvertTo-Json -Compress
`, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      if (parsed.status !== 'success') return { status: 'target_not_found', output: null, error: parsed.error };
      return { status: 'success', output: parsed, window: { hwnd: parsed.hwnd, title: parsed.window_title, process_name: parsed.process_name, process_id: parsed.process_id } };
    } catch (err: any) { return { status: 'native_api_error', output: null, error: `Failed to get active window: ${err.message}` }; }
  }

  public static async enumerateWindows(timeoutMs: number = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    if (!this.isWindows) return { status: 'native_api_error', output: null, error: `Native Windows execution unavailable on '${process.platform}'.` };
    try {
      const { stdout } = await this.executePowerShellScript(`
$ErrorActionPreference='Stop'
@{status='success';windows=@(Get-Process|Where-Object{$_.MainWindowHandle -ne [IntPtr]::Zero}|ForEach-Object{@{hwnd=[int64]$_.MainWindowHandle;window_title=$_.MainWindowTitle;process_name=$_.ProcessName;process_id=$_.Id}})}|ConvertTo-Json -Compress
`, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      return { status: parsed.status === 'success' ? 'success' : 'target_not_found', output: parsed };
    } catch (err: any) { return { status: 'native_api_error', output: null, error: `Failed to enumerate windows: ${err.message}` }; }
  }

  public static async findElements(descriptor: WindowsElementDescriptor, timeoutMs: number = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('find', descriptor, undefined, timeoutMs, abortSignal);
  }

  public static async findElement(descriptor: WindowsElementDescriptor, timeoutMs: number = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    const result = await this.findElements(descriptor, timeoutMs, abortSignal);
    const candidates = result.output?.candidates || [];
    if (result.status !== 'success') return result;
    if (candidates.length !== 1) {
      return {
        status: 'target_not_found',
        output: { candidates, diagnostics: result.output?.diagnostics },
        error: candidates.length === 0
          ? 'No UI Automation element matched the semantic descriptor.'
          : `Semantic descriptor matched ${candidates.length} elements; refusing to choose randomly.`,
        details: JSON.stringify(result.output?.diagnostics || {}),
      };
    }
    return { ...result, output: { ...result.output, element: candidates[0] }, element: candidates[0] };
  }

  public static async focusElement(descriptor: WindowsElementDescriptor, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('focus', descriptor, undefined, timeoutMs, abortSignal);
  }

  public static async clickSemanticElement(descriptor: WindowsElementDescriptor, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('click', descriptor, undefined, timeoutMs, abortSignal);
  }

  public static async typeText(descriptor: WindowsElementDescriptor, text: string, clearExisting = false, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('type', descriptor, { text, clearExisting }, timeoutMs, abortSignal);
  }

  public static async readElement(descriptor: WindowsElementDescriptor, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('read', descriptor, undefined, timeoutMs, abortSignal);
  }

  public static async selectElement(descriptor: WindowsElementDescriptor, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('select', descriptor, undefined, timeoutMs, abortSignal);
  }

  public static async pressKey(descriptor: WindowsElementDescriptor, key: string, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('press', descriptor, { key }, timeoutMs, abortSignal);
  }

  public static async scroll(descriptor: WindowsElementDescriptor, direction: string, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    return this.runElementOperation('scroll', descriptor, { direction }, timeoutMs, abortSignal);
  }

  public static async waitForElement(descriptor: WindowsElementDescriptor, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    const deadline = Date.now() + timeoutMs;
    let lastResult: WindowsNativeResult = { status: 'target_not_found', output: null, error: 'Element not found.' };
    while (Date.now() < deadline) {
      if (abortSignal?.aborted) return { status: 'cancelled', output: null, error: 'Waiting for element was cancelled.' };
      lastResult = await this.findElement(descriptor, Math.min(1000, Math.max(250, deadline - Date.now())), abortSignal);
      if (lastResult.status === 'success') return lastResult;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return { ...lastResult, status: 'timeout', error: `Timed out after ${timeoutMs}ms waiting for a unique semantic UI element.` };
  }

  public static async waitForWindow(target: WindowsAutomationTarget, timeoutMs = 8000, abortSignal?: AbortSignal): Promise<WindowsNativeResult> {
    const deadline = Date.now() + timeoutMs;
    let lastResult: WindowsNativeResult = { status: 'target_not_found', output: null, error: 'Window not found.' };
    while (Date.now() < deadline) {
      if (abortSignal?.aborted) return { status: 'cancelled', output: null, error: 'Waiting for window was cancelled.' };
      lastResult = await this.queryWindow(target, Math.min(1000, Math.max(250, deadline - Date.now())));
      if (lastResult.status === 'success') return lastResult;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return { ...lastResult, status: 'timeout', error: `Timed out after ${timeoutMs}ms waiting for the target window.` };
  }

  private static async runElementOperation(
    operation: string,
    descriptor: WindowsElementDescriptor,
    value: { text?: string; clearExisting?: boolean; key?: string; direction?: string } | undefined,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    if (!this.isWindows) return { status: 'native_api_error', output: null, error: `Native Windows execution unavailable on '${process.platform}'.` };
    if (operation === 'press' && (!value?.key || !/^[A-Za-z0-9 +^%~(){}\[\]]{1,40}$/.test(value.key))) {
      return { status: 'security_blocked', output: null, error: 'Keyboard input contains unsupported or unsafe key syntax.' };
    }
    const normalizedDescriptor: WindowsElementDescriptor = {
      ...descriptor,
      automationId: descriptor.automationId || descriptor.automation_id,
      name: descriptor.name || descriptor.control_name,
      controlType: descriptor.controlType || descriptor.control_type,
      windowTitle: descriptor.windowTitle || descriptor.window_title,
    };
    const descriptorJson = JSON.stringify(normalizedDescriptor).replace(/'/g, "''");
    const valueJson = JSON.stringify(value || {}).replace(/'/g, "''");
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
$d = ConvertFrom-Json '${descriptorJson}'
$v = ConvertFrom-Json '${valueJson}'
$root = [System.Windows.Automation.AutomationElement]::RootElement
$window = $null
$ownedProcesses = @()
if ($d.processId -or $d.processName -or $d.executable) {
  $ownedProcesses = @(Get-Process | Where-Object {
    ($d.processId -and $_.Id -eq [int]$d.processId) -or
    ($d.processName -and $_.ProcessName -like "*$($d.processName)*") -or
    ($d.executable -and $_.Path -eq $d.executable)
  })
  foreach ($ownedProcess in $ownedProcesses) {
    if ($ownedProcess.MainWindowHandle -eq [IntPtr]::Zero) { continue }
    try {
      $candidateWindow = [System.Windows.Automation.AutomationElement]::FromHandle($ownedProcess.MainWindowHandle)
      $current = $candidateWindow.Current
      if ((-not $d.windowTitle -or $current.Name -like "*$($d.windowTitle)*") -and (-not $d.windowClassName -or $current.ClassName -eq $d.windowClassName)) { $window = $candidateWindow; break }
    } catch {}
  }
}
$windows = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition))
foreach ($candidateWindow in $windows) {
  if ($window -ne $null) { break }
  $current = $candidateWindow.Current
  $match = $true
  if ($d.windowTitle -and $current.Name -notlike "*$($d.windowTitle)*") { $match = $false }
  if ($d.windowClassName -and $current.ClassName -ne $d.windowClassName) { $match = $false }
  if ($d.processId -and $current.ProcessId -ne [int]$d.processId) { $match = $false }
  if ($d.processName -or $d.executable) {
    try { $process = Get-Process -Id $current.ProcessId -ErrorAction Stop; if ($d.processName -and $process.ProcessName -notlike "*$($d.processName)*") { $match = $false }; if ($d.executable -and $process.Path -ne $d.executable) { $match = $false } } catch { $match = $false }
  }
  if ($match) { $window = $candidateWindow; break }
}
if ($window -eq $null -and -not ($d.windowTitle -or $d.windowClassName -or $d.processId -or $d.processName -or $d.executable)) { $window = $root }
if ($window -eq $null) { @{ status='target_not_found'; diagnostics=@{ reason='owning_window_not_found'; descriptor=$d } } | ConvertTo-Json -Compress; exit 0 }
$conditions = New-Object System.Collections.Generic.List[System.Windows.Automation.Condition]
if ($d.automationId) { $conditions.Add((New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, [string]$d.automationId))) }
if ($d.name) { $conditions.Add((New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, [string]$d.name, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase))) }
if ($d.className) { $conditions.Add((New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, [string]$d.className, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase))) }
if ($d.processId) { $conditions.Add((New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$d.processId))) }
if ($d.controlType) { try { $type = switch ([string]$d.controlType) { 'Button' { [System.Windows.Automation.ControlType]::Button; break } 'Edit' { [System.Windows.Automation.ControlType]::Edit; break } 'Document' { [System.Windows.Automation.ControlType]::Document; break } 'List' { [System.Windows.Automation.ControlType]::List; break } 'ListItem' { [System.Windows.Automation.ControlType]::ListItem; break } 'ComboBox' { [System.Windows.Automation.ControlType]::ComboBox; break } 'CheckBox' { [System.Windows.Automation.ControlType]::CheckBox; break } 'RadioButton' { [System.Windows.Automation.ControlType]::RadioButton; break } 'Text' { [System.Windows.Automation.ControlType]::Text; break } 'Window' { [System.Windows.Automation.ControlType]::Window; break } default { throw 'Unsupported control type.' } }; $conditions.Add((New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $type))) } catch { @{ status='target_not_found'; diagnostics=@{ reason='invalid_control_type'; controlType=$d.controlType } } | ConvertTo-Json -Compress; exit 0 } }
if ($conditions.Count -eq 0 -and '${operation}' -ne 'find') { @{ status='target_not_found'; diagnostics=@{ reason='empty_semantic_descriptor' } } | ConvertTo-Json -Compress; exit 0 }
$condition = if ($conditions.Count -eq 0) { [System.Windows.Automation.Condition]::TrueCondition } elseif ($conditions.Count -eq 1) { $conditions[0] } else { New-Object System.Windows.Automation.AndCondition(,$conditions.ToArray()) }
$elements = @($window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition))
$focusedElement = [System.Windows.Automation.AutomationElement]::FocusedElement
$mapped = @($elements | ForEach-Object { $r=$_.Current.BoundingRectangle; [PSCustomObject]@{ name=$_.Current.Name; automation_id=$_.Current.AutomationId; control_type=$_.Current.ControlType.ProgrammaticName; class_name=$_.Current.ClassName; is_enabled=$_.Current.IsEnabled; is_focused=$false; process_id=$_.Current.ProcessId; value=''; bounds=@{x=$r.X;y=$r.Y;width=$r.Width;height=$r.Height} } })
for ($i=0; $i -lt $elements.Count; $i++) { try { $mapped[$i].is_focused = (($elements[$i].GetRuntimeId() -join ',') -eq ($focusedElement.GetRuntimeId() -join ',')) } catch {} }
if ($elements.Count -eq 0) { @{ status='target_not_found'; candidates=@(); diagnostics=@{ reason='no_match'; descriptor=$d; window=$window.Current.Name } } | ConvertTo-Json -Compress; exit 0 }
if ('${operation}' -eq 'find') { @{ status='success'; candidates=$mapped; diagnostics=@{ match_count=$elements.Count; descriptor=$d; window=$window.Current.Name } } | ConvertTo-Json -Compress; exit 0 }
if ($elements.Count -ne 1) { @{ status='target_not_found'; candidates=$mapped; diagnostics=@{ reason='ambiguous_match'; match_count=$elements.Count; descriptor=$d } } | ConvertTo-Json -Compress; exit 0 }
$element = $elements[0]
try {
  switch ('${operation}') {
    'focus' { $element.SetFocus(); $mechanism='UIA_FOCUS' }
    'read' { try { $vp=$element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $mapped[0].value=$vp.Current.Value } catch {}; $mechanism='UIA_READ' }
    'type' { $element.SetFocus(); $vp=$element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); if ($vp.Current.IsReadOnly) { throw 'Target is read-only.' }; $newValue=if ($v.clearExisting) { [string]$v.text } else { [string]$vp.Current.Value + [string]$v.text }; $vp.SetValue($newValue); $mapped[0].value=$newValue; $mechanism='UIA_VALUE_PATTERN' }
    'select' { $sp=$element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $sp.Select(); $mechanism='UIA_SELECTION_ITEM_PATTERN' }
    'press' { $element.SetFocus(); [System.Windows.Forms.SendKeys]::SendWait([string]$v.key); $mechanism='FOCUSED_SEND_KEYS' }
    'scroll' { $element.SetFocus(); $sc=$element.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern); $amount=[System.Windows.Automation.ScrollAmount]::LargeIncrement; if ([string]$v.direction -match 'up|left') { $amount=[System.Windows.Automation.ScrollAmount]::LargeDecrement }; if ([string]$v.direction -match 'left|right') { $sc.ScrollHorizontal($amount) } else { $sc.ScrollVertical($amount) }; $mechanism='UIA_SCROLL_PATTERN' }
    'click' { try { $ip=$element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $ip.Invoke(); $mechanism='UIA_INVOKE_PATTERN' } catch { try { $sp=$element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $sp.Select(); $mechanism='UIA_SELECTION_ITEM_PATTERN' } catch { throw 'Target does not expose an invokable UI Automation pattern.' } } }
  }
  @{ status='success'; mechanism=$mechanism; element=$mapped[0] } | ConvertTo-Json -Compress
} catch { @{ status='target_not_found'; diagnostics=@{ reason='stale_or_unsupported_element'; error=$_.Exception.Message; descriptor=$d } } | ConvertTo-Json -Compress }
`;
    try {
      const { stdout } = await this.executePowerShellScript(script, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      if (parsed.status !== 'success') return { status: 'target_not_found', output: parsed, error: parsed.diagnostics?.reason || 'Semantic UI Automation operation failed.', details: JSON.stringify(parsed.diagnostics || {}) };
      return { status: 'success', output: parsed, element: parsed.element, details: parsed.mechanism };
    } catch (err: any) { return { status: 'native_api_error', output: null, error: `UI Automation operation failed: ${err.message}` }; }
  }

  /**
   * 6. Graceful close or terminate window/application
   */
  public static async closeWindow(
    target: WindowsAutomationTarget,
    force: boolean = false,
    timeoutMs: number = 10000,
    abortSignal?: AbortSignal
  ): Promise<WindowsNativeResult> {
    if (!this.isWindows) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Native Windows execution unavailable on '${process.platform}'.`,
        details: 'UNSUPPORTED_PLATFORM',
      };
    }

    const titleFilter = (target.window_title || target.application || '').replace(/'/g, "''");
    const procFilter = (target.process_name || target.application || '').replace(/'/g, "''");
    const hwnd = target.hwnd || 0;
    const forceKill = force ? '$true' : '$false';

    const script = `
$ErrorActionPreference = 'Stop'
Add-Type @"
  using System;
  using System.Runtime.InteropServices;
  public class Win32Close {
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  }
"@

$targetTitle = '${titleFilter}'
$targetProc = '${procFilter}'
$targetHwnd = [IntPtr]${hwnd}
$force = [bool]${forceKill}

$procs = Get-Process | Where-Object {
  ($targetHwnd -ne [IntPtr]::Zero -and $_.MainWindowHandle -eq $targetHwnd) -or
  ($targetTitle -ne "" -and $_.MainWindowTitle -like "*$targetTitle*") -or
  ($targetProc -ne "" -and ($_.ProcessName -like "*$targetProc*" -or "$($_.ProcessName).exe" -like "*$targetProc*"))
}

if (-not $procs) {
  [PSCustomObject]@{
    status = "target_not_found"
    error = "Process or window not found to close."
  } | ConvertTo-Json -Compress
  exit 0
}

$closedCount = 0
foreach ($p in $procs) {
  if ($force) {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    $closedCount++
  } else {
    if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
      $null = [Win32Close]::PostMessage($p.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
      $closedCount++
    } else {
      Stop-Process -Id $p.Id -ErrorAction SilentlyContinue
      $closedCount++
    }
  }
}

[PSCustomObject]@{
  status = "success"
  closed_processes = $closedCount
} | ConvertTo-Json -Compress
`;

    try {
      const { stdout } = await this.executePowerShellScript(script, timeoutMs, abortSignal);
      const parsed = JSON.parse(stdout);
      if (parsed.status === 'target_not_found') {
        return {
          status: 'target_not_found',
          output: null,
          error: parsed.error,
        };
      }

      return {
        status: 'success',
        output: parsed,
        details: `Closed ${parsed.closed_processes} matching process window(s).`,
      };
    } catch (err: any) {
      return {
        status: 'native_api_error',
        output: null,
        error: `Failed to close window: ${err.message}`,
      };
    }
  }
}

/**
 * AutoTask AI - Safe Windows Application Allowlist
 * 
 * Strict allowlist for desktop process launching. Prevents arbitrary process execution,
 * shell command injection, script execution, or privilege escalation.
 */

export interface AllowedAppConfig {
  executable: string;
  name: string;
  description: string;
  allowedExtensions?: string[];
  maxInstances?: number;
}

export class AppAllowlist {
  private static readonly ALLOWED_APPS: Map<string, AllowedAppConfig> = new Map([
    // Standard Windows Productivity & Office Tools
    ['notepad.exe', { executable: 'notepad.exe', name: 'Notepad', description: 'Windows Notepad Text Editor' }],
    ['notepad', { executable: 'notepad.exe', name: 'Notepad', description: 'Windows Notepad Text Editor' }],
    ['calc.exe', { executable: 'calc.exe', name: 'Calculator', description: 'Windows Calculator' }],
    ['calc', { executable: 'calc.exe', name: 'Calculator', description: 'Windows Calculator' }],
    ['calculatorapp.exe', { executable: 'calculatorapp.exe', name: 'Calculator App', description: 'UWP Calculator' }],
    ['excel.exe', { executable: 'excel.exe', name: 'Microsoft Excel', description: 'Spreadsheet Application' }],
    ['excel', { executable: 'excel.exe', name: 'Microsoft Excel', description: 'Spreadsheet Application' }],
    ['winword.exe', { executable: 'winword.exe', name: 'Microsoft Word', description: 'Word Processor' }],
    ['word', { executable: 'winword.exe', name: 'Microsoft Word', description: 'Word Processor' }],
    ['powerpnt.exe', { executable: 'powerpnt.exe', name: 'PowerPoint', description: 'Presentation Application' }],
    ['outlook.exe', { executable: 'outlook.exe', name: 'Microsoft Outlook', description: 'Email Client' }],
    ['outlook', { executable: 'outlook.exe', name: 'Microsoft Outlook', description: 'Email Client' }],
    
    // Web Browsers
    ['msedge.exe', { executable: 'msedge.exe', name: 'Microsoft Edge', description: 'Edge Web Browser' }],
    ['msedge', { executable: 'msedge.exe', name: 'Microsoft Edge', description: 'Edge Web Browser' }],
    ['chrome.exe', { executable: 'chrome.exe', name: 'Google Chrome', description: 'Chrome Web Browser' }],
    ['chrome', { executable: 'chrome.exe', name: 'Google Chrome', description: 'Chrome Web Browser' }],
    ['firefox.exe', { executable: 'firefox.exe', name: 'Mozilla Firefox', description: 'Firefox Web Browser' }],
    ['brave.exe', { executable: 'brave.exe', name: 'Brave Browser', description: 'Brave Web Browser' }],
    ['brave', { executable: 'brave.exe', name: 'Brave Browser', description: 'Brave Web Browser' }],
    
    // Windows Explorer (for opening target directory views)
    ['explorer.exe', { executable: 'explorer.exe', name: 'Windows Explorer', description: 'File Explorer' }],
    ['explorer', { executable: 'explorer.exe', name: 'Windows Explorer', description: 'File Explorer' }],
  ]);

  // Forbidden shell/scripting executables that MUST NEVER be spawned directly
  private static readonly FORBIDDEN_EXECUTABLES = new Set([
    'cmd.exe',
    'cmd',
    'powershell.exe',
    'powershell',
    'pwsh.exe',
    'pwsh',
    'wscript.exe',
    'wscript',
    'cscript.exe',
    'cscript',
    'bash.exe',
    'bash',
    'sh.exe',
    'sh',
    'zsh',
    'mshta.exe',
    'certutil.exe',
    'bitsadmin.exe',
    'vssadmin.exe',
    'reg.exe',
    'regedit.exe',
    'rundll32.exe',
    'net.exe',
    'net1.exe',
    'schtasks.exe',
    'sc.exe',
    'taskkill.exe',
    'command prompt',
    'powershell',
    'windows powershell',
  ]);

  // Dangerous shell metacharacters for command injection defense
  private static readonly DANGEROUS_CHARS = /[;&|`$><!%^()]/;

  public static isForbiddenExecutable(executable: string): boolean {
    const baseName = executable.split(/[/\\]/).pop()?.toLowerCase() || '';
    return this.FORBIDDEN_EXECUTABLES.has(baseName);
  }

  /**
   * Verifies if an application is permitted to launch
   */
  public static isAllowed(appPathOrName: string): boolean {
    if (!appPathOrName || typeof appPathOrName !== 'string') return false;

    const trimmed = appPathOrName.trim();
    if (this.DANGEROUS_CHARS.test(trimmed)) return false;

    // Extract base filename (e.g. "C:\Program Files\Notepad\notepad.exe" -> "notepad.exe")
    const baseName = trimmed.split(/[/\\]/).pop()?.toLowerCase() || '';

    if (this.isForbiddenExecutable(baseName)) {
      return false;
    }

    if (this.ALLOWED_APPS.has(baseName)) return true;

    // Human-readable application names are resolved later from trusted Windows
    // application sources. Raw paths and shell-like names are never accepted.
    if (trimmed.includes('/') || trimmed.includes('\\')) return false;
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,80}$/u.test(trimmed)) return false;
    if (this.FORBIDDEN_EXECUTABLES.has(trimmed.toLowerCase())) return false;
    return true;
  }

  /**
   * Returns metadata for allowed application
   */
  public static getConfig(appPathOrName: string): AllowedAppConfig | undefined {
    const trimmed = (appPathOrName || '').trim();
    const baseName = trimmed.split(/[/\\]/).pop()?.toLowerCase() || '';
    return this.ALLOWED_APPS.get(baseName);
  }

  /**
   * Sanitizes arguments array or string to prevent argument injection
   */
  public static sanitizeArguments(args: string | string[] | undefined): string[] {
    if (!args) return [];
    const rawList = Array.isArray(args) ? args : [args];

    const clean: string[] = [];
    for (const item of rawList) {
      if (typeof item !== 'string') continue;
      // Strip dangerous control characters
      const sanitized = item.replace(/[\r\n\0]/g, '').trim();
      if (sanitized.length > 0 && !this.DANGEROUS_CHARS.test(sanitized)) {
        clean.push(sanitized);
      }
    }
    return clean;
  }

  public static listAllowedApplications(): string[] {
    return Array.from(new Set(Array.from(this.ALLOWED_APPS.values()).map((v) => v.executable)));
  }
}

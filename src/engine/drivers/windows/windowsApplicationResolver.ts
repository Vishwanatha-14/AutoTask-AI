import * as fs from 'fs';
import * as path from 'path';
import { AppAllowlist } from './appAllowlist';

export type WindowsApplicationLaunchType = 'executable' | 'appx' | 'uri' | 'unknown';
export type WindowsApplicationDiscoveryType = 'win32_executable' | 'start_menu_shortcut' | 'packaged_application' | 'uri_launchable' | 'ambiguous' | 'not_found' | 'security_rejected';

export interface WindowsApplicationCandidate {
  displayName: string;
  executablePath?: string;
  appUserModelId?: string;
  uri?: string;
  launchType: WindowsApplicationLaunchType;
  confidence: number;
  source: string;
  discoveryType: WindowsApplicationDiscoveryType;
  rejectionReason?: string;
}

export interface WindowsApplicationResolution {
  success: boolean;
  displayName: string;
  normalizedName: string;
  executablePath?: string;
  appUserModelId?: string;
  uri?: string;
  launchType: WindowsApplicationLaunchType;
  confidence: number;
  source: string;
  discoveryType: WindowsApplicationDiscoveryType;
  candidates: WindowsApplicationCandidate[];
  diagnostics: {
    requestedName: string;
    normalizedName: string;
    sourcesChecked: string[];
    candidatesFound: WindowsApplicationCandidate[];
    selectedCandidate?: WindowsApplicationCandidate;
    rejectionReasons: string[];
  };
  error?: string;
}

const DANGEROUS_INPUT = /[\r\n\0;&|`$><!%^()]/;

function normalizeName(value: string): string {
  return value.trim().replace(/\.exe$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function applicationAliases(value: string): Set<string> {
  const normalized = normalizeName(value);
  const aliases = new Set([normalized]);
  const tokens = normalized.split(' ').filter(Boolean);
  const genericPrefixes = new Set(['microsoft', 'windows']);
  const withoutGenericPrefix = tokens.filter((token) => !genericPrefixes.has(token));
  if (withoutGenericPrefix.length !== tokens.length) aliases.add(withoutGenericPrefix.join(' '));
  return aliases;
}

function packageAliases(appUserModelId: string): Set<string> {
  const packageIdentity = appUserModelId.split('!')[0].replace(/_[0-9].*$/, '').replace(/_/g, ' ');
  return applicationAliases(packageIdentity);
}

function namesMatch(requestedName: string, candidateName: string, appUserModelId?: string): boolean {
  const requestedAliases = applicationAliases(requestedName);
  const candidateAliases = applicationAliases(candidateName);
  if (appUserModelId) for (const alias of packageAliases(appUserModelId)) candidateAliases.add(alias);
  return Array.from(requestedAliases).some((alias) => candidateAliases.has(alias));
}

function displayNameFromFile(filePath: string): string {
  return path.basename(filePath, path.extname(filePath)).replace(/[._-]+/g, ' ');
}

function isTrustedExecutable(filePath: string): boolean {
  if (!path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.exe') return false;
  if (AppAllowlist.isForbiddenExecutable(path.basename(filePath))) return false;
  try { return fs.statSync(filePath).isFile(); } catch { return false; }
}

function addUniqueCandidate(candidates: WindowsApplicationCandidate[], candidate: WindowsApplicationCandidate): void {
  const key = candidate.executablePath ? executableIdentity(candidate.executablePath) : `appx|${candidate.appUserModelId || ''}`.toLowerCase();
  if (!candidates.some((item) => (item.executablePath ? executableIdentity(item.executablePath) : `appx|${item.appUserModelId || ''}`.toLowerCase()) === key)) candidates.push(candidate);
}

function executableIdentity(filePath: string): string {
  try {
    const stat = fs.statSync(filePath);
    return `file|${stat.dev}|${stat.ino}`;
  } catch {
    return `path|${path.normalize(filePath).toLowerCase()}`;
  }
}

export class WindowsApplicationResolver {
  public resolve(requestedName: string): WindowsApplicationResolution {
    const requested = typeof requestedName === 'string' ? requestedName.trim() : '';
    const normalizedName = normalizeName(requested);
    const sourcesChecked: string[] = [];
    const candidates: WindowsApplicationCandidate[] = [];
    const rejectionReasons: string[] = [];

    if (!requested || DANGEROUS_INPUT.test(requested) || requested.includes('\\') || requested.includes('/')) {
      rejectionReasons.push('Application names must be plain human-readable names without paths or shell metacharacters.');
      return this.result(requested, normalizedName, sourcesChecked, candidates, rejectionReasons);
    }
    if (AppAllowlist.isForbiddenExecutable(requested)) {
      rejectionReasons.push(`Candidate rejected by security policy: '${requested}' is a forbidden executable.`);
      return this.result(requested, normalizedName, sourcesChecked, candidates, rejectionReasons, undefined, 'security_rejected');
    }
    if (process.platform !== 'win32') {
      rejectionReasons.push(`Windows application discovery requires Windows (current platform: ${process.platform}).`);
      return this.result(requested, normalizedName, sourcesChecked, candidates, rejectionReasons);
    }

    this.discoverPathApplications(normalizedName, sourcesChecked, candidates);
    this.discoverStartMenuEntries(requested, sourcesChecked, candidates, rejectionReasons);

    const validCandidates = candidates.filter((candidate) => !candidate.rejectionReason);
    if (validCandidates.length === 1) return this.result(requested, normalizedName, sourcesChecked, candidates, rejectionReasons, validCandidates[0]);
    rejectionReasons.push(validCandidates.length > 1
      ? 'Multiple trusted applications matched; no unrelated application was selected.'
      : 'No trusted installed application matched the requested name. Packaged applications are resolved only when a trusted Start Menu AUMID entry is exposed.');
    return this.result(requested, normalizedName, sourcesChecked, candidates, rejectionReasons);
  }

  private discoverPathApplications(normalizedName: string, sourcesChecked: string[], candidates: WindowsApplicationCandidate[]): void {
    sourcesChecked.push('PATH');
    for (const directory of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
      const executable = path.join(directory, `${normalizedName}.exe`);
      if (AppAllowlist.isForbiddenExecutable(path.basename(executable)) && fs.existsSync(executable)) {
        addUniqueCandidate(candidates, {
          displayName: displayNameFromFile(executable), executablePath: executable,
          launchType: 'executable', confidence: 0, source: 'PATH exact executable name', discoveryType: 'security_rejected',
          rejectionReason: 'Candidate rejected by security policy: forbidden executable.',
        });
      } else if (isTrustedExecutable(executable)) addUniqueCandidate(candidates, {
        displayName: displayNameFromFile(executable), executablePath: executable,
        launchType: 'executable', confidence: 0.96, source: 'PATH exact executable name', discoveryType: 'win32_executable',
      });
    }
  }

  private discoverStartMenuEntries(requestedName: string, sourcesChecked: string[], candidates: WindowsApplicationCandidate[], rejectionReasons: string[]): void {
    sourcesChecked.push('Start Menu .lnk metadata', 'Start Menu packaged AUMID metadata', 'Start Menu URI metadata');
    const roots = [
      process.env.ProgramData ? path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
      process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
    ].filter(Boolean);
    for (const root of roots) for (const shortcut of this.walkFiles(root, '.lnk')) {
      const shortcutName = path.basename(shortcut, '.lnk');
      const shortcutTarget = this.extractShortcutTarget(shortcut);
      if (!namesMatch(requestedName, shortcutName, shortcutTarget.appUserModelId)) continue;
      if (shortcutTarget.executablePath) {
        if (isTrustedExecutable(shortcutTarget.executablePath)) addUniqueCandidate(candidates, {
          displayName: shortcutName, executablePath: shortcutTarget.executablePath,
          launchType: 'executable', confidence: 0.92, source: 'Start Menu shortcut', discoveryType: 'start_menu_shortcut',
        });
        else rejectionReasons.push(`Candidate rejected by security policy: Start Menu target '${shortcutTarget.executablePath}' is not a trusted executable.`);
      } else if (shortcutTarget.appUserModelId) addUniqueCandidate(candidates, {
        displayName: shortcutName, appUserModelId: shortcutTarget.appUserModelId,
        launchType: 'appx', confidence: 0.94, source: 'Start Menu packaged application AUMID', discoveryType: 'packaged_application',
      });
      else if (shortcutTarget.uri) addUniqueCandidate(candidates, {
        displayName: shortcutName, uri: shortcutTarget.uri,
        launchType: 'uri', confidence: 0.9, source: 'Start Menu URI metadata', discoveryType: 'uri_launchable',
      });
      else rejectionReasons.push(`Candidate rejected by security policy: Start Menu shortcut '${shortcut}' exposed no trusted launch target.`);
    }
  }

  private walkFiles(root: string, extension: string, depth = 0): string[] {
    if (depth > 6) return [];
    const files: string[] = [];
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return files; }
    for (const entry of entries) {
      const fullPath = path.join(root, entry.name);
      if (entry.isDirectory()) files.push(...this.walkFiles(fullPath, extension, depth + 1));
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(extension)) files.push(fullPath);
    }
    return files;
  }

  private extractShortcutTarget(shortcutPath: string): { executablePath?: string; appUserModelId?: string; uri?: string } {
    try {
      const buffer = fs.readFileSync(shortcutPath);
      const text = `${buffer.toString('utf16le')}\n${buffer.toString('latin1')}`;
      const matches = text.match(/[A-Za-z]:\\[^\0\r\n]*?\.exe/gi) || [];
      const environmentMatches = text.match(/%[A-Za-z_][A-Za-z0-9_]*%\\[^%\0\r\n]*?\.exe/gi) || [];
      const expandedEnvironmentMatches = environmentMatches.map((match) => match.replace(/%([^%]+)%/g, (_whole, name: string) => process.env[name] || `%${name}%`));
      const executablePath = [...matches, ...expandedEnvironmentMatches]
        .map((match) => match.replace(/\0+$/, ''))
        .find((match) => isTrustedExecutable(match));
      const appUserModelId = text.match(/(?:shell:AppsFolder\\)?([A-Za-z0-9._-]+![A-Za-z0-9._-]+)/i)?.[1];
      const uri = text.match(/(?:^|[^A-Za-z0-9])([a-z][a-z0-9+.-]{1,31}:[^\0\r\n\s]+)/i)?.[1];
      return { executablePath, appUserModelId, uri: uri && !/^[A-Za-z]:/i.test(uri) ? uri : undefined };
    } catch { return {}; }
  }

  private result(requestedName: string, normalizedName: string, sourcesChecked: string[], candidates: WindowsApplicationCandidate[], rejectionReasons: string[], selectedCandidate?: WindowsApplicationCandidate, failureType?: WindowsApplicationDiscoveryType): WindowsApplicationResolution {
    const success = Boolean(selectedCandidate);
    return {
      success, displayName: selectedCandidate?.displayName || requestedName, normalizedName,
      executablePath: selectedCandidate?.executablePath, appUserModelId: selectedCandidate?.appUserModelId, uri: selectedCandidate?.uri,
      launchType: selectedCandidate?.launchType || 'unknown', confidence: selectedCandidate?.confidence || 0,
      source: selectedCandidate?.source || 'none', discoveryType: selectedCandidate?.discoveryType || failureType || (candidates.length > 1 ? 'ambiguous' : 'not_found'), candidates,
      diagnostics: { requestedName, normalizedName, sourcesChecked, candidatesFound: candidates, selectedCandidate, rejectionReasons },
      error: success ? undefined : rejectionReasons.join(' '),
    };
  }
}

export const windowsApplicationResolver = new WindowsApplicationResolver();
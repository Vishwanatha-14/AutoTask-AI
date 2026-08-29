/**
 * AutoTask AI - Safe Path & Filesystem Sandbox Validator
 * 
 * Protects against:
 * - ../ directory traversal
 * - Encoded or mixed slash traversal
 * - Sensitive Windows system directories (C:/Windows, C:/Windows/System32, /etc, /bin, etc.)
 * - Paths outside configured allowed root sandboxes
 * - UNC path escapes & drive root escapes
 * - Read/Write permission boundary enforcement
 */

import { SecurityDecision, ActionRiskLevel, SecurityReasonCode, FilesystemPolicy } from './types';

export class PathValidator {
  private static defaultDeniedRoots = [
    'c:/windows',
    'c:/windows/system32',
    'c:/windows/syswow64',
    'c:/program files',
    'c:/program files (x86)',
    '/etc',
    '/bin',
    '/sbin',
    '/usr/bin',
    '/usr/sbin',
    '/root',
    '/var/run',
  ];

  /**
   * Normalizes any path into a canonical forward-slash lowercased format for security checks.
   * Resolves relative '.' and '..' segments deterministically without touching disk.
   */
  public static normalizePath(rawPath: string): string {
    if (!rawPath || typeof rawPath !== 'string') return '';

    let cleaned = rawPath.trim().replace(/\\/g, '/');

    // Remove repeated slashes except initial double slash (UNC)
    const isUnc = cleaned.startsWith('//');
    cleaned = cleaned.replace(/\/+/g, '/');
    if (isUnc) cleaned = '/' + cleaned;

    // Check for drive letter prefix (e.g., C:/)
    const driveMatch = cleaned.match(/^([a-zA-Z]:)(\/.*)?$/);
    let prefix = '';
    let body = cleaned;

    if (driveMatch) {
      prefix = driveMatch[1].toUpperCase() + '/';
      body = driveMatch[2] ? driveMatch[2].substring(1) : '';
    } else if (cleaned.startsWith('/')) {
      prefix = '/';
      body = cleaned.substring(1);
    }

    const segments = body.split('/');
    const resolvedSegments: string[] = [];

    for (const seg of segments) {
      if (!seg || seg === '.') {
        continue;
      }
      if (seg === '..') {
        if (resolvedSegments.length > 0) {
          resolvedSegments.pop();
        } else {
          // Traversal attempted past root
          resolvedSegments.push('..');
        }
      } else {
        resolvedSegments.push(seg);
      }
    }

    return (prefix + resolvedSegments.join('/')).replace(/\/+$/, '');
  }

  /**
   * Evaluates if a given path is valid, safe, within allowed roots, and not in denied roots.
   */
  public static validatePath(
    rawPath: string,
    operation: 'read' | 'write' | 'delete' = 'read',
    policy?: Partial<FilesystemPolicy>
  ): SecurityDecision {
    if (!rawPath || typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      return {
        allowed: false,
        risk_level: ActionRiskLevel.HIGH,
        reason_code: SecurityReasonCode.PATH_INVALID_FORMAT,
        message: 'Filesystem path is empty or invalid format.',
        target: rawPath,
      };
    }

    // Check for obvious traversal tokens before resolution
    const containsTraversalTokens = rawPath.includes('..') || rawPath.includes('%2e%2e') || rawPath.includes('%252e');
    const normalized = PathValidator.normalizePath(rawPath);
    const normalizedLower = normalized.toLowerCase();

    // If normalized path contains leading or unresolved .. it attempted directory escape
    if (normalized.includes('..') || (containsTraversalTokens && normalizedLower.startsWith('..'))) {
      return {
        allowed: false,
        risk_level: ActionRiskLevel.CRITICAL,
        reason_code: SecurityReasonCode.PATH_TRAVERSAL_DETECTED,
        message: `Directory traversal detected in path '${rawPath}'.`,
        target: rawPath,
      };
    }

    // Check denied roots
    const deniedRoots = [
      ...PathValidator.defaultDeniedRoots,
      ...(policy?.deniedRoots || []).map((r) => PathValidator.normalizePath(r).toLowerCase()),
    ];

    for (const denied of deniedRoots) {
      if (normalizedLower === denied || normalizedLower.startsWith(denied.endsWith('/') ? denied : denied + '/')) {
        return {
          allowed: false,
          risk_level: ActionRiskLevel.CRITICAL,
          reason_code: SecurityReasonCode.PATH_DENIED_ROOT,
          message: `Access to protected system path '${normalized}' is strictly denied.`,
          target: normalized,
        };
      }
    }

    // Check allowed roots (only if non-empty policy is passed)
    const allowedRoots = policy?.allowedRoots && policy.allowedRoots.length > 0
      ? policy.allowedRoots.map((r) => PathValidator.normalizePath(r).toLowerCase())
      : null;

    if (allowedRoots && allowedRoots.length > 0) {
      // Relative simple filenames without path slashes (e.g. 'file.txt') or paths within allowed roots
      const isSimpleRelativeFile = !normalized.includes('/') && !normalized.includes(':');
      const isWithinAllowed = isSimpleRelativeFile || allowedRoots.some((allowed) => {
        return (
          normalizedLower === allowed ||
          normalizedLower.startsWith(allowed.endsWith('/') ? allowed : allowed + '/')
        );
      });

      if (!isWithinAllowed) {
        return {
          allowed: false,
          risk_level: ActionRiskLevel.HIGH,
          reason_code: SecurityReasonCode.PATH_OUTSIDE_ALLOWED_SCOPE,
          message: `Path '${normalized}' is outside the permitted automation filesystem scope.`,
          target: normalized,
          metadata: { allowedRoots },
        };
      }
    }

    // Check read-only roots for write/delete operations
    if (operation === 'write' || operation === 'delete') {
      const readOnlyRoots = (policy?.readOnlyRoots || []).map((r) =>
        PathValidator.normalizePath(r).toLowerCase()
      );
      for (const ro of readOnlyRoots) {
        if (normalizedLower === ro || normalizedLower.startsWith(ro.endsWith('/') ? ro : ro + '/')) {
          return {
            allowed: false,
            risk_level: ActionRiskLevel.HIGH,
            reason_code: SecurityReasonCode.PATH_WRITE_DENIED,
            message: `Write/Delete operation denied on read-only directory '${normalized}'.`,
            target: normalized,
          };
        }
      }
    }

    return {
      allowed: true,
      risk_level: operation === 'delete' ? ActionRiskLevel.HIGH : operation === 'write' ? ActionRiskLevel.MEDIUM : ActionRiskLevel.LOW,
      reason_code: SecurityReasonCode.ALLOWED,
      message: `Path '${normalized}' is verified and within permitted filesystem scope.`,
      target: normalized,
    };
  }
}

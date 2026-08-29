/**
 * AutoTask AI - Privacy & Sensitive Value Sanitizer
 */

const SENSITIVE_KEY_PATTERNS = [
  /pass(word)?/i,
  /secret/i,
  /token/i,
  /api[_-]?key/i,
  /auth(orization)?/i,
  /credential/i,
  /bearer/i,
  /private[_-]?key/i,
  /ssn/i,
  /credit[_-]?card/i,
];

const SENSITIVE_VALUE_REGEX = [
  // JWT format
  /^[A-Za-z0-9-_=]+\.[A-Za-z0-9-_=]+\.?[A-Za-z0-9-_.+/=]*$/,
  // API key format like AIzaSy... or sk_live...
  /^(AIza[0-9A-Za-z-_]{35}|sk_[a-zA-Z0-9_]{20,})$/,
  // 16-digit credit card pattern
  /\b(?:\d{4}[ -]?){3}\d{4}\b/,
];

export class Sanitizer {
  /**
   * Recursively sanitizes objects, masking any sensitive keys or identifiable credentials
   */
  public static sanitize(value: any, depth = 0): any {
    if (depth > 10) return '[MAX_DEPTH_REACHED]';
    if (value === null || value === undefined) return value;

    if (typeof value === 'string') {
      for (const pattern of SENSITIVE_VALUE_REGEX) {
        if (pattern.test(value.trim()) && value.length > 15) {
          return '[REDACTED_SENSITIVE_VALUE]';
        }
      }
      return value;
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => Sanitizer.sanitize(item, depth + 1));
    }

    if (typeof value === 'object') {
      const sanitizedObj: Record<string, any> = {};
      for (const [k, v] of Object.entries(value)) {
        const isSensitiveKey = SENSITIVE_KEY_PATTERNS.some((pat) => pat.test(k));
        if (isSensitiveKey) {
          sanitizedObj[k] = '[REDACTED_CONFIDENTIAL]';
        } else {
          sanitizedObj[k] = Sanitizer.sanitize(v, depth + 1);
        }
      }
      return sanitizedObj;
    }

    return String(value);
  }
}

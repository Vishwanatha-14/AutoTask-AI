/**
 * AutoTask AI - Data Sensitivity & Privacy Filter (Observation & Boundary Defense)
 * 
 * Responsibilities:
 * - Redact credentials, API keys, passwords, JWTs, bearer tokens, card numbers
 * - Classify data into PUBLIC, INTERNAL, SENSITIVE, SECRET
 * - Prevent SECRET and raw credentials from being passed to Gemini or Audit logs
 * - Sanitize recursive JSON/Objects
 */

import { DataSensitivity } from './types';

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
  /cvv/i,
  /session[_-]?id/i,
  /cookie/i,
];

const SENSITIVE_VALUE_REGEX = [
  // JWT format
  /^[A-Za-z0-9-_=]+\.[A-Za-z0-9-_=]+\.?[A-Za-z0-9-_.+/=]*$/,
  // API key format like AIzaSy... or sk_live...
  /^(AIza[0-9A-Za-z-_]{35}|sk_[a-zA-Z0-9_]{20,}|ghp_[a-zA-Z0-9]{36})$/,
  // 16-digit credit card pattern
  /\b(?:\d{4}[ -]?){3}\d{4}\b/,
  // Bearer Token pattern
  /Bearer\s+[A-Za-z0-9-_.~+/=]+/i,
];

export class PrivacyFilter {
  /**
   * Classifies data chunk into sensitivity tier
   */
  public static classify(data: any): DataSensitivity {
    if (data === null || data === undefined) return DataSensitivity.PUBLIC;

    if (typeof data === 'string') {
      for (const pattern of SENSITIVE_VALUE_REGEX) {
        if (pattern.test(data.trim())) return DataSensitivity.SECRET;
      }
      for (const keyPat of SENSITIVE_KEY_PATTERNS) {
        if (keyPat.test(data)) return DataSensitivity.SENSITIVE;
      }
      return DataSensitivity.INTERNAL;
    }

    if (typeof data === 'object') {
      const keys = Object.keys(data);
      for (const k of keys) {
        if (SENSITIVE_KEY_PATTERNS.some((pat) => pat.test(k))) {
          return DataSensitivity.SECRET;
        }
      }
      for (const val of Object.values(data)) {
        const childClassification = PrivacyFilter.classify(val);
        if (childClassification === DataSensitivity.SECRET) return DataSensitivity.SECRET;
      }
    }

    return DataSensitivity.INTERNAL;
  }

  /**
   * Recursively sanitizes any payload, masking sensitive fields and credentials
   */
  public static sanitize(value: any, depth = 0): any {
    if (depth > 10) return '[MAX_DEPTH_REACHED]';
    if (value === null || value === undefined) return value;

    if (typeof value === 'string') {
      for (const pattern of SENSITIVE_VALUE_REGEX) {
        if (pattern.test(value.trim()) && value.length > 12) {
          return '[REDACTED_SENSITIVE_VALUE]';
        }
      }
      return value;
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => PrivacyFilter.sanitize(item, depth + 1));
    }

    if (typeof value === 'object') {
      const sanitizedObj: Record<string, any> = {};
      for (const [k, v] of Object.entries(value)) {
        const isSensitiveKey = SENSITIVE_KEY_PATTERNS.some((pat) => pat.test(k));
        if (isSensitiveKey) {
          sanitizedObj[k] = '[REDACTED_CONFIDENTIAL]';
        } else {
          sanitizedObj[k] = PrivacyFilter.sanitize(v, depth + 1);
        }
      }
      return sanitizedObj;
    }

    return String(value);
  }

  /**
   * Prepares observations / events to be sent to Gemini by removing all SECRET fields
   * and strictly stripping raw unredacted credentials.
   */
  public static prepareForGemini(payload: any): any {
    const sanitized = PrivacyFilter.sanitize(payload);
    return sanitized;
  }
}

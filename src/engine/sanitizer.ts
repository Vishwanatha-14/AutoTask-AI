/**
 * AutoTask AI - Privacy & Sensitive Value Sanitizer
 */

import { PrivacyFilter } from './security/privacyFilter';

export class Sanitizer {
  /**
   * Recursively sanitizes objects, masking any sensitive keys or identifiable credentials
   */
  public static sanitize(value: any, depth = 0): any {
    return PrivacyFilter.sanitize(value, depth);
  }
}

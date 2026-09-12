/**
 * AutoTask AI - Collision-resistant audit record identifiers.
 *
 * Audit rows were previously keyed `audit-${Date.now()}`. Multiple events
 * within the same millisecond shared an id, and SQLite INSERT OR REPLACE
 * silently clobbered all but one of them (observed live: a learning audit
 * lost to a same-millisecond trigger audit).
 *
 * Format `audit-<millis>-<uuid>` keeps chronological sortability while the
 * cryptographically random suffix makes same-millisecond collisions
 * computationally infeasible. Compatible with the existing TEXT PRIMARY
 * KEY column, API shapes, UI rendering, and tests (all treat ids opaquely).
 */

import { randomUUID } from 'crypto';

export function newAuditId(prefix: string = 'audit'): string {
  return `${prefix}-${Date.now()}-${randomUUID()}`;
}

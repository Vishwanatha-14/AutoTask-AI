import { randomUUID } from 'crypto';

export function newWorkflowId(prefix = 'wf-authored'): string {
  return `${prefix}-${Date.now()}-${randomUUID()}`;
}

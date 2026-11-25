/**
 * AutoTask AI Backend API & WebSocket Service
 */

export interface AgentStatus {
  state: string; // idle, observing, executing, paused, error
  emergency_stop: boolean;
  pause_learning: boolean;
  active_workflow_id: string | null;
  events_captured_count: number;
  detected_workflows_count: number;
  approved_workflows_count: number;
  executions_completed_count: number;
  executions_failed_count: number;
}

export interface OperationalMetrics {
  automations_run: number;
  tasks_completed: number;
  errors_caught: number;
  success_rate: number | null;
  hours_saved: number | null;
  hours_saved_tracked: boolean;
  events_captured: number;
  workflows_detected: number;
  approved_workflows: number;
  executions_by_day: Array<{ date: string; automations: number; completed: number; failed: number }>;
}

export interface WorkflowStep {
  id: string;
  workflow_id: string;
  step_order: number;
  action_name: string;
  target_element: string;
  parameters: Record<string, any>;
  expected_result?: string;
  verification_type?: string;
  timeout_sec: number;
}

export interface Workflow {
  id: string;
  name: string;
  intent: string;
  frequency: number;
  success_rate: number;
  confidence_score: number;
  risk_level: 'low' | 'medium' | 'high';
  approval_status: 'pending' | 'approved' | 'rejected' | 'ignored';
  trigger_type: string;
  trigger_config: Record<string, any>;
  created_at?: string;
  steps: WorkflowStep[];
  /** Workflow inputs for ${workflow.inputs.*} variables (persisted). */
  inputs?: Record<string, any>;
}

export interface WorkflowExecutionResult {
  status: string;
  message: string;
  execution_id?: string;
  workflow_id: string;
  execution_status?: 'success' | 'failed' | 'aborted';
  total_duration_ms?: number;
  results?: any[];
}

export interface SemanticEvent {
  id: string;
  event_id: string;
  timestamp: string;
  application: string;
  window_title: string;
  action_type: string;
  element_name: string;
  element_type: string;
  context: Record<string, any>;
  sensitivity: string;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  event_type: string;
  actor: string;
  details: string;
  severity: 'info' | 'warning' | 'critical';
}

const API_BASE = '/api/agent';

export const agentApi = {
  async getStatus(): Promise<AgentStatus> {
    const res = await fetch(`${API_BASE}/status`);
    if (!res.ok) throw new Error('Failed to fetch status');
    return res.json();
  },

  async getMetrics(): Promise<OperationalMetrics> {
    const res = await fetch(`${API_BASE}/metrics`);
    if (!res.ok) throw new Error('Failed to fetch operational metrics');
    return res.json();
  },

  async startObservation(): Promise<{ status: string; state: string }> {
    const res = await fetch(`${API_BASE}/start`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to start observation');
    return res.json();
  },

  async pauseObservation(): Promise<{ status: string; state: string }> {
    const res = await fetch(`${API_BASE}/pause`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to pause agent');
    return res.json();
  },

  async emergencyStop(): Promise<{ status: string; state: string }> {
    const res = await fetch(`${API_BASE}/stop`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to trigger emergency stop');
    return res.json();
  },

  async resetEmergencyStop(): Promise<{ status: string; state: string }> {
    const res = await fetch(`${API_BASE}/reset-emergency-stop`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to reset emergency stop');
    return res.json();
  },

  async listWorkflows(statusFilter?: string): Promise<Workflow[]> {
    const url = statusFilter ? `${API_BASE}/workflows?status=${statusFilter}` : `${API_BASE}/workflows`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to fetch workflows');
    return res.json();
  },

  async createWorkflowFromInstruction(instruction: string): Promise<Workflow> {
    const res = await fetch(`${API_BASE}/workflows/from-instruction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to create workflow' }));
      const error = new Error(err.detail || 'Failed to create workflow') as Error & { code?: string; status?: number };
      error.code = err.code;
      error.status = res.status;
      throw error;
    }
    return res.json();
  },

  async previewWorkflowFromInstruction(instruction: string): Promise<Workflow> {
    const res = await fetch(`${API_BASE}/workflows/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to generate workflow preview' }));
      const error = new Error(err.detail || 'Failed to generate workflow preview') as Error & { code?: string; status?: number };
      error.code = err.code;
      error.status = res.status;
      throw error;
    }
    return res.json();
  },

  async saveWorkflowDraft(workflow: Workflow): Promise<Workflow> {
    const res = await fetch(`${API_BASE}/workflows/${encodeURIComponent(workflow.id)}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflow }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to save workflow' }));
      throw new Error(err.detail || 'Failed to save workflow');
    }
    return res.json();
  },

  async mineWorkflows(): Promise<Workflow[]> {
    const res = await fetch(`${API_BASE}/mine-workflows`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to mine workflows');
    return res.json();
  },

  async approveWorkflow(id: string): Promise<{ status: string; message: string; workflow_id: string }> {
    const res = await fetch(`${API_BASE}/workflows/${id}/approve`, { method: 'POST' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to approve workflow' }));
      throw new Error(err.detail || 'Failed to approve workflow');
    }
    return res.json();
  },

  async rejectWorkflow(id: string): Promise<{ status: string; message: string; workflow_id: string }> {
    const res = await fetch(`${API_BASE}/workflows/${id}/reject`, { method: 'POST' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to reject workflow' }));
      throw new Error(err.detail || 'Failed to reject workflow');
    }
    return res.json();
  },

  async deleteWorkflow(id: string): Promise<{ status: string; workflow_id: string; deleted_trigger_ids: string[] }> {
    const res = await fetch(`${API_BASE}/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Unable to remove workflow. Please try again.' }));
      throw new Error(err.detail || 'Unable to remove workflow. Please try again.');
    }
    return res.json();
  },

  async executeWorkflow(id: string): Promise<WorkflowExecutionResult> {
    const res = await fetch(`${API_BASE}/workflows/${id}/execute`, { method: 'POST' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to execute workflow' }));
      const stepError = err.error?.message ? ` ${err.error.message}` : '';
      const error = new Error(err.detail || err.message || `Failed to execute workflow.${stepError}`) as Error & {
        result?: WorkflowExecutionResult;
      };
      if (err.workflow_id && err.execution_status) {
        error.result = err as WorkflowExecutionResult;
      }
      throw error;
    }
    return res.json();
  },

  async generateReport(stats?: any): Promise<string> {
    const res = await fetch(`${API_BASE}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stats || {})
    });
    if (!res.ok) throw new Error('Failed to generate report');
    const data = await res.json();
    return data.report || 'Failed to generate report.';
  },

  async planCandidateWorkflow(candidate: any): Promise<any> {
    const res = await fetch(`${API_BASE}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(candidate)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to plan workflow' }));
      throw new Error(err.detail || 'Failed to plan workflow');
    }
    const data = await res.json();
    return data.plan;
  },

  async getSemanticEvents(): Promise<SemanticEvent[]> {
    const res = await fetch(`${API_BASE}/semantic-events`);
    if (!res.ok) throw new Error('Failed to fetch semantic events');
    return res.json();
  },

  async getAuditLogs(): Promise<AuditLog[]> {
    const res = await fetch(`${API_BASE}/audit-logs`);
    if (!res.ok) throw new Error('Failed to fetch audit logs');
    return res.json();
  },

  async getPrivacySettings(): Promise<any> {
    const res = await fetch(`${API_BASE}/privacy-settings`);
    if (!res.ok) throw new Error('Failed to fetch privacy settings');
    return res.json();
  },

  async getAiStatus(): Promise<{ configured: boolean; source: string | null; masked: string | null; fallback: string }> {
    const res = await fetch(`${API_BASE}/ai/status`);
    if (!res.ok) throw new Error('Failed to fetch AI configuration status');
    return res.json();
  },

  async setAiKey(key: string): Promise<{ status: string; message: string; masked: string }> {
    const res = await fetch(`${API_BASE}/ai/key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to store API key' }));
      throw new Error(err.detail || 'Failed to store API key');
    }
    return res.json();
  },

  async removeAiKey(): Promise<{ status: string; message: string }> {
    const res = await fetch(`${API_BASE}/ai/key`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to remove API key');
    return res.json();
  },

  // Trigger Engine (Phase 8) API
  async listTriggers(workflowId?: string, enabled?: boolean): Promise<any[]> {
    const params = new URLSearchParams();
    if (workflowId) params.append('workflow_id', workflowId);
    if (enabled !== undefined) params.append('enabled', String(enabled));
    const url = params.toString() ? `${API_BASE}/triggers?${params.toString()}` : `${API_BASE}/triggers`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to fetch triggers');
    return res.json();
  },

  async getTriggerStatus(): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers/status`);
    if (!res.ok) throw new Error('Failed to fetch trigger engine status');
    return res.json();
  },

  async getTrigger(id: string): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers/${id}`);
    if (!res.ok) throw new Error(`Failed to fetch trigger ${id}`);
    return res.json();
  },

  async createTrigger(trigger: any): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(trigger),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to create trigger' }));
      throw new Error(err.detail || 'Failed to create trigger');
    }
    return res.json();
  },

  async updateTrigger(id: string, updates: any): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to update trigger' }));
      throw new Error(err.detail || 'Failed to update trigger');
    }
    return res.json();
  },

  async deleteTrigger(id: string): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`Failed to delete trigger ${id}`);
    return res.json();
  },

  async enableTrigger(id: string): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers/${id}/enable`, { method: 'POST' });
    if (!res.ok) throw new Error(`Failed to enable trigger ${id}`);
    return res.json();
  },

  async disableTrigger(id: string): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers/${id}/disable`, { method: 'POST' });
    if (!res.ok) throw new Error(`Failed to disable trigger ${id}`);
    return res.json();
  },

  async testTrigger(id: string, context?: any): Promise<any> {
    const res = await fetch(`${API_BASE}/triggers/${id}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(context || {}),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to test trigger' }));
      throw new Error(err.detail || 'Failed to test trigger');
    }
    return res.json();
  },

  // Observation Engine (Phase 10) API
  async getObserverStatus(): Promise<any> {
    const res = await fetch(`${API_BASE}/observer/status`);
    if (!res.ok) throw new Error('Failed to fetch observer status');
    return res.json();
  },

  async getActiveWindow(): Promise<any> {
    const res = await fetch(`${API_BASE}/observer/active-window`);
    if (!res.ok) throw new Error('Failed to fetch active window info');
    return res.json();
  },

  async setObserverMode(mode: 'production' | 'simulation', pollingIntervalMs?: number): Promise<any> {
    const res = await fetch(`${API_BASE}/observer/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, polling_interval_ms: pollingIntervalMs }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to set observer mode' }));
      throw new Error(err.detail || 'Failed to set observer mode');
    }
    return res.json();
  }
};

import { agentWebSocket, WebSocketEventMessage } from './agentWebSocket';

export { agentWebSocket } from './agentWebSocket';
export type { WebSocketEventMessage } from './agentWebSocket';

/**
 * WebSocket helper for real-time telemetry streaming (delegates to centralized agentWebSocket)
 */
export function connectAgentWebSocket(onMessage: (event: WebSocketEventMessage) => void): () => void {
  return agentWebSocket.subscribe(onMessage);
}

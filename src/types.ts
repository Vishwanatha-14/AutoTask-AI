export type WorkflowStatus = 'idle' | 'running' | 'completed' | 'failed';

export interface WorkflowStep {
  id: string;
  type: 'data_entry' | 'scheduling' | 'report_gen' | 'ai_analysis';
  config: Record<string, any>;
  order: number;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  userId: string;
  steps: WorkflowStep[];
  status: WorkflowStatus;
  lastRun?: string;
  createdAt: string;
}

export interface TaskLog {
  id: string;
  workflowId: string;
  userId: string;
  timestamp: string;
  action: string;
  result: string;
  status: 'success' | 'error';
}

export interface UserProfile {
  uid: string;
  email: string | null;
  displayName: string | null;
  preferences: {
    theme: 'light' | 'dark';
    automationLevel: 'manual' | 'assisted' | 'autonomous';
  };
}

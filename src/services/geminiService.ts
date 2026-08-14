import { agentApi } from "./agentApi";

export async function analyzeActivity(logs: any[]): Promise<string> {
  const res = await agentApi.generateReport({ logs });
  return res || "No insights available at this time.";
}

export async function planAutomations(workflows: any[]): Promise<any> {
  return { plannedSchedules: [] };
}

export async function planWorkflow(candidate: any): Promise<any> {
  return agentApi.planCandidateWorkflow(candidate);
}

export async function generateWeeklyReport(stats: any): Promise<string> {
  return agentApi.generateReport(stats);
}

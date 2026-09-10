import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WorkflowRunner } from './src/engine/workflowRunner';
import { WindowsAutomationBridge } from './src/engine/drivers/windows/windowsAutomationBridge';
import { WindowsApplicationResolution, windowsApplicationResolver } from './src/engine/drivers/windows/windowsApplicationResolver';

type SmokeStatus = 'PASS' | 'FAIL' | 'SKIPPED';

interface SmokeReport {
  name: string;
  status: SmokeStatus;
  requestedApplication?: string;
  resolver?: WindowsApplicationResolution;
  windowDiscovery?: unknown;
  elementDiscovery?: unknown;
  actionResult?: unknown;
  verificationResult?: unknown;
  reason?: string;
}

const TEST_TEXT = 'AutoTask AI Test';

function approvedWorkflow(id: string, name: string, steps: any[]) {
  return {
    id,
    name,
    intent: `Deterministic ${name} smoke workflow`,
    approval_status: 'approved' as const,
    steps,
  };
}

async function runWorkflow(id: string, name: string, steps: any[]) {
  return new WorkflowRunner('native').executeWorkflow(approvedWorkflow(id, name, steps));
}

function reportFromWorkflow(name: string, requestedApplication: string, resolver: WindowsApplicationResolution, result: any, reason?: string): SmokeReport {
  const failed = result.step_results.find((step: any) => step.status !== 'success');
  return {
    name,
    status: result.status === 'success' ? 'PASS' : 'FAIL',
    requestedApplication,
    resolver,
    windowDiscovery: result.step_results.filter((step: any) => /window/i.test(step.action)),
    elementDiscovery: result.step_results.filter((step: any) => /element|text|calculator/i.test(step.action)),
    actionResult: failed || result.step_results,
    verificationResult: failed?.verification || result.step_results.map((step: any) => step.verification),
    reason: reason || failed?.error?.message,
  };
}

function processNameFromResolution(resolution: WindowsApplicationResolution): string | undefined {
  if (!resolution.executablePath) return undefined;
  return path.basename(resolution.executablePath, path.extname(resolution.executablePath));
}

async function testNotepad(): Promise<SmokeReport> {
  const requested = 'Notepad';
  const resolver = windowsApplicationResolver.resolve(requested);
  if (!resolver.success) return { name: 'TEST 1 - NOTEPAD', status: 'FAIL', requestedApplication: requested, resolver, reason: 'Notepad must be discoverable for the deterministic smoke suite.' };
  const processName = processNameFromResolution(resolver) || 'notepad';
  const result = await runWorkflow('milestone4b-notepad', 'Notepad', [
    { id: 'launch', workflow_id: 'milestone4b-notepad', step_order: 1, action_name: 'open_application', target_element: requested, parameters: { application: requested }, verification: { type: 'application_launched' } },
    { id: 'wait-window', workflow_id: 'milestone4b-notepad', step_order: 2, action_name: 'wait_for_window', target_element: 'Notepad', parameters: { process_name: processName }, verification: { type: 'window_exists' } },
    { id: 'wait-editor', workflow_id: 'milestone4b-notepad', step_order: 3, action_name: 'wait_for_element', target_element: 'Text editor', parameters: { process_name: processName, control_name: 'Text editor', control_type: 'Document' }, verification: { type: 'element_exists' } },
    { id: 'type', workflow_id: 'milestone4b-notepad', step_order: 4, action_name: 'type_text', target_element: 'Text editor', parameters: { process_name: processName, control_name: 'Text editor', control_type: 'Document', text: TEST_TEXT, clear_existing: true }, verification: { type: 'element_contains_text', expectedValue: TEST_TEXT } },
    { id: 'close', workflow_id: 'milestone4b-notepad', step_order: 5, action_name: 'close_window', target_element: 'Notepad', parameters: { process_name: processName, force: true }, verification: { type: 'process_not_running' } },
  ]);
  return reportFromWorkflow('TEST 1 - NOTEPAD', requested, resolver, result);
}

async function testCalculator(): Promise<SmokeReport> {
  const requested = 'Calculator';
  const resolver = windowsApplicationResolver.resolve(requested);
  if (!resolver.success) return { name: 'TEST 2 - CALCULATOR', status: 'SKIPPED', requestedApplication: requested, resolver, reason: resolver.error || 'Calculator is not exposed by trusted application metadata.' };
  const launch = await runWorkflow('milestone4b-calculator-launch', 'Calculator launch', [
    { id: 'launch', workflow_id: 'milestone4b-calculator-launch', step_order: 1, action_name: 'open_application', target_element: requested, parameters: { application: requested }, verification: { type: 'application_launched' } },
    { id: 'wait-window', workflow_id: 'milestone4b-calculator-launch', step_order: 2, action_name: 'wait_for_window', target_element: requested, parameters: { process_name: processNameFromResolution(resolver) }, verification: { type: 'window_exists' } },
  ]);
  if (launch.status !== 'success') return reportFromWorkflow('TEST 2 - CALCULATOR', requested, resolver, launch);
  const processName = processNameFromResolution(resolver);
  const buttons = await WindowsAutomationBridge.findElements({ processName, controlType: 'Button' }, 5000);
  const names = new Set((buttons.output?.candidates || []).map((candidate: any) => String(candidate.name).trim()));
  const required = ['2', '3', '+', '='];
  const missing = required.filter((name) => !names.has(name));
  if (missing.length > 0) {
    await WindowsAutomationBridge.closeWindow({ process_name: processName }, true, 5000);
    return { name: 'TEST 2 - CALCULATOR', status: 'FAIL', requestedApplication: requested, resolver, windowDiscovery: launch.step_results, elementDiscovery: buttons, reason: `Calculator UIA did not expose required semantic buttons: ${missing.join(', ')}` };
  }
  const calculationSteps: any[] = required.map((name, index) => ({ id: `calc-${index}`, workflow_id: 'milestone4b-calculator', step_order: index + 1, action_name: 'click_element', target_element: name, parameters: { process_name: processName, control_name: name, control_type: 'Button' }, verification: { type: 'element_exists' } }));
  calculationSteps.push({ id: 'read-result', workflow_id: 'milestone4b-calculator', step_order: 5, action_name: 'read_ui_state', target_element: 'Calculator result', parameters: { process_name: processName, control_type: 'Text' }, verification: { type: 'element_contains_text', expectedValue: '5' } });
  calculationSteps.push({ id: 'close', workflow_id: 'milestone4b-calculator', step_order: 6, action_name: 'close_window', target_element: requested, parameters: { process_name: processName, force: true }, verification: { type: 'process_not_running' } });
  const result = await runWorkflow('milestone4b-calculator', 'Calculator', calculationSteps);
  return reportFromWorkflow('TEST 2 - CALCULATOR', requested, resolver, result);
}

async function testBrowser(): Promise<SmokeReport> {
  const candidates = ['Microsoft Edge', 'Google Chrome', 'Brave Browser', 'Mozilla Firefox'];
  const requested = candidates.find((name) => windowsApplicationResolver.resolve(name).success);
  if (!requested) return { name: 'TEST 3 - BROWSER', status: 'SKIPPED', reason: 'No supported browser was discovered by the application resolver.' };
  const resolver = windowsApplicationResolver.resolve(requested);
  const processName = processNameFromResolution(resolver);
  const result = await runWorkflow('milestone4b-browser', 'Browser', [
    { id: 'launch', workflow_id: 'milestone4b-browser', step_order: 1, action_name: 'open_application', target_element: requested, parameters: { application: requested }, verification: { type: 'application_launched' } },
    { id: 'wait-window', workflow_id: 'milestone4b-browser', step_order: 2, action_name: 'wait_for_window', target_element: requested, parameters: { process_name: processName }, verification: { type: 'window_exists' } },
    { id: 'navigate', workflow_id: 'milestone4b-browser', step_order: 3, action_name: 'navigate_browser', target_element: requested, parameters: { application: requested, url: 'https://example.com' }, verification: { type: 'window_exists' } },
    { id: 'verify-address', workflow_id: 'milestone4b-browser', step_order: 4, action_name: 'read_ui_state', target_element: 'Address and search bar', parameters: { process_name: processName, control_name: 'Address and search bar', control_type: 'Edit' }, verification: { type: 'element_contains_text', expectedValue: 'example.com' } },
    { id: 'close', workflow_id: 'milestone4b-browser', step_order: 5, action_name: 'close_window', target_element: requested, parameters: { process_name: processName, force: true }, verification: { type: 'process_not_running' } },
  ]);
  return reportFromWorkflow('TEST 3 - BROWSER', requested, resolver, result);
}

async function testExplorer(): Promise<SmokeReport> {
  const requested = 'File Explorer';
  const resolver = windowsApplicationResolver.resolve(requested);
  if (!resolver.success) return { name: 'TEST 4 - FILE EXPLORER', status: 'SKIPPED', requestedApplication: requested, resolver, reason: 'File Explorer was not discovered by trusted metadata.' };
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'autotask-ai-smoke-'));
  const folderName = path.basename(tempDirectory);
  try {
    const result = await runWorkflow('milestone4b-explorer', 'File Explorer', [
      { id: 'launch', workflow_id: 'milestone4b-explorer', step_order: 1, action_name: 'open_application', target_element: requested, parameters: { application: requested, args: [tempDirectory] }, verification: { type: 'application_launched' } },
      { id: 'wait-window', workflow_id: 'milestone4b-explorer', step_order: 2, action_name: 'wait_for_window', target_element: folderName, parameters: { window_title: folderName }, verification: { type: 'window_exists' } },
      { id: 'close', workflow_id: 'milestone4b-explorer', step_order: 3, action_name: 'close_window', target_element: folderName, parameters: { window_title: folderName, force: false }, verification: { type: 'window_closed' } },
    ]);
    return reportFromWorkflow('TEST 4 - FILE EXPLORER', requested, resolver, result);
  } finally {
    try { fs.rmSync(tempDirectory, { recursive: true, force: true }); } catch { /* Explorer may still hold the directory briefly. */ }
  }
}

async function testThirdParty(): Promise<SmokeReport> {
  const candidates = ['Discord', 'Spotify', 'MyASUS', 'WhatsApp'];
  const requested = candidates.find((name) => windowsApplicationResolver.resolve(name).success);
  if (!requested) return { name: 'TEST 5 - THIRD-PARTY APPLICATION', status: 'SKIPPED', reason: 'No suitable third-party application was discovered by trusted metadata.' };
  const resolver = windowsApplicationResolver.resolve(requested);
  const processName = processNameFromResolution(resolver);
  const result = await runWorkflow('milestone4b-third-party', 'Third-party application', [
    { id: 'launch', workflow_id: 'milestone4b-third-party', step_order: 1, action_name: 'open_application', target_element: requested, parameters: { application: requested }, verification: { type: 'application_launched' } },
    { id: 'wait-window', workflow_id: 'milestone4b-third-party', step_order: 2, action_name: 'wait_for_window', target_element: requested, parameters: { process_name: processName }, verification: { type: 'window_exists' } },
    { id: 'active-window', workflow_id: 'milestone4b-third-party', step_order: 3, action_name: 'focus_window', target_element: requested, parameters: { process_name: processName }, verification: { type: 'window_focused' } },
    { id: 'close', workflow_id: 'milestone4b-third-party', step_order: 4, action_name: 'close_window', target_element: requested, parameters: { process_name: processName, force: true }, verification: { type: 'process_not_running' } },
  ]);
  return reportFromWorkflow('TEST 5 - THIRD-PARTY APPLICATION', requested, resolver, result);
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') {
    console.log(JSON.stringify([{ name: 'MILESTONE 4B', status: 'SKIPPED', reason: 'Native smoke suite requires Windows.' }], null, 2));
    return;
  }
  const reports = [await testNotepad(), await testCalculator(), await testBrowser(), await testExplorer(), await testThirdParty()];
  for (const report of reports) console.log(`${report.status} ${report.name}${report.reason ? ` - ${report.reason}` : ''}`);
  console.log(JSON.stringify(reports, null, 2));
  if (reports.some((report) => report.status === 'FAIL')) process.exitCode = 1;
}

main().catch((error) => {
  console.error('Milestone 4B smoke suite failed unexpectedly:', error);
  process.exitCode = 1;
});
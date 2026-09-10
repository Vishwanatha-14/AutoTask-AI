import { ActionRegistry } from '../actionRegistry';

export type WorkflowPlanErrorCode = 'UNSAFE_REQUEST' | 'UNSUPPORTED_REQUEST' | 'AI_UNAVAILABLE' | 'MALFORMED_PLAN';

export class WorkflowPlanError extends Error {
  constructor(public readonly code: WorkflowPlanErrorCode, message: string) {
    super(message);
    this.name = 'WorkflowPlanError';
  }
}

export interface PlannedStep {
  action_name: string;
  target_element: string;
  parameters: Record<string, any>;
  verification_type?: string;
  expected_result?: string;
  timeout_sec?: number;
}

const UNSAFE_REQUEST = /powershell|\bcmd(?:\.exe)?\b|shell command|delete all|format (?:my|the|a) drive|system32|disable (?:windows )?defender|disable antivirus|steal passwords|browser cookies|modify registry|malicious script|bypass approval|disable security|privilege escalation|download and execute/i;

const APPLICATION_ALIASES: Record<string, string> = {
  'file explorer': 'explorer',
  explorer: 'explorer',
  notepad: 'notepad',
  calculator: 'calculator',
  calc: 'calculator',
  chrome: 'chrome',
  'google chrome': 'chrome',
  edge: 'microsoft edge',
  'microsoft edge': 'microsoft edge',
  brave: 'brave',
  firefox: 'firefox',
  steam: 'steam',
  discord: 'discord',
  myasus: 'myasus',
  'visual studio code': 'visual studio code',
  vscode: 'visual studio code',
  spotify: 'spotify',
};

function normalizeApplicationName(name: string): string {
  const cleaned = name.trim().replace(/\s+app(?:lication)?$/i, '').replace(/\s+/g, ' ');
  return APPLICATION_ALIASES[cleaned.toLowerCase()] || cleaned;
}

function urlValue(value: string): string {
  return value.startsWith('http://') || value.startsWith('https://') ? value : `https://${value}`;
}

function executableSafeName(value: string): boolean {
  return /^[a-z0-9][a-z0-9 ._-]{0,80}$/i.test(value) && !/[\\/;|`$><!%^()]/.test(value);
}

export function validatePlan(steps: unknown): PlannedStep[] {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 20) {
    throw new WorkflowPlanError('MALFORMED_PLAN', 'The planner returned an invalid workflow step list.');
  }

  return steps.map((rawStep: any, index) => {
    const actionName = String(rawStep?.action_name || rawStep?.action || '').trim();
    if (!ActionRegistry.has(actionName)) {
      throw new WorkflowPlanError('UNSUPPORTED_REQUEST', `The action '${actionName || `step ${index + 1}`}' is not currently supported.`);
    }
    if (!ActionRegistry.isPlannerAvailable(actionName)) {
      const availability = ActionRegistry.getAvailability(actionName);
      throw new WorkflowPlanError(
        'UNSUPPORTED_REQUEST',
        JSON.stringify({ action: actionName, implementationStatus: availability.status, platform: process.platform, reason: availability.reason, alternative: availability.alternative })
      );
    }
    const parameters = rawStep?.parameters && typeof rawStep.parameters === 'object' && !Array.isArray(rawStep.parameters)
      ? rawStep.parameters
      : {};
    const parameterResult = ActionRegistry.validateParameters(actionName, parameters);
    if (!parameterResult.valid) {
      throw new WorkflowPlanError('MALFORMED_PLAN', parameterResult.errors.join(' '));
    }
    if (actionName === 'open_application') {
      const application = String(parameters.application || rawStep.target_element || '').trim();
      if (!executableSafeName(application)) {
        throw new WorkflowPlanError('UNSAFE_REQUEST', 'The application target is not a safe application name.');
      }
      parameters.application = normalizeApplicationName(application);
      if (Array.isArray(parameters.args) && parameters.args.some((arg: any) => typeof arg !== 'string' || /[\r\n\0;&|`$><!%^()]/.test(arg))) {
        throw new WorkflowPlanError('UNSAFE_REQUEST', 'The application arguments contain unsafe characters.');
      }
    }
    if (actionName === 'navigate_browser') {
      const application = String(parameters.application || '').trim();
      const url = String(parameters.url || '').trim();
      if (!executableSafeName(application) || !/^https?:\/\/[^\s]+$/i.test(url) || /[\r\n\0;&|`$><!%^()]/.test(url)) {
        throw new WorkflowPlanError('UNSAFE_REQUEST', 'Browser navigation requires a safe application name and HTTP(S) URL.');
      }
    }
    return {
      action_name: actionName,
      target_element: String(rawStep?.target_element || parameters.application || actionName),
      parameters,
      verification_type: String(rawStep?.verification_type || ActionRegistry.getDefaultVerificationType(actionName) || 'schema_validation'),
      expected_result: String(rawStep?.expected_result || 'Step completed successfully'),
      timeout_sec: Math.min(Math.max(Number(rawStep?.timeout_sec || ActionRegistry.getDefaultTimeout(actionName)), 1), 120),
    };
  });
}

export function planOfflineInstruction(instruction: string): PlannedStep[] {
  const text = instruction.trim();
  if (!text) throw new WorkflowPlanError('UNSUPPORTED_REQUEST', 'Enter a desktop task to automate.');
  if (UNSAFE_REQUEST.test(text)) throw new WorkflowPlanError('UNSAFE_REQUEST', 'This request is blocked by AutoTask AI security policy.');

  const browserNavigation = text.match(/^(?:open|launch|start)\s+(?:a\s+)?(?:browser|web browser)\s+and\s+(?:go to|navigate to|open)\s+([^\s,]+)\.?$/i);
  const appNavigation = text.match(/^(?:open|launch|start)\s+(.+?)\s+and\s+(?:go to|navigate to|open)\s+(https?:\/\/[^\s,]+|[\w.-]+\.[a-z]{2,}(?:\/[^\s,]*)?)\.?$/i);
  const openOnly = text.match(/^(?:open|launch|start)\s+(.+?)\.?$/i);
  const typeText = text.match(/^(?:open|launch|start)\s+(.+?)\s+and\s+type\s+["'](.+?)["']\.?$/i);
  const writeNotepad = (() => {
    const match = text.match(/^write\s+(?:1|one)\s+line\s+of\s+([\s\S]+)$/i);
    if (!match) return null;
    const marker = match[1].match(/\s+in\s+notepad\s*,?\s+save(?:\s+it)?\s*,?\s+and\s+close(?:\s+it)?\.?$/i);
    return marker ? [match[0], match[1].slice(0, marker.index).trim()] : null;
  })();

  if (writeNotepad) {
    const value = writeNotepad[1].trim().replace(/^(["'])(.*)\1$/, '$2').replace(/[.]+$/, '');
    if (!value || value.length > 500 || /[\r\n\0]/.test(value)) {
      throw new WorkflowPlanError('UNSUPPORTED_REQUEST', 'The Notepad text must be between 1 and 500 characters.');
    }
    return validatePlan([
      { action_name: 'open_application', target_element: 'notepad', parameters: { application: 'notepad' } },
      { action_name: 'type_text', target_element: 'Notepad text editor', parameters: { text: value, control_type: 'Edit', window_title: 'notepad', clear_existing: true } },
      { action_name: 'save_document', target_element: 'notepad', parameters: { process_name: 'notepad' } },
      { action_name: 'close_application', target_element: 'notepad', parameters: { process_name: 'notepad' } },
    ]);
  }
  if (typeText) {
    const application = normalizeApplicationName(typeText[1]);
    return validatePlan([
      { action_name: 'open_application', target_element: application, parameters: { application } },
      { action_name: 'type_text', target_element: `${application} text editor`, parameters: { text: typeText[2], control_type: 'Edit', clear_existing: false } },
    ]);
  }
  if (browserNavigation) {
    return validatePlan([{ action_name: 'navigate_browser', target_element: 'microsoft edge', parameters: { application: 'microsoft edge', url: urlValue(browserNavigation[1]) } }]);
  }
  if (appNavigation) {
    const application = normalizeApplicationName(appNavigation[1]);
    return validatePlan([
      { action_name: 'open_application', target_element: application, parameters: { application } },
      { action_name: 'navigate_browser', target_element: application, parameters: { application, url: urlValue(appNavigation[2]) } },
    ]);
  }
  if (openOnly) {
    const application = normalizeApplicationName(openOnly[1]);
    return validatePlan([{ action_name: 'open_application', target_element: application, parameters: { application } }]);
  }

  throw new WorkflowPlanError('UNSUPPORTED_REQUEST', 'I understand the request, but this task is not currently supported by the available desktop actions.');
}

export function parsePlannerResponse(raw: string): PlannedStep[] {
  const jsonText = raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] || raw;
  try {
    const parsed = JSON.parse(jsonText.trim());
    return validatePlan(Array.isArray(parsed) ? parsed : parsed.steps);
  } catch (error) {
    if (error instanceof WorkflowPlanError) throw error;
    throw new WorkflowPlanError('MALFORMED_PLAN', 'The AI planner returned malformed structured data.');
  }
}

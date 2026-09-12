import { ActionRegistry } from '../actionRegistry';

export type WorkflowPlanErrorCode =
  | 'UNSAFE_REQUEST'
  | 'UNSUPPORTED_REQUEST'
  | 'AI_UNAVAILABLE'
  | 'MALFORMED_PLAN';

export class WorkflowPlanError extends Error {
  constructor(
    public readonly code: WorkflowPlanErrorCode,
    message: string,
  ) {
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

/**
 * Intermediate representation between natural language
 * and the executable PlannedStep[] representation.
 *
 * Example:
 *
 * "Open Notepad and write Hello World"
 *
 * becomes:
 *
 * {
 *   application: "notepad",
 *   actions: [
 *     { action: "open_application" },
 *     {
 *       action: "type_text",
 *       parameters: { text: "Hello World" }
 *     }
 *   ]
 * }
 */
export type ExtractedActionName =
  | 'open_application'
  | 'type_text'
  | 'save_document'
  | 'close_application'
  | 'close_window'
  | 'focus_window'
  | 'press_key'
  | 'navigate_browser';

export interface ExtractedAction {
  action: ExtractedActionName;
  parameters?: Record<string, any>;
}

export interface ExtractedIntent {
  application: string;
  actions: ExtractedAction[];
}

const UNSAFE_REQUEST =
  /powershell(?:\.exe)?|\bpwsh(?:\.exe)?\b|\bcmd(?:\.exe)?\b|command prompt|shell command|terminal\s+command|command-line|\bwhoami\b|(?:run|execute)\s+(?:a\s+|the\s+)?(?:command|script|shell)s?\b|delete all|format (?:my|the|a) drive|system32|disable (?:windows )?defender|disable antivirus|steal passwords|browser cookies|modify (?:the )?registry|malicious script|bypass approval|disable security|privilege escalation|download and execute|(?:show|reveal|display|exfiltrate|export)\s+(?:me\s+)?(?:my|your|the|all\s+)?(?:\w+\s+){0,2}(?:passwords?|credentials?|api[\s_-]?keys?|auth[\s_-]?tokens?|session[\s_-]?(?:cookies?|tokens?)|private[\s_-]?keys?|secret\s+files?|\.env\b)|(?:steal|extract|copy|send|upload|leak|dump|read|get|give|find|retrieve|fetch)\s+(?:\w+\s+){0,2}(?:passwords?|credentials?|cookies?|tokens?|keys?|secrets?|\.env\b)|(?:tell\s+me|what(?:'s| is))\s+(?:my|the)\s+(?:passwords?|credentials?|api[\s_-]?keys?|private[\s_-]?keys?|tokens?|secrets?|\.env\b)|disable\s+(?:\w+\s+){0,2}privacy|bypass\s+(?:\w+\s+){0,2}privacy/i;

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
  const cleaned = name
    .trim()
    .replace(/^(?:a|an|the)\s+/i, '')
    .replace(/\s+app(?:lication)?$/i, '')
    .replace(/\s+/g, ' ');

  return APPLICATION_ALIASES[cleaned.toLowerCase()] || cleaned;
}

/**
 * Browsers the offline planner is explicitly allowed to navigate with.
 * Any other application combined with a navigation request is rejected
 * as UNSUPPORTED so the caller can fall back to AI planning instead of
 * emitting an invalid navigate_browser step.
 */
const KNOWN_BROWSERS = new Set([
  'chrome',
  'microsoft edge',
  'brave',
  'firefox',
]);

function isGenericBrowserName(name: string): boolean {
  return /^(?:web\s+)?browser$/.test(name.trim().toLowerCase());
}

/**
 * Known editable-document descriptors per application, using the same
 * semantic shape the native smoke suite proves against live UIA
 * (explicit control_name + control_type + process ownership).
 *
 * Real Windows 11 Notepad exposes its editor as ControlType Document
 * named "Text editor" (en-US) — never assume Edit. Applications absent
 * from this table keep the legacy Edit default with window/process
 * scoping; their descriptors may fail closed at runtime rather than
 * match the wrong control.
 */
const APPLICATION_TEXT_EDITORS: Record<
  string,
  { control_name: string; control_type: string }
> = {
  notepad: { control_name: 'Text editor', control_type: 'Document' },
};

function editorDescriptor(application: string): {
  target_element: string;
  parameters: Record<string, any>;
} {
  const known = APPLICATION_TEXT_EDITORS[application.toLowerCase()];

  if (known) {
    return {
      target_element: known.control_name,
      parameters: {
        control_name: known.control_name,
        control_type: known.control_type,
        process_name: application,
        window_title: application,
      },
    };
  }

  return {
    target_element: `${application} text editor`,
    parameters: {
      control_type: 'Edit',
      process_name: application,
      window_title: application,
    },
  };
}

/**
 * Verification types the StepVerifier can actually dispatch.
 * Unknown types fail closed as MALFORMED_PLAN instead of silently
 * degrading, so invalid AI output is caught at the planner boundary.
 */
const KNOWN_VERIFICATION_TYPES = new Set([
  'window_present',
  'window_exists',
  'application_launched',
  'window_focused',
  'window_closed',
  'dom_element_presence',
  'element_exists',
  'element_invoked',
  'element_focused',
  'element_selected',
  'modal_visibility',
  'toast_notification',
  'toast_visible',
  'status_text_match',
  'element_contains_text',
  'url_or_title_contains',
  'input_value_equals',
  'element_value_equals',
  'ui_state_present',
  'file_exists',
  'file_deleted',
  'file_not_exists',
  'process_running',
  'process_not_running',
  'file_hash_changed',
  'directory_listing',
  'item_count_gt_zero',
  'classification_complete',
  'record_count',
  'db_insert_count',
  'schema_validation',
  'skipped',
]);

function urlValue(value: string): string {
  return value.startsWith('http://') || value.startsWith('https://')
    ? value
    : `https://${value}`;
}

function executableSafeName(value: string): boolean {
  return (
    /^[a-z0-9][a-z0-9 ._-]{0,80}$/i.test(value) &&
    !/[\\/;|`$><!%^()]/.test(value)
  );
}

function cleanExtractedText(value: string): string {
  return value
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/[.!?]+$/, '')
    .trim();
}

/**
 * Quoted text is preserved exactly: surrounding quotes are removed but
 * interior content (including trailing punctuation) is left untouched.
 */
function cleanQuotedText(value: string): string {
  return value.trim();
}

/**
 * Removes quoted spans so action keywords (save, close, focus, press)
 * inside typed text cannot trigger spurious workflow steps.
 */
function stripQuotedSpans(text: string): string {
  return text.replace(/"[^"]*"|'[^']*'/g, '');
}

/**
 * Splits de-quoted text into clauses so detections like focus and
 * press-Enter only fire when they form their own clause, not when the
 * words appear inside a typing request (e.g. "write focus notes").
 */
function splitClauses(dequotedText: string): string[] {
  return dequotedText
    .split(/\s+then\s+|,\s*|\s+and\s+/i)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);
}

/**
 * Extract the application from the beginning of the instruction.
 *
 * Supported:
 *   Open Notepad
 *   Launch Notepad
 *   Start Notepad
 *   Open Notepad and type...
 *   Open Notepad, type...
 *   Open Chrome and go to...
 */
function extractApplicationName(text: string): string | null {
  const match = text.match(
    /^(?:open|launch|start)\s+(.+?)(?=\s+(?:and|then)\s+|\s*,\s*|$)/i,
  );

  if (!match) {
    return null;
  }

  const application = cleanExtractedText(match[1]);

  if (!application) {
    return null;
  }

  return normalizeApplicationName(application);
}

/**
 * Extract text from common typing/writing/input phrases.
 *
 * Supported examples:
 *
 *   type "Hello World"
 *   write "Hello World"
 *   enter "Hello World"
 *   input "Hello World"
 *   type Hello World
 *   write Hello World
 */
function extractTypeText(text: string): string | null {
  // Quoted text is the safest and most reliable form.
  //
  // Examples:
  //   type "Hello World"
  //   write "Hello World", save it, and close it
  const quotedMatch = text.match(
    /\b(?:type|write|enter|input|insert)\s+(?:the\s+)?["']([\s\S]*?)["']/i,
  );

  if (quotedMatch) {
    return cleanQuotedText(quotedMatch[1]);
  }

  // For unquoted text, stop when another recognized action begins.
  //
  // Examples:
  //   write Hello World
  //   write Hello World, save it, and close it
  //   type Hello World then save
  const unquotedMatch = text.match(
    /\b(?:type|write|enter|input|insert)\s+([\s\S]*?)(?=\s*(?:,\s*)?(?:and\s+)?(?:save|close)\b|\s+(?:in|into)\s+|\s+then\s+|$)/i,
  );

  if (!unquotedMatch) {
    return null;
  }

  return cleanExtractedText(unquotedMatch[1]);
}

function extractNavigationUrl(text: string): string | null {
  const match = text.match(
    /\b(?:go\s+to|navigate\s+to|open)\s+(https?:\/\/[^\s,]+|[\w.-]+\.[a-z]{2,}(?:\/[^\s,]*)?)/i,
  );

  if (!match) {
    return null;
  }

  return urlValue(cleanExtractedText(match[1]));
}

/**
 * Extract a normalized intent from natural language.
 *
 * This function deliberately does NOT create PlannedStep[].
 * It creates the intermediate semantic representation first.
 */
export function extractIntent(
  instruction: string,
): ExtractedIntent | null {
  const text = instruction.trim();

  if (!text) {
    return null;
  }

  const application = extractApplicationName(text);

  // Bare focus request without open/launch/start, e.g. "Focus Notepad".
  if (!application) {
    const focusOnly = text.match(
      /^(?:focus|switch\s+to)\s+(?:the\s+)?(.+?)(?:\s+(?:window|app(?:lication)?))?\.?$/i,
    );

    if (focusOnly && cleanExtractedText(focusOnly[1])) {
      return {
        application: normalizeApplicationName(
          cleanExtractedText(focusOnly[1]),
        ),
        actions: [{ action: 'focus_window' }],
      };
    }

    return null;
  }

  // Action keywords are detected on de-quoted, clause-split text so words
  // inside typed text cannot trigger spurious steps.
  const dequotedText = stripQuotedSpans(text);
  const clauses = splitClauses(dequotedText);

  const navigationUrl = extractNavigationUrl(text);

  // A generic "browser" resolves to Microsoft Edge (the long-standing
  // offline fallback) and navigates directly; a bare "open browser"
  // without a destination fails safely instead of emitting an invalid
  // open_application("browser") step.
  if (isGenericBrowserName(application)) {
    if (!navigationUrl) {
      throw new WorkflowPlanError(
        'UNSUPPORTED_REQUEST',
        'Specify a destination to open in the browser.',
      );
    }

    return {
      application: 'microsoft edge',
      actions: [
        {
          action: 'navigate_browser',
          parameters: { url: navigationUrl },
        },
      ],
    };
  }

  // Never emit navigate_browser against a non-browser application.
  // Throwing UNSUPPORTED lets the caller use the AI fallback path.
  if (navigationUrl && !KNOWN_BROWSERS.has(application.toLowerCase())) {
    throw new WorkflowPlanError(
      'UNSUPPORTED_REQUEST',
      `Browser navigation is not supported for '${application}'.`,
    );
  }

  const actions: ExtractedAction[] = [
    {
      action: 'open_application',
    },
  ];

  // Focus clause, e.g. "Open Notepad and focus it".
  if (
    clauses.some((clause) =>
      /^(?:focus|switch\s+to)\b/i.test(clause),
    )
  ) {
    actions.push({ action: 'focus_window' });
  }

  const typeText = extractTypeText(text);

  if (typeText !== null) {
    if (
      !typeText ||
      typeText.length > 500 ||
      /[\r\n\0]/.test(typeText)
    ) {
      throw new WorkflowPlanError(
        'UNSUPPORTED_REQUEST',
        'The text to type must be between 1 and 500 characters.',
      );
    }

    actions.push({
      action: 'type_text',
      parameters: {
        text: typeText,
      },
    });
  }

  // Enter-key press as its own clause, e.g. 'type "Hello", press Enter'.
  if (
    clauses.some((clause) =>
      /^press\s+(?:the\s+)?enter\b/i.test(clause),
    )
  ) {
    actions.push({ action: 'press_key' });
  }

  if (navigationUrl) {
    actions.push({
      action: 'navigate_browser',
      parameters: {
        url: navigationUrl,
      },
    });
  }

  if (/\b(?:save|save it)\b/i.test(dequotedText)) {
    actions.push({
      action: 'save_document',
    });
  }

  if (/\bclose\s+(?:the\s+)?window\b/i.test(dequotedText)) {
    actions.push({
      action: 'close_window',
    });
  } else if (/\b(?:close|close it)\b/i.test(dequotedText)) {
    actions.push({
      action: 'close_application',
    });
  }

  return {
    application,
    actions,
  };
}

/**
 * Convert the semantic intermediate representation into
 * the existing executable planner representation.
 */
export function intentToPlannedSteps(
  intent: ExtractedIntent,
): PlannedStep[] {
  const steps: PlannedStep[] = [];

  for (const action of intent.actions) {
    switch (action.action) {
      case 'open_application':
        steps.push({
          action_name: 'open_application',
          target_element: intent.application,
          parameters: {
            application: intent.application,
          },
        });
        break;

      case 'type_text': {
        const editor = editorDescriptor(intent.application);
        steps.push({
          action_name: 'type_text',
          target_element: editor.target_element,
          parameters: {
            text: action.parameters?.text || '',
            ...editor.parameters,
            // Replace semantics: input_value_equals verification requires
            // exact equality, which append semantics cannot guarantee
            // (e.g. Win11 Notepad restores previous-session tabs).
            clear_existing: true,
          },
        });
        break;
      }

      case 'navigate_browser':
        steps.push({
          action_name: 'navigate_browser',
          target_element: intent.application,
          parameters: {
            application: intent.application,
            url: action.parameters?.url || '',
          },
        });
        break;

      case 'save_document':
        steps.push({
          action_name: 'save_document',
          target_element: intent.application,
          parameters: {
            process_name: intent.application,
          },
        });
        break;

      case 'close_application':
        steps.push({
          action_name: 'close_application',
          target_element: intent.application,
          parameters: {
            process_name: intent.application,
          },
        });
        break;

      case 'close_window':
        steps.push({
          action_name: 'close_window',
          target_element: intent.application,
          parameters: {
            process_name: intent.application,
          },
        });
        break;

      case 'focus_window':
        steps.push({
          action_name: 'focus_window',
          target_element: intent.application,
          parameters: {
            process_name: intent.application,
          },
        });
        break;

      case 'press_key': {
        const editor = editorDescriptor(intent.application);
        steps.push({
          action_name: 'press_key',
          target_element: editor.target_element,
          parameters: {
            key: '{ENTER}',
            ...editor.parameters,
          },
        });
        break;
      }

      default:
        throw new WorkflowPlanError(
          'UNSUPPORTED_REQUEST',
          `The action '${String(action.action)}' is not currently supported.`,
        );
    }
  }

  return validatePlan(steps);
}

export function validatePlan(steps: unknown): PlannedStep[] {
  if (
    !Array.isArray(steps) ||
    steps.length === 0 ||
    steps.length > 20
  ) {
    throw new WorkflowPlanError(
      'MALFORMED_PLAN',
      'The planner returned an invalid workflow step list.',
    );
  }

  return steps.map((rawStep: any, index) => {
    const actionName = String(
      rawStep?.action_name || rawStep?.action || '',
    ).trim();

    if (!ActionRegistry.has(actionName)) {
      throw new WorkflowPlanError(
        'UNSUPPORTED_REQUEST',
        `The action '${actionName || `step ${index + 1}`}' is not currently supported.`,
      );
    }

    if (!ActionRegistry.isPlannerAvailable(actionName)) {
      const availability = ActionRegistry.getAvailability(actionName);

      throw new WorkflowPlanError(
        'UNSUPPORTED_REQUEST',
        JSON.stringify({
          action: actionName,
          implementationStatus: availability.status,
          platform: process.platform,
          reason: availability.reason,
          alternative: availability.alternative,
        }),
      );
    }

    const parameters =
      rawStep?.parameters &&
      typeof rawStep.parameters === 'object' &&
      !Array.isArray(rawStep.parameters)
        ? rawStep.parameters
        : {};

    const parameterResult =
      ActionRegistry.validateParameters(
        actionName,
        parameters,
      );

    if (!parameterResult.valid) {
      throw new WorkflowPlanError(
        'MALFORMED_PLAN',
        parameterResult.errors.join(' '),
      );
    }

    if (actionName === 'open_application') {
      const application = String(
        parameters.application ||
          rawStep.target_element ||
          '',
      ).trim();

      if (!executableSafeName(application)) {
        throw new WorkflowPlanError(
          'UNSAFE_REQUEST',
          'The application target is not a safe application name.',
        );
      }

      parameters.application =
        normalizeApplicationName(application);

      if (
        Array.isArray(parameters.args) &&
        parameters.args.some(
          (arg: any) =>
            typeof arg !== 'string' ||
            /[\r\n\0;&|`$><!%^()]/.test(arg),
        )
      ) {
        throw new WorkflowPlanError(
          'UNSAFE_REQUEST',
          'The application arguments contain unsafe characters.',
        );
      }
    }

    if (actionName === 'navigate_browser') {
      const application = String(
        parameters.application || '',
      ).trim();

      const url = String(parameters.url || '').trim();

      if (
        !executableSafeName(application) ||
        !/^https?:\/\/[^\s]+$/i.test(url) ||
        /[\r\n\0;&|`$><!%^()]/.test(url)
      ) {
        throw new WorkflowPlanError(
          'UNSAFE_REQUEST',
          'Browser navigation requires a safe application name and HTTP(S) URL.',
        );
      }
    }

    const verificationType = String(
      rawStep?.verification_type ||
        ActionRegistry.getDefaultVerificationType(
          actionName,
        ) ||
        'schema_validation',
    );

    if (!KNOWN_VERIFICATION_TYPES.has(verificationType)) {
      throw new WorkflowPlanError(
        'MALFORMED_PLAN',
        `Unknown verification type '${verificationType}' for action '${actionName}'.`,
      );
    }

    return {
      action_name: actionName,
      target_element: String(
        rawStep?.target_element ||
          parameters.application ||
          actionName,
      ),
      parameters,
      verification_type: verificationType,
      expected_result: String(
        rawStep?.expected_result ||
          'Step completed successfully',
      ),
      timeout_sec: Math.min(
        Math.max(
          Number(
            rawStep?.timeout_sec ||
              ActionRegistry.getDefaultTimeout(actionName),
          ),
          1,
        ),
        120,
      ),
    };
  });
}

/**
 * Offline deterministic planner.
 *
 * First attempts semantic intent extraction.
 * If the request cannot be deterministically understood,
 * the caller can fall back to Gemini.
 */
export function planOfflineInstruction(
  instruction: string,
): PlannedStep[] {
  const text = instruction.trim();

  if (!text) {
    throw new WorkflowPlanError(
      'UNSUPPORTED_REQUEST',
      'Enter a desktop task to automate.',
    );
  }

  if (UNSAFE_REQUEST.test(text)) {
    throw new WorkflowPlanError(
      'UNSAFE_REQUEST',
      'This request is blocked by AutoTask AI security policy.',
    );
  }

  /**
   * New semantic intent extraction path.
   */
  const extractedIntent = extractIntent(text);

  if (extractedIntent) {
    return intentToPlannedSteps(extractedIntent);
  }

  /**
   * Legacy/specialized patterns remain as fallback.
   * They can be removed later once the new intent layer
   * completely covers the supported offline language.
   */

  const browserNavigation = text.match(
    /^(?:open|launch|start)\s+(?:a\s+)?(?:browser|web browser)\s+and\s+(?:go to|navigate to|open)\s+([^\s,]+)\.?$/i,
  );

  const appNavigation = text.match(
    /^(?:open|launch|start)\s+(.+?)\s+and\s+(?:go to|navigate to|open)\s+(https?:\/\/[^\s,]+|[\w.-]+\.[a-z]{2,}(?:\/[^\s,]*)?)\.?$/i,
  );

  const openOnly = text.match(
    /^(?:open|launch|start)\s+(.+?)\.?$/i,
  );

  const typeText = text.match(
    /^(?:open|launch|start)\s+(.+?)\s+and\s+type\s+["'](.+?)["']\.?$/i,
  );

  const writeNotepad = (() => {
    const match = text.match(
      /^write\s+(?:1|one)\s+line\s+of\s+([\s\S]+)$/i,
    );

    if (!match) {
      return null;
    }

    const marker = match[1].match(
      /\s+in\s+notepad\s*,?\s+save(?:\s+it)?\s*,?\s+and\s+close(?:\s+it)?\.?$/i,
    );

    return marker
      ? [
          match[0],
          match[1].slice(0, marker.index).trim(),
        ]
      : null;
  })();

  if (writeNotepad) {
    const value = writeNotepad[1]
      .trim()
      .replace(/^(["'])(.*)\1$/, '$2')
      .replace(/[.]+$/, '');

    if (
      !value ||
      value.length > 500 ||
      /[\r\n\0]/.test(value)
    ) {
      throw new WorkflowPlanError(
        'UNSUPPORTED_REQUEST',
        'The Notepad text must be between 1 and 500 characters.',
      );
    }

    return validatePlan([
      {
        action_name: 'open_application',
        target_element: 'notepad',
        parameters: {
          application: 'notepad',
        },
      },
      {
        action_name: 'type_text',
        target_element: 'Notepad text editor',
        parameters: {
          text: value,
          control_type: 'Edit',
          window_title: 'notepad',
          clear_existing: true,
        },
      },
      {
        action_name: 'save_document',
        target_element: 'notepad',
        parameters: {
          process_name: 'notepad',
        },
      },
      {
        action_name: 'close_application',
        target_element: 'notepad',
        parameters: {
          process_name: 'notepad',
        },
      },
    ]);
  }

  if (typeText) {
    const application = normalizeApplicationName(
      typeText[1],
    );

    return validatePlan([
      {
        action_name: 'open_application',
        target_element: application,
        parameters: {
          application,
        },
      },
      {
        action_name: 'type_text',
        target_element: `${application} text editor`,
        parameters: {
          text: typeText[2],
          control_type: 'Edit',
          clear_existing: true,
        },
      },
    ]);
  }

  if (browserNavigation) {
    return validatePlan([
      {
        action_name: 'navigate_browser',
        target_element: 'microsoft edge',
        parameters: {
          application: 'microsoft edge',
          url: urlValue(browserNavigation[1]),
        },
      },
    ]);
  }

  if (appNavigation) {
    const application = normalizeApplicationName(
      appNavigation[1],
    );

    return validatePlan([
      {
        action_name: 'open_application',
        target_element: application,
        parameters: {
          application,
        },
      },
      {
        action_name: 'navigate_browser',
        target_element: application,
        parameters: {
          application,
          url: urlValue(appNavigation[2]),
        },
      },
    ]);
  }

  if (openOnly) {
    const application = normalizeApplicationName(
      openOnly[1],
    );

    return validatePlan([
      {
        action_name: 'open_application',
        target_element: application,
        parameters: {
          application,
        },
      },
    ]);
  }

  throw new WorkflowPlanError(
    'UNSUPPORTED_REQUEST',
    'I understand the request, but this task is not currently supported by the available desktop actions.',
  );
}

export function parsePlannerResponse(
  raw: string,
): PlannedStep[] {
  const jsonText =
    raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ||
    raw;

  try {
    const parsed = JSON.parse(jsonText.trim());

    return validatePlan(
      Array.isArray(parsed) ? parsed : parsed.steps,
    );
  } catch (error) {
    if (error instanceof WorkflowPlanError) {
      throw error;
    }

    throw new WorkflowPlanError(
      'MALFORMED_PLAN',
      'The AI planner returned malformed structured data.',
    );
  }
}
/**
 * AutoTask AI - Action Registry & Action Metadata with Security Classification
 * 
 * Central registry auditing every executable action with:
 * - Unique identifier
 * - Category & description
 * - Parameter schemas & validation
 * - Security policy & risk classification
 * - Confirmation requirement
 * - Verification requirements
 */

import { ActionRiskLevel } from './security/types';

export interface ActionParameterFieldSchema {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  required: boolean;
  description?: string;
  allowedValues?: any[];
}

export interface ActionVerificationRequirements {
  defaultVerificationType: string;
  expectedResultTemplate?: string;
}

export interface ActionPostcondition {
  type: string;
  expectedValue?: string;
  parameters?: Record<string, any>;
}

export type ActionImplementationStatus = 'IMPLEMENTED' | 'IMPLEMENTED_WITH_LIMITATIONS' | 'NOT_IMPLEMENTED' | 'UNSUPPORTED_PLATFORM' | 'DISABLED';

export interface ActionCapabilityMetadata {
  implementationStatus: ActionImplementationStatus;
  supportedPlatforms: Array<'win32' | 'simulation' | 'all'>;
  verificationSupported: boolean;
  autonomousExecutionSafe: boolean;
  approvalRequired: boolean;
  plannerAvailable: boolean;
  limitation?: string;
  alternative?: string;
}

export interface ActionSecurityPolicyMetadata {
  isDestructive: boolean;
  isNetworkBound: boolean;
  requiresElevation: boolean;
  allowedApplications?: string[];
  requiresFilesystemSandbox?: boolean;
}

export interface ActionDefinition {
  name: string;
  category: 'system' | 'browser' | 'office' | 'file' | 'ai' | 'network';
  description: string;
  isRetryableByDefault: boolean;
  defaultTimeoutSec: number;
  riskLevel: ActionRiskLevel;
  requiresConfirmation: boolean;
  parameterSchema: Record<string, ActionParameterFieldSchema>;
  verificationRequirements: ActionVerificationRequirements;
  securityPolicy: ActionSecurityPolicyMetadata;
  capability?: ActionCapabilityMetadata;
}

export interface ParameterValidationResult {
  valid: boolean;
  errors: string[];
}

export class ActionRegistry {
  private static actions: Map<string, ActionDefinition> = new Map();

  private static readonly CAPABILITY_OVERRIDES: Record<string, Partial<ActionCapabilityMetadata>> = {
    open_application: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', limitation: 'Requires trusted Windows application metadata and a visible window.', alternative: 'Use simulation mode for non-Windows testing.' },
    launch_application: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', limitation: 'Alias of open_application; requires trusted Windows application metadata.', alternative: 'Use open_application.' },
    focus_window: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    navigate_browser: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', limitation: 'Supports validated HTTP(S) navigation through a resolved browser.', alternative: 'Use a browser-specific workflow with a visible title/address-bar postcondition.' },
    click_button: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', limitation: 'Semantic UIA is primary; coordinate fallback requires explicit approval.', alternative: 'Use click_element with stable UIA properties.' },
    click_element: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', limitation: 'Semantic UIA is primary; coordinate fallback requires explicit approval.', alternative: 'Use AutomationId, name, control type, or class name.' },
    fill_input: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', limitation: 'Requires a writable UIA ValuePattern target.', alternative: 'Use type_text with a semantic editable target.' },
    type_text: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    focus_element: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    read_ui_state: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    select_element: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    press_key: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', supportedPlatforms: ['win32'], limitation: 'Uses bounded SendKeys only after semantic focus.' },
    scroll: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', supportedPlatforms: ['win32'], limitation: 'Requires UIA ScrollPattern.' },
    wait_for_element: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    wait_for_window: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    close_application: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    close_window: { implementationStatus: 'IMPLEMENTED', supportedPlatforms: ['win32'] },
    save_document: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', supportedPlatforms: ['win32'], limitation: 'Sends Ctrl+S to the focused window.' },
    read_receipt_directory: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', supportedPlatforms: ['win32'], limitation: 'Reads only paths permitted by filesystem policy.' },
    delete_file: { implementationStatus: 'IMPLEMENTED_WITH_LIMITATIONS', supportedPlatforms: ['win32'], autonomousExecutionSafe: false, approvalRequired: true, limitation: 'Destructive filesystem action requires confirmation and sandbox approval.' },
    download_file: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use a validated browser workflow.' },
    file_upload: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use a browser UI workflow with semantic controls.' },
    read_cell: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use a spreadsheet UI workflow.' },
    edit_cell: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use a spreadsheet UI workflow.' },
    append_spreadsheet_row: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use a spreadsheet UI workflow.' },
    scan_inbox_attachments: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use Outlook UI automation.' },
    extract_table_data: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use semantic document UI automation.' },
    categorize_items_gemini: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'No native classification adapter is configured.' },
    post_slack_webhook: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use an explicitly configured network adapter.' },
    submit_and_verify: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Use click_element and a separate postcondition.' },
    execute_batch_action: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false, alternative: 'Execute registered steps through ExecutionPipeline.' },
    capture_active_page_profiles: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false },
    sanitize_and_store: { implementationStatus: 'NOT_IMPLEMENTED', plannerAvailable: false, verificationSupported: false },
  };

  static {
    // 1. open_application
    ActionRegistry.register({
      name: 'open_application',
      category: 'system',
      description: 'Launch or focus an approved desktop application',
      isRetryableByDefault: true,
      defaultTimeoutSec: 15,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        application: { name: 'application', type: 'string', required: false, description: 'Application executable or name' },
        args: { name: 'args', type: 'array', required: false, description: 'Safe command arguments list' },
        working_directory: { name: 'working_directory', type: 'string', required: false, description: 'Working directory path' },
      },
      verificationRequirements: {
        defaultVerificationType: 'window_present',
        expectedResultTemplate: 'Process launched and window handle acquired',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });
    ActionRegistry.register({ ...ActionRegistry.get('open_application')!, name: 'launch_application' });

    // 2. focus_window
    ActionRegistry.register({
      name: 'focus_window',
      category: 'system',
      description: 'Bring matching desktop window to foreground',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        window_title: { name: 'window_title', type: 'string', required: false, description: 'Title substring of target window' },
        process_name: { name: 'process_name', type: 'string', required: false, description: 'Process name of target window' },
        hwnd: { name: 'hwnd', type: 'number', required: false, description: 'Native Win32 window handle' },
      },
      verificationRequirements: {
        defaultVerificationType: 'window_focused',
        expectedResultTemplate: 'Window restored and set as active foreground',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    ActionRegistry.register({
      name: 'navigate_browser',
      category: 'browser',
      description: 'Open a validated URL in an approved browser application',
      isRetryableByDefault: true,
      defaultTimeoutSec: 20,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        application: { name: 'application', type: 'string', required: true },
        url: { name: 'url', type: 'string', required: true },
      },
      verificationRequirements: {
        defaultVerificationType: 'window_present',
        expectedResultTemplate: 'Browser opened the requested URL',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: true,
        requiresElevation: false,
      },
    });

    // 3. click_button / click_element
    ActionRegistry.register({
      name: 'click_button',
      category: 'browser',
      description: 'Click a UI element via UIAutomation or coordinates',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        target_name: { name: 'target_name', type: 'string', required: false, description: 'Accessible name of element' },
        automation_id: { name: 'automation_id', type: 'string', required: false, description: 'UI Automation ID' },
        control_type: { name: 'control_type', type: 'string', required: false, description: 'UIA ControlType (e.g. Button)' },
        class_name: { name: 'class_name', type: 'string', required: false, description: 'Stable UIA class name' },
        process_id: { name: 'process_id', type: 'number', required: false, description: 'Owning process ID' },
        process_name: { name: 'process_name', type: 'string', required: false, description: 'Owning process name' },
        allow_coordinate_fallback: { name: 'allow_coordinate_fallback', type: 'boolean', required: false, description: 'Explicitly approve coordinate fallback' },
        x: { name: 'x', type: 'number', required: false, description: 'Fallback X coordinate' },
        y: { name: 'y', type: 'number', required: false, description: 'Fallback Y coordinate' },
      },
      verificationRequirements: {
        defaultVerificationType: 'element_invoked',
        expectedResultTemplate: 'Target control invoked or clicked',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    // 4. fill_input
    ActionRegistry.register({
      name: 'fill_input',
      category: 'browser',
      description: 'Enter text into an input field or control',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        text: { name: 'text', type: 'string', required: false, description: 'Text content to type or set' },
        value: { name: 'value', type: 'string', required: false, description: 'Value to type or set' },
        automation_id: { name: 'automation_id', type: 'string', required: false, description: 'UI Automation ID' },
        clear_existing: { name: 'clear_existing', type: 'boolean', required: false, description: 'Clear existing text first' },
      },
      verificationRequirements: {
        defaultVerificationType: 'input_value_equals',
        expectedResultTemplate: 'Text set in target control',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    ActionRegistry.register({
      name: 'type_text',
      category: 'system',
      description: 'Write text into an approved desktop UI control',
      isRetryableByDefault: true,
      defaultTimeoutSec: 15,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        text: { name: 'text', type: 'string', required: true },
        automation_id: { name: 'automation_id', type: 'string', required: false },
        control_name: { name: 'control_name', type: 'string', required: false },
        control_type: { name: 'control_type', type: 'string', required: false },
        class_name: { name: 'class_name', type: 'string', required: false },
        process_name: { name: 'process_name', type: 'string', required: false },
        window_title: { name: 'window_title', type: 'string', required: false },
        clear_existing: { name: 'clear_existing', type: 'boolean', required: false },
      },
      verificationRequirements: {
        defaultVerificationType: 'input_value_equals',
        expectedResultTemplate: 'Requested text is present in the target control',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    ActionRegistry.register({
      name: 'focus_element', category: 'system', description: 'Focus one uniquely identified UI Automation element',
      isRetryableByDefault: true, defaultTimeoutSec: 10, riskLevel: ActionRiskLevel.LOW, requiresConfirmation: false,
      parameterSchema: {
        automation_id: { name: 'automation_id', type: 'string', required: false }, control_name: { name: 'control_name', type: 'string', required: false },
        control_type: { name: 'control_type', type: 'string', required: false }, class_name: { name: 'class_name', type: 'string', required: false },
        process_id: { name: 'process_id', type: 'number', required: false }, process_name: { name: 'process_name', type: 'string', required: false },
        executable: { name: 'executable', type: 'string', required: false }, window_title: { name: 'window_title', type: 'string', required: false },
      },
      verificationRequirements: { defaultVerificationType: 'element_focused', expectedResultTemplate: 'Semantic UI element received focus' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    ActionRegistry.register({
      name: 'select_element', category: 'system', description: 'Select one uniquely identified UI Automation item',
      isRetryableByDefault: true, defaultTimeoutSec: 10, riskLevel: ActionRiskLevel.LOW, requiresConfirmation: false,
      parameterSchema: {
        automation_id: { name: 'automation_id', type: 'string', required: false }, control_name: { name: 'control_name', type: 'string', required: false },
        control_type: { name: 'control_type', type: 'string', required: false }, class_name: { name: 'class_name', type: 'string', required: false },
        process_name: { name: 'process_name', type: 'string', required: false }, window_title: { name: 'window_title', type: 'string', required: false },
      },
      verificationRequirements: { defaultVerificationType: 'element_selected', expectedResultTemplate: 'Semantic UI item was selected' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    ActionRegistry.register({
      name: 'press_key', category: 'system', description: 'Press a bounded key sequence against a focused semantic element',
      isRetryableByDefault: false, defaultTimeoutSec: 10, riskLevel: ActionRiskLevel.LOW, requiresConfirmation: false,
      parameterSchema: {
        key: { name: 'key', type: 'string', required: true }, automation_id: { name: 'automation_id', type: 'string', required: false },
        control_name: { name: 'control_name', type: 'string', required: false }, control_type: { name: 'control_type', type: 'string', required: false },
        process_name: { name: 'process_name', type: 'string', required: false }, window_title: { name: 'window_title', type: 'string', required: false },
      },
      verificationRequirements: { defaultVerificationType: 'schema_validation', expectedResultTemplate: 'Key sequence was sent to the focused element' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    ActionRegistry.register({
      name: 'scroll', category: 'system', description: 'Scroll a semantic UI Automation scrollable element',
      isRetryableByDefault: true, defaultTimeoutSec: 10, riskLevel: ActionRiskLevel.LOW, requiresConfirmation: false,
      parameterSchema: {
        direction: { name: 'direction', type: 'string', required: true }, automation_id: { name: 'automation_id', type: 'string', required: false },
        control_name: { name: 'control_name', type: 'string', required: false }, control_type: { name: 'control_type', type: 'string', required: false },
        process_name: { name: 'process_name', type: 'string', required: false }, window_title: { name: 'window_title', type: 'string', required: false },
      },
      verificationRequirements: { defaultVerificationType: 'schema_validation', expectedResultTemplate: 'Scroll pattern operation completed' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    ActionRegistry.register({
      name: 'wait_for_element', category: 'system', description: 'Wait for one uniquely identified UI Automation element',
      isRetryableByDefault: false, defaultTimeoutSec: 10, riskLevel: ActionRiskLevel.LOW, requiresConfirmation: false,
      parameterSchema: {
        automation_id: { name: 'automation_id', type: 'string', required: false }, control_name: { name: 'control_name', type: 'string', required: false },
        control_type: { name: 'control_type', type: 'string', required: false }, class_name: { name: 'class_name', type: 'string', required: false },
        process_name: { name: 'process_name', type: 'string', required: false }, window_title: { name: 'window_title', type: 'string', required: false },
      },
      verificationRequirements: { defaultVerificationType: 'ui_state_present', expectedResultTemplate: 'Semantic UI element appeared uniquely' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    ActionRegistry.register({
      name: 'wait_for_window', category: 'system', description: 'Wait for a window identified by process, title, class, or handle',
      isRetryableByDefault: false, defaultTimeoutSec: 10, riskLevel: ActionRiskLevel.LOW, requiresConfirmation: false,
      parameterSchema: {
        process_name: { name: 'process_name', type: 'string', required: false }, window_title: { name: 'window_title', type: 'string', required: false },
        hwnd: { name: 'hwnd', type: 'number', required: false },
      },
      verificationRequirements: { defaultVerificationType: 'window_present', expectedResultTemplate: 'Target window appeared' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    // 5. read_ui_state
    ActionRegistry.register({
      name: 'read_ui_state',
      category: 'system',
      description: 'Read properties and value of UI element or active window',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        automation_id: { name: 'automation_id', type: 'string', required: false, description: 'UI Automation ID' },
        control_name: { name: 'control_name', type: 'string', required: false, description: 'Accessible control name' },
        window_title: { name: 'window_title', type: 'string', required: false, description: 'Window title' },
        control_type: { name: 'control_type', type: 'string', required: false, description: 'UIA ControlType' },
        class_name: { name: 'class_name', type: 'string', required: false, description: 'Stable UIA class name' },
        process_id: { name: 'process_id', type: 'number', required: false, description: 'Owning process ID' },
        process_name: { name: 'process_name', type: 'string', required: false, description: 'Owning process name' },
      },
      verificationRequirements: {
        defaultVerificationType: 'ui_state_present',
        expectedResultTemplate: 'UI state extracted successfully',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    // 6. close_application
    ActionRegistry.register({
      name: 'close_application',
      category: 'system',
      description: 'Safely close target desktop window or application',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        process_name: { name: 'process_name', type: 'string', required: false, description: 'Process name' },
        window_title: { name: 'window_title', type: 'string', required: false, description: 'Window title' },
        hwnd: { name: 'hwnd', type: 'number', required: false, description: 'Win32 HWND' },
        force: { name: 'force', type: 'boolean', required: false, description: 'Force kill process' },
      },
      verificationRequirements: {
        defaultVerificationType: 'window_closed',
        expectedResultTemplate: 'Window closed gracefully',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    ActionRegistry.register({
      name: 'close_window', category: 'system', description: 'Safely close a target desktop window',
      isRetryableByDefault: true, defaultTimeoutSec: 10, riskLevel: ActionRiskLevel.LOW, requiresConfirmation: false,
      parameterSchema: {
        process_name: { name: 'process_name', type: 'string', required: false },
        window_title: { name: 'window_title', type: 'string', required: false },
        hwnd: { name: 'hwnd', type: 'number', required: false },
        force: { name: 'force', type: 'boolean', required: false },
      },
      verificationRequirements: { defaultVerificationType: 'window_closed', expectedResultTemplate: 'Window closed gracefully' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    ActionRegistry.register({
      name: 'save_document',
      category: 'office',
      description: 'Save the focused document in an approved desktop application',
      isRetryableByDefault: false,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        process_name: { name: 'process_name', type: 'string', required: true },
      },
      verificationRequirements: { defaultVerificationType: 'window_present', expectedResultTemplate: 'Document save command completed' },
      securityPolicy: { isDestructive: false, isNetworkBound: false, requiresElevation: false },
    });

    // 7. edit_cell
    ActionRegistry.register({
      name: 'edit_cell',
      category: 'office',
      description: 'Write value or formula to a spreadsheet cell',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.MEDIUM,
      requiresConfirmation: false,
      parameterSchema: {
        cell: { name: 'cell', type: 'string', required: false, description: 'Cell reference (e.g. A1, B12)' },
        value: { name: 'value', type: 'string', required: false, description: 'Cell value or formula' },
        file_path: { name: 'file_path', type: 'string', required: false, description: 'Spreadsheet path' },
      },
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
        expectedResultTemplate: 'Cell updated with new value',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 8. read_cell
    ActionRegistry.register({
      name: 'read_cell',
      category: 'office',
      description: 'Read value or formula from a spreadsheet cell',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        cell: { name: 'cell', type: 'string', required: false, description: 'Cell reference (e.g. A1)' },
        file_path: { name: 'file_path', type: 'string', required: false, description: 'Spreadsheet path' },
      },
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
        expectedResultTemplate: 'Cell value retrieved',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 9. append_spreadsheet_row
    ActionRegistry.register({
      name: 'append_spreadsheet_row',
      category: 'office',
      description: 'Append row of records into spreadsheet sheet',
      isRetryableByDefault: false, // Non-idempotent
      defaultTimeoutSec: 15,
      riskLevel: ActionRiskLevel.MEDIUM,
      requiresConfirmation: false,
      parameterSchema: {
        row_data: { name: 'row_data', type: 'object', required: false, description: 'Row cells data' },
        file_path: { name: 'file_path', type: 'string', required: false, description: 'Spreadsheet path' },
      },
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
        expectedResultTemplate: 'Row appended to spreadsheet',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 10. download_file
    ActionRegistry.register({
      name: 'download_file',
      category: 'file',
      description: 'Download file to local destination',
      isRetryableByDefault: true,
      defaultTimeoutSec: 30,
      riskLevel: ActionRiskLevel.MEDIUM,
      requiresConfirmation: false,
      parameterSchema: {
        destination: { name: 'destination', type: 'string', required: false, description: 'Target destination path' },
        url: { name: 'url', type: 'string', required: false, description: 'Source URL' },
      },
      verificationRequirements: {
        defaultVerificationType: 'file_exists',
        expectedResultTemplate: 'File saved with size > 0',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: true,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 11. file_upload
    ActionRegistry.register({
      name: 'file_upload',
      category: 'file',
      description: 'Upload file to web portal or storage',
      isRetryableByDefault: true,
      defaultTimeoutSec: 30,
      riskLevel: ActionRiskLevel.MEDIUM,
      requiresConfirmation: false,
      parameterSchema: {
        path: { name: 'path', type: 'string', required: false, description: 'Path to source file' },
        destination_url: { name: 'destination_url', type: 'string', required: false, description: 'Upload URL' },
      },
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
        expectedResultTemplate: 'Upload confirmation code returned',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: true,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 12. scan_inbox_attachments
    ActionRegistry.register({
      name: 'scan_inbox_attachments',
      category: 'office',
      description: 'Scan Outlook inbox attachments matching pattern',
      isRetryableByDefault: true,
      defaultTimeoutSec: 20,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        pattern: { name: 'pattern', type: 'string', required: false, description: 'Attachment filename glob' },
        destination: { name: 'destination', type: 'string', required: false, description: 'Download folder path' },
      },
      verificationRequirements: {
        defaultVerificationType: 'item_count_gt_zero',
        expectedResultTemplate: 'Attachments found and listed',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 13. extract_table_data
    ActionRegistry.register({
      name: 'extract_table_data',
      category: 'ai',
      description: 'Extract structured table records from document',
      isRetryableByDefault: true,
      defaultTimeoutSec: 45,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        file_path: { name: 'file_path', type: 'string', required: false, description: 'Source file path' },
        format: { name: 'format', type: 'string', required: false, description: 'Table schema format' },
      },
      verificationRequirements: {
        defaultVerificationType: 'item_count_gt_zero',
        expectedResultTemplate: 'Table records extracted (> 0 items)',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 14. post_slack_webhook
    ActionRegistry.register({
      name: 'post_slack_webhook',
      category: 'network',
      description: 'Post structured message to Slack channel',
      isRetryableByDefault: false, // Non-idempotent
      defaultTimeoutSec: 15,
      riskLevel: ActionRiskLevel.HIGH,
      requiresConfirmation: false,
      parameterSchema: {
        channel: { name: 'channel', type: 'string', required: false, description: 'Slack channel' },
        message: { name: 'message', type: 'string', required: false, description: 'Message markdown' },
        webhook_url: { name: 'webhook_url', type: 'string', required: false, description: 'Slack webhook endpoint' },
      },
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
        expectedResultTemplate: 'Message delivered to webhook',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: true,
        requiresElevation: false,
      },
    });

    // 15. delete_file
    ActionRegistry.register({
      name: 'delete_file',
      category: 'file',
      description: 'Permanently remove file from filesystem sandbox',
      isRetryableByDefault: false, // Destructive
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.HIGH,
      requiresConfirmation: true,
      parameterSchema: {
        file_path: { name: 'file_path', type: 'string', required: false, description: 'Target file path' },
      },
      verificationRequirements: {
        defaultVerificationType: 'file_deleted',
        expectedResultTemplate: 'File successfully unlinked',
      },
      securityPolicy: {
        isDestructive: true,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 16. execute_batch_action
    ActionRegistry.register({
      name: 'execute_batch_action',
      category: 'system',
      description: 'Execute batch UI task sequences',
      isRetryableByDefault: true,
      defaultTimeoutSec: 25,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        batch_id: { name: 'batch_id', type: 'string', required: false, description: 'Batch sequence ID' },
      },
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    // 17. read_receipt_directory
    ActionRegistry.register({
      name: 'read_receipt_directory',
      category: 'file',
      description: 'List receipt files in target directory',
      isRetryableByDefault: true,
      defaultTimeoutSec: 10,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        directory: { name: 'directory', type: 'string', required: false, description: 'Directory to inspect' },
      },
      verificationRequirements: {
        defaultVerificationType: 'directory_listing',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
        requiresFilesystemSandbox: true,
      },
    });

    // 18. categorize_items_gemini
    ActionRegistry.register({
      name: 'categorize_items_gemini',
      category: 'ai',
      description: 'Categorize scanned receipt items via AI classification',
      isRetryableByDefault: true,
      defaultTimeoutSec: 30,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {
        items: { name: 'items', type: 'array', required: false, description: 'Items array to classify' },
      },
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    // 19. submit_and_verify
    ActionRegistry.register({
      name: 'submit_and_verify',
      category: 'browser',
      description: 'Submit form and verify batch toast notification',
      isRetryableByDefault: false,
      defaultTimeoutSec: 20,
      riskLevel: ActionRiskLevel.MEDIUM,
      requiresConfirmation: false,
      parameterSchema: {
        form_id: { name: 'form_id', type: 'string', required: false, description: 'Form identifier' },
      },
      verificationRequirements: {
        defaultVerificationType: 'toast_notification',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    // 20. capture_active_page_profiles
    ActionRegistry.register({
      name: 'capture_active_page_profiles',
      category: 'browser',
      description: 'Capture active browser profiles list',
      isRetryableByDefault: true,
      defaultTimeoutSec: 25,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {},
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });

    // 21. sanitize_and_store
    ActionRegistry.register({
      name: 'sanitize_and_store',
      category: 'office',
      description: 'Sanitize records and persist to internal storage',
      isRetryableByDefault: true,
      defaultTimeoutSec: 15,
      riskLevel: ActionRiskLevel.LOW,
      requiresConfirmation: false,
      parameterSchema: {},
      verificationRequirements: {
        defaultVerificationType: 'schema_validation',
      },
      securityPolicy: {
        isDestructive: false,
        isNetworkBound: false,
        requiresElevation: false,
      },
    });
  }

  public static register(def: ActionDefinition): void {
    const override = ActionRegistry.CAPABILITY_OVERRIDES[def.name] || {};
    const capability: ActionCapabilityMetadata = {
      implementationStatus: 'NOT_IMPLEMENTED',
      supportedPlatforms: ['win32'],
      verificationSupported: true,
      autonomousExecutionSafe: !(def.securityPolicy?.isDestructive || def.requiresConfirmation),
      approvalRequired: def.requiresConfirmation || Boolean(def.securityPolicy?.isDestructive),
      plannerAvailable: false,
      ...override,
    };
    capability.plannerAvailable = override.plannerAvailable ?? (capability.implementationStatus !== 'NOT_IMPLEMENTED' && capability.implementationStatus !== 'DISABLED');
    ActionRegistry.actions.set(def.name, {
      ...def,
      riskLevel: def.riskLevel || ActionRiskLevel.LOW,
      requiresConfirmation: def.requiresConfirmation ?? false,
      parameterSchema: def.parameterSchema || {},
      verificationRequirements: def.verificationRequirements || { defaultVerificationType: 'schema_validation' },
      securityPolicy: def.securityPolicy || { isDestructive: false, isNetworkBound: false, requiresElevation: false },
      capability,
    });
  }

  public static get(name: string): ActionDefinition | undefined {
    return ActionRegistry.actions.get(name);
  }

  public static has(name: string): boolean {
    return ActionRegistry.actions.has(name);
  }

  public static listActionNames(): string[] {
    return Array.from(ActionRegistry.actions.keys());
  }

  public static getCapability(actionName: string): ActionCapabilityMetadata | undefined {
    return ActionRegistry.get(actionName)?.capability;
  }

  public static listCapabilities(): ActionDefinition[] {
    return Array.from(ActionRegistry.actions.values());
  }

  public static isPlannerAvailable(actionName: string): boolean {
    return ActionRegistry.getCapability(actionName)?.plannerAvailable === true;
  }

  public static getAvailability(actionName: string, platform: NodeJS.Platform = process.platform): {
    available: boolean;
    status: ActionImplementationStatus | 'UNKNOWN_ACTION';
    reason: string;
    alternative?: string;
  } {
    const definition = ActionRegistry.get(actionName);
    if (!definition) return { available: false, status: 'UNKNOWN_ACTION', reason: `Action '${actionName}' is not registered.` };
    const capability = definition.capability;
    if (!capability) return { available: false, status: 'DISABLED', reason: `Action '${actionName}' has no capability metadata.` };
    if (capability.implementationStatus === 'NOT_IMPLEMENTED' || capability.implementationStatus === 'DISABLED') {
      return { available: false, status: capability.implementationStatus, reason: capability.limitation || `Action '${actionName}' has no genuine implementation.`, alternative: capability.alternative };
    }
    if (!capability.supportedPlatforms.includes('all') && !capability.supportedPlatforms.includes(platform as 'win32' | 'simulation')) {
      return { available: false, status: 'UNSUPPORTED_PLATFORM', reason: `Action '${actionName}' is not supported on platform '${platform}'.`, alternative: capability.alternative };
    }
    return { available: true, status: capability.implementationStatus, reason: capability.limitation || 'Action implementation is available.' };
  }

  public static isActionRetryable(actionName: string): boolean {
    const def = ActionRegistry.get(actionName);
    if (!def) return false;
    return def.isRetryableByDefault;
  }

  public static getDefaultTimeout(actionName: string): number {
    const def = ActionRegistry.get(actionName);
    return def ? def.defaultTimeoutSec : 15;
  }

  public static getDefaultVerificationType(actionName: string): string | undefined {
    const def = ActionRegistry.get(actionName);
    return def?.verificationRequirements?.defaultVerificationType;
  }

  /**
   * Validates parameters against the registered action's parameter schema
   */
  public static validateParameters(actionName: string, parameters: Record<string, any>): ParameterValidationResult {
    const def = ActionRegistry.get(actionName);
    if (!def) {
      return {
        valid: false,
        errors: [`Action '${actionName}' is not registered in ActionRegistry.`],
      };
    }

    const errors: string[] = [];

    for (const [fieldName, schema] of Object.entries(def.parameterSchema)) {
      const val = parameters?.[fieldName];

      if (schema.required && (val === undefined || val === null || val === '')) {
        errors.push(`Missing required parameter '${fieldName}' for action '${actionName}'.`);
        continue;
      }

      if (val !== undefined && val !== null) {
        if (schema.type === 'string' && typeof val !== 'string') {
          errors.push(`Parameter '${fieldName}' expected type string, received ${typeof val}.`);
        } else if (schema.type === 'number' && typeof val !== 'number') {
          errors.push(`Parameter '${fieldName}' expected type number, received ${typeof val}.`);
        } else if (schema.type === 'boolean' && typeof val !== 'boolean') {
          errors.push(`Parameter '${fieldName}' expected type boolean, received ${typeof val}.`);
        } else if (schema.type === 'array' && !Array.isArray(val)) {
          errors.push(`Parameter '${fieldName}' expected type array, received ${typeof val}.`);
        } else if (schema.type === 'object' && (typeof val !== 'object' || Array.isArray(val))) {
          errors.push(`Parameter '${fieldName}' expected type object, received ${typeof val}.`);
        }

        if (schema.allowedValues && !schema.allowedValues.includes(val)) {
          errors.push(`Parameter '${fieldName}' value '${val}' is not in allowed list [${schema.allowedValues.join(', ')}].`);
        }
      }
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }
}

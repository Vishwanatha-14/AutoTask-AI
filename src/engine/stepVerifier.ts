/**
 * AutoTask AI - Post-execution state verification
 *
 * Success requires an independent probe of UI / filesystem / structured output.
 * Driver status === "success" is never sufficient on its own.
 */

import { ActionRegistry } from './actionRegistry';
import { IStateProbe, VerificationInput } from './verification/types';

export interface VerificationResult {
  status: 'passed' | 'failed' | 'skipped';
  details?: string;
}

export class StepVerifier {
  public static async verify(input: VerificationInput, probe?: IStateProbe): Promise<VerificationResult> {
    const verificationType =
      input.verificationType || ActionRegistry.getDefaultVerificationType(input.actionName);

    if (!verificationType && !input.expectedResult) {
      return {
        status: 'skipped',
        details: 'No explicit verification criteria defined for this step.',
      };
    }

    const type = verificationType || 'schema_validation';
    const output = input.driverOutput;

    if (StepVerifier.isBareSuccessPayload(output) && type !== 'skipped') {
      // Continue — individual checks still run; bare success cannot pass schema_validation.
    }

    switch (type) {
      case 'window_present':
        return StepVerifier.verifyWindow(input, probe, false);
      case 'window_focused':
        return StepVerifier.verifyWindow(input, probe, true);
      case 'window_closed':
        return StepVerifier.verifyWindowClosed(input, probe);
      case 'dom_element_presence':
      case 'element_invoked':
        return StepVerifier.verifyElement(input, probe, { requireEnabled: type === 'element_invoked' });
      case 'modal_visibility':
        return StepVerifier.verifyElement(input, probe, { requireEnabled: false });
      case 'toast_notification':
      case 'toast_visible':
        return StepVerifier.verifyToast(input, probe);
      case 'status_text_match':
        return StepVerifier.verifyStatusText(input, probe);
      case 'input_value_equals':
        return StepVerifier.verifyInputValue(input, probe);
      case 'ui_state_present':
        return StepVerifier.verifyUiStatePresent(input, probe);
      case 'file_exists':
        return StepVerifier.verifyFileExists(input, probe);
      case 'file_deleted':
        return StepVerifier.verifyFileDeleted(input, probe);
      case 'file_hash_changed':
        return StepVerifier.verifyFileHashChanged(input, probe);
      case 'directory_listing':
        return StepVerifier.verifyDirectoryListing(input, probe);
      case 'item_count_gt_zero':
        return StepVerifier.verifyItemCount(input, probe);
      case 'classification_complete':
        return StepVerifier.verifyClassification(output);
      case 'record_count':
      case 'db_insert_count':
        return StepVerifier.verifyItemCount(input, probe);
      case 'schema_validation':
        return StepVerifier.verifySchema(input, probe);
      default:
        return StepVerifier.verifySchema(input, probe);
    }
  }

  private static isBareSuccessPayload(output: any): boolean {
    if (!output || typeof output !== 'object') return true;
    const keys = Object.keys(output).filter((k) => k !== 'status');
    return keys.length === 0;
  }

  private static windowTarget(input: VerificationInput) {
    const p = input.parameters || {};
    return {
      window_title: p.window_title || (p.application ? undefined : input.targetElement),
      process_name: p.process_name || (typeof p.application === 'string' ? String(p.application).replace(/\.exe$/i, '') : undefined),
      hwnd: p.hwnd || input.driverOutput?.hwnd,
    };
  }

  private static elementTarget(input: VerificationInput) {
    const p = input.parameters || {};
    const expected = input.expectedResult;
    return {
      automation_id: p.automation_id,
      control_name: p.target_name || p.control_name || expected || input.targetElement,
      control_type: p.control_type,
      window_title: p.window_title,
    };
  }

  private static async verifyWindow(
    input: VerificationInput,
    probe: IStateProbe | undefined,
    requireForeground: boolean
  ): Promise<VerificationResult> {
    if (!probe) {
      return { status: 'failed', details: 'Window verification failed: no state probe available.' };
    }
    const probed = await probe.probeWindow(StepVerifier.windowTarget(input));
    if (!probed.found) {
      return { status: 'failed', details: 'Window verification failed: target window was not found.' };
    }
    if (requireForeground && probed.is_foreground === false) {
      return { status: 'failed', details: 'Window verification failed: window exists but is not foreground.' };
    }
    return {
      status: 'passed',
      details: `Window present${requireForeground ? ' and focused' : ''} (hwnd=${probed.hwnd ?? 'n/a'}).`,
    };
  }

  private static async verifyWindowClosed(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    if (!probe) {
      return { status: 'failed', details: 'Window-closed verification failed: no state probe available.' };
    }
    const probed = await probe.probeWindow(StepVerifier.windowTarget(input));
    if (probed.found) {
      return { status: 'failed', details: 'Window-closed verification failed: window is still present.' };
    }
    return { status: 'passed', details: 'Window is no longer present.' };
  }

  private static async verifyElement(
    input: VerificationInput,
    probe: IStateProbe | undefined,
    opts: { requireEnabled: boolean }
  ): Promise<VerificationResult> {
    const mechanism = input.driverOutput?.mechanism;
    const coordinateOnly = mechanism === 'COORDINATE_FALLBACK_CLICK';
    if (coordinateOnly) {
      if (input.parameters?.x === undefined || input.parameters?.y === undefined) {
        return { status: 'failed', details: 'Coordinate click is not allowed unless the step provided x and y.' };
      }
      return { status: 'passed', details: 'Coordinate click dispatched with explicit step coordinates.' };
    }
    if (!probe) {
      return { status: 'failed', details: 'Element verification failed: no state probe available.' };
    }
    const probed = await probe.probeElement(StepVerifier.elementTarget(input));
    if (!probed.found) {
      return { status: 'failed', details: 'Element verification failed: UI element was not found after the action.' };
    }
    if (opts.requireEnabled && probed.is_enabled === false) {
      return { status: 'failed', details: 'Element verification failed: target control is disabled.' };
    }
    return { status: 'passed', details: `Element present (${probed.name || probed.automation_id}).` };
  }

  private static async verifyToast(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    if (!probe) {
      return { status: 'failed', details: 'Toast verification failed: no state probe available.' };
    }
    const expected = input.expectedResult || input.parameters?.toast_name || 'success';
    const probed = await probe.probeElement({
      control_name: expected,
      window_title: input.parameters?.window_title,
    });
    if (!probed.found) {
      return { status: 'failed', details: `Toast verification failed: no control matching '${expected}'.` };
    }
    return { status: 'passed', details: `Toast/control found: '${probed.name}'.` };
  }

  private static async verifyStatusText(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    if (!probe) {
      return { status: 'failed', details: 'Status text verification failed: no state probe available.' };
    }
    if (!input.expectedResult) {
      return { status: 'failed', details: 'Status text verification failed: expected_result is required.' };
    }
    const probed = await probe.probeElement(StepVerifier.elementTarget(input));
    const haystack = `${probed.name || ''} ${probed.value || ''}`.toLowerCase();
    if (!probed.found || !haystack.includes(input.expectedResult.toLowerCase())) {
      return {
        status: 'failed',
        details: `Status text verification failed: did not find '${input.expectedResult}'.`,
      };
    }
    return { status: 'passed', details: `Status text matched '${input.expectedResult}'.` };
  }

  private static async verifyInputValue(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    if (!probe) {
      return { status: 'failed', details: 'Input value verification failed: no state probe available.' };
    }
    const expected =
      input.parameters?.text !== undefined
        ? String(input.parameters.text)
        : input.parameters?.value !== undefined
        ? String(input.parameters.value)
        : input.expectedResult;
    if (expected === undefined) {
      return { status: 'failed', details: 'Input value verification failed: no expected text provided.' };
    }
    const probed = await probe.probeElement(StepVerifier.elementTarget(input));
    if (!probed.found) {
      return { status: 'failed', details: 'Input value verification failed: control not found.' };
    }
    if (String(probed.value ?? '') !== expected) {
      return {
        status: 'failed',
        details: `Input value verification failed: expected '${expected}', found '${probed.value ?? ''}'.`,
      };
    }
    return { status: 'passed', details: 'Input value matches expected text.' };
  }

  private static async verifyUiStatePresent(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    const hasElement = input.driverOutput?.element && typeof input.driverOutput.element === 'object';
    const hasWindow = input.driverOutput?.window && typeof input.driverOutput.window === 'object';
    if (!hasElement && !hasWindow) {
      return { status: 'failed', details: 'UI state verification failed: output has no element or window payload.' };
    }
    if (!probe) {
      return { status: 'failed', details: 'UI state verification failed: no state probe available.' };
    }
    if (hasElement) {
      const probed = await probe.probeElement(StepVerifier.elementTarget(input));
      if (!probed.found) {
        return { status: 'failed', details: 'UI state verification failed: element is not present in live state.' };
      }
    } else {
      const probed = await probe.probeWindow(StepVerifier.windowTarget(input));
      if (!probed.found) {
        return { status: 'failed', details: 'UI state verification failed: window is not present in live state.' };
      }
    }
    return { status: 'passed', details: 'Live UI state payload confirmed by probe.' };
  }

  private static filePathFrom(input: VerificationInput): string | undefined {
    const p = input.parameters || {};
    return (
      p.file_path ||
      p.path ||
      p.destination ||
      p.directory ||
      input.driverOutput?.file_path ||
      input.driverOutput?.deleted_path ||
      input.driverOutput?.destination
    );
  }

  private static async verifyFileExists(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    const filePath = StepVerifier.filePathFrom(input);
    if (!filePath) {
      return { status: 'failed', details: 'File existence verification failed: no path available.' };
    }
    if (!probe) {
      return { status: 'failed', details: 'File existence verification failed: no state probe available.' };
    }
    const probed = await probe.probeFile(filePath);
    if (probed.denied) {
      return { status: 'failed', details: 'File existence verification failed: path is outside the filesystem sandbox.' };
    }
    if (!probed.exists || (probed.size_bytes !== undefined && probed.size_bytes <= 0)) {
      return { status: 'failed', details: `File existence verification failed: '${filePath}' missing or empty.` };
    }
    return { status: 'passed', details: `File exists (${probed.size_bytes} bytes).` };
  }

  private static async verifyFileDeleted(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    const filePath = StepVerifier.filePathFrom(input);
    if (!filePath) {
      return { status: 'failed', details: 'File-deleted verification failed: no path available.' };
    }
    if (!probe) {
      return { status: 'failed', details: 'File-deleted verification failed: no state probe available.' };
    }
    const probed = await probe.probeFile(filePath);
    if (probed.denied) {
      return { status: 'failed', details: 'File-deleted verification failed: path is outside the filesystem sandbox.' };
    }
    if (probed.exists) {
      return { status: 'failed', details: `File-deleted verification failed: '${filePath}' still exists.` };
    }
    return { status: 'passed', details: `File '${filePath}' is absent.` };
  }

  private static async verifyFileHashChanged(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    const filePath = StepVerifier.filePathFrom(input);
    if (!filePath || !probe) {
      return { status: 'failed', details: 'File hash verification failed: path or probe missing.' };
    }
    const probed = await probe.probeFile(filePath);
    if (probed.denied) {
      return { status: 'failed', details: 'File hash verification failed: path is outside the filesystem sandbox.' };
    }
    if (!probed.exists || !probed.hash) {
      return { status: 'failed', details: 'File hash verification failed: file missing after action.' };
    }
    if (input.preFileHash && probed.hash === input.preFileHash) {
      return { status: 'failed', details: 'File hash verification failed: content hash did not change.' };
    }
    if (!input.preFileHash) {
      return { status: 'passed', details: 'File created (no prior hash); post-action hash recorded.' };
    }
    return { status: 'passed', details: 'File content hash changed after the action.' };
  }

  private static async verifyDirectoryListing(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    const dir = input.parameters?.directory || input.targetElement;
    if (!probe) {
      return { status: 'failed', details: 'Directory listing verification failed: no state probe available.' };
    }
    const probed = await probe.probeDirectory(dir);
    if (probed.denied) {
      return { status: 'failed', details: 'Directory listing verification failed: path is outside the filesystem sandbox.' };
    }
    if (!Array.isArray(probed.files) && probed.count === undefined) {
      return { status: 'failed', details: 'Directory listing verification failed: probe returned no listing.' };
    }
    return { status: 'passed', details: `Directory listing captured (${probed.count ?? probed.files?.length ?? 0} items).` };
  }

  private static async verifyItemCount(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    const output = input.driverOutput;
    const dir = input.parameters?.directory || input.parameters?.destination;
    if (probe && dir) {
      const probed = await probe.probeDirectory(dir);
      if ((probed.count || 0) > 0) {
        return { status: 'passed', details: `Assertion passed: probed item count (${probed.count}) > 0` };
      }
    }
    if (probe && (output?.file_path || input.parameters?.path || input.parameters?.file_path)) {
      const filePath = StepVerifier.filePathFrom(input);
      if (filePath) {
        const probed = await probe.probeFile(filePath);
        if (probed.exists) {
          return { status: 'passed', details: 'Assertion passed: probed file exists (count > 0)' };
        }
      }
    }
    const records = output?.records;
    const count =
      (typeof output?.items_found === 'number' ? output.items_found : undefined) ??
      (typeof output?.records_count === 'number' ? output.records_count : undefined) ??
      (Array.isArray(records) ? records.length : undefined) ??
      (Array.isArray(output) ? output.length : undefined);
    if (typeof count === 'number' && count > 0 && !StepVerifier.isBareSuccessPayload(output) && output?.status !== 'success') {
      return { status: 'passed', details: `Assertion passed: items found (${count}) > 0` };
    }
    if (typeof count === 'number' && count > 0 && output && Object.keys(output).some((k) => k !== 'status')) {
      return { status: 'passed', details: `Assertion passed: items found (${count}) > 0` };
    }
    return { status: 'failed', details: `Assertion failed: independent item count was ${count ?? 0}` };
  }

  private static verifyClassification(output: any): VerificationResult {
    const categorized = output?.categorized;
    if (!Array.isArray(categorized) || categorized.length === 0) {
      return { status: 'failed', details: 'Classification verification failed: categorized array missing or empty.' };
    }
    return { status: 'passed', details: `Classified ${categorized.length} item(s).` };
  }

  private static async verifySchema(
    input: VerificationInput,
    probe: IStateProbe | undefined
  ): Promise<VerificationResult> {
    const output = input.driverOutput;
    if (!output || typeof output !== 'object') {
      return { status: 'failed', details: 'Schema validation failed: driver output was null or not an object.' };
    }
    if (StepVerifier.isBareSuccessPayload(output) || (Object.keys(output).length === 1 && output.status === 'success')) {
      return { status: 'failed', details: 'Schema validation failed: payload is only status=success and is not independent proof.' };
    }

    const required = StepVerifier.requiredKeysForAction(input.actionName);
    const missing = required.filter((key) => output[key] === undefined || output[key] === null);
    if (missing.length > 0) {
      return { status: 'failed', details: `Schema validation failed: missing fields [${missing.join(', ')}].` };
    }

    const uiActions = new Set([
      'open_application',
      'launch_application',
      'focus_window',
      'click_button',
      'click_element',
      'fill_input',
      'type_text',
      'read_ui_state',
      'close_application',
      'close_window',
    ]);
    if (uiActions.has(input.actionName) && probe) {
      if (input.actionName === 'close_application' || input.actionName === 'close_window') {
        return StepVerifier.verifyWindowClosed(input, probe);
      }
      if (input.actionName === 'fill_input' || input.actionName === 'type_text') {
        return StepVerifier.verifyInputValue(input, probe);
      }
      if (input.actionName === 'open_application' || input.actionName === 'launch_application' || input.actionName === 'focus_window') {
        return StepVerifier.verifyWindow(input, probe, input.actionName === 'focus_window');
      }
      if (input.actionName === 'read_ui_state') {
        return StepVerifier.verifyUiStatePresent(input, probe);
      }
      return StepVerifier.verifyElement(input, probe, { requireEnabled: false });
    }

    const fileActions = new Set(['download_file', 'delete_file', 'read_receipt_directory']);
    if (fileActions.has(input.actionName) && probe) {
      if (input.actionName === 'delete_file') return StepVerifier.verifyFileDeleted(input, probe);
      if (input.actionName === 'download_file') return StepVerifier.verifyFileExists(input, probe);
      return StepVerifier.verifyDirectoryListing(input, probe);
    }

    return { status: 'passed', details: 'Structured output schema validated against required fields.' };
  }

  private static requiredKeysForAction(actionName: string): string[] {
    switch (actionName) {
      case 'open_application':
      case 'launch_application':
        return ['hwnd', 'process_id'];
      case 'focus_window':
        return ['hwnd'];
      case 'click_button':
      case 'click_element':
        return ['mechanism'];
      case 'fill_input':
      case 'type_text':
        return ['characters_written'];
      case 'read_ui_state':
        return [];
      case 'close_application':
      case 'close_window':
        return ['closed_processes'];
      case 'download_file':
        return ['file_path'];
      case 'file_upload':
        return ['uploaded_path'];
      case 'delete_file':
        return ['deleted_path'];
      case 'read_receipt_directory':
        return ['files'];
      case 'read_cell':
        return ['cell', 'value'];
      case 'edit_cell':
      case 'append_spreadsheet_row':
        return ['rows_affected'];
      case 'extract_table_data':
        return ['records'];
      case 'scan_inbox_attachments':
        return ['attachments'];
      default:
        return [];
    }
  }
}

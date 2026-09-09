/**
 * AutoTask AI - Simulation Execution Driver
 * 
 * Safely executes workflow actions in a sandboxed, in-memory environment
 * without making physical OS or hardware syscalls.
 */

import { IExecutionDriver, ExecutionDriverResult } from '../types';
import { SimulationStateStore } from '../verification/simulationStateStore';

export interface SimulatedActionOverride {
  shouldFail?: boolean;
  failAttemptsCount?: number;
  delayMs?: number;
  errorMessage?: string;
  customOutput?: any;
}

export class SimulationDriver implements IExecutionDriver {
  public readonly name = 'simulation';
  private overrides: Map<string, SimulatedActionOverride> = new Map();
  private actionAttemptCounters: Map<string, number> = new Map();
  /** Explicit state world used by verification; it is never inferred from output. */
  private readonly stateStore: SimulationStateStore;

  constructor(stateStore: SimulationStateStore = new SimulationStateStore()) {
    this.stateStore = stateStore;
  }

  public getStateStore(): SimulationStateStore {
    return this.stateStore;
  }

  /**
   * Configure test or scenario overrides for specific actions or step IDs
   */
  public setOverride(key: string, override: SimulatedActionOverride): void {
    this.overrides.set(key, override);
  }

  public clearOverrides(): void {
    this.overrides.clear();
    this.actionAttemptCounters.clear();
  }

  public async execute(
    actionName: string,
    targetElement: string,
    parameters: Record<string, any>,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<ExecutionDriverResult> {
    const key = parameters._test_key || actionName;
    const currentAttempt = (this.actionAttemptCounters.get(key) || 0) + 1;
    this.actionAttemptCounters.set(key, currentAttempt);

    const override = this.overrides.get(key);

    const customDelay = override?.delayMs;
    const delay = customDelay !== undefined ? customDelay : Math.min(80, timeoutMs / 4);

    // Support cancellation / timeout signal
    if (abortSignal?.aborted) {
      return {
        status: 'failed',
        output: null,
        error: 'Execution was aborted before execution could complete.',
      };
    }

    if (delay > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => resolve(), delay);
        if (abortSignal) {
          abortSignal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('Operation aborted due to timeout or cancellation signal.'));
          });
        }
      }).catch((err) => ({
        status: 'failed',
        output: null,
        error: err.message,
      }));
    }

    if (abortSignal?.aborted) {
      return {
        status: 'failed',
        output: null,
        error: 'Execution timed out or was aborted.',
      };
    }

    // Check if configured to fail
    if (override?.shouldFail) {
      const maxFails = override.failAttemptsCount || Infinity;
      if (currentAttempt <= maxFails) {
        return {
          status: 'failed',
          output: null,
          error: override.errorMessage || `Simulated failure for action '${actionName}' on attempt ${currentAttempt}`,
        };
      }
    }

    // State mutation is deliberately separate from output generation. Verification
    // reads this store through SimulationStateProbe, not this response payload.
    const stateResult = this.stateStore.applyAction(actionName, targetElement, parameters);
    if (stateResult.status !== 'success') {
      return { status: stateResult.status === 'target_not_found' ? 'target_not_found' : 'failed', output: stateResult.output, error: stateResult.error };
    }

    // Generate realistic simulated output based on action type
    let output: any = override?.customOutput;

    if (output === undefined) {
      switch (actionName) {
        case 'download_file':
        case 'scan_inbox_attachments':
          output = {
            status: 'success',
            file_path: parameters.destination || parameters.path || stateResult.output.file_path || 'C:/Downloads/invoice_statement_2026.pdf',
            file_size_bytes: stateResult.output.file_size_bytes || 148200,
            items_found: 1,
          };
          break;
        case 'extract_table_data':
          output = {
            status: 'success',
            records_count: 12,
            records: [
              { vendor: 'Acme Cloud', amount: 450.0, date: '2026-08-15' },
              { vendor: 'DevTools Inc', amount: 120.0, date: '2026-08-18' },
            ],
            total_sum: 570.0,
          };
          break;
        case 'file_upload':
          output = {
            status: 'success',
            uploaded_path: parameters.path || 'C:/Temp/upload.csv',
            bytes_transferred: 148200,
            confirmation_code: `UP-${Date.now()}`,
          };
          break;
        case 'read_cell':
          output = {
            status: 'success',
            cell: parameters.cell || 'A1',
            value: '45,200.00',
          };
          break;
        case 'edit_cell':
        case 'append_spreadsheet_row':
          output = {
            status: 'success',
            target: targetElement,
            rows_affected: 1,
          };
          break;
        case 'click_button':
        case 'fill_input':
        case 'open_application':
        default:
          output = {
            status: 'success',
            target: targetElement,
            action: actionName,
            executed_at: new Date().toISOString(),
          };
          break;
      }
    }

    return {
      status: 'success',
      // Preserve the independently-derived state facts even when a scenario
      // supplies a presentation payload. This keeps legacy consumers useful
      // without letting a synthetic status become verification evidence.
      output: output === undefined ? stateResult.output : { ...stateResult.output, ...output },
      details: `Simulated action '${actionName}' against '${targetElement}' completed successfully.`,
    };
  }
}

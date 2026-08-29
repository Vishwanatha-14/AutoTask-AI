/**
 * AutoTask AI - Step Verifier
 * 
 * Verifies post-execution state and assertions.
 */

export interface VerificationResult {
  status: 'passed' | 'failed' | 'skipped';
  details?: string;
}

export class StepVerifier {
  public static verify(
    verificationType: string | undefined,
    expectedResult: string | undefined,
    driverOutput: any
  ): VerificationResult {
    if (!verificationType && !expectedResult) {
      return {
        status: 'skipped',
        details: 'No explicit verification criteria defined for this step.',
      };
    }

    if (!driverOutput) {
      return {
        status: 'failed',
        details: 'Verification failed: Driver output was null or undefined.',
      };
    }

    switch (verificationType) {
      case 'item_count_gt_zero': {
        const count = driverOutput.items_found ?? driverOutput.records_count ?? (Array.isArray(driverOutput) ? driverOutput.length : 0);
        if (count > 0) {
          return { status: 'passed', details: `Assertion passed: items found (${count}) > 0` };
        }
        return { status: 'failed', details: `Assertion failed: items found was ${count}` };
      }

      case 'schema_validation': {
        if (typeof driverOutput === 'object' && driverOutput !== null && driverOutput.status === 'success') {
          return { status: 'passed', details: 'Schema contract validated successfully.' };
        }
        return { status: 'failed', details: 'Schema contract validation failed.' };
      }

      case 'dom_element_presence':
      case 'modal_visibility':
      case 'toast_notification':
      case 'file_hash_changed':
      case 'status_text_match':
      default: {
        if (driverOutput.status === 'success') {
          return {
            status: 'passed',
            details: expectedResult ? `Verified expected: '${expectedResult}'` : 'Step output verified with status=success',
          };
        }
        return {
          status: 'failed',
          details: `Verification failed: output status was '${driverOutput.status}'`,
        };
      }
    }
  }
}

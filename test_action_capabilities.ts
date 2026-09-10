import { ActionRegistry, ExecutionSecurityGuard, NativeDriver, StepExecutor } from './src/engine';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`PASS ${message}`);
}

async function main(): Promise<void> {
  const implemented = ActionRegistry.getAvailability('type_text');
  assert(implemented.available, 'implemented action is available');
  assert(ActionRegistry.isPlannerAvailable('type_text'), 'implemented action is planner-available');
  assert(ActionRegistry.getCapability('type_text')?.implementationStatus === 'IMPLEMENTED', 'type_text is classified IMPLEMENTED');

  const unavailable = ActionRegistry.getAvailability('read_cell');
  assert(!unavailable.available, 'not-implemented action is unavailable');
  assert(unavailable.status === 'NOT_IMPLEMENTED', 'read_cell is classified NOT_IMPLEMENTED');
  assert(!ActionRegistry.isPlannerAvailable('read_cell'), 'not-implemented action is not planner-available');

  const unsupported = ActionRegistry.getAvailability('focus_window', 'linux');
  assert(!unsupported.available && unsupported.status === 'UNSUPPORTED_PLATFORM', 'unsupported platform is rejected');

  const unknown = ActionRegistry.getAvailability('does_not_exist');
  assert(!unknown.available && unknown.status === 'UNKNOWN_ACTION', 'unknown action is rejected');

  const directUnavailable = await new StepExecutor(new NativeDriver()).executeAttempt('read_cell', 'A1', {}, 1);
  assert(!directUnavailable.success, 'direct execution rejects unavailable action');
  assert(directUnavailable.errorMessage?.includes('NOT_IMPLEMENTED') === true, 'unavailable error includes implementation status');
  assert(directUnavailable.errorMessage?.includes('read_cell') === true, 'unavailable error includes action name');

  const securityGuard = new ExecutionSecurityGuard();
  const blocked = securityGuard.verifyPreExecution('open_application', 'cmd.exe', { application: 'cmd.exe' });
  assert(!blocked.allowed, 'forbidden executable remains blocked by security policy');

  console.log('ACTION CAPABILITY TESTS PASSED');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

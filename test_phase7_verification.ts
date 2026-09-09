import {
  StepVerifier, SimulationStateStore, SimulationStateProbe, SafeHealer,
  ExecutionErrorCategory, ExecutionPipeline, StepExecutor, SimulationDriver,
} from './src/engine';

let passed = 0;
function check(ok: boolean, name: string) { if (!ok) throw new Error(name); passed++; console.log(`PASS ${name}`); }

async function verify(input: any, store = new SimulationStateStore()) {
  return StepVerifier.verify(input, new SimulationStateProbe(store));
}

async function run() {
  const base = { actionName: 'open_application', targetElement: 'Notepad', parameters: { application: 'notepad.exe' }, driverOutput: { status: 'success', hwnd: 1, process_id: 2 } };
  check((await verify(base)).status === 'failed', 'false driver success is not verification success');
  check((await verify({ ...base, verificationType: 'schema_validation', driverOutput: { status: 'success' } })).status === 'failed', 'invalid schema fails');
  check((await verify({ ...base, verificationType: 'window_present' })).status === 'failed', 'absent window fails');

  const store = new SimulationStateStore();
  store.seedElement({ name: 'Editor', value: 'wrong', window_title: 'Notepad' });
  check((await verify({ actionName: 'fill_input', targetElement: 'Editor', parameters: { text: 'right', window_title: 'Notepad' }, driverOutput: { characters_written: 5 } }, store)).status === 'failed', 'different input value fails');
  check((await verify({ actionName: 'download_file', targetElement: 'x', parameters: { destination: 'C:/temp/missing.txt' }, driverOutput: { file_path: 'C:/temp/missing.txt' } }, store)).status === 'failed', 'missing filesystem item fails');
  store.seedFile('C:/temp/hash.txt', 'same');
  const hash = (await new SimulationStateProbe(store).probeFile('C:/temp/hash.txt')).hash;
  check((await verify({ actionName: 'edit_cell', targetElement: 'x', parameters: { file_path: 'C:/temp/hash.txt' }, verificationType: 'file_hash_changed', driverOutput: { rows_affected: 1 }, preFileHash: hash }, store)).status === 'failed', 'unchanged hash fails');

  const refocus = SafeHealer.nextStrategy([], ExecutionErrorCategory.VERIFICATION_FAILED, 'fill_input', { window_title: 'Known' }, 'Editor');
  check(refocus?.strategy === 'wait_and_reprobe', 'healer starts with bounded safe re-probe');
  const second = SafeHealer.nextStrategy(['wait_and_reprobe'], ExecutionErrorCategory.VERIFICATION_FAILED, 'fill_input', { window_title: 'Known' }, 'Editor');
  check(second?.strategy === 'refocus_window', 'healer can refocus known window');
  check(SafeHealer.nextStrategy([], ExecutionErrorCategory.VERIFICATION_FAILED, 'delete_file', { file_path: 'C:/temp/a' }, 'a') === null, 'healer cannot delete');
  check(SafeHealer.nextStrategy(['wait_and_reprobe', 'refocus_window'], ExecutionErrorCategory.VERIFICATION_FAILED, 'fill_input', {}, 'Editor') === null, 'healer stops at budget');

  const driver = new SimulationDriver(new SimulationStateStore());
  const pipeline = new ExecutionPipeline(new StepExecutor(driver));
  const stopped = await pipeline.executeStep({ id: 's', workflow_id: 'w', step_order: 1, action_name: 'fill_input', target_element: 'Editor', parameters: { text: 'x' } }, { workflow: { id: 'w', name: 'w', inputs: {} }, steps: {} }, { isEmergencyStop: () => true, isPaused: () => false });
  check(stopped.error?.category === ExecutionErrorCategory.EMERGENCY_STOP, 'emergency stop blocks healing and execution');
  console.log(`${passed} Phase 7 verification tests passed`);
}
run().catch((e) => { console.error(e); process.exit(1); });

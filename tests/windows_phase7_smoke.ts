/** Opt-in Windows-only smoke test. Run with RUN_WINDOWS_SMOKE=1. */
import { NativeDriver, WindowsStateProbe, StepVerifier } from '../src/engine';

async function run() {
  if (process.platform !== 'win32' || process.env.RUN_WINDOWS_SMOKE !== '1') {
    console.log('SKIP: Windows smoke test is opt-in (set RUN_WINDOWS_SMOKE=1 on Windows).'); return;
  }
  const driver = new NativeDriver(); const probe = new WindowsStateProbe();
  const launched = await driver.execute('open_application', 'notepad.exe', { application: 'notepad.exe' }, 10000);
  if (launched.status !== 'success') throw new Error(`launch failed: ${launched.error}`);
  const target = { window_title: launched.output.window_title, hwnd: launched.output.hwnd };
  try {
    const opened = await StepVerifier.verify({ actionName: 'open_application', targetElement: 'notepad.exe', parameters: target, driverOutput: launched.output }, probe);
    if (opened.status !== 'passed') throw new Error(opened.details);
    const focused = await driver.execute('focus_window', 'notepad.exe', target, 10000);
    if (focused.status !== 'success') throw new Error(`focus failed: ${focused.error}`);
    const typed = await driver.execute('fill_input', 'Text Editor', { ...target, text: 'Phase 7 smoke', control_type: 'ControlType.Edit', clear_existing: true }, 10000);
    if (typed.status !== 'success') throw new Error(`input failed: ${typed.error}`);
    const text = await StepVerifier.verify({ actionName: 'fill_input', targetElement: 'Text Editor', parameters: { ...target, text: 'Phase 7 smoke', control_type: 'ControlType.Edit' }, driverOutput: typed.output }, probe);
    if (text.status !== 'passed') throw new Error(text.details);
  } finally {
    const closed = await driver.execute('close_application', 'notepad.exe', target, 10000);
    if (closed.status !== 'success') throw new Error(`close failed: ${closed.error}`);
    const gone = await StepVerifier.verify({ actionName: 'close_application', targetElement: 'notepad.exe', parameters: target, driverOutput: closed.output }, probe);
    if (gone.status !== 'passed') throw new Error(gone.details);
  }
  console.log('PASS: Windows Notepad Phase 7 smoke');
}
run().catch((err) => { console.error(err); process.exit(1); });

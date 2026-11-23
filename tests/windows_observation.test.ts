import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WindowsDesktopObserver } from '../src/engine/observer/windowsDesktopObserver';
import { NativeWindowInfo } from '../src/engine/observer/types';
import { SQLiteStorage } from '../src/db/sqliteStorage';
import { isObservationEnabled, setObservationEnabled } from '../src/server/observationPrefs';

function makeWindow(overrides: Partial<NativeWindowInfo> = {}): NativeWindowInfo {
  return {
    process_id: 42,
    process_name: 'notepad.exe',
    window_title: 'Notes',
    hwnd: 100,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for observer condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function testLifecycleAndDuplicateHandling(): Promise<void> {
  let queryCount = 0;
  const firstWindow = makeWindow();
  const secondWindow = makeWindow({ hwnd: 101 });
  const observer = new WindowsDesktopObserver({
    pollingIntervalMs: 10,
    queryActiveWindow: async () => {
      queryCount++;
      if (queryCount === 1) return firstWindow;
      if (queryCount === 2) return makeWindow();
      return secondWindow;
    },
  });
  const events: Array<{ application: string; action_type: string }> = [];

  assert.equal(observer.getStatus().is_running, false);
  await observer.start((event) => events.push(event));
  assert.equal(observer.getStatus().is_running, true);
  assert.equal(events.length, 1, 'startup captures the active window');

  await waitFor(() => events.length === 2);
  assert.equal(events[1].application, 'notepad.exe');
  assert.equal(events[1].action_type, 'edit_file');

  await observer.stop();
  assert.equal(observer.getStatus().is_running, false);
  const queriesAtStop = queryCount;
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(queryCount, queriesAtStop, 'stop cancels future polling');

  await observer.start((event) => events.push(event));
  assert.equal(events.length, 3, 'restart captures the current window again');
  await observer.stop();
}

async function testPollRecovery(): Promise<void> {
  let queryCount = 0;
  const errors: string[] = [];
  const events: unknown[] = [];
  const observer = new WindowsDesktopObserver({
    pollingIntervalMs: 10,
    queryActiveWindow: async () => {
      queryCount++;
      if (queryCount === 1) throw new Error('mock native query failure');
      return makeWindow();
    },
  });

  await observer.start(
    (event) => events.push(event),
    (error) => errors.push(error.message)
  );
  await waitFor(() => events.length === 1);
  assert.deepEqual(errors, ['mock native query failure']);
  assert.equal(observer.getStatus().last_error, null, 'successful polling clears the error state');
  await observer.stop();
}

async function testStopDuringPoll(): Promise<void> {
  let queryCount = 0;
  let resolvePendingQuery: ((windowInfo: NativeWindowInfo | null) => void) | undefined;
  const events: unknown[] = [];
  const observer = new WindowsDesktopObserver({
    pollingIntervalMs: 10,
    queryActiveWindow: async () => {
      queryCount++;
      if (queryCount === 1) return makeWindow();
      return new Promise<NativeWindowInfo | null>((resolve) => {
        resolvePendingQuery = resolve;
      });
    },
  });

  await observer.start((event) => events.push(event));
  await waitFor(() => resolvePendingQuery !== undefined);
  await observer.stop();
  resolvePendingQuery?.(makeWindow({ hwnd: 102, window_title: 'Late result' }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(events.length, 1, 'a query completing after stop does not emit an event');
}

async function testPrivacyRedaction(): Promise<void> {
  const secretTitle = 'Bearer test-secret-value-123456789';
  const observer = new WindowsDesktopObserver({
    queryActiveWindow: async () => makeWindow({ window_title: secretTitle }),
  });
  const events: Array<{ window_title: string }> = [];

  await observer.start((event) => events.push(event));
  await observer.stop();
  assert.equal(events.length, 1);
  assert.equal(JSON.stringify(events).includes(secretTitle), false);
  assert.equal(events[0].window_title, '[REDACTED_SENSITIVE_VALUE]');
}

function testPersistenceAndObservationPreference(): void {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'autotask-observation-'));
  const dbPath = path.join(dataDir, 'observer-test.db');
  const event = {
    id: 'evt-observer-persistence',
    event_id: 'evt-observer-persistence',
    timestamp: new Date().toISOString(),
    application: 'notepad.exe',
    window_title: 'Notes',
    action_type: 'edit_file',
    element_name: 'Notes',
    element_type: 'editor_buffer',
    context: {},
    sensitivity: 'normal',
  };

  try {
    const storage = new SQLiteStorage(dbPath);
    assert.equal(isObservationEnabled((key, fallback) => storage.getSetting(key, fallback)), false);
    storage.saveSemanticEvent(event);
    setObservationEnabled((key, value) => storage.setSetting(key, value), true);
    storage.close();

    const restartedStorage = new SQLiteStorage(dbPath);
    try {
      assert.equal(restartedStorage.getSemanticEventCount(), 1);
      assert.equal(restartedStorage.getSemanticEvents()[0].id, event.id);
      assert.equal(
        isObservationEnabled((key, fallback) => restartedStorage.getSetting(key, fallback)),
        true,
        'enabled observation preference survives storage restart'
      );
    } finally {
      restartedStorage.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await testLifecycleAndDuplicateHandling();
  await testPollRecovery();
  await testStopDuringPoll();
  await testPrivacyRedaction();
  testPersistenceAndObservationPreference();
  console.log('Windows observation unit tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
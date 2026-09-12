const { app, BrowserWindow, dialog, Menu } = require('electron');
const { fork } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const PORT = 3000;
const BACKEND_URL = `http://localhost:${PORT}`;
const STARTUP_TIMEOUT_MS = 30000;
const MAX_BACKEND_RESTARTS = 2;

let backendProcess;
let mainWindow;
let quitting = false;
let backendRestarts = 0;
let logger = { file: null, log() {} };

// Each launcher run mints an instance id so a health probe can tell our
// backend apart from a foreign process occupying the port.
const INSTANCE_ID = randomUUID();

function createLogger() {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const today = new Date().toISOString().slice(0, 10);
    const file = path.join(dir, `autotask-${today}.log`);
    // Bounded retention: keep the 5 most recent daily logs.
    const files = fs
      .readdirSync(dir)
      .filter((name) => /^autotask-\d{4}-\d{2}-\d{2}\.log$/.test(name))
      .sort();
    while (files.length > 5) {
      try {
        fs.unlinkSync(path.join(dir, files.shift()));
      } catch {
        break;
      }
    }
    return {
      file,
      log(message) {
        try {
          fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`);
        } catch {
          // Logging must never crash the shell.
        }
      },
    };
  } catch {
    return { file: null, log() {} };
  }
}

function probeHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${BACKEND_URL}/api/health`, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk.toString();
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve({ up: false });
          return;
        }
        try {
          resolve({ up: true, payload: JSON.parse(body) });
        } catch {
          resolve({ up: true, payload: null });
        }
      });
    });
    req.on('error', () => resolve({ up: false }));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve({ up: false });
    });
  });
}

function waitForBackend(timeoutMs = STARTUP_TIMEOUT_MS) {
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const check = async () => {
      const probe = await probeHealth();
      if (probe.up) {
        if (probe.payload && probe.payload.app && probe.payload.app !== 'AutoTask AI') {
          reject(new Error('Localhost port 3000 is served by an unrelated process.'));
          return;
        }
        resolve();
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        reject(new Error('AutoTask AI backend did not start in time.'));
        return;
      }

      setTimeout(check, 250);
    };

    check();
  });
}

function killBackend() {
  if (backendProcess && !backendProcess.killed) {
    try {
      backendProcess.kill();
    } catch {
      // ignore
    }
    backendProcess = undefined;
  }
}

function failFatal(title, message) {
  logger.log(`FATAL ${title}: ${message}`);
  try {
    dialog.showErrorBox(title, message);
  } catch {
    // ignore
  }
  quitting = true;
  killBackend();
  app.quit();
}

function startBackend() {
  const serverPath = path.join(__dirname, 'dist', 'server.cjs');
  if (!fs.existsSync(serverPath)) {
    throw new Error('The packaged server was not found. Run the production build first.');
  }

  const dataDirectory = path.join(app.getPath('userData'), 'data');
  logger.log(`Starting backend (attempt ${backendRestarts + 1}).`);
  backendProcess = fork(serverPath, [], {
    cwd: app.getPath('userData'),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(PORT),
      BIND_HOST: '127.0.0.1',
      AUTOTASK_INSTANCE_ID: INSTANCE_ID,
      AUTOTASK_DATA_DIR: dataDirectory,
      AUTOTASK_DIST_DIR: path.join(__dirname, 'dist'),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });

  backendProcess.stdout.on('data', (chunk) => {
    logger.log(`[backend] ${chunk.toString().trimEnd()}`);
  });

  backendProcess.stderr.on('data', (chunk) => {
    logger.log(`[backend:error] ${chunk.toString().trimEnd()}`);
  });

  backendProcess.on('error', (error) => {
    logger.log(`Backend spawn error: ${error.message}`);
    failFatal('AutoTask AI failed to start', `Could not launch the local automation server: ${error.message}`);
  });

  backendProcess.on('exit', (code) => {
    const exited = backendProcess;
    backendProcess = undefined;
    if (quitting || !exited) {
      return;
    }
    logger.log(`Backend exited with code ${code}.`);

    // Port conflict: never kill the occupant, never retry into it.
    if (code === 2) {
      failFatal(
        'Port 3000 is already in use',
        'Another process is using localhost port 3000. Close it and relaunch AutoTask AI. Nothing was terminated.'
      );
      return;
    }

    // Bounded restart for unexpected crashes; never an infinite loop.
    if (backendRestarts < MAX_BACKEND_RESTARTS && mainWindow) {
      backendRestarts += 1;
      const delayMs = backendRestarts * 2000;
      logger.log(`Restarting backend in ${delayMs}ms (restart ${backendRestarts}/${MAX_BACKEND_RESTARTS}).`);
      setTimeout(() => {
        if (!quitting) {
          startBackend();
        }
      }, delayMs);
      return;
    }

    failFatal(
      'AutoTask AI stopped',
      'The local automation server exited unexpectedly. Check the log under the application data folder and relaunch.'
    );
  });
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#09090b',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });

  await waitForBackend();
  await mainWindow.loadURL(BACKEND_URL);
}

function focusWindow() {
  if (mainWindow) {
    try {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    } catch {
      // ignore
    }
  }
}

async function boot() {
  logger = createLogger();
  logger.log(`AutoTask AI starting (instance ${INSTANCE_ID}).`);

  // Port conflict pre-check: never kill whatever occupies the port.
  const probe = await probeHealth();
  if (probe.up) {
    const occupant =
      probe.payload && probe.payload.app === 'AutoTask AI'
        ? 'Another AutoTask AI backend is already running on localhost port 3000.'
        : 'Another process is already using localhost port 3000.';
    failFatal(
      'Port 3000 is already in use',
      `${occupant} Close it and relaunch AutoTask AI. Nothing was terminated.`
    );
    return;
  }

  try {
    Menu.setApplicationMenu(null);
    startBackend();
    await createWindow();
    logger.log('Main window opened.');
  } catch (error) {
    failFatal('AutoTask AI failed to start', error.message);
  }
}

// Single instance: a second launch focuses the running app instead of
// forking a second backend or rebinding the port.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    focusWindow();
  });

  app.whenReady().then(boot);
}

app.on('before-quit', () => {
  quitting = true;
  logger.log('Shutting down.');
  killBackend();
});

app.on('window-all-closed', () => {
  quitting = true;
  killBackend();
  app.quit();
});

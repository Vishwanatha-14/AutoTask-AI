const { app, BrowserWindow, dialog, Menu } = require('electron');
const { fork } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const PORT = 3000;
const BACKEND_URL = `http://localhost:${PORT}`;
let backendProcess;

function waitForBackend(url, timeoutMs = 30000) {
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const response = await fetch(url);
        if (response.ok) {
          resolve();
          return;
        }
      } catch {
        // The server may still be starting.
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

function startBackend() {
  const serverPath = path.join(__dirname, 'dist', 'server.cjs');
  if (!fs.existsSync(serverPath)) {
    throw new Error('The packaged server was not found. Run the production build first.');
  }

  const dataDirectory = path.join(app.getPath('userData'), 'data');
  backendProcess = fork(serverPath, [], {
    cwd: app.getPath('userData'),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(PORT),
      BIND_HOST: '127.0.0.1',
      AUTOTASK_DATA_DIR: dataDirectory,
      AUTOTASK_DIST_DIR: path.join(__dirname, 'dist'),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });

  backendProcess.stderr.on('data', (chunk) => {
    console.error(`[backend] ${chunk.toString().trimEnd()}`);
  });

  backendProcess.on('exit', (code) => {
    if (code && !app.isQuitting) {
      dialog.showErrorBox('AutoTask AI stopped', `The local automation server exited with code ${code}.`);
    }
  });
}

async function createWindow() {
  const window = new BrowserWindow({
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

  await waitForBackend(`${BACKEND_URL}/api/health`);
  await window.loadURL(BACKEND_URL);
}

app.whenReady().then(async () => {
  try {
    Menu.setApplicationMenu(null);
    startBackend();
    await createWindow();
  } catch (error) {
    dialog.showErrorBox('AutoTask AI failed to start', error.message);
    app.quit();
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

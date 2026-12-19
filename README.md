# AutoTask AI

AutoTask AI is a local-first desktop automation assistant for Windows. It observes desktop activity, discovers repeated task patterns, creates reviewable workflows, and executes approved workflows through registered automation actions.

The application combines a React interface, an Express backend, SQLite persistence, WebSocket updates, optional Gemini planning, Windows UI Automation, and Electron packaging.

## Features

- Desktop observation with Windows-native and simulation providers
- Workflow discovery and mining from repeated interactions
- Natural-language workflow authoring with Gemini or an offline planner
- Human approval before workflow execution
- Scheduled, file, and manual workflow triggers
- Registered-action allowlist with filesystem, path, and security guards
- Retry, timeout, verification, and emergency-stop controls
- Real-time status updates and audit logging
- Local SQLite storage
- Privacy filtering and sensitive-data redaction
- Electron desktop launcher with bounded backend restarts

## Technology

- React 19 and Vite
- TypeScript
- Electron
- Express and WebSocket
- SQLite through Node.js `node:sqlite`
- Google Gemini API
- Firebase authentication for the UI
- Windows UI Automation bridge

## Requirements

- Windows for desktop automation and native observation
- Node.js 24 or newer
- npm
- A Gemini API key only when AI-powered planning is needed

Simulation and most unit/security suites can run without Gemini.

## Installation

```powershell
npm ci
Copy-Item .env.example .env
```

Edit `.env` and optionally add your Gemini key:

```dotenv
GEMINI_API_KEY=
BIND_HOST=127.0.0.1
```

Keep `BIND_HOST` at a loopback address. The production backend refuses to start on non-loopback interfaces.

## Running Locally

Start the backend and Vite development server:

```powershell
npm run dev
```

Open `http://127.0.0.1:3000`.

To run the packaged Electron application:

```powershell
npm run desktop
```

## Building

Create the web and server production build:

```powershell
npm run build
```

Build a Windows installer:

```powershell
npm run package:win
```

For ARM64:

```powershell
npm run package:win-arm64
```

Signed ARM64 releases require `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`:

```powershell
npm run package:win-arm64-signed
```

## Validation

Run the type checker:

```powershell
npm run lint
```

Run the primary workflow suite:

```powershell
npm test
```

Additional suites cover mining, triggers, learning, natural-language planning, execution verification, security, privacy, and Windows behavior:

```powershell
npx tsx test_natural_language_workflows.ts
npm run test:capabilities
npx tsx test_phase7_verification.ts
npx tsx test_phase8.ts
npx tsx test_phase9.ts
npx tsx test_phase10.ts
npx tsx test_workflow_removal.ts
npx tsx test_security_origin.ts
npx tsx test_security_policy.ts
npx tsx test_security_privacy.ts
npx tsx test_security_hardening.ts
```

See [release-validation-checklist.md](docs/release-validation-checklist.md) for the Windows release checks.

## Project Structure

```text
server.ts                   Express API, WebSocket, application startup
electron-main.cjs           Electron shell and backend process manager
src/App.tsx                 React application entry
src/components/             Dashboard and feature views
src/services/               Frontend API and WebSocket clients
src/db/sqliteStorage.ts     SQLite schema and persistence
src/engine/                Workflow execution, mining, security, and observers
src/server/                 Authentication and server hardening
tests/                      Windows and WebSocket tests
docs/                       Release and security documentation
```

## Security and Privacy

- The desktop API and WebSocket are intended to remain bound to localhost.
- Sensitive values are masked or redacted before audit and telemetry output.
- Gemini API keys remain in the backend and are never exposed to frontend code.
- AI-generated workflows are validated against registered actions and security policy.
- Filesystem access is constrained by sandbox and path validation.
- Workflows require approval before execution.
- The emergency-stop control immediately halts execution and observation.
- Only the SQLite database and application data directory should be used for persisted state.

## Data Storage

Development storage defaults to `data/autotask_local.db`.

Electron stores application data, logs, and the SQLite database under the Electron user-data directory. See `electron-main.cjs` for its configured locations.

## API Overview

The backend provides endpoints for:

- Health, status, and operational metrics
- Observation start, pause, stop, and reset
- Workflow preview, saving, approval, rejection, mining, and execution
- Manual and scheduled triggers
- Semantic events and audit logs
- Privacy settings
- Gemini configuration
- Security policy and path validation
- Real-time updates through `/ws/agent`

Health check:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
```

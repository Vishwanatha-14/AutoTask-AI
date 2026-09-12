# AutoTask AI — Release Validation Checklist (Windows ARM64)

## Code validation (repository / build environment, no AV interaction)

- [ ] `npm ci` from `package-lock.json` succeeds
- [ ] `npm run lint` (type check) clean
- [ ] Full unit + security suites green (see CI workflow)
- [ ] `npm run build` succeeds with zero `.map` files in `dist/`
- [ ] `npm run package:win-arm64` succeeds (unsigned dev candidate)
- [ ] `npm run package:win-arm64-signed` refuses without credentials
  (`scripts/require-signing.cjs` exits non-zero)
- [ ] ASAR audit: no tests, no source maps, no devDependencies, no Vite
- [ ] SHA-256 recorded for installer and application executable
- [ ] Signed release: installer + application + helpers report a valid
  signature from the release certificate

## Environment validation (Windows ARM64 machine, antivirus ENABLED)

Final release validation MUST run with antivirus protection enabled.
Do NOT disable antivirus to obtain a passing result.

1. [ ] Install succeeds with no unnecessary administrator prompt
2. [ ] Application launches (main window appears)
3. [ ] Backend starts (log under `%APPDATA%/autotask-ai/logs/`)
4. [ ] `/health` returns `status: ok` with an instance id
5. [ ] UI loads with no missing-asset errors
6. [ ] Representative `/api/*` endpoints respond (status, workflows, audit logs)
7. [ ] `/ws/agent` connects
8. [ ] SQLite opens/reads/writes under `%APPDATA%/autotask-ai/data/`
9. [ ] Gemini no-key fallback works (status `configured: false`, no crash)
10. [ ] Controlled Notepad automation succeeds end-to-end with verification
11. [ ] Second launch focuses the running instance (no second backend)
12. [ ] Port conflict on 3000: clear error, foreign process untouched, clean exit
13. [ ] Backend crash: detected, bounded restart, no silent healthy-looking death
14. [ ] Clean shutdown leaves no processes and an intact database
15. [ ] Uninstall removes the application cleanly

## Temporary diagnostic exceptions (developer machines only)

If antivirus interference is suspected of preventing execution during
diagnostics, an isolated developer machine MAY use a temporary antivirus
exclusion or controlled test environment to determine causation.

Rules: temporary, local to that machine, documented (what/why/when), and
removed immediately after testing. This never replaces environment
validation with antivirus enabled, and users must never be told to
disable their antivirus.

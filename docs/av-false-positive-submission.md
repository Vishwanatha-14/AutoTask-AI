# AutoTask AI — Antivirus False-Positive Submission Pack (McAfee)

Submit manually through the vendor's official false-positive / allowlisting
process. Do NOT disable antivirus on user machines as an alternative.

## Product

- Product name: AutoTask AI
- Version: 1.0.3
- Architecture: Windows ARM64 (NSIS installer, per-user, `asInvoker`)
- Publisher: AutoTask AI (`com.autotask.ai`)
- Release source: official project release channel (paste URL at submission)

## Unsigned development candidate (current)

- Installer: `AutoTask-AI-1.0.3-Windows-arm64-Setup.exe`
  (89,614,130 bytes)
  SHA-256: `26DF7657969559F09A6A49F8198F27C420AB6B5CE6A9CA5ACDCEADAFEC980780`
- Application: `AutoTask-AI.exe` (ARM64, 196,357,632 bytes)
  SHA-256: `DCC964B4C536BCBC7F4F4CF6A20449310E5E2C79791A870CC53DB31D5EAA599C`
- Signatures: none yet (unsigned dev candidate)

## Signed release (fill in after the signed build)

- Installer SHA-256:
- Application SHA-256:
- Certificate subject / thumbprint:
- Timestamp authority response: OK

## Legitimate behavior (why heuristics may trigger)

AutoTask AI is a local-first desktop automation agent. By design it:

1. Runs a localhost-only HTTP API (`127.0.0.1:3000`) and WebSocket for its
   own UI; the server refuses non-loopback binds in production and rejects
   non-localhost Origin/Host headers.
2. Launches approved desktop applications through Windows process APIs.
3. Drives UI automation through Microsoft UIAutomation via PowerShell
   (`powershell.exe -EncodedCommand` with fixed, application-generated
   scripts — never user-supplied shell text; shell executables are
   allowlist-blocked).
4. Stores data in `%APPDATA%/autotask-ai/` (SQLite, logs, per-install token).
5. Performs no privilege escalation (`asInvoker`), installs per-user only,
   phones home to no server (optional user-supplied Gemini key only).

Likely heuristic triggers: unsigned Electron binary + child-process launch
+ PowerShell invocation + localhost networking. All are intentional,
visible product features of an automation tool.

## Reproduction

1. Install the unsigned candidate on Windows 11 ARM64 with McAfee enabled.
2. Launch AutoTask AI.
3. Observe whether `%LOCALAPPDATA%/Programs/AutoTask-AI/AutoTask-AI.exe`
   is quarantined/removed.

## Observed detection (development machine)

- Missing file: `%LOCALAPPDATA%/Programs/AutoTask-AI/AutoTask-AI.exe`
- McAfee detection identity not confirmed (no detection name recovered;
  quarantine store not inspectable from available tooling).
- Windows Defender operational log: no related detections.
- Other scanners: not run (no sample uploaded).

## Contact

- Name / role:
- Email:
- Preferred response channel:

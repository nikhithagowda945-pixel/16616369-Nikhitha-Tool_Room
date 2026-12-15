# Tool Room Gauge & Cutting-Tool Manager

A LAN-only web app for one tool-room PC, built for a busy **Unit-2 tool crib window**: operators borrow serialized precision measuring gauges (calipers, micrometers, bore gauges) and counted consumable cutting tools (drills, end mills, carbide inserts). A USB keyboard-emulating barcode scanner types a code + Enter, and the log survives occasional power cuts. No cloud services, no runtime AI calls, and no npm dependencies.

## Why this design

- **Fast window:** badge → job → item, all from one always-focused input. Typing a name or faded/handwritten code works.
- **Quality wins on calibration:** an expired or failed gauge is a hard block. There is deliberately no "it looks fine" override.
- **Auditable:** every change is an append-only, SHA-256 hash-chained event. Undo creates a correction event; nothing is silently edited or deleted.
- **Survives power cuts:** each event is flushed to disk with `fsync`. On restart the app replays the log and rebuilds state.
- **LAN only:** the tool-room PC hosts the app; supervisor and quality PCs open it in a browser.

## Run it (exact steps)

Requires **Node.js 22+** and Git. No `npm install` step is needed — the app has zero dependencies.

```powershell
git clone https://github.com/nikhithagowda945-pixel/16616369-Nikhitha-Tool_Room.git
cd 16616369-Nikhitha-Tool_Room
node --version          # must print v22.x or newer
node --no-warnings server.js
```

On Windows you can double-click `start.bat` instead of the last command. The server prints `Tool Room Manager running at http://localhost:8080`.

Then open:

- On the tool-room PC: `http://localhost:8080`
- From another LAN PC: `http://<tool-room-pc-ip>:8080`

Find the PC IP with `ipconfig` on the tool-room PC. Allow port 8080 through Windows Firewall if other PCs cannot connect:

```powershell
New-NetFirewallRule -DisplayName "Tool Room Manager" -Direction Inbound -LocalPort 8080 -Protocol TCP -Action Allow
```

To use another port:

```bat
set PORT=8081
node --no-warnings server.js
```

To verify the build and run the smoke test (with the server running, on a fresh log):

```powershell
npm run check
node scripts/smoke-test.js
```

The smoke test mutates the demo data; to reset to the sample opening inventory, stop the server, delete `data\events.log`, and start it again.

## Start automatically after power cuts

Run once in an elevated PowerShell window:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-autostart.ps1
```

This registers a Windows scheduled task named **Tool Room Manager** that starts at logon and retries if the server stops. Alternatively, put a shortcut to `start.bat` in `shell:startup`.

Docker is not required. If you want it containerised, mount `./data` as a volume so the audit log persists.

## Secrets and environment

This app needs **no API keys** and makes no outbound network calls. Runtime settings are limited to `PORT` (default `8080`) and `HOST` (default `0.0.0.0`).

If you ever add a secret or key:
- Keep it in a local `.env` file (never in source code or docs).
- `.env` and `.env.*` are listed in `.gitignore` and must never be committed or pushed. Only `.env.example` with placeholder names is allowed.
- Do not paste keys into issues, screenshots, or chat.

## Demo sign-ins

| Badge | PIN | Role |
|---|---|---|
| B1001 | 1111 | Lakshmi — keeper |
| B1002 | 2222 | Priya — backup keeper |
| B3001 | 3333 | Ramesh — supervisor |
| B2001 | 4444 | Devraj — quality |
| B4001 | 5555 | Prakash — admin |

Operators are **badge only** (they cannot sign in to the window): `B-0101` Ravi (active), `B-0102` Meena (active), `B-0103` Karthik (inactive — left 2026-10-10, included to demonstrate the hard block).

Sample opening inventory (seeded on first run; calibration/reservation dates are relative to today so the sample states hold on any day):

| ID | Item description | Type / serial | Calibrated until / stock | Current status |
|---|---|---|---|---|
| G-001 | Vernier caliper 0–150 mm | Gauge / VC-2231 | today − 2 days (EXPIRED) | Issued to B-0102 Meena (no job!) |
| G-002 | Micrometer 0–25 mm | Gauge / MM-0412 | today + 18 days | In tool room (Reserved for tomorrow) |
| G-003 | Micrometer 25–50 mm | Gauge / MM-0413 | today (DUE TODAY) | Issued to B-0103 Karthik (LEFT!) |
| G-004 | Bore gauge 18–35 mm | Gauge / BG-0077 | today + 1 day (DUE IN 1 DAY) | Issued to B-0101 Ravi on J-5502 |
| G-005 | Height gauge 300 mm | Gauge / HG-0150 | today + 40 days | In tool room |
| G-007 | Dial indicator 0.01 mm | Gauge / DI-0932 | today + 25 days | Sent out for calibration |
| T-101 | Carbide drill 8.0 mm | Cutting tool (counted) | Stock: 12 · Min: 4 | 2 issued to B-0101 Ravi on J-5501 |
| T-102 | End mill 10 mm, 4 flute | Cutting tool (counted) | Stock: 6 · Min: 3 | In cupboard |
| T-103 | Insert CNMG 120408 (pcs) | Cutting tool (counted) | Stock: 40 · Min: 20 | In cupboard |
| T-104 | Tap M10 x 1.5 | Cutting tool (counted) | Stock: 3 · Min: 2 | 1 issued & returned by B-0102 Meena |

Sign in with a badge or a name. The logged-in user is the **actor** in the audit trail. Scanning an operator badge selects the **borrower**. The backup keeper can run the window when Lakshmi is away.

## Daily workflows

### Fast issue at shift start

1. Scan the operator badge (`B-0101`) or type their name (`Ravi`) + Enter.
2. Scan the job code (`J-5501` or `J-2401`) once. It stays as the current job until changed.
3. Scan the item:
   - Gauge code (`G-005`), serial (`HG-0150`), lowercase (`g005`), or handwritten spacing (`mm 0412`) all resolve.
   - If no job is set yet, the first gauge scan is held and the window asks for a job code. Scan it and the issue completes.
   - Cutting tools issue using the qty shown in the controls (default 1).

An expired/failed gauge, inactive operator, out-of-stock tool, or reserved gauge is rejected with a loud banner and an `ISSUE_REJECTED` audit event.

### Returns and corrections

- Scanning an issued gauge returns it automatically, even if a different operator is at the window.
- For cutting tools, set **Return** mode and **Good** or **Worn / scrap** before scanning. Worn returns move stock to scrapped, not back to available.
- **Undo last scan** reverses your last reversible transaction by writing a `CORRECTION` event. It never deletes the original event.
- Gauge issues already returned cannot be undone; use a normal issue/return cycle so the record stays truthful.

### Calibration (quality only)

- **Record pass** sets the next due date and certificate reference.
- **Fail** quarantines the gauge immediately and shows every job that touched it since the last pass. Jobs without a recorded code appear as `JOB NOT RECORDED` and are counted as suspect.
- Gauges due within 7 days are flagged in inventory and calibration views.
- There is no override for expired gauges. This resolves the conflicting keeper request in favour of the quality non-conformance policy.

### Reservations

Supervisor/keeper can reserve a gauge for a job, operator, and date — e.g. micrometer `G-004` for `J-2401 FIRST-PIECE` tomorrow. While active, other operators/jobs are blocked at the window. Release from the Reservations tab.

### Shift close

The **Shift close** tab lists every open loan. Items open against an off-shift or inactive person, or older than 12 hours, are flagged. Supervisors can add an audited explanation and mark operators off shift.

## Audit and data integrity

- Log file: `data/events.log` (newline-delimited JSON, one event per line).
- Each event contains `seq`, UTC `ts`, `type`, `actor`, `payload`, `prev` hash, and its own SHA-256 hash.
- The **Audit** tab verifies the chain and exports CSV/JSON. Corrections are separate events referencing the original sequence.
- On startup, an incomplete trailing line from a sudden power cut is discarded and the file is truncated to the last complete event. A hash mismatch in a complete line is treated as tampering and the server refuses to start silently; investigate before restoring.
- Back up `data/events.log` while the app is stopped, or copy it after normal hours. Keep copies off the tool-room PC if you need disaster recovery — this app itself makes no network calls.

## Project layout

```text
server.js                 HTTP server, API, permissions, command validation
lib/store.js              Append-only event log, hash chain, state projection, seed data
public/index.html         Single-page UI
public/styles.css         Industrial high-contrast styling
public/app.js             Scanner UI, tabs, rendering, API calls
start.bat                 One-click launcher
install-autostart.ps1     Windows logon/restart registration
data/events.log           Created on first run — your audit record
```

## Keyboard shortcuts

- `Alt+1` … `Alt+7` — switch tabs
- `F2` — jump to the window scanner
- `Esc` — clear the scanner input

## Domain glossary

- **Calibration / Non-Conformance:** Periodic verification of a measuring gauge against a reference standard. Using an expired gauge invalidates quality compliance for every manufactured part it measured. In this app, expired or failed gauges are hard-blocked at the window and a calibration failure lists every affected job since the last pass.
- **First-Piece Inspection:** Quality verification of the first machined part after a CNC setup before starting batch production. The demo job `J-2401 FIRST-PIECE` follows this workflow (for example, micrometer `G-004` can be reserved for it).
- **Keyboard-Wedge USB Scanner:** A hardware barcode scanner that emulates a keyboard by rapidly typing scanned characters followed by the Enter key. The window's always-focused input consumes badge, job, and item codes from it with no scanner driver or SDK.

## Known boundaries

- The scanner is treated as a trusted keyboard. Anyone with access to the browser session can act as the signed-in user.
- Sessions are in-memory; after a server restart, sign in again. Audit history is unaffected.
- The app enforces calibration dates by calendar day. Timezone is the tool-room PC's local time.
- Job codes are captured at issue. If no job is scanned, the gauge cannot be issued until one is provided, so quality never gets a silent gap.

# Assumptions

The following assumptions were made while designing and building the Tool Room Gauge & Cutting-Tool Manager. Items marked **confirm** are worth validating with the tool-room team before production use.

## Environment
- **Single tool-room PC** runs the server. Supervisor, quality, and admin PCs are on the same LAN and use a modern browser (Chrome/Edge/Firefox).
- **Node.js 22+** is installed on the tool-room PC. No other runtime or database is required; there are no npm dependencies to install.
- **Windows** is the host OS (launchers are `start.bat` and a PowerShell logon task). The Node server itself is cross-platform if started with `node server.js`.
- **Port 8080** is free on the host; it can be changed with the `PORT` environment variable.
- The network is trusted and LAN-only. There is **no TLS**; do not expose the app to the internet. *(confirm if HTTPS is required)*

## Users and roles
- Five roles exist: `keeper`, `supervisor`, `quality`, `admin`, and `operator`.
  - **Keeper** runs the window (issue/return).
  - **Supervisor** can also run the window, reserve gauges, and close shifts.
  - **Quality** controls calibration decisions and can verify/export the audit log.
  - **Admin** manages users and items.
  - **Operator** is a borrower identity; operators do not sign in to the window themselves.
- Badge numbers are unique and are the primary sign-in identifier; a user's name also works for sign-in.
- PINs are 4-digit numeric codes in the demo data. Production PINs should be at least as strong as the site's policy requires. *(confirm PIN policy)*
- The demo accounts and PINs in `README.md` are seed data for evaluation and must be changed or removed before real use.

## Items and codes
- Gauges are **serialized** (one physical asset per record) and tracked individually through AVAILABLE → ISSUED → AVAILABLE, or QUARANTINED after a calibration failure.
- Cutting tools are **counted consumables** tracked by quantity (`qtyOnHand`, `qtyIssued`, `qtyScrapped`).
- Item codes, serials, aliases, operator badges, and job codes are case-insensitive and ignore spaces/punctuation when scanned (e.g. `g001`, `G-001`, and `G 001` resolve to the same gauge).
- Codes are unique per item kind; a code cannot refer to both a gauge and a tool.
- Job codes must be scanned or entered before a gauge is issued. There is no "unknown job" path for gauges. *(confirm the desired job-code format)*

## Scanner
- The barcode scanner is a **USB keyboard-wedge** device that types the code followed by Enter. No serial/COM driver or SDK is required.
- The scanner is trusted input equivalent to the keyboard. A BLE or network scanner is out of scope.

## Calibration and quality policy
- Calibration is day-granular in the tool-room PC's local timezone. `calibrated_until` is **inclusive**: a gauge valid until `2026-11-10` is valid through the end of Nov 10 and expired from 00:00 on Nov 11. A gauge is expired when its due date is before today.
- Gauges due within **7 days** (including due today / due tomorrow) are flagged as warnings; this threshold is an assumption. *(confirm warning window)*
- A gauge that expires while out on loan stays issued until returned; it is then blocked from re-issue until quality passes it. Loans to inactive/left operators remain returnable and are flagged for shift-close reconciliation; no history is rewritten.
- Override policy: there is no keeper override for expired gauges. *(conflict resolved in favour of quality non-conformance policy)*
- An expired, quarantined, or failed gauge is a **hard block** — there is no keeper override.
- Recording a calibration **fail** takes the gauge out of service immediately and identifies every job that used it since its last pass. Historical records are never rewritten.
- Calibration certificates are recorded by reference string only; the app does not store uploaded certificate files.

## Borrowing and returns
- A gauge is issued to one operator/job at a time.
- Scanning an issued gauge returns it regardless of which operator is at the window.
- Tool returns must specify a condition: **Good** returns stock to hand, **Worn / scrap** moves it to scrapped and never back to available.
- The default issue/return quantity is 1 and can be adjusted in the window controls.
- Open loans are considered stale after **12 hours** or when the borrower is off shift/inactive. *(confirm threshold)*

## Reservations
- A reservation ties a gauge to a job (and optionally an operator and date). While active, other jobs/operators are blocked from issuing that gauge.
- Reservations do not automatically expire at midnight; someone must release or fulfil them.

## Audit log and persistence
- `data/events.log` is the source of truth. All state is rebuilt by replaying it at startup.
- Every accepted mutation appends one event and is flushed with `fsync` before the response is sent.
- Corrections/undo are additive events; originals are never edited or deleted.
- A hash-chain mismatch in a complete line is treated as tampering and the server refuses to start rather than silently discarding data.
- The data directory is local to the tool-room PC and is **not** backed up by the app. Backups are the site's responsibility. *(confirm backup routine)*
- Logins/sessions live in memory only and are lost when the server restarts; this is acceptable for a shared tool-room terminal.

## Out of scope
- Cloud sync, multi-site operation, email/SMS notifications, ERP/MES integration, purchase ordering, and mobile apps.
- Uploading or rendering calibration certificate PDFs.
- Windows domain/Active Directory single sign-on.
- Containerisation is optional and not included. No Compose file is provided because Docker is not used.

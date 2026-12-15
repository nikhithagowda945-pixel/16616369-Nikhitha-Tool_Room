# Design

## Overview
Tool Room Gauge & Cutting-Tool Manager is a LAN-only web application for a single tool-room PC. It manages serialized precision gauges and counted consumable cutting tools with keyboard-wedge barcode scanning, role-based access, calibration control, reservations, shift-close reconciliation, and a tamper-evident audit log.

## Goals
- Fast issue/return flow at the tool-room window (badge → job → item scan).
- Quality-owned calibration enforcement: expired/failed gauges are hard-blocked.
- Auditable, tamper-evident history with corrections (no silent edits/deletes).
- Survive power loss and restart automatically on the tool-room PC.
- No cloud services, no runtime AI calls, no external npm dependencies.

## Non-goals
- Multi-site/cloud sync, mobile app, or external identity provider.
- Real-time hardware integration beyond keyboard-wedge scanners (which act as keyboards).
- Complex procurement/ERP integration.

## Architecture
- **Runtime:** Node.js 22+ (built-in modules only).
- **Server:** `server.js` (Node `http`) serves static UI and JSON API.
- **UI:** Single-page vanilla HTML/CSS/JS in `public/` (`index.html`, `styles.css`, `app.js`).
- **State & persistence:** `lib/store.js` maintains an in-memory projection rebuilt by replaying an append-only event log.
- **Storage:** `data/events.log` (newline-delimited JSON, one event per line). Created on first run; gitignored.

## Data model (event-sourced)
All mutations append an event:
```json
{ "seq": 1, "ts": "ISO-8601Z", "type": "EVENT_TYPE", "actor": { "id": "...", "name": "...", "role": "..." }|null, "payload": { ... }, "prev": "<sha256>", "hash": "<sha256>" }
```
- `hash` = SHA-256 of canonical JSON `{seq,ts,type,actor,payload,prev}`.
- `prev` chains to previous event hash (or 64 zeros for genesis).
- Corrections are new `CORRECTION` events referencing the original `seq`; originals remain.

### Core entities (projected)
- **User:** id, name, badge, roles (`keeper|supervisor|quality|admin|operator`), pinHash (scrypt), active, onShift.
- **Gauge (serialized item):** code, name, aliases, location, calibration {lastPassed, due, status PASS/FAIL}, status AVAILABLE/ISSUED/QUARANTINED, heldBy, heldSince, jobCode.
- **Tool (counted item):** code, name, aliases, location, qtyOnHand, qtyIssued, qtyScrapped.
- **Reservation:** gauge, job, operator (optional), date, status ACTIVE/RELEASED/FULFILLED.
- **Job:** code, recorded timestamps.
- **Session (in-memory only):** token -> userId, expires; lost on restart (audit unaffected).

## Key workflows
1. **Login:** badge/name + PIN -> session token (Bearer/x-session-token).
2. **Window scan (`/api/scan`):** resolves scan as user/job/item based on session state.
   - Badge scan signs in operator at window; job scan sets active job.
   - Gauge issue requires active job, active operator, gauge AVAILABLE, calibration not expired/failed, no conflicting reservation. Creates `ISSUE_GAUGE`.
   - Gauge return: scanning an issued gauge returns it (even if different operator) -> `RETURN_GAUGE`.
   - Tool issue: decrements on-hand by qty -> `ISSUE_TOOL`. Tool return: `RETURN_TOOL` with disposition GOOD (restock) or WORN/SCRAP (scrap).
   - Rejections are recorded as `ISSUE_REJECTED`.
3. **Calibration:** quality records PASS (sets due/cert) or FAIL (quarantines gauge, reports affected jobs since last pass; missing job codes flagged as suspect). No override for expired gauges.
4. **Reservations:** supervisor/keeper reserves gauge for job/operator/date; active reservation blocks conflicting issue; can be released.
5. **Shift close:** lists open loans; flags off-shift/inactive/old (>12h) loans; supervisor can add explanation and mark operator off-shift.
6. **Undo:** reverses last reversible tx for the actor by appending `CORRECTION` (compensating movement). Already-returned gauge issues cannot be undone.
7. **Audit:** verify hash chain, export CSV/JSON.

## API (selected)
- `POST /api/login`, `POST /api/logout`, `GET /api/me`
- `GET /api/state` (role-scoped projection for UI)
- `POST /api/scan` (window scan handling)
- `POST /api/undo`
- `POST /api/reservations`, `POST /api/reservations/:id/release`
- `POST /api/calibration/:gaugeId/pass|fail`, `GET /api/gauges/:id/affected-jobs`
- `POST /api/reconciliation/explain`, `POST /api/users/:id/shift-end`
- `POST /api/users`, `POST /api/items`
- `GET /api/audit/verify`, `GET /api/audit/export`
- `GET /api/health`

## Security & integrity
- LAN-only binding by default (`HOST=0.0.0.0`, intended for LAN); no cloud calls.
- PINs hashed with scrypt + per-user salt; timing-safe verification.
- Role checks on privileged endpoints.
- Append-only log with SHA-256 hash chain; verification endpoint.
- Each event fsynced before success response; restart replays log.
- Incomplete trailing line (power cut) is truncated to last complete event; a hash mismatch in a complete line is treated as tampering and startup fails.

## Deployment / operations
- Run: `node --no-warnings server.js` or `start.bat`.
- Auto-restart: `install-autostart.ps1` registers a Windows logon scheduled task; `start.bat` can be used with a process supervisor. (Docker optional; not included.)
- Backup: copy `data/events.log` while stopped / after hours.

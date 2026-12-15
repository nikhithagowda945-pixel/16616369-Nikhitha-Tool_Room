# Prompts

This project was built with AI assistance in an agentic coding workspace. This file records the prompts and prompt-driven steps used to produce it, for transparency and reproducibility. Secrets, tokens, and personal credentials are intentionally omitted.

## How to use this file
Each entry is a prompt or instruction given to the coding agent, followed by the outcome it produced. Prompts are listed in roughly chronological order.

---

### 1. Initial build request

> Build a **Tool Room Gauge & Cutting-Tool Manager**: a LAN-only web app for one tool-room PC. Operators borrow serialized precision gauges and counted consumable cutting tools via a USB keyboard-wedge barcode scanner (badge → job → item, one always-focused input). Requirements: role-based access (keeper, supervisor, quality, admin, operator), calibration enforcement where expired/failed gauges are hard-blocked with no override, reservations, shift-close reconciliation, and an append-only SHA-256 hash-chained audit log that survives power cuts (fsync per event, replay on restart, undo as correction events). No cloud services, no runtime AI calls. Windows host, Node.js 22+, no npm dependencies. Also produce the root artifacts: README, DESIGN, ASSUMPTIONS, DECISIONS, PROMPTS (plus a Compose file only if Docker is used).

**Outcome:** `server.js`, `lib/store.js`, `public/index.html`, `public/styles.css`, `public/app.js`, `package.json`, `start.bat`, `install-autostart.ps1`, `scripts/smoke-test.js`, and the project documentation.

### 2. Clarifying the runtime and stack

> Target role: full-stack / backend engineer. Stack: any stack. Docker optional (LAN-only, auto-restart). Required root artifacts: README, DESIGN, ASSUMPTIONS, DECISIONS, PROMPTS, and a Compose file only if Docker is used.

**Outcome:** Confirmed the zero-dependency Node.js approach and no Docker/Compose file; auto-restart implemented natively with a Windows scheduled task.

### 3. Editor question

> Do I need to use VS Code for this?

**Outcome:** No editor requirement; the app runs with `node` from any environment.

### 4. Source control request

> We need to push this to GitHub.

**Outcome:** Initialised a local git repository on `main`, added a `.gitignore` (ignores `data/`, `node_modules/`, logs, `.env*`), staged the source, and prepared commit/push steps. `gh` CLI is not installed on this machine, so the GitHub remote must be added with a repository URL before pushing.

### 5. Verification and documentation pass

> I need to build a tool room manager system.

**Outcome:** Verified the existing implementation compiles (`npm run check`) and passed the end-to-end smoke test against a freshly started server. Added the remaining required root artifacts (`ASSUMPTIONS.md`, `DECISIONS.md`, `PROMPTS.md`) alongside `README.md` and `DESIGN.md`.

---

## Implementation prompts used during development

These are the concrete engineering instructions followed while implementing, kept here as a record of how each piece was produced.

- **Event store:** Implement `Store` in `lib/store.js` with an append-only NDJSON log, SHA-256 hash chain, fsync per event, replay-on-start that truncates only an incomplete trailing line, hard failure on hash mismatch, and idempotent seed data guarded by existing event checks.
- **HTTP server:** Implement routing and role checks in `server.js` using only Node built-ins for login/logout/me, state projection, scan handling (badge/job/item), undo correction, reservations, calibration pass/fail with affected-job lookup, shift close, user/item creation, audit verify/export, and health.
- **Scanner flow:** Implement one always-focused input in `public/app.js` that resolves codes case/punctuation-insensitively across code, serial, and aliases, holds a gauge scan until a job is set, and shows loud accept/reject banners.
- **UI:** Build a single-page industrial high-contrast interface with tabs for the window, inventory, calibration, reservations, shift close, audit, and admin, with keyboard shortcuts (`Alt+1..7`, `F2`, `Esc`).
- **Smoke test:** Write `scripts/smoke-test.js` covering badge/job selection, gauge issue/return, expired-gauge block, undo correction, tool issue/worn return, reservation block, calibration failure quarantine and affected jobs, audit verification, and stock movements.

## Notes
- No prompt contained real credentials. Demo PINs in the README are synthetic seed data.
- The AI assistant did not make any network calls at runtime; the application itself performs no outbound network requests.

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

**Outcome:** Initialised a local git repository on `main`, added a `.gitignore` (ignores `data/`, `node_modules/`, logs, `.env*`), staged the source, and later pushed to `https://github.com/nikhithagowda945-pixel/16616369-Nikhitha-Tool_Room`.

### 5. Verification and documentation pass

> I need to build a tool room manager system.

**Outcome:** Verified the existing implementation compiles (`npm run check`) and passed the end-to-end smoke test against a freshly started server. Added the remaining required root artifacts (`ASSUMPTIONS.md`, `DECISIONS.md`, `PROMPTS.md`) alongside `README.md` and `DESIGN.md`.

### 6. Unit-2 crib context

> Unit-2 runs a busy tool crib window where operators borrow serialized precision measuring gauges (calipers, micrometers, bore gauges) and counted consumable cutting tools (drills, end mills, carbide inserts). Everything runs LAN-only on one tool-room PC with a USB keyboard-emulating barcode scanner and occasional power cuts. Zero cloud or runtime AI calls allowed.

**Outcome:** Confirmed coverage and updated the README to describe the Unit-2 context and item mix.

### 7. Secrets rule

> Never share your API key. Never put it in your code or push it to GitHub. Keep it in a .env file and list that file in .gitignore.

**Outcome:** Fixed `.gitignore` to ignore `.env` and `.env.*` (allowing only `.env.example`), ignored the whole `data/` folder, added a "Secrets and environment" section to `README.md`, verified no secret patterns exist in tracked files, and pushed the change. The app needs no API keys.

### 8. GitHub repository and step-by-step start

> how to build and what to build
> lets start one by one
> https://github.com/nikhithagowda945-pixel/16616369-Nikhitha-Tool_Room
> ok lets start only 45 min left

**Outcome:** Added the remote, pushed `main`, verified live health and smoke tests, and prepared a timed walkthrough plan.

### 9. Sample inventory and users (attachment text)

> Sample Inventory: Serialized Gauges & Counted Cutting Tools ('Today' = 2026-11-10 IST) — G-001 Vernier caliper 0–150 mm (VC-2231, expired, issued to B-0102 no job), G-002 Micrometer 0–25 mm (MM-0412, valid until 2026-11-28, reserved Nov 11). Users: Lakshmi (PIN 1111, keeper), Ramesh (PIN 3333, supervisor), Devraj (PIN 4444, quality). Operators (badge only, no login): Ravi (B-0101, active), Meena (B-0102, active), Karthik (B-0103, INACTIVE — left 2026-10-10).

**Outcome:** Aligned seed users, PINs, badges, operator login block, gauge codes and relative calibration/reservation dates with the sample; updated README and smoke test.

### 10. Full sample inventory (attachment image)

> Sample Inventory table: G-001 to G-005 and G-007 gauges, T-101 to T-104 counted cutting tools with stock/min levels and statuses (issued to Ravi on J-5501/J-5502, issued to Karthik, reserved, sent out for calibration, issued and returned).

**Outcome:** Seeded the full inventory: six gauges (with due-today, due-in-1-day, expired, out-for-calibration states), four tools with `minQty` and stock movements, jobs `J-5501`/`J-5502`, opening loans, reservation, calibration-sent event and block, low-stock status pills, and an expanded 30-check smoke test.

### 11. Open design questions (attachment image)

> How do you resolve Lakshmi ('let me issue a 1-day-late gauge') vs. Devraj ('expired gauge = hard non-conformance')—and does 'calibrated_until: 2026-11-10' mean valid through end of Nov 10 or expired at 00:00? How do you handle a gauge that was valid when issued but expired while still out, or issued to Karthik after his exit date? How do you prevent double-issuing G-002 from two tabs or a double-trigger scanner? How should 'undo wrong scan' work without violating Devraj's tamper-proof audit trail?

**Outcome:** Documented resolutions in `DESIGN.md` (Open design questions) and `ASSUMPTIONS.md`: quality hard-block wins, `calibrated_until` is inclusive through end of day, history is never rewritten for mid-loan expiry/inactive borrowers, single-threaded synchronous server + client `scanBusy` guard prevent double-issue, and undo is an additive `CORRECTION` event.

### 12. Domain glossary and upload checklist

> E. Domain Glossary — Calibration / Non-Conformance, First-Piece Inspection, Keyboard-Wedge USB Scanner.
> any other information i need to upload
> they said us to build whole system from scratch and upload all required i mentioned right that files to github

**Outcome:** Added the glossary to `README.md`; confirmed all required root artifacts and source are pushed to GitHub; documented that no Compose file is needed because Docker is not used.

### 13. Final submission requirements

> You can use any language or tools you like. Docker is optional. Your project must run, with the exact steps written in README.md. Your repository must include: the code, README.md, DESIGN.md, ASSUMPTIONS.md, DECISIONS.md, PROMPTS.md (a log of every prompt you give OpenCode).

**Outcome:** Verified the README run steps, refreshed `PROMPTS.md` with the full prompt log, re-ran checks and the smoke test, and pushed the final state.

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

# Decisions

Key architectural and product decisions, with the reasoning behind them. Each entry notes the alternative that was considered and the consequence of the choice.

## D1. Zero-dependency Node.js server
**Decision:** Build the server on Node.js 22 built-in modules (`node:http`, `node:fs`, `node:crypto`) with a vanilla HTML/CSS/JS front end. No npm dependencies, no build step.

**Why:** The tool-room PC is an air-gapped-ish LAN machine. Zero dependencies means no install step, no supply-chain drift, no build pipeline, and `node server.js` just works. Node 22 is already present.

**Considered:** Express/Fastify + React/Vite + SQLite. Rejected for the operational overhead on a single PC.

**Consequence:** A little more hand-written routing and DOM code, but the whole app is readable in a few files and trivially portable.

## D2. Event sourcing with an append-only, hash-chained log
**Decision:** Persist every mutation as a newline-delimited JSON event in `data/events.log`. Each event stores `seq`, UTC `ts`, `type`, `actor`, `payload`, the previous event's hash, and its own SHA-256 hash. State is an in-memory projection rebuilt by replaying the log.

**Why:** The site needs an audit trail that survives crashes and resists quiet edits. Append-only + hash chaining gives tamper evidence and natural history; replay gives crash recovery.

**Considered:** SQLite with an audit table. Rejected because mutable rows make "nothing was silently changed" harder to prove and add a native dependency.

**Consequence:** Every feature is expressed as an event type and a reducer. Log grows forever; acceptable at tool-room volumes (see D8).

## D3. fsync per event; truncate only incomplete trailing lines
**Decision:** Flush and `fsync` the log before acknowledging a mutation. On startup, discard an incomplete trailing line from a power cut by truncating to the last complete event. A hash mismatch on a complete line is treated as tampering and the server refuses to start.

**Why:** Power cuts are common on shop floors. Losing an acknowledged transaction is unacceptable; silently "repairing" a corrupted complete record would hide tampering.

**Consequence:** Lower write throughput (irrelevant here) and an operational procedure for a genuine tamper alert.

## D4. Undo is a correction event, never a delete
**Decision:** "Undo last scan" appends a `CORRECTION` event that compensates the original movement. Original events remain in the log. Gauge issues that were already returned cannot be undone; use a normal issue/return cycle instead.

**Why:** Keeps history truthful and auditable. Reversing a returned gauge would rewrite physical reality.

**Considered:** Hard-deleting the last event. Rejected — it breaks the chain and the audit story.

## D5. Quality owns calibration; no keeper override
**Decision:** Only the `quality` role can record calibration pass/fail. Expired or failed gauges are hard-blocked at the window with no "it looks fine" override. On fail, the gauge is quarantined and every job touched since the last pass is reported; missing job codes show as `JOB NOT RECORDED` and count as suspect.

**Why:** Resolves the conflicting keeper request in favour of the quality non-conformance policy. A calibration gate that can be bypassed is not a gate.

**Consequence:** A gauge can be blocked mid-shift; the keeper must route around it until quality acts. That is the intended behaviour.

**Alternative:** Supervisor override with reason. Deliberately not built.

## D6. Role model
**Decision:** Roles are `keeper`, `supervisor`, `quality`, `admin`, `operator`. Keeper and supervisor can run the window; quality controls calibration and audit; admin manages users/items; operator is a borrower-only identity.

**Why:** Mirrors how a tool room separates custody (keeper), scheduling/oversight (supervisor), metrology (quality), and administration. Operators need to be selectable at the window but do not need to operate it.

## D7. Keyboard-wedge scanning and one always-focused input
**Decision:** Treat the USB scanner as a keyboard. The window uses a single focused input with a badge → job → item flow and resolves codes by normalizing case and punctuation across code, serial, and aliases.

**Why:** Zero hardware integration, works with any wedge scanner, and matches how a tool crib actually runs. Normalization handles faded or handwritten labels.

**Considered:** Serial port / WebHID integration. Rejected as unnecessary and machine-specific.

## D8. No log compaction (yet)
**Decision:** Keep the full event log. Volume is a few events per scan at a single tool room — even years of use stay in the low tens of megabytes, and replay at startup is effectively instant.

**Why:** Avoid the complexity and audit risk of snapshots. Revisit only if startup time or file size becomes a real problem.

## D9. In-memory sessions
**Decision:** Session tokens live in server memory; a restart forces everyone to sign in again.

**Why:** On a shared shop-floor terminal a restart is rare, and avoiding persisted session state keeps the security model simple. Audit history is unaffected.

## D10. LAN-only, no Docker by default
**Decision:** Bind to `0.0.0.0` on port 8080 for LAN access; no TLS, no containers. Provide `start.bat` and a Windows scheduled-task script (`install-autostart.ps1`) for one-click start and auto-restart after logon/power cuts.

**Why:** The deployment target is one Windows PC on a trusted LAN. Docker adds overhead with no benefit for a zero-dependency Node process. Auto-start is handled natively.

**Consequence:** No Compose file is included. If the site later wants containers, mount `./data` as a volume so `events.log` persists.

## D11. Seed data and demo accounts
**Decision:** Seed a small set of users, gauges, tools, and jobs on first run (guarded so re-seeding never duplicates records) to make the app demonstrable out of the box.

**Why:** Lets the team evaluate every workflow immediately, including the expired-gauge block (`G-001`, `G-003`) and the inactive-operator block (`B-0103`).

**Consequence:** Demo PINs are public in the README and must be changed/removed before real use.

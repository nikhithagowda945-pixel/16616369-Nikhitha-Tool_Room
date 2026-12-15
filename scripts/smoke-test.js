'use strict';

// Run against a locally running server: node scripts/smoke-test.js
const BASE = process.env.BASE_URL || 'http://localhost:8080';

async function call(path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path}: ${response.status} ${data.error || ''}`);
  return data;
}

async function login(badgeOrName, pin) {
  const result = await call('/api/login', { method: 'POST', body: { badgeOrName, pin } });
  return result.token;
}

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT FAILED: ${message}`);
  console.log(`  ok - ${message}`);
}

async function main() {
  const keeper = await login('B1001', '1111');
  const quality = await login('B2001', '4444');
  const supervisor = await login('B3001', '3333');
  console.log('Signed in keeper, quality, supervisor.');

  const initial = await call('/api/state', { token: keeper });
  const byId = (id) => initial.items.find((item) => item.id === id);
  const openLoanFor = (itemId) => initial.loans.find((loan) => loan.itemId === itemId && loan.status === 'open');

  const g1 = byId('I-G001');
  const g1Loan = openLoanFor('I-G001');
  assert(g1.status === 'issued' && g1.calibrationState === 'expired', 'sample G-001 starts issued and expired');
  assert(g1Loan && g1Loan.borrowerName === 'Meena' && g1Loan.jobCode === '', 'sample G-001 is with Meena with no job');

  const g2 = byId('I-G002');
  assert(g2.status === 'reserved' && g2.activeReservations.length === 1, 'sample G-002 starts reserved');

  const g3 = byId('I-G003');
  const g3Loan = openLoanFor('I-G003');
  assert(g3.calibrationState === 'due_soon', 'sample G-003 is due today (due-soon)');
  assert(g3Loan && g3Loan.borrowerName.startsWith('Karthik') && g3Loan.flagged && g3Loan.borrowerActive === false, 'sample G-003 with inactive Karthik is flagged');

  const g4 = byId('I-G004');
  const g4Loan = openLoanFor('I-G004');
  assert(g4.calibrationState === 'due_soon' && g4Loan && g4Loan.jobCode === 'J-5502' && g4Loan.borrowerName === 'Ravi', 'sample G-004 is with Ravi on J-5502, due in 1 day');

  assert(byId('I-G007').status === 'out_for_calibration', 'sample G-007 is out for calibration');

  const t101 = byId('I-T101');
  assert(t101.qtyOnHand === 12 && t101.qtyIssued === 2 && t101.minQty === 4, 'sample T-101 stock is 12 (min 4), 2 issued');
  const t104 = byId('I-T104');
  assert(t104.qtyOnHand === 3 && t104.qtyIssued === 0 && t104.minQty === 2, 'sample T-104 stock is 3 after issue and return');

  let operatorLoginFailed = false;
  try {
    await login('B-0101', '6001');
  } catch {
    operatorLoginFailed = true;
  }
  assert(operatorLoginFailed, 'operators cannot sign in to the window');

  let result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'B-0101' } });
  assert(result.ok && result.session.borrowerName === 'Ravi', 'badge scan selects operator');
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'J-2401' } });
  assert(result.ok && result.session.jobCode === 'J-2401 FIRST-PIECE', 'job scan sets canonical job');

  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-001' } });
  assert(result.ok && /Returned G-001/.test(result.message), 'scanning an issued gauge returns it');
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-001' } });
  assert(!result.ok && result.code === 'EXPIRED_GAUGE', 'expired G-001 cannot be re-issued');

  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-007' } });
  assert(!result.ok && result.code === 'OUT_FOR_CALIBRATION', 'gauge sent for calibration is blocked');

  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-005' } });
  assert(result.ok && /Issued G-005/.test(result.message), 'gauge issue succeeds');
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-005' } });
  assert(result.ok && /Returned G-005/.test(result.message), 'scanning issued gauge returns it');

  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'g005' } });
  assert(result.ok && /Issued G-005/.test(result.message), 'lowercase label resolves to G-005');
  result = await call('/api/undo', { token: keeper, method: 'POST' });
  assert(result.ok && /Undid gauge issue/.test(result.message), 'undo writes a correction event');

  await call('/api/session', { token: keeper, method: 'POST', body: { qty: 2, toolMode: 'issue' } });
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'T-102' } });
  assert(result.ok && /Issued 2 × T-102/.test(result.message), 'tool issue uses selected quantity');
  await call('/api/session', { token: keeper, method: 'POST', body: { toolMode: 'return', returnCondition: 'worn', qty: 1 } });
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'EM-10' } });
  assert(result.ok && /Scrapped 1 × T-102/.test(result.message), 'worn tool return scraps stock');

  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  result = await call('/api/reservations', {
    token: supervisor,
    method: 'POST',
    body: { itemId: 'I-G005', jobCode: 'J-2401', until: tomorrow, note: 'First-piece inspection' }
  });
  assert(result.ok, 'supervisor reserves height gauge');
  await call('/api/session', { token: keeper, method: 'POST', body: { jobCode: 'J-2402' } });
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-005' } });
  assert(!result.ok && result.code === 'RESERVED', 'reservation blocks a different job');

  result = await call('/api/calibration/I-G005/fail', {
    token: quality,
    method: 'POST',
    body: { note: 'Smoke test failure' }
  });
  assert(result.ok && result.affected.jobs.includes('J-2401 FIRST-PIECE'), 'calibration failure reports touched job');
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-005' } });
  assert(!result.ok && result.code === 'QUARANTINED', 'failed gauge is quarantined');

  result = await call('/api/audit/verify', { token: quality });
  assert(result.audit.ok && result.audit.count > 20, 'audit hash chain verifies');

  const state = await call('/api/state', { token: keeper });
  const t = state.items.find((item) => item.id === 'I-T101');
  assert(t.qtyOnHand === 12 && t.qtyIssued === 2 && t.minQty === 4, 'seeded T-101 stock unchanged by other scans');
  const t102 = state.items.find((item) => item.id === 'I-T102');
  assert(t102.qtyOnHand === 4 && t102.qtyIssued === 1 && t102.qtyScrapped === 1, 'tool stock movements are correct');
  assert(state.counts.calibrationExpired >= 1, 'expired gauge count is surfaced');
  assert(state.counts.flaggedLoans >= 1, 'flagged loans are surfaced');

  console.log('\nAll smoke checks passed.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

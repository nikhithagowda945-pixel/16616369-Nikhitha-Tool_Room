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
  const g1 = initial.items.find((item) => item.id === 'I-G001');
  const g1Loan = initial.loans.find((loan) => loan.itemId === 'I-G001' && loan.status === 'open');
  assert(g1.status === 'issued' && g1.calibrationState === 'expired', 'sample G-001 starts issued and expired');
  assert(g1Loan && g1Loan.borrowerName === 'Meena' && g1Loan.jobCode === '', 'sample G-001 is with Meena with no job');
  const g2 = initial.items.find((item) => item.id === 'I-G002');
  assert(g2.status === 'reserved' && g2.activeReservations.length === 1, 'sample G-002 starts reserved');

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

  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-005' } });
  assert(result.ok && /Issued G-005/.test(result.message), 'gauge issue succeeds');
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-005' } });
  assert(result.ok && /Returned G-005/.test(result.message), 'scanning issued gauge returns it');

  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-003' } });
  assert(!result.ok && result.code === 'EXPIRED_GAUGE', 'expired gauge is hard-blocked');

  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'g005' } });
  assert(result.ok && /Issued G-005/.test(result.message), 'lowercase label resolves to G-005');
  result = await call('/api/undo', { token: keeper, method: 'POST' });
  assert(result.ok && /Undid gauge issue/.test(result.message), 'undo writes a correction event');

  await call('/api/session', { token: keeper, method: 'POST', body: { qty: 2, toolMode: 'issue' } });
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'CT-DRL-6.5' } });
  assert(result.ok && /Issued 2 × CT-DRL-6.5/.test(result.message), 'tool issue uses selected quantity');
  await call('/api/session', { token: keeper, method: 'POST', body: { toolMode: 'return', returnCondition: 'worn', qty: 1 } });
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'DRL65' } });
  assert(result.ok && /Scrapped 1 × CT-DRL-6.5/.test(result.message), 'worn tool return scraps stock');

  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  result = await call('/api/reservations', {
    token: supervisor,
    method: 'POST',
    body: { itemId: 'I-G004', jobCode: 'J-2401', until: tomorrow, note: 'First-piece inspection' }
  });
  assert(result.ok, 'supervisor reserves micrometer');
  await call('/api/session', { token: keeper, method: 'POST', body: { jobCode: 'J-2402' } });
  result = await call('/api/scan', { token: keeper, method: 'POST', body: { input: 'G-004' } });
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
  const tool = state.items.find((item) => item.id === 'I-T001');
  assert(tool.qtyOnHand === 18 && tool.qtyIssued === 1 && tool.qtyScrapped === 1, 'tool stock movements are correct');
  assert(state.counts.calibrationExpired >= 1, 'expired gauge count is surfaced');

  console.log('\nAll smoke checks passed.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

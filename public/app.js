'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  token: localStorage.getItem('tr_token'),
  me: null,
  session: null,
  data: null,
  activeTab: 'window',
  lastResult: null,
  auditEvents: null,
  selectedGauge: null,
  invSearch: '',
  invKind: 'all'
};

async function api(path, options = {}) {
  const { method = 'GET', body, raw = false } = options;
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  if (raw) {
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return text;
  }
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
  if (response.status === 401) {
    clearSession();
    showLogin('Session expired. Sign in again.');
  }
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || data.message || `Request failed (${response.status})`);
  }
  return data;
}

function clearSession() {
  state.token = null;
  localStorage.removeItem('tr_token');
  state.me = null;
  state.session = null;
  state.data = null;
  state.auditEvents = null;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function hasRole(role) {
  const roles = state.me?.roles || [];
  return roles.includes('admin') || roles.includes(role);
}

function itemCode(id) {
  return state.data?.items.find((item) => item.id === id)?.code || 'unknown item';
}

function userName(id) {
  return state.data?.users.find((user) => user.id === id)?.name || (id === 'system' ? 'System' : id || 'unknown');
}

function formatTime(ts, withDate = false) {
  if (!ts) return '—';
  const d = new Date(ts);
  return withDate
    ? d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function timeAgo(ts) {
  if (!ts) return '—';
  const mins = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

function pill(text, tone = '') {
  return `<span class="pill ${tone}">${escapeHtml(text)}</span>`;
}

function showToast(message, tone = '') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast ${tone}`;
  el.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { el.hidden = true; }, 4500);
}

function showLogin(message = '') {
  $('#app').hidden = true;
  $('#login').hidden = false;
  if (message) $('#loginError').textContent = message;
  setTimeout(() => $('#loginId')?.focus(), 0);
}

function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
}

function focusScanner() {
  if (state.activeTab !== 'window' || $('#app').hidden) return;
  setTimeout(() => $('#scanInput')?.focus(), 0);
}

async function loadState() {
  const data = await api('/api/state');
  state.data = data;
  state.me = data.me;
  state.session = data.session;
  state.auditEvents = null;
  renderAll();
  showApp();
  focusScanner();
}

async function refresh() {
  if (!state.token) return;
  const data = await api('/api/state');
  state.data = data;
  state.me = data.me;
  state.session = data.session;
  state.auditEvents = null;
  renderAll();
  if (state.activeTab === 'audit') await loadAuditEvents();
  focusScanner();
}

function setTab(name) {
  state.activeTab = name;
  $$('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === name));
  $$('.panel').forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${name}`));
  if (name === 'audit' && !state.auditEvents) loadAuditEvents().catch((error) => showToast(error.message, 'bad'));
  if (name === 'window') focusScanner();
}

function bindEvents() {
  $('#loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#loginError').textContent = '';
    try {
      const result = await api('/api/login', {
        method: 'POST',
        body: {
          badgeOrName: $('#loginId').value.trim(),
          pin: $('#loginPin').value
        }
      });
      state.token = result.token;
      localStorage.setItem('tr_token', result.token);
      $('#loginPin').value = '';
      await loadState();
    } catch (error) {
      $('#loginError').textContent = error.message;
    }
  });

  $('#switchUser').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    clearSession();
    showLogin();
  });

  $('#tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (tab) setTab(tab.dataset.tab);
  });

  $('#scanInput').addEventListener('keydown', async (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    await submitScan();
  });

  document.addEventListener('click', (event) => {
    if (state.activeTab !== 'window' || $('#app').hidden) return;
    if (!event.target.closest('input, select, button, a, summary')) focusScanner();
  });

  document.addEventListener('keydown', (event) => {
    if (event.altKey && /^[1-7]$/.test(event.key)) {
      event.preventDefault();
      const names = ['window', 'inventory', 'calibration', 'reservations', 'reconciliation', 'audit', 'admin'];
      setTab(names[Number(event.key) - 1]);
    }
    if (event.key === 'F2') {
      event.preventDefault();
      setTab('window');
    }
    if (event.key === 'Escape' && state.activeTab === 'window') {
      $('#scanInput').value = '';
      focusScanner();
    }
  });

  $$('.seg[data-mode]').forEach((button) => button.addEventListener('click', async () => {
    await updateSession({ toolMode: button.dataset.mode });
  }));
  $$('.seg[data-cond]').forEach((button) => button.addEventListener('click', async () => {
    await updateSession({ returnCondition: button.dataset.cond });
  }));

  $('#qtyMinus').addEventListener('click', async () => {
    await updateSession({ qty: Math.max(1, Number($('#qtyInput').value || 1) - 1) });
  });
  $('#qtyPlus').addEventListener('click', async () => {
    await updateSession({ qty: Math.min(999, Number($('#qtyInput').value || 1) + 1) });
  });
  $('#qtyInput').addEventListener('change', async () => {
    await updateSession({ qty: $('#qtyInput').value });
  });

  $('#undoBtn').addEventListener('click', async () => {
    try {
      const result = await api('/api/undo', { method: 'POST' });
      state.session = result.session;
      state.lastResult = result;
      renderResult();
      showToast(result.message, result.ok ? 'ok' : 'bad');
      await refresh();
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#invSearch').addEventListener('input', (event) => {
    state.invSearch = event.target.value;
    renderInventory();
  });
  $('#invKind').addEventListener('change', (event) => {
    state.invKind = event.target.value;
    renderInventory();
  });

  $('#calibrationTable').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const item = state.data.items.find((i) => i.id === button.dataset.id);
    if (!item) return;
    try {
      if (button.dataset.action === 'pass') {
        const due = prompt('Next calibration due date (YYYY-MM-DD):', item.calibrationDueAt || tomorrow());
        if (!due) return;
        const certRef = prompt('Certificate / reference (optional):') || '';
        const result = await api(`/api/calibration/${encodeURIComponent(item.id)}/pass`, {
          method: 'POST', body: { nextDueAt: due, certRef }
        });
        showToast(result.message, 'ok');
        await refresh();
      }
      if (button.dataset.action === 'fail') {
        const note = prompt('Failure note (required for audit):', 'Failed calibration — remove from service');
        if (!note) return;
        if (!confirm(`Quarantine ${item.code} and record failure?`)) return;
        const result = await api(`/api/calibration/${encodeURIComponent(item.id)}/fail`, {
          method: 'POST', body: { note }
        });
        state.selectedGauge = item.id;
        showAffected(item.id, result.affected);
        showToast(`${result.message} ${result.affected.jobs.length} job(s) affected.`, 'bad');
        await refresh();
      }
      if (button.dataset.action === 'jobs') {
        state.selectedGauge = item.id;
        const result = await api(`/api/gauges/${encodeURIComponent(item.id)}/affected-jobs`);
        showAffected(item.id, result);
      }
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#reserveForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const result = await api('/api/reservations', {
        method: 'POST',
        body: {
          itemId: $('#reserveItem').value,
          jobCode: $('#reserveJob').value,
          forUserId: $('#reserveUser').value,
          until: $('#reserveUntil').value,
          note: $('#reserveNote').value
        }
      });
      showToast(result.message, 'ok');
      event.target.reset();
      $('#reserveUntil').value = tomorrow();
      await refresh();
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#reservationTable').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-release]');
    if (!button) return;
    try {
      const result = await api(`/api/reservations/${encodeURIComponent(button.dataset.release)}/release`, { method: 'POST' });
      showToast(result.message, 'ok');
      await refresh();
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#loanTable').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-loan]');
    if (!button) return;
    const loan = state.data.loans.find((l) => l.id === button.dataset.loan);
    if (!loan) return;
    try {
      const note = prompt(`Explain why ${loan.itemCode} is still out:`, loan.explanation || '');
      if (!note) return;
      const result = await api('/api/reconciliation/explain', {
        method: 'POST', body: { loanId: loan.id, note }
      });
      showToast(result.message, 'ok');
      await refresh();
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#offShiftBtn').addEventListener('click', async () => {
    const userId = $('#offShiftUser').value;
    if (!userId) return;
    try {
      const result = await api(`/api/users/${encodeURIComponent(userId)}/shift-end`, { method: 'POST' });
      showToast(result.message, 'ok');
      await refresh();
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#verifyAudit').addEventListener('click', async () => {
    try {
      const result = await api('/api/audit/verify');
      state.data.audit = result.audit;
      renderAudit();
      showToast(result.audit.ok ? 'Hash chain verified.' : 'AUDIT CHAIN FAILED', result.audit.ok ? 'ok' : 'bad');
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#exportCsv').addEventListener('click', async (event) => {
    event.preventDefault();
    await downloadAudit('csv');
  });
  $('#exportJson').addEventListener('click', async (event) => {
    event.preventDefault();
    await downloadAudit('json');
  });

  $('#newItemKind').addEventListener('change', toggleItemFields);

  $('#userForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const roles = $$('#newUserRoles option:checked').map((option) => option.value);
      const result = await api('/api/users', {
        method: 'POST',
        body: {
          name: $('#newUserName').value,
          badge: $('#newUserBadge').value,
          pin: $('#newUserPin').value,
          roles
        }
      });
      showToast(result.message, 'ok');
      event.target.reset();
      await refresh();
      toggleItemFields();
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });

  $('#itemForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const result = await api('/api/items', {
        method: 'POST',
        body: {
          kind: $('#newItemKind').value,
          code: $('#newItemCode').value,
          name: $('#newItemName').value,
          serial: $('#newItemSerial').value,
          aliases: $('#newItemAliases').value,
          location: $('#newItemLocation').value,
          qtyOnHand: $('#newItemQty').value,
          calibrationDueAt: $('#newItemDue').value
        }
      });
      showToast(result.message, 'ok');
      event.target.reset();
      toggleItemFields();
      await refresh();
    } catch (error) {
      showToast(error.message, 'bad');
    }
  });
}

async function submitScan() {
  if (state.scanBusy) return; // ignore a double-trigger while the first scan is in flight
  const input = $('#scanInput');
  const value = input.value.trim();
  input.value = '';
  if (!value) return focusScanner();
  state.scanBusy = true;
  try {
    const result = await api('/api/scan', { method: 'POST', body: { input: value } });
    state.session = result.session;
    state.lastResult = result;
    renderResult();
    if (result.ok) showToast(result.message, 'ok');
    else showToast(result.message, result.needsJob ? '' : 'bad');
    await refresh();
  } catch (error) {
    state.lastResult = { ok: false, message: error.message };
    renderResult();
    showToast(error.message, 'bad');
    focusScanner();
  } finally {
    state.scanBusy = false;
    focusScanner();
  }
}

async function updateSession(patch) {
  try {
    const result = await api('/api/session', { method: 'POST', body: patch });
    state.session = result.session;
    renderWindow();
    focusScanner();
  } catch (error) {
    showToast(error.message, 'bad');
  }
}

function renderAll() {
  if (!state.data) return;
  renderTopStats();
  renderWindow();
  renderInventory();
  renderCalibration();
  renderReservations();
  renderReconciliation();
  renderAudit();
  renderAdmin();
}

function renderTopStats() {
  const c = state.data.counts;
  const audit = state.data.audit;
  const chips = [
    ['Expired gauges', c.calibrationExpired, c.calibrationExpired ? 'bad' : ''],
    ['Due ≤ 7 days', c.calibrationDueSoon, c.calibrationDueSoon ? 'warn' : ''],
    ['Open loans', c.openLoans, ''],
    ['Flagged', c.flaggedLoans, c.flaggedLoans ? 'bad' : ''],
    ['Reservations', c.activeReservations, ''],
    ['Audit', audit.ok ? 'OK' : 'FAILED', audit.ok ? '' : 'bad']
  ];
  $('#topStats').innerHTML = chips.map(([label, value, tone]) =>
    `<span class="stat-chip ${tone}">${escapeHtml(label)}<b>${escapeHtml(value)}</b></span>`
  ).join('');
}

function renderResult() {
  const el = $('#scanResult');
  const result = state.lastResult;
  if (!result) {
    el.className = 'result-banner idle';
    el.textContent = 'Ready for next scan.';
    return;
  }
  const bad = !result.ok && !result.needsJob;
  const warn = Boolean(result.needsJob) || /HARD BLOCK|BLOCKED|due /i.test(result.message || '');
  el.className = `result-banner ${bad ? 'bad' : warn ? 'warn' : 'ok'}`;
  el.textContent = result.message || '';
}

function renderWindow() {
  const s = state.session || {};
  const borrower = state.data.users.find((user) => user.id === s.borrowerId);
  const borrowerEl = $('#ctxBorrower');
  borrowerEl.textContent = borrower
    ? `${borrower.name}${borrower.active ? '' : ' — INACTIVE'}${borrower.onShift ? '' : ' — OFF SHIFT'}`
    : '— none —';
  borrowerEl.classList.toggle('blocked', Boolean(borrower && (!borrower.active || !borrower.onShift)));
  $('#ctxJob').textContent = s.jobCode || '— none —';
  $('#pendingBar').hidden = !s.pendingItemId;
  $('#clock').textContent = formatTime(state.data.serverTime, true);

  const c = state.data.counts;
  $('#windowStats').innerHTML = [
    ['Gauges', c.gauges, ''],
    ['Tools', c.tools, ''],
    ['Expired', c.calibrationExpired, c.calibrationExpired ? 'bad' : ''],
    ['Due ≤7d', c.calibrationDueSoon, c.calibrationDueSoon ? 'warn' : ''],
    ['Open loans', c.openLoans, ''],
    ['Flagged', c.flaggedLoans, c.flaggedLoans ? 'bad' : '']
  ].map(([label, value, tone]) =>
    `<div class="mini-stat ${tone}"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`
  ).join('');

  $('#recentEvents').innerHTML = state.data.recentEvents.map((event) => {
    const tone = eventTone(event);
    return `<div class="event-item ${tone}"><div>${escapeHtml(eventSummary(event))}</div><time>#${event.seq} · ${escapeHtml(formatTime(event.ts, true))} · ${escapeHtml(event.actorName)}</time></div>`;
  }).join('') || '<div class="event-item">No events yet.</div>';

  $$('.seg[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === (s.toolMode || 'issue')));
  $$('.seg[data-cond]').forEach((b) => b.classList.toggle('active', b.dataset.cond === (s.returnCondition || 'good')));
  $('#qtyInput').value = s.qty || 1;
  $('#returnConditionGroup').style.opacity = s.toolMode === 'return' ? '1' : '.55';
  renderResult();
}

function eventTone(event) {
  if (event.type.includes('REJECTED') || event.type.includes('FAIL')) return 'bad';
  if (event.type === 'CORRECTION') return 'reversed';
  if (event.type.includes('ISSUE') || event.type.includes('RETURN') || event.type.includes('PASS')) return 'ok';
  return '';
}

function eventSummary(event) {
  const p = event.payload || {};
  const withItem = (verb) => `${verb} ${itemCode(p.itemId)}${p.qty ? ` ×${p.qty}` : ''}${p.jobCode ? ` · ${p.jobCode}` : ''}`;
  switch (event.type) {
    case 'ISSUE_GAUGE': return withItem('Issued gauge');
    case 'RETURN_GAUGE': return withItem('Returned gauge');
    case 'ISSUE_TOOL': return withItem('Issued tool');
    case 'RETURN_TOOL': return `${p.condition === 'worn' ? 'Scrapped' : 'Returned'} ${itemCode(p.itemId)} ×${p.qty || 0}`;
    case 'ISSUE_REJECTED': return `Rejected: ${p.reason}${p.itemId ? ` · ${itemCode(p.itemId)}` : ''}`;
    case 'CORRECTION': return `Undo / correction of event #${p.reverses}`;
    case 'CALIBRATION_PASS': return `Calibration passed: ${itemCode(p.itemId)} → ${p.nextDueAt}`;
    case 'CALIBRATION_FAIL': return `CALIBRATION FAILED: ${itemCode(p.itemId)}`;
    case 'CALIBRATION_SENT': return `Sent for calibration: ${itemCode(p.itemId)}`;
    case 'RESERVATION_CREATED': return `Reserved ${itemCode(p.itemId)} for ${p.jobCode || 'any job'}`;
    case 'RESERVATION_RELEASED': return `Released reservation #${p.id}`;
    case 'EXPLANATION_ADDED': return `Explanation added for ${itemCode(state.data.loans.find((l) => l.id === p.loanId)?.itemId)}`;
    case 'USER_SEEN': return `${userName(p.userId)} at the window`;
    case 'USER_SHIFT_END': return `${userName(p.userId)} marked off shift`;
    case 'JOB_RECORDED': return `Job recorded: ${p.code}`;
    case 'ITEM_CREATED': return `Item added: ${p.code}`;
    case 'USER_CREATED': return `User added: ${p.name}`;
    default: return event.type.replaceAll('_', ' ').toLowerCase();
  }
}

function statusPill(item) {
  if (item.kind === 'gauge') {
    if (item.status === 'issued') return pill('Issued', 'info');
    if (item.status === 'reserved') return pill('Reserved', 'purple');
    if (item.status === 'quarantined') return pill('Quarantined', 'bad');
    if (item.status === 'out_for_calibration') return pill('Out for calibration', 'warn');
    return pill('Available', 'ok');
  }
  const minQty = Number(item.minQty || 0);
  if (item.qtyOnHand <= 0) return pill('Out of stock', 'bad');
  if (minQty && item.qtyOnHand <= minQty) return pill(`Low: ${item.qtyOnHand} (min ${minQty})`, 'warn');
  return pill(`On hand: ${item.qtyOnHand}${minQty ? ` / min ${minQty}` : ''}`, 'ok');
}

function calibrationPill(item) {
  if (item.kind !== 'gauge') return pill('n/a');
  switch (item.calibrationState) {
    case 'expired': return pill(`Expired ${item.calibrationDueAt}`, 'bad');
    case 'failed': return pill('FAILED — quarantined', 'bad');
    case 'due_soon': return pill(`Due ${item.calibrationDueAt}`, 'warn');
    case 'ok': return pill(`OK ${item.calibrationDueAt}`, 'ok');
    default: return pill('Unknown');
  }
}

function renderInventory() {
  const query = state.invSearch.trim().toLowerCase();
  const items = state.data.items.filter((item) => {
    if (state.invKind !== 'all' && item.kind !== state.invKind) return false;
    if (!query) return true;
    return [item.code, item.serial, item.name, ...(item.aliases || []), item.location]
      .some((value) => String(value || '').toLowerCase().includes(query));
  });

  const rows = items.map((item) => {
    const reservation = item.activeReservations.length
      ? `<span class="sub">Reserved: ${escapeHtml(item.activeReservations.map((r) => r.jobCode || 'any job').join(', '))}</span>`
      : '';
    return `<tr>
      <td><b>${escapeHtml(item.code)}</b>${item.serial ? `<span class="sub">Serial ${escapeHtml(item.serial)}</span>` : ''}</td>
      <td>${escapeHtml(item.name)}${reservation}</td>
      <td>${item.kind === 'gauge' ? pill('Gauge', 'info') : pill('Tool')}</td>
      <td>${statusPill(item)}</td>
      <td>${item.kind === 'tool' ? `Issued: ${item.qtyIssued} · Scrapped: ${item.qtyScrapped}` : '—'}</td>
      <td>${calibrationPill(item)}</td>
      <td>${escapeHtml(item.location || '—')}<span class="sub">${escapeHtml((item.aliases || []).join(', '))}</span></td>
    </tr>`;
  }).join('');

  $('#inventoryTable').innerHTML = `
    <thead><tr><th>Code</th><th>Description</th><th>Type</th><th>Status</th><th>Movement</th><th>Calibration</th><th>Location / aliases</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7">No matching items.</td></tr>'}</tbody>`;
}

function renderCalibration() {
  const gauges = state.data.items.filter((item) => item.kind === 'gauge');
  const canCalibrate = hasRole('quality');
  const canViewJobs = hasRole('quality') || hasRole('supervisor');
  const rows = gauges.map((item) => {
    const actions = [];
    if (canCalibrate) {
      actions.push(`<button class="small" data-action="pass" data-id="${escapeHtml(item.id)}">Record pass</button>`);
      actions.push(`<button class="small warn" data-action="fail" data-id="${escapeHtml(item.id)}">Fail</button>`);
    }
    if (canViewJobs) {
      actions.push(`<button class="small ghost" data-action="jobs" data-id="${escapeHtml(item.id)}">Jobs touched</button>`);
    }
    return `<tr>
      <td><b>${escapeHtml(item.code)}</b><span class="sub">${escapeHtml(item.serial || '')}</span></td>
      <td>${escapeHtml(item.name)}</td>
      <td>${calibrationPill(item)}</td>
      <td>${escapeHtml(item.lastCalibratedAt || '—')}</td>
      <td>${statusPill(item)}</td>
      <td><div class="row-actions">${actions.join('') || '<span class="muted">—</span>'}</div></td>
    </tr>`;
  }).join('');

  $('#calibrationTable').innerHTML = `
    <thead><tr><th>Gauge</th><th>Description</th><th>Calibration</th><th>Last pass</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>${rows}</tbody>`;

  if (state.selectedGauge) {
    const item = state.data.items.find((i) => i.id === state.selectedGauge);
    if (item) $('#affectedGauge').textContent = item.code;
  }
}

function showAffected(itemId, affected) {
  const item = state.data.items.find((i) => i.id === itemId);
  $('#affectedGauge').textContent = item?.code || itemId;
  const jobs = affected?.jobs || [];
  $('#affectedJobs').innerHTML = jobs.length
    ? jobs.map((job) => `<span class="job-chip">${escapeHtml(job)}</span>`).join('')
    : '<span class="muted">No recorded issues since the last calibration pass.</span>';
  $('#affectedSummary').textContent = affected
    ? `${affected.issueCount} issue event(s) since event #${affected.sinceSeq || 0}. ${affected.unrecordedCount} without a job code — treat as suspect.`
    : '';
  $('#affectedCard').hidden = false;
}

function populateSelect(select, options, placeholder) {
  const previous = select.value;
  select.innerHTML = `${placeholder ? `<option value="">${escapeHtml(placeholder)}</option>` : ''}${options.map(([value, label]) =>
    `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`
  ).join('')}`;
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
}

function renderReservations() {
  const gauges = state.data.items.filter((item) => item.kind === 'gauge' && item.calibrationState !== 'expired');
  populateSelect($('#reserveItem'), gauges.map((item) => [item.id, `${item.code} — ${item.name}`]), '');
  populateSelect($('#reserveUser'), state.data.users.filter((u) => u.active).map((u) => [u.id, u.name]), 'Any operator');
  populateSelect($('#offShiftUser'), state.data.users.filter((u) => u.active && u.roles.includes('operator')).map((u) => [u.id, u.name]), 'Choose operator');
  if (!$('#reserveUntil').value) $('#reserveUntil').value = tomorrow();

  const canRelease = hasRole('keeper') || hasRole('supervisor');
  const rows = state.data.reservations.map((r) => {
    const item = state.data.items.find((i) => i.id === r.itemId);
    const active = !r.releasedAt;
    return `<tr>
      <td><b>${escapeHtml(item?.code || r.itemId)}</b><span class="sub">${escapeHtml(item?.name || '')}</span></td>
      <td>${escapeHtml(r.jobCode || 'Any job')}</td>
      <td>${escapeHtml(r.forUserId ? userName(r.forUserId) : 'Any operator')}</td>
      <td>${escapeHtml(r.until || '—')}</td>
      <td>${escapeHtml(r.note || '—')}<span class="sub">by ${escapeHtml(userName(r.createdBy))} · ${escapeHtml(formatTime(r.createdAt, true))}</span></td>
      <td>${active ? pill('Active', 'purple') : pill('Released', 'ok')}</td>
      <td>${active && canRelease ? `<button class="small warn" data-release="${escapeHtml(r.id)}">Release</button>` : '—'}</td>
    </tr>`;
  }).join('');

  $('#reservationTable').innerHTML = `
    <thead><tr><th>Gauge</th><th>Job</th><th>For</th><th>Until</th><th>Note</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7">No reservations.</td></tr>'}</tbody>`;
}

function renderReconciliation() {
  const open = state.data.loans.filter((loan) => loan.status === 'open' && loan.returnedQty < loan.qty);
  const rows = open.map((loan) => {
    const flags = [];
    if (loan.flagReason) flags.push(pill(loan.flagReason, 'bad'));
    if (loan.explanation) flags.push(pill('Explained', 'warn'));
    return `<tr>
      <td><b>${escapeHtml(loan.itemCode)}</b><span class="sub">${escapeHtml(loan.itemName)}</span></td>
      <td>${escapeHtml(loan.borrowerName)}<span class="sub">${loan.borrowerActive ? '' : 'Inactive'} ${loan.borrowerOnShift ? '' : 'Off shift'}</span></td>
      <td>${escapeHtml(loan.jobCode || '—')}</td>
      <td>${formatTime(loan.issuedAt, true)}<span class="sub">${loan.ageHours}h open</span></td>
      <td>${loan.qty > 1 ? `${loan.returnedQty || 0} / ${loan.qty} returned` : '1 item'}</td>
      <td>${flags.join(' ') || pill('Normal', 'ok')}${loan.explanation ? `<span class="sub">${escapeHtml(loan.explanation)}</span>` : ''}</td>
      <td><button class="small" data-loan="${escapeHtml(loan.id)}">${loan.explanation ? 'Edit note' : 'Explain'}</button></td>
    </tr>`;
  }).join('');

  $('#loanTable').innerHTML = `
    <thead><tr><th>Item</th><th>Borrower</th><th>Job</th><th>Issued</th><th>Qty</th><th>Flags</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7">Everything is back. No open loans.</td></tr>'}</tbody>`;
}

async function loadAuditEvents() {
  const text = await api('/api/audit/export?format=json', { raw: true });
  const parsed = JSON.parse(text);
  state.auditEvents = parsed.events || [];
  renderAudit();
}

function renderAudit() {
  const audit = state.data.audit;
  $('#auditStatus').className = `audit-status ${audit.ok ? 'ok' : 'bad'}`;
  $('#auditStatus').textContent = audit.ok
    ? `Chain OK · ${audit.count} append-only events · last hash ${audit.lastHash.slice(0, 16)}… · ${audit.logPath}`
    : `AUDIT CHAIN FAILED: ${audit.errors.join('; ')}`;

  const events = state.auditEvents || [];
  const rows = events.map((event) => `<tr>
    <td>#${event.seq}</td>
    <td>${escapeHtml(formatTime(event.ts, true))}</td>
    <td>${escapeHtml(event.type.replaceAll('_', ' '))}</td>
    <td>${escapeHtml(userName(event.actor))}</td>
    <td>${escapeHtml(JSON.stringify(event.payload))}</td>
    <td class="sub">${escapeHtml(event.hash.slice(0, 16))}…</td>
  </tr>`).join('');
  $('#auditTable').innerHTML = `
    <thead><tr><th>Seq</th><th>Time</th><th>Event</th><th>Actor</th><th>Payload</th><th>Hash</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6">Loading audit events…</td></tr>'}</tbody>`;
}

async function downloadAudit(format) {
  try {
    const text = await api(`/api/audit/export?format=${format}`, { raw: true });
    const blob = new Blob([text], { type: format === 'csv' ? 'text/csv' : 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tool-room-audit-${new Date().toISOString().slice(0, 10)}.${format}`;
    link.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    showToast(error.message, 'bad');
  }
}

function toggleItemFields() {
  const kind = $('#newItemKind').value;
  $('#openingQtyWrap').hidden = kind !== 'tool';
  $('#calDueWrap').hidden = kind !== 'gauge';
}

function renderAdmin() {
  const canAddUser = hasRole('admin');
  const canAddItem = hasRole('keeper');
  const userForm = $('#userForm');
  const itemForm = $('#itemForm');
  userForm.querySelectorAll('input, select, button').forEach((el) => { el.disabled = !canAddUser; });
  itemForm.querySelectorAll('input, select, button').forEach((el) => { el.disabled = !canAddItem; });
  userForm.style.opacity = canAddUser ? '1' : '.5';
  itemForm.style.opacity = canAddItem ? '1' : '.5';
  toggleItemFields();
}

document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  toggleItemFields();
  if (state.token) {
    loadState().catch(() => showLogin('Sign in to continue.'));
  } else {
    showLogin();
  }
});

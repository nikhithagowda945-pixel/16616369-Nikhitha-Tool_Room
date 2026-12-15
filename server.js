'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  Store,
  normalizeCode,
  normalizeName,
  hashPin,
  verifyPin,
  newId
} = require('./lib/store');

const store = new Store();
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const sessions = new Map();

const REVERSIBLE = new Set(['ISSUE_GAUGE', 'RETURN_GAUGE', 'ISSUE_TOOL', 'RETURN_TOOL']);
const ROLES = new Set(['keeper', 'supervisor', 'quality', 'admin', 'operator']);

function send(res, status, body, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function sendRaw(res, status, body, contentType, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function getToken(req) {
  const header = String(req.headers.authorization || '');
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return String(req.headers['x-session-token'] || '').trim();
}

function auth(req) {
  const token = getToken(req);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  const user = store.state.users.get(session.userId);
  if (!user || !user.active) return null;
  return { token, session, user };
}

function requireAuth(req, res, roles) {
  const ctx = auth(req);
  if (!ctx) {
    send(res, 401, { ok: false, error: 'Sign in with badge/name and PIN.' });
    return null;
  }
  if (roles && roles.length && !hasRole(ctx.user, roles)) {
    send(res, 403, { ok: false, error: `Requires role: ${roles.join(' or ')}.` });
    return null;
  }
  return ctx;
}

function hasRole(user, roles) {
  if (!user) return false;
  if (user.roles.includes('admin')) return true;
  return roles.some((role) => user.roles.includes(role));
}

function publicUser(user) {
  return store.userView(user);
}

function sessionView(ctx) {
  if (!ctx) return null;
  const borrower = store.state.users.get(ctx.session.borrowerId);
  return {
    borrowerId: ctx.session.borrowerId || null,
    borrowerName: borrower?.name || null,
    borrowerActive: borrower?.active ?? null,
    borrowerOnShift: borrower?.onShift ?? null,
    jobCode: ctx.session.jobCode || '',
    toolMode: ctx.session.toolMode || 'issue',
    qty: Number(ctx.session.qty || 1),
    returnCondition: ctx.session.returnCondition || 'good',
    pendingItemId: ctx.session.pendingItemId || null
  };
}

function authPayload(ctx, extra = {}) {
  return { ...extra, session: sessionView(ctx), me: publicUser(ctx.user) };
}

function findUsers(query) {
  const q = String(query || '').trim();
  const nq = normalizeName(q);
  const nc = normalizeCode(q);
  const users = [...store.state.users.values()];
  if (!q) return [];
  const byBadge = users.filter((u) => normalizeCode(u.badge) === nc);
  if (byBadge.length) return byBadge;
  const byName = users.filter((u) => normalizeName(u.name) === nq);
  if (byName.length) return byName;
  if (nq.length < 2) return [];
  return users.filter((u) => normalizeName(u.name).includes(nq) || normalizeCode(u.badge).includes(nc));
}

function exactUser(query) {
  const q = String(query || '').trim();
  return findUsers(q).find(
    (u) => normalizeCode(u.badge) === normalizeCode(q) || normalizeName(u.name) === normalizeName(q)
  ) || null;
}

function findItem(query) {
  const q = String(query || '').trim();
  const key = normalizeCode(q);
  if (!key) return null;
  const id = store.state.aliases.get(key);
  if (id) return store.state.items.get(id) || null;
  if (key.length < 3) return null;
  return [...store.state.items.values()].find(
    (item) => [item.code, item.serial, ...(item.aliases || [])]
      .some((alias) => normalizeCode(alias).includes(key))
  ) || null;
}

function findJob(query) {
  const q = String(query || '').trim();
  const key = normalizeCode(q);
  if (!key) return null;
  for (const job of store.state.jobs.values()) {
    const jobKey = normalizeCode(job.code);
    if (jobKey === key || (key.length >= 4 && jobKey.startsWith(key))) return job.code;
  }
  if (/^(J|WO|WORK|WORKORDER)[-\s]?[A-Z0-9]/i.test(q)) return q.toUpperCase();
  return null;
}

function looksLikeJob(query) {
  return /^(J|WO|WORK|WORKORDER)[-\s]?[A-Z0-9]/i.test(String(query || '').trim()) || Boolean(findJob(query));
}

function classify(input) {
  const q = String(input || '').trim();
  const user = exactUser(q);
  if (user) return { kind: 'user', user };

  const item = findItem(q);
  if (item) return { kind: 'item', item };

  const job = findJob(q);
  if (job) return { kind: 'job', jobCode: job };

  const users = findUsers(q);
  if (users.length === 1) return { kind: 'user', user: users[0] };
  if (users.length > 1) return { kind: 'ambiguous', candidates: users.map(publicUser) };
  return { kind: 'unknown' };
}

function reservationLabel(reservation) {
  const user = reservation.forUserId ? store.state.users.get(reservation.forUserId) : null;
  const parts = [reservation.jobCode || 'any job', user ? user.name : 'any operator'];
  if (reservation.until) parts.push(`until ${reservation.until}`);
  return parts.join(' / ');
}

function reservationBlock(item, borrower, jobCode) {
  const active = store.activeReservations(item.id);
  if (!active.length) return null;
  for (const reservation of active) {
    const job = String(jobCode || '').trim().toUpperCase();
    const resJob = String(reservation.jobCode || '').trim().toUpperCase();
    const jobMismatch = reservation.jobCode && normalizeCode(resJob) !== normalizeCode(job) &&
      !(normalizeCode(job).length >= 4 && normalizeCode(resJob).startsWith(normalizeCode(job)));
    const userMismatch = reservation.forUserId && borrower && reservation.forUserId !== borrower.id;
    if (!reservation.jobCode && !reservation.forUserId) return reservation;
    if (jobMismatch || userMismatch) return reservation;
  }
  return null;
}

function rejectIssue(ctx, item, reason, message, input = '') {
  store.append('ISSUE_REJECTED', {
    itemId: item?.id || null,
    reason,
    message,
    input,
    borrowerId: ctx.session.borrowerId || null,
    jobCode: ctx.session.jobCode || ''
  }, ctx.user.id);
  return { ok: false, code: reason, message };
}

function dueWarning(item) {
  const state = store.calibrationState(item);
  if (state === 'due_soon') return ` Calibration due ${item.calibrationDueAt}.`;
  return '';
}

function issueGauge(ctx, item) {
  const borrower = store.state.users.get(ctx.session.borrowerId);
  const jobCode = String(ctx.session.jobCode || '').trim().toUpperCase();
  if (!borrower) return { ok: false, message: 'Scan the operator badge (or type their name) first.' };
  if (!borrower.active) {
    return rejectIssue(ctx, item, 'INACTIVE_BORROWER', `HARD BLOCK: ${borrower.name} is inactive/left. Issue not allowed.`);
  }
  if (item.calibrationFailedAt || item.status === 'quarantined') {
    return rejectIssue(ctx, item, 'QUARANTINED', `HARD BLOCK: ${item.code} failed calibration and is quarantined.`);
  }
  if (item.status === 'out_for_calibration') {
    return rejectIssue(ctx, item, 'OUT_FOR_CALIBRATION', `BLOCKED: ${item.code} is sent out for calibration.`);
  }
  if (store.calibrationState(item) === 'expired') {
    return rejectIssue(ctx, item, 'EXPIRED_GAUGE', `HARD BLOCK: ${item.code} calibration expired ${item.calibrationDueAt}. Quality policy forbids issue.`);
  }
  const reservation = reservationBlock(item, borrower, jobCode);
  if (reservation) {
    return rejectIssue(ctx, item, 'RESERVED', `BLOCKED: ${item.code} is reserved (${reservationLabel(reservation)}).`);
  }
  if (!jobCode) {
    ctx.session.pendingItemId = item.id;
    return { ok: false, needsJob: true, message: `${item.code} ready. Scan the job code now to complete the issue.` };
  }

  const loanId = newId('L');
  const event = store.append('ISSUE_GAUGE', {
    itemId: item.id,
    loanId,
    borrowerId: borrower.id,
    jobCode
  }, ctx.user.id);
  ctx.session.pendingItemId = null;
  return {
    ok: true,
    message: `Issued ${item.code} to ${borrower.name} for ${jobCode}.${dueWarning(item)}`,
    eventSeq: event.seq
  };
}

function returnGauge(ctx, item, loan) {
  const event = store.append('RETURN_GAUGE', {
    itemId: item.id,
    loanId: loan.id,
    borrowerId: loan.borrowerId,
    condition: 'good'
  }, ctx.user.id);
  const borrower = store.state.users.get(loan.borrowerId);
  return {
    ok: true,
    message: `Returned ${item.code} from ${borrower?.name || 'unknown'}${loan.jobCode ? ` (${loan.jobCode})` : ''}.`,
    eventSeq: event.seq
  };
}

function issueTool(ctx, item) {
  const borrower = store.state.users.get(ctx.session.borrowerId);
  const qty = Math.max(1, Math.min(999, Number(ctx.session.qty || 1)));
  const jobCode = String(ctx.session.jobCode || '').trim().toUpperCase();
  if (!borrower) return { ok: false, message: 'Scan the operator badge (or type their name) first.' };
  if (!borrower.active) {
    return rejectIssue(ctx, item, 'INACTIVE_BORROWER', `HARD BLOCK: ${borrower.name} is inactive/left. Issue not allowed.`);
  }
  if (item.qtyOnHand < qty) {
    return rejectIssue(ctx, item, 'OUT_OF_STOCK', `BLOCKED: only ${item.qtyOnHand} ${item.code} on hand; tried to issue ${qty}.`);
  }
  const loanId = newId('L');
  const event = store.append('ISSUE_TOOL', {
    itemId: item.id,
    loanId,
    borrowerId: borrower.id,
    jobCode,
    qty
  }, ctx.user.id);
  return {
    ok: true,
    message: `Issued ${qty} × ${item.code} to ${borrower.name}${jobCode ? ` for ${jobCode}` : ''}.`,
    eventSeq: event.seq
  };
}

function returnTool(ctx, item) {
  const qty = Math.max(1, Math.min(999, Number(ctx.session.qty || 1)));
  const condition = ctx.session.returnCondition === 'worn' ? 'worn' : 'good';
  const loans = [...store.state.loans.values()];
  const loan = loans.find(
    (l) => l.itemId === item.id && l.status === 'open' && l.returnedQty < l.qty &&
      (!ctx.session.borrowerId || l.borrowerId === ctx.session.borrowerId)
  ) || store.findOpenLoan(item.id);

  const borrowerId = loan?.borrowerId || ctx.session.borrowerId || null;
  if (!borrowerId) return { ok: false, message: 'Scan the operator badge first, or issue this tool before returning it.' };

  const event = store.append('RETURN_TOOL', {
    itemId: item.id,
    loanId: loan?.id || null,
    borrowerId,
    qty,
    condition,
    unmatched: !loan
  }, ctx.user.id);
  return {
    ok: true,
    message: `${condition === 'worn' ? 'Scrapped' : 'Returned'} ${qty} × ${item.code}${loan ? '' : ' (unmatched return)'}.`,
    eventSeq: event.seq
  };
}

function handleItemScan(ctx, item) {
  if (item.kind === 'gauge') {
    const open = store.findOpenLoan(item.id);
    if (open) return returnGauge(ctx, item, open);
    return issueGauge(ctx, item);
  }
  if (ctx.session.toolMode === 'return') return returnTool(ctx, item);
  return issueTool(ctx, item);
}

function handleScan(ctx, input) {
  const q = String(input || '').trim();
  if (!q) return { ok: false, message: 'Empty scan.' };
  const cls = classify(q);

  if (cls.kind === 'ambiguous') {
    return {
      ok: false,
      code: 'AMBIGUOUS_USER',
      message: `More than one person matches "${q}". Scan their badge or pick a name.`,
      candidates: cls.candidates
    };
  }

  if (cls.kind === 'user') {
    ctx.session.borrowerId = cls.user.id;
    ctx.session.pendingItemId = null;
    if (!cls.user.active) {
      return { ok: true, message: `${cls.user.name} selected but INACTIVE — issues are blocked.` };
    }
    if (!cls.user.onShift) store.append('USER_SEEN', { userId: cls.user.id }, ctx.user.id);
    return { ok: true, message: `Operator: ${cls.user.name}${cls.user.onShift ? '' : ' (on shift)'}.` };
  }

  if (cls.kind === 'job') {
    const jobCode = cls.jobCode;
    if (ctx.session.pendingItemId) {
      const item = store.state.items.get(ctx.session.pendingItemId);
      if (!item) {
        ctx.session.pendingItemId = null;
        return { ok: false, message: 'Pending item no longer exists.' };
      }
      ctx.session.jobCode = jobCode;
      return issueGauge(ctx, item);
    }
    ctx.session.jobCode = jobCode;
    if (!store.state.jobs.has(normalizeCode(jobCode))) {
      store.append('JOB_RECORDED', { code: jobCode }, ctx.user.id);
    }
    return { ok: true, message: `Job set to ${jobCode}.` };
  }

  if (cls.kind === 'item') {
    return handleItemScan(ctx, cls.item);
  }

  if (ctx.session.pendingItemId && q.length >= 3) {
    ctx.session.jobCode = q.toUpperCase();
    if (!store.state.jobs.has(normalizeCode(q))) store.append('JOB_RECORDED', { code: q.toUpperCase() }, ctx.user.id);
    const item = store.state.items.get(ctx.session.pendingItemId);
    return issueGauge(ctx, item);
  }

  return { ok: false, message: `No match for "${q}". Scan a badge, name, item code/serial, or job code.` };
}

function canReverse(event) {
  if (!event || !REVERSIBLE.has(event.type) || store.state.reversedSeqs.has(event.seq)) return false;
  const loan = event.type === 'RETURN_GAUGE'
    ? store.state.loans.get(event.payload.loanId) || store.findLoanByReturnSeq(event.seq)
    : store.state.loans.get(event.payload.loanId);
  if (event.type === 'ISSUE_GAUGE' || event.type === 'ISSUE_TOOL') return Boolean(loan && loan.status === 'open');
  if (event.type === 'RETURN_GAUGE') return Boolean(loan && loan.status === 'returned');
  if (event.type === 'RETURN_TOOL') {
    if (!event.payload.loanId) return true;
    return Boolean(loan);
  }
  return false;
}

function undo(ctx) {
  const original = [...store.events].reverse().find(
    (event) => event.actor === ctx.user.id && canReverse(event)
  );
  if (!original) return { ok: false, message: 'No reversible scan by this user to undo.' };
  store.append('CORRECTION', { reverses: original.seq, reason: 'Undo last scan' }, ctx.user.id);
  const labels = {
    ISSUE_GAUGE: 'gauge issue',
    RETURN_GAUGE: 'gauge return',
    ISSUE_TOOL: 'tool issue',
    RETURN_TOOL: 'tool return'
  };
  return { ok: true, message: `Undid ${labels[original.type]} #${original.seq}. Correction #... recorded.` };
}

function recentEvents(limit = 12) {
  return [...store.events]
    .slice(-limit)
    .reverse()
    .map((event) => ({
      seq: event.seq,
      ts: event.ts,
      type: event.type,
      actor: event.actor,
      actorName: store.state.users.get(event.actor)?.name || (event.actor === 'system' ? 'System' : event.actor),
      payload: event.payload,
      hash: event.hash
    }));
}

function csvCell(value) {
  const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
  } catch {
    return send(res, 400, { ok: false, error: 'Bad path' });
  }
  const full = path.resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== PUBLIC_DIR) {
    return send(res, 403, { ok: false, error: 'Forbidden' });
  }
  let file = full;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, 'index.html');
  const ext = path.extname(file).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
  };
  sendRaw(res, 200, fs.readFileSync(file), types[ext] || 'application/octet-stream');
}

async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const p = url.pathname;

  if (p === '/api/health' && method === 'GET') {
    return send(res, 200, { ok: true, audit: store.verify(), serverTime: new Date().toISOString() });
  }

  if (p === '/api/login' && method === 'POST') {
    const body = await readJson(req);
    const candidates = findUsers(body.badgeOrName || body.badge || body.name);
    const user = candidates.find((u) => !u.roles.includes('operator') && verifyPin(body.pin, u.pinHash));
    if (!user) return send(res, 401, { ok: false, error: 'Badge/name or PIN not recognised.' });
    const token = crypto.randomBytes(24).toString('hex');
    const ctx = { token, user, session: {
      userId: user.id,
      borrowerId: null,
      jobCode: '',
      toolMode: 'issue',
      qty: 1,
      returnCondition: 'good',
      pendingItemId: null
    } };
    sessions.set(token, ctx.session);
    return send(res, 200, { ok: true, token, user: publicUser(user), session: sessionView(ctx) });
  }

  const ctx = requireAuth(req, res);
  if (!ctx) return;

  if (p === '/api/me' && method === 'GET') {
    return send(res, 200, { ok: true, ...authPayload(ctx) });
  }

  if (p === '/api/logout' && method === 'POST') {
    sessions.delete(ctx.token);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/state' && method === 'GET') {
    return send(res, 200, {
      ok: true,
      ...store.snapshot(),
      recentEvents: recentEvents(12),
      ...authPayload(ctx)
    });
  }

  if (p === '/api/session' && method === 'POST') {
    const body = await readJson(req);
    const s = ctx.session;
    if (Object.prototype.hasOwnProperty.call(body, 'borrowerId')) {
      if (body.borrowerId && !store.state.users.get(body.borrowerId)) {
        return send(res, 400, { ok: false, error: 'Unknown borrower.' });
      }
      s.borrowerId = body.borrowerId || null;
      s.pendingItemId = null;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'jobCode')) {
      const jobCode = String(body.jobCode || '').trim().toUpperCase();
      s.jobCode = jobCode;
      if (jobCode && !store.state.jobs.has(normalizeCode(jobCode))) {
        store.append('JOB_RECORDED', { code: jobCode }, ctx.user.id);
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'toolMode')) {
      if (!['issue', 'return'].includes(body.toolMode)) return send(res, 400, { ok: false, error: 'Bad tool mode.' });
      s.toolMode = body.toolMode;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'qty')) {
      const qty = Number(body.qty);
      if (!Number.isFinite(qty) || qty < 1 || qty > 999) return send(res, 400, { ok: false, error: 'Quantity must be 1-999.' });
      s.qty = Math.round(qty);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'returnCondition')) {
      if (!['good', 'worn'].includes(body.returnCondition)) return send(res, 400, { ok: false, error: 'Bad return condition.' });
      s.returnCondition = body.returnCondition;
    }
    if (body.clearPending) s.pendingItemId = null;
    return send(res, 200, { ok: true, session: sessionView(ctx) });
  }

  if (p === '/api/scan' && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['keeper', 'supervisor', 'admin']);
    if (!roleCtx) return;
    const body = await readJson(req);
    const result = handleScan(roleCtx, body.input);
    return send(res, 200, { ...result, session: sessionView(roleCtx) });
  }

  if (p === '/api/undo' && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['keeper', 'supervisor', 'admin']);
    if (!roleCtx) return;
    return send(res, 200, { ...undo(roleCtx), session: sessionView(roleCtx) });
  }

  if (p === '/api/reservations' && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['keeper', 'supervisor', 'admin']);
    if (!roleCtx) return;
    const body = await readJson(req);
    const item = store.state.items.get(body.itemId) || findItem(body.itemCode || body.query);
    if (!item || item.kind !== 'gauge') return send(res, 400, { ok: false, error: 'Pick a gauge to reserve.' });
    if (item.status === 'issued' || item.status === 'quarantined' || item.status === 'out_for_calibration' || store.calibrationState(item) === 'expired') {
      return send(res, 400, { ok: false, error: 'That gauge cannot be reserved in its current state.' });
    }
    if (store.activeReservations(item.id).length) {
      return send(res, 400, { ok: false, error: 'That gauge already has an active reservation.' });
    }
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const until = body.until || tomorrow.toISOString().slice(0, 10);
    const jobCode = String(body.jobCode || '').trim().toUpperCase();
    if (jobCode && !store.state.jobs.has(normalizeCode(jobCode))) {
      store.append('JOB_RECORDED', { code: jobCode }, ctx.user.id);
    }
    const event = store.append('RESERVATION_CREATED', {
      id: newId('R'),
      itemId: item.id,
      jobCode,
      forUserId: body.forUserId || null,
      until: String(until).slice(0, 10),
      note: String(body.note || '')
    }, ctx.user.id);
    return send(res, 200, { ok: true, message: `${item.code} reserved.`, eventSeq: event.seq });
  }

  const releaseMatch = p.match(/^\/api\/reservations\/([^/]+)\/release$/);
  if (releaseMatch && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['keeper', 'supervisor', 'admin']);
    if (!roleCtx) return;
    const reservation = store.state.reservations.get(decodeURIComponent(releaseMatch[1]));
    if (!reservation || reservation.releasedAt) return send(res, 400, { ok: false, error: 'Reservation not active.' });
    store.append('RESERVATION_RELEASED', { id: reservation.id }, ctx.user.id);
    return send(res, 200, { ok: true, message: 'Reservation released.' });
  }

  const calibMatch = p.match(/^\/api\/calibration\/([^/]+)\/(pass|fail)$/);
  if (calibMatch && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['quality', 'admin']);
    if (!roleCtx) return;
    const item = store.state.items.get(decodeURIComponent(calibMatch[1]));
    if (!item || item.kind !== 'gauge') return send(res, 400, { ok: false, error: 'Pick a gauge.' });
    const body = await readJson(req);
    if (calibMatch[2] === 'pass') {
      const nextDueAt = String(body.nextDueAt || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDueAt)) return send(res, 400, { ok: false, error: 'Enter the next due date.' });
      const event = store.append('CALIBRATION_PASS', {
        itemId: item.id,
        nextDueAt,
        certRef: String(body.certRef || ''),
        note: String(body.note || '')
      }, ctx.user.id);
      return send(res, 200, { ok: true, message: `${item.code} calibration recorded. Next due ${nextDueAt}.`, eventSeq: event.seq });
    }
    const affected = store.affectedJobs(item.id);
    const event = store.append('CALIBRATION_FAIL', {
      itemId: item.id,
      note: String(body.note || ''),
      affectedJobs: affected.jobs
    }, ctx.user.id);
    return send(res, 200, {
      ok: true,
      message: `${item.code} FAILED calibration and is quarantined.`,
      affected,
      eventSeq: event.seq
    });
  }

  const affectedMatch = p.match(/^\/api\/gauges\/([^/]+)\/affected-jobs$/);
  if (affectedMatch && method === 'GET') {
    const roleCtx = requireAuth(req, res, ['quality', 'supervisor', 'admin']);
    if (!roleCtx) return;
    return send(res, 200, { ok: true, ...store.affectedJobs(decodeURIComponent(affectedMatch[1])) });
  }

  if (p === '/api/reconciliation/explain' && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['keeper', 'supervisor', 'admin']);
    if (!roleCtx) return;
    const body = await readJson(req);
    const loan = store.state.loans.get(body.loanId);
    const note = String(body.note || '').trim();
    if (!loan) return send(res, 400, { ok: false, error: 'Unknown loan.' });
    if (!note) return send(res, 400, { ok: false, error: 'Explanation is required.' });
    const event = store.append('EXPLANATION_ADDED', { loanId: loan.id, note }, ctx.user.id);
    return send(res, 200, { ok: true, message: 'Explanation recorded.', eventSeq: event.seq });
  }

  const shiftEndMatch = p.match(/^\/api\/users\/([^/]+)\/shift-end$/);
  if (shiftEndMatch && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['supervisor', 'admin']);
    if (!roleCtx) return;
    const user = store.state.users.get(decodeURIComponent(shiftEndMatch[1]));
    if (!user) return send(res, 400, { ok: false, error: 'Unknown user.' });
    const event = store.append('USER_SHIFT_END', { userId: user.id }, ctx.user.id);
    return send(res, 200, { ok: true, message: `${user.name} marked off shift.`, eventSeq: event.seq });
  }

  if (p === '/api/users' && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['admin']);
    if (!roleCtx) return;
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    const badge = String(body.badge || '').trim();
    const pin = String(body.pin || '');
    const roles = Array.isArray(body.roles) ? body.roles.filter((r) => ROLES.has(r)) : [];
    if (!name || !badge || !pin || !roles.length) {
      return send(res, 400, { ok: false, error: 'Name, badge, PIN and at least one role are required.' });
    }
    if ([...store.state.users.values()].some((u) => normalizeCode(u.badge) === normalizeCode(badge))) {
      return send(res, 400, { ok: false, error: 'Badge already exists.' });
    }
    const event = store.append('USER_CREATED', {
      id: newId('U'),
      name,
      badge,
      roles,
      pinHash: hashPin(pin),
      active: body.active !== false
    }, ctx.user.id);
    return send(res, 200, { ok: true, message: `${name} added.`, eventSeq: event.seq });
  }

  if (p === '/api/items' && method === 'POST') {
    const roleCtx = requireAuth(req, res, ['keeper', 'admin']);
    if (!roleCtx) return;
    const body = await readJson(req);
    const kind = body.kind === 'gauge' ? 'gauge' : body.kind === 'tool' ? 'tool' : null;
    const code = String(body.code || '').trim();
    const name = String(body.name || '').trim();
    if (!kind || !code || !name) return send(res, 400, { ok: false, error: 'Kind, code and name are required.' });
    if (store.state.aliases.has(normalizeCode(code))) {
      return send(res, 400, { ok: false, error: 'That code/serial is already in use.' });
    }
    const rawAliases = Array.isArray(body.aliases) ? body.aliases : String(body.aliases || '').split(',');
    const aliases = rawAliases.map((a) => String(a).trim()).filter(Boolean);
    const qtyOnHand = Number(body.qtyOnHand || 0);
    if (kind === 'tool' && (!Number.isFinite(qtyOnHand) || qtyOnHand < 0)) {
      return send(res, 400, { ok: false, error: 'Enter a valid opening quantity.' });
    }
    const calibrationDueAt = kind === 'gauge' ? String(body.calibrationDueAt || '').slice(0, 10) : null;
    if (kind === 'gauge' && !/^\d{4}-\d{2}-\d{2}$/.test(calibrationDueAt)) {
      return send(res, 400, { ok: false, error: 'Enter the calibration due date.' });
    }
    const event = store.append('ITEM_CREATED', {
      id: newId('I'),
      kind,
      code,
      name,
      serial: String(body.serial || ''),
      aliases,
      location: String(body.location || ''),
      qtyOnHand,
      calibrationDueAt,
      lastCalibratedAt: kind === 'gauge' ? new Date().toISOString().slice(0, 10) : null
    }, ctx.user.id);
    return send(res, 200, { ok: true, message: `${code} added.`, eventSeq: event.seq });
  }

  if (p === '/api/audit/verify' && method === 'GET') {
    return send(res, 200, { ok: true, audit: store.verify() });
  }

  if (p === '/api/audit/export' && method === 'GET') {
    const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
    const filename = `tool-room-audit-${new Date().toISOString().slice(0, 10)}.${format}`;
    const headers = { 'Content-Disposition': `attachment; filename="${filename}"` };
    if (format === 'csv') {
      const rows = [
        ['seq', 'ts', 'type', 'actor', 'payload', 'prev', 'hash'].join(','),
        ...store.events.map((e) => [
          csvCell(e.seq), csvCell(e.ts), csvCell(e.type), csvCell(e.actor),
          csvCell(e.payload), csvCell(e.prev), csvCell(e.hash)
        ].join(','))
      ];
      return sendRaw(res, 200, rows.join('\r\n'), 'text/csv; charset=utf-8', headers);
    }
    return sendRaw(res, 200, JSON.stringify({ audit: store.verify(), events: store.events }, null, 2), 'application/json; charset=utf-8', headers);
  }

  return send(res, 404, { ok: false, error: 'Not found.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'Method not allowed.' });
    return serveStatic(req, res, url.pathname);
  } catch (error) {
    console.error('[server]', error);
    if (!res.headersSent) send(res, 500, { ok: false, error: error.message || 'Server error' });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  const audit = store.verify();
  console.log(`Tool Room Manager running at http://localhost:${PORT}`);
  console.log(`LAN: http://<this-pc-ip>:${PORT}`);
  console.log(`Audit log: ${store.events.length} events, chain ${audit.ok ? 'OK' : 'FAILED'}`);
  if (!audit.ok) console.error(audit.errors.join('\n'));
});

process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const LOG_FILE = path.join(DATA_DIR, 'events.log');
const ZERO_HASH = '0'.repeat(64);
const DAY_MS = 24 * 60 * 60 * 1000;

function normalizeCode(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeName(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sha256Hash(event) {
  const canonical = JSON.stringify({
    seq: event.seq,
    ts: event.ts,
    type: event.type,
    actor: event.actor,
    payload: event.payload,
    prev: event.prev
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPin(pin, stored) {
  try {
    const [salt, expected] = String(stored || '').split(':');
    if (!salt || !expected) return false;
    const actual = crypto.scryptSync(String(pin), salt, 32);
    const expectedBuf = Buffer.from(expected, 'hex');
    return actual.length === expectedBuf.length && crypto.timingSafeEqual(actual, expectedBuf);
  } catch {
    return false;
  }
}

function dateIn(days) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function parseDateOnly(value) {
  if (!value) return null;
  const text = String(value).slice(0, 10);
  const [y, m, d] = text.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

function newId(prefix) {
  return `${prefix}${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

class Store {
  constructor() {
    this.events = [];
    this.state = {
      users: new Map(),
      items: new Map(),
      aliases: new Map(),
      jobs: new Map(),
      loans: new Map(),
      reservations: new Map(),
      reversedSeqs: new Set()
    };
    this.load();
  }

  load() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, '', 'utf8');

    const raw = fs.readFileSync(LOG_FILE, 'utf8');
    const lines = raw.split(/\r?\n/);
    const goodLines = [];
    let malformedAt = -1;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (!Number.isInteger(event.seq) || event.seq !== this.events.length + 1) {
          throw new Error(`Sequence gap at line ${i + 1}`);
        }
        const computed = sha256Hash(event);
        if (computed !== event.hash) {
          throw new Error('AUDIT LOG TAMPER DETECTED: hash chain mismatch');
        }
        if (event.prev !== (this.events.at(-1)?.hash ?? ZERO_HASH)) {
          throw new Error('AUDIT LOG TAMPER DETECTED: previous hash mismatch');
        }
        this.events.push(event);
        this.apply(event);
        goodLines.push(line);
      } catch (error) {
        const isLastLine = lines.slice(i + 1).every((rest) => !rest.trim());
        if (!isLastLine || /TAMPER DETECTED|Sequence gap/.test(error.message)) throw error;
        malformedAt = i;
        break;
      }
    }

    if (malformedAt >= 0) {
      fs.writeFileSync(LOG_FILE, `${goodLines.join('\n')}\n`, 'utf8');
      console.warn(`Recovered from an incomplete write at line ${malformedAt + 1}.`);
    }

    if (!this.events.some((event) => event.type === 'SEED_COMPLETE')) this.seed();
  }

  append(type, payload, actor = 'system') {
    const event = {
      seq: this.events.length + 1,
      ts: new Date().toISOString(),
      type,
      actor,
      payload,
      prev: this.events.at(-1)?.hash ?? ZERO_HASH
    };
    event.hash = sha256Hash(event);
    const line = `${JSON.stringify(event)}\n`;

    const fd = fs.openSync(LOG_FILE, 'a');
    try {
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    this.events.push(event);
    this.apply(event);
    return event;
  }

  seed() {
    const append = (type, payload) => this.append(type, payload, 'system');
    const has = (type, predicate) => this.events.some((event) => event.type === type && predicate(event.payload));

    const users = [
      ['U-LAKSHMI', 'Lakshmi', 'B1001', ['keeper'], '1111', true],
      ['U-PRIYA', 'Priya (backup)', 'B1002', ['keeper'], '2222', true],
      ['U-RAMESH', 'Ramesh', 'B3001', ['supervisor'], '3333', true],
      ['U-DEVRAJ', 'Devraj', 'B2001', ['quality'], '4444', true],
      ['U-PRAKASH', 'Prakash', 'B4001', ['admin'], '5555', true],
      ['U-RAVI', 'Ravi', 'B-0101', ['operator'], '6001', true],
      ['U-MEENA', 'Meena', 'B-0102', ['operator'], '6002', true],
      ['U-KARTHIK', 'Karthik (left 2026-10-10)', 'B-0103', ['operator'], '6003', false]
    ];

    for (const [id, name, badge, roles, pin, active] of users) {
      if (has('USER_CREATED', (p) => p.id === id)) continue;
      append('USER_CREATED', { id, name, badge, roles, pinHash: hashPin(pin), active });
    }

    const gauges = [
      {
        id: 'I-G001', code: 'G-001', name: 'Vernier caliper 0-150 mm', serial: 'VC-2231',
        aliases: ['CAL-001', 'VC 2231'], due: dateIn(-2), last: dateIn(-190), location: 'Cabinet A1'
      },
      {
        id: 'I-G002', code: 'G-002', name: 'Micrometer 0-25 mm', serial: 'MM-0412',
        aliases: ['MIC-002', 'mm 0412'], due: dateIn(18), last: dateIn(-162), location: 'Cabinet A1'
      },
      {
        id: 'I-G003', code: 'G-003', name: 'Micrometer 25-50 mm', serial: 'MM-0413',
        aliases: ['MIC-003'], due: dateIn(0), last: dateIn(-180), location: 'Cabinet A1'
      },
      {
        id: 'I-G004', code: 'G-004', name: 'Bore gauge 18-35 mm', serial: 'BG-0077',
        aliases: ['BORE-004'], due: dateIn(1), last: dateIn(-179), location: 'Cabinet A2'
      },
      {
        id: 'I-G005', code: 'G-005', name: 'Height gauge 300 mm', serial: 'HG-0150',
        aliases: ['HT-005'], due: dateIn(40), last: dateIn(-140), location: 'Cabinet A2'
      },
      {
        id: 'I-G007', code: 'G-007', name: 'Dial indicator 0.01 mm', serial: 'DI-0932',
        aliases: ['DIAL-007'], due: dateIn(25), last: dateIn(-155), location: 'Cabinet A1'
      }
    ];

    for (const g of gauges) {
      if (has('ITEM_CREATED', (p) => p.id === g.id)) continue;
      append('ITEM_CREATED', {
        id: g.id,
        kind: 'gauge',
        code: g.code,
        name: g.name,
        serial: g.serial,
        aliases: g.aliases,
        location: g.location,
        calibrationDueAt: g.due,
        lastCalibratedAt: g.last
      });
    }

    // T-101 starts at 14 so that the seeded issue of 2 leaves Stock: 12.
    const tools = [
      ['I-T101', 'T-101', 'Carbide drill 8.0 mm', 'CD-8.0', 14, 4],
      ['I-T102', 'T-102', 'End mill 10 mm, 4 flute', 'EM-10', 6, 3],
      ['I-T103', 'T-103', 'Insert CNMG 120408 (pcs)', 'CNMG-120408', 40, 20],
      ['I-T104', 'T-104', 'Tap M10 x 1.5', 'TAP-M10', 3, 2]
    ];

    for (const [id, code, name, alias, qtyOnHand, minQty] of tools) {
      if (has('ITEM_CREATED', (p) => p.id === id)) continue;
      append('ITEM_CREATED', {
        id,
        kind: 'tool',
        code,
        name,
        aliases: [alias],
        location: 'Tool cupboard B',
        qtyOnHand,
        minQty
      });
    }

    for (const code of ['J-5501', 'J-5502', 'J-2401 FIRST-PIECE', 'J-2402 SHAFT-LOT-A', 'J-2403 HOUSING-B']) {
      if (has('JOB_RECORDED', (p) => p.code === code)) continue;
      append('JOB_RECORDED', { code });
    }

    // Sample opening state: G-001 is already out with Meena and has no job code recorded.
    if (!has('ISSUE_GAUGE', (p) => p.loanId === 'L-SEED-1')) {
      append('ISSUE_GAUGE', {
        loanId: 'L-SEED-1',
        itemId: 'I-G001',
        borrowerId: 'U-MEENA',
        jobCode: '',
        note: 'Opening balance — issued without job code'
      });
    }
    // Sample opening state: G-002 is in the tool room, reserved for tomorrow.
    if (!has('RESERVATION_CREATED', (p) => p.id === 'R-SEED-1')) {
      append('RESERVATION_CREATED', {
        id: 'R-SEED-1',
        itemId: 'I-G002',
        jobCode: '',
        forUserId: null,
        until: dateIn(1),
        note: 'Reserved for tomorrow'
      });
    }
    // Sample opening state: G-003 is out with Karthik (inactive — left 2026-10-10).
    if (!has('ISSUE_GAUGE', (p) => p.loanId === 'L-SEED-2')) {
      append('ISSUE_GAUGE', {
        loanId: 'L-SEED-2',
        itemId: 'I-G003',
        borrowerId: 'U-KARTHIK',
        jobCode: '',
        note: 'Opening balance — issued without job code'
      });
    }
    // Sample opening state: G-004 is out with Ravi on J-5502.
    if (!has('ISSUE_GAUGE', (p) => p.loanId === 'L-SEED-3')) {
      append('ISSUE_GAUGE', {
        loanId: 'L-SEED-3',
        itemId: 'I-G004',
        borrowerId: 'U-RAVI',
        jobCode: 'J-5502',
        note: 'Opening balance'
      });
    }
    // Sample opening state: G-007 is sent out for calibration.
    if (!has('CALIBRATION_SENT', (p) => p.itemId === 'I-G007')) {
      append('CALIBRATION_SENT', {
        itemId: 'I-G007',
        note: 'Sent out for calibration'
      });
    }
    // Sample opening state: 2 × T-101 issued to Ravi on J-5501 (Stock: 12, Min: 4).
    if (!has('ISSUE_TOOL', (p) => p.loanId === 'L-SEED-4')) {
      append('ISSUE_TOOL', {
        loanId: 'L-SEED-4',
        itemId: 'I-T101',
        borrowerId: 'U-RAVI',
        jobCode: 'J-5501',
        qty: 2
      });
    }
    // Sample opening state: T-104 was issued to Meena and returned (Stock: 3, Min: 2).
    if (!has('ISSUE_TOOL', (p) => p.loanId === 'L-SEED-5')) {
      append('ISSUE_TOOL', {
        loanId: 'L-SEED-5',
        itemId: 'I-T104',
        borrowerId: 'U-MEENA',
        jobCode: 'J-5502',
        qty: 1
      });
      append('RETURN_TOOL', {
        loanId: 'L-SEED-5',
        itemId: 'I-T104',
        borrowerId: 'U-MEENA',
        qty: 1,
        condition: 'good'
      });
    }
    append('SEED_COMPLETE', { version: 1 });
  }

  apply(event) {
    const p = event.payload;
    switch (event.type) {
      case 'USER_CREATED': {
        this.state.users.set(p.id, {
          id: p.id,
          name: p.name,
          badge: p.badge,
          roles: p.roles || [],
          pinHash: p.pinHash,
          active: p.active !== false,
          onShift: false,
          lastSeenAt: null,
          lastShiftEnd: null
        });
        break;
      }
      case 'USER_SEEN': {
        const user = this.state.users.get(p.userId);
        if (user) {
          user.onShift = true;
          user.lastSeenAt = event.ts;
        }
        break;
      }
      case 'USER_SHIFT_END': {
        const user = this.state.users.get(p.userId);
        if (user) {
          user.onShift = false;
          user.lastShiftEnd = event.ts;
        }
        break;
      }
      case 'ITEM_CREATED': {
        const aliases = [p.code, p.serial, ...(p.aliases || [])].filter(Boolean);
        const item = {
          id: p.id,
          kind: p.kind,
          code: p.code,
          name: p.name,
          serial: p.serial || null,
          aliases,
          location: p.location || '',
          status: 'available',
          qtyOnHand: p.kind === 'tool' ? Number(p.qtyOnHand || 0) : 1,
          minQty: p.kind === 'tool' ? Number(p.minQty || 0) : null,
          qtyIssued: 0,
          qtyScrapped: 0,
          calibrationDueAt: p.calibrationDueAt || null,
          lastCalibratedAt: p.lastCalibratedAt || null,
          lastCalibrationPassSeq: 0,
          calibrationFailedAt: null,
          outForCalibrationAt: null,
          lastCalibrationFailJobs: [],
          createdSeq: event.seq
        };
        this.state.items.set(item.id, item);
        for (const alias of aliases) {
          const key = normalizeCode(alias);
          const existing = this.state.aliases.get(key);
          if (!existing || existing === item.id) this.state.aliases.set(key, item.id);
        }
        break;
      }
      case 'JOB_RECORDED': {
        const code = String(p.code || '').trim().toUpperCase();
        if (code) this.state.jobs.set(normalizeCode(code), { code, firstSeenAt: event.ts });
        break;
      }
      case 'ISSUE_GAUGE': {
        const item = this.state.items.get(p.itemId);
        if (item) item.status = 'issued';
        this.state.loans.set(p.loanId, {
          id: p.loanId,
          itemId: p.itemId,
          kind: 'gauge',
          borrowerId: p.borrowerId,
          jobCode: p.jobCode || '',
          qty: 1,
          returnedQty: 0,
          issuedAt: event.ts,
          issueSeq: event.seq,
          returnedAt: null,
          returnSeq: null,
          status: 'open',
          explanation: null,
          issueNote: p.note || ''
        });
        break;
      }
      case 'RETURN_GAUGE': {
        const item = this.state.items.get(p.itemId);
        const loan = this.state.loans.get(p.loanId) || this.findOpenLoan(p.itemId);
        if (loan) {
          loan.returnedAt = event.ts;
          loan.returnSeq = event.seq;
          loan.returnedQty = 1;
          loan.status = 'returned';
        }
        if (item && !item.calibrationFailedAt) item.status = 'available';
        else if (item) item.status = 'quarantined';
        break;
      }
      case 'ISSUE_TOOL': {
        const item = this.state.items.get(p.itemId);
        const qty = Number(p.qty || 0);
        if (item) {
          item.qtyOnHand -= qty;
          item.qtyIssued += qty;
        }
        this.state.loans.set(p.loanId, {
          id: p.loanId,
          itemId: p.itemId,
          kind: 'tool',
          borrowerId: p.borrowerId,
          jobCode: p.jobCode || '',
          qty,
          returnedQty: 0,
          issuedAt: event.ts,
          issueSeq: event.seq,
          returnedAt: null,
          returnSeq: null,
          status: 'open',
          explanation: null,
          issueNote: p.note || ''
        });
        break;
      }
      case 'RETURN_TOOL': {
        const item = this.state.items.get(p.itemId);
        const qty = Number(p.qty || 0);
        const loan = p.loanId ? this.state.loans.get(p.loanId) : null;
        if (item) {
          item.qtyIssued = Math.max(0, item.qtyIssued - qty);
          if (p.condition === 'worn') item.qtyScrapped += qty;
          else item.qtyOnHand += qty;
        }
        if (loan) {
          loan.returnedQty = Number(loan.returnedQty || 0) + qty;
          if (loan.returnedQty >= loan.qty) {
            loan.status = 'returned';
            loan.returnedAt = event.ts;
            loan.returnSeq = event.seq;
          }
        }
        break;
      }
      case 'RESERVATION_CREATED': {
        const reservation = {
          id: p.id,
          itemId: p.itemId,
          jobCode: p.jobCode || '',
          forUserId: p.forUserId || null,
          until: p.until || null,
          note: p.note || '',
          createdBy: event.actor,
          createdAt: event.ts,
          releasedAt: null,
          releasedBy: null
        };
        this.state.reservations.set(reservation.id, reservation);
        const item = this.state.items.get(p.itemId);
        if (item && item.status === 'available') item.status = 'reserved';
        break;
      }
      case 'RESERVATION_RELEASED': {
        const reservation = this.state.reservations.get(p.id);
        if (reservation) {
          reservation.releasedAt = event.ts;
          reservation.releasedBy = event.actor;
        }
        const item = reservation ? this.state.items.get(reservation.itemId) : null;
        if (item && item.status === 'reserved' && this.activeReservations(item.id).length === 0) {
          item.status = 'available';
        }
        break;
      }
      case 'CALIBRATION_SENT': {
        const item = this.state.items.get(p.itemId);
        if (item) {
          item.outForCalibrationAt = event.ts;
          item.status = 'out_for_calibration';
        }
        break;
      }
      case 'CALIBRATION_PASS': {
        const item = this.state.items.get(p.itemId);
        if (item) {
          item.calibrationDueAt = p.nextDueAt;
          item.lastCalibratedAt = event.ts;
          item.lastCalibrationPassSeq = event.seq;
          item.calibrationFailedAt = null;
          item.outForCalibrationAt = null;
          item.lastCalibrationFailJobs = [];
          item.certRef = p.certRef || '';
          if (
            (item.status === 'quarantined' || item.status === 'out_for_calibration') &&
            this.openLoansFor(item.id).length === 0
          ) {
            item.status = 'available';
          }
        }
        break;
      }
      case 'CALIBRATION_FAIL': {
        const item = this.state.items.get(p.itemId);
        if (item) {
          item.calibrationFailedAt = event.ts;
          item.lastCalibrationFailJobs = p.affectedJobs || [];
          item.status = 'quarantined';
        }
        break;
      }
      case 'EXPLANATION_ADDED': {
        const loan = this.state.loans.get(p.loanId);
        if (loan) {
          loan.explanation = p.note;
          loan.explainedBy = event.actor;
          loan.explainedAt = event.ts;
        }
        break;
      }
      case 'ISSUE_REJECTED':
        break;
      case 'CORRECTION': {
        const targetSeq = Number(p.reverses);
        if (this.state.reversedSeqs.has(targetSeq)) break;
        const original = this.events.find((e) => e.seq === targetSeq);
        if (!original) break;
        this.state.reversedSeqs.add(targetSeq);
        this.reverse(original, event);
        break;
      }
      default:
        break;
    }
  }

  reverse(original, correction) {
    const qty = Number(original.payload.qty || 0);
    if (original.type === 'ISSUE_GAUGE') {
      const loan = this.state.loans.get(original.payload.loanId);
      if (loan) {
        loan.status = 'reversed';
        loan.reversedAt = correction.ts;
      }
      const item = this.state.items.get(original.payload.itemId);
      if (item && item.status !== 'quarantined') item.status = 'available';
      return;
    }
    if (original.type === 'RETURN_GAUGE') {
      const loan = this.state.loans.get(original.payload.loanId) || this.findLoanByReturnSeq(original.seq);
      if (loan) {
        loan.status = 'open';
        loan.returnedAt = null;
        loan.returnSeq = null;
        loan.returnedQty = 0;
      }
      const item = this.state.items.get(original.payload.itemId);
      if (item) item.status = 'issued';
      return;
    }
    if (original.type === 'ISSUE_TOOL') {
      const loan = this.state.loans.get(original.payload.loanId);
      if (loan) {
        loan.status = 'reversed';
        loan.reversedAt = correction.ts;
      }
      const item = this.state.items.get(original.payload.itemId);
      if (item) {
        item.qtyIssued = Math.max(0, item.qtyIssued - qty);
        item.qtyOnHand += qty;
      }
      return;
    }
    if (original.type === 'RETURN_TOOL') {
      const loan = original.payload.loanId ? this.state.loans.get(original.payload.loanId) : null;
      if (loan) {
        loan.returnedQty = Math.max(0, Number(loan.returnedQty || 0) - qty);
        loan.status = loan.returnedQty >= loan.qty ? 'returned' : 'open';
        if (loan.status === 'open') {
          loan.returnedAt = null;
          loan.returnSeq = null;
        }
      }
      const item = this.state.items.get(original.payload.itemId);
      if (item) {
        item.qtyIssued += qty;
        if (original.payload.condition === 'worn') item.qtyScrapped = Math.max(0, item.qtyScrapped - qty);
        else item.qtyOnHand = Math.max(0, item.qtyOnHand - qty);
      }
    }
  }

  findOpenLoan(itemId) {
    return [...this.state.loans.values()].find(
      (loan) => loan.itemId === itemId && loan.status === 'open' && loan.returnedQty < loan.qty
    );
  }

  findLoanByReturnSeq(seq) {
    return [...this.state.loans.values()].find((loan) => loan.returnSeq === seq);
  }

  openLoansFor(itemId) {
    return [...this.state.loans.values()].filter(
      (loan) => loan.itemId === itemId && loan.status === 'open' && loan.returnedQty < loan.qty
    );
  }

  activeReservations(itemId) {
    const now = new Date();
    return [...this.state.reservations.values()].filter(
      (r) => r.itemId === itemId &&
        !r.releasedAt &&
        (!r.until || new Date(`${r.until}T23:59:59`) >= now)
    );
  }

  calibrationState(item) {
    if (item.kind !== 'gauge' || !item.calibrationDueAt) return 'n/a';
    if (item.calibrationFailedAt) return 'failed';
    const due = parseDateOnly(item.calibrationDueAt);
    if (!due) return 'unknown';
    if (due < startOfToday()) return 'expired';
    if (due.getTime() <= startOfToday().getTime() + 7 * DAY_MS) return 'due_soon';
    return 'ok';
  }

  userView(user) {
    if (!user) return null;
    const { pinHash, ...rest } = user;
    return rest;
  }

  itemView(item) {
    return {
      ...item,
      calibrationState: this.calibrationState(item),
      activeReservations: this.activeReservations(item.id).map((r) => ({
        id: r.id,
        jobCode: r.jobCode,
        forUserId: r.forUserId,
        until: r.until,
        note: r.note
      }))
    };
  }

  loanView(loan) {
    const borrower = this.state.users.get(loan.borrowerId);
    const item = this.state.items.get(loan.itemId);
    const ageHours = Math.floor((Date.now() - new Date(loan.issuedAt).getTime()) / (60 * 60 * 1000));
    return {
      ...loan,
      borrowerName: borrower?.name || 'Unknown',
      borrowerOnShift: borrower?.onShift ?? null,
      borrowerActive: borrower?.active ?? null,
      itemCode: item?.code || 'Unknown',
      itemName: item?.name || '',
      ageHours,
      flagged: loan.status === 'open' && (borrower?.onShift === false || borrower?.active === false || ageHours >= 12),
      flagReason: loan.status !== 'open' ? '' :
        borrower?.active === false ? 'Borrower inactive/left' :
        borrower?.onShift === false ? 'Borrower marked off shift' :
        ageHours >= 12 ? 'Open longer than 12 hours' : ''
    };
  }

  affectedJobs(itemId) {
    const item = this.state.items.get(itemId);
    if (!item || item.kind !== 'gauge') return { jobs: [], issueCount: 0, unrecordedCount: 0, sinceSeq: 0 };
    const fromSeq = item.lastCalibrationPassSeq || 0;
    const jobs = new Set();
    let issueCount = 0;
    let unrecordedCount = 0;
    for (const event of this.events) {
      if (
        event.seq > fromSeq &&
        event.type === 'ISSUE_GAUGE' &&
        event.payload.itemId === itemId &&
        !this.state.reversedSeqs.has(event.seq)
      ) {
        issueCount += 1;
        const job = String(event.payload.jobCode || '').trim();
        if (!job) {
          unrecordedCount += 1;
          jobs.add('JOB NOT RECORDED');
        } else {
          jobs.add(job.toUpperCase());
        }
      }
    }
    return {
      jobs: [...jobs].sort(),
      issueCount,
      unrecordedCount,
      sinceSeq: fromSeq,
      lastPassAt: item.lastCalibratedAt
    };
  }

  verify() {
    let prev = ZERO_HASH;
    const errors = [];
    for (const event of this.events) {
      if (event.prev !== prev) errors.push(`Sequence ${event.seq}: broken previous hash`);
      if (sha256Hash(event) !== event.hash) errors.push(`Sequence ${event.seq}: event hash mismatch`);
      prev = event.hash;
    }
    return {
      ok: errors.length === 0,
      errors,
      count: this.events.length,
      lastHash: this.events.at(-1)?.hash ?? ZERO_HASH,
      logPath: LOG_FILE
    };
  }

  snapshot() {
    const items = [...this.state.items.values()].map((i) => this.itemView(i));
    const loans = [...this.state.loans.values()]
      .sort((a, b) => b.issueSeq - a.issueSeq)
      .map((l) => this.loanView(l));
    const reservations = [...this.state.reservations.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map((r) => ({ ...r }));
    const users = [...this.state.users.values()].map((u) => this.userView(u));
    const jobs = [...this.state.jobs.values()].map((j) => j.code).sort();

    return {
      serverTime: new Date().toISOString(),
      items,
      loans,
      reservations,
      users,
      jobs,
      audit: this.verify(),
      counts: {
        gauges: items.filter((i) => i.kind === 'gauge').length,
        tools: items.filter((i) => i.kind === 'tool').length,
        calibrationExpired: items.filter((i) => i.calibrationState === 'expired').length,
        calibrationDueSoon: items.filter((i) => i.calibrationState === 'due_soon').length,
        calibrationFailed: items.filter((i) => i.calibrationState === 'failed').length,
        openLoans: loans.filter((l) => l.status === 'open' && l.returnedQty < l.qty).length,
        flaggedLoans: loans.filter((l) => l.flagged).length,
        activeReservations: reservations.filter((r) => !r.releasedAt).length
      }
    };
  }
}

module.exports = {
  Store,
  normalizeCode,
  normalizeName,
  hashPin,
  verifyPin,
  newId,
  LOG_FILE,
  DATA_DIR
};

// ============================================================
// Parties — Customers, Suppliers, Advances, Payments, Ledgers
// ============================================================
const router = require('express').Router();
const { db, today, audit, round2, nextNumber } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// ================= CUSTOMERS =================
router.get('/customers', perm('customers'), (req, res) => {
  const { q, limit = 100, offset = 0 } = req.query;
  let sql = `SELECT c.*, (SELECT COALESCE(SUM(debit-credit),0) FROM customer_ledger WHERE customer_id=c.id) outstanding
    FROM customers c WHERE 1=1`;
  const args = [];
  if (q) { sql += ` AND (c.name LIKE ? OR c.mobile LIKE ? OR c.code LIKE ?)`; const like = `%${q}%`; args.push(like, like, like); }
  const total = db.prepare(sql.replace('SELECT c.*, (SELECT COALESCE(SUM(debit-credit),0) FROM customer_ledger WHERE customer_id=c.id) outstanding', 'SELECT COUNT(*) AS x')).get(...args).x;
  sql += ` ORDER BY c.id DESC LIMIT ? OFFSET ?`; args.push(Number(limit), Number(offset));
  res.json({ customers: db.prepare(sql).all(...args), total });
});

router.get('/customers/:id', perm('customers'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const stats = {
    totalPurchase: round2(db.prepare(`SELECT COALESCE(SUM(new_jewellery_total),0) v FROM sales WHERE customer_id=? AND status='completed'`).get(c.id).v),
    totalPayment: round2(db.prepare(`SELECT COALESCE(SUM(amount),0) v FROM payments WHERE party_type='customer' AND party_id=? AND direction='in'`).get(c.id).v),
    udrCount: db.prepare(`SELECT COUNT(*) v FROM udr_transactions WHERE customer_id=? AND status='active'`).get(c.id).v,
    udrValue: round2(db.prepare(`SELECT COALESCE(SUM(total_value),0) v FROM udr_transactions WHERE customer_id=? AND status='active'`).get(c.id).v),
  };
  const sales = db.prepare(`SELECT id, invoice_no, date, new_jewellery_total, udr_total, net_payable, paid_amount, balance, status FROM sales WHERE customer_id=? ORDER BY id DESC LIMIT 50`).all(c.id);
  const udrHistory = db.prepare(`SELECT u.udr_no, u.date, u.total_value, u.total_net_weight net, u.total_fine_weight fine,
    (SELECT GROUP_CONCAT(ornament_name) FROM udr_items WHERE udr_id=u.id) ornaments,
    (SELECT invoice_no FROM sales WHERE id=u.sale_id) invoice_no
    FROM udr_transactions u WHERE u.customer_id=? AND u.status='active' ORDER BY u.id DESC LIMIT 50`).all(c.id);
  const repairs = db.prepare('SELECT * FROM repairs WHERE customer_id=? ORDER BY id DESC LIMIT 25').all(c.id);
  const orders = db.prepare('SELECT * FROM orders WHERE customer_id=? ORDER BY id DESC LIMIT 25').all(c.id);
  const advances = db.prepare('SELECT * FROM customer_advances WHERE customer_id=? ORDER BY id DESC LIMIT 50').all(c.id);
  const ledger = db.prepare(`SELECT l.*, u.username FROM customer_ledger l LEFT JOIN users u ON u.id=l.created_by WHERE customer_id=? ORDER BY l.id DESC LIMIT 100`).all(c.id);
  res.json({ customer: c, stats, sales, udrHistory, repairs, orders, advances, ledger });
});

router.post('/customers', perm('customers', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Customer name required' });
    const code = 'C' + String(Date.now()).slice(-6);
    const r = db.prepare(`INSERT INTO customers(code,name,mobile,email,address,city,state,dob,anniversary,pan,gstin,kyc_type,kyc_id,notes,opening_balance)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(code, b.name, b.mobile || '', b.email || '', b.address || '', b.city || '', b.state || '', b.dob || null,
        b.anniversary || null, b.pan || '', b.gstin || '', b.kyc_type || '', b.kyc_id || '', b.notes || '', b.opening_balance || 0);
    if (Number(b.opening_balance) > 0) {
      db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,created_by)
        VALUES(?,?, 'Opening balance', ?, 0, 'opening', ?)`).run(r.lastInsertRowid, today(), Number(b.opening_balance), req.user.id);
    }
    audit(req.user, 'CREATE_CUSTOMER', 'customers', r.lastInsertRowid, { name: b.name });
    res.json({ message: `Customer ${b.name} added`, id: r.lastInsertRowid, code });
  } catch (e) { next(e); }
});

router.put('/customers/:id', perm('customers', 'edit'), (req, res, next) => {
  try {
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Customer not found' });
    const b = { ...c, ...req.body };
    db.prepare(`UPDATE customers SET name=?,mobile=?,email=?,address=?,city=?,state=?,dob=?,anniversary=?,pan=?,gstin=?,kyc_type=?,kyc_id=?,notes=? WHERE id=?`)
      .run(b.name, b.mobile, b.email, b.address, b.city, b.state, b.dob || null, b.anniversary || null, b.pan, b.gstin, b.kyc_type, b.kyc_id, b.notes, c.id);
    audit(req.user, 'UPDATE_CUSTOMER', 'customers', c.id, { name: b.name });
    res.json({ message: 'Customer updated' });
  } catch (e) { next(e); }
});

router.delete('/customers/:id', perm('customers', 'delete'), (req, res, next) => {
  try {
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Customer not found' });
    const hasTx = db.prepare('SELECT COUNT(*) v FROM sales WHERE customer_id=?').get(c.id).v;
    if (hasTx > 0) return res.status(400).json({ error: 'Customer has transactions — cannot delete' });
    db.prepare('DELETE FROM customers WHERE id=?').run(c.id);
    audit(req.user, 'DELETE_CUSTOMER', 'customers', c.id, { name: c.name });
    res.json({ message: 'Customer deleted' });
  } catch (e) { next(e); }
});

// ================= SUPPLIERS =================
router.get('/suppliers', perm('suppliers'), (req, res) => {
  const { q } = req.query;
  let sql = `SELECT s.*, (SELECT COALESCE(SUM(credit-debit),0) FROM supplier_ledger WHERE supplier_id=s.id) outstanding FROM suppliers s WHERE 1=1`;
  const args = [];
  if (q) { sql += ' AND (s.name LIKE ? OR s.mobile LIKE ?)'; args.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY s.id DESC';
  res.json({ suppliers: db.prepare(sql).all(...args) });
});

router.get('/suppliers/:id', perm('suppliers'), (req, res) => {
  const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Supplier not found' });
  const purchases = db.prepare(`SELECT * FROM purchases WHERE supplier_id=? ORDER BY id DESC LIMIT 50`).all(s.id);
  const payments = db.prepare(`SELECT * FROM payments WHERE party_type='supplier' AND party_id=? ORDER BY id DESC LIMIT 50`).all(s.id);
  const ledger = db.prepare(`SELECT l.*, u.username FROM supplier_ledger l LEFT JOIN users u ON u.id=l.created_by WHERE supplier_id=? ORDER BY l.id DESC LIMIT 100`).all(s.id);
  const stats = {
    totalPurchase: round2(db.prepare(`SELECT COALESCE(SUM(total),0) v FROM purchases WHERE supplier_id=? AND status='completed'`).get(s.id).v),
    totalPaid: round2(db.prepare(`SELECT COALESCE(SUM(amount),0) v FROM payments WHERE party_type='supplier' AND party_id=? AND direction='out'`).get(s.id).v)
  };
  res.json({ supplier: s, purchases, payments, ledger, stats });
});

router.post('/suppliers', perm('suppliers', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Supplier name required' });
    const code = 'S' + String(Date.now()).slice(-5);
    const r = db.prepare(`INSERT INTO suppliers(code,name,contact_person,mobile,email,address,city,state,gstin,opening_balance,notes)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(code, b.name, b.contact_person || '', b.mobile || '', b.email || '', b.address || '', b.city || '', b.state || '', b.gstin || '', b.opening_balance || 0, b.notes || '');
    if (Number(b.opening_balance) > 0) {
      db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,debit,credit,ref_type,created_by)
        VALUES(?,?, 'Opening balance', 0, ?, 'opening', ?)`).run(r.lastInsertRowid, today(), Number(b.opening_balance), req.user.id);
    }
    audit(req.user, 'CREATE_SUPPLIER', 'suppliers', r.lastInsertRowid, { name: b.name });
    res.json({ message: `Supplier ${b.name} added`, id: r.lastInsertRowid });
  } catch (e) { next(e); }
});

router.put('/suppliers/:id', perm('suppliers', 'edit'), (req, res, next) => {
  try {
    const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(req.params.id);
    if (!s) return res.status(404).json({ error: 'Supplier not found' });
    const b = { ...s, ...req.body };
    db.prepare(`UPDATE suppliers SET name=?,contact_person=?,mobile=?,email=?,address=?,city=?,state=?,gstin=?,notes=? WHERE id=?`)
      .run(b.name, b.contact_person, b.mobile, b.email, b.address, b.city, b.state, b.gstin, b.notes, s.id);
    audit(req.user, 'UPDATE_SUPPLIER', 'suppliers', s.id, { name: b.name });
    res.json({ message: 'Supplier updated' });
  } catch (e) { next(e); }
});

router.delete('/suppliers/:id', perm('suppliers', 'delete'), (req, res, next) => {
  try {
    const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(req.params.id);
    if (!s) return res.status(404).json({ error: 'Supplier not found' });
    const hasTx = db.prepare('SELECT COUNT(*) v FROM purchases WHERE supplier_id=?').get(s.id).v;
    if (hasTx > 0) return res.status(400).json({ error: 'Supplier has purchases — cannot delete' });
    db.prepare('DELETE FROM suppliers WHERE id=?').run(s.id);
    audit(req.user, 'DELETE_SUPPLIER', 'suppliers', s.id, { name: s.name });
    res.json({ message: 'Supplier deleted' });
  } catch (e) { next(e); }
});

// ================= ADVANCES =================
router.get('/advances', perm('advances'), (req, res) => {
  const { customer_id, limit = 100 } = req.query;
  let sql = `SELECT a.*, c.name customer_name, u.username FROM customer_advances a
    JOIN customers c ON c.id=a.customer_id LEFT JOIN users u ON u.id=a.created_by`;
  const args = [];
  if (customer_id) { sql += ' WHERE a.customer_id=?'; args.push(Number(customer_id)); }
  sql += ' ORDER BY a.id DESC LIMIT ?'; args.push(Number(limit));
  const rows = db.prepare(sql).all(...args);
  const balances = db.prepare(`SELECT c.id, c.name, c.mobile, c.advance_balance FROM customers c WHERE c.advance_balance > 0 ORDER BY c.advance_balance DESC`).all();
  res.json({ advances: rows, balances });
});

router.post('/advances', perm('advances', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    const amt = Number(b.amount);
    if (!b.customer_id || !amt || amt <= 0) return res.status(400).json({ error: 'Customer and amount required' });
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(Number(b.customer_id));
    if (!c) return res.status(404).json({ error: 'Customer not found' });

    const tx = db.transaction(() => {
      if (b.type === 'receipt') {
        const balAfter = round2(c.advance_balance + amt);
        db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,reference,notes,created_by)
          VALUES(?,?, 'receipt', ?,?,?,?,?,?)`).run(c.id, b.date || today(), amt, balAfter, b.mode || 'cash', b.reference || '', b.notes || '', req.user.id);
        db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(balAfter, c.id);
        db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,notes,created_by)
          VALUES('customer',?,?, 'in',?,?,?,?,?)`).run(c.id, b.date || today(), b.mode || 'cash', amt, b.reference || '', `Advance receipt — ${b.notes || ''}`, req.user.id);
        db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,created_by)
          VALUES(?,?, 'Advance receipt received', 0, ?, 'advance', ?)`).run(c.id, b.date || today(), amt, req.user.id);
      } else if (b.type === 'refund') {
        if (amt > c.advance_balance + 0.01) return res.status(400).json({ error: 'Refund exceeds advance balance' });
        const balAfter = round2(c.advance_balance - amt);
        db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,reference,notes,created_by)
          VALUES(?,?, 'refund', ?,?,?,?,?,?)`).run(c.id, b.date || today(), amt, balAfter, b.mode || 'cash', b.reference || '', b.notes || 'Refund', req.user.id);
        db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(balAfter, c.id);
        db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,notes,created_by)
          VALUES('customer',?,?, 'out',?,?,?,?,?)`).run(c.id, b.date || today(), b.mode || 'cash', amt, b.reference || '', 'Advance refund', req.user.id);
        db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,created_by)
          VALUES(?,?, 'Advance refunded', ?, 0, 'advance_refund', ?)`).run(c.id, b.date || today(), amt, req.user.id);
      } else return res.status(400).json({ error: 'type must be receipt or refund' });
      audit(req.user, `ADVANCE_${(b.type || '').toUpperCase()}`, 'customer_advances', c.id, { customer: c.name, amount: amt });
    });
    tx();
    res.json({ message: `Advance ${b.type} of ₹${amt.toLocaleString('en-IN')} recorded for ${c.name}` });
  } catch (e) { next(e); }
});

// ================= PAYMENTS (standalone receipts / supplier payments) =================
router.get('/payments', perm('payments'), (req, res) => {
  const { party_type, from, to, mode, limit = 200 } = req.query;
  let sql = `SELECT p.*, c.name customer_name, s.name supplier_name, u.username FROM payments p
    LEFT JOIN customers c ON p.party_type='customer' AND c.id=p.party_id
    LEFT JOIN suppliers s ON p.party_type='supplier' AND s.id=p.party_id
    LEFT JOIN users u ON u.id=p.created_by WHERE 1=1`;
  const args = [];
  if (party_type) { sql += ' AND p.party_type=?'; args.push(party_type); }
  if (mode) { sql += ' AND p.mode=?'; args.push(mode); }
  if (from) { sql += ' AND p.date>=?'; args.push(from); }
  if (to) { sql += ' AND p.date<=?'; args.push(to); }
  sql += ' ORDER BY p.id DESC LIMIT ?'; args.push(Number(limit));
  res.json({ payments: db.prepare(sql).all(...args) });
});

router.post('/payments', perm('payments', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    const amt = Number(b.amount);
    if (!b.party_type || !b.party_id || !amt || amt <= 0) return res.status(400).json({ error: 'Party and amount required' });
    const date = b.date || today();
    const tx = db.transaction(() => {
      const r = db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,notes,created_by)
        VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(b.party_type, Number(b.party_id), date, b.direction || 'in', b.mode || 'cash', amt, b.reference || '', b.notes || '', req.user.id);
      if (b.party_type === 'customer') {
        db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
          VALUES(?,?,?,0,?, 'payment', ?, ?)`).run(b.party_id, date, `Payment received (${b.mode || 'cash'})${b.reference ? ' ref ' + b.reference : ''}`, amt, r.lastInsertRowid, req.user.id);
      } else {
        db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,debit,credit,ref_type,ref_id,created_by)
          VALUES(?,?,?, ?, 0, 'payment', ?, ?)`).run(b.party_id, date, `Payment made (${b.mode || 'cash'})`, amt, r.lastInsertRowid, req.user.id);
      }
      audit(req.user, b.direction === 'out' ? 'PAYMENT_OUT' : 'PAYMENT_IN', 'payments', r.lastInsertRowid, { amount: amt, mode: b.mode });
    });
    tx();
    res.json({ message: `Payment recorded` });
  } catch (e) { next(e); }
});

// ================= LEDGERS =================
router.get('/ledger/customers', perm('ledger'), (req, res) => {
  const rows = db.prepare(`SELECT c.id, c.code, c.name, c.mobile,
      COALESCE((SELECT SUM(debit-credit) FROM customer_ledger WHERE customer_id=c.id),0) balance,
      c.advance_balance
    FROM customers c ORDER BY balance DESC LIMIT 500`).all();
  res.json({ customers: rows });
});

router.get('/ledger/customers/:id', perm('ledger'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const opening = Number(c.opening_balance) || 0;
  const entries = db.prepare(`SELECT * FROM customer_ledger WHERE customer_id=? ORDER BY date, id`).all(c.id);
  let bal = opening;
  const withBal = entries.map((e) => { bal = round2(bal + e.debit - e.credit); return { ...e, balance: bal }; });
  res.json({ customer: c, opening, entries: withBal, closing: bal });
});

router.get('/ledger/suppliers', perm('ledger'), (req, res) => {
  const rows = db.prepare(`SELECT s.id, s.code, s.name, s.mobile,
      COALESCE((SELECT SUM(credit-debit) FROM supplier_ledger WHERE supplier_id=s.id),0) balance
    FROM suppliers s ORDER BY balance DESC LIMIT 500`).all();
  res.json({ suppliers: rows });
});

router.get('/ledger/suppliers/:id', perm('ledger'), (req, res) => {
  const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Supplier not found' });
  const opening = Number(s.opening_balance) || 0;
  const entries = db.prepare(`SELECT * FROM supplier_ledger WHERE supplier_id=? ORDER BY date, id`).all(s.id);
  let bal = opening;
  const withBal = entries.map((e) => { bal = round2(bal + e.credit - e.debit); return { ...e, balance: bal }; });
  res.json({ supplier: s, opening, entries: withBal, closing: bal });
});

module.exports = router;

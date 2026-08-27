// ============================================================
// Services — Repair management & Customer Orders
// ============================================================
const router = require('express').Router();
const { db, today, nextNumber, audit, round2 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// ---------------- REPAIRS ----------------
router.get('/repairs', perm('repairs'), (req, res) => {
  const { q, status, limit = 100, offset = 0 } = req.query;
  let sql = `SELECT r.*, c.name customer_name, c.mobile customer_mobile FROM repairs r JOIN customers c ON c.id=r.customer_id WHERE 1=1`;
  const args = [];
  if (q) { sql += ' AND (r.job_no LIKE ? OR c.name LIKE ? OR c.mobile LIKE ? OR r.ornament LIKE ?)'; const like = `%${q}%`; args.push(like, like, like, like); }
  if (status) { sql += ' AND r.status=?'; args.push(status); }
  const count = db.prepare(sql.replace('SELECT r.*, c.name customer_name, c.mobile customer_mobile', 'SELECT COUNT(*) AS x')).get(...args);
  sql += ' ORDER BY r.id DESC LIMIT ? OFFSET ?'; args.push(Number(limit), Number(offset));
  res.json({ repairs: db.prepare(sql).all(...args), total: count.x });
});

router.post('/repairs', perm('repairs', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.customer_id || !b.ornament) return res.status(400).json({ error: 'Customer and ornament required' });
    const jobNo = nextNumber('job');
    const r = db.prepare(`INSERT INTO repairs(job_no,customer_id,ornament,weight,image,repair_type,estimated_charges,charges,
      expected_delivery,actual_delivery,status,paid_amount,remarks)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?)`)
      .run(jobNo, Number(b.customer_id), b.ornament, b.weight || 0, b.image || '', b.repair_type || '',
        b.estimated_charges || 0, b.estimated_charges || 0, b.expected_delivery || null, null, b.status || 'received', b.remarks || '');
    audit(req.user, 'CREATE_REPAIR', 'repairs', r.lastInsertRowid, { jobNo, ornament: b.ornament });
    res.json({ message: `Repair job ${jobNo} created`, id: r.lastInsertRowid, jobNo });
  } catch (e) { next(e); }
});

router.put('/repairs/:id', perm('repairs', 'edit'), (req, res, next) => {
  try {
    const r = db.prepare('SELECT * FROM repairs WHERE id=?').get(req.params.id);
    if (!r) return res.status(404).json({ error: 'Repair not found' });
    const b = { ...r, ...req.body };
    if (b.status === 'delivered' && !b.actual_delivery) b.actual_delivery = today();
    if (b.status === 'delivered' && b.paid_amount < (b.charges || 0)) {
      return res.status(400).json({ error: 'Payment pending — collect charges before delivery' });
    }
    db.prepare(`UPDATE repairs SET ornament=?,weight=?,repair_type=?,estimated_charges=?,charges=?,expected_delivery=?,
      actual_delivery=?,status=?,paid_amount=?,remarks=? WHERE id=?`)
      .run(b.ornament, b.weight, b.repair_type, b.estimated_charges, b.charges, b.expected_delivery || null,
        b.actual_delivery || null, b.status, b.paid_amount, b.remarks, r.id);
    audit(req.user, 'UPDATE_REPAIR', 'repairs', r.id, { status: b.status });
    res.json({ message: `Repair ${r.job_no} updated` });
  } catch (e) { next(e); }
});

router.post('/repairs/:id/payment', perm('repairs', 'edit'), (req, res, next) => {
  try {
    const r = db.prepare('SELECT * FROM repairs WHERE id=?').get(req.params.id);
    if (!r) return res.status(404).json({ error: 'Repair not found' });
    const amt = Number((req.body || {}).amount || 0);
    if (amt <= 0) return res.status(400).json({ error: 'Invalid amount' });
    const tx = db.transaction(() => {
      db.prepare('UPDATE repairs SET paid_amount=paid_amount+? WHERE id=?').run(amt, r.id);
      db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,notes,created_by)
        VALUES('customer',?,?, 'in','cash',?,?, 'Repair charges '||?,?)`)
        .run(r.customer_id, today(), amt, r.job_no, r.job_no, req.user.id);
      db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
        VALUES(?,?,?,0,?, 'repair', ?,?)`).run(r.customer_id, today(), `Repair charges ${r.job_no}`, amt, r.id, req.user.id);
      db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
        VALUES(?,?, 'Repair charges '||?, ?, 0, 'repair_charge', ?,?)`).run(r.customer_id, today(), r.job_no, amt, r.id, req.user.id);
      audit(req.user, 'REPAIR_PAYMENT', 'repairs', r.id, { amount: amt });
    });
    tx();
    res.json({ message: `₹${amt} collected for repair ${r.job_no}` });
  } catch (e) { next(e); }
});

router.post('/repairs/:id/cancel', perm('repairs', 'cancel'), (req, res, next) => {
  try {
    const r = db.prepare('SELECT * FROM repairs WHERE id=?').get(req.params.id);
    if (!r) return res.status(404).json({ error: 'Repair not found' });
    db.prepare(`UPDATE repairs SET status='cancelled', remarks=remarks||' | CANCELLED: ?' WHERE id=?`).run((req.body || {}).reason || '', r.id);
    audit(req.user, 'CANCEL_REPAIR', 'repairs', r.id, {});
    res.json({ message: `Repair ${r.job_no} cancelled` });
  } catch (e) { next(e); }
});

// ---------------- ORDERS (customized jewellery) ----------------
router.get('/orders', perm('orders'), (req, res) => {
  const { q, status, limit = 100, offset = 0 } = req.query;
  let sql = `SELECT o.*, c.name customer_name, c.mobile customer_mobile FROM orders o JOIN customers c ON c.id=o.customer_id WHERE 1=1`;
  const args = [];
  if (q) { sql += ' AND (o.order_no LIKE ? OR c.name LIKE ? OR c.mobile LIKE ? OR o.design LIKE ?)'; const like = `%${q}%`; args.push(like, like, like, like); }
  if (status) { sql += ' AND o.status=?'; args.push(status); }
  const count = db.prepare(sql.replace('SELECT o.*, c.name customer_name, c.mobile customer_mobile', 'SELECT COUNT(*) AS x')).get(...args);
  sql += ' ORDER BY o.id DESC LIMIT ? OFFSET ?'; args.push(Number(limit), Number(offset));
  res.json({ orders: db.prepare(sql).all(...args), total: count.x });
});

router.post('/orders', perm('orders', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.customer_id) return res.status(400).json({ error: 'Customer required' });
    const orderNo = nextNumber('order');
    const tx = db.transaction(() => {
      const r = db.prepare(`INSERT INTO orders(order_no,customer_id,design,metal,purity,weight,stone,customization,
        estimated_amount,advance,delivery_date,status,remarks)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(orderNo, Number(b.customer_id), b.design || '', b.metal || 'gold', b.purity || 91.6, b.weight || 0,
          b.stone || '', b.customization || '', b.estimated_amount || 0, b.advance || 0, b.delivery_date || null,
          b.status || 'pending', b.remarks || '');
      if (Number(b.advance) > 0) {
        const c = db.prepare('SELECT * FROM customers WHERE id=?').get(Number(b.customer_id));
        const balAfter = round2((c.advance_balance || 0) + Number(b.advance));
        db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,reference,notes,created_by)
          VALUES(?,?, 'receipt',?,?,?,?, 'Order advance',?)`).run(c.id, today(), Number(b.advance), balAfter, b.mode || 'cash', orderNo, req.user.id);
        db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(balAfter, c.id);
        db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,notes,created_by)
          VALUES('customer',?,?, 'in',?,?,?,?,?)`).run(c.id, today(), b.mode || 'cash', Number(b.advance), orderNo, 'Order advance', req.user.id);
      }
      audit(req.user, 'CREATE_ORDER', 'orders', r.lastInsertRowid, { orderNo });
    });
    tx();
    res.json({ message: `Order ${orderNo} created`, orderNo });
  } catch (e) { next(e); }
});

router.put('/orders/:id', perm('orders', 'edit'), (req, res, next) => {
  try {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    const b = { ...o, ...req.body };
    db.prepare(`UPDATE orders SET design=?,metal=?,purity=?,weight=?,stone=?,customization=?,estimated_amount=?,
      advance=?,delivery_date=?,status=?,remarks=? WHERE id=?`)
      .run(b.design, b.metal, b.purity, b.weight, b.stone, b.customization, b.estimated_amount, b.advance,
        b.delivery_date || null, b.status, b.remarks, o.id);
    audit(req.user, 'UPDATE_ORDER', 'orders', o.id, { status: b.status });
    res.json({ message: `Order ${o.order_no} updated` });
  } catch (e) { next(e); }
});

router.post('/orders/:id/cancel', perm('orders', 'cancel'), (req, res, next) => {
  try {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    db.prepare(`UPDATE orders SET status='cancelled', remarks=remarks||' | CANCELLED: ?' WHERE id=?`).run((req.body || {}).reason || '', o.id);
    audit(req.user, 'CANCEL_ORDER', 'orders', o.id, {});
    res.json({ message: `Order ${o.order_no} cancelled` });
  } catch (e) { next(e); }
});

module.exports = router;

// ============================================================
// UDR — Register, Exchange Stock, Processing lifecycle,
// Approval workflow, Cancellation & Reversal
// ============================================================
const router = require('express').Router();
const { db, today, getSetting, audit, round2, round3 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// ---------- register (list transactions) ----------
router.get('/', perm('udr'), (req, res) => {
  const { q, from, to, status, customer_id, approval, limit = 100, offset = 0 } = req.query;
  let sql = `SELECT u.*, c.name customer_name, c.mobile customer_mobile, s.invoice_no sale_invoice,
    (SELECT GROUP_CONCAT(ornament_name) FROM udr_items WHERE udr_id=u.id) ornaments, us.username created_by_name
    FROM udr_transactions u JOIN customers c ON c.id=u.customer_id
    LEFT JOIN sales s ON s.id=u.sale_id LEFT JOIN users us ON us.id=u.created_by WHERE 1=1`;
  const args = [];
  if (q) { sql += ` AND (u.udr_no LIKE ? OR c.name LIKE ? OR c.mobile LIKE ?)`; const like = `%${q}%`; args.push(like, like, like); }
  if (from) { sql += ' AND u.date>=?'; args.push(from); }
  if (to) { sql += ' AND u.date<=?'; args.push(to); }
  if (status) { sql += ' AND u.status=?'; args.push(status); }
  if (approval) { sql += ' AND u.approval_status=?'; args.push(approval); }
  if (customer_id) { sql += ' AND u.customer_id=?'; args.push(Number(customer_id)); }
  const count = db.prepare(sql.replace(`SELECT u.*, c.name customer_name, c.mobile customer_mobile, s.invoice_no sale_invoice,
    (SELECT GROUP_CONCAT(ornament_name) FROM udr_items WHERE udr_id=u.id) ornaments, us.username created_by_name`, 'SELECT COUNT(*) AS x')).get(...args);
  sql += ' ORDER BY u.id DESC LIMIT ? OFFSET ?'; args.push(Number(limit), Number(offset));
  res.json({ udr: db.prepare(sql).all(...args), total: count.x });
});

router.get('/:id', perm('udr'), (req, res) => {
  const u = db.prepare(`SELECT u.*, c.name customer_name, c.mobile customer_mobile, s.invoice_no sale_invoice, s.net_payable, s.new_jewellery_total
    FROM udr_transactions u JOIN customers c ON c.id=u.customer_id LEFT JOIN sales s ON s.id=u.sale_id WHERE u.id=?`).get(req.params.id);
  if (!u) return res.status(404).json({ error: 'UDR not found' });
  const items = db.prepare(`SELECT i.*, st.id stock_id, st.status stock_status, st.location,
    (SELECT GROUP_CONCAT(pr.name) FROM udr_processing up JOIN products pr ON pr.id=up.output_product_id WHERE up.udr_stock_id=st.id) outputs
    FROM udr_items i LEFT JOIN udr_stock st ON st.udr_item_id=i.id WHERE i.udr_id=?`).all(u.id);
  const approvals = db.prepare(`SELECT a.*, ru.username requested_by_name, au.username acted_by_name
    FROM udr_approvals a LEFT JOIN users ru ON ru.id=a.requested_by LEFT JOIN users au ON au.id=a.acted_by WHERE a.udr_id=?`).all(u.id);
  const processing = db.prepare(`SELECT up.*, p.name output_product_name, u2.username created_by_name
    FROM udr_processing up LEFT JOIN products p ON p.id=up.output_product_id LEFT JOIN users u2 ON u2.id=up.created_by
    WHERE up.udr_stock_id IN (SELECT id FROM udr_stock WHERE udr_no=?)`).all(u.udr_no);
  res.json({ udr: u, items, approvals, processing, shop: getSetting('shop', {}) });
});

// ---------- UDR / exchange stock ----------
router.get('/stock/list', perm('udr'), (req, res) => {
  const { status, q, metal, limit = 200 } = req.query;
  let sql = `SELECT st.*, c.name customer_name FROM udr_stock st LEFT JOIN customers c ON c.id=st.customer_id WHERE 1=1`;
  const args = [];
  if (status) { sql += ' AND st.status=?'; args.push(status); }
  if (metal) { sql += ' AND st.metal_type=?'; args.push(metal); }
  if (q) { sql += ' AND (st.udr_no LIKE ? OR st.ornament_name LIKE ? OR c.name LIKE ?)'; const like = `%${q}%`; args.push(like, like, like); }
  sql += ' ORDER BY st.id DESC LIMIT ?'; args.push(Number(limit));
  const summary = db.prepare(`SELECT status, COUNT(*) count, SUM(gross_weight) gross, SUM(net_weight) net, SUM(fine_weight) fine, SUM(exchange_value) value FROM udr_stock GROUP BY status`).all();
  res.json({ stock: db.prepare(sql).all(...args), summary });
});

// status transition (received→testing→approved→udr_stock, sent for melting etc.)
router.post('/stock/:id/status', perm('udr', 'process'), (req, res, next) => {
  try {
    const st = db.prepare('SELECT * FROM udr_stock WHERE id=?').get(req.params.id);
    if (!st) return res.status(404).json({ error: 'UDR stock item not found' });
    const { status, location, reason } = req.body || {};
    const valid = ['received', 'testing', 'approved', 'udr_stock', 'melting', 'refining', 'manufacturing', 'converted', 'returned', 'completed'];
    if (!valid.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    db.prepare(`UPDATE udr_stock SET status=?, location=COALESCE(?,location), updated_at=datetime('now','localtime') WHERE id=?`)
      .run(status, location || null, st.id);
    db.prepare(`INSERT INTO stock_movements(date,type,qty,weight,from_location,to_location,ref_type,ref_no,reason,created_by)
      VALUES(?, 'udr_out', 1, ?, ?, ?, 'udr', ?, ?, ?)`)
      .run(today(), st.net_weight, st.location, location || st.location, st.udr_no, reason || `Status → ${status}`, req.user.id);
    audit(req.user, 'UDR_STOCK_STATUS', 'udr_stock', st.id, { from: st.status, to: status, reason });
    res.json({ message: `UDR item ${st.udr_no} marked "${status}"` });
  } catch (e) { next(e); }
});

// ---------- processing (melting / refining / recasting / manufacturing / repair / supplier return / scrap) ----------
router.post('/stock/:id/process', perm('udr', 'process'), (req, res, next) => {
  try {
    const st = db.prepare('SELECT * FROM udr_stock WHERE id=?').get(req.params.id);
    if (!st) return res.status(404).json({ error: 'UDR stock item not found' });
    const b = req.body || {};
    const types = ['melting', 'refining', 'recasting', 'manufacturing', 'repair', 'supplier_return', 'scrap'];
    if (!types.includes(b.process_type)) return res.status(400).json({ error: 'Invalid process type' });

    let outputProductId = null;
    const tx = db.transaction(() => {
      const r = db.prepare(`INSERT INTO udr_processing(udr_stock_id,process_type,date,weight_in,fine_in,weight_out,fine_out,
        loss_weight,output_product_id,supplier_id,settlement_amount,notes,status,created_by)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(st.id, b.process_type, b.date || today(), b.weight_in ?? st.gross_weight, b.fine_in ?? st.fine_weight,
          b.weight_out || 0, b.fine_out || 0, round3((b.weight_in ?? st.gross_weight) - (b.weight_out || 0)),
          b.output_product_id || null, b.supplier_id || null, b.settlement_amount || 0, b.notes || '', 'completed', req.user.id);

      const statusMap = { melting: 'melting', refining: 'refining', recasting: 'manufacturing', manufacturing: 'manufacturing', repair: 'manufacturing', supplier_return: 'returned', scrap: 'completed' };
      let newStatus = statusMap[b.process_type];
      if (b.output_product_id) newStatus = 'converted';
      db.prepare(`UPDATE udr_stock SET status=?, updated_at=datetime('now','localtime') WHERE id=?`).run(newStatus, st.id);
      audit(req.user, 'UDR_PROCESS', 'udr_processing', r.lastInsertRowid, { udr: st.udr_no, type: b.process_type, stockId: st.id });
    });
    tx();
    res.json({ message: `${b.process_type.replace('_', ' ')} recorded for UDR item ${st.udr_no}` });
  } catch (e) { next(e); }
});

// ---------- approvals ----------
router.get('/approvals/list', perm('udr'), (req, res) => {
  const rows = db.prepare(`SELECT a.*, u.udr_no, u.date, u.total_value, c.name customer_name, c.mobile,
    ru.username requested_by_name, au.username acted_by_name
    FROM udr_approvals a JOIN udr_transactions u ON u.id=a.udr_id JOIN customers c ON c.id=u.customer_id
    LEFT JOIN users ru ON ru.id=a.requested_by LEFT JOIN users au ON au.id=a.acted_by
    WHERE a.action='pending' AND u.status='active' ORDER BY u.total_value DESC`).all();
  const history = db.prepare(`SELECT a.*, u.udr_no, u.total_value, c.name customer_name,
    ru.username requested_by_name, au.username acted_by_name
    FROM udr_approvals a JOIN udr_transactions u ON u.id=a.udr_id JOIN customers c ON c.id=u.customer_id
    LEFT JOIN users ru ON ru.id=a.requested_by LEFT JOIN users au ON au.id=a.acted_by
    WHERE a.action!='pending' ORDER BY a.id DESC LIMIT 100`).all();
  res.json({ pending: rows, history });
});

router.post('/approvals/:id/act', perm('udr', 'approve'), (req, res, next) => {
  try {
    const a = db.prepare('SELECT * FROM udr_approvals WHERE id=?').get(req.params.id);
    if (!a) return res.status(404).json({ error: 'Approval request not found' });
    if (a.action !== 'pending') return res.status(400).json({ error: 'Already acted upon' });
    const { action, comments } = req.body || {};
    if (!['approved', 'rejected'].includes(action)) return res.status(400).json({ error: 'action must be approved/rejected' });
    const tx = db.transaction(() => {
      db.prepare(`UPDATE udr_approvals SET action=?, comments=?, acted_at=datetime('now','localtime'), acted_by=? WHERE id=?`)
        .run(action, comments || '', req.user.id, a.id);
      // if rejected at manager level and there is no owner level pending, mark udr rejected
      const pendingOthers = db.prepare(`SELECT COUNT(*) v FROM udr_approvals WHERE udr_id=? AND action='pending'`).get(a.udr_id).v;
      if (action === 'rejected' && pendingOthers === 0) {
        db.prepare(`UPDATE udr_transactions SET approval_status='rejected' WHERE id=?`).run(a.udr_id);
      } else if (action === 'approved' && pendingOthers === 0) {
        db.prepare(`UPDATE udr_transactions SET approval_status='approved' WHERE id=?`).run(a.udr_id);
      }
      audit(req.user, `UDR_APPROVAL_${action.toUpperCase()}`, 'udr_approvals', a.id, { udrId: a.udr_id, comments });
    });
    tx();
    res.json({ message: `UDR ${action}` });
  } catch (e) { next(e); }
});

// ---------- standalone UDR cancellation (whole UDR of a sale) ----------
router.post('/:id/cancel', perm('udr', 'cancel'), (req, res, next) => {
  try {
    const u = db.prepare('SELECT * FROM udr_transactions WHERE id=?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'UDR not found' });
    if (u.status === 'cancelled') return res.status(400).json({ error: 'UDR already cancelled' });
    const reason = (req.body || {}).reason;
    if (!reason || reason.trim().length < 3) return res.status(400).json({ error: 'Cancellation reason required' });
    const processed = db.prepare(`SELECT COUNT(*) v FROM udr_stock WHERE udr_no=? AND status IN ('melting','refining','manufacturing','converted','completed')`).get(u.udr_no);
    if (processed.v > 0) return res.status(400).json({ error: `${processed.v} item(s) already processed — cannot reverse` });

    const tx = db.transaction(() => {
      const now = new Date().toISOString();
      db.prepare(`UPDATE udr_transactions SET status='cancelled', cancelled_at=?, cancelled_by=?, cancel_reason=? WHERE id=?`)
        .run(now, req.user.id, reason, u.id);
      db.prepare(`UPDATE udr_stock SET status='returned', updated_at=? WHERE udr_no=? AND status NOT IN ('returned','converted','completed')`).run(now, u.udr_no);
      // reverse customer ledger credit
      db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
        VALUES(?,?,?, ?, 0, 'udr_cancel', ?, ?)`)
        .run(u.customer_id, today(), `UDR ${u.udr_no} cancelled — ${reason}`, u.total_value, u.id, req.user.id);
      audit(req.user, 'CANCEL_UDR', 'udr_transactions', u.id, { udrNo: u.udr_no, reason, saleId: u.sale_id });
    });
    tx();
    res.json({ message: `UDR ${u.udr_no} cancelled. Exchange value reversed; ornaments marked Returned. (Sale invoice remains — cancel it separately if needed.)` });
  } catch (e) { next(e); }
});

module.exports = router;

// ============================================================
// Inventory — stock summary, movements, transfers, adjustments
// ============================================================
const router = require('express').Router();
const { db, today, audit, round2, round3 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// stock summary grouped by dimension
router.get('/summary', perm('inventory'), (req, res) => {
  const { group = 'metal' } = req.query;
  const valid = { metal: 'p.metal_type', category: 'COALESCE(c.name,"Other")', purity: 'purity', location: 'location', status: 'status', supplier: 'COALESCE(s.name,"Unassigned")' };
  const col = valid[group] || 'metal_type';
  const rows = db.prepare(`
    SELECT ${col} grp, COUNT(*) pieces, SUM(gross_weight) gross, SUM(stone_weight) stone,
      SUM(net_weight) net, SUM(fine_weight) fine,
      SUM(CASE price_type WHEN 'fixed' THEN fixed_price ELSE purchase_cost END) cost
    FROM products p LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN suppliers s ON s.id=p.supplier_id
    WHERE status IN ('in_stock','reserved','damage','in_repair')
    GROUP BY ${col}`).all();
  res.json({ summary: rows });
});

// detailed stock list
router.get('/stock', perm('inventory'), (req, res) => {
  const { q, metal, status = 'in_stock', category_id, location, limit = 100, offset = 0 } = req.query;
  let sql = `SELECT p.*, c.name category_name, s.name supplier_name FROM products p
    LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN suppliers s ON s.id=p.supplier_id WHERE 1=1`;
  const args = [];
  if (q) { sql += ` AND (p.name LIKE ? OR p.barcode LIKE ? OR p.sku LIKE ? OR p.huid LIKE ?)`; const like = `%${q}%`; args.push(like, like, like, like); }
  if (metal) { sql += ' AND p.metal_type=?'; args.push(metal); }
  if (status) { sql += ' AND p.status=?'; args.push(status); }
  if (category_id) { sql += ' AND p.category_id=?'; args.push(Number(category_id)); }
  if (location) { sql += ' AND p.location=?'; args.push(location); }
  const count = db.prepare(sql.replace('SELECT p.*, c.name category_name, s.name supplier_name', 'SELECT COUNT(*) AS x')).get(...args);
  sql += ' ORDER BY p.id DESC LIMIT ? OFFSET ?'; args.push(Number(limit), Number(offset));
  res.json({ stock: db.prepare(sql).all(...args), total: count.x });
});

router.get('/movements', perm('inventory'), (req, res) => {
  const { product_id, type, from, to, limit = 150, offset = 0 } = req.query;
  let sql = `SELECT sm.*, p.name product_name, p.barcode, u.username FROM stock_movements sm
    LEFT JOIN products p ON p.id=sm.product_id LEFT JOIN users u ON u.id=sm.created_by WHERE 1=1`;
  const args = [];
  if (product_id) { sql += ' AND sm.product_id=?'; args.push(Number(product_id)); }
  if (type) { sql += ' AND sm.type=?'; args.push(type); }
  if (from) { sql += ' AND sm.date>=?'; args.push(from); }
  if (to) { sql += ' AND sm.date<=?'; args.push(to); }
  sql += ' ORDER BY sm.id DESC LIMIT ? OFFSET ?'; args.push(Number(limit), Number(offset));
  res.json({ movements: db.prepare(sql).all(...args) });
});

// stock adjustment (damage / missing / found / manual correction) — reason + authorization required
router.post('/adjust', perm('inventory', 'adjust'), (req, res, next) => {
  try {
    const b = req.body || {};
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(Number(b.product_id));
    if (!p) return res.status(404).json({ error: 'Product not found' });
    const reason = (b.reason || '').trim();
    if (reason.length < 3) return res.status(400).json({ error: 'Adjustment reason is mandatory' });
    const types = ['adjust', 'damage', 'missing', 'found'];
    if (!types.includes(b.type)) return res.status(400).json({ error: 'Invalid adjustment type' });

    const statusMap = { damage: 'damage', missing: 'in_stock', found: 'in_stock', adjust: b.new_status || p.status };
    const tx = db.transaction(() => {
      if (b.type === 'missing') {
        db.prepare(`UPDATE products SET status='damage', location=COALESCE(?, location) WHERE id=?`).run(b.location || 'Missing', p.id);
      } else {
        db.prepare(`UPDATE products SET status=?, location=COALESCE(?, location) WHERE id=?`).run(statusMap[b.type], b.location || null, p.id);
      }
      db.prepare(`INSERT INTO stock_movements(product_id,date,type,qty,weight,from_location,to_location,ref_type,ref_no,reason,created_by)
        VALUES(?,?,?,?,?,?,?,?, 'adjustment','MANUAL',?,?)`)
        .run(p.id, b.date || today(), b.type, 1, p.net_weight, p.location, b.location || p.location, reason, req.user.id);
      audit(req.user, 'STOCK_ADJUST', 'products', p.id, { type: b.type, reason, product: p.name });
    });
    tx();
    res.json({ message: `Stock adjustment (${b.type}) recorded for "${p.name}". Audit trail updated.` });
  } catch (e) { next(e); }
});

// branch / counter transfer
router.post('/transfer', perm('inventory', 'transfer'), (req, res, next) => {
  try {
    const b = req.body || {};
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(Number(b.product_id));
    if (!p) return res.status(404).json({ error: 'Product not found' });
    if (!b.to_location) return res.status(400).json({ error: 'Destination location required' });
    if (b.to_location === p.location) return res.status(400).json({ error: 'Product already at that location' });
    const tx = db.transaction(() => {
      db.prepare('UPDATE products SET location=? WHERE id=?').run(b.to_location, p.id);
      db.prepare(`INSERT INTO stock_movements(product_id,date,type,qty,weight,from_location,to_location,ref_type,ref_no,reason,created_by)
        VALUES(?,?, 'transfer', 1, ?, ?,?, 'transfer','TRF',?,?)`)
        .run(p.id, b.date || today(), p.net_weight, p.location, b.to_location, b.reason || `Moved ${p.location} → ${b.to_location}`, req.user.id);
      audit(req.user, 'STOCK_TRANSFER', 'products', p.id, { from: p.location, to: b.to_location, reason: b.reason });
    });
    tx();
    res.json({ message: `"${p.name}" transferred ${p.location} → ${b.to_location}` });
  } catch (e) { next(e); }
});

module.exports = router;

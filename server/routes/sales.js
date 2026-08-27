// ============================================================
// Sales / POS — preview calc, finalize (atomic), list, cancel
// ============================================================
const router = require('express').Router();
const { db, today, getSetting, getRate, audit } = require('../db');
const { authRequired, perm } = require('../utils/auth');
const { calcSaleTotals } = require('../utils/calc');
const { finalizeSale, cancelSale, getSaleFull } = require('../services/saleService');

router.use(authRequired);

// live preview calculation (POS uses this to render totals)
router.post('/preview', perm('pos'), (req, res, next) => {
  try {
    const saleCfg = getSetting('sale', {});
    const gstCfg = getSetting('gst', {});
    const udrCfg = getSetting('udr', {});
    const payload = req.body || {};
    const items = (payload.items || []).map((it) => ({
      ...it,
      gst_percent: it.gst_percent != null ? Number(it.gst_percent) : (gstCfg.enabled ? gstCfg.default_rate : 0)
    }));
    const calc = calcSaleTotals({ ...payload, items }, saleCfg, gstCfg, udrCfg);
    res.json({ items: calc.items, udrItems: calc.udrItems, totals: calc.totals });
  } catch (e) { next(e); }
});

// FINALIZE SALE — the single atomic transaction (POS + UDR + payments + stock + ledger)
router.post('/finalize', perm('pos', 'add'), (req, res, next) => {
  try {
    const result = finalizeSale(req.body || {}, req.user);
    res.json(result);
  } catch (e) { next(e); }
});

// list invoices
router.get('/', perm('sales'), (req, res) => {
  const { q, from, to, status, customer_id, limit = 100, offset = 0 } = req.query;
  let sql = `SELECT s.*, c.name customer_name, c.mobile customer_mobile, u.username created_by_name
    FROM sales s JOIN customers c ON c.id=s.customer_id LEFT JOIN users u ON u.id=s.created_by WHERE 1=1`;
  const args = [];
  if (q) { sql += ` AND (s.invoice_no LIKE ? OR c.name LIKE ? OR c.mobile LIKE ?)`; const like = `%${q}%`; args.push(like, like, like); }
  if (from) { sql += ' AND s.date>=?'; args.push(from); }
  if (to) { sql += ' AND s.date<=?'; args.push(to); }
  if (status) { sql += ' AND s.status=?'; args.push(status); }
  if (customer_id) { sql += ' AND s.customer_id=?'; args.push(Number(customer_id)); }
  const countRow = db.prepare(sql.replace('SELECT s.*, c.name customer_name, c.mobile customer_mobile, u.username created_by_name', 'SELECT COUNT(*) AS x')).get(...args);
  sql += ' ORDER BY s.id DESC LIMIT ? OFFSET ?'; args.push(Number(limit), Number(offset));
  res.json({ sales: db.prepare(sql).all(...args), total: countRow.x });
});

// full invoice for detail/print
router.get('/:id', perm('sales'), (req, res) => {
  const data = getSaleFull(req.params.id);
  if (!data) return res.status(404).json({ error: 'Invoice not found' });
  data.shop = getSetting('shop', {});
  res.json(data);
});

router.get('/:id/udr-receipt', perm('udr'), (req, res) => {
  const data = getSaleFull(req.params.id);
  if (!data) return res.status(404).json({ error: 'Invoice not found' });
  if (!data.udr) return res.status(400).json({ error: 'This invoice has no UDR' });
  data.shop = getSetting('shop', {});
  res.json(data);
});

// cancel / reverse
router.post('/:id/cancel', perm('sales', 'cancel'), (req, res, next) => {
  try {
    const result = cancelSale(Number(req.params.id), (req.body || {}).reason, req.user);
    res.json(result);
  } catch (e) { next(e); }
});

// current rates for POS header
router.get('/pos/context', perm('pos'), (req, res) => {
  res.json({
    rates: {
      gold22: getRate('gold', 91.6), gold24: getRate('gold', 99.9),
      gold18: getRate('gold', 75), silver: getRate('silver', 92.5), platinum: getRate('platinum', 95)
    },
    gst: getSetting('gst', {}),
    sale: getSetting('sale', {}),
    udr: getSetting('udr', {}),
    shop: getSetting('shop', {}),
    walkin: { id: 0, name: 'Walk-in Customer' }
  });
});

module.exports = router;

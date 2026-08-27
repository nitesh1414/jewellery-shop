// ============================================================
// Reports — sales/purchase/inventory/UDR/financial + export
// ============================================================
const router = require('express').Router();
const { db, today } = require('../db');
const { authRequired, perm } = require('../utils/auth');
const { exportRows } = require('../utils/export');

router.use(authRequired, perm('reports'));

const range = (req, defFrom) => {
  const from = req.query.from || defFrom || today().slice(0, 7) + '-01';
  const to = req.query.to || today();
  return [from, to];
};

router.get('/sales', (req, res) => {
  const [from, to] = range(req);
  const { group = 'daily' } = req.query;
  const map = {
    daily: `SELECT s.date label, COUNT(*) invoices, SUM(s.new_jewellery_total) total, SUM(s.udr_total) udr, SUM(s.net_payable) net FROM sales s WHERE s.status='completed' AND s.date BETWEEN ? AND ? GROUP BY s.date`,
    monthly: `SELECT substr(s.date,1,7) label, COUNT(*) invoices, SUM(s.new_jewellery_total) total, SUM(s.udr_total) udr, SUM(s.net_payable) net FROM sales s WHERE s.status='completed' AND s.date BETWEEN ? AND ? GROUP BY substr(s.date,1,7)`,
    customer: `SELECT c.name label, COUNT(*) invoices, SUM(s.new_jewellery_total) total, SUM(s.udr_total) udr, SUM(s.net_payable) net FROM sales s JOIN customers c ON c.id=s.customer_id WHERE s.status='completed' AND s.date BETWEEN ? AND ? GROUP BY c.id`,
    product: `SELECT si.name label, COUNT(*) invoices, SUM(si.net_weight) weight, SUM(si.amount) total, 0 udr, si.amount net FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.status='completed' AND s.date BETWEEN ? AND ? GROUP BY si.name`,
    category: `SELECT COALESCE(si.category,'Other') label, COUNT(*) invoices, SUM(si.net_weight) weight, SUM(si.amount) total, 0 udr, 0 net FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.status='completed' AND s.date BETWEEN ? AND ? GROUP BY COALESCE(si.category,'Other')`,
    employee: `SELECT u.username label, COUNT(*) invoices, SUM(s.new_jewellery_total) total, SUM(s.udr_total) udr, SUM(s.net_payable) net FROM sales s LEFT JOIN users u ON u.id=s.created_by WHERE s.status='completed' AND s.date BETWEEN ? AND ? GROUP BY s.created_by`,
    payment: `SELECT p.mode label, COUNT(*) invoices, SUM(p.amount) total, 0 udr, 0 net FROM payments p JOIN sales s ON s.id=p.sale_id WHERE s.date BETWEEN ? AND ? AND p.mode!='advance' GROUP BY p.mode`
  };
  const rows = db.prepare(map[group] || map.daily).all(from, to);
  if (req.query.export) return exportRows(res, `sales_${group}_${from}_${to}`, rows, req.query.export);
  res.json({ title: `Sales — ${group}`, from, to, rows });
});

router.get('/purchases', (req, res) => {
  const [from, to] = range(req);
  const { group = 'supplier' } = req.query;
  const map = {
    supplier: `SELECT s.name label, COUNT(*) invoices, SUM(p.total) total, SUM(p.gross_weight) weight FROM (SELECT pur.*, (SELECT SUM(gross_weight) FROM purchase_items WHERE purchase_id=pur.id) gross_weight FROM purchases pur WHERE status='completed' AND date BETWEEN ? AND ?) p LEFT JOIN suppliers s ON s.id=p.supplier_id GROUP BY p.supplier_id`,
    metal: `SELECT pi.metal_type label, COUNT(*) invoices, SUM(pi.net_weight) weight, SUM(pi.amount) total, 0 w2 FROM purchase_items pi JOIN purchases p ON p.id=pi.purchase_id WHERE p.status='completed' AND p.date BETWEEN ? AND ? GROUP BY pi.metal_type`,
    daily: `SELECT p.date label, COUNT(*) invoices, SUM(p.total) total, 0 weight FROM purchases p WHERE p.status='completed' AND p.date BETWEEN ? AND ? GROUP BY p.date`
  };
  const rows = db.prepare(map[group] || map.supplier).all(from, to);
  if (req.query.export) return exportRows(res, `purchases_${group}_${from}_${to}`, rows, req.query.export);
  res.json({ title: `Purchases — ${group}`, from, to, rows });
});

router.get('/inventory', (req, res) => {
  const { group = 'current' } = req.query;
  const map = {
    current: `SELECT COALESCE(c.name,'Other') label, COUNT(*) pieces, SUM(p.gross_weight) gross, SUM(p.net_weight) net, SUM(p.fine_weight) fine, SUM(p.purchase_cost) value FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.status='in_stock' GROUP BY c.id`,
    metal: `SELECT p.metal_type label, COUNT(*) pieces, SUM(p.gross_weight) gross, SUM(p.net_weight) net, SUM(p.fine_weight) fine, SUM(p.purchase_cost) value FROM products p WHERE p.status='in_stock' GROUP BY p.metal_type`,
    purity: `SELECT p.purity label, COUNT(*) pieces, SUM(p.gross_weight) gross, SUM(p.net_weight) net, SUM(p.fine_weight) fine, SUM(p.purchase_cost) value FROM products p WHERE p.status='in_stock' GROUP BY p.purity`,
    movement: `SELECT sm.date label, sm.type extra, COUNT(*) pieces, SUM(sm.weight) gross, 0 net, 0 fine, 0 value FROM stock_movements sm WHERE 1=1 GROUP BY sm.date, sm.type`
  };
  const rows = db.prepare(map[group] || map.current).all();
  if (req.query.export) return exportRows(res, `inventory_${group}`, rows, req.query.export);
  res.json({ title: `Inventory — ${group}`, rows });
});

router.get('/udr', (req, res) => {
  const [from, to] = range(req);
  const { group = 'register' } = req.query;
  const base = `FROM udr_transactions u JOIN customers c ON c.id=u.customer_id`;
  const map = {
    register: `SELECT u.udr_no label, u.date extra, c.name customer, u.total_net_weight net, u.total_fine_weight fine, u.total_value value, u.status, u.approval_status ${base} WHERE u.date BETWEEN ? AND ? ORDER BY u.id DESC`,
    daily: `SELECT u.date label, COUNT(*) count, SUM(u.total_net_weight) net, SUM(u.total_fine_weight) fine, SUM(u.total_value) value ${base} WHERE u.date BETWEEN ? AND ? GROUP BY u.date`,
    monthly: `SELECT substr(u.date,1,7) label, COUNT(*) count, SUM(u.total_net_weight) net, SUM(u.total_fine_weight) fine, SUM(u.total_value) value ${base} WHERE u.date BETWEEN ? AND ? GROUP BY substr(u.date,1,7)`,
    customer: `SELECT c.name label, COUNT(*) count, SUM(u.total_net_weight) net, SUM(u.total_fine_weight) fine, SUM(u.total_value) value ${base} WHERE u.date BETWEEN ? AND ? GROUP BY c.id`,
    ornament: `SELECT ui.ornament_name label, COUNT(*) count, SUM(ui.net_weight) net, SUM(ui.fine_weight) fine, SUM(ui.exchange_value) value FROM udr_items ui JOIN udr_transactions u ON u.id=ui.udr_id WHERE u.date BETWEEN ? AND ? GROUP BY ui.ornament_name`,
    purity: `SELECT ui.purity label, COUNT(*) count, SUM(ui.net_weight) net, SUM(ui.fine_weight) fine, SUM(ui.exchange_value) value FROM udr_items ui JOIN udr_transactions u ON u.id=ui.udr_id WHERE u.date BETWEEN ? AND ? GROUP BY ui.purity`,
    weight: `SELECT CASE WHEN ui.net_weight<5 THEN '0-5g' WHEN ui.net_weight<10 THEN '5-10g' WHEN ui.net_weight<20 THEN '10-20g' WHEN ui.net_weight<50 THEN '20-50g' ELSE '50g+' END label, COUNT(*) count, SUM(ui.net_weight) net, SUM(ui.fine_weight) fine, SUM(ui.exchange_value) value FROM udr_items ui JOIN udr_transactions u ON u.id=ui.udr_id WHERE u.date BETWEEN ? AND ? GROUP BY label`,
    processing: `SELECT st.status label, COUNT(*) count, SUM(st.net_weight) net, SUM(st.fine_weight) fine, SUM(st.exchange_value) value FROM udr_stock st GROUP BY st.status`,
    employee: `SELECT us.username label, COUNT(*) count, SUM(u.total_net_weight) net, SUM(u.total_fine_weight) fine, SUM(u.total_value) value ${base} LEFT JOIN users us ON us.id=u.created_by WHERE u.date BETWEEN ? AND ? GROUP BY u.created_by`
  };
  let sql = map[group] || map.register;
  let args = [from, to];
  if (group === 'processing') args = [];
  const rows = db.prepare(sql).all(...args);
  if (req.query.export) return exportRows(res, `udr_${group}_${from}_${to}`, rows, req.query.export);
  res.json({ title: `UDR — ${group}`, from, to, rows });
});

router.get('/financial', (req, res) => {
  const [from, to] = range(req);
  const { group = 'payments' } = req.query;
  const map = {
    payments: `SELECT p.date label, COALESCE(c.name,s.name) party, p.mode extra, p.amount, p.direction FROM payments p LEFT JOIN customers c ON p.party_type='customer' AND c.id=p.party_id LEFT JOIN suppliers s ON p.party_type='supplier' AND s.id=p.party_id WHERE p.date BETWEEN ? AND ? ORDER BY p.date`,
    advances: `SELECT a.date label, c.name party, a.type extra, a.amount, a.balance_after FROM customer_advances a JOIN customers c ON c.id=a.customer_id WHERE a.date BETWEEN ? AND ? ORDER BY a.date`,
    expenses: `SELECT e.date label, e.category extra, e.mode, e.amount, e.notes FROM expenses e WHERE e.date BETWEEN ? AND ? ORDER BY e.date`,
    cashbook: `SELECT p.date label, COALESCE(c.name,s.name,'Expense') party, p.reference extra, CASE p.direction WHEN 'in' THEN p.amount ELSE 0 END 'in', CASE p.direction WHEN 'out' THEN p.amount ELSE 0 END 'out', p.mode FROM payments p LEFT JOIN customers c ON p.party_type='customer' AND c.id=p.party_id LEFT JOIN suppliers s ON p.party_type='supplier' AND s.id=p.party_id WHERE p.mode='cash' AND p.date BETWEEN ? AND ? ORDER BY p.date`
  };
  const rows = db.prepare(map[group] || map.payments).all(from, to);
  if (req.query.export) return exportRows(res, `financial_${group}_${from}_${to}`, rows, req.query.export);
  res.json({ title: `Financial — ${group}`, from, to, rows });
});

// customer ledger export
router.get('/ledger/customer/:id', perm('ledger'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const rows = db.prepare(`SELECT date, particular, debit, credit FROM customer_ledger WHERE customer_id=? ORDER BY date, id`).all(c.id);
  if (req.query.export) return exportRows(res, `ledger_${c.name.replace(/\s+/g, '_')}`, rows, req.query.export);
  res.json({ rows });
});

module.exports = router;

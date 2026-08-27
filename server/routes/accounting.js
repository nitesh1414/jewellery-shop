// ============================================================
// Accounting — Cash/Bank books, Expenses, P&L, Day Closing
// ============================================================
const router = require('express').Router();
const { db, today, audit, round2 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// combined cash/bank book
function bookEntries(modes, from, to) {
  const pay = db.prepare(`SELECT p.id, p.date, p.mode, p.direction, p.amount, p.reference, p.notes,
      COALESCE(c.name, s.name) party, 'payment' src
    FROM payments p LEFT JOIN customers c ON p.party_type='customer' AND c.id=p.party_id
    LEFT JOIN suppliers s ON p.party_type='supplier' AND s.id=p.party_id
    WHERE p.mode IN (${modes.map(() => '?').join(',')}) AND p.date>=? AND p.date<=?`).all(...modes, from, to);
  const exp = db.prepare(`SELECT id, date, mode, 'out' direction, amount, category reference, notes, 'expense' party, 'expense' src
    FROM expenses WHERE mode IN (${modes.map(() => '?').join(',')}) AND date>=? AND date<=?`).all(...modes, from, to);
  const rows = [...pay, ...exp].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  let bal = 0;
  return rows.map((r) => { bal = round2(bal + (r.direction === 'in' ? r.amount : -r.amount)); return { ...r, balance: bal }; });
}

router.get('/cashbook', perm('accounting'), (req, res) => {
  const { from = '2000-01-01', to = today() } = req.query;
  res.json({ entries: bookEntries(['cash'], from, to) });
});

router.get('/bankbook', perm('accounting'), (req, res) => {
  const { from = '2000-01-01', to = today() } = req.query;
  res.json({ entries: bookEntries(['upi', 'card', 'bank', 'cheque'], from, to) });
});

// expenses
router.get('/expenses', perm('accounting'), (req, res) => {
  const { from, to, limit = 200 } = req.query;
  let sql = `SELECT e.*, u.username FROM expenses e LEFT JOIN users u ON u.id=e.created_by WHERE 1=1`;
  const args = [];
  if (from) { sql += ' AND e.date>=?'; args.push(from); }
  if (to) { sql += ' AND e.date<=?'; args.push(to); }
  sql += ' ORDER BY e.date DESC, e.id DESC LIMIT ?'; args.push(Number(limit));
  res.json({ expenses: db.prepare(sql).all(...args) });
});

router.post('/expenses', perm('accounting', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.category || !b.amount) return res.status(400).json({ error: 'Category and amount required' });
    const r = db.prepare(`INSERT INTO expenses(date,category,amount,mode,notes,created_by) VALUES(?,?,?,?,?,?)`)
      .run(b.date || today(), b.category, Number(b.amount), b.mode || 'cash', b.notes || '', req.user.id);
    audit(req.user, 'ADD_EXPENSE', 'expenses', r.lastInsertRowid, { category: b.category, amount: b.amount });
    res.json({ message: `Expense recorded` });
  } catch (e) { next(e); }
});

// profit & loss
router.get('/pnl', perm('accounting'), (req, res) => {
  const { from = today().slice(0, 7) + '-01', to = today() } = req.query;
  const one = (sql, ...a) => { const r = db.prepare(sql).get(...a); return round2(Object.values(r)[0] || 0); };

  const salesTotal = one(`SELECT COALESCE(SUM(new_jewellery_total),0) FROM sales WHERE status='completed' AND date BETWEEN ? AND ?`, from, to);
  const gstCollected = one(`SELECT COALESCE(SUM(gst_amount),0) FROM sales WHERE status='completed' AND date BETWEEN ? AND ?`, from, to);
  const discounts = one(`SELECT COALESCE(SUM(discount),0) FROM sales WHERE status='completed' AND date BETWEEN ? AND ?`, from, to);
  const cogs = one(`SELECT COALESCE(SUM(si.cost_price),0) FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.status='completed' AND s.date BETWEEN ? AND ?`, from, to);
  const udrValue = one(`SELECT COALESCE(SUM(total_value),0) FROM udr_transactions WHERE status='active' AND date BETWEEN ? AND ?`, from, to);
  const udrMetalWorth = one(`SELECT COALESCE(SUM(ui.fine_weight * (SELECT rate/(CASE unit WHEN '10gram' THEN 10 WHEN 'kg' THEN 1000 WHEN 'tola' THEN 11.664 ELSE 1 END) FROM metal_rates m WHERE m.metal='gold' ORDER BY m.date DESC, m.time DESC LIMIT 1)),0)
    FROM udr_items ui JOIN udr_transactions u ON u.id=ui.udr_id WHERE u.status='active' AND u.date BETWEEN ? AND ?`, from, to);
  const expenses = one(`SELECT COALESCE(SUM(amount),0) FROM expenses WHERE date BETWEEN ? AND ?`, from, to);
  const repairIncome = one(`SELECT COALESCE(SUM(paid_amount),0) FROM repairs WHERE status='delivered' AND actual_delivery BETWEEN ? AND ?`, from, to);

  const netSales = round2(salesTotal - gstCollected - discounts);
  const grossProfit = round2(netSales - cogs);
  const netProfit = round2(grossProfit - expenses + repairIncome);
  res.json({
    period: { from, to },
    lines: [
      { label: 'Gross Sales (New Jewellery)', value: salesTotal, type: 'income' },
      { label: 'Less: GST Collected', value: -gstCollected, type: 'deduct' },
      { label: 'Less: Discounts', value: -discounts, type: 'deduct' },
      { label: 'Net Sales', value: netSales, type: 'subtotal' },
      { label: 'Less: Cost of Goods Sold (purchase cost of items sold)', value: -cogs, type: 'deduct' },
      { label: 'Gross Profit', value: grossProfit, type: 'subtotal' },
      { label: 'Repair Income', value: repairIncome, type: 'income' },
      { label: 'Less: Expenses', value: -expenses, type: 'deduct' },
      { label: 'Net Profit', value: netProfit, type: 'total' },
      { label: 'Memo: UDR Exchange Value (old metal acquired)', value: udrValue, type: 'memo' },
      { label: 'Memo: UDR fine metal worth at current 24K rate', value: udrMetalWorth, type: 'memo' }
    ],
    netProfit
  });
});

// day closing
router.get('/dayclose/preview', perm('accounting'), (req, res) => {
  const d = (req.query.date || today());
  const one = (sql, ...a) => round2(db.prepare(sql).get(...a).v || 0);
  res.json({
    date: d,
    sales: one(`SELECT COALESCE(SUM(new_jewellery_total),0) v FROM sales WHERE date=? AND status='completed'`, d),
    salesCount: db.prepare(`SELECT COUNT(*) v FROM sales WHERE date=? AND status='completed'`).get(d).v,
    purchase: one(`SELECT COALESCE(SUM(total),0) v FROM purchases WHERE date=? AND status='completed'`, d),
    udr: one(`SELECT COALESCE(SUM(total_value),0) v FROM udr_transactions WHERE date=? AND status='active'`, d),
    udrWeight: one(`SELECT COALESCE(SUM(total_fine_weight),0) v FROM udr_transactions WHERE date=? AND status='active'`, d),
    cashIn: one(`SELECT COALESCE(SUM(amount),0) v FROM payments WHERE date=? AND direction='in' AND mode='cash'`, d),
    cashOut: one(`SELECT COALESCE(SUM(amount),0) v FROM payments WHERE date=? AND direction='out' AND mode='cash'`, d),
    expenses: one(`SELECT COALESCE(SUM(amount),0) v FROM expenses WHERE date=? AND mode='cash'`, d),
    byMode: db.prepare(`SELECT mode, SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END) net FROM payments WHERE date=? GROUP BY mode`).all(d)
  });
});

router.post('/dayclose', perm('accounting', 'dayclose'), (req, res, next) => {
  try {
    const b = req.body || {};
    const d = b.date || today();
    const preview = {
      sales: round2(db.prepare(`SELECT COALESCE(SUM(new_jewellery_total),0) v FROM sales WHERE date=? AND status='completed'`).get(d).v || 0),
      purchase: round2(db.prepare(`SELECT COALESCE(SUM(total),0) v FROM purchases WHERE date=? AND status='completed'`).get(d).v || 0),
      udr: round2(db.prepare(`SELECT COALESCE(SUM(total_value),0) v FROM udr_transactions WHERE date=? AND status='active'`).get(d).v || 0),
      cashIn: round2(db.prepare(`SELECT COALESCE(SUM(amount),0) v FROM payments WHERE date=? AND direction='in' AND mode='cash'`).get(d).v || 0),
      cashOut: round2(db.prepare(`SELECT COALESCE(SUM(amount),0) v FROM payments WHERE date=? AND direction='out' AND mode='cash'`).get(d).v || 0)
    };
    const expected = round2(preview.cashIn - preview.cashOut - (db.prepare(`SELECT COALESCE(SUM(amount),0) v FROM expenses WHERE date=? AND mode='cash'`).get(d).v || 0));
    const counted = Number(b.counted_cash || 0);
    const r = db.prepare(`INSERT INTO day_closing(date,total_sales,total_purchase,total_udr,cash_in,cash_out,expected_cash,counted_cash,difference,notes,closed_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(date) DO UPDATE SET counted_cash=excluded.counted_cash, difference=excluded.difference, notes=excluded.notes, closed_by=excluded.closed_by, created_at=datetime('now','localtime')`)
      .run(d, preview.sales, preview.purchase, preview.udr, preview.cashIn, preview.cashOut, expected, counted, round2(counted - expected), b.notes || '', req.user.id);
    audit(req.user, 'DAY_CLOSING', 'day_closing', d, { expected, counted, diff: round2(counted - expected) });
    res.json({ message: `Day ${d} closed. Expected cash ₹${expected.toLocaleString('en-IN')} | Counted ₹${counted.toLocaleString('en-IN')} | Difference ₹${round2(counted - expected).toLocaleString('en-IN')}` });
  } catch (e) { next(e); }
});

router.get('/dayclose/history', perm('accounting'), (req, res) => {
  res.json({ closings: db.prepare(`SELECT d.*, u.username FROM day_closing d LEFT JOIN users u ON u.id=d.closed_by ORDER BY d.date DESC LIMIT 60`).all() });
});

module.exports = router;

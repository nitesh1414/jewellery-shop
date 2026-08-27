// ============================================================
// Dashboard — KPIs, UDR summary, charts
// ============================================================
const router = require('express').Router();
const { db, today, getRate, getSetting, round2, round3 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired, perm('dashboard'));

router.get('/', (req, res) => {
  const d = today();
  const monthStart = d.slice(0, 7) + '-01';

  const one = (sql, ...args) => {
    const row = db.prepare(sql).get(...args);
    return row ? Object.values(row)[0] : 0;
  };

  const todaySales = one(`SELECT COALESCE(SUM(new_jewellery_total),0) FROM sales WHERE date=? AND status='completed'`, d);
  const todaySalesCount = one(`SELECT COUNT(*) FROM sales WHERE date=? AND status='completed'`, d);
  const todayPurchase = one(`SELECT COALESCE(SUM(total),0) FROM purchases WHERE date=? AND status='completed'`, d);
  const todayCollection = one(`SELECT COALESCE(SUM(amount),0) FROM payments WHERE date=? AND direction='in'`, d);
  const cashCollection = one(`SELECT COALESCE(SUM(amount),0) FROM payments WHERE date=? AND direction='in' AND mode='cash'`, d);
  const upiCollection = one(`SELECT COALESCE(SUM(amount),0) FROM payments WHERE date=? AND direction='in' AND mode='upi'`, d);
  const cardCollection = one(`SELECT COALESCE(SUM(amount),0) FROM payments WHERE date=? AND direction='in' AND mode='card'`, d);

  const todayUdrValue = one(`SELECT COALESCE(SUM(total_value),0) FROM udr_transactions WHERE date=? AND status='active'`, d);
  const todayUdrCount = one(`SELECT COUNT(*) FROM udr_transactions WHERE date=? AND status='active'`, d);
  const todayUdrWeight = one(`SELECT COALESCE(SUM(total_fine_weight),0) FROM udr_transactions WHERE date=? AND status='active'`, d);
  const monthUdrValue = one(`SELECT COALESCE(SUM(total_value),0) FROM udr_transactions WHERE date>=? AND status='active'`, monthStart);

  const custOutstanding = one(`SELECT COALESCE(SUM(debit-credit),0) FROM customer_ledger`);
  const suppOutstanding = one(`SELECT COALESCE(SUM(credit-debit),0) FROM supplier_ledger`);

  const stock = db.prepare(`SELECT metal_type,
      SUM(gross_weight) gross, SUM(net_weight) net, SUM(fine_weight) fine, COUNT(*) pieces
    FROM products WHERE status IN ('in_stock','reserved') GROUP BY metal_type`).all();
  const stockByMetal = {};
  for (const s of stock) stockByMetal[s.metal_type] = s;
  const stockValue = one(`SELECT COALESCE(SUM(
      CASE price_type WHEN 'fixed' THEN fixed_price
      ELSE (fine_weight * (SELECT rate/ (CASE unit WHEN '10gram' THEN 10 WHEN 'kg' THEN 1000 WHEN 'tola' THEN 11.664 ELSE 1 END)
        FROM metal_rates m WHERE m.metal=products.metal_type ORDER BY m.date DESC, m.time DESC LIMIT 1)
      + purchase_cost*0 ) + COALESCE(making_charge,0) END),0) FROM products WHERE status='in_stock'`);

  const todayProfit = one(`SELECT COALESCE(SUM(si.amount - si.cost_price - si.gst_amount),0) FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.date=? AND s.status='completed'`, d);
  const monthProfit = one(`SELECT COALESCE(SUM(si.amount - si.cost_price - si.gst_amount),0) FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.date>=? AND s.status='completed'`, monthStart);
  const monthSales = one(`SELECT COALESCE(SUM(new_jewellery_total),0) FROM sales WHERE date>=? AND status='completed'`, monthStart);

  const pendingRepairs = one(`SELECT COUNT(*) FROM repairs WHERE status NOT IN ('delivered','cancelled')`);
  const pendingOrders = one(`SELECT COUNT(*) FROM orders WHERE status NOT IN ('delivered','cancelled')`);
  const lowStock = one(`SELECT COUNT(*) FROM (SELECT category_id, COUNT(*) c FROM products WHERE status='in_stock' GROUP BY category_id HAVING c <= ?)`, getSetting('notifications', {}).low_stock_qty || 3);

  const gold = getRate('gold', 91.6);
  const goldFine = getRate('gold', 99.9);
  const silver = getRate('silver', 92.5);

  // ---- charts (last 14 days daily; last 12 months monthly) ----
  const daily = db.prepare(`
    SELECT s.d day,
      COALESCE((SELECT SUM(new_jewellery_total) FROM sales WHERE date=s.d AND status='completed'),0) sales,
      COALESCE((SELECT SUM(total_value) FROM udr_transactions WHERE date=s.d AND status='active'),0) udr,
      COALESCE((SELECT SUM(total) FROM purchases WHERE date=s.d AND status='completed'),0) purchase,
      COALESCE((SELECT SUM(si.amount - si.cost_price - si.gst_amount) FROM sale_items si JOIN sales x ON x.id=si.sale_id WHERE x.date=s.d AND x.status='completed'),0) profit
    FROM (SELECT DISTINCT date d FROM sales WHERE date >= date('now','localtime','-13 days')
          UNION SELECT DISTINCT date FROM purchases WHERE date >= date('now','localtime','-13 days')
          UNION SELECT DISTINCT date FROM udr_transactions WHERE date >= date('now','localtime','-13 days')) s
    ORDER BY s.d`).all();

  const monthly = db.prepare(`
    SELECT substr(s.m,1,7) month,
      COALESCE((SELECT SUM(new_jewellery_total) FROM sales WHERE substr(date,1,7)=s.m AND status='completed'),0) sales,
      COALESCE((SELECT SUM(total_value) FROM udr_transactions WHERE substr(date,1,7)=s.m AND status='active'),0) udr
    FROM (SELECT DISTINCT substr(date,1,7) m FROM sales WHERE date >= date('now','localtime','-11 months')
          UNION SELECT DISTINCT substr(date,1,7) FROM udr_transactions WHERE date >= date('now','localtime','-11 months')) s
    ORDER BY month`).all();

  const paymentMethods = db.prepare(`
    SELECT mode, SUM(amount) amount FROM payments WHERE date>=? AND direction='in' GROUP BY mode ORDER BY amount DESC`).all(monthStart);

  const categorySales = db.prepare(`
    SELECT COALESCE(si.category, 'Other') category, SUM(si.amount) amount
    FROM sale_items si JOIN sales s ON s.id=si.sale_id
    WHERE s.date>=? AND s.status='completed' GROUP BY COALESCE(si.category,'Other') ORDER BY amount DESC LIMIT 8`).all(monthStart);

  // ---- UDR summary panel ----
  const pendingUdrApprovals = one(`SELECT COUNT(*) FROM udr_transactions WHERE approval_status='pending' AND status='active'`);
  const udrStatus = db.prepare(`SELECT status, COUNT(*) count, SUM(fine_weight) fine, SUM(exchange_value) value FROM udr_stock GROUP BY status`).all();
  const udrStockTotals = db.prepare(`SELECT COUNT(*) count, SUM(gross_weight) gross, SUM(net_weight) net, SUM(fine_weight) fine, SUM(exchange_value) value FROM udr_stock WHERE status NOT IN ('returned','completed','converted')`).get();
  const monthUdrCompleted = one(`SELECT COUNT(*) FROM udr_stock WHERE status='completed' AND updated_at>=?`, monthStart);

  res.json({
    kpis: {
      todaySales: round2(todaySales), todaySalesCount, todayPurchase: round2(todayPurchase),
      todayCollection: round2(todayCollection), cashCollection: round2(cashCollection),
      upiCollection: round2(upiCollection), cardCollection: round2(cardCollection),
      todayUdrValue: round2(todayUdrValue), todayUdrCount, todayUdrWeight: round3(todayUdrWeight),
      monthUdrValue: round2(monthUdrValue),
      custOutstanding: round2(custOutstanding), suppOutstanding: round2(suppOutstanding),
      goldStock: stockByMetal.gold || { gross: 0, net: 0, fine: 0, pieces: 0 },
      silverStock: stockByMetal.silver || { gross: 0, net: 0, fine: 0, pieces: 0 },
      stockValue: round2(stockValue), todayProfit: round2(todayProfit), monthProfit: round2(monthProfit),
      monthSales: round2(monthSales), pendingRepairs, pendingOrders, lowStock
    },
    rates: {
      gold22: gold ? gold.rate_per_gram : 0, gold24: goldFine ? goldFine.rate_per_gram : 0,
      silver: silver ? silver.rate_per_gram : 0, updated: gold?.date || ''
    },
    charts: { daily, monthly, paymentMethods, categorySales },
    udrSummary: {
      pendingApprovals: pendingUdrApprovals, byStatus: udrStatus,
      stock: { ...udrStockTotals, count: udrStockTotals?.count || 0 },
      monthCompleted: monthUdrCompleted
    }
  });
});

module.exports = router;

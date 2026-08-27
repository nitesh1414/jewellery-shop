// ============================================================
// Purchases — finished jewellery, metal, diamond; bifurcation of
// metal lots into finished stock; supplier ledger integration
// ============================================================
const router = require('express').Router();
const { db, today, nextNumber, audit, round2, round3 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

function computeNet(it) {
  const net = round3((it.gross_weight || 0) - (it.stone_weight || 0) - (it.other_weight || 0));
  const fine = round3(net * (it.purity || 0) / 100);
  return { net, fine };
}

router.get('/', perm('purchases'), (req, res) => {
  const { q, from, to, supplier_id, status, limit = 100, offset = 0 } = req.query;
  let sql = `SELECT p.*, s.name supplier_name, u.username created_by_name FROM purchases p
    LEFT JOIN suppliers s ON s.id=p.supplier_id LEFT JOIN users u ON u.id=p.created_by WHERE 1=1`;
  const args = [];
  if (q) { sql += ' AND (p.invoice_no LIKE ? OR s.name LIKE ?)'; args.push(`%${q}%`, `%${q}%`); }
  if (from) { sql += ' AND p.date>=?'; args.push(from); }
  if (to) { sql += ' AND p.date<=?'; args.push(to); }
  if (supplier_id) { sql += ' AND p.supplier_id=?'; args.push(Number(supplier_id)); }
  if (status) { sql += ' AND p.status=?'; args.push(status); }
  const count = db.prepare(sql.replace('SELECT p.*, s.name supplier_name, u.username created_by_name', 'SELECT COUNT(*) AS x')).get(...args);
  sql += ' ORDER BY p.id DESC LIMIT ? OFFSET ?'; args.push(Number(limit), Number(offset));
  res.json({ purchases: db.prepare(sql).all(...args), total: count.x });
});

router.get('/:id', perm('purchases'), (req, res) => {
  const p = db.prepare(`SELECT p.*, s.name supplier_name, s.gstin supplier_gstin FROM purchases p LEFT JOIN suppliers s ON s.id=p.supplier_id WHERE p.id=?`).get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Purchase not found' });
  const items = db.prepare('SELECT * FROM purchase_items WHERE purchase_id=? ORDER BY id').all(p.id);
  res.json({ purchase: p, items });
});

// create purchase (atomic): creates products for finished items, metal lots for metal items,
// updates inventory + supplier ledger + stock movements
router.post('/', perm('purchases', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    const items = b.items || [];
    if (!items.length) return res.status(400).json({ error: 'At least one item required' });
    if (!b.supplier_id) return res.status(400).json({ error: 'Supplier required' });
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id=?').get(Number(b.supplier_id));
    if (!supplier) return res.status(400).json({ error: 'Supplier not found' });

    const date = b.date || today();
    const invoiceNo = nextNumber('purchase');

    const result = db.transaction(() => {
      let subtotal = 0, makingTotal = 0, otherTotal = 0, gstTotal = 0;
      const prepared = items.map((it) => {
        const { net, fine } = computeNet(it);
        const rate = Number(it.rate || 0);
        const making = Number(it.making_charges || 0);
        const other = Number(it.other_charges || 0);
        const gstPct = Number(it.gst_percent || 0);
        const metalVal = round2(net * rate);
        const base = round2(metalVal + making + other);
        const gst = round2(base * gstPct / 100);
        subtotal += base; makingTotal += making; otherTotal += other; gstTotal += gst;
        return { ...it, net, fine, rate, making, other, gstPct, metalVal, base, gst, amount: round2(base + gst) };
      });
      const total = round2(subtotal + gstTotal);
      const paid = round2(Number(b.paid_amount || 0));
      const balance = round2(total - paid);

      const info = db.prepare(`INSERT INTO purchases(invoice_no,supplier_id,date,subtotal,making_total,other_charges,
        gst_amount,total,paid_amount,balance,payment_mode,item_type,notes,status,created_by)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'completed',?)`)
        .run(invoiceNo, supplier.id, date, round2(subtotal - makingTotal - otherTotal), makingTotal, otherTotal, gstTotal, total, paid, balance,
          b.payment_mode || 'cash', b.item_type || 'finished', b.notes || '', req.user.id);
      const purchaseId = info.lastInsertRowid;

      for (const it of prepared) {
        let productId = null;
        if ((it.item_type || 'finished') === 'finished') {
          // create product in inventory
          const barcode = 'P' + purchaseId + '-' + Math.floor(Math.random() * 1e9).toString(36).toUpperCase();
          const sku = it.sku || `PUR-${purchaseId}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
          const pr = db.prepare(`INSERT INTO products(sku,barcode,name,category_id,design_no,huid,metal_type,purity,
            gross_weight,stone_weight,other_weight,net_weight,fine_weight,stone_details,price_type,making_charge,
            making_charge_type,wastage_percent,purchase_cost,supplier_id,qty,location,status,purchase_rate,purchase_date)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'weight', ?, 'per_g', 0, ?, ?,1,'Main Counter','in_stock',?,?)`)
            .run(sku, barcode, it.description || 'Jewellery Item', it.category_id || null, it.design_no || '', it.huid || '',
              it.metal_type || 'gold', it.purity || 91.6, it.gross_weight || 0, it.stone_weight || 0, it.other_weight || 0,
              it.net, it.fine, it.stone_details || '', it.making_charge || Number(it.making_charges) / (it.net || 1),
              round2(it.base), supplier.id, it.rate, date);
          productId = pr.lastInsertRowid;
          db.prepare(`INSERT INTO stock_movements(product_id,date,type,qty,weight,to_location,ref_type,ref_no,reason,created_by)
            VALUES(?,?,'purchase',1,?, 'Main Counter', 'purchase', ?, ?, ?)`)
            .run(productId, date, it.net, invoiceNo, 'Purchase entry', req.user.id);
        } else if (it.item_type === 'metal') {
          db.prepare(`INSERT INTO metal_stock(metal,purity,weight,initial_weight,purchase_id,location)
            VALUES(?,?,?,?,?, 'Vault')`).run(it.metal_type || 'gold', it.purity || 99.9, it.net || it.gross_weight || 0, it.net || it.gross_weight || 0, purchaseId);
        }
        db.prepare(`INSERT INTO purchase_items(purchase_id,product_id,item_type,description,design_no,huid,metal_type,purity,
          qty,gross_weight,stone_weight,other_weight,net_weight,fine_weight,rate,making_charges,other_charges,gst_percent,gst_amount,amount)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(purchaseId, productId, it.item_type || 'finished', it.description || '', it.design_no || '', it.huid || '',
            it.metal_type || 'gold', it.purity || 91.6, it.qty || 1, it.gross_weight || 0, it.stone_weight || 0, it.other_weight || 0,
            it.net, it.fine, it.rate, it.making, it.other, it.gstPct, it.gst, it.amount);
      }

      // payment + ledger
      db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,debit,credit,ref_type,ref_id,created_by)
        VALUES(?,?,?,0,?, 'purchase', ?, ?)`).run(supplier.id, date, `Purchase ${invoiceNo}`, total, purchaseId, req.user.id);
      if (paid > 0) {
        db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,purchase_id,created_by)
          VALUES('supplier',?,?, 'out', ?,?,?,?,?)`)
          .run(supplier.id, date, b.payment_mode || 'cash', paid, invoiceNo, purchaseId, req.user.id);
        db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,debit,credit,ref_type,ref_id,created_by)
          VALUES(?,?,?, ?, 0, 'payment', ?, ?)`).run(supplier.id, date, `Paid against ${invoiceNo}`, paid, purchaseId, req.user.id);
      }
      audit(req.user, 'CREATE_PURCHASE', 'purchases', purchaseId, { invoiceNo, total, supplier: supplier.name });
      return { purchaseId, invoiceNo, total };
    })();

    res.json({ message: `Purchase ${result.invoiceNo} saved • Total ₹${result.total.toLocaleString('en-IN')}`, ...result });
  } catch (e) { next(e); }
});

// bifurcate metal lot into finished jewellery stock
router.post('/metal/:lotId/convert', perm('purchases', 'edit'), (req, res, next) => {
  try {
    const lot = db.prepare('SELECT * FROM metal_stock WHERE id=?').get(req.params.lotId);
    if (!lot) return res.status(404).json({ error: 'Metal lot not found' });
    const b = req.body || {};
    const items = b.items || [];
    if (!items.length) return res.status(400).json({ error: 'No finished items given' });
    const tx = db.transaction(() => {
      let usedWeight = 0;
      for (const it of items) {
        const { net, fine } = computeNet(it);
        usedWeight += net;
        const barcode = 'MC' + lot.id + '-' + Math.floor(Math.random() * 1e9).toString(36).toUpperCase();
        const pr = db.prepare(`INSERT INTO products(sku,barcode,name,category_id,design_no,huid,metal_type,purity,
          gross_weight,stone_weight,other_weight,net_weight,fine_weight,price_type,making_charge,purchase_cost,
          supplier_id,qty,location,status,purchase_rate,purchase_date)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, 'weight', ?,?,?,?,?,1,'Main Counter','in_stock',?,date('now','localtime'))`)
          .run('MS-' + Date.now().toString(36).toUpperCase(), barcode, it.description || 'Finished Item', it.category_id || null,
            it.design_no || '', it.huid || '', lot.metal, it.purity || lot.purity, it.gross_weight || 0, it.stone_weight || 0,
            it.other_weight || 0, net, fine, it.making_charge || 0, it.purchase_cost || 0, b.supplier_id || null, it.rate || 0);
        db.prepare(`INSERT INTO stock_movements(product_id,date,type,qty,weight,to_location,ref_type,ref_no,reason,created_by)
          VALUES(?,?,'conversion',1,?, 'Main Counter', 'metal_lot', ?, 'Bifurcated from metal lot', ?)`)
          .run(pr.lastInsertRowid, today(), net, `LOT-${lot.id}`, req.user.id);
      }
      const remaining = round3(lot.weight - usedWeight);
      if (remaining < -0.001) throw new Error(`Lot has only ${lot.weight}g; items require ${round3(usedWeight)}g`);
      db.prepare('UPDATE metal_stock SET weight=? WHERE id=?').run(round3(Math.max(0, remaining)), lot.id);
      audit(req.user, 'CONVERT_METAL_LOT', 'metal_stock', lot.id, { usedWeight, items: items.length });
      return remaining;
    });
    const remaining = tx();
    res.json({ message: `${items.length} finished item(s) created from metal lot. Remaining metal: ${remaining}g` });
  } catch (e) { next(e); }
});

router.get('/metal/lots', perm('purchases'), (req, res) => {
  const lots = db.prepare(`SELECT m.*, s.name supplier_name, p.invoice_no FROM metal_stock m
    LEFT JOIN purchases p ON p.id=m.purchase_id LEFT JOIN suppliers s ON s.id=p.supplier_id
    WHERE m.weight > 0.001 ORDER BY m.id DESC`).all();
  res.json({ lots });
});

// cancel purchase
router.post('/:id/cancel', perm('purchases', 'cancel'), (req, res, next) => {
  try {
    const p = db.prepare('SELECT * FROM purchases WHERE id=?').get(req.params.id);
    if (!p) return res.status(404).json({ error: 'Purchase not found' });
    if (p.status === 'cancelled') return res.status(400).json({ error: 'Already cancelled' });
    const reason = (req.body || {}).reason;
    if (!reason) return res.status(400).json({ error: 'Cancellation reason required' });
    const tx = db.transaction(() => {
      const items = db.prepare('SELECT * FROM purchase_items WHERE purchase_id=?').all(p.id);
      for (const it of items) {
        if (it.product_id) {
          const prod = db.prepare('SELECT status FROM products WHERE id=?').get(it.product_id);
          if (prod && prod.status === 'sold') throw new Error(`Item "${it.description}" already sold — cannot cancel`);
          if (prod) {
            db.prepare('DELETE FROM products WHERE id=?').run(it.product_id);
            db.prepare('DELETE FROM stock_movements WHERE product_id=?').run(it.product_id);
          }
        }
        if (it.item_type === 'metal') {
          db.prepare('DELETE FROM metal_stock WHERE purchase_id=?').run(p.id);
        }
      }
      db.prepare(`UPDATE purchases SET status='cancelled', notes=notes||' | CANCELLED: ?' WHERE id=?`).run(reason, p.id);
      db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,debit,credit,ref_type,ref_id,created_by)
        VALUES(?,?,?, ?, 0, 'purchase_cancel', ?, ?)`)
        .run(p.supplier_id, today(), `Purchase cancelled ${p.invoice_no} — ${reason}`, p.total, p.id, req.user.id);
      if (p.paid_amount > 0) {
        db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,debit,credit,ref_type,ref_id,created_by)
          VALUES(?,?,?, 0, ?, 'purchase_cancel', ?, ?)`)
          .run(p.supplier_id, today(), `Payment reversed ${p.invoice_no}`, p.paid_amount, p.id, req.user.id);
      }
      audit(req.user, 'CANCEL_PURCHASE', 'purchases', p.id, { invoiceNo: p.invoice_no, reason });
    });
    tx();
    res.json({ message: `Purchase ${p.invoice_no} cancelled. Stock and ledger reversed.` });
  } catch (e) { next(e); }
});

module.exports = router;

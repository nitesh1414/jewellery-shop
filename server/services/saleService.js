// ============================================================
// Sale finalization — THE core transaction of the system.
// POS + UDR + Advance + Payments + Stock + Ledger + Tax + Audit
// All inside ONE sqlite transaction: any failure => full rollback.
// ============================================================
const { db, today, nowTime, getSetting, nextNumber, audit, round2, round3 } = require('../db');
const { calcSaleTotals, calcUdrItem, splitGst } = require('../utils/calc');
const { hasPerm } = require('../utils/auth');

function err(msg, code = 400) { const e = new Error(msg); e.status = code; return e; }

function customerOutstanding(customerId) {
  const row = db.prepare(`SELECT COALESCE(SUM(debit-credit),0) bal FROM customer_ledger WHERE customer_id=?`).get(customerId);
  return round2(row.bal);
}

// ---------- FINALIZE SALE ----------
function finalizeSale(payload, user) {
  const saleCfg = getSetting('sale', {});
  const gstCfg = getSetting('gst', {});
  const udrCfg = getSetting('udr', {});
  const shop = getSetting('shop', {});

  const date = payload.date || today();
  const customerId = Number(payload.customer_id);
  if (!customerId) throw err('Customer is required');
  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(customerId);
  if (!customer) throw err('Customer not found');

  const items = payload.items || [];
  const udrItems = payload.udrItems || [];
  if (!items.length) throw err('At least one new jewellery item is required');

  // ---- 2. validate stock ----
  const productIds = [];
  for (const it of items) {
    if (it.product_id) {
      const p = db.prepare('SELECT * FROM products WHERE id=?').get(Number(it.product_id));
      if (!p) throw err(`Product ${it.product_id} not found`);
      if (p.status !== 'in_stock') throw err(`"${p.name}" (${p.barcode || p.sku}) is not in stock (status: ${p.status})`);
      productIds.push(p.id);
    }
  }
  const dup = productIds.find((id, i) => productIds.indexOf(id) !== i);
  if (dup) throw err('Same product added twice in the bill');

  // ---- 4/5. server-side calculation (NEVER trust client totals) ----
  const interState = !!(gstCfg.inter_state_igst && customer.state && shop.state && customer.state !== shop.state);
  // hydrate stock items from product master — weights/purity come from inventory,
  // not from the client; only rate/charges/discount are accepted as overrides.
  const withGst = items.map((it) => {
    const base = it.product_id
      ? (() => {
          const p = db.prepare('SELECT * FROM products WHERE id=?').get(Number(it.product_id));
          if (!p) throw err(`Product ${it.product_id} not found`);
          return {
            name: p.name, barcode: p.barcode, huid: p.huid, design_no: p.design_no,
            metal_type: p.metal_type, category: db.prepare('SELECT name FROM categories WHERE id=?').get(p.category_id)?.name || '',
            gross_weight: p.gross_weight, stone_weight: p.stone_weight, other_weight: p.other_weight,
            purity: p.purity, wastage_percent: p.wastage_percent,
            making_charge: p.making_charge, making_charge_type: p.making_charge_type,
            price_type: p.price_type, fixed_price: p.fixed_price
          };
        })()
      : { ...it };
    return {
      ...base, ...it, // explicit payload overrides (rate, stone_charges, discount...)
      ...{ // master fields always win for stock integrity
        gross_weight: base.gross_weight, stone_weight: base.stone_weight, other_weight: base.other_weight,
        purity: base.purity, wastage_percent: it.wastage_percent ?? base.wastage_percent,
        making_charge: it.making_charge ?? base.making_charge,
        making_charge_type: it.making_charge_type || base.making_charge_type || 'per_g',
        price_type: base.price_type || 'weight', fixed_price: base.fixed_price,
        name: base.name || it.name, barcode: base.barcode || it.barcode,
        metal_type: base.metal_type || 'gold', category: base.category || it.category
      },
      gst_percent: it.gst_percent != null ? Number(it.gst_percent) : (gstCfg.enabled ? (gstCfg.component_rates ? null : gstCfg.default_rate) : 0)
    };
  });
  const calc = calcSaleTotals({ items: withGst, udrItems, discount: payload.discount, advanceUsed: payload.advanceUsed }, saleCfg, gstCfg, udrCfg);
  const T = calc.totals;
  // component-rates mode needs a per-item percent for storage; use blended effective
  if (gstCfg.component_rates) {
    for (const it of calc.items) {
      const taxable = it.subtotal - it.discount;
      it.gst_percent = taxable > 0 ? round2(it.gst_amount * 100 / taxable) : 0;
    }
  }

  // ---- UDR approval gates ----
  const approvalCfg = udrCfg.approval || {};
  let approvalLevel = null;
  if (approvalCfg.enabled && T.udr_total > 0) {
    if (T.udr_total >= (approvalCfg.owner_threshold || Infinity)) approvalLevel = 'owner';
    else if (T.udr_total >= (approvalCfg.manager_threshold || 0)) approvalLevel = 'manager';
  }
  if (approvalLevel && approvalCfg.strict && !hasPerm(user, 'udr', 'approve')) {
    throw err(`High-value UDR (₹${T.udr_total.toLocaleString('en-IN')}) requires ${approvalLevel} approval before finalizing.`, 403);
  }

  // ---- advance validation ----
  if (T.advance_used > round2(customer.advance_balance + 0.01)) throw err(`Advance used (₹${T.advance_used}) exceeds customer advance balance (₹${customer.advance_balance})`);

  // ---- payments ----
  const payments = (payload.payments || []).filter((p) => Number(p.amount) > 0);
  let paid = round2(payments.reduce((s, p) => s + Number(p.amount), 0));
  if (paid > T.net_payable + 0.01) throw err(`Collected (₹${paid}) exceeds net payable (₹${T.net_payable})`);
  let balance = round2(T.net_payable - paid);
  if (balance > 0.01 && !(saleCfg.allow_credit || hasPerm(user, 'sales', 'edit'))) {
    throw err('Balance payment pending — credit sale not allowed by settings');
  }
  const surplusMode = payload.surplusMode || udrCfg.surplus_mode || 'advance';
  if (T.surplus > 0 && (udrCfg.surplus_requires_approval) && !hasPerm(user, 'udr', 'approve')) {
    throw err(`UDR surplus ₹${T.surplus} requires authorization (Manager/Owner) to settle as ${surplusMode}`, 403);
  }

  const invoiceNo = nextNumber('sale');
  const udrNo = T.udr_total > 0 || udrItems.length > 0 ? nextNumber('udr') : null;

  // ================= ATOMIC TRANSACTION =================
  const tx = db.transaction(() => {
    const invoiceDate = date;
    // 1. sale header
    const info = db.prepare(`INSERT INTO sales
      (invoice_no, customer_id, date, metal_value_total, wastage_total, making_total, stone_total, subtotal,
       discount, taxable_value, gst_amount, round_off, new_jewellery_total, udr_total, advance_used, surplus,
       surplus_mode, net_payable, paid_amount, balance, status, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'completed', ?)`)
      .run(invoiceNo, customerId, invoiceDate, T.metal_value_total, T.wastage_total, T.making_total, T.stone_total,
        T.subtotal, T.discount, T.taxable_value, T.gst_amount, T.round_off, T.new_jewellery_total, T.udr_total,
        T.advance_used, T.surplus, surplusMode, T.net_payable, paid, balance, user.id);
    const saleId = info.lastInsertRowid;

    // 2. sale items with full historical snapshot
    const insItem = db.prepare(`INSERT INTO sale_items
      (sale_id, product_id, barcode, name, huid, design_no, metal_type, category, gross_weight, stone_weight,
       other_weight, net_weight, purity, fine_weight, wastage_percent, wastage_weight, rate, metal_value,
       making_charges, stone_charges, discount, gst_percent, gst_amount, price_type, amount, cost_price)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const it of calc.items) {
      const p = it.product_id ? db.prepare('SELECT * FROM products WHERE id=?').get(Number(it.product_id)) : null;
      insItem.run(saleId, it.product_id || null, it.barcode || p?.barcode || '', it.name || p?.name || 'Item',
        it.huid || p?.huid || '', it.design_no || p?.design_no || '', it.metal_type || p?.metal_type || 'gold',
        it.category || '', it.gross_weight, it.stone_weight, it.other_weight, it.net_weight, it.purity || p?.purity,
        it.fine_weight, it.wastage_percent || 0, it.wastage_weight || 0, it.rate || 0, it.metal_value || 0,
        it.making_charges || 0, it.stone_charges || 0, it.discount || 0, it.gst_percent || 0, it.gst_amount || 0,
        it.price_type || 'weight', it.amount || 0, p ? (p.purchase_cost || 0) : 0);
      // 11. reduce stock
      if (it.product_id) {
        db.prepare(`UPDATE products SET status='sold' WHERE id=?`).run(Number(it.product_id));
        db.prepare(`INSERT INTO stock_movements(product_id,date,type,qty,weight,to_location,ref_type,ref_no,reason,created_by)
          VALUES(?,?, 'sale', 1, ?, 'Sold', 'sale', ?, ?, ?)`)
          .run(Number(it.product_id), invoiceDate, it.net_weight, invoiceNo, 'Sale', user.id);
      }
    }

    // 3. payments + cash/bank books + receipts ledger
    const insPay = db.prepare(`INSERT INTO sale_payments(sale_id, mode, amount, reference, created_by) VALUES(?,?,?,?,?)`);
    for (const p of payments) {
      insPay.run(saleId, p.mode, Number(p.amount), p.reference || '', user.id);
      if (p.mode !== 'advance') {
        db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,sale_id,created_by)
          VALUES('customer',?,?,?,?,?,?,?,?)`)
          .run(customerId, invoiceDate, 'in', p.mode, Number(p.amount), p.reference || '', saleId, user.id);
      }
    }

    // 4. UDR transaction + items + UDR stock (12/13)
    if (udrNo) {
      const udrInfo = db.prepare(`INSERT INTO udr_transactions(udr_no, sale_id, customer_id, date, total_value,
        total_fine_weight, total_net_weight, approval_status, status, created_by)
        VALUES(?,?,?,?,?,?,?,?,'active',?)`)
        .run(udrNo, saleId, customerId, invoiceDate, T.udr_total, T.udr_fine_weight, T.udr_net_weight,
          approvalLevel ? 'pending' : 'approved', user.id);
      const udrId = udrInfo.lastInsertRowid;
      const insUdr = db.prepare(`INSERT INTO udr_items(udr_id, udr_item_no, ornament_name, ornament_type, gross_weight,
        stone_weight, other_weight, net_weight, purity, touch_percent, fine_weight, rate, deduction_percent,
        deductions, deduction_amount, metal_value, exchange_value, remarks)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const insUdrStock = db.prepare(`INSERT INTO udr_stock(udr_item_id, udr_no, customer_id, ornament_name, ornament_type,
        metal_type, gross_weight, net_weight, purity, fine_weight, exchange_value, location, status)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?, 'received')`);
      let idx = 1;
      for (const u of calc.udrItems) {
        const r = insUdr.run(udrId, `${udrNo}/${idx}`, u.ornament_name || 'Old Ornament', u.ornament_type || '',
          u.gross_weight, u.stone_weight, u.other_weight, u.net_weight, u.purity, u.touch_percent || 100,
          u.fine_weight, u.rate, u.deduction_percent || 0, u.deductions, u.deduction_amount, u.metal_value,
          u.exchange_value, u.remarks || '');
        insUdrStock.run(r.lastInsertRowid, udrNo, customerId, u.ornament_name || 'Old Ornament', u.ornament_type || '',
          u.metal_type || 'gold', u.gross_weight, u.net_weight, u.purity, u.fine_weight, u.exchange_value);
        idx++;
      }
      // approval workflow row if needed
      if (approvalLevel) {
        db.prepare(`INSERT INTO udr_approvals(udr_id, level, threshold_type, requested_by, action, comments)
          VALUES(?,?, 'value', ?, 'pending', '')`).run(udrId, approvalLevel, user.id);
      }
    }

    // 5. advance adjustment (22)
    if (T.advance_used > 0) {
      const balAfter = round2(customer.advance_balance - T.advance_used);
      db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,sale_id,reference,notes,created_by)
        VALUES(?,?,?,?,?,'adjust',?,?,'Adjusted against sale',?)`)
        .run(customerId, invoiceDate, 'adjust', T.advance_used, balAfter, saleId, invoiceNo, user.id);
      db.prepare(`UPDATE customers SET advance_balance=? WHERE id=?`).run(balAfter, customerId);
    }

    // 6. surplus settlement (16)
    if (T.surplus > 0) {
      if (surplusMode === 'refund') {
        db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,sale_id,notes,created_by)
          VALUES('customer',?,?, 'out','cash',?,?,?,?,?)`)
          .run(customerId, invoiceDate, T.surplus, saleId, invoiceNo, 'UDR surplus refund', user.id);
      } else if (surplusMode === 'adjust_bill') {
        // settle oldest outstanding balances
        let remaining = T.surplus;
        const dues = db.prepare(`SELECT id, invoice_no, balance FROM sales WHERE customer_id=? AND status='completed' AND balance>0 ORDER BY date, id`).all(customerId);
        for (const d of dues) {
          if (remaining <= 0) break;
          const use = Math.min(remaining, d.balance);
          db.prepare('UPDATE sales SET balance = balance - ?, paid_amount = paid_amount + ? WHERE id=?').run(use, use, d.id);
          db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id)
            VALUES(?,?,?,0,?,?,?)`).run(customerId, invoiceDate, `UDR surplus adjusted against ${d.invoice_no}`, 'adjust', d.id, use);
          remaining = round2(remaining - use);
        }
        if (remaining > 0) { // leftover becomes advance
          const balAfter = round2(customer.advance_balance + remaining);
          db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,sale_id,reference,notes,created_by)
            VALUES(?,?, 'receipt', ?,?,'store_credit',?,?, 'UDR surplus store credit',?)`)
            .run(customerId, invoiceDate, remaining, balAfter, saleId, invoiceNo, user.id);
          db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(balAfter, customerId);
        }
      } else { // advance / store_credit
        const balAfter = round2(customer.advance_balance + T.surplus);
        db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,sale_id,reference,notes,created_by)
          VALUES(?,?, 'receipt', ?,?,?,?,?,?,?)`)
          .run(customerId, invoiceDate, T.surplus, balAfter, surplusMode === 'store_credit' ? 'store_credit' : 'cash', saleId, invoiceNo, `UDR surplus credited (${surplusMode})`, user.id);
        db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(balAfter, customerId);
      }
    }

    // 7. customer ledger (14) — debit sale, credit UDR/advance/receipts
    const insLed = db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
      VALUES(?,?,?,?,?,?,?,?)`);
    insLed.run(customerId, invoiceDate, `Sale Invoice ${invoiceNo}`, T.new_jewellery_total, 0, 'sale', saleId, user.id);
    if (T.udr_total > 0) insLed.run(customerId, invoiceDate, `UDR Exchange ${udrNo}`, 0, T.udr_total, 'udr', saleId, user.id);
    if (T.advance_used > 0) insLed.run(customerId, invoiceDate, `Advance adjusted ${invoiceNo}`, 0, T.advance_used, 'advance', saleId, user.id);
    if (T.surplus > 0 && surplusMode === 'refund') insLed.run(customerId, invoiceDate, `UDR surplus refund ${udrNo}`, 0, T.surplus, 'refund', saleId, user.id);
    const nonAdvPaid = round2(paid - 0);
    if (paid > 0) insLed.run(customerId, invoiceDate, `Payment received ${invoiceNo}`, 0, paid, 'payment', saleId, user.id);

    // 8. tax record (GST)
    if (gstCfg.enabled && T.gst_amount > 0) {
      const split = splitGst(T.taxable_value, T.gst_amount > 0 && T.taxable_value > 0 ? round2(T.gst_amount * 100 / T.taxable_value) : 0, interState);
      db.prepare(`INSERT INTO tax_records(date,ref_type,ref_id,ref_no,hsn_sac,taxable_value,gst_percent,cgst,sgst,igst,total)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(invoiceDate, 'sale', saleId, invoiceNo, shop.hsn_gold || '7113', T.taxable_value,
          round2(T.gst_amount * 100 / (T.taxable_value || 1)), split.cgst, split.sgst, split.igst, T.gst_amount);
    }

    audit(user, 'FINALIZE_SALE', 'sales', saleId, { invoiceNo, total: T.new_jewellery_total, udr: T.udr_total, net: T.net_payable, udrNo });
    return { saleId, invoiceNo, udrNo, totals: T, approvalLevel };
  });

  const result = tx();
  return {
    ...result,
    message: `Sale ${result.invoiceNo} finalized successfully` + (result.udrNo ? ` • UDR ${result.udrNo}` : '')
      + (result.approvalLevel ? ` • UDR pending ${result.approvalLevel} approval` : '')
  };
}

// ---------- CANCEL / REVERSE SALE (+UDR reversal) ----------
function cancelSale(saleId, reason, user) {
  if (!reason || reason.trim().length < 3) throw err('Cancellation reason is required');
  const sale = db.prepare('SELECT * FROM sales WHERE id=?').get(saleId);
  if (!sale) throw err('Sale not found', 404);
  if (sale.status === 'cancelled') throw err('Sale already cancelled');

  const udr = db.prepare('SELECT * FROM udr_transactions WHERE sale_id=?').get(saleId);
  if (udr) {
    const processed = db.prepare(`SELECT COUNT(*) c FROM udr_stock WHERE udr_no=? AND status IN ('melting','refining','manufacturing','converted','completed')`).get(udr.udr_no);
    if (processed.c > 0 && !hasPerm(user, 'udr', 'approve')) {
      throw err('UDR items already sent for processing — Owner authorization required to reverse', 403);
    }
  }

  const tx = db.transaction(() => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE sales SET status='cancelled', cancelled_at=?, cancelled_by=?, cancel_reason=? WHERE id=?`)
      .run(now, user.id, reason, saleId);

    // reverse stock
    const items = db.prepare('SELECT * FROM sale_items WHERE sale_id=?').all(saleId);
    for (const it of items) {
      if (it.product_id) {
        db.prepare(`UPDATE products SET status='in_stock' WHERE id=? AND status='sold'`).run(it.product_id);
        db.prepare(`INSERT INTO stock_movements(product_id,date,type,qty,weight,to_location,ref_type,ref_no,reason,created_by)
          VALUES(?,?, 'return', 1, ?, 'Main Counter', 'sale_cancel', ?, ?, ?)`)
          .run(it.product_id, today(), it.net_weight, sale.invoice_no, `Sale cancelled: ${reason}`, user.id);
      }
    }
    // reverse UDR
    if (udr) {
      db.prepare(`UPDATE udr_transactions SET status='cancelled', cancelled_at=?, cancelled_by=?, cancel_reason=? WHERE id=?`)
        .run(now, user.id, reason, udr.id);
      db.prepare(`UPDATE udr_stock SET status='returned', updated_at=? WHERE udr_no=? AND status NOT IN ('converted','completed')`)
        .run(now, udr.udr_no);
      db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
        VALUES(?,?,?, ?, 0, 'udr_cancel', ?, ?)`)
        .run(sale.customer_id, today(), `UDR reversed ${udr.udr_no} (sale cancelled)`, udr.total_value, udr.id, user.id);
    }
    // reverse advance usage
    if (sale.advance_used > 0) {
      const cust = db.prepare('SELECT advance_balance FROM customers WHERE id=?').get(sale.customer_id);
      const balAfter = round2((cust?.advance_balance || 0) + sale.advance_used);
      db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,sale_id,reference,notes,created_by)
        VALUES(?,?, 'receipt', ?,?, 'adjust', ?, ?, 'Advance restored — sale cancelled', ?)`)
        .run(sale.customer_id, today(), sale.advance_used, balAfter, saleId, sale.invoice_no, user.id);
      db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(balAfter, sale.customer_id);
    }
    // reverse surplus advance credit
    if (sale.surplus > 0 && sale.surplus_mode !== 'refund') {
      const cust = db.prepare('SELECT advance_balance FROM customers WHERE id=?').get(sale.customer_id);
      const balAfter = round2(Math.max(0, (cust?.advance_balance || 0) - sale.surplus));
      db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,sale_id,reference,notes,created_by)
        VALUES(?,?, 'refund', ?,?, 'adjust', ?, ?, 'Surplus credit reversed — sale cancelled', ?)`)
        .run(sale.customer_id, today(), sale.surplus, balAfter, saleId, sale.invoice_no, user.id);
      db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(balAfter, sale.customer_id);
    }
    // reverse receipts ledger + payments
    const pays = db.prepare('SELECT * FROM sale_payments WHERE sale_id=?').all(saleId);
    let paidSum = 0;
    for (const p of pays) {
      if (p.mode !== 'advance') {
        db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,sale_id,notes,created_by)
          VALUES('customer',?,?,'out',?,?,?,?,?,?)`)
          .run(sale.customer_id, today(), p.mode, p.amount, sale.invoice_no, saleId, 'Reversal — sale cancelled', user.id);
      }
      paidSum += p.amount;
    }
    if (paidSum > 0) {
      db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
        VALUES(?,?,?,?,0,'sale_cancel',?,?)`)
        .run(sale.customer_id, today(), `Receipts reversed ${sale.invoice_no}`, paidSum, saleId, user.id);
    }
    // reverse sale ledger
    db.prepare(`INSERT INTO customer_ledger(customer_id,date,particular,debit,credit,ref_type,ref_id,created_by)
      VALUES(?,?,?,0,?, 'sale_cancel', ?, ?)`)
      .run(sale.customer_id, today(), `Sale cancelled ${sale.invoice_no} — ${reason}`, sale.new_jewellery_total, saleId, user.id);
    // reverse tax record
    db.prepare(`DELETE FROM tax_records WHERE ref_type='sale' AND ref_id=?`).run(saleId);

    audit(user, 'CANCEL_SALE', 'sales', saleId, { invoiceNo: sale.invoice_no, reason });
  });
  tx();
  return { message: `Sale ${sale.invoice_no} cancelled. All stock, UDR, ledger and accounting entries reversed.` };
}

function getSaleFull(saleId) {
  const sale = db.prepare(`
    SELECT s.*, c.name customer_name, c.mobile customer_mobile, c.address customer_address,
           c.gstin customer_gstin, c.state customer_state, u.username created_by_name
    FROM sales s JOIN customers c ON c.id=s.customer_id LEFT JOIN users u ON u.id=s.created_by
    WHERE s.id=?`).get(saleId);
  if (!sale) return null;
  const items = db.prepare('SELECT * FROM sale_items WHERE sale_id=? ORDER BY id').all(saleId);
  const payments = db.prepare('SELECT * FROM sale_payments WHERE sale_id=? ORDER BY id').all(saleId);
  const udr = db.prepare('SELECT * FROM udr_transactions WHERE sale_id=?').get(saleId);
  const udrItems = udr ? db.prepare('SELECT * FROM udr_items WHERE udr_id=? ORDER BY id').all(udr.id) : [];
  return { sale, items, payments, udr, udrItems };
}

module.exports = { finalizeSale, cancelSale, getSaleFull, customerOutstanding };

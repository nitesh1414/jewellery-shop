// ============================================================
// Seed — roles, admin, categories, rates, demo shop data.
// Idempotent: only runs baseline when tables are empty.
// Run full demo:  node server/db/seed.js --demo
// ============================================================
const bcrypt = require('bcryptjs');
const { db, migrate, today, getSetting, setSetting, round2, round3 } = require('./index');
const defaults = require('./defaults');
const { ROLE_DEFAULTS } = require('../utils/auth');

function ensureBaseline() {
  migrate();
  // settings defaults (never overwrite existing)
  for (const [k, v] of Object.entries(defaults)) if (getSetting(k) === null) setSetting(k, v);

  // roles
  for (const [name, permissions] of Object.entries(ROLE_DEFAULTS)) {
    const exists = db.prepare('SELECT id FROM roles WHERE name=?').get(name);
    if (!exists) {
      db.prepare('INSERT INTO roles(name,description,permissions,is_system) VALUES(?,?,?,1)')
        .run(name, `${name} role`, JSON.stringify(permissions));
    }
  }
  // super admin
  const adminRole = db.prepare('SELECT id FROM roles WHERE name=?').get('Super Admin');
  if (!db.prepare('SELECT id FROM users WHERE username=?').get('admin')) {
    db.prepare('INSERT INTO users(username,password_hash,full_name,role_id,mobile) VALUES(?,?,?,?,?)')
      .run('admin', bcrypt.hashSync('admin123', 10), 'Shop Owner (Admin)', adminRole.id, '9999999999');
  }
  // staff demo users
  const staff = [['manager', 'Rahul Mehta', 'Manager'], ['sales1', 'Priya Sharma', 'Sales Executive'], ['cashier', 'Amit Patel', 'Cashier'], ['accountant', 'Neha Joshi', 'Accountant'], ['inventory', 'Vikram Singh', 'Inventory Manager']];
  for (const [u, name, role] of staff) {
    if (!db.prepare('SELECT id FROM users WHERE username=?').get(u)) {
      const r = db.prepare('SELECT id FROM roles WHERE name=?').get(role);
      db.prepare('INSERT INTO users(username,password_hash,full_name,role_id) VALUES(?,?,?,?)')
        .run(u, bcrypt.hashSync('pass123', 10), name, r.id);
    }
  }
  // categories
  const cats = ['Ring', 'Earrings', 'Necklace', 'Chain', 'Bangle', 'Bracelet', 'Pendant', 'Mangalsutra', 'Nose Pin', 'Anklet', 'Coin', 'Silver Jewellery', 'Diamond Jewellery', 'Customized Jewellery', 'Other'];
  for (const c of cats) {
    if (!db.prepare('SELECT id FROM categories WHERE name=?').get(c)) {
      db.prepare('INSERT INTO categories(name,metal_type) VALUES(?,?)').run(c, c === 'Silver Jewellery' ? 'silver' : c === 'Diamond Jewellery' ? 'gold' : 'gold');
    }
  }
  return db.prepare('SELECT COUNT(*) v FROM users').get().v > 0;
}

// -------- rates for last 30 days --------
function seedRates() {
  if (db.prepare('SELECT COUNT(*) v FROM metal_rates').get().v > 0) return;
  const base = { 'gold|99.9': 7350, 'gold|91.6': 6737, 'gold|75': 5512, 'silver|99.9': 92, 'silver|92.5': 85.2, 'platinum|95': 3150 };
  for (let i = 29; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const drift = Math.sin(i / 5) * 60 + (29 - i) * 8;
    for (const [key, rate] of Object.entries(base)) {
      const [metal, purity] = key.split('|');
      db.prepare(`INSERT INTO metal_rates(metal,purity,rate,unit,date,time,effective_from,updated_by)
        VALUES(?,?,?,?,?,?,?,1)`).run(metal, Number(purity), round2(rate + drift * (metal === 'gold' ? 1 : metal === 'silver' ? 0.02 : 0.3)),
        'gram', date, '10:00:00', `${date} 10:00:00`);
    }
  }
}

// -------- demo masters + transactions --------
function seedDemo() {
  if (db.prepare('SELECT COUNT(*) v FROM customers').get().v > 0) return;

  const customers = [
    ['Anjali Deshmukh', '9822011111', 'anjali@gmail.com', 'Nagpur', 'Maharashtra'], ['Rakesh Kumar', '9822022222', '', 'Mumbai', 'Maharashtra'],
    ['Sunita Agarwal', '9822033333', 'sunita@outlook.com', 'Pune', 'Maharashtra'], ['Mohammed Irfan', '9822044444', '', 'Nagpur', 'Maharashtra'],
    ['Kavita Reddy', '9822055555', '', 'Hyderabad', 'Telangana'], ['Sanjay Gupta', '9822066666', 'sanjay@yahoo.in', 'Delhi', 'Delhi'],
    ['Meera Nair', '9822077777', '', 'Kochi', 'Kerala'], ['Prakash Joshi', '9822088888', '', 'Indore', 'Madhya Pradesh'],
    ['Farida Sheikh', '9822099999', 'farida@gmail.com', 'Mumbai', 'Maharashtra'], ['Vikas Chauhan', '9822101010', '', 'Surat', 'Gujarat'],
    ['Lakshmi Iyer', '9822111110', '', 'Chennai', 'Tamil Nadu'], ['Deepak Soni', '9822121210', 'deepak@soni.in', 'Jaipur', 'Rajasthan']
  ];
  for (const [name, mobile, email, city, state] of customers) {
    db.prepare(`INSERT INTO customers(code,name,mobile,email,address,city,state,dob,anniversary,gstin,advance_balance)
      VALUES(?,?,?,?,?,?,?,?,?,?,0)`)
      .run('C' + String(1000 + Math.floor(Math.random() * 9000)), name, mobile, email, `${Math.floor(Math.random() * 200) + 1}, Main Road`, city, state,
        `19${80 + Math.floor(Math.random() * 15)}-0${Math.ceil(Math.random() * 9)}-1${Math.floor(Math.random() * 9)}`, null, '');
  }

  const suppliers = [
    ['Kalyan Suppliers Pvt Ltd', 'Ravi Menon', '9833000011', 'Mumbai', 'Maharashtra', '27AAACK1234M1Z7'],
    ['Rajkot Bullion House', 'Jatin Bhai', '9833000022', 'Rajkot', 'Gujarat', '24AABCR5678L1Z3'],
    ['Surat Diamond Co', 'Kiran Bhai', '9833000033', 'Surat', 'Gujarat', '24AACCS9012K1Z9'],
    ['Chennai Silvers', 'Murugan S', '9833000044', 'Chennai', 'Tamil Nadu', '33AAECC3456N1Z1']
  ];
  for (const [name, contact, mobile, city, state, gstin] of suppliers) {
    db.prepare(`INSERT INTO suppliers(code,name,contact_person,mobile,city,state,gstin) VALUES(?,?,?,?,?,?,?)`)
      .run('S' + String(100 + Math.floor(Math.random() * 900)), name, contact, mobile, city, state, gstin);
  }

  // products across categories
  const cat = (name) => db.prepare('SELECT id FROM categories WHERE name=?').get(name).id;
  const sup = () => db.prepare('SELECT id FROM suppliers ORDER BY RANDOM() LIMIT 1').get().id;
  const prodDefs = [
    ['Ring', 'Ladies Fancy Ring', 91.6, 4.2, 0.3, 12, 450], ['Ring', 'Mens Signet Ring', 91.6, 7.8, 0, 11, 380],
    ['Ring', 'Couple Band Ring', 75, 3.5, 0, 9, 400], ['Earrings', 'Jhumka Earrings', 91.6, 8.5, 0.6, 13, 520],
    ['Earrings', 'Stud Earrings', 91.6, 3.1, 0.2, 10, 480], ['Earrings', 'Drop Earrings', 75, 4.8, 0.4, 12, 460],
    ['Necklace', 'Maharashtrian Necklace', 91.6, 32.5, 2.2, 14, 550], ['Necklace', 'Rani Haar', 91.6, 48.0, 3.0, 15, 620],
    ['Chain', 'Rope Chain 20"', 91.6, 12.4, 0, 11, 420], ['Chain', 'Box Chain 22"', 91.6, 15.8, 0, 11, 440],
    ['Bangle', 'Kada Bangle Pair', 91.6, 28.6, 0, 12, 480], ['Bangle', 'Ladies Fancy Bangle', 91.6, 9.8, 0.5, 13, 510],
    ['Bracelet', 'Chain Bracelet', 91.6, 11.2, 0, 12, 470], ['Pendant', 'Ganesh Pendant', 91.6, 5.6, 0.4, 10, 500],
    ['Mangalsutra', 'Traditional Mangalsutra', 91.6, 14.5, 0.8, 14, 560], ['Nose Pin', 'Diamond Nose Pin', 75, 1.2, 0.15, 8, 900],
    ['Anklet', 'Silver Payal', 92.5, 25.0, 0, 10, 60], ['Coin', 'Gold Coin 10g', 99.9, 10.0, 0, 0, 350],
    ['Coin', 'Gold Coin 5g', 99.9, 5.0, 0, 0, 350], ['Coin', 'Silver Coin 100g', 99.9, 100.0, 0, 0, 40],
    ['Silver Jewellery', 'Silver Bangle', 92.5, 18.0, 0, 10, 55], ['Silver Jewellery', 'Silver Chain', 92.5, 22.0, 0, 10, 50],
    ['Diamond Jewellery', 'Diamond Ring 0.25ct', 75, 3.8, 0.5, 9, 3000], ['Diamond Jewellery', 'Diamond Pendant 0.15ct', 75, 2.6, 0.3, 9, 3200],
    ['Customized Jewellery', 'Name Pendant', 91.6, 4.5, 0, 10, 700], ['Other', 'Gold Beads Strand', 91.6, 16.0, 0, 8, 400]
  ];
  const rand = (a, b) => a + Math.random() * (b - a);
  for (const [catName, name, purity, gross, stone, wast, making] of prodDefs) {
    const metal = catName === 'Silver Jewellery' ? 'silver' : 'gold';
    const rate = metal === 'silver' ? 85 : 6737;
    const net = round3(gross - stone);
    const barcode = `SJ${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 900 + 100)}`;
    db.prepare(`INSERT INTO products(sku,barcode,name,category_id,design_no,huid,metal_type,purity,gross_weight,stone_weight,
      net_weight,fine_weight,stone_details,price_type,making_charge,making_charge_type,wastage_percent,purchase_cost,
      supplier_id,qty,location,status,purchase_rate,purchase_date)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'weight',?,'per_g',?,?,?,1,'Main Counter','in_stock',?,date('now','localtime','-30 days'))`)
      .run('SKU-' + Math.random().toString(36).slice(2, 8).toUpperCase(), barcode, name, cat(catName),
        'D-' + Math.floor(Math.random() * 9000 + 1000), 'HUID' + Math.floor(Math.random() * 9e6 + 1e6), metal, purity,
        gross, stone, net, round3(net * purity / 100), stone > 0 ? `${stone}g stones` : '', making, wast,
        round2(net * rate + making * net + stone * 1500), sup(), rate);
  }
  // clone extra pieces so stock stays full after demo sales
  const extras = db.prepare('SELECT * FROM products LIMIT 40').all();
  for (const p of extras) {
    for (let copy = 0; copy < 2; copy++) {
      const barcode = `SJ${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 900 + 100)}${copy}`;
      db.prepare(`INSERT INTO products(sku,barcode,name,category_id,design_no,huid,metal_type,purity,gross_weight,stone_weight,
        net_weight,fine_weight,price_type,making_charge,making_charge_type,wastage_percent,purchase_cost,qty,location,status,purchase_rate)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'weight',?,'per_g',?,?,1,'Main Counter','in_stock',?)`)
        .run('SKU-' + Math.random().toString(36).slice(2, 8).toUpperCase(), barcode, p.name, p.category_id, p.design_no,
          'HUID' + Math.floor(Math.random() * 9e6 + 1e6), p.metal_type, p.purity, p.gross_weight, p.stone_weight, p.net_weight,
          p.fine_weight, p.making_charge, p.wastage_percent, p.purchase_cost, p.purchase_rate);
    }
  }

  // purchases (2 finished + 1 metal lot)
  const s1 = db.prepare('SELECT * FROM suppliers LIMIT 1').get();
  const pur = db.prepare(`INSERT INTO purchases(invoice_no,supplier_id,date,subtotal,making_total,other_charges,gst_amount,total,paid_amount,balance,payment_mode,item_type,status,created_by)
    VALUES('PUR-SUP-0001',?,date('now','localtime','-20 days'),580000,25000,0,18150,623150,623150,0,'bank','finished','completed',1)`).run(s1.id);
  db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,credit,ref_type,ref_id,created_by) VALUES(?,date('now','localtime','-20 days'),'Purchase PUR-SUP-0001',623150,'purchase',?,1)`).run(s1.id, pur.lastInsertRowid);
  const pur2 = db.prepare(`INSERT INTO purchases(invoice_no,supplier_id,date,subtotal,making_total,other_charges,gst_amount,total,paid_amount,balance,payment_mode,item_type,status,created_by)
    VALUES('PUR-SUP-0002',?,date('now','localtime','-10 days'),1850000,0,0,55500,1905500,1500000,405500,'bank','metal','completed',1)`).run(s1.id);
  db.prepare(`INSERT INTO supplier_ledger(supplier_id,date,particular,credit,ref_type,ref_id,created_by) VALUES(?,date('now','localtime','-10 days'),'Purchase PUR-SUP-0002 (metal)',1905500,'purchase',?,1)`).run(s1.id, pur2.lastInsertRowid);
  db.prepare(`INSERT INTO metal_stock(metal,purity,weight,initial_weight,purchase_id,location) VALUES('gold',99.9,250,250,?,'Vault')`).run(pur2.lastInsertRowid);

  // repairs + orders + expenses
  const custs = db.prepare('SELECT * FROM customers').all();
  const repairTypes = ['Polishing', 'Size change', 'Chain soldering', 'Stone setting', 'Rhodium plating', 'Clasp replacement'];
  const statuses = ['received', 'inspection', 'repairing', 'ready', 'delivered', 'delivered'];
  for (let i = 0; i < 8; i++) {
    const c = custs[Math.floor(Math.random() * custs.length)];
    const st = statuses[i % statuses.length];
    db.prepare(`INSERT INTO repairs(job_no,customer_id,ornament,weight,repair_type,estimated_charges,charges,expected_delivery,actual_delivery,status,paid_amount,remarks)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('JOB-' + String(1001 + i), c.id, ['Ring', 'Chain', 'Bangle', 'Necklace'][i % 4], round2(rand(3, 20)), repairTypes[i % repairTypes.length],
        Math.round(rand(300, 2500)), Math.round(rand(300, 2500)),
        `2026-0${9 - Math.floor(i / 3)}-${String(5 + i).padStart(2, '0')}`,
        st === 'delivered' ? today() : null, st, st === 'delivered' ? 1 : 0, '');
  }
  for (let i = 0; i < 5; i++) {
    const c = custs[Math.floor(Math.random() * custs.length)];
    db.prepare(`INSERT INTO orders(order_no,customer_id,design,metal,purity,weight,stone,customization,estimated_amount,advance,delivery_date,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('ORD-' + String(2001 + i), c.id, 'Custom ' + ['Temple Necklace', 'Name Bracelet', 'Bridlet Set', 'Kada', 'Pendant'][i], 'gold', 91.6,
        round2(rand(10, 50)), i % 2 ? 'Ruby + Pearl' : '', 'Engraving required', Math.round(rand(50000, 400000)), Math.round(rand(10000, 50000)),
        `2026-09-${String(10 + i).padStart(2, '0')}`, ['pending', 'in_progress', 'ready', 'pending', 'in_progress'][i]);
  }
  for (const [cat2, amt] of [['Shop Rent', 45000], ['Electricity', 6200], ['Staff Salary', 88000], ['Security', 12000], ['Misc', 3400]]) {
    const dOff = new Date(); dOff.setDate(dOff.getDate() - Math.floor(rand(1, 25)));
    const dStr = `${dOff.getFullYear()}-${String(dOff.getMonth() + 1).padStart(2, '0')}-${String(dOff.getDate()).padStart(2, '0')}`;
    db.prepare(`INSERT INTO expenses(date,category,amount,mode,notes,created_by) VALUES(?,?,?,'cash','',1)`).run(dStr, cat2, amt);
  }

  // advances for 2 customers
  for (const cid of [custs[0].id, custs[3].id]) {
    const amt = [15000, 25000][Math.floor(Math.random() * 2)];
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
    db.prepare(`INSERT INTO customer_advances(customer_id,date,type,amount,balance_after,mode,reference,notes,created_by)
      VALUES(?,date('now','localtime','-5 days'),'receipt',?,?, 'upi','ADV-SEED','Advance deposit',1)`).run(cid, amt, amt);
    db.prepare('UPDATE customers SET advance_balance=? WHERE id=?').run(amt, cid);
    db.prepare(`INSERT INTO payments(party_type,party_id,date,direction,mode,amount,reference,notes,created_by)
      VALUES('customer',?,date('now','localtime','-5 days'),'in','upi',?, 'ADV-SEED','Advance deposit',1)`).run(cid, amt);
  }
}

// -------- demo sales (uses the real finalization service => full ledger/stock/UDR integration) --------
function seedSales() {
  if (db.prepare('SELECT COUNT(*) v FROM sales').get().v > 0) return;
  const { finalizeSale } = require('../services/saleService');
  const admin = db.prepare(`SELECT u.*, r.name role_name FROM users u JOIN roles r ON r.id=u.role_id WHERE u.username='admin'`).get();
  const custs = db.prepare('SELECT * FROM customers').all();
  const oldNames = [['Old Ring', 'Ring'], ['Old Chain', 'Chain'], ['Old Bangle', 'Bangle'], ['Old Earrings', 'Earrings'], ['Old Necklace', 'Necklace']];
  const modes = ['cash', 'upi', 'card', 'bank'];
  let invoiceCount = 0;

  for (let i = 0; i < 42; i++) {
    const d = new Date(); d.setDate(d.getDate() - Math.floor(Math.random() * 28));
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const pool = db.prepare(`SELECT * FROM products WHERE status='in_stock' AND category_id IS NOT NULL LIMIT 40`).all();
    if (pool.length < 3) break;
    const nItems = 1 + Math.floor(Math.random() * 2);
    const items = [];
    const used = new Set();
    while (items.length < nItems) {
      const p = pool[Math.floor(Math.random() * pool.length)];
      if (used.has(p.id)) continue;
      used.add(p.id);
      const rate24 = 7350 + (28 - Math.floor(Math.random() * 25)) * 4;
      items.push({
        product_id: p.id, name: p.name, barcode: p.barcode, huid: p.huid, design_no: p.design_no,
        metal_type: p.metal_type, category: db.prepare('SELECT name FROM categories WHERE id=?').get(p.category_id)?.name || '',
        gross_weight: p.gross_weight, stone_weight: p.stone_weight, other_weight: p.other_weight,
        purity: p.purity, rate: round2(p.metal_type === 'silver' ? 85 : rate24 * p.purity / 100 / (p.purity >= 99 ? 0.999 : 1) * (p.purity >= 99 ? 1 : 1)),
        wastage_percent: p.wastage_percent, making_charge: p.making_charge, making_charge_type: 'per_g',
        stone_charges: p.stone_weight > 0 ? round2(p.stone_weight * 1500) : 0, discount: Math.random() < 0.3 ? 500 : 0,
        gst_percent: 3, price_type: 'weight'
      });
    }
    // ~40% of bills carry UDR exchange
    const udrItems = [];
    if (Math.random() < 0.4) {
      const n = 1 + Math.floor(Math.random() * 2);
      for (let j = 0; j < n; j++) {
        const [nm, type] = oldNames[Math.floor(Math.random() * oldNames.length)];
        const gross = round2(rand(4, 30));
        const stone = Math.random() < 0.3 ? round2(rand(0.2, 1.5)) : 0;
        udrItems.push({
          ornament_name: nm, ornament_type: type, gross_weight: gross, stone_weight: stone, other_weight: 0,
          purity: 91.6 + Math.round(rand(-3, 3)), touch_percent: 100, rate: round2(7350 - Math.floor(Math.random() * 200)),
          deduction_percent: Math.random() < 0.2 ? 1 : 0, remarks: ''
        });
      }
    }
    const c = custs[Math.floor(Math.random() * custs.length)];
    const advanceUsed = (c.advance_balance > 5000 && Math.random() < 0.15) ? round2(Math.min(c.advance_balance, 5000)) : 0;

    // first compute net payable via preview to split payments
    const { calcSaleTotals } = require('../utils/calc');
    const gstCfg = getSetting('gst', {}), saleCfg = getSetting('sale', {}), udrCfg = getSetting('udr', {});
    const prev = calcSaleTotals({ items, udrItems, discount: 0, advanceUsed }, saleCfg, gstCfg, udrCfg);
    const net = prev.totals.net_payable;
    const payments = [];
    let remaining = net;
    if (net > 0) {
      if (Math.random() < 0.4 && net > 2000) {
        const first = Math.round(net * (0.3 + Math.random() * 0.4));
        payments.push({ mode: modes[Math.floor(Math.random() * modes.length)], amount: first });
        remaining = round2(net - first);
      }
      payments.push({ mode: modes[Math.floor(Math.random() * modes.length)], amount: remaining });
    }
    try {
      finalizeSale({ customer_id: c.id, date, items, udrItems, discount: 0, advanceUsed, payments, surplusMode: 'advance' }, admin);
      invoiceCount++;
    } catch (e) { console.warn('seed sale skipped:', e.message); }
  }
  console.log(`Seeded ${invoiceCount} sales (with UDR exchanges)`);
}

function rand(a, b) { return a + Math.random() * (b - a); }

if (require.main === module) {
  ensureBaseline();
  seedRates();
  if (process.argv.includes('--demo') || process.argv.includes('--force')) { seedDemo(); seedSales(); }
  else if (process.env.SEED_DEMO === '1') { seedDemo(); seedSales(); }
  console.log('Seed complete. Login: admin / admin123');
}

module.exports = { ensureBaseline, seedRates, seedDemo, seedSales };

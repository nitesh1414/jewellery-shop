// ============================================================
// Catalog — categories, products (jewellery master), tags, barcode
// ============================================================
const router = require('express').Router();
const { db, today, getSetting, nextNumber, audit, round3, round2 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// ---------------- Categories ----------------
router.get('/categories', perm('categories'), (req, res) => {
  res.json({ categories: db.prepare(`SELECT c.*, p.name parent_name FROM categories c LEFT JOIN categories p ON p.id=c.parent_id ORDER BY c.id`).all() });
});
router.post('/categories', perm('categories', 'add'), (req, res, next) => {
  try {
    const { name, parent_id, metal_type = 'gold' } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Category name required' });
    const r = db.prepare('INSERT INTO categories(name,parent_id,metal_type) VALUES(?,?,?)').run(name, parent_id || null, metal_type);
    audit(req.user, 'CREATE_CATEGORY', 'categories', r.lastInsertRowid, { name });
    res.json({ message: `Category ${name} added`, id: r.lastInsertRowid });
  } catch (e) { e.message.includes('UNIQUE') ? res.status(400).json({ error: 'Category already exists' }) : next(e); }
});
router.put('/categories/:id', perm('categories', 'edit'), (req, res, next) => {
  try {
    const c = db.prepare('SELECT * FROM categories WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Category not found' });
    db.prepare('UPDATE categories SET name=?, metal_type=? WHERE id=?').run(req.body.name || c.name, req.body.metal_type || c.metal_type, c.id);
    audit(req.user, 'UPDATE_CATEGORY', 'categories', c.id, { name: req.body.name });
    res.json({ message: 'Category updated' });
  } catch (e) { next(e); }
});
router.delete('/categories/:id', perm('categories', 'delete'), (req, res, next) => {
  try {
    const used = db.prepare('SELECT COUNT(*) c FROM products WHERE category_id=?').get(req.params.id);
    if (used.c > 0) return res.status(400).json({ error: `Category has ${used.c} products` });
    db.prepare('DELETE FROM categories WHERE id=?').run(req.params.id);
    audit(req.user, 'DELETE_CATEGORY', 'categories', req.params.id, {});
    res.json({ message: 'Category deleted' });
  } catch (e) { next(e); }
});

// ---------------- Products ----------------
function computeProduct(p) {
  const net = round3((p.gross_weight || 0) - (p.stone_weight || 0) - (p.other_weight || 0));
  const fine = round3(net * (p.purity || 0) / 100);
  return { ...p, net_weight: net, fine_weight: fine };
}

router.get('/products', perm('products'), (req, res) => {
  const { q, category_id, metal, status, gender, limit = 100, offset = 0, all } = req.query;
  let sql = `SELECT p.*, c.name category_name, s.name supplier_name FROM products p
    LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN suppliers s ON s.id=p.supplier_id WHERE 1=1`;
  const args = [];
  if (q) { sql += ` AND (p.name LIKE ? OR p.barcode LIKE ? OR p.sku LIKE ? OR p.design_no LIKE ? OR p.huid LIKE ?)`; const like = `%${q}%`; args.push(like, like, like, like, like); }
  if (category_id) { sql += ' AND p.category_id=?'; args.push(Number(category_id)); }
  if (metal) { sql += ' AND p.metal_type=?'; args.push(metal); }
  if (status) { sql += ' AND p.status=?'; args.push(status); }
  if (gender) { sql += ' AND p.gender=?'; args.push(gender); }
  const total = db.prepare(sql.replace('SELECT p.*, c.name category_name, s.name supplier_name', 'SELECT COUNT(*) AS c')).get(...args).c;
  sql += ` ORDER BY p.id DESC LIMIT ? OFFSET ?`;
  args.push(Number(limit), Number(offset));
  const products = db.prepare(sql).all(...args).map(computeProduct);
  res.json({ products, total });
});

// POS quick search (in-stock only, minimal fields)
router.get('/products/pos-search', perm('pos'), (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ products: [] });
  const like = `%${q}%`;
  const products = db.prepare(`SELECT p.id, p.name, p.barcode, p.sku, p.huid, p.design_no, p.metal_type, p.purity,
      p.gross_weight, p.stone_weight, p.other_weight, p.net_weight, p.fine_weight, p.price_type, p.fixed_price,
      p.making_charge, p.making_charge_type, p.wastage_percent, p.image, c.name category
    FROM products p LEFT JOIN categories c ON c.id=p.category_id
    WHERE p.status='in_stock' AND (p.barcode=? OR p.name LIKE ? OR p.sku LIKE ? OR p.design_no LIKE ? OR p.huid LIKE ?)
    ORDER BY (p.barcode=?) DESC, p.name LIMIT 25`).all(q, like, like, like, like, q).map(computeProduct);
  res.json({ products });
});

router.get('/products/:id', perm('products'), (req, res) => {
  const p = db.prepare(`SELECT p.*, c.name category_name, s.name supplier_name FROM products p
    LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN suppliers s ON s.id=p.supplier_id WHERE p.id=?`).get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  const movements = db.prepare('SELECT sm.*, u.username FROM stock_movements sm LEFT JOIN users u ON u.id=sm.created_by WHERE sm.product_id=? ORDER BY sm.id DESC LIMIT 50').all(p.id);
  res.json({ product: computeProduct(p), movements });
});

router.post('/products', perm('products', 'add'), (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Product name required' });
    const bc = b.barcode || generateBarcode();
    const computed = computeProduct(b);
    const r = db.prepare(`INSERT INTO products(sku,barcode,name,category_id,subcategory,design_no,huid,metal_type,purity,
      gross_weight,stone_weight,other_weight,net_weight,fine_weight,diamond_details,stone_details,price_type,
      making_charge,making_charge_type,wastage_percent,wastage_weight,purchase_cost,fixed_price,supplier_id,image,
      gender,qty,location,status,purchase_rate,purchase_date)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(b.sku || 'SKU-' + Date.now().toString(36).toUpperCase(), bc, b.name, b.category_id || null, b.subcategory || '',
        b.design_no || '', b.huid || '', b.metal_type || 'gold', b.purity || 91.6,
        b.gross_weight || 0, b.stone_weight || 0, b.other_weight || 0, computed.net_weight, computed.fine_weight,
        b.diamond_details || '', b.stone_details || '', b.price_type || 'weight',
        b.making_charge || 0, b.making_charge_type || 'per_g', b.wastage_percent || 0,
        round3((computed.net_weight) * (b.wastage_percent || 0) / 100), b.purchase_cost || 0, b.fixed_price || 0,
        b.supplier_id || null, b.image || '', b.gender || 'unisex', b.qty || 1, b.location || 'Main Counter',
        b.status || 'in_stock', b.purchase_rate || 0, b.purchase_date || today());
    db.prepare(`INSERT INTO stock_movements(product_id,date,type,qty,weight,to_location,ref_type,ref_no,reason,created_by)
      VALUES(?,?,'purchase',?,?,?,'master','OPENING',?,?)`)
      .run(r.lastInsertRowid, today(), b.qty || 1, computed.net_weight, b.location || 'Main Counter', b.status === 'in_stock' ? 'Opening/manual entry' : 'Created', req.user.id);
    audit(req.user, 'CREATE_PRODUCT', 'products', r.lastInsertRowid, { name: b.name, barcode: bc });
    res.json({ message: `Product "${b.name}" added`, id: r.lastInsertRowid, barcode: bc });
  } catch (e) {
    e.message.includes('UNIQUE') ? res.status(400).json({ error: 'Barcode/SKU already exists' }) : next(e);
  }
});

router.put('/products/:id', perm('products', 'edit'), (req, res, next) => {
  try {
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
    if (!p) return res.status(404).json({ error: 'Product not found' });
    if (p.status === 'sold') return res.status(400).json({ error: 'Sold product cannot be edited (historical record)' });
    const b = { ...p, ...req.body };
    const computed = computeProduct(b);
    db.prepare(`UPDATE products SET name=?,category_id=?,subcategory=?,design_no=?,huid=?,metal_type=?,purity=?,
      gross_weight=?,stone_weight=?,other_weight=?,net_weight=?,fine_weight=?,diamond_details=?,stone_details=?,
      price_type=?,making_charge=?,making_charge_type=?,wastage_percent=?,wastage_weight=?,purchase_cost=?,
      fixed_price=?,supplier_id=?,image=?,gender=?,location=?,status=? WHERE id=?`)
      .run(b.name, b.category_id || null, b.subcategory, b.design_no, b.huid, b.metal_type, b.purity,
        b.gross_weight, b.stone_weight, b.other_weight, computed.net_weight, computed.fine_weight, b.diamond_details,
        b.stone_details, b.price_type, b.making_charge, b.making_charge_type, b.wastage_percent,
        round3(computed.net_weight * (b.wastage_percent || 0) / 100), b.purchase_cost, b.fixed_price,
        b.supplier_id || null, b.image, b.gender, b.location, b.status, p.id);
    audit(req.user, 'UPDATE_PRODUCT', 'products', p.id, { name: b.name });
    res.json({ message: 'Product updated' });
  } catch (e) { next(e); }
});

router.delete('/products/:id', perm('products', 'delete'), (req, res, next) => {
  try {
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
    if (!p) return res.status(404).json({ error: 'Product not found' });
    const sold = db.prepare('SELECT COUNT(*) c FROM sale_items WHERE product_id=?').get(p.id);
    if (sold.c > 0) return res.status(400).json({ error: 'Product has sales history — cannot delete' });
    db.prepare('DELETE FROM products WHERE id=?').run(p.id);
    audit(req.user, 'DELETE_PRODUCT', 'products', p.id, { name: p.name });
    res.json({ message: 'Product deleted' });
  } catch (e) { next(e); }
});

function generateBarcode() {
  const cfg = getSetting('barcode', {});
  const rnd = () => Math.floor(Math.random() * 10);
  let digits = '';
  for (let i = 0; i < 9; i++) digits += rnd();
  return `${cfg.prefix || 'SJ'}${today().replace(/-/g, '').slice(2)}${digits}`;
}

// ---------------- Tags ----------------
router.get('/tags', perm('tags'), (req, res) => {
  const tags = db.prepare(`SELECT t.*, p.name product_name, p.barcode, p.huid, p.gross_weight, p.net_weight, p.purity,
    p.making_charge, p.fixed_price, u.username FROM jewellery_tags t
    JOIN products p ON p.id=t.product_id LEFT JOIN users u ON u.id=t.printed_by ORDER BY t.id DESC LIMIT 200`).all();
  res.json({ tags });
});

router.post('/tags/print', perm('tags', 'print'), (req, res, next) => {
  try {
    const { product_ids = [], copies = 1, is_duplicate = false } = req.body || {};
    if (!product_ids.length) return res.status(400).json({ error: 'No products selected' });
    const shop = getSetting('shop', {});
    const created = [];
    const tx = db.transaction(() => {
      for (const pid of product_ids) {
        const p = db.prepare('SELECT * FROM products WHERE id=?').get(Number(pid));
        if (!p) continue;
        const tagCode = nextNumber('tag');
        const r = db.prepare(`INSERT INTO jewellery_tags(product_id,tag_code,printed_at,printed_by,copies,is_duplicate)
          VALUES(?,?,datetime('now','localtime'),?,?,?)`).run(p.id, tagCode, req.user.id, Number(copies) || 1, is_duplicate ? 1 : 0);
        created.push(r.lastInsertRowid);
      }
      audit(req.user, 'PRINT_TAGS', 'jewellery_tags', product_ids.join(','), { count: product_ids.length, copies });
    });
    tx();
    res.json({ message: `${product_ids.length} tag(s) queued for printing (${copies} copy each)`, tagIds: created, shop });
  } catch (e) { next(e); }
});

// tag data for printing (single or bulk)
router.post('/tags/data', perm('tags'), (req, res) => {
  const { product_ids = [] } = req.body || {};
  const shop = getSetting('shop', {});
  const items = product_ids.map((pid) => {
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(Number(pid));
    if (!p) return null;
    const tag = db.prepare('SELECT tag_code FROM jewellery_tags WHERE product_id=? ORDER BY id DESC LIMIT 1').get(p.id);
    const rate = db.prepare(`SELECT rate, unit FROM metal_rates WHERE metal=? ORDER BY date DESC, time DESC LIMIT 1`).get(p.metal_type);
    const unitDiv = rate?.unit === '10gram' ? 10 : rate?.unit === 'kg' ? 1000 : rate?.unit === 'tola' ? 11.664 : 1;
    const price = p.price_type === 'fixed' ? p.fixed_price : round2(p.net_weight * ((rate?.rate || 0) / unitDiv) + (p.making_charge_type === 'per_g' ? p.making_charge * p.net_weight : p.making_charge));
    return {
      shop_name: shop.name, tag_code: tag?.tag_code || '', barcode: p.barcode, product_code: p.sku,
      name: p.name, design_no: p.design_no, huid: p.huid, gross_weight: p.gross_weight,
      net_weight: p.net_weight, purity: p.purity, making_charge: p.making_charge, price, size: p.subcategory
    };
  }).filter(Boolean);
  res.json({ items });
});

module.exports = router;

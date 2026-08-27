// ============================================================
// System — Settings, Audit trail, Backup & Restore, Notifications
// ============================================================
const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const { db, DB_PATH, BACKUP_DIR, getSetting, setSetting, today, audit } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// ---------------- SETTINGS ----------------
router.get('/settings', perm('settings'), (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const r of rows) { try { settings[r.key] = JSON.parse(r.value); } catch { settings[r.key] = r.value; } }
  res.json({ settings });
});

router.put('/settings', perm('settings', 'edit'), (req, res, next) => {
  try {
    const body = req.body || {};
    if (!body.key) return res.status(400).json({ error: 'Setting key required' });
    const current = getSetting(body.key, {});
    const merged = { ...current, ...(body.value || {}) };
    setSetting(body.key, merged);
    audit(req.user, 'UPDATE_SETTINGS', 'settings', body.key, body.value);
    res.json({ message: `Settings saved (${body.key})`, settings: { [body.key]: merged } });
  } catch (e) { next(e); }
});

// ---------------- AUDIT TRAIL ----------------
router.get('/audit', perm('audit'), (req, res) => {
  const { q, entity, from, to, limit = 150, offset = 0 } = req.query;
  let sql = 'SELECT * FROM audit_logs WHERE 1=1';
  const args = [];
  if (q) { sql += ' AND (username LIKE ? OR action LIKE ? OR entity LIKE ? OR details LIKE ?)'; const like = `%${q}%`; args.push(like, like, like, like); }
  if (entity) { sql += ' AND entity=?'; args.push(entity); }
  if (from) { sql += " AND created_at>=?"; args.push(from); }
  if (to) { sql += ' AND created_at<=?'; args.push(to + ' 23:59:59'); }
  sql += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  args.push(Number(limit), Number(offset));
  res.json({ logs: db.prepare(sql).all(...args) });
});

// ---------------- BACKUP & RESTORE ----------------
function createBackup(type = 'manual', user = { id: null, username: 'system' }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `jewellery-${stamp}.db`;
  const target = path.join(BACKUP_DIR, filename);
  // VACUUM INTO creates a consistent snapshot without touching the live DB file
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  const size = fs.existsSync(target) ? fs.statSync(target).size : 0;
  const r = db.prepare('INSERT INTO backups(filename,path,size,type,created_by) VALUES(?,?,?,?,?)')
    .run(filename, target, size, type, user.id);
  return { id: r.lastInsertRowid, filename, size };
}

function pruneBackups() {
  const keep = Number(getSetting('backup', {}).keep_count) || 30;
  const old = db.prepare('SELECT id, path FROM backups ORDER BY id DESC LIMIT -1 OFFSET ?').all(keep);
  for (const b of old) {
    try { if (fs.existsSync(b.path)) fs.unlinkSync(b.path); } catch {}
    db.prepare('DELETE FROM backups WHERE id=?').run(b.id);
  }
}

router.get('/backups', perm('backup'), (req, res) => {
  res.json({ backups: db.prepare('SELECT b.*, u.username FROM backups b LEFT JOIN users u ON u.id=b.created_by ORDER BY b.id DESC LIMIT 100').all(), dbPath: DB_PATH });
});

router.post('/backups', perm('backup', 'add'), (req, res, next) => {
  try {
    const r = createBackup('manual', req.user);
    pruneBackups();
    audit(req.user, 'CREATE_BACKUP', 'backups', r.id, { filename: r.filename });
    res.json({ message: `Backup created: ${r.filename}`, ...r });
  } catch (e) { next(e); }
});

// Restore: never overwrite live DB in-place; stage the file then restart process
router.post('/backups/:id/restore', perm('backup', 'restore'), (req, res, next) => {
  try {
    const b = db.prepare('SELECT * FROM backups WHERE id=?').get(req.params.id);
    if (!b || !fs.existsSync(b.path)) return res.status(404).json({ error: 'Backup file not found' });
    const staged = DB_PATH + '.restore-staged';
    fs.copyFileSync(b.path, staged);
    audit(req.user, 'RESTORE_BACKUP', 'backups', b.id, { filename: b.filename });
    res.json({ message: `Restore staged from ${b.filename}. Application will now restart with the restored database.` });
    setTimeout(() => {
      try { db.close(); } catch {}
      fs.renameSync(staged, DB_PATH);
      for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(DB_PATH + ext); } catch {} }
      process.exit(100); // supervisor/electron restarts; in dev rerun `npm run server`
    }, 400);
  } catch (e) { next(e); }
});

// ---------------- NOTIFICATIONS ----------------
function refreshNotifications() {
  const cfg = getSetting('notifications', {});
  const push = (type, title, message, severity = 'info', link = '') => {
    const exists = db.prepare('SELECT COUNT(*) v FROM notifications WHERE type=? AND is_read=0').get(type).v;
    if (!exists) db.prepare('INSERT INTO notifications(type,title,message,severity,link) VALUES(?,?,?,?,?)').run(type, title, message, severity, link);
  };
  // low stock
  const low = db.prepare(`SELECT COALESCE(c.name,'Uncategorised') name, COUNT(*) c FROM products p LEFT JOIN categories c ON c.id=p.category_id
    WHERE p.status='in_stock' GROUP BY c.id HAVING c <= ?`).all(cfg.low_stock_qty || 3);
  if (low.length) push('low_stock', 'Low Stock', `${low.map((l) => `${l.name}: ${l.c}`).join(', ')} — consider reordering`, 'warning', '/inventory');
  // pending repairs past expected delivery
  const dueR = db.prepare(`SELECT COUNT(*) v FROM repairs WHERE status NOT IN ('delivered','cancelled') AND expected_delivery < ?`).get(today()).v;
  if (dueR) push('repairs_due', 'Pending Repairs', `${dueR} repair job(s) past expected delivery`, 'warning', '/repairs');
  const pendR = db.prepare(`SELECT COUNT(*) v FROM repairs WHERE status NOT IN ('delivered','cancelled')`).get().v;
  if (pendR) push('repairs_pending', 'Pending Repairs', `${pendR} repair job(s) in progress`, 'info', '/repairs');
  // pending orders overdue
  const dueO = db.prepare(`SELECT COUNT(*) v FROM orders WHERE status NOT IN ('delivered','cancelled') AND delivery_date < ?`).get(today()).v;
  if (dueO) push('orders_due', 'Pending Orders', `${dueO} order(s) past delivery date`, 'warning', '/orders');
  // UDR pending approval
  const pendU = db.prepare(`SELECT COUNT(*) v FROM udr_transactions WHERE approval_status='pending' AND status='active'`).get().v;
  if (pendU) push('udr_approval', 'UDR Pending Approval', `${pendU} UDR transaction(s) awaiting approval`, 'danger', '/udr/approvals');
  // high-value UDR today
  const hiVal = getSetting('notifications', {}).high_value_udr || 200000;
  const hi = db.prepare(`SELECT COUNT(*) v FROM udr_transactions WHERE date=? AND status='active' AND total_value>=?`).get(today(), hiVal).v;
  if (hi) push('high_value_udr', 'High-Value UDR', `${hi} UDR(s) ≥ ₹${hiVal.toLocaleString('en-IN')} today — verify approvals`, 'danger', '/udr');
  // UDR processing due (received > 7 days)
  const oldU = db.prepare(`SELECT COUNT(*) v FROM udr_stock WHERE status IN ('received','testing','approved') AND created_at <= datetime('now','localtime','-7 days')`).get().v;
  if (oldU) push('udr_processing', 'UDR Processing Due', `${oldU} exchanged ornament(s) sitting unprocessed for over 7 days`, 'warning', '/udr/stock');
  // backup due
  const lastBk = db.prepare('SELECT created_at FROM backups ORDER BY id DESC LIMIT 1').get();
  const hrs = lastBk ? (Date.now() - new Date(lastBk.created_at + 'Z').getTime()) / 3600000 : 999;
  if (hrs > 24) push('backup_due', 'Backup Required', `Last backup was ${Math.floor(hrs)}h ago`, 'warning', '/backup');
  // customer payments due (credit balance)
  const dueP = db.prepare(`SELECT COUNT(*) v FROM (SELECT customer_id, SUM(debit-credit) bal FROM customer_ledger GROUP BY customer_id HAVING bal > 0)`).get().v;
  if (dueP) push('payment_due', 'Payment Due', `${dueP} customer(s) with outstanding balance`, 'info', '/ledger');
}

router.get('/notifications', (req, res) => {
  const unread = db.prepare('SELECT COUNT(*) v FROM notifications WHERE is_read=0').get().v;
  const items = db.prepare('SELECT * FROM notifications WHERE is_read=0 ORDER BY id DESC LIMIT 50').all();
  res.json({ unread, notifications: items });
});

router.post('/notifications/read', (req, res) => {
  const { id } = req.body || {};
  if (id) db.prepare('UPDATE notifications SET is_read=1 WHERE id=?').run(Number(id));
  else db.prepare('UPDATE notifications SET is_read=1').run();
  res.json({ message: 'Notifications updated' });
});

module.exports = { router, createBackup, pruneBackups, refreshNotifications };

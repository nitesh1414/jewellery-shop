// ============================================================
// SwarnSetu Server — Express API + static hosting for the built app
// ============================================================
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const { migrate, db, getSetting, audit } = require('./db');
const defaults = require('./db/defaults');

// ---- bootstrap db + first-run seed ----
const { ensureBaseline, seedRates, seedDemo, seedSales } = require('./db/seed');
migrate();

// ---- ensure default settings exist (never overwrite user changes) ----
const { setSetting, getSetting: gs } = require('./db');
for (const [key, value] of Object.entries(defaults)) {
  if (gs(key) === null) setSetting(key, value);
}

// first run: roles, admin, categories, rates, demo data
ensureBaseline();
seedRates();
if (process.env.SEED_DEMO !== '0') { seedDemo(); seedSales(); }

const app = express();
app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.disable('x-powered-by');

// ---- routes ----
const mount = (p, router) => app.use(p, router);
mount('/api/auth', require('./routes/auth'));
mount('/api/users', require('./routes/users'));
mount('/api/dashboard', require('./routes/dashboard'));
mount('/api/rates', require('./routes/rates'));
mount('/api/catalog', require('./routes/catalog'));
mount('/api/parties', require('./routes/parties'));
mount('/api/purchases', require('./routes/purchases'));
mount('/api/sales', require('./routes/sales'));
mount('/api/udr', require('./routes/udr'));
mount('/api/inventory', require('./routes/inventory'));
mount('/api/services', require('./routes/services')); // repairs + orders
mount('/api/accounting', require('./routes/accounting'));
mount('/api/reports', require('./routes/reports'));
mount('/api/system', require('./routes/system').router);

// ---- health ----
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'SwarnSetu', time: new Date().toISOString() }));

// ---- static: uploads + built frontend ----
const UPLOAD_DIR = path.join(__dirname, '..', 'data', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR));
app.use('/logo.png', express.static(path.join(__dirname, '..', 'public', 'logo.png')));

const DIST = path.join(__dirname, '..', 'dist');
if (fs.existsSync(DIST)) {
  app.use(express.static(DIST));
  app.get(/^(?!\/api|\/uploads).*/, (req, res) => res.sendFile(path.join(DIST, 'index.html')));
}

// ---- scheduled auto-backup ----
const backupCfg = getSetting('backup', defaults.backup);
if (backupCfg.auto_on_start) {
  try {
    const { createBackup } = require('./routes/system');
    createBackup('auto', { id: null, username: 'system' });
  } catch (e) { console.warn('startup backup failed:', e.message); }
}
setInterval(() => {
  try {
    const { createBackup, pruneBackups } = require('./routes/system');
    createBackup('scheduled', { id: null, username: 'system' });
    pruneBackups();
  } catch (e) { console.warn('scheduled backup failed:', e.message); }
}, Math.max(1, Number(backupCfg.schedule_hours) || 6) * 3600 * 1000).unref();

// ---- daily notifications refresh ----
const { refreshNotifications } = require('./routes/system');
refreshNotifications();
setInterval(refreshNotifications, 10 * 60 * 1000).unref();

// ---- error handler ----
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  audit({ id: null, username: 'error' }, 'API_ERROR', req.path, '', { message: err.message });
  res.status(status).json({ error: err.message || 'Internal server error' });
});

const PORT = process.env.PORT || 8787;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n✦ SwarnSetu Jewellery Server ready  →  http://localhost:${PORT}\n`);
});

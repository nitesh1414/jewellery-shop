// ============================================================
// SQLite connection, bootstrap & helpers
// ============================================================
const path = require('path');
const fs = require('fs');
const DDL = require('./schema');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'jewellery.db');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

// ---------------------------------------------------------------
// SQLite driver adapter.
// Prefers better-sqlite3 (native, best for Electron packaging).
// Falls back to node:sqlite (built into Node >= 22.5) so the app
// runs anywhere with zero native compilation.
// ---------------------------------------------------------------
function createDriver(dbPath) {
  try {
    const Database = require('better-sqlite3');
    return new Database(dbPath);
  } catch {
    const { DatabaseSync } = require('node:sqlite');
    const raw = new DatabaseSync(dbPath);
    const wrap = (stmt) => ({
      run: (...args) => { const r = stmt.run(...args); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; },
      get: (...args) => stmt.get(...args) || null,
      all: (...args) => stmt.all(...args).map((x) => ({ ...x }))
    });
    return {
      exec: (sql) => raw.exec(sql),
      prepare: (sql) => wrap(raw.prepare(sql)),
      pragma: () => {},
      close: () => raw.close(),
      transaction(fn) {
        return (...args) => {
          raw.exec('BEGIN');
          try { const out = fn(...args); raw.exec('COMMIT'); return out; }
          catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
        };
      },
      open: true, isFallback: true
    };
  }
}

const db = createDriver(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');

function migrate() {
  db.exec(DDL);
}

// date helpers (YYYY-MM-DD local)
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}
function nowISO() { return new Date().toISOString(); }

// Get current effective rate for a metal+purity (latest by date/time)
function getRate(metal, purity) {
  const row = db.prepare(
    `SELECT * FROM metal_rates WHERE metal=? AND ABS(purity-?)<0.001
     ORDER BY date DESC, time DESC, id DESC LIMIT 1`
  ).get(metal, purity || 0);
  if (row) return normalizeRate(row);
  // fallback: scale from fine metal (e.g. derive 22K from 24K)
  if (purity) {
    const fine = db.prepare(
      `SELECT * FROM metal_rates WHERE metal=? ORDER BY date DESC, time DESC, id DESC LIMIT 1`
    ).get(metal);
    if (fine) {
      const r = normalizeRate(fine);
      return { ...r, purity, rate: round2((r.rate_per_gram * purity) / 100), scaled: true };
    }
  }
  return null;
}
function normalizeRate(row) {
  let perGram = row.rate;
  if (row.unit === '10gram') perGram = row.rate / 10;
  else if (row.unit === 'kg') perGram = row.rate / 1000;
  else if (row.unit === 'tola') perGram = row.rate / 11.664;
  return { ...row, rate_per_gram: round2(perGram) };
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function round3(n) { return Math.round((Number(n) || 0) * 1000) / 1000; }
function round0(n) { return Math.round(Number(n) || 0); }

// Settings helpers
const getSetting = (key, fallback = null) => {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
};
const setSetting = (key, value) => {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(value));
  return value;
};

// Number series (atomic)
function nextNumber(type) {
  const series = getSetting('number_series', {}) || {};
  const cfg = series[type] || { prefix: { sale: 'JS', udr: 'UDR', purchase: 'PUR', job: 'JOB', order: 'ORD', tag: 'TAG' }[type] || type.toUpperCase(), padding: 4, next: 1 };
  const n = cfg.next || 1;
  series[type] = { ...cfg, next: n + 1 };
  setSetting('number_series', series);
  const ym = today().slice(0, 7).replace('-', '');
  return `${cfg.prefix || type.toUpperCase()}-${ym}-${String(n).padStart(cfg.padding || 4, '0')}`;
}

// Audit log helper
function audit(user, action, entity, entity_id, details) {
  db.prepare('INSERT INTO audit_logs(user_id,username,action,entity,entity_id,details) VALUES(?,?,?,?,?,?)')
    .run(user?.id || null, user?.username || 'system', action, entity, String(entity_id ?? ''), details ? JSON.stringify(details).slice(0, 4000) : '');
}

module.exports = { db, DB_PATH, DATA_DIR, BACKUP_DIR, migrate, today, nowTime, nowISO, getRate, normalizeRate, round2, round3, round0, getSetting, setSetting, nextNumber, audit };

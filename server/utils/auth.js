// ============================================================
// Authentication (JWT) + Role-based authorization
// ============================================================
const jwt = require('jsonwebtoken');
const { db, getSetting } = require('../db');

const SECRET = process.env.JWT_SECRET || 'swarnsetu-dev-secret-change-in-production';
const EXPIRY = '12h';

function signToken(user) {
  return jwt.sign({ id: user.id, username: user.username, role_id: user.role_id }, SECRET, { expiresIn: EXPIRY });
}
function verifyToken(token) {
  try { return jwt.verify(token, SECRET); } catch { return null; }
}

// Permission model: modules -> actions
const MODULES = {
  dashboard: ['view'],
  pos: ['view', 'add', 'edit', 'cancel', 'print', 'export'],
  sales: ['view', 'add', 'edit', 'cancel', 'print', 'export'],
  udr: ['view', 'add', 'edit', 'cancel', 'approve', 'process', 'print', 'export'],
  customers: ['view', 'add', 'edit', 'delete', 'export'],
  suppliers: ['view', 'add', 'edit', 'delete', 'export'],
  products: ['view', 'add', 'edit', 'delete', 'export', 'print'],
  categories: ['view', 'add', 'edit', 'delete'],
  rates: ['view', 'add', 'edit', 'delete'],
  tags: ['view', 'add', 'print'],
  purchases: ['view', 'add', 'edit', 'cancel', 'print', 'export'],
  inventory: ['view', 'add', 'edit', 'adjust', 'transfer', 'export'],
  advances: ['view', 'add', 'edit', 'refund', 'export'],
  payments: ['view', 'add', 'edit', 'cancel', 'export'],
  ledger: ['view', 'export', 'print'],
  repairs: ['view', 'add', 'edit', 'cancel', 'print'],
  orders: ['view', 'add', 'edit', 'cancel', 'print'],
  accounting: ['view', 'add', 'export', 'dayclose'],
  reports: ['view', 'export', 'print'],
  settings: ['view', 'edit'],
  users: ['view', 'add', 'edit', 'delete'],
  audit: ['view', 'export'],
  backup: ['view', 'add', 'restore']
};

const ROLE_DEFAULTS = {
  'Super Admin': { all: true },
  Owner: { all: true },
  Manager: {
    dashboard: ['view'], pos: ['view', 'add', 'edit', 'cancel', 'print', 'export'],
    sales: ['view', 'add', 'edit', 'cancel', 'print', 'export'],
    udr: ['view', 'add', 'edit', 'cancel', 'approve', 'process', 'print', 'export'],
    customers: ['view', 'add', 'edit', 'export'], suppliers: ['view', 'add', 'edit', 'export'],
    products: ['view', 'add', 'edit', 'export', 'print'], categories: ['view', 'add', 'edit'],
    rates: ['view', 'add', 'edit'], tags: ['view', 'add', 'print'],
    purchases: ['view', 'add', 'edit', 'cancel', 'print', 'export'],
    inventory: ['view', 'add', 'edit', 'adjust', 'transfer', 'export'],
    advances: ['view', 'add', 'edit', 'refund', 'export'], payments: ['view', 'add', 'edit', 'cancel', 'export'],
    ledger: ['view', 'export', 'print'], repairs: ['view', 'add', 'edit', 'cancel', 'print'],
    orders: ['view', 'add', 'edit', 'cancel', 'print'],
    accounting: ['view', 'add', 'export', 'dayclose'], reports: ['view', 'export', 'print'],
    audit: ['view', 'export'], backup: ['view', 'add']
  },
  'Sales Executive': {
    dashboard: ['view'], pos: ['view', 'add', 'print'], sales: ['view', 'print'],
    udr: ['view', 'add', 'print'], customers: ['view', 'add', 'edit'],
    products: ['view'], rates: ['view'], tags: ['view', 'print'],
    inventory: ['view'], repairs: ['view', 'add', 'edit'], orders: ['view', 'add', 'edit'], reports: ['view']
  },
  Cashier: {
    dashboard: ['view'], pos: ['view', 'add', 'cancel', 'print'], sales: ['view', 'print'],
    udr: ['view', 'add', 'print'], customers: ['view', 'add'],
    rates: ['view'], tags: ['view', 'print'], inventory: ['view'],
    advances: ['view', 'add'], payments: ['view', 'add'], ledger: ['view'], reports: ['view']
  },
  Accountant: {
    dashboard: ['view'], sales: ['view', 'export'], purchases: ['view', 'export'],
    customers: ['view', 'export'], suppliers: ['view', 'export'],
    advances: ['view', 'add', 'export'], payments: ['view', 'add', 'edit', 'export'],
    ledger: ['view', 'export', 'print'], accounting: ['view', 'add', 'export', 'dayclose'],
    reports: ['view', 'export', 'print'], udr: ['view', 'export'], rates: ['view'], audit: ['view']
  },
  'Inventory Manager': {
    dashboard: ['view'], products: ['view', 'add', 'edit', 'export', 'print'],
    categories: ['view', 'add', 'edit'], tags: ['view', 'add', 'print'],
    purchases: ['view', 'add', 'print'], inventory: ['view', 'add', 'edit', 'adjust', 'transfer', 'export'],
    udr: ['view', 'process'], rates: ['view'], suppliers: ['view', 'edit'], reports: ['view', 'export']
  }
};

function userPermissions(user) {
  const role = db.prepare('SELECT * FROM roles WHERE id=?').get(user.role_id);
  if (!role) return {};
  try {
    const perms = JSON.parse(role.permissions || '{}');
    if (perms.all) {
      const out = {};
      for (const m of Object.keys(MODULES)) out[m] = [...MODULES[m]];
      return out;
    }
    return perms;
  } catch { return {}; }
}

function hasPerm(user, module, action = 'view') {
  if (!user) return false;
  const perms = userPermissions(user);
  if (perms.all) return true;
  const acts = perms[module];
  return Array.isArray(acts) && acts.includes(action);
}

// Express middlewares
function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: 'Session expired. Please login again.' });
  const user = db.prepare('SELECT u.*, r.name as role_name FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?').get(payload.id);
  if (!user || user.status !== 'active') return res.status(401).json({ error: 'User inactive or removed' });
  delete user.password_hash;
  req.user = user;
  req.permissions = userPermissions(user);
  next();
}

function perm(module, action = 'view') {
  return (req, res, next) => {
    const perms = req.permissions;
    if (perms && perms.all) return next();
    if (perms && Array.isArray(perms[module]) && perms[module].includes(action)) return next();
    return res.status(403).json({ error: `Permission denied: ${module}.${action}` });
  };
}

module.exports = { signToken, verifyToken, authRequired, perm, hasPerm, MODULES, ROLE_DEFAULTS, userPermissions };

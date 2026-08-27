// ============================================================
// Users & Roles management
// ============================================================
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { db, audit } = require('../db');
const { authRequired, perm, MODULES, ROLE_DEFAULTS } = require('../utils/auth');

router.use(authRequired);

// ---- roles ----
router.get('/roles', perm('users'), (req, res) => {
  const roles = db.prepare('SELECT * FROM roles ORDER BY id').all();
  res.json({ roles, modules: MODULES });
});

router.put('/roles/:id/permissions', perm('users', 'edit'), (req, res, next) => {
  try {
    const role = db.prepare('SELECT * FROM roles WHERE id=?').get(req.params.id);
    if (!role) return res.status(404).json({ error: 'Role not found' });
    if (role.is_system && role.name === 'Super Admin') return res.status(400).json({ error: 'Super Admin permissions cannot be changed' });
    db.prepare('UPDATE roles SET permissions=? WHERE id=?').run(JSON.stringify(req.body.permissions || {}), role.id);
    audit(req.user, 'UPDATE_ROLE_PERMISSIONS', 'roles', role.id, { name: role.name });
    res.json({ message: `Permissions updated for ${role.name}` });
  } catch (e) { next(e); }
});

// ---- users ----
router.get('/', perm('users'), (req, res) => {
  const users = db.prepare(`SELECT u.id,u.username,u.full_name,u.mobile,u.status,u.last_login,u.created_at,
    r.name role_name, u.role_id FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.id`).all();
  res.json({ users });
});

router.post('/', perm('users', 'add'), (req, res, next) => {
  try {
    const { username, password, full_name, role_id, mobile } = req.body || {};
    if (!username || !password || !full_name || !role_id) return res.status(400).json({ error: 'Username, password, name and role are required' });
    const exists = db.prepare('SELECT id FROM users WHERE username=? COLLATE NOCASE').get(username);
    if (exists) return res.status(400).json({ error: 'Username already exists' });
    const r = db.prepare('INSERT INTO users(username,password_hash,full_name,role_id,mobile) VALUES(?,?,?,?,?)')
      .run(username, bcrypt.hashSync(password, 10), full_name, Number(role_id), mobile || '');
    audit(req.user, 'CREATE_USER', 'users', r.lastInsertRowid, { username });
    res.json({ message: `User ${username} created` });
  } catch (e) { next(e); }
});

router.put('/:id', perm('users', 'edit'), (req, res, next) => {
  try {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    const { full_name, role_id, mobile, status, password } = req.body || {};
    db.prepare('UPDATE users SET full_name=?,role_id=?,mobile=?,status=? WHERE id=?')
      .run(full_name ?? u.full_name, role_id ?? u.role_id, mobile ?? u.mobile, status ?? u.status, u.id);
    if (password) db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(password, 10), u.id);
    audit(req.user, 'UPDATE_USER', 'users', u.id, { username: u.username });
    res.json({ message: 'User updated' });
  } catch (e) { next(e); }
});

router.delete('/:id', perm('users', 'delete'), (req, res, next) => {
  try {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    if (u.id === req.user.id) return res.status(400).json({ error: 'Cannot delete your own account' });
    db.prepare(`UPDATE users SET status='inactive' WHERE id=?`).run(u.id);
    audit(req.user, 'DEACTIVATE_USER', 'users', u.id, { username: u.username });
    res.json({ message: `User ${u.username} deactivated (records preserved for audit)` });
  } catch (e) { next(e); }
});

module.exports = router;

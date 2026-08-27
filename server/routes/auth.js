// ============================================================
// Auth routes — login, session, password
// ============================================================
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { db, audit } = require('../db');
const { signToken, authRequired, userPermissions } = require('../utils/auth');

router.post('/login', (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    const user = db.prepare(`SELECT * FROM users WHERE username=? COLLATE NOCASE AND status='active'`).get(username);
    if (!user) return res.status(401).json({ error: 'Invalid username or password' });
    if (!bcrypt.compareSync(password, user.password_hash)) return res.status(401).json({ error: 'Invalid username or password' });
    db.prepare(`UPDATE users SET last_login=datetime('now','localtime') WHERE id=?`).run(user.id);
    const permissions = userPermissions(user);
    delete user.password_hash;
    audit(user, 'LOGIN', 'users', user.id, {});
    res.json({ token: signToken(user), user: { ...user, role: user.role_name }, permissions });
  } catch (e) { next(e); }
});

router.get('/me', authRequired, (req, res) => {
  res.json({ user: req.user, permissions: req.permissions });
});

router.post('/change-password', authRequired, (req, res, next) => {
  try {
    const { oldPassword, newPassword } = req.body || {};
    if (!newPassword || newPassword.length < 4) return res.status(400).json({ error: 'New password too short' });
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!bcrypt.compareSync(oldPassword || '', user.password_hash)) return res.status(400).json({ error: 'Current password is incorrect' });
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(newPassword, 10), user.id);
    audit(req.user, 'CHANGE_PASSWORD', 'users', user.id, {});
    res.json({ message: 'Password changed' });
  } catch (e) { next(e); }
});

module.exports = router;

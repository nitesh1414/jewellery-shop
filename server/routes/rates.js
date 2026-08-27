// ============================================================
// Metal Rate Management (Gold / Silver / Platinum / Other)
// ============================================================
const router = require('express').Router();
const { db, today, nowTime, getRate, audit, round2 } = require('../db');
const { authRequired, perm } = require('../utils/auth');

router.use(authRequired);

// current effective rates for all configured purities
router.get('/current', perm('rates'), (req, res) => {
  const purities = db.prepare('SELECT DISTINCT metal, purity FROM metal_rates ORDER BY metal, purity DESC').all();
  const rates = purities.map((p) => ({ ...p, ...getRate(p.metal, p.purity) }));
  res.json({ rates, date: today() });
});

// history with filters
router.get('/', perm('rates'), (req, res) => {
  const { metal, date, limit = 200 } = req.query;
  let sql = `SELECT m.*, u.username updated_by_name FROM metal_rates m LEFT JOIN users u ON u.id=m.updated_by WHERE 1=1`;
  const args = [];
  if (metal) { sql += ' AND m.metal=?'; args.push(metal); }
  if (date) { sql += ' AND m.date=?'; args.push(date); }
  sql += ' ORDER BY m.date DESC, m.time DESC LIMIT ?'; args.push(Number(limit));
  res.json({ rates: db.prepare(sql).all(...args) });
});

// add/update today's rate
router.post('/', perm('rates', 'add'), (req, res, next) => {
  try {
    const { metal, purity, rate, unit = 'gram' } = req.body || {};
    if (!metal || !purity || !rate || rate <= 0) return res.status(400).json({ error: 'Metal, purity and rate are required' });
    const d = today(), t = nowTime();
    const r = db.prepare(`INSERT INTO metal_rates(metal,purity,rate,unit,date,time,effective_from,updated_by)
      VALUES(?,?,?,?,?,?,?,?)`).run(metal, Number(purity), Number(rate), unit, d, t, `${d} ${t}`, req.user.id);
    audit(req.user, 'SET_RATE', 'metal_rates', r.lastInsertRowid, { metal, purity, rate, unit });
    res.json({ message: `${metal} ${purity}% rate updated to ₹${rate}/${unit === '10gram' ? '10g' : unit}`, id: r.lastInsertRowid });
  } catch (e) { next(e); }
});

// rates used at POS: quick lookup per metal+purity
router.get('/lookup', perm('rates'), (req, res) => {
  const { metal = 'gold', purity } = req.query;
  res.json({ rate: getRate(metal, Number(purity || 91.6)) });
});

router.delete('/:id', perm('rates', 'delete'), (req, res, next) => {
  try {
    const row = db.prepare('SELECT * FROM metal_rates WHERE id=?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Rate not found' });
    const used = db.prepare('SELECT COUNT(*) c FROM sale_items WHERE rate>0 AND date=?').get(row.date);
    db.prepare('DELETE FROM metal_rates WHERE id=?').run(row.id);
    audit(req.user, 'DELETE_RATE', 'metal_rates', row.id, { metal: row.metal, rate: row.rate, date: row.date });
    res.json({ message: 'Rate entry deleted. Historical transactions are unaffected — they store their own rate snapshot.' });
  } catch (e) { next(e); }
});

module.exports = router;

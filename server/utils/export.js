// ============================================================
// Export helper — PDF (print-ready HTML), Excel, CSV
// ============================================================
const XLSX = require('xlsx');

function toCsv(rows) {
  if (!rows || !rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

function sendXlsx(res, name, rows) {
  const ws = XLSX.utils.json_to_sheet(rows || []);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
  res.send(buf);
}

function sendCsv(res, name, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.send('\ufeff' + toCsv(rows));
}

// export= xlsx | csv
function exportRows(res, name, rows, format = 'xlsx') {
  const safe = name.replace(/[^\w.-]+/g, '_');
  const plain = (rows || []).map((r) => {
    const o = {};
    for (const [k, v] of Object.entries(r)) o[k] = typeof v === 'number' ? Math.round(v * 1000) / 1000 : (v ?? '');
    return o;
  });
  if (format === 'csv') return sendCsv(res, safe, plain);
  return sendXlsx(res, safe, plain);
}

module.exports = { exportRows, toCsv };

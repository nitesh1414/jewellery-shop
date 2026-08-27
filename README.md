> 💎 **SwarnSetu** — Jewellery Shop Management, POS Billing, Inventory, Accounting & UDR (Ornament Exchange) Software

# SwarnSetu — Jewellery Shop Management & Billing Software

A complete, offline-first, desktop-ready jewellery retail management system built around real jewellery-business rules: **gold/silver weight, purity, fine weight, making charges, wastage, stones, HUID, UDR/ornament exchange, billing, payments, inventory and accounting**.

## Stack

| Layer | Technology |
|---|---|
| Frontend | React 18 + Vite (Poppins/Roboto, white + silent blue/orange theme) |
| Backend | Node.js + Express.js |
| Database | SQLite (`better-sqlite3` when available, else built-in `node:sqlite` — zero native deps) |
| Desktop | Electron shell (dev dependency) |
| Auth | JWT + bcrypt + role-based permissions |
| Reports | Excel / CSV export + print-to-PDF templates (thermal & A4) |

## Status

- ✅ **Backend API — complete & tested** (this PR): 14 route modules, normalized SQLite schema (35+ tables), atomic sale finalization with UDR, inventory movements, ledgers, GST, approvals, audit trail, backup/restore, seed data.
- 🚧 **React frontend + Electron shell**: in active development on this branch — the PR updates automatically as it lands.

## Core business flows implemented

**Sale finalization (single SQLite transaction — full rollback on any failure):**
validate customer → validate stock → server-side calculation (never trusts client totals) → UDR exchange valuation → advance adjustment → discount → GST → surplus handling → payments → reduce stock → move old ornaments to UDR stock → customer ledger → accounting/tax entries → invoice + UDR receipt numbers → audit log.

**UDR (Ornament Exchange) is part of the Sale Bill:**
`Net = Gross − Stone/Non-metal` → `Fine = Net × Purity% × Touch%` → `Metal Value = Fine × Rate` → configurable deductions (melting %, stone, wastage, custom rules) → `Exchange Value`. Multiple old ornaments per bill. `Final Payable = New Jewellery Total − UDR − Advance`. UDR surplus → refund / advance / adjust other bills / store credit (with authorization). Approval workflow (Manager → Owner) on value thresholds. Full reversal path that never deletes finalized records.

**Historical integrity:** every finalized transaction stores its own rate/weight/purity/value snapshots — today's rate changes never alter old documents. Corrections only via authorized cancellation/reversal with reason + audit trail.

## Quick start

```bash
npm install               # electron binary downloads automatically (skipped in restricted CI)
npm run dev               # API on :8787 + Vite dev server on :5173
# or production-style:
npm run build && npm start
```

First run auto-seeds roles, settings, categories, 30 days of rates and a demo shop (customers, suppliers, ~110 products, purchases incl. metal lots, 40+ sales with UDR exchanges, repairs, orders, advances, expenses).

**Login:** `admin / admin123` (Super Admin) — demo staff: `manager`, `sales1`, `cashier`, `accountant`, `inventory` / `pass123`.

## Repository layout

```
server/
  index.js            Express app, static hosting, scheduled backups
  db/                 schema (35+ tables), driver adapter, defaults, seed
  utils/              auth/JWT/permissions, jewellery calculation engine, exports
  services/           saleService (atomic finalize + reversal)
  routes/             auth, users, dashboard, rates, catalog, parties, purchases,
                      sales(POS), udr, inventory, services(repairs/orders),
                      accounting, reports, system(settings/audit/backup/notifications)
```

## Modules

Dashboard & charts · Users/roles/permissions (7 roles × 26 permission modules) · Customer & supplier masters with profiles/ledgers · Product master (HUID, purity, wastage, diamond/stone details) · Metal rate management with history & per-transaction snapshots · Jewellery tags with barcode/QR · Purchases (finished/metal/diamond, metal-lot bifurcation into finished stock) · POS billing with UDR inside the bill · UDR stock lifecycle (received→testing→melting/refining/manufacturing→converted) · UDR approvals · Advances · Payments & multi-mode settlement · Repairs · Custom orders · Inventory (stock, movements, transfers, adjustments with mandatory reasons) · Accounting (cash/bank books, expenses, P&L, day closing) · GST (CGST/SGST/IGST, configurable component rates) · Reports (sales/purchase/inventory/UDR/financial × Excel/CSV) · Backup/restore (VACUUM INTO snapshots) · Audit trail · Notifications.

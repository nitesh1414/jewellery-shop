// ============================================================
// SwarnSetu — Jewellery Shop Management : SQLite Schema
// Normalized schema with FKs, indexes, constraints.
// ============================================================

const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------- USERS / ROLES / PERMISSIONS ----------
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT '',
  permissions TEXT NOT NULL DEFAULT '{}',   -- JSON: { module: [actions] }
  is_system INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  mobile TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
  last_login TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- ---------- SETTINGS ----------
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS number_series (
  type TEXT PRIMARY KEY,
  prefix TEXT NOT NULL,
  next INTEGER NOT NULL DEFAULT 1,
  padding INTEGER NOT NULL DEFAULT 4
);

-- ---------- CUSTOMERS / SUPPLIERS ----------
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  mobile TEXT DEFAULT '',
  email TEXT DEFAULT '',
  address TEXT DEFAULT '',
  city TEXT DEFAULT '',
  state TEXT DEFAULT '',
  dob TEXT,
  anniversary TEXT,
  pan TEXT DEFAULT '',
  gstin TEXT DEFAULT '',
  kyc_type TEXT DEFAULT '',
  kyc_id TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  opening_balance REAL NOT NULL DEFAULT 0,      -- +ve = customer owes
  advance_balance REAL NOT NULL DEFAULT 0,      -- +ve = shop owes customer
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customers_mobile ON customers(mobile);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  contact_person TEXT DEFAULT '',
  mobile TEXT DEFAULT '',
  email TEXT DEFAULT '',
  address TEXT DEFAULT '',
  city TEXT DEFAULT '',
  state TEXT DEFAULT '',
  gstin TEXT DEFAULT '',
  opening_balance REAL NOT NULL DEFAULT 0,     -- +ve = we owe supplier
  notes TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- ---------- CATALOG ----------
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  parent_id INTEGER REFERENCES categories(id),
  metal_type TEXT DEFAULT 'gold',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT UNIQUE,
  barcode TEXT UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id),
  subcategory TEXT DEFAULT '',
  design_no TEXT DEFAULT '',
  huid TEXT DEFAULT '',
  metal_type TEXT NOT NULL DEFAULT 'gold' CHECK(metal_type IN ('gold','silver','platinum','other')),
  purity REAL NOT NULL DEFAULT 91.6,            -- percent e.g. 91.6 = 22K
  gross_weight REAL NOT NULL DEFAULT 0,
  stone_weight REAL NOT NULL DEFAULT 0,
  other_weight REAL NOT NULL DEFAULT 0,
  net_weight REAL NOT NULL DEFAULT 0,
  fine_weight REAL NOT NULL DEFAULT 0,
  diamond_details TEXT DEFAULT '',
  stone_details TEXT DEFAULT '',
  price_type TEXT NOT NULL DEFAULT 'weight' CHECK(price_type IN ('weight','fixed')),
  making_charge REAL NOT NULL DEFAULT 0,
  making_charge_type TEXT NOT NULL DEFAULT 'per_g' CHECK(making_charge_type IN ('per_g','percent','fixed')),
  wastage_percent REAL NOT NULL DEFAULT 0,
  wastage_weight REAL NOT NULL DEFAULT 0,
  purchase_cost REAL NOT NULL DEFAULT 0,
  fixed_price REAL NOT NULL DEFAULT 0,
  supplier_id INTEGER REFERENCES suppliers(id),
  image TEXT DEFAULT '',
  gender TEXT DEFAULT 'unisex' CHECK(gender IN ('male','female','unisex')),
  qty INTEGER NOT NULL DEFAULT 1,
  location TEXT DEFAULT 'Main Counter',
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK(status IN ('in_stock','sold','reserved','damage','returned','in_repair')),
  purchase_rate REAL DEFAULT 0,                 -- historical rate snapshot at purchase
  purchase_date TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_metal ON products(metal_type);

CREATE TABLE IF NOT EXISTS jewellery_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  tag_code TEXT UNIQUE,
  printed_at TEXT,
  printed_by INTEGER REFERENCES users(id),
  copies INTEGER DEFAULT 1,
  is_duplicate INTEGER DEFAULT 0
);

-- ---------- METAL RATES ----------
CREATE TABLE IF NOT EXISTS metal_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metal TEXT NOT NULL CHECK(metal IN ('gold','silver','platinum','other')),
  purity REAL NOT NULL,                          -- percent this rate applies to (e.g. 99.9 fine, 91.6 22K)
  rate REAL NOT NULL,                            -- per unit
  unit TEXT NOT NULL DEFAULT 'gram' CHECK(unit IN ('gram','10gram','kg','tola')),
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rates_metal ON metal_rates(metal, purity, date DESC);

-- ---------- PURCHASE ----------
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT UNIQUE,
  supplier_id INTEGER REFERENCES suppliers(id),
  date TEXT NOT NULL,
  subtotal REAL DEFAULT 0,
  making_total REAL DEFAULT 0,
  other_charges REAL DEFAULT 0,
  gst_amount REAL DEFAULT 0,
  total REAL DEFAULT 0,
  paid_amount REAL DEFAULT 0,
  balance REAL DEFAULT 0,
  payment_mode TEXT DEFAULT 'cash',
  item_type TEXT DEFAULT 'finished' CHECK(item_type IN ('finished','metal','diamond','other')),
  notes TEXT DEFAULT '',
  status TEXT DEFAULT 'completed' CHECK(status IN ('completed','cancelled')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(date);
CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases(supplier_id);

CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  product_id INTEGER REFERENCES products(id),   -- set when item becomes finished stock
  item_type TEXT DEFAULT 'finished' CHECK(item_type IN ('finished','metal','diamond','other')),
  description TEXT NOT NULL,
  design_no TEXT DEFAULT '',
  huid TEXT DEFAULT '',
  metal_type TEXT DEFAULT 'gold',
  purity REAL DEFAULT 91.6,
  qty REAL DEFAULT 1,
  gross_weight REAL DEFAULT 0,
  stone_weight REAL DEFAULT 0,
  other_weight REAL DEFAULT 0,
  net_weight REAL DEFAULT 0,
  fine_weight REAL DEFAULT 0,
  rate REAL DEFAULT 0,
  making_charges REAL DEFAULT 0,
  other_charges REAL DEFAULT 0,
  gst_percent REAL DEFAULT 0,
  gst_amount REAL DEFAULT 0,
  amount REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pi_purchase ON purchase_items(purchase_id);

-- Metal lot stock (from metal purchases; bifurcated into finished jewellery later)
CREATE TABLE IF NOT EXISTS metal_stock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metal TEXT NOT NULL,
  purity REAL NOT NULL,
  weight REAL DEFAULT 0,          -- remaining un-allocated grams
  initial_weight REAL DEFAULT 0,
  purchase_id INTEGER REFERENCES purchases(id),
  location TEXT DEFAULT 'Vault',
  created_at TEXT DEFAULT (datetime('now'))
);

-- ---------- SALES ----------
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  date TEXT NOT NULL,
  metal_value_total REAL DEFAULT 0,
  wastage_total REAL DEFAULT 0,
  making_total REAL DEFAULT 0,
  stone_total REAL DEFAULT 0,
  subtotal REAL DEFAULT 0,
  discount REAL DEFAULT 0,
  taxable_value REAL DEFAULT 0,
  gst_amount REAL DEFAULT 0,
  round_off REAL DEFAULT 0,
  new_jewellery_total REAL DEFAULT 0,
  udr_total REAL DEFAULT 0,
  advance_used REAL DEFAULT 0,
  surplus REAL DEFAULT 0,
  surplus_mode TEXT DEFAULT '',
  net_payable REAL DEFAULT 0,
  paid_amount REAL DEFAULT 0,
  balance REAL DEFAULT 0,
  status TEXT DEFAULT 'completed' CHECK(status IN ('completed','cancelled')),
  cancelled_at TEXT,
  cancelled_by INTEGER REFERENCES users(id),
  cancel_reason TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date);
CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id);
CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status);

CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER REFERENCES products(id),
  barcode TEXT DEFAULT '',
  name TEXT NOT NULL,
  huid TEXT DEFAULT '',
  design_no TEXT DEFAULT '',
  metal_type TEXT DEFAULT 'gold',
  category TEXT DEFAULT '',
  gross_weight REAL DEFAULT 0,
  stone_weight REAL DEFAULT 0,
  other_weight REAL DEFAULT 0,
  net_weight REAL DEFAULT 0,
  purity REAL DEFAULT 91.6,
  fine_weight REAL DEFAULT 0,
  wastage_percent REAL DEFAULT 0,
  wastage_weight REAL DEFAULT 0,
  rate REAL DEFAULT 0,                  -- HISTORICAL rate snapshot — never changes
  metal_value REAL DEFAULT 0,
  making_charges REAL DEFAULT 0,
  stone_charges REAL DEFAULT 0,
  discount REAL DEFAULT 0,
  gst_percent REAL DEFAULT 0,
  gst_amount REAL DEFAULT 0,
  price_type TEXT DEFAULT 'weight',
  amount REAL DEFAULT 0,                -- final line amount incl gst
  cost_price REAL DEFAULT 0             -- COGS snapshot
);
CREATE INDEX IF NOT EXISTS idx_si_sale ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_si_product ON sale_items(product_id);

CREATE TABLE IF NOT EXISTS sale_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  mode TEXT NOT NULL CHECK(mode IN ('cash','upi','card','bank','cheque','advance')),
  amount REAL NOT NULL,
  reference TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sp_sale ON sale_payments(sale_id);

-- ---------- UDR (Ornament Exchange) ----------
CREATE TABLE IF NOT EXISTS udr_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  udr_no TEXT UNIQUE,
  sale_id INTEGER REFERENCES sales(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  date TEXT NOT NULL,
  total_value REAL DEFAULT 0,
  total_fine_weight REAL DEFAULT 0,
  total_net_weight REAL DEFAULT 0,
  approval_status TEXT DEFAULT 'approved' CHECK(approval_status IN ('approved','pending','rejected')),
  status TEXT DEFAULT 'active' CHECK(status IN ('active','cancelled')),
  cancelled_at TEXT,
  cancelled_by INTEGER REFERENCES users(id),
  cancel_reason TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_udr_date ON udr_transactions(date);
CREATE INDEX IF NOT EXISTS idx_udr_customer ON udr_transactions(customer_id);

CREATE TABLE IF NOT EXISTS udr_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  udr_id INTEGER NOT NULL REFERENCES udr_transactions(id),
  udr_item_no TEXT DEFAULT '',
  ornament_name TEXT NOT NULL,
  ornament_type TEXT DEFAULT '',
  gross_weight REAL DEFAULT 0,
  stone_weight REAL DEFAULT 0,
  other_weight REAL DEFAULT 0,
  net_weight REAL DEFAULT 0,
  purity REAL DEFAULT 91.6,          -- declared purity %
  touch_percent REAL DEFAULT 100,    -- karigar touch multiplier %
  fine_weight REAL DEFAULT 0,
  rate REAL DEFAULT 0,               -- HISTORICAL applicable rate snapshot
  deduction_percent REAL DEFAULT 0,  -- item-level extra deduction %
  deductions TEXT DEFAULT '[]',      -- JSON array of applied deduction rules (snapshot)
  deduction_amount REAL DEFAULT 0,
  metal_value REAL DEFAULT 0,
  exchange_value REAL DEFAULT 0,
  remarks TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_udri_udr ON udr_items(udr_id);

CREATE TABLE IF NOT EXISTS udr_stock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  udr_item_id INTEGER REFERENCES udr_items(id),
  udr_no TEXT DEFAULT '',
  customer_id INTEGER REFERENCES customers(id),
  ornament_name TEXT DEFAULT '',
  ornament_type TEXT DEFAULT '',
  metal_type TEXT DEFAULT 'gold',
  gross_weight REAL DEFAULT 0,
  net_weight REAL DEFAULT 0,
  purity REAL DEFAULT 0,
  fine_weight REAL DEFAULT 0,
  exchange_value REAL DEFAULT 0,
  location TEXT DEFAULT 'UDR Vault',
  status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','testing','approved','udr_stock','melting','refining','manufacturing','converted','returned','completed')),
  updated_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_udrstock_status ON udr_stock(status);

CREATE TABLE IF NOT EXISTS udr_processing (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  udr_stock_id INTEGER NOT NULL REFERENCES udr_stock(id),
  process_type TEXT NOT NULL CHECK(process_type IN ('melting','refining','recasting','manufacturing','repair','supplier_return','scrap')),
  date TEXT NOT NULL,
  weight_in REAL DEFAULT 0,
  fine_in REAL DEFAULT 0,
  weight_out REAL DEFAULT 0,
  fine_out REAL DEFAULT 0,
  loss_weight REAL DEFAULT 0,
  output_product_id INTEGER REFERENCES products(id),
  supplier_id INTEGER REFERENCES suppliers(id),
  settlement_amount REAL DEFAULT 0,
  notes TEXT DEFAULT '',
  status TEXT DEFAULT 'in_process' CHECK(status IN ('in_process','completed','cancelled')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS udr_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  udr_id INTEGER NOT NULL REFERENCES udr_transactions(id),
  level TEXT NOT NULL,                     -- manager / owner
  threshold_type TEXT DEFAULT 'value',     -- value / weight / manual_rate / manual_adjustment
  requested_by INTEGER REFERENCES users(id),
  action TEXT DEFAULT 'pending' CHECK(action IN ('pending','approved','rejected')),
  comments TEXT DEFAULT '',
  acted_at TEXT,
  acted_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

-- ---------- ADVANCES / PAYMENTS / LEDGERS ----------
CREATE TABLE IF NOT EXISTS customer_advances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  date TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('receipt','adjust','refund')),
  amount REAL NOT NULL,
  balance_after REAL DEFAULT 0,
  mode TEXT DEFAULT 'cash',
  sale_id INTEGER REFERENCES sales(id),
  reference TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_adv_customer ON customer_advances(customer_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  party_type TEXT NOT NULL CHECK(party_type IN ('customer','supplier')),
  party_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('in','out')),   -- in = we receive, out = we pay
  mode TEXT NOT NULL CHECK(mode IN ('cash','upi','card','bank','cheque','advance')),
  amount REAL NOT NULL,
  reference TEXT DEFAULT '',
  sale_id INTEGER REFERENCES sales(id),
  purchase_id INTEGER REFERENCES purchases(id),
  notes TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(date);
CREATE INDEX IF NOT EXISTS idx_payments_party ON payments(party_type, party_id);

CREATE TABLE IF NOT EXISTS customer_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  date TEXT NOT NULL,
  particular TEXT NOT NULL,
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  ref_type TEXT DEFAULT '',
  ref_id INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cl_customer ON customer_ledger(customer_id, date);

CREATE TABLE IF NOT EXISTS supplier_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  date TEXT NOT NULL,
  particular TEXT NOT NULL,
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  ref_type TEXT DEFAULT '',
  ref_id INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sl_supplier ON supplier_ledger(supplier_id, date);

-- ---------- REPAIRS / ORDERS ----------
CREATE TABLE IF NOT EXISTS repairs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_no TEXT UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  ornament TEXT NOT NULL,
  weight REAL DEFAULT 0,
  image TEXT DEFAULT '',
  repair_type TEXT DEFAULT '',
  estimated_charges REAL DEFAULT 0,
  charges REAL DEFAULT 0,
  expected_delivery TEXT,
  actual_delivery TEXT,
  status TEXT DEFAULT 'received' CHECK(status IN ('received','inspection','repairing','ready','delivered','cancelled')),
  paid_amount REAL DEFAULT 0,
  remarks TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  design TEXT DEFAULT '',
  metal TEXT DEFAULT 'gold',
  purity REAL DEFAULT 91.6,
  weight REAL DEFAULT 0,
  stone TEXT DEFAULT '',
  customization TEXT DEFAULT '',
  estimated_amount REAL DEFAULT 0,
  advance REAL DEFAULT 0,
  delivery_date TEXT,
  status TEXT DEFAULT 'pending' CHECK(status IN ('pending','in_progress','ready','delivered','cancelled')),
  remarks TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- ---------- STOCK MOVEMENTS ----------
CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER REFERENCES products(id),
  date TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('purchase','sale','adjust','transfer','udr_in','udr_out','return','damage','missing','found','repair','order','conversion')),
  qty REAL DEFAULT 0,
  weight REAL DEFAULT 0,
  from_location TEXT DEFAULT '',
  to_location TEXT DEFAULT '',
  ref_type TEXT DEFAULT '',
  ref_no TEXT DEFAULT '',
  reason TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sm_product ON stock_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_sm_date ON stock_movements(date);

-- ---------- ACCOUNTING ----------
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  mode TEXT DEFAULT 'cash',
  notes TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tax_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  ref_type TEXT NOT NULL,           -- sale / purchase
  ref_id INTEGER NOT NULL,
  ref_no TEXT DEFAULT '',
  hsn_sac TEXT DEFAULT '7113',
  taxable_value REAL DEFAULT 0,
  gst_percent REAL DEFAULT 0,
  cgst REAL DEFAULT 0,
  sgst REAL DEFAULT 0,
  igst REAL DEFAULT 0,
  total REAL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tax_date ON tax_records(date);

CREATE TABLE IF NOT EXISTS day_closing (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT UNIQUE NOT NULL,
  total_sales REAL DEFAULT 0,
  total_purchase REAL DEFAULT 0,
  total_udr REAL DEFAULT 0,
  cash_in REAL DEFAULT 0,
  cash_out REAL DEFAULT 0,
  expected_cash REAL DEFAULT 0,
  counted_cash REAL DEFAULT 0,
  difference REAL DEFAULT 0,
  notes TEXT DEFAULT '',
  closed_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

-- ---------- AUDIT / BACKUP / NOTIFICATIONS ----------
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  username TEXT DEFAULT '',
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT DEFAULT '',
  details TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_date ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER DEFAULT 0,
  type TEXT DEFAULT 'manual' CHECK(type IN ('manual','auto','scheduled')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT DEFAULT '',
  severity TEXT DEFAULT 'info' CHECK(severity IN ('info','warning','danger','success')),
  is_read INTEGER DEFAULT 0,
  link TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
`;

module.exports = DDL;

// ============================================================
// Default application settings (admin-configurable at runtime)
// ============================================================
module.exports = {
  shop: {
    name: 'Shree Jewellers',
    tagline: 'Trusted Since 1998',
    address: '124, Zaveri Bazaar Road, Mumbai',
    city: 'Mumbai',
    state: 'Maharashtra',
    state_code: '27',
    pincode: '400002',
    mobile: '+91 98200 12345',
    email: 'care@shreejewellers.in',
    gstin: '27ABCDE1234F1Z5',
    pan: 'ABCDE1234F',
    hsn_gold: '7113',
    logo: '/logo.png',
    terms: 'Goods once sold will only be exchanged, not refunded. Exchange subject to UDR valuation rules.',
    footer_note: 'Thank you for shopping with us!'
  },
  gst: {
    enabled: true,
    // Component-wise GST (advanced). When false, single rate applies to whole taxable value.
    component_rates: false,
    metal_rate: 3,        // % on metal + wastage value
    making_rate: 5,       // % on making charges
    stone_rate: 5,        // % on stone/diamond charges
    default_rate: 3,      // % single-rate mode
    inter_state_igst: true,   // customer in different state => IGST instead of CGST+SGST
    round_off: true
  },
  sale: {
    wastage_base: 'net',            // net | gross
    metal_value_on: 'net',          // net | chargeable (net + wastage)
    require_customer: false,
    allow_credit: true,             // allow balance > 0 (credit sale)
    default_making_type: 'per_g'
  },
  udr: {
    purity_source: 'declared',      // declared | tested
    // Deduction rules — fully configurable. type: percent (of metal value) | amount (flat) | percent_fine_value
    deductions: [
      { id: 'melting', name: 'Melting Deduction', type: 'percent', value: 2, enabled: true, base: 'metal_value' },
      { id: 'stone', name: 'Stone / Non-Metal Deduction', type: 'amount', value: 0, enabled: false, base: 'metal_value' }
    ],
    rounding: 0,                    // round exchange value to nearest rupee
    allow_negative: false,
    surplus_mode: 'advance',        // refund | advance | adjust_bill | store_credit
    surplus_requires_approval: true,
    // Approval thresholds — escalate to Manager / Owner
    approval: {
      enabled: true,
      strict: false,                // true = block finalize until approved; false = post-facto
      manager_threshold: 100000,    // UDR value above this needs Manager
      owner_threshold: 500000       // above this needs Owner
    }
  },
  backup: { auto_on_start: true, schedule_hours: 6, keep_count: 30 },
  printer: { thermal_width: '80mm', a4: true, tag_printer: '80mm', copies: 1 },
  barcode: { format: 'CODE128', prefix: 'SJ' },
  notifications: { low_stock_qty: 3, payment_due_days: 30, high_value_udr: 200000 },
  number_series: {
    sale:     { prefix: 'JS',  next: 1, padding: 4 },
    udr:      { prefix: 'UDR', next: 1, padding: 4 },
    purchase: { prefix: 'PUR', next: 1, padding: 4 },
    job:      { prefix: 'JOB', next: 1, padding: 4 },
    order:    { prefix: 'ORD', next: 1, padding: 4 },
    tag:      { prefix: 'TAG', next: 1, padding: 4 }
  }
};

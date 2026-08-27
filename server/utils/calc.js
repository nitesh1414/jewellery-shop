// ============================================================
// Jewellery Calculation Engine (shared business rules)
//   Gross → Stone → Net → Purity → Fine → Rate → Making/Wastage → GST → Amount
//   UDR:  Gross → Stone → Net → Purity/Touch → Fine → Rate → Deductions → Exchange Value
// All rules read from live settings; every finalized transaction stores a
// full snapshot so historical documents NEVER change when settings change.
// ============================================================
const { getSetting, round2, round3, round0 } = require('../db');

const n = (v) => (isFinite(Number(v)) ? Number(v) : 0);

// ---------- weights ----------
function netWeight(it) { return round3(n(it.gross_weight) - n(it.stone_weight) - n(it.other_weight)); }
function fineWeight(it) {
  const net = it.net_weight !== undefined ? n(it.net_weight) : netWeight(it);
  const purity = n(it.touch_percent) > 0 && n(it.touch_percent) < 100
    ? n(it.purity) * n(it.touch_percent) / 100 : n(it.purity);
  return round3(net * purity / 100);
}

// ---------- sale item pricing ----------
// rate = rate per gram snapshot; settings control wastage base & metal value base
function calcSaleItem(item, saleCfg, gstCfg) {
  item = {
    ...item,
    gross_weight: n(item.gross_weight), stone_weight: n(item.stone_weight), other_weight: n(item.other_weight),
    purity: n(item.purity), wastage_percent: n(item.wastage_percent), rate: n(item.rate),
    making_charge: n(item.making_charge), stone_charges: n(item.stone_charges), discount: n(item.discount),
    gst_percent: n(item.gst_percent), fixed_price: n(item.fixed_price)
  };
  const gross = item.gross_weight, stone = item.stone_weight, other = item.other_weight;
  const net = netWeight(item);
  const purity = n(item.purity);
  const fine = round3(net * purity / 100);
  const wastPct = n(item.wastage_percent);
  const wastBase = saleCfg?.wastage_base === 'gross' ? gross : net;
  const wastageWeight = round3(wastBase * wastPct / 100);
  const rate = n(item.rate); // per gram
  const chargeable = saleCfg?.metal_value_on === 'chargeable' ? net + wastageWeight : net;
  const metalValue = round2(chargeable * rate);

  let making = 0;
  const mk = n(item.making_charge);
  if ((item.making_charge_type || 'per_g') === 'per_g') making = round2(mk * chargeable);
  else if (item.making_charge_type === 'percent') making = round2(metalValue * mk / 100);
  else making = round2(mk);
  const wastageAmount = round2(wastageWeight * rate);
  const stoneCharges = round2(n(item.stone_charges));
  const discount = round2(n(item.discount));

  let subtotal, gstAmount, amount;
  if ((item.price_type || 'weight') === 'fixed') {
    subtotal = round2(n(item.fixed_price));
    gstAmount = round2(subtotal * n(item.gst_percent) / 100);
    amount = round2(subtotal + gstAmount);
    return { ...item, net_weight: net, fine_weight: fine, wastage_weight: wastageWeight,
      metal_value: subtotal, making_charges: 0, stone_charges: 0, wastage_amount: 0,
      subtotal, gst_amount: gstAmount, amount, chargeable_weight: round3(chargeable) };
  }
  subtotal = round2(metalValue + making + wastageAmount + stoneCharges);
  const taxable = round2(Math.max(0, subtotal - discount));

  if (gstCfg?.component_rates) {
    const metalPart = round2(Math.max(0, metalValue + wastageAmount - (discount * (metalValue + wastageAmount) / (subtotal || 1))));
    const makingPart = round2(making * (subtotal - discount) / (subtotal || 1));
    const stonePart = round2(stoneCharges * (subtotal - discount) / (subtotal || 1));
    gstAmount = round2(metalPart * n(gstCfg.metal_rate) / 100 + makingPart * n(gstCfg.making_rate) / 100 + stonePart * n(gstCfg.stone_rate) / 100);
  } else {
    gstAmount = round2(taxable * n(item.gst_percent ?? gstCfg?.default_rate ?? 0) / 100);
  }
  amount = round2(taxable + gstAmount);
  return {
    ...item, net_weight: net, fine_weight: fine, wastage_weight: wastageWeight,
    metal_value: metalValue, making_charges: making, stone_charges: stone,
    wastage_amount: wastageAmount, chargeable_weight: round3(chargeable),
    rate, subtotal, taxable, gst_amount: gstAmount, amount
  };
}

// ---------- UDR exchange valuation ----------
// rules: settings.udr.deductions + item-level deduction_percent
function calcUdrItem(raw, udrCfg) {
  const item = {
    ...raw,
    gross_weight: n(raw.gross_weight),
    stone_weight: n(raw.stone_weight),
    other_weight: n(raw.other_weight),
    purity: n(raw.purity),
    touch_percent: n(raw.touch_percent) || 100,
    rate: n(raw.rate),
    deduction_percent: n(raw.deduction_percent),
    net_weight: netWeight(raw),
  };
  const purity = n(item.purity);
  const touch = n(item.touch_percent) > 0 ? n(item.touch_percent) : 100;
  item.fine_weight = round3(item.net_weight * purity / 100 * touch / 100);
  const rate = n(item.rate); // applicable rate per gram (usually fine/24K rate)
  item.metal_value = round2(item.fine_weight * rate);

  const applied = [];
  let deductionAmount = 0;
  for (const rule of (udrCfg?.deductions || [])) {
    if (rule.enabled === false) continue;
    let amt = 0;
    if (rule.type === 'percent') amt = round2(item.metal_value * n(rule.value) / 100);
    else if (rule.type === 'percent_fine_value') amt = round2(item.metal_value * n(rule.value) / 100);
    else amt = round2(n(rule.value));
    if (amt > 0) { applied.push({ id: rule.id, name: rule.name, type: rule.type, value: n(rule.value), amount: amt }); deductionAmount += amt; }
  }
  // item-level extra deduction %
  const extraPct = n(item.deduction_percent);
  if (extraPct > 0) {
    const amt = round2(item.metal_value * extraPct / 100);
    applied.push({ id: 'item_extra', name: `Item Deduction ${extraPct}%`, type: 'percent', value: extraPct, amount: amt });
    deductionAmount += amt;
  }
  deductionAmount = round2(deductionAmount);
  let exchange = round2(item.metal_value - deductionAmount);
  if (exchange < 0 && !udrCfg?.allow_negative) exchange = 0;
  item.deduction_amount = deductionAmount;
  item.deductions = JSON.stringify(applied);
  item.exchange_value = exchange;
  return item;
}

// ---------- sale bill totals ----------
// payload: { items:[], udrItems:[], discount, advanceUsed, gstPercent? , interState }
function calcSaleTotals(payload, saleCfg, gstCfg, udrCfg) {
  const items = (payload.items || []).map((i) => calcSaleItem(i, saleCfg, gstCfg));
  const udrItems = (payload.udrItems || []).map((u) => calcUdrItem(u, udrCfg));

  const metal_value_total = round2(items.reduce((s, i) => s + n(i.metal_value), 0));
  const wastage_total = round2(items.reduce((s, i) => s + n(i.wastage_amount), 0));
  const making_total = round2(items.reduce((s, i) => s + n(i.making_charges), 0));
  const stone_total = round2(items.reduce((s, i) => s + n(i.stone_charges), 0));
  const itemSubtotal = round2(items.reduce((s, i) => s + n(i.subtotal), 0));
  const discount = round2(Math.min(n(payload.discount), itemSubtotal));
  const taxable_value = round2(itemSubtotal - discount);
  const gst_amount = round2(items.reduce((s, i) => {
    // distribute bill discount proportionally then use item gst percent
    const share = itemSubtotal > 0 ? n(i.subtotal) / itemSubtotal : 0;
    const taxableItem = round2(n(i.subtotal) - discount * share);
    const g = round2(taxableItem * n(i.gst_percent) / 100);
    i.gst_amount = g;
    i.amount = round2(taxableItem + g);
    return s + g;
  }, 0));
  const beforeRound = round2(taxable_value + gst_amount);
  let round_off = 0, newTotal = beforeRound;
  if (gstCfg?.round_off) { newTotal = round0(beforeRound); round_off = round2(newTotal - beforeRound); }

  const udr_total = round2(udrItems.reduce((s, u) => s + n(u.exchange_value), 0));
  const advance_used = round2(Math.max(0, n(payload.advanceUsed)));
  let net_payable = round2(newTotal - udr_total - advance_used);
  let surplus = 0;
  if (net_payable < 0) { surplus = round2(-net_payable); net_payable = 0; }

  const udr_fine = round3(udrItems.reduce((s, u) => s + n(u.fine_weight), 0));
  const udr_net = round3(udrItems.reduce((s, u) => s + n(u.net_weight), 0));

  return {
    items, udrItems,
    totals: {
      metal_value_total, wastage_total, making_total, stone_total,
      subtotal: itemSubtotal, discount, taxable_value, gst_amount, round_off,
      new_jewellery_total: newTotal, udr_total, advance_used, surplus, net_payable,
      udr_fine_weight: udr_fine, udr_net_weight: udr_net
    }
  };
}

// ---------- GST split ----------
function splitGst(taxable, gstPercent, interState) {
  if (interState) return { cgst: 0, sgst: 0, igst: round2(taxable * gstPercent / 100) };
  const half = round2(taxable * gstPercent / 100 / 2);
  return { cgst: half, sgst: round2(taxable * gstPercent / 100) - half, igst: 0 };
}

module.exports = { calcSaleItem, calcUdrItem, calcSaleTotals, splitGst, netWeight, fineWeight, round2, round3 };

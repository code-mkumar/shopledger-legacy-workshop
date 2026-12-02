var config = require('../config');
var tax = require('./tax');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

// added for the accountant, 2021-11 (Neha)
exports.computeInvoiceFigures = function (order) {
  var items = order.items || [];
  var sub = 0;
  var discount = 0;
  var taxTotal = 0;
  var lineRows = [];
  var hasFinancialSnapshots = items.length > 0 && items.every(function (item) {
    var financials = item.financials;
    return financials &&
      typeof financials.gstRate === 'number' && isFinite(financials.gstRate) &&
      typeof financials.gross === 'number' && isFinite(financials.gross) &&
      typeof financials.discount === 'number' && isFinite(financials.discount) &&
      typeof financials.taxable === 'number' && isFinite(financials.taxable) &&
      typeof financials.tax === 'number' && isFinite(financials.tax) &&
      typeof financials.net === 'number' && isFinite(financials.net);
  });

  if (hasFinancialSnapshots) {
    items.forEach(function (it) {
      var line = it.financials;
      lineRows.push({
        name: it.name,
        sku: it.sku || '-',
        hsn: line.hsn || it.hsn || '-',
        qty: it.qty,
        price: it.price,
        gstPercent: line.gstRate,
        gross: round2(line.gross),
        discount: round2(line.discount),
        taxable: round2(line.taxable),
        line: round2(line.gross),
        lineTax: round2(line.tax),
        net: round2(line.net)
      });
    });
  } else {
    // Legacy orders have only order-level financial values. Use those saved
    // totals and use HSN only for best-effort line detail; never reapply the
    // current coupon configuration to an older transaction.
    var computedSubtotal = 0;
    items.forEach(function (it) { computedSubtotal += Number(it.price) * Number(it.qty); });
    sub = order.subtotal != null && isFinite(Number(order.subtotal)) ? round2(order.subtotal) : round2(computedSubtotal);
    discount = order.discount != null && isFinite(Number(order.discount)) ? round2(order.discount) : 0;
    var discountRatio = sub > 0 ? discount / sub : 0;

    items.forEach(function (it) {
      var line = round2(Number(it.price) * Number(it.qty));
      var lineDiscount = round2(line * discountRatio);
      var taxable = round2(line - lineDiscount);
      var rate = tax.getRateForItem(it);
      var lineTax = round2(taxable * rate);
      taxTotal = round2(taxTotal + lineTax);
      lineRows.push({
        name: it.name,
        sku: it.sku || '-',
        hsn: it.hsn || '-',
        qty: it.qty,
        price: it.price,
        gstPercent: Math.round(rate * 100),
        gross: line,
        discount: lineDiscount,
        taxable: taxable,
        line: line,
        lineTax: lineTax,
        net: round2(taxable + lineTax)
      });
    });
  }

  if (hasFinancialSnapshots) {
    sub = Number(order.subtotal);
    discount = Number(order.discount);
    taxTotal = Number(order.tax);
  } else if (order.tax != null && isFinite(Number(order.tax))) {
    taxTotal = round2(order.tax);
  }

  // Persisted transaction totals are authoritative, including for legacy
  // orders whose original coupon or HSN configuration may no longer exist.
  if (order.subtotal != null && isFinite(Number(order.subtotal))) sub = round2(order.subtotal);
  if (order.discount != null && isFinite(Number(order.discount))) discount = round2(order.discount);
  var total = order.total != null && isFinite(Number(order.total))
    ? round2(order.total)
    : round2(sub - discount + taxTotal);
  var split = tax.splitCgstSgst(taxTotal);

  return {
    subtotal: round2(sub),
    discount: round2(discount),
    tax: round2(taxTotal),
    cgst: split.cgst,
    sgst: split.sgst,
    total: round2(total),
    hasFinancialSnapshots: hasFinancialSnapshots,
    rows: lineRows
  };
};

exports.render = function (order) {
  var calc = exports.computeInvoiceFigures(order);
  var rowsHtml = '';
  var discountLabel = calc.hasFinancialSnapshots ? 'Line Discount' : 'Line Discount (estimate)';
  var gstLabel = calc.hasFinancialSnapshots ? 'GST %' : 'GST % (estimate)';
  var taxLabel = calc.hasFinancialSnapshots ? 'GST Amt' : 'GST Amt (estimate)';

  calc.rows.forEach(function (r, idx) {
    rowsHtml += '<tr>' +
      '<td>' + (idx + 1) + '</td>' +
      '<td><strong>' + esc(r.name) + '</strong><div style="font-size:11px;color:#64748b">SKU: ' + esc(r.sku) + '</div></td>' +
      '<td>' + esc(r.hsn) + '</td>' +
      '<td class="r">' + r.qty + '</td>' +
      '<td class="r">₹' + r.price.toFixed(2) + '</td>' +
      '<td class="r">₹' + r.discount.toFixed(2) + '</td>' +
      '<td class="r">' + r.gstPercent + '%</td>' +
      '<td class="r">₹' + r.lineTax.toFixed(2) + '</td>' +
      '<td class="r"><strong>₹' + r.line.toFixed(2) + '</strong></td>' +
      '</tr>';
  });

  var ledgerDiff = round2(calc.total - Number(order.total || 0));
  var mismatchBanner = '';
  if (Math.abs(ledgerDiff) >= 0.01) {
    mismatchBanner = '<div class="warn-box">' +
      '<strong>Accountant Reconciliation Notice:</strong> Invoice computed total (₹' + calc.total.toFixed(2) + ') ' +
      'differs from Order Ledger recorded total (₹' + Number(order.total).toFixed(2) + ') by ' +
      (ledgerDiff > 0 ? '+₹' : '-₹') + Math.abs(ledgerDiff).toFixed(2) + '.' +
      '</div>';
  }
  var historicalEstimateNotice = calc.hasFinancialSnapshots ? '' :
    '<div class="warn-box">Historical line-level tax and discount details are estimates. Original per-line financial data was not stored.</div>';

  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<title>Tax Invoice #' + order.id + ' - ' + esc(config.shop.name) + '</title>' +
    '<style>' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:32px 16px}' +
    '.sheet{max-width:780px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:32px;box-shadow:0 4px 12px rgba(15,23,42,0.06)}' +
    '.hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:18px;margin-bottom:20px}' +
    '.shop-title{font-size:22px;font-weight:700;margin:0 0 4px 0;color:#0f172a}' +
    '.meta{font-size:13px;color:#475569;line-height:1.5}' +
    '.badge{display:inline-block;padding:4px 10px;border-radius:4px;font-size:11px;font-weight:700;text-transform:uppercase;background:#e2e8f0;color:#1e293b}' +
    '.info-grid{display:flex;justify-content:space-between;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:14px 18px;margin-bottom:20px;font-size:13px}' +
    'table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px}' +
    'th{background:#f1f5f9;color:#334155;font-weight:600;text-transform:uppercase;font-size:11px;letter-spacing:0.03em;padding:10px 8px;border-bottom:2px solid #cbd5e1;text-align:left}' +
    'td{padding:10px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}' +
    '.r{text-align:right}' +
    '.totals-wrap{display:flex;justify-content:flex-end}' +
    '.totals-table{width:320px;font-size:13px}' +
    '.totals-table td{padding:6px 8px;border-bottom:1px solid #f1f5f9}' +
    '.totals-table tr.grand td{font-size:16px;font-weight:700;border-top:2px solid #0f172a;border-bottom:none;padding-top:10px}' +
    '.warn-box{margin-top:20px;padding:12px 16px;background:#fef2f2;border:1px solid #fecaca;border-left:4px solid #dc2626;color:#991b1b;font-size:13px;border-radius:4px}' +
    '.actions{margin-top:24px;padding-top:16px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#64748b}' +
    '.btn-print{background:#0f172a;color:#fff;border:none;padding:8px 16px;border-radius:5px;cursor:pointer;font-size:13px;font-weight:600}' +
    '@media print{body{background:#fff;padding:0}.sheet{border:none;box-shadow:none;padding:0}.btn-print{display:none}}' +
    '</style></head><body>' +
    '<div class="sheet">' +
    '<div class="hdr">' +
    '<div><h1 class="shop-title">' + esc(config.shop.name) + '</h1>' +
    '<div class="meta">' + esc(config.shop.address) + '<br>Phone: ' + esc(config.shop.phone) + '<br><strong>GSTIN: ' + esc(config.shop.gstin) + '</strong> &middot; State: ' + esc(config.shop.stateCode) + '</div></div>' +
    '<div style="text-align:right"><span class="badge">Tax Invoice</span>' +
    '<h2 style="margin:8px 0 2px 0;font-size:18px">INV-' + order.id + '</h2>' +
    '<div class="meta">Date: ' + esc(order.date) + '<br>Status: ' + esc((order.status || 'completed').toUpperCase()) + '</div></div>' +
    '</div>' +
    '<div class="info-grid">' +
    '<div><strong>Billed To:</strong><br>' + esc(order.customer || 'Walk-in Customer') + '</div>' +
    '<div><strong>Payment Mode:</strong><br>' + esc((order.paymentMode || 'cash').toUpperCase()) + '</div>' +
    '<div><strong>Promo Applied:</strong><br>' + (order.coupon ? esc(order.coupon) : 'None') + '</div>' +
    '</div>' +
    '<table><thead><tr><th>#</th><th>Item Description</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">' + discountLabel + '</th><th class="r">' + gstLabel + '</th><th class="r">' + taxLabel + '</th><th class="r">Line Gross</th></tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody></table>' +
    historicalEstimateNotice +
    '<div class="totals-wrap"><table class="totals-table">' +
    '<tr><td>Gross Subtotal</td><td class="r">₹' + calc.subtotal.toFixed(2) + '</td></tr>' +
    '<tr><td>CGST + SGST (Total GST)</td><td class="r">₹' + calc.tax.toFixed(2) + '</td></tr>' +
    (calc.discount ? '<tr><td>Coupon Discount (' + esc(order.coupon) + ')</td><td class="r" style="color:#16a34a">-₹' + calc.discount.toFixed(2) + '</td></tr>' : '') +
    '<tr class="grand"><td>Invoice Total</td><td class="r">₹' + calc.total.toFixed(2) + '</td></tr>' +
    '</table></div>' +
    mismatchBanner +
    '<div class="actions">' +
    '<span>Computer generated tax invoice &middot; Subject to Pune Jurisdiction</span>' +
    '<button class="btn-print" onclick="window.print()">Print Invoice</button>' +
    '</div>' +
    '</div></body></html>';
};

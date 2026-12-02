'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var http = require('node:http');
var store = require('../lib/store');
var pricing = require('../lib/pricing');
var coupons = require('../lib/coupons');
var tax = require('../lib/tax');
var invoice = require('../lib/invoice');
var ledger = require('../lib/ledger');
var reports = require('../lib/reports');

var auth = 'Basic ' + Buffer.from('phase3:synthetic-password').toString('base64');
var envKeys = ['SHOPLEDGER_DEMO_USER', 'SHOPLEDGER_DEMO_PASSWORD', 'SHOPLEDGER_ADMIN_KEY', 'SHOPLEDGER_PUBLIC_ORIGIN'];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function fixture() {
  return {
    products: [
      { id: 1, sku: 'SYN-RICE', name: 'Synthetic rice', hsn: '1006', price: 600, stock: 20, reserved: 0 },
      { id: 2, sku: 'SYN-TEA', name: 'Synthetic tea', hsn: '0902', price: 100, stock: 20, reserved: 0 }
    ],
    orders: [],
    customers: [{ id: 7, name: 'Synthetic customer', openingBalance: 0, totalBilled: 0, totalSettled: 0, creditLimit: 1000 }],
    settlements: [],
    auditLog: [],
    nextOrderId: 1001,
    nextSettlementId: 501
  };
}

function clearApplicationModules() {
  ['../server', '../config', '../routes/products', '../routes/orders', '../routes/customers', '../routes/reports']
    .forEach(function (name) { delete require.cache[require.resolve(name)]; });
}

async function withApplication(initialDb, callback, options) {
  options = options || {};
  var oldEnv = {};
  envKeys.forEach(function (key) { oldEnv[key] = process.env[key]; });
  process.env.SHOPLEDGER_DEMO_USER = 'phase3';
  process.env.SHOPLEDGER_DEMO_PASSWORD = 'synthetic-password';
  process.env.SHOPLEDGER_ADMIN_KEY = 'synthetic-admin-key';
  process.env.SHOPLEDGER_PUBLIC_ORIGIN = 'http://shopledger.test';
  clearApplicationModules();

  var originalRead = store.read;
  var originalWrite = store.write;
  var persistedDb = clone(initialDb);
  var writes = 0;
  store.read = function () { return clone(persistedDb); };
  store.write = function (db) {
    writes++;
    if (options.failWrite) throw new Error('Synthetic persistence failure');
    persistedDb = clone(db);
  };

  var app = require('../server');
  var server = app.listen(0, '127.0.0.1');
  try {
    await new Promise(function (resolve) { server.once('listening', resolve); });
    await callback(server.address().port, {
      readPersisted: function () { return clone(persistedDb); },
      writeCount: function () { return writes; }
    });
  } finally {
    await new Promise(function (resolve) { server.close(resolve); });
    store.read = originalRead;
    store.write = originalWrite;
    envKeys.forEach(function (key) {
      if (oldEnv[key] == null) delete process.env[key];
      else process.env[key] = oldEnv[key];
    });
    clearApplicationModules();
  }
}

function request(port, method, url, body) {
  return new Promise(function (resolve, reject) {
    var req = http.request({
      hostname: '127.0.0.1',
      port: port,
      path: url,
      method: method,
      headers: {
        Authorization: auth,
        Origin: 'http://shopledger.test',
        'Content-Type': 'application/json'
      }
    }, function (res) {
      var chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { parsed = text; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.end(JSON.stringify(body));
    else req.end();
  });
}

test('pricing applies coupon thresholds, caps, HSN rates, and cent rounding', function () {
  assert.equal(coupons.validate('SAVE10', 499).valid, false);
  assert.equal(coupons.validate('SAVE10', 500).discount, 50);
  assert.equal(coupons.validate('SAVE10', 5000).discount, 150);
  assert.equal(coupons.validate('FLAT50', 299).valid, false);
  assert.equal(coupons.validate('FLAT50', 300).discount, 50);
  assert.equal(tax.getRateForItem({ hsn: '1006' }), 0.05);
  assert.equal(tax.getRateForItem({ hsn: '0902' }), 0.18);
  assert.equal(tax.getRateForItem({ hsn: 'UNKNOWN' }), 0.18);

  var totals = pricing.computeTotals([
    { id: 1, name: 'Boundary item', hsn: '1006', price: 0.10, qty: 1 }
  ], '');
  assert.equal(totals.tax, 0.01, 'half-cent GST rounds to one cent');
  assert.equal(totals.total, 0.11);
  assert.equal(totals.taxable + totals.tax, totals.total);
});

test('new orders persist their financial breakdown and invoices reconcile to order totals', async function () {
  var db = fixture();
  await withApplication(db, async function (port, persistence) {
    var placed = await request(port, 'POST', '/api/orders', {
      items: [{ id: 1, qty: 1 }, { id: 2, qty: 1 }], coupon: 'SAVE10', paymentMode: 'cash'
    });
    assert.equal(placed.status, 201);

    var order = persistence.readPersisted().orders[0];
    assert.deepEqual(order.items[0].financials, {
      hsn: '1006',
      gstRate: 5,
      gross: 600,
      discount: 60,
      taxable: 540,
      tax: 27,
      net: 567
    });
    assert.deepEqual(order.items[1].financials, {
      hsn: '0902',
      gstRate: 18,
      gross: 100,
      discount: 10,
      taxable: 90,
      tax: 16.2,
      net: 106.2
    });
    var figures = invoice.computeInvoiceFigures(order);
    assert.deepEqual({ subtotal: figures.subtotal, discount: figures.discount, tax: figures.tax, total: figures.total }, {
      subtotal: order.subtotal,
      discount: order.discount,
      tax: order.tax,
      total: order.total
    });
    assert.deepEqual(figures.rows.map(function (row) { return row.gstPercent; }), [5, 18]);

    var reconciliation = reports.getGstReconciliation(persistence.readPersisted());
    assert.equal(reconciliation.mismatchCount, 0);
  });
});

test('legacy invoice totals remain authoritative if current coupon configuration differs', function () {
  var oldOrder = {
    id: 88,
    coupon: 'DIWALI20',
    subtotal: 500,
    discount: 100,
    tax: 20,
    total: 420,
    items: [{ id: 1, name: 'Old synthetic item', price: 500, qty: 1, hsn: '1006' }]
  };
  var figures = invoice.computeInvoiceFigures(oldOrder);

  assert.equal(figures.subtotal, 420 + 100 - 20);
  assert.equal(figures.discount, 100);
  assert.equal(figures.tax, 20);
  assert.equal(figures.total, 420);
  var rendered = invoice.render(oldOrder);
  assert.match(rendered, /Historical line-level tax and discount details are estimates\. Original per-line financial data was not stored\./);
  assert.match(rendered, /GST % \(estimate\)/);
  assert.match(rendered, /GST Amt \(estimate\)/);
  assert.match(rendered, /Discount \(estimate\)/);
  assert.match(rendered, /Invoice Total<\/td><td class="r">₹420\.00/);
});

test('new invoices with complete saved financial snapshots do not show estimate labels', function () {
  var order = {
    id: 89,
    subtotal: 100,
    discount: 10,
    tax: 4.5,
    total: 94.5,
    coupon: 'SAVE10',
    items: [{
      id: 1, name: 'Saved line', price: 100, qty: 1, hsn: '1006',
      financials: { hsn: '1006', gstRate: 5, gross: 100, discount: 10, taxable: 90, tax: 4.5, net: 94.5 }
    }]
  };
  var rendered = invoice.render(order);
  assert.doesNotMatch(rendered, /Historical line-level tax and discount details are estimates/);
  assert.match(rendered, /GST %<\/th>/);
  assert.match(rendered, /GST Amt<\/th>/);
  assert.match(rendered, /Coupon Discount/);
});

test('settlement decimal strings normalize to numeric cents and full balance settles exactly', async function () {
  var db = fixture();
  db.customers[0].totalBilled = 100;
  await withApplication(db, async function (port, persistence) {
    var first = await request(port, 'POST', '/api/customers/7/settle', { amount: '10.25', mode: 'upi' });
    assert.equal(first.status, 201);
    assert.equal(first.body.settlement.amount, 10.25);
    assert.equal(first.body.customer.totalSettled, 10.25);
    assert.equal(first.body.customer.balance, 89.75);

    var second = await request(port, 'POST', '/api/customers/7/settle', { amount: '5.25', mode: 'upi' });
    assert.equal(second.status, 201);
    assert.equal(second.body.customer.totalSettled, 15.5);
    assert.equal(second.body.customer.balance, 84.5);

    var remaining = await request(port, 'POST', '/api/customers/7/settle', { amount: '84.50', mode: 'cash' });
    assert.equal(remaining.status, 201);
    assert.equal(remaining.body.customer.balance, 0);
    assert.equal(persistence.readPersisted().settlements.length, 3);
  });
});

test('malformed and over-balance settlements return 400 without ledger mutation', async function () {
  var invalidAmounts = ['', '0', '-1.00', '1.001', 'abc', null, 0, -0.01, 1.001, '90071992547409.91'];
  for (var i = 0; i < invalidAmounts.length; i++) {
    var db = fixture();
    db.customers[0].totalBilled = 10;
    var before = clone(db);
    await withApplication(db, async function (port, persistence) {
      var result = await request(port, 'POST', '/api/customers/7/settle', { amount: invalidAmounts[i] });
      assert.equal(result.status, 400, 'invalid amount ' + String(invalidAmounts[i]));
      assert.deepEqual(persistence.readPersisted(), before);
    });
  }

  var overpayDb = fixture();
  overpayDb.customers[0].totalBilled = 10;
  var overpayBefore = clone(overpayDb);
  await withApplication(overpayDb, async function (port, persistence) {
    var overpay = await request(port, 'POST', '/api/customers/7/settle', { amount: '10.01' });
    assert.equal(overpay.status, 400);
    assert.match(overpay.body.error, /outstanding balance/i);
    assert.deepEqual(persistence.readPersisted(), overpayBefore);
  });
});

test('settlements enforce the documented maximum and reject cent arithmetic overflow without mutation', async function () {
  var maxSupported = '1000000000000.00';
  var boundaryDb = fixture();
  boundaryDb.customers[0].totalBilled = maxSupported;
  await withApplication(boundaryDb, async function (port, persistence) {
    var boundary = await request(port, 'POST', '/api/customers/7/settle', { amount: maxSupported });
    assert.equal(boundary.status, 201);
    assert.equal(boundary.body.settlement.amount, 1000000000000);
    assert.equal(boundary.body.customer.balance, 0);
  });

  var centBoundaryDb = fixture();
  centBoundaryDb.customers[0].totalBilled = '999999999999.99';
  await withApplication(centBoundaryDb, async function (port, persistence) {
    var centBoundary = await request(port, 'POST', '/api/customers/7/settle', { amount: '999999999999.99' });
    assert.equal(centBoundary.status, 201);
    assert.equal(JSON.stringify(centBoundary.body.settlement.amount), '999999999999.99');
    assert.equal(JSON.stringify(persistence.readPersisted().settlements[0].amount), '999999999999.99');
    assert.equal(centBoundary.body.customer.balance, 0);
  });

  var reportedPrecisionDb = fixture();
  reportedPrecisionDb.customers[0].totalBilled = '90071992547409.91';
  var reportedPrecisionBefore = clone(reportedPrecisionDb);
  await withApplication(reportedPrecisionDb, async function (port, persistence) {
    var reportedPrecision = await request(port, 'POST', '/api/customers/7/settle', { amount: '90071992547409.91' });
    assert.equal(reportedPrecision.status, 400);
    assert.deepEqual(persistence.readPersisted(), reportedPrecisionBefore);
    assert.equal(persistence.writeCount(), 0);
  });

  var tooLargeDb = fixture();
  tooLargeDb.customers[0].totalBilled = '1000000000000.01';
  var tooLargeBefore = clone(tooLargeDb);
  await withApplication(tooLargeDb, async function (port, persistence) {
    var tooLarge = await request(port, 'POST', '/api/customers/7/settle', { amount: '1000000000000.01' });
    assert.equal(tooLarge.status, 400);
    assert.match(tooLarge.body.error, /maximum|supported|amount/i);
    assert.deepEqual(persistence.readPersisted(), tooLargeBefore);
    assert.equal(persistence.writeCount(), 0);
  });

  var overflowDb = fixture();
  overflowDb.customers[0].openingBalance = '1000000000000.00';
  overflowDb.customers[0].totalBilled = '1000000000000.00';
  var overflowBefore = clone(overflowDb);
  await withApplication(overflowDb, async function (port, persistence) {
    var overflow = await request(port, 'POST', '/api/customers/7/settle', { amount: '1.00' });
    assert.equal(overflow.status, 400);
    assert.match(overflow.body.error, /balance|overflow|maximum|supported/i);
    assert.deepEqual(persistence.readPersisted(), overflowBefore);
    assert.equal(persistence.writeCount(), 0);
  });

  var settledOverflowDb = fixture();
  settledOverflowDb.customers[0].openingBalance = maxSupported;
  settledOverflowDb.customers[0].totalBilled = maxSupported;
  settledOverflowDb.customers[0].totalSettled = maxSupported;
  var settledOverflowBefore = clone(settledOverflowDb);
  await withApplication(settledOverflowDb, async function (port, persistence) {
    var overflow = await request(port, 'POST', '/api/customers/7/settle', { amount: maxSupported });
    assert.equal(overflow.status, 400);
    assert.match(overflow.body.error, /arithmetic|maximum|supported/i);
    assert.deepEqual(persistence.readPersisted(), settledOverflowBefore);
    assert.equal(persistence.writeCount(), 0);
  });

  var billedOverflowDb = fixture();
  billedOverflowDb.customers[0].totalBilled = maxSupported;
  billedOverflowDb.customers[0].creditLimit = 0;
  var billedBefore = clone(billedOverflowDb);
  var charge = ledger.chargeOrderToKhata(billedOverflowDb, 7, 0.01);
  assert.equal(charge.ok, false);
  assert.match(charge.error, /maximum supported/i);
  assert.deepEqual(billedOverflowDb, billedBefore, 'Khata billing overflow must not mutate customer balances');
});

test('ledger safely handles legacy numeric strings in customer balances', function () {
  var db = {
    customers: [{ id: 1, name: 'Synthetic', openingBalance: '1.10', totalBilled: '10.00', totalSettled: '2.05', creditLimit: 100 }],
    settlements: [],
    nextSettlementId: 1
  };
  var customers = ledger.listCustomers(db);
  assert.equal(customers[0].balance, 9.05);

  var charged = ledger.chargeOrderToKhata(db, 1, 0.95);
  assert.equal(charged.ok, true);
  assert.equal(charged.customer.totalBilled, 10.95);
  assert.equal(charged.customer.balance, 10);
});

test('customer listing preserves zero and positive balances with the existing response shape', async function () {
  var db = fixture();
  db.customers = [
    { id: 8, name: 'Zero balance', openingBalance: 0, totalBilled: 0, totalSettled: 0, creditLimit: 1000 },
    { id: 9, name: 'Positive balance', openingBalance: '1.25', totalBilled: '10.00', totalSettled: '2.00', creditLimit: 1000 }
  ];
  await withApplication(db, async function (port) {
    var result = await request(port, 'GET', '/api/customers');
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.body).sort(), ['customers', 'settlements']);
    assert.equal(result.body.customers[0].balance, 0);
    assert.equal(result.body.customers[1].balance, 9.25);
    assert.equal(result.body.settlements.length, 0);
  });
});

test('customer listing rejects malformed, over-cap and overflowing stored money', function () {
  var invalidCustomers = [
    { label: 'malformed amount', customer: { openingBalance: 'bad', totalBilled: 0, totalSettled: 0 } },
    { label: 'empty amount', customer: { openingBalance: 0, totalBilled: '', totalSettled: 0 } },
    { label: 'amount above cap', customer: { openingBalance: 0, totalBilled: '1000000000000.01', totalSettled: 0 } },
    { label: 'intermediate balance overflow', customer: { openingBalance: '1000000000000.00', totalBilled: '1000000000000.00', totalSettled: 0 } }
  ];

  for (var i = 0; i < invalidCustomers.length; i++) {
    var db = fixture();
    Object.assign(db.customers[0], invalidCustomers[i].customer);
    assert.throws(function () { ledger.listCustomers(db); }, /customer financial data is invalid/i, invalidCustomers[i].label);
  }
});

test('invalid stored customer money returns a generic 500 without data mutation', async function () {
  var invalidCustomers = [
    { label: 'malformed amount', customer: { openingBalance: 'bad', totalBilled: 0, totalSettled: 0 } },
    { label: 'empty amount', customer: { openingBalance: 0, totalBilled: '', totalSettled: 0 } },
    { label: 'amount above cap', customer: { openingBalance: 0, totalBilled: '1000000000000.01', totalSettled: 0 } },
    { label: 'intermediate balance overflow', customer: { openingBalance: '1000000000000.00', totalBilled: '1000000000000.00', totalSettled: 0 } }
  ];

  for (var i = 0; i < invalidCustomers.length; i++) {
    var db = fixture();
    Object.assign(db.customers[0], invalidCustomers[i].customer);
    var before = clone(db);

    await withApplication(db, async function (port, persistence) {
      var result = await request(port, 'GET', '/api/customers');
      assert.equal(result.status, 500, invalidCustomers[i].label);
      assert.deepEqual(result.body, { error: 'Customer data is unavailable' }, invalidCustomers[i].label);
      assert.doesNotMatch(JSON.stringify(result.body), /stack|ledger|financial data is invalid/i);
      assert.deepEqual(persistence.readPersisted(), before, invalidCustomers[i].label);
      assert.equal(persistence.writeCount(), 0, invalidCustomers[i].label);
    });
  }
});

test('rejected Khata orders leave ledger, inventory, and orders unchanged', async function () {
  var cases = [
    { name: 'stock rejection', items: [{ id: 1, qty: 21 }], status: 409 },
    { name: 'coupon rejection', items: [{ id: 1, qty: 1 }], coupon: 'NOT-REAL', status: 400 },
    { name: 'credit rejection', items: [{ id: 1, qty: 1 }], creditLimit: 1, status: 409 }
  ];
  for (var i = 0; i < cases.length; i++) {
    var db = fixture();
    if (cases[i].creditLimit) db.customers[0].creditLimit = cases[i].creditLimit;
    var before = clone(db);
    await withApplication(db, async function (port, persistence) {
      var result = await request(port, 'POST', '/api/orders', {
        items: cases[i].items,
        coupon: cases[i].coupon || '',
        paymentMode: 'khata',
        customerId: 7
      });
      assert.equal(result.status, cases[i].status, cases[i].name);
      assert.deepEqual(persistence.readPersisted(), before, cases[i].name);
      assert.equal(persistence.writeCount(), 0, cases[i].name + ' must not write');
    });
  }
});

test('simulated persistence failure does not commit a partial Khata order fixture', async function () {
  var db = fixture();
  db.customers[0].creditLimit = 5000;
  var before = clone(db);
  await withApplication(db, async function (port, persistence) {
    var result = await request(port, 'POST', '/api/orders', {
      items: [{ id: 1, qty: 1 }],
      coupon: 'SAVE10',
      paymentMode: 'khata',
      customerId: 7
    });
    assert.equal(result.status, 500);
    assert.deepEqual(persistence.readPersisted(), before);
    assert.equal(persistence.writeCount(), 1);
  }, { failWrite: true });
});

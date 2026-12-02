'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var http = require('node:http');
var vm = require('node:vm');
var fs = require('node:fs');
var path = require('node:path');
var store = require('../lib/store');

var root = path.join(__dirname, '..');
var malicious = '\"><img src=x onerror=alert(1)>';
var syntheticDb = {
  products: [{ id: 1, sku: 'SKU-1', name: malicious, category: 'General', unit: 'unit', hsn: '1006', price: 10, stock: 3, reserved: 0 }],
  orders: [{ id: 1, date: '02/12/2026', customer: malicious, customerId: 1, paymentMode: malicious, status: malicious, items: [{ id: 1, sku: 'SKU-1', name: malicious, qty: 1, price: 10 }], coupon: malicious, subtotal: 10, discount: 0, tax: 0.5, total: 10.5 }],
  customers: [{ id: 1, name: malicious, phone: malicious, type: malicious, gstin: malicious, creditLimit: 100, openingBalance: 0, totalBilled: 10, totalSettled: 0 }],
  settlements: [{ id: 1, customerId: 1, customerName: malicious, date: malicious, amount: 1, mode: malicious, note: malicious }],
  auditLog: [],
  nextOrderId: 2,
  nextSettlementId: 2
};

function basic(user, password) {
  return 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
}

function clearApplicationModules() {
  [
    '../server', '../config', '../routes/products', '../routes/orders',
    '../routes/customers', '../routes/reports'
  ].forEach(function (name) { delete require.cache[require.resolve(name)]; });
}

async function withServer(env, callback, readStub) {
  ['SHOPLEDGER_DEMO_USER', 'SHOPLEDGER_DEMO_PASSWORD', 'SHOPLEDGER_ADMIN_KEY', 'SHOPLEDGER_PUBLIC_ORIGIN'].forEach(function (key) {
    if (env[key] == null) delete process.env[key];
    else process.env[key] = env[key];
  });
  clearApplicationModules();
  var app = require('../server');
  var originalRead = store.read;
  var originalWrite = store.write;
  store.read = readStub || function () { return JSON.parse(JSON.stringify(syntheticDb)); };
  store.write = function () { throw new Error('Security tests must not write application data'); };
  var server = app.listen(0, '127.0.0.1');
  try {
    await new Promise(function (resolve) { server.once('listening', resolve); });
    await callback(server.address().port);
  } finally {
    await new Promise(function (resolve) { server.close(resolve); });
    store.read = originalRead;
    store.write = originalWrite;
  }
}

function request(port, url, options) {
  options = options || {};
  return new Promise(function (resolve, reject) {
    var req = http.request({
      hostname: '127.0.0.1',
      port: port,
      path: url,
      method: options.method || 'GET',
      headers: options.headers || {}
    }, function (res) {
      var chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('missing demo credentials fail closed for static pages and APIs', async function () {
  await withServer({}, async function (port) {
    var page = await request(port, '/');
    var customers = await request(port, '/api/customers');
    assert.equal(page.status, 503);
    assert.equal(customers.status, 503);
  });
});

test('missing admin key fails closed on the database export route', async function () {
  await withServer({ SHOPLEDGER_DEMO_USER: 'demo', SHOPLEDGER_DEMO_PASSWORD: 'demo-test-secret' }, async function (port) {
    var result = await request(port, '/api/admin/export', {
      headers: { Authorization: basic('demo', 'demo-test-secret') }
    });
    assert.equal(result.status, 503);
  });
});

test('all application and data routes require authentication', async function () {
  var paths = [
    ['GET', '/'],
    ['GET', '/api/products'], ['GET', '/api/coupons'],
    ['GET', '/api/orders'], ['GET', '/api/orders/1'],
    ['POST', '/api/orders'], ['POST', '/api/orders/1/cancel'],
    ['GET', '/api/customers'], ['POST', '/api/customers/1/settle'],
    ['GET', '/api/reports/dashboard'], ['GET', '/api/reports/gst-reconciliation'],
    ['POST', '/api/pricing/preview'], ['GET', '/api/admin/export'],
    ['GET', '/orders/1/invoice']
  ];
  await withServer({ SHOPLEDGER_DEMO_USER: 'demo', SHOPLEDGER_DEMO_PASSWORD: 'demo-test-secret', SHOPLEDGER_ADMIN_KEY: 'admin-test-secret' }, async function (port) {
    for (var i = 0; i < paths.length; i++) {
      var result = await request(port, paths[i][1], { method: paths[i][0] });
      assert.equal(result.status, 401, paths[i][0] + ' ' + paths[i][1]);
    }
    assert.equal((await request(port, '/', { headers: { Authorization: basic('demo', 'bad-secret') } })).status, 401);
    assert.equal((await request(port, '/', { headers: { Authorization: basic('demo', 'demo-test-secret') } })).status, 200);
    assert.equal((await request(port, '/api/customers', { headers: { Authorization: basic('demo', 'demo-test-secret') } })).status, 200);
  });
});

test('database export requires X-Admin-Key and rejects query-string credentials', async function () {
  var reads = 0;
  await withServer({ SHOPLEDGER_DEMO_USER: 'demo', SHOPLEDGER_DEMO_PASSWORD: 'demo-test-secret', SHOPLEDGER_ADMIN_KEY: 'admin-test-secret' }, async function (port) {
      var auth = { Authorization: basic('demo', 'demo-test-secret') };
      var queryKey = await request(port, '/api/admin/export?key=admin-test-secret', { headers: auth });
      assert.equal(queryKey.status, 403);
      assert.equal(reads, 0, 'denied export must not read the store');

      var noAdminKey = await request(port, '/api/admin/export', { headers: auth });
      assert.equal(noAdminKey.status, 403);
      assert.equal(reads, 0, 'denied export must not read the store');

      var allowed = await request(port, '/api/admin/export', {
        headers: { Authorization: auth.Authorization, 'X-Admin-Key': 'admin-test-secret' }
      });
      assert.equal(allowed.status, 200);
      assert.deepEqual(JSON.parse(allowed.body), syntheticDb);
      assert.equal(reads, 1);
    }, function () { reads++; return JSON.parse(JSON.stringify(syntheticDb)); });
});

test('unsafe requests accept the configured same-origin browser Origin', async function () {
  await withServer({
    SHOPLEDGER_DEMO_USER: 'demo',
    SHOPLEDGER_DEMO_PASSWORD: 'demo-test-secret',
    SHOPLEDGER_PUBLIC_ORIGIN: 'https://shopledger.example:443'
  }, async function (port) {
    var result = await request(port, '/api/pricing/preview', {
      method: 'POST',
      headers: {
        Authorization: basic('demo', 'demo-test-secret'),
        Origin: 'https://SHOPLEDGER.example'
      },
      body: JSON.stringify({ items: [] })
    });
    assert.equal(result.status, 200);
  });
});

test('unsafe requests reject cross-origin, missing, null, and malformed Origin headers', async function () {
  var originCases = [
    ['cross-origin', 'https://attacker.example', 'POST'],
    ['missing', undefined, 'PUT'],
    ['null', 'null', 'PATCH'],
    ['malformed', 'https://[invalid', 'DELETE']
  ];
  var reads = 0;
  await withServer({
    SHOPLEDGER_DEMO_USER: 'demo',
    SHOPLEDGER_DEMO_PASSWORD: 'demo-test-secret',
    SHOPLEDGER_PUBLIC_ORIGIN: 'https://shopledger.example'
  }, async function (port) {
    for (var i = 0; i < originCases.length; i++) {
      var headers = { Authorization: basic('demo', 'demo-test-secret') };
      if (originCases[i][1] !== undefined) headers.Origin = originCases[i][1];
      var result = await request(port, '/api/orders', {
        method: originCases[i][2],
        headers: headers,
        body: JSON.stringify({ items: [{ id: 1, qty: 1 }] })
      });
      assert.equal(result.status, 403, originCases[i][0]);
    }
    assert.equal(reads, 0, 'rejected requests must not reach route handlers');
  }, function () { reads++; return JSON.parse(JSON.stringify(syntheticDb)); });
});

test('frontend renders stored product, order, customer, settlement, and report text safely', function () {
  var elements = {};
  function element(id) {
    if (!elements[id]) elements[id] = { id: id, value: '', innerHTML: '', textContent: '', className: '', style: {}, setAttribute: function () {}, getAttribute: function () { return 'all'; } };
    return elements[id];
  }
  var selectors = {};
  var document = {
    getElementById: element,
    querySelector: function (selector) {
      if (!selectors[selector]) selectors[selector] = element(selector);
      return selectors[selector];
    },
    querySelectorAll: function () { return []; }
  };
  var xhrResponses = {
    '/api/products': JSON.stringify(syntheticDb.products),
    '/api/customers': JSON.stringify({ customers: syntheticDb.customers, settlements: syntheticDb.settlements }),
    '/api/reports/dashboard': JSON.stringify({ summary: { grossRevenue: 10, totalTaxCollected: 1, totalDiscountGiven: 0, totalOrders: 1, activeOrdersCount: 1, pendingCount: 0, cancelledCount: 0, totalKhataReceivable: 10, inventory: {}, reconciliationMismatchCount: 1, reconciliationTotalDelta: 1 } }),
    '/api/reports/gst-reconciliation': JSON.stringify({ mismatchCount: 1, totalChecked: 1, totalDelta: 1, rows: [{ orderId: 1, date: malicious, customer: malicious, coupon: malicious, ledgerSubtotal: 10, ledgerDiscount: 0, ledgerTax: 1, ledgerTotal: 11, invoiceDiscount: 0, invoiceTax: 1, invoiceTotal: 11, delta: 0, matched: true }] }),
    '/api/orders?status=all&search=&from=&to=': JSON.stringify(syntheticDb.orders)
  };
  function XMLHttpRequest() { this.headers = {}; }
  XMLHttpRequest.prototype.open = function (method, url) { this.method = method; this.url = url; };
  XMLHttpRequest.prototype.setRequestHeader = function (key, value) { this.headers[key] = value; };
  XMLHttpRequest.prototype.send = function () {
    if (this.method === 'POST' && this.url === '/api/orders') {
      this.status = 400;
      this.responseText = JSON.stringify({ error: malicious });
    } else {
      this.status = 200;
      this.responseText = xhrResponses[this.url] || JSON.stringify({ totals: {}, couponStatus: {} });
    }
    this.onload();
  };

  var context = { document: document, window: {}, XMLHttpRequest: XMLHttpRequest, console: console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8'), context, { filename: 'public/js/app.js' });
  element('tab-orders').onclick();
  element('tab-audit').onclick();
  context.window.stepQty(1, 1);
  element('place').onclick();

  var rendered = Object.keys(elements).map(function (key) { return elements[key].innerHTML; }).join('\n');
  assert.equal(rendered.indexOf(malicious), -1, 'raw stored markup must not appear in rendered output');
  assert.ok(rendered.indexOf('&lt;img') !== -1, 'actual rendered output should contain escaped markup');
  assert.equal(element('msg').innerHTML, '', 'API error strings must not enter innerHTML');
  assert.equal(element('msg').textContent, malicious, 'API error should be rendered as text');
});

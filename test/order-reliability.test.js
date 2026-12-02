'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var http = require('node:http');
var store = require('../lib/store');

var credentials = 'Basic ' + Buffer.from('demo:synthetic-password').toString('base64');
var envKeys = ['SHOPLEDGER_DEMO_USER', 'SHOPLEDGER_DEMO_PASSWORD', 'SHOPLEDGER_ADMIN_KEY', 'SHOPLEDGER_PUBLIC_ORIGIN'];

function fixture() {
  return {
    products: [{ id: 1, sku: 'TEST-1', name: 'Synthetic Product', hsn: '1006', price: 10, stock: 5, reserved: 2 }],
    orders: [],
    customers: [{ id: 7, name: 'Synthetic Customer', openingBalance: 0, totalBilled: 0, totalSettled: 0, creditLimit: 1000 }],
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

async function withApplication(db, callback) {
  var priorEnv = {};
  envKeys.forEach(function (key) { priorEnv[key] = process.env[key]; });
  process.env.SHOPLEDGER_DEMO_USER = 'demo';
  process.env.SHOPLEDGER_DEMO_PASSWORD = 'synthetic-password';
  process.env.SHOPLEDGER_ADMIN_KEY = 'synthetic-admin-key';
  process.env.SHOPLEDGER_PUBLIC_ORIGIN = 'http://shopledger.test';
  clearApplicationModules();

  var originalRead = store.read;
  var originalWrite = store.write;
  var writes = 0;
  store.read = function () { return db; };
  store.write = function (value) {
    assert.equal(value, db, 'the route should persist the in-memory fixture');
    writes++;
  };

  var app = require('../server');
  var server = app.listen(0, '127.0.0.1');
  try {
    await new Promise(function (resolve) { server.once('listening', resolve); });
    await callback(server.address().port, function () { return writes; });
  } finally {
    await new Promise(function (resolve) { server.close(resolve); });
    store.read = originalRead;
    store.write = originalWrite;
    envKeys.forEach(function (key) {
      if (priorEnv[key] == null) delete process.env[key];
      else process.env[key] = priorEnv[key];
    });
    clearApplicationModules();
  }
}

function postOrder(port, items, extra) {
  var body = Object.assign({ items: items, paymentMode: 'cash' }, extra || {});
  return new Promise(function (resolve, reject) {
    var req = http.request({
      hostname: '127.0.0.1',
      port: port,
      path: '/api/orders',
      method: 'POST',
      headers: {
        Authorization: credentials,
        Origin: 'http://shopledger.test',
        'Content-Type': 'application/json'
      }
    }, function (res) {
      var chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { parsed = { error: text }; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

function snapshot(db) {
  return JSON.parse(JSON.stringify(db));
}

test('duplicate product quantities are aggregated before stock validation', async function () {
  var db = fixture();
  var before = snapshot(db);
  await withApplication(db, async function (port, writeCount) {
    var result = await postOrder(port, [{ id: 1, qty: 2 }, { id: 1, qty: 2 }], {
      paymentMode: 'khata', customerId: 7
    });

    assert.equal(result.status, 409);
    assert.match(result.body.error, /out of stock/i);
    assert.deepEqual(db, before, 'a rejected order must not change inventory, orders, or ledger data');
    assert.equal(writeCount(), 0);
  });
});

test('valid duplicate product lines deduct their combined quantity', async function () {
  var db = fixture();
  await withApplication(db, async function (port, writeCount) {
    var result = await postOrder(port, [{ id: 1, qty: 1 }, { id: 1, qty: 2 }]);

    assert.equal(result.status, 201);
    assert.deepEqual(result.body.items.map(function (item) { return item.qty; }), [1, 2]);
    assert.equal(db.products[0].stock, 2, 'five physical minus two reserved minus three sold');
    assert.equal(db.orders.length, 1);
    assert.equal(db.orders[0].items.reduce(function (sum, item) { return sum + item.qty; }, 0), 3);
    assert.equal(db.customers[0].totalBilled, 0);
    assert.equal(writeCount(), 1);
  });
});

test('invalid order quantities return 400 without changing inventory, orders, or ledger', async function () {
  var invalidItems = [
    { label: 'zero', item: { id: 1, qty: 0 } },
    { label: 'negative', item: { id: 1, qty: -1 } },
    { label: 'fractional', item: { id: 1, qty: 1.5 } },
    { label: 'missing', item: { id: 1 } },
    { label: 'numeric string', item: { id: 1, qty: '2' } },
    { label: 'malformed string', item: { id: 1, qty: '2x' } },
    { label: 'null', item: { id: 1, qty: null } }
  ];

  for (var i = 0; i < invalidItems.length; i++) {
    var db = fixture();
    var before = snapshot(db);
    await withApplication(db, async function (port, writeCount) {
      var result = await postOrder(port, [invalidItems[i].item], {
        paymentMode: 'khata', customerId: 7
      });

      assert.equal(result.status, 400, invalidItems[i].label);
      assert.match(result.body.error, /quantity.*positive integer/i, invalidItems[i].label);
      assert.deepEqual(db, before, invalidItems[i].label + ' must not change inventory, orders, or ledger');
      assert.equal(writeCount(), 0, invalidItems[i].label + ' must not persist');
    });
  }
});

test('valid positive integer quantities still allow a last-unit sale', async function () {
  var db = fixture();
  db.products[0].stock = 3;
  db.products[0].reserved = 2;

  await withApplication(db, async function (port, writeCount) {
    var result = await postOrder(port, [{ id: 1, qty: 1 }]);

    assert.equal(result.status, 201);
    assert.equal(db.products[0].stock, 2);
    assert.equal(writeCount(), 1);
  });
});

test('concurrent last-unit order requests create one order without overselling', async function () {
  var db = fixture();
  db.products[0].stock = 3;
  db.products[0].reserved = 2;

  await withApplication(db, async function (port, writeCount) {
    var results = await Promise.all([
      postOrder(port, [{ id: 1, qty: 1 }]),
      postOrder(port, [{ id: 1, qty: 1 }])
    ]);

    assert.deepEqual(results.map(function (result) { return result.status; }).sort(), [201, 409]);
    assert.equal(db.products[0].stock, 2);
    assert.equal(db.orders.length, 1);
    assert.equal(new Set(db.orders.map(function (order) { return order.id; })).size, 1);
    assert.equal(writeCount(), 1);
  });
});

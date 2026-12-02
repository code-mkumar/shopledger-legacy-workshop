'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var inventory = require('../lib/inventory');
var orders = require('../lib/orders');

test('selling exactly the last sellable unit of DRY-001 succeeds', function () {
  var products = [{ id: 6, sku: 'DRY-001', name: 'A2 Gir Cow Ghee 500ml', stock: 1, reserved: 0 }];

  assert.deepEqual(inventory.check(products, [{ id: 6, qty: 1 }]), { ok: true });
});

test('selling exactly the last sellable unit of SPC-001 succeeds with reserved stock', function () {
  var products = [{ id: 11, sku: 'SPC-001', name: 'Byadgi Kashmiri Chilli Powder 500g', stock: 4, reserved: 3 }];

  assert.deepEqual(inventory.check(products, [{ id: 11, qty: 1 }]), { ok: true });
});

test('selling more than available stock remains rejected', function () {
  var products = [{ id: 21, name: 'Fixture Product', stock: 5, reserved: 2 }];

  assert.deepEqual(inventory.check(products, [{ id: 21, qty: 4 }]), {
    ok: false,
    msg: 'Fixture Product is out of stock (3 sellable available)'
  });
});

function pendingOrderDb() {
  return {
    products: [
      { id: 6, stock: 8, reserved: 0 },
      { id: 4, stock: 10, reserved: 1 }
    ],
    orders: [{
      id: 1007,
      customerId: null,
      paymentMode: 'cash',
      status: 'pending',
      items: [{ id: 6, qty: 2 }, { id: 4, qty: 2 }],
      total: 1407
    }]
  };
}

test('cancelling Pending Order #1007 restores deducted stock and changes status to cancelled', function () {
  var db = pendingOrderDb();

  var result = orders.cancel(db, 1007, 'Characterization fixture');

  assert.equal(result.ok, true);
  assert.equal(result.order.status, 'cancelled');
  assert.deepEqual(db.products.map(function (product) { return product.stock; }), [10, 12]);
});

test('cancelling an already cancelled order does not restore stock twice', function () {
  var db = pendingOrderDb();
  orders.cancel(db, 1007, 'First cancellation');
  var stockAfterFirstCancellation = db.products.map(function (product) { return product.stock; });

  var result = orders.cancel(db, 1007, 'Second cancellation');

  assert.equal(result.ok, false);
  assert.deepEqual(db.products.map(function (product) { return product.stock; }), stockAfterFirstCancellation);
});

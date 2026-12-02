'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var inventory = require('../lib/inventory');
var orders = require('../lib/orders');

test('selling the last sellable unit of DRY-001 is accepted', function () {
  var products = [{ id: 6, sku: 'DRY-001', name: 'A2 Gir Cow Ghee 500ml', stock: 1, reserved: 0 }];

  assert.deepEqual(inventory.check(products, [{ id: 6, qty: 1 }]), { ok: true });
});

test('selling the last sellable unit of SPC-001 is accepted', function () {
  var products = [{ id: 11, sku: 'SPC-001', name: 'Byadgi Kashmiri Chilli Powder 500g', stock: 4, reserved: 3 }];

  assert.deepEqual(inventory.check(products, [{ id: 11, qty: 1 }]), { ok: true });
});

test('selling a quantity below the sellable stock limit is accepted', function () {
  var products = [{ id: 21, name: 'Fixture Product', stock: 5, reserved: 2 }];

  assert.deepEqual(inventory.check(products, [{ id: 21, qty: 2 }]), { ok: true });
});

test('selling quantities exceeding sellable stock is rejected', function () {
  var products = [{ id: 21, name: 'Fixture Product', stock: 5, reserved: 2 }];

  assert.deepEqual(inventory.check(products, [{ id: 21, qty: 4 }]), {
    ok: false,
    msg: 'Fixture Product is out of stock (3 sellable available)'
  });
});

test('cancelling Pending Order #1007 changes status and restores stock', function () {
  var db = {
    products: [
      { id: 6, stock: 8, reserved: 0 },
      { id: 4, stock: 10, reserved: 1 }
    ],
    orders: [{
      id: 1007,
      date: '04/03/2022',
      customer: 'Suresh Deshmukh',
      customerId: 4,
      paymentMode: 'khata',
      status: 'pending',
      items: [{ id: 6, qty: 2 }, { id: 4, qty: 2 }],
      total: 1407
    }],
    customers: [{ id: 4, openingBalance: 1200, totalBilled: 1407, totalSettled: 1000 }]
  };

  var result = orders.cancel(db, 1007, 'Characterization fixture');

  assert.equal(result.ok, true);
  assert.equal(result.order.status, 'cancelled');
  assert.deepEqual(db.products, [
    { id: 6, stock: 10, reserved: 0 },
    { id: 4, stock: 12, reserved: 1 }
  ]);
});

test('sellable stock is physical stock minus reserved quantities, floored at zero', function () {
  assert.equal(inventory.getSellableStock({ stock: 8, reserved: 3 }), 5);
  assert.equal(inventory.getSellableStock({ stock: 2, reserved: 5 }), 0);
});

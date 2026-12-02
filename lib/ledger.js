var dates = require('./dates');
var MAX_SUPPORTED_AMOUNT = 1000000000000;
var MAX_SUPPORTED_CENTS = 100000000000000;

function toCents(value) {
  if (value == null || value === '') return 0;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  var text = String(value).trim();
  var parts = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!parts) return null;

  // Compare decimal text to the cap before converting, so a large input
  // cannot lose cents during Number parsing or multiplication.
  var wholeText = parts[2].replace(/^0+(?=\d)/, '');
  var maximumWholeText = '1000000000000';
  if (wholeText.length > maximumWholeText.length ||
      (wholeText.length === maximumWholeText.length && wholeText > maximumWholeText)) return null;
  var whole = Number(wholeText);
  var fractionText = (parts[3] || '').padEnd(2, '0');
  var cents = whole * 100 + Number(fractionText || 0);
  if (whole === MAX_SUPPORTED_AMOUNT && Number(fractionText || 0) > 0) return null;
  if (!Number.isSafeInteger(cents) || cents > MAX_SUPPORTED_CENTS) return null;
  return parts[1] === '-' ? -cents : cents;
}

function storedCents(value) {
  if (typeof value === 'string' && value.trim() === '') return null;
  return toCents(value);
}

function money(cents) {
  return cents / 100;
}

function customerCents(c) {
  var opening = storedCents(c.openingBalance);
  var billed = storedCents(c.totalBilled);
  var settled = storedCents(c.totalSettled);
  if (opening == null || billed == null || settled == null) return null;
  var balance = opening + billed - settled;
  if (!Number.isSafeInteger(balance) || Math.abs(balance) > MAX_SUPPORTED_CENTS) return null;
  return { opening: opening, billed: billed, settled: settled, balance: balance };
}

function isSupportedCents(value) {
  return Number.isSafeInteger(value) && Math.abs(value) <= MAX_SUPPORTED_CENTS;
}

function customerDataIntegrityError() {
  var error = new Error('Customer financial data is invalid');
  error.code = 'CUSTOMER_DATA_INTEGRITY';
  return error;
}

function findCustomer(db, id) {
  if (!id || !db.customers) return null;
  for (var i = 0; i < db.customers.length; i++) {
    if (db.customers[i].id == id) return db.customers[i];
  }
  return null;
}

exports.findCustomer = findCustomer;

exports.listCustomers = function (db) {
  return (db.customers || []).map(function (c) {
    var values = customerCents(c);
    var limit = storedCents(c.creditLimit);
    if (!values || limit == null) {
      throw customerDataIntegrityError();
    }
    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      type: c.type || 'Retail',
      gstin: c.gstin || '',
      creditLimit: money(limit == null || limit === 0 ? 500000 : limit),
      openingBalance: money(values.opening),
      totalBilled: money(values.billed),
      totalSettled: money(values.settled),
      balance: money(values.balance)
    };
  });
};

// Called when an order is placed with paymentMode === 'khata'
exports.chargeOrderToKhata = function (db, customerId, orderTotal) {
  var c = findCustomer(db, customerId);
  if (!c) return { ok: false, error: 'Customer account not found for Khata billing' };

  var values = customerCents(c);
  var orderCents = toCents(orderTotal);
  var limitCents = toCents(c.creditLimit);
  if (!values || orderCents == null || orderCents < 0 || limitCents == null) {
    return { ok: false, error: 'Customer balance or order total is invalid' };
  }

  var projected = values.balance + orderCents;
  var newBilled = values.billed + orderCents;
  var newBalance = values.opening + newBilled - values.settled;
  if (!isSupportedCents(projected) || !isSupportedCents(newBilled) || !isSupportedCents(newBalance)) {
    return { ok: false, error: 'Khata amount exceeds the maximum supported amount ₹1,000,000,000,000.00' };
  }
  if (limitCents && projected > limitCents) {
    return {
      ok: false,
      error: 'Khata credit limit exceeded for ' + c.name + ' (Limit: ₹' + money(limitCents) + ', Projected: ₹' + money(projected).toFixed(2) + ')'
    };
  }

  c.totalBilled = money(newBilled);
  c.balance = money(newBalance);
  return { ok: true, customer: c };
};

exports.reverseOrderDebit = function (db, customerId, orderTotal) {
  var c = findCustomer(db, customerId);
  if (!c) return;
  var values = customerCents(c);
  var orderCents = toCents(orderTotal);
  if (!values || orderCents == null) return;
  var billed = Math.max(0, values.billed - orderCents);
  var balance = values.opening + billed - values.settled;
  if (!isSupportedCents(billed) || !isSupportedCents(balance)) return;
  c.totalBilled = money(billed);
  c.balance = money(balance);
};

// Records a customer payment settling their outstanding Khata balance.
exports.recordSettlement = function (db, customerId, amount, mode, note) {
  var c = findCustomer(db, customerId);
  if (!c) return { ok: false, error: 'Customer not found' };

  var amountCents = toCents(amount);
  if (amountCents == null || amountCents <= 0) {
    return { ok: false, error: 'Settlement amount must be positive, have at most two decimal places, and not exceed ₹1,000,000,000,000.00' };
  }

  var values = customerCents(c);
  if (!values || values.balance < 0) {
    return { ok: false, error: 'Customer outstanding balance is invalid or exceeds the supported amount limit' };
  }
  if (amountCents > values.balance) {
    return { ok: false, error: 'Settlement amount exceeds the customer outstanding balance' };
  }
  var newSettled = values.settled + amountCents;
  var newBalance = values.balance - amountCents;
  if (!isSupportedCents(newSettled) || !isSupportedCents(newBalance)) {
    return { ok: false, error: 'Settlement arithmetic exceeds the maximum supported amount ₹1,000,000,000,000.00' };
  }
  if (!Number.isSafeInteger(db.nextSettlementId) || db.nextSettlementId < 0) {
    return { ok: false, error: 'Settlement history is unavailable' };
  }
  if (db.settlements != null && !Array.isArray(db.settlements)) {
    return { ok: false, error: 'Settlement history is unavailable' };
  }

  var entry = {
    id: db.nextSettlementId,
    customerId: c.id,
    customerName: c.name,
    date: dates.today(),
    amount: money(amountCents),
    mode: mode || 'upi',
    note: note || 'Khata settlement'
  };

  c.totalSettled = money(newSettled);
  c.balance = money(newBalance);
  db.nextSettlementId++;
  if (!db.settlements) db.settlements = [];
  db.settlements.unshift(entry);

  return { ok: true, settlement: entry, customer: c };
};

var express = require('express');
var bodyParser = require('body-parser');
var path = require('path');
var URL = require('url').URL;

var config = require('./config');
var security = require('./lib/security');
var store = require('./lib/store');
var orders = require('./lib/orders');
var invoice = require('./lib/invoice');

var productRoutes = require('./routes/products');
var orderRoutes = require('./routes/orders');
var customerRoutes = require('./routes/customers');
var reportRoutes = require('./routes/reports');

var app = express();

function normalizeHttpOrigin(value) {
  if (typeof value !== 'string' || !value || value !== value.trim() || value === 'null') return null;
  try {
    var parsed = new URL(value);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
        !parsed.hostname || parsed.username || parsed.password ||
        parsed.pathname !== '/' || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.origin;
  } catch (e) {
    return null;
  }
}

// Protect every route, invoice, and static application asset. Basic auth is
// suitable for this single-operator demo and is sent over Render HTTPS.
app.use(function (req, res, next) {
  if (!config.demoUser || !config.demoPassword) {
    return res.status(503).send('ShopLedger demo authentication is not configured');
  }

  var header = req.headers.authorization || '';
  var match = /^Basic\s+([^\s]+)$/i.exec(header);
  var suppliedUser = '';
  var suppliedPassword = '';
  if (match) {
    try {
      var decoded = Buffer.from(match[1], 'base64').toString('utf8');
      var separator = decoded.indexOf(':');
      if (separator !== -1) {
        suppliedUser = decoded.slice(0, separator);
        suppliedPassword = decoded.slice(separator + 1);
      }
    } catch (e) {
      // Invalid credentials are handled by the same unauthorized response.
    }
  }

  var validUser = security.timingSafeEqual(suppliedUser, config.demoUser);
  var validPassword = security.timingSafeEqual(suppliedPassword, config.demoPassword);
  if (!(match && validUser && validPassword)) {
    res.set('WWW-Authenticate', 'Basic realm="ShopLedger Demo", charset="UTF-8"');
    return res.status(401).send('Authentication required');
  }
  next();
});

// Validate browser-supplied Origin on every unsafe method. The expected public
// origin comes from deployment configuration, never from Host or proxy headers.
app.use(function (req, res, next) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].indexOf(req.method) === -1) return next();

  var expectedOrigin = normalizeHttpOrigin(config.publicOrigin);
  if (!expectedOrigin) {
    return res.status(503).send('ShopLedger public origin is not configured');
  }

  var requestOrigin = normalizeHttpOrigin(req.get('Origin'));
  if (!requestOrigin || requestOrigin !== expectedOrigin) {
    return res.status(403).send('Request origin rejected');
  }
  next();
});

app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', productRoutes);
app.use('/api', orderRoutes);
app.use('/api', customerRoutes);
app.use('/api', reportRoutes);

// Added Nov 2021 (Neha): Printable HTML invoice view for the accountant
app.get('/orders/:id/invoice', function (req, res) {
  var db = store.read();
  var o = orders.get(db, req.params.id);
  if (!o) return res.status(404).send('Order not found');
  res.send(invoice.render(o));
});

// app.get('/api/orders/:id/pdf', function (req, res) { ... });  // never finished

if (require.main === module) {
  app.listen(config.port, function () {
    console.log('ShopLedger listening on http://localhost:' + config.port);
  });
}

module.exports = app;

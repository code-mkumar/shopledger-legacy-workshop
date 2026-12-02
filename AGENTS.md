# ShopLedger

## Stack

- Node.js application using Express 4 and body-parser.
- Browser UI is plain HTML, CSS, and JavaScript in `public/`.
- Application data is stored in `data/db.json` through `lib/store.js`.
- Tests use Node.js built-in `node:test` and live in `test/`.

## Module map

- `server.js`: creates the Express app, serves `public/`, mounts API routers, and serves printable invoice pages.
- `config.js`: port, shop details, GST settings, inventory defaults, and coupon definitions.
- `routes/products.js`: product and coupon endpoints.
- `routes/orders.js`: order creation, lookup, listing, and cancellation.
- `routes/customers.js`: customer listing and Khata settlement endpoints.
- `routes/reports.js`: dashboard, GST reconciliation, pricing preview, and admin export endpoints.
- `lib/store.js`: reads and writes `data/db.json`.
- `lib/orders.js`, `lib/inventory.js`: order records and stock operations.
- `lib/pricing.js`, `lib/tax.js`, `lib/coupons.js`: totals, GST, and coupon calculations.
- `lib/ledger.js`: customer balances, Khata charges, and settlements.
- `lib/reports.js`, `lib/invoice.js`: report calculations and printable invoice generation.
- `lib/dates.js`: date formatting and normalization.
- `public/index.html`, `public/css/style.css`, `public/js/app.js`: browser interface.

## Commands

- `npm start`: runs `node server.js` and starts the app on the configured port (default `3000`).
- `node --test`: runs the built-in test files.
- `npm test`: currently prints “Error: no test specified” and exits with status 1; the package script is not connected to the test suite.

## Change rules

- Write characterization tests before changing behaviour.
- Change only the module the ticket is about.
- Tests must never read or write `data/db.json`.
- Add no dependencies.

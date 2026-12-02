# Inventory correctness and reliability

## Order quantity behavior

Previously, order creation parsed quantities with `parseInt` and replaced zero or negative values with one. Fractional and malformed strings could also be silently truncated or accepted. Stock checks examined each product line independently, so duplicate lines could each pass while their combined quantity exceeded sellable stock.

Order creation now accepts only positive integer JSON numbers. Invalid, missing, fractional, string, zero, and negative quantities return HTTP 400 before inventory, orders, or customer ledger data are changed. Inventory checks total all requested lines for the same product before comparing the request with physical stock minus reserved stock. Duplicate lines remain valid when their combined quantity is available, and stock is deducted by the exact combined quantity. A valid sale of the last sellable unit remains supported, and order cancellation continues to restore the quantities recorded on the order.

## Concurrent requests and storage limits

Order route handlers read and write the JSON store synchronously. In one Node.js process, a handler completes its read, stock check, mutation, and write before another handler runs; regression coverage verifies that two simultaneous last-unit requests result in one sale and one stock conflict.

The JSON file is not a cross-process transaction or lock. If multiple Node.js processes or service instances access the same writable JSON file concurrently, they can still race and overwrite one another's updates. Run this JSON-backed application as a single process against its store. A multi-process deployment needs transactional storage or a separately designed cross-process locking mechanism.

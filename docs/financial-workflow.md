# Financial workflow notes

New orders save the applied HSN, GST percentage, gross line amount, apportioned
discount, taxable amount, tax, and net line amount on each item. Invoice and GST
reconciliation calculations use that saved breakdown and the order's saved
header totals, so later tax or coupon configuration changes do not rewrite new
transactions.

Older orders do not contain this line-level snapshot. Their saved subtotal,
discount, tax, and total remain authoritative. Invoice line details can only be
estimated from the order's item data and the current HSN configuration; they
cannot reliably reconstruct the historical per-line tax or discount allocation.
Their invoice labels reconstructed line discounts, GST rates, and tax amounts
as estimates and displays this notice: “Historical line-level tax and discount
details are estimates. Original per-line financial data was not stored.”

Settlement values are parsed from decimal text before numeric conversion,
normalized to cents, and accepted only when positive, representable to two
decimal places, within the current outstanding balance, and no greater than
₹1,000,000,000,000.00. This cap keeps every supported amount and intermediate
cent total within the exact integer range and ensures cent increments remain
distinct in the current JSON number model. Amounts or intermediate customer
balances beyond the cap are rejected before mutation. Advance payments and
credit balances are not supported.

Customer listing also validates stored monetary fields and computed balances.
Malformed, over-cap, or overflowing customer data fails the listing request
with a generic HTTP 500 response instead of appearing as a zero balance; the
listing request does not modify persisted data.

The JSON store still writes the complete database synchronously to one file.
This change validates financial state before mutating it and uses a synthetic
write-failure test to confirm the fixture's persisted copy remains unchanged
when the write throws. It does not make file replacement atomic or coordinate
multiple application processes; a partial filesystem write or concurrent
multi-process update still requires a transactional storage solution.

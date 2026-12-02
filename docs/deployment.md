# Render demo security configuration

Set these environment variables in the ShopLedger service's Render dashboard under **Environment**. Use unique, high-entropy values and do not commit or share the secret values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `SHOPLEDGER_DEMO_USER` | Yes | Username for the app-wide HTTP Basic authentication prompt. |
| `SHOPLEDGER_DEMO_PASSWORD` | Yes | Password for app pages, API routes, and invoice pages. |
| `SHOPLEDGER_ADMIN_KEY` | Yes for export | Secret required in the `X-Admin-Key` request header for `/api/admin/export`. |
| `SHOPLEDGER_PUBLIC_ORIGIN` | Yes | The app's public origin, including scheme and optional non-default port (for example, `https://shopledger.example`). Used to validate `Origin` on POST, PUT, PATCH, and DELETE requests. |

The app returns `503` when either demo credential is missing. The export route returns `503` if its admin key is missing and `403` if the request does not supply the matching `X-Admin-Key`. Query-string credentials are not accepted.

Set `SHOPLEDGER_PUBLIC_ORIGIN` to the exact public HTTPS origin assigned to the Render service, with no path. Unsafe requests return `503` if it is missing or invalid, and return `403` if their `Origin` is missing, invalid, `null`, or does not match. This setting is independent of the request Host and forwarded headers, so it remains stable behind Render's reverse proxy.

Use the service through Render's HTTPS URL. HTTP Basic credentials are reusable browser credentials, so anyone who receives the demo username and password can use every authenticated operator action, including order creation, cancellation, and Khata settlements. The admin key provides a separate check for database export.

To rotate a credential, update the matching Render environment variable and redeploy or restart the service. Do not include the values in tickets, screenshots, URLs, or source control.

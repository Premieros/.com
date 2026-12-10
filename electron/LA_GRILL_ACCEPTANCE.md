# La Grill Windows POS pilot

Keep one cashier on the existing PremierOS tenant; the Windows shell does not create a new account, checkout, database, or print service. The packaged shell is pinned to Premier Cloudflare. The POS already accepts scanner input when a USB/HID scanner types a code and sends Enter. Confirm whether the QR encodes a product identifier or opens a delivery/order flow before adding any new routing. Never treat a scanned URL as trusted navigation.

## Release gates

- Select the installed cashier thermal printer explicitly. No fallback to the default printer. Confirm the current driver, paper width, Arabic shaping, full-width totals and paper cut on the real device.
- Run a disposable, mixed market and café sale: only café/prep items route to kitchen, one payment, one inventory deduction and one cashier receipt on the selected printer. No browser print dialog, and no separate print agent on the cashier PC.
- Exercise a print failure and a lost printer acknowledgment. An already-paid invoice remains paid; show a clear failure or uncertain status, never enqueue or settle it again automatically. A manual authorized reprint is separate. Do not run these fixtures on production sales.
- Scan a leading-zero barcode, a known item QR payload, an unknown code and a code immediately after settlement. Confirm no double add, no loss of focus, and no interception in password or free-text fields.
- Existing app has a native Electron print bridge, but the receipt web flow still uses browser popups in some paths and can select cloud routing. Resolve that end to end before calling the executable client-ready. A Linux syntax check or a Windows build artifact does not validate hardware.

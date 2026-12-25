# Local and independently simulated central posting parity (CI only)

This harness is **not** shipped or a production migration. It is exercised on two independently seeded, disposable PostgreSQL 16 databases created on the same CI runner with the same canonical Premier migrations. Both names and loopback connection addresses are checked before posting. Never connect it to a real branch or hosted service; the actor context uses the CI-only Supabase stub.

- Native Premier normal/split RPC, actor permissions and branch scope, local sale and outbox committed together.
- The simulated central executor receives the original stable operation key and payload, checks the current actor and expected invoice, and uses the same native idempotent RPC. It commits before the local acknowledgment; a lost central response leaves the outbox pending and is retried with the same key.
- Actual local/central invoice, payment, stock, cash/bank and journal results are compared. A competing central sale that would change invoice numbering is a reconciliation blocker and is rolled back; no silent renumber/replay.
- The replay accepts only this lab's same-UTC-day, orderless, shiftless transactions with synthetic tender records. Real cutover authority, reservation and mapping of IDs/numbers, business-day/shift closures, dependent orders, signed grants, real device login and protected local runtime remain separate mandatory gates. No real payment processing, real printing or synchronization to production.

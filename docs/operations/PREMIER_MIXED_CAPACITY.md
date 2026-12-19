# PremierOS mixed capacity diagnostic

This is a local PostgreSQL 17 experiment, not a production load test or an SLA. It creates synthetic data from the canonical migrations and uses the CI auth stub and subscription fixture. It does not use a production database URL, the financial-costing candidate, Cloudflare, the hosted PostgREST connection pool, actual payments or a printer.

## Reproduce

With repository dependencies installed and PostgreSQL 17 binaries on `PATH`, run in Bash (not as root):

```sh
set -o pipefail
scripts/performance/run-mixed-capacity.sh | tee mixed-capacity.log
PREMIER_CAPACITY_REVERSE=1 scripts/performance/run-mixed-capacity.sh | tee mixed-capacity-repeat.log
```

The runner rejects arguments and creates a disposable loopback-only cluster on port 56478. It removes the cluster when done. No database connection setting is changed outside that cluster. The benchmark is opt-in and ordinary integration runs skip it.

Each configuration issues 1,000 logical operations in four drained bursts (30, 120, 300, 550), using the existing sale, kitchen and day-close RPCs under the synthetic authenticated role. Each branch fixture is an independent synthetic organization and concentrates demand on one SKU and one warehouse. Checkouts use split tender; a subset of checkout and kitchen operations replay the same request. Checks compare persisted sales, kitchen events, print jobs, stock and closed-day snapshots. A print job is not a printed receipt.

The runner reports three separate timings: time before the pool if pacing is enabled, time waiting for a pool connection, and time holding that connection through commit. It also reports end-to-end time measured per operation, not by adding percentiles. The sampled wait-event share describes sampled **active backend observations**, not the percentage of requests that were blocked. The pacing mode serializes admission of synthetic hot-SKU checkouts **only in the test harness**; it never changes or bypasses production locks.

## Results, 2026-12-19

Five configurations passed in each of two runs, with the configuration order reversed for the second run. Each run completed 5,000 logical operations with no application failures or duplicate sale/print events. The second run did not overlap a separate benchmark. All timings below are seconds, shown as **first run / reverse-order repeat** for the 550-operation burst. These are not production latencies.

| Branches | Pool | Checkout pacing | Checkout p95 | Kitchen p95 | Closed report p95 | Total burst |
| ---: | ---: | :--- | ---: | ---: | ---: | ---: |
| 1 | 12 | No | 14.81 / 11.23 | 15.53 / 11.60 | 14.86 / 11.12 | 15.90 / 12.00 |
| 1 | 24 | No | 12.25 / 12.29 | 12.93 / 12.40 | 11.89 / 11.60 | 13.26 / 13.05 |
| 4 | 12 | No | 5.42 / 4.18 | 5.48 / 4.19 | 5.35 / 4.03 | 5.87 / 4.50 |
| 4 | 24 | No | 7.01 / 5.57 | 7.12 / 5.71 | 6.67 / 5.26 | 7.38 / 6.18 |
| 1 | 12 | Yes | 9.58 / 8.75 | 3.74 / 3.29 | 3.43 / 3.09 | 9.96 / 9.03 |

In the repeat, 81% of active backend observations in the busiest one-branch baseline were waiting on a PostgreSQL lock. Closed-report p95 connection wait was 11.12 s, while time inside a connection was 8 ms. Pacing moved most checkout wait before acquisition instead of filling the pool with blocked writes: repeat checkout p95 pre-pool wait was 8.72 s, and in-connection p95 was 51 ms.

The measured bottleneck is contention in a hot branch/workload, not simply too few connections. Inspect staging lock chains with representative branch/SKU mixes before tuning any pool. Do not remove the canonical inventory, idempotency or station-routing guards. The pacing experiment is not a production scheduler: before considering admission control, test multiple client instances, bounded waits, cancellation, idempotency, branch fairness and replay on an authenticated staging path. No runtime behavior, migrations, provider settings or billing were changed.

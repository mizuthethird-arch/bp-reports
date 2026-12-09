# bp-reports

Reports of Bar Praza. Reads order and payment events from RabbitMQ and keeps one row per order in ClickHouse (`analytics.order_facts`). Serves `GET /api/v1/reports/today` (permission `reports.view`).

## How it works

1. The consumer listens on the queue `reports.events`, bound to `order.*`, `payment.succeeded` and `payment.refunded`. The MySQL inbox makes each message count once.
2. Each event is merged into the order's state in MySQL (`order_states`, row locked in the inbox transaction). The status follows the newest event time, so late or repeated events change nothing.
3. The merged row is written whole to `analytics.order_facts`, a `ReplacingMergeTree(version)` ordered by `(venue_id, order_id)`. Reads use `FINAL`.
4. The business day is the Madrid date, and the night until 02:00 belongs to the day before, as in bp-ordering.

`GET /reports/today` reports the counts by status, the revenue (cancelled orders left out, also when cancelled after collection), the app sales, the average ticket, and `app_vs_whatsapp`, which stays `pending` until the WhatsApp count was entered on each of the last 7 days (`analytics.channel_tallies`).

Bar and table tickets publish no `order.created`: they count from their first status event, and their revenue from `order.collected`.

## Run

| Command                   | Does                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm migrate up`         | MySQL migrations in `migrations/`                                                  |
| `pnpm migrate:clickhouse` | ClickHouse migrations in `clickhouse/` (`migrate:clickhouse:dev` runs from source) |
| `pnpm test`               | Tests on real MySQL, RabbitMQ and ClickHouse containers                            |

Settings: the common ones of `@barpraza/service-kit`, plus `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `JWKS_URL`, `JWT_ISSUER` and `VALKEY_URL`. See `.env.example`.

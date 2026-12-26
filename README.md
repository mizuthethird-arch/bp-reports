# bp-reports

Reports of Bar Praza. Reads order and payment events from RabbitMQ and keeps one row per order in ClickHouse (`analytics.order_facts`). Serves `GET /api/v1/reports/today` (permission `reports.view`).

## How it works

1. The consumer listens on the queue `reports.events`, bound to `order.*`, `ticket.settled`, `payment.succeeded` and `payment.refunded`. The MySQL inbox makes each message count once.
2. Each event is merged into the order's state in MySQL (`order_states`, row locked in the inbox transaction). The status follows the newest event time, so late or repeated events change nothing.
3. The merged row is written whole to `analytics.order_facts`, a `ReplacingMergeTree(version)` ordered by `(venue_id, order_id)`. Reads use `FINAL`.
4. The business day is the Madrid date, and the night until 02:00 belongs to the day before, as in bp-ordering.

`GET /reports/today` reports the counts by status, the revenue (cancelled orders left out, also when cancelled after collection), the app sales, the average ticket, and `app_vs_whatsapp`, which stays `pending` until the WhatsApp count was entered on each of the last 7 days (`analytics.channel_tallies`).

Bar, table and phone bills publish no `order.created`: they count from their first event, and total, channel, number, business day and dishes come with `ticket.settled` when the bill is paid. A `ticket.settled` whose business day is no real day is refused and ends in `reports.events.dlq`.

## What the browsers send

- `POST /api/v1/analytics/events` counts a step of the public web: page, menu, product, cart, checkout and order. It keeps the step, the page, the language and the time in `analytics.app_events` for 13 months. No cookie, address or id of the person is read or kept, so it needs no consent.
- `POST /api/v1/analytics/errors` writes an error of the public web or the panel to the log, without emails or query strings.

Both also count in the metrics `bp_app_events_total` and `bp_app_errors_total`, and are limited per address with `ANALYTICS_EVENTS_PER_IP_PER_MINUTE` (120) and `ANALYTICS_ERRORS_PER_IP_PER_MINUTE` (20).

## Run

| Command                   | Does                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm migrate up`         | MySQL migrations in `migrations/`                                                  |
| `pnpm migrate:clickhouse` | ClickHouse migrations in `clickhouse/` (`migrate:clickhouse:dev` runs from source) |
| `pnpm test`               | Tests on real MySQL, RabbitMQ and ClickHouse containers                            |

Settings: the common ones of `@barpraza/service-kit`, plus `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `JWKS_URL`, `JWT_ISSUER` and `VALKEY_URL`. See `.env.example`.

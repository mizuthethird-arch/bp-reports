# Rebuild the reports read model

Use it after a ClickHouse schema change, a lost ClickHouse volume, or a new consumer that needs old orders.

## Run

From bp-platform: `make reports-rebuild`. It runs `pnpm rebuild:dev` in a one-off reports container.

## What it does

1. Creates empty copies `analytics.order_facts_rebuild` and `analytics.order_lines_rebuild`.
2. Reads every order with its lines from bp-ordering (`GET /internal/orders/history`, service token with `orders.history`), 500 at a time, and writes them into the copies. Payments come from the state the consumer merged in MySQL (`order_states`), since ordering does not hold them.
3. Swaps the copies with the live tables (`EXCHANGE TABLES`), so the reports never show a half-filled table.
4. Writes again every order whose row in `order_states` changed while the rebuild ran, and copies the lines of those the consumer changed from the old tables, then drops the copies.

Table, bar and phone orders are never announced by an event, so reports does not know their total, channel and number. The rebuild takes these from ordering and stores them in `order_states` once the bill is closed. An open bill is shown with its total of the moment, but not stored: after it is paid it shows 0 until the next rebuild. The orders filled this way count as "caught up" in the last line, so the first rebuild after new ones shows a high number there.

The consumer keeps running the whole time; its inbox keeps each event applied once.

## If it fails

If ordering cannot be read, the copies are dropped and the live tables are untouched. Fix the cause and run it again. It is safe to run more than once: the tables replace rows by version.

## Limits

- Payments are not read from bp-payments yet (no history route there); they come from the merged state only.
- Demo orders are left out, as in the live reports.

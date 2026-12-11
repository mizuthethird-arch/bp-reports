CREATE VIEW IF NOT EXISTS analytics.hourly_load AS
SELECT venue_id, business_date, toHour(placed_at, 'Europe/Madrid') AS hour,
       count() AS orders, countIf(ready_at > pickup_at) AS late
  FROM analytics.order_facts FINAL
 WHERE status != 'cancelled' AND placed_at IS NOT NULL
 GROUP BY venue_id, business_date, hour;

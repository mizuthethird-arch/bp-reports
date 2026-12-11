CREATE VIEW IF NOT EXISTS analytics.item_sales_daily AS
SELECT l.venue_id AS venue_id, l.business_date AS business_date, l.variant_id AS variant_id,
       any(l.name) AS name, sum(l.qty) AS qty
  FROM analytics.order_lines AS l FINAL
 INNER JOIN (SELECT order_id, status FROM analytics.order_facts FINAL) AS f ON f.order_id = l.order_id
 WHERE f.status != 'cancelled'
 GROUP BY venue_id, business_date, variant_id;

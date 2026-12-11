CREATE TABLE IF NOT EXISTS analytics.order_lines (
  venue_id      String,
  order_id      String,
  business_date Date,
  variant_id    String,
  name          String,
  qty           UInt32,
  version       DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(version)
ORDER BY (venue_id, order_id, variant_id);

CREATE DATABASE IF NOT EXISTS analytics;

CREATE TABLE IF NOT EXISTS analytics.order_facts (
  venue_id      String,
  order_id      String,
  business_date Date,
  channel       LowCardinality(String),
  status        LowCardinality(String),
  total_cents   Int64,
  paid_cents    Int64,
  version       DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(version)
ORDER BY (venue_id, order_id);

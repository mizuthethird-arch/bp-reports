CREATE TABLE IF NOT EXISTS analytics.app_events (
  venue_id String,
  name     LowCardinality(String),
  page     String,
  lang     LowCardinality(String),
  at       DateTime64(3, 'UTC')
)
ENGINE = MergeTree
ORDER BY (venue_id, name, at)
TTL toDateTime(at) + INTERVAL 13 MONTH;

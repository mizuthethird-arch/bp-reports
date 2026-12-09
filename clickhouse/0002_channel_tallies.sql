CREATE TABLE IF NOT EXISTS analytics.channel_tallies (
  venue_id      String,
  business_date Date,
  channel       LowCardinality(String),
  count         UInt32,
  version       DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(version)
ORDER BY (venue_id, business_date, channel);

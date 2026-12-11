ALTER TABLE analytics.order_facts
  ADD COLUMN IF NOT EXISTS placed_at Nullable(DateTime64(3, 'UTC')),
  ADD COLUMN IF NOT EXISTS pickup_at Nullable(DateTime64(3, 'UTC')),
  ADD COLUMN IF NOT EXISTS ready_at  Nullable(DateTime64(3, 'UTC'));

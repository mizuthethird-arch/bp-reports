ALTER TABLE analytics.order_facts ADD COLUMN IF NOT EXISTS number UInt32 DEFAULT 0;

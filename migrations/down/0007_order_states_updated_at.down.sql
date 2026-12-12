ALTER TABLE order_states
  DROP KEY idx_order_states_updated,
  DROP COLUMN updated_at;

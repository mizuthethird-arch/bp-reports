CREATE TABLE order_states (
  order_id      VARCHAR(64)  NOT NULL,
  venue_id      VARCHAR(64)  NOT NULL,
  business_date DATE         NOT NULL,
  channel       VARCHAR(20)  NOT NULL,
  status        VARCHAR(20)  NOT NULL,
  total_cents   INT          NOT NULL,
  paid_cents    INT          NOT NULL,
  status_at     VARCHAR(30)  NOT NULL,
  version       VARCHAR(30)  NOT NULL,
  PRIMARY KEY (order_id)
);

CREATE TABLE payments (
  payment_id VARCHAR(64) NOT NULL,
  order_id   VARCHAR(64) NOT NULL,
  PRIMARY KEY (payment_id)
);

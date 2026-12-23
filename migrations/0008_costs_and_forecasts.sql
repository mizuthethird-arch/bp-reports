CREATE TABLE dish_costs (
  venue_id VARCHAR(64) NOT NULL,
  variant_id VARCHAR(64) NOT NULL,
  name VARCHAR(300) NOT NULL,
  price_cents INT NOT NULL,
  vat_rate_bp INT NOT NULL,
  cost_cents INT NULL,
  on_menu TINYINT(1) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (venue_id, variant_id)
);

CREATE TABLE forecasts (
  venue_id VARCHAR(64) NOT NULL,
  day DATE NOT NULL,
  weather JSON NULL,
  matches JSON NOT NULL,
  items JSON NOT NULL,
  generated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (venue_id, day)
);

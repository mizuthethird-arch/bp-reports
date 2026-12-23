export interface DishCost {
  variant_id: string;
  name: string;
  price_cents: number;
  vat_rate_bp: number;
  /** Null when the dish has no recipe or an ingredient has no price. */
  cost_cents: number | null;
}

/** The margin of a dish on its price without VAT. Without a cost there is no margin, not a margin of 100%. */
export function dishMargin(dish: DishCost, qty: number) {
  const net = Math.round((dish.price_cents * 10_000) / (10_000 + dish.vat_rate_bp));
  const margin = dish.cost_cents === null ? null : net - dish.cost_cents;
  return {
    variant_id: dish.variant_id,
    name: dish.name,
    price_cents: dish.price_cents,
    net_price_cents: net,
    cost_cents: dish.cost_cents,
    margin_cents: margin,
    margin_bp: margin === null || net === 0 ? null : Math.round((margin * 10_000) / net),
    qty,
    total_margin_cents: margin === null ? null : margin * qty,
  };
}

export type DishMargin = ReturnType<typeof dishMargin>;

/** The worst margin first and the dishes without a margin at the end. */
export function byWorstMargin(a: DishMargin, b: DishMargin): number {
  return (a.margin_bp ?? Infinity) - (b.margin_bp ?? Infinity) || a.name.localeCompare(b.name, 'es');
}

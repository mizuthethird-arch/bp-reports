import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { DishCost } from '../domain/margin.js';

export interface Forecast {
  day: string;
  weather: { rain_probability: number; temp_min_c: number; temp_max_c: number } | null;
  matches: string[];
  items: { variant_id: string; name: string; qty: number }[];
}

/** Saves the cost of a dish, unless a newer one is stored. */
export async function saveDishCost(
  tx: PoolConnection,
  venueId: string,
  dish: DishCost & { on_menu: boolean },
  at: Date,
): Promise<void> {
  await tx.query('DELETE FROM dish_costs WHERE venue_id = ? AND variant_id = ? AND updated_at <= ?', [
    venueId,
    dish.variant_id,
    at,
  ]);
  await tx.query(
    `INSERT IGNORE INTO dish_costs
       (venue_id, variant_id, name, price_cents, vat_rate_bp, cost_cents, on_menu, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [venueId, dish.variant_id, dish.name, dish.price_cents, dish.vat_rate_bp, dish.cost_cents, dish.on_menu, at],
  );
}

/** The costs of the dishes that are on the menu. */
export async function listDishCosts(pool: DbPool, venueId: string): Promise<DishCost[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT variant_id, name, price_cents, vat_rate_bp, cost_cents FROM dish_costs WHERE venue_id = ? AND on_menu = 1',
    [venueId],
  );
  return rows as DishCost[];
}

/** Saves the forecast of a day, unless a newer one is stored. */
export async function saveForecast(tx: PoolConnection, venueId: string, forecast: Forecast, at: Date): Promise<void> {
  await tx.query('DELETE FROM forecasts WHERE venue_id = ? AND day = ? AND generated_at <= ?', [
    venueId,
    forecast.day,
    at,
  ]);
  await tx.query(
    'INSERT IGNORE INTO forecasts (venue_id, day, weather, matches, items, generated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [
      venueId,
      forecast.day,
      forecast.weather && JSON.stringify(forecast.weather),
      JSON.stringify(forecast.matches),
      JSON.stringify(forecast.items),
      at,
    ],
  );
}

export async function findForecast(pool: DbPool, venueId: string, day: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT weather, matches, items, generated_at FROM forecasts WHERE venue_id = ? AND day = ?',
    [venueId, day],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    day,
    generated_at: (row['generated_at'] as Date).toISOString(),
    weather: row['weather'] as Forecast['weather'],
    matches: row['matches'] as Forecast['matches'],
    items: row['items'] as Forecast['items'],
  };
}

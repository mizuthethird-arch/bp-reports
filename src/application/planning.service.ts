import type { DbPool, EventEnvelope } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { businessDate, shiftDate } from '../domain/business-clock.js';
import { byWorstMargin, dishMargin } from '../domain/margin.js';
import type { Period } from '../domain/period.js';
import type { Analytics } from '../infrastructure/analytics.js';
import { findForecast, listDishCosts, saveDishCost, saveForecast } from '../infrastructure/planning.repository.js';

export interface PlanningDeps {
  pool: DbPool;
  analytics: Pick<Analytics, 'itemSales'>;
  now: () => Date;
}

/** Keeps the cost of a dish from procurement and the forecast of a day from intel. */
export async function recordPlanning(event: EventEnvelope, tx: PoolConnection): Promise<void> {
  const at = new Date(event.occurred_at);
  if (event.type === 'cost.snapshot_updated') await saveDishCost(tx, event.venue_id, event.data, at);
  if (event.type === 'forecast.updated') await saveForecast(tx, event.venue_id, event.data, at);
}

/** The margin of each dish, the prep list of a day and the units sold by day. */
export function createPlanning({ pool, analytics, now }: PlanningDeps) {
  return {
    itemSales: (venueId: string, period: Period) => analytics.itemSales(venueId, period.from, period.to),

    async margins(venueId: string, period: Period) {
      const sold = new Map<string, number>();
      for (const sale of await analytics.itemSales(venueId, period.from, period.to)) {
        sold.set(sale.variant_id, (sold.get(sale.variant_id) ?? 0) + sale.qty);
      }
      const dishes = await listDishCosts(pool, venueId);
      const items = dishes.map((dish) => dishMargin(dish, sold.get(dish.variant_id) ?? 0)).sort(byWorstMargin);
      return { ...period, items };
    },

    async forecast(venueId: string, wanted?: string) {
      const day = wanted ?? shiftDate(businessDate(now()), 1);
      const none = { day, generated_at: null, weather: null, matches: [], items: [] };
      return (await findForecast(pool, venueId, day)) ?? none;
    },
  };
}

export type Planning = ReturnType<typeof createPlanning>;

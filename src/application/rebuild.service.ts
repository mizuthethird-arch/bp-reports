import { withTransaction, type DbPool } from '@barpraza/service-kit';
import { historyFact, neverAnnounced } from '../domain/history-fact.js';
import type { OrderFact } from '../domain/order-fact.js';
import type { Analytics } from '../infrastructure/analytics.js';
import type { OrderingHistory } from '../infrastructure/ordering-history.js';
import {
  databaseNow,
  loadOrderState,
  ordersChangedSince,
  saveOrderState,
} from '../infrastructure/order-states.repository.js';

export interface RebuildDeps {
  history: OrderingHistory;
  analytics: Analytics;
  pool: DbPool;
}

export interface RebuildResult {
  orders: number;
  caughtUp: number;
}

/**
 * Refills analytics from ordering's history into copies of order_facts and order_lines, swaps them in, then
 * writes again every order whose state changed while the rebuild ran, by the consumer or because the rebuild filled it.
 * A filled state is stored, so that a later event does not empty the order again. Payments come from the merged state.
 * If reading ordering fails, the copies are dropped and the live tables stay as they were.
 */
export async function rebuildReadModel(deps: RebuildDeps): Promise<RebuildResult> {
  const startedAt = await databaseNow(deps.pool);
  await deps.analytics.createShadow();
  const filled = new Set<string>();
  let orders = 0;
  try {
    let after: string | null = null;
    do {
      const page = await deps.history.page(after);
      for (const entry of page.orders) {
        const fact = await withTransaction(deps.pool, async (tx) => {
          const state = await loadOrderState(tx, entry.order_id);
          const merged = historyFact(entry, state);
          // The total of an open bill can still change, so only a closed one is stored.
          if (state !== null && neverAnnounced(state) && entry.status !== 'open') {
            await saveOrderState(tx, merged);
            filled.add(entry.order_id);
          }
          return merged;
        });
        await deps.analytics.writeFact(fact, 'shadow');
        await deps.analytics.writeLines(fact, entry.items, 'shadow');
        orders += 1;
      }
      after = page.next_cursor;
    } while (after !== null);
  } catch (error) {
    await deps.analytics.dropShadow();
    throw error;
  }

  await deps.analytics.swapShadow();
  const changed = await ordersChangedSince(deps.pool, startedAt);
  for (const orderId of changed) {
    const state = await withTransaction(deps.pool, (tx) => loadOrderState(tx, orderId));
    await deps.analytics.writeFact(state as OrderFact);
  }
  // The lines of a filled order came fresh from ordering: its old ones may hold a voided dish.
  await deps.analytics.copyShadowLines(changed.filter((id) => !filled.has(id)));
  await deps.analytics.dropShadow();
  return { orders, caughtUp: changed.length };
}

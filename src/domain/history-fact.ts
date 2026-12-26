import type { HistoryEntry } from '../infrastructure/ordering-history.js';
import type { OrderFact } from './order-fact.js';

/** The digits of an order number such as "#44" or "B-12"; 0 when it has none. */
export function orderNumber(text: string): number {
  const digits = text.replace(/\D/g, '');
  return digits === '' ? 0 : Number(digits);
}

/** True when no event told reports how the order began: table, bar and phone orders are never announced. */
export function neverAnnounced(state: OrderFact): boolean {
  return state.placedAt === '';
}

/** The newer state with what only ordering knows: a total or ready time the events did tell stays. */
function filledState(entry: HistoryEntry, state: OrderFact): OrderFact {
  return {
    ...state,
    businessDate: entry.business_date,
    channel: entry.channel,
    totalCents: state.totalCents || entry.total_cents,
    placedAt: entry.placed_at,
    pickupAt: entry.pickup_at ?? '',
    readyAt: state.readyAt || (entry.ready_at ?? ''),
    number: orderNumber(entry.number),
  };
}

/**
 * The fact of one order as ordering has it now. When the consumer already merged a newer state, that state wins,
 * and ordering fills in what a never announced order lacks;
 * payments only reach reports by events, so they always come from the merged state.
 */
export function historyFact(entry: HistoryEntry, state: OrderFact | null): OrderFact {
  const lastTime = entry.ready_at !== null && entry.ready_at > entry.placed_at ? entry.ready_at : entry.placed_at;
  if (state !== null && state.version >= lastTime) return neverAnnounced(state) ? filledState(entry, state) : state;
  return {
    orderId: entry.order_id,
    venueId: entry.venue_id,
    businessDate: entry.business_date,
    channel: entry.channel,
    status: entry.status,
    totalCents: entry.total_cents,
    paidCents: state?.paidCents ?? 0,
    statusAt: lastTime,
    version: lastTime,
    placedAt: entry.placed_at,
    pickupAt: entry.pickup_at ?? '',
    readyAt: entry.ready_at ?? '',
    number: orderNumber(entry.number),
  };
}

import type { EventEnvelope } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { isDay } from '../domain/business-clock.js';
import { applyOrderEvent, type OrderFactEvent } from '../domain/order-fact.js';
import type { Analytics } from '../infrastructure/analytics.js';
import {
  loadOrderState,
  orderOfPayment,
  saveOrderState,
  savePayment,
} from '../infrastructure/order-states.repository.js';

export interface FactsService {
  record(event: EventEnvelope, tx: PoolConnection): Promise<void>;
}

export interface FactsDeps {
  analytics: Analytics;
}

/** Turns an event envelope into the change it makes to an order, or null when it changes none. */
async function toFactEvent(event: EventEnvelope, tx: PoolConnection): Promise<OrderFactEvent | null> {
  const base = { venueId: event.venue_id, occurredAt: event.occurred_at };
  switch (event.type) {
    case 'order.created':
      return {
        ...base,
        type: event.type,
        orderId: event.data.order_id,
        channel: event.data.channel,
        totalCents: event.data.total_cents,
        pickupAt: event.data.pickup_at,
        number: event.data.number,
      };
    case 'order.status_changed':
      return { ...base, type: event.type, orderId: event.data.order_id, to: event.data.to };
    case 'order.cancelled':
      return { ...base, type: event.type, orderId: event.data.order_id };
    case 'order.collected':
      return { ...base, type: event.type, orderId: event.data.order_id, totalCents: event.data.total_cents };
    case 'ticket.settled':
      // The contract takes any text as the day, and a wrong one would put the sale on a day nobody looks at.
      if (!isDay(event.data.business_date)) throw new Error('ticket.settled without a real business date');
      return {
        ...base,
        type: event.type,
        orderId: event.data.order_id,
        channel: event.data.channel,
        totalCents: event.data.total_cents,
        businessDate: event.data.business_date,
        placedAt: event.data.placed_at,
        number: event.data.number,
      };
    case 'payment.succeeded':
      await savePayment(tx, event.data.payment_id, event.data.order_id);
      return { ...base, type: event.type, orderId: event.data.order_id, amountCents: event.data.amount_cents };
    case 'payment.refunded': {
      const orderId = await orderOfPayment(tx, event.data.payment_id);
      if (!orderId) throw new Error('unknown payment');
      return { ...base, type: event.type, orderId, amountCents: event.data.amount_cents };
    }
    default:
      return null;
  }
}

/**
 * Keeps analytics.order_facts up to date: merges each event into the order state stored in MySQL,
 * inside the inbox transaction, and writes the whole merged row to ClickHouse.
 */
export function createFactsService(deps: FactsDeps): FactsService {
  return {
    async record(event, tx) {
      const change = await toFactEvent(event, tx);
      if (!change) return;
      const fact = applyOrderEvent(await loadOrderState(tx, change.orderId), change);
      await saveOrderState(tx, fact);
      await deps.analytics.writeFact(fact);
      if (event.type === 'order.created' || event.type === 'ticket.settled') {
        await deps.analytics.writeLines(fact, event.data.items ?? []);
      }
    },
  };
}

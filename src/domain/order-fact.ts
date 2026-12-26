import { businessDate } from './business-clock.js';

/** One order as the reports count it. Money in integer cents, times as ISO strings, '' when not known yet. */
export interface OrderFact {
  orderId: string;
  venueId: string;
  businessDate: string;
  channel: string;
  status: string;
  totalCents: number;
  paidCents: number;
  statusAt: string;
  version: string;
  placedAt: string;
  pickupAt: string;
  readyAt: string;
  /** The order number of its business day; 0 until order.created or ticket.settled arrives. */
  number: number;
}

interface EventBase {
  venueId: string;
  occurredAt: string;
  orderId: string;
}

/** The part of an order or payment event that changes an order fact. */
export type OrderFactEvent =
  | (EventBase & { type: 'order.created'; channel: string; totalCents: number; pickupAt: string; number: number })
  | (EventBase & { type: 'order.status_changed'; to: string })
  | (EventBase & { type: 'order.cancelled' })
  | (EventBase & { type: 'order.collected'; totalCents: number })
  | (EventBase & {
      type: 'ticket.settled';
      channel: string;
      totalCents: number;
      businessDate: string;
      placedAt: string;
      number: number;
    })
  | (EventBase & { type: 'payment.succeeded' | 'payment.refunded'; amountCents: number });

function emptyFact(event: OrderFactEvent): OrderFact {
  return {
    orderId: event.orderId,
    venueId: event.venueId,
    businessDate: businessDate(new Date(event.occurredAt)),
    channel: '',
    status: 'new',
    totalCents: 0,
    paidCents: 0,
    statusAt: '',
    version: event.occurredAt,
    placedAt: '',
    pickupAt: '',
    readyAt: '',
    number: 0,
  };
}

function withStatus(fact: OrderFact, status: string, at: string): OrderFact {
  if (at < fact.statusAt) return fact;
  return { ...fact, status, statusAt: at };
}

function withReadyAt(fact: OrderFact, at: string): OrderFact {
  if (fact.readyAt !== '' && fact.readyAt <= at) return fact;
  return { ...fact, readyAt: at };
}

function applyChange(fact: OrderFact, event: OrderFactEvent): OrderFact {
  switch (event.type) {
    case 'order.created': {
      const created = {
        ...fact,
        businessDate: businessDate(new Date(event.occurredAt)),
        channel: event.channel,
        totalCents: fact.totalCents || event.totalCents,
        placedAt: event.occurredAt,
        pickupAt: event.pickupAt,
        number: event.number,
      };
      return fact.statusAt === '' ? withStatus(created, 'new', event.occurredAt) : created;
    }
    case 'order.status_changed': {
      const moved = withStatus(fact, event.to, event.occurredAt);
      return event.to === 'ready' ? withReadyAt(moved, event.occurredAt) : moved;
    }
    case 'order.cancelled':
      return withStatus(fact, 'cancelled', event.occurredAt);
    case 'order.collected':
      return withStatus({ ...fact, totalCents: event.totalCents }, 'collected', event.occurredAt);
    case 'ticket.settled': {
      const { channel, totalCents, businessDate: day, placedAt, number } = event;
      return withStatus(
        { ...fact, channel, totalCents, businessDate: day, placedAt, number },
        'paid',
        event.occurredAt,
      );
    }
    case 'payment.succeeded':
      return { ...fact, paidCents: fact.paidCents + event.amountCents };
    case 'payment.refunded':
      return { ...fact, paidCents: fact.paidCents - event.amountCents };
  }
}

/**
 * Merges one event into the fact of its order. Events can arrive late or twice: the status follows the
 * newest event time, the ready time keeps the first one, and the version never moves back.
 */
export function applyOrderEvent(fact: OrderFact | null, event: OrderFactEvent): OrderFact {
  const next = applyChange(fact ?? emptyFact(event), event);
  const version = event.occurredAt > next.version ? event.occurredAt : next.version;
  return { ...next, version };
}

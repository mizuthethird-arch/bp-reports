import { randomUUID } from 'node:crypto';
import type { ClickHouseClient } from '@clickhouse/client';
import type { AppAnalyticsRoutesDeps } from '../src/http/app-analytics.js';
import { createClickhouse } from '../src/infrastructure/clickhouse.js';

/** The ClickHouse the global setup started. */
export function testClickhouse(): ClickHouseClient {
  return createClickhouse({
    url: String(process.env['BP_TEST_CLICKHOUSE_URL']),
    username: String(process.env['BP_TEST_CLICKHOUSE_USER']),
    password: String(process.env['BP_TEST_CLICKHOUSE_PASSWORD']),
  });
}

/** An event envelope from ordering or payments, as the contracts describe it. */
export function event(type: string, venueId: string, occurredAt: string, data: Record<string, unknown>) {
  const producer = type.startsWith('payment.') ? 'payments' : 'ordering';
  return { id: randomUUID(), type, occurred_at: occurredAt, producer, venue_id: venueId, data };
}

export function orderCreated(venueId: string, orderId: string, at: string, totalCents: number) {
  return event('order.created', venueId, at, {
    order_id: orderId,
    number: 1,
    channel: 'app',
    total_cents: totalCents,
    pickup_at: at,
    customer_email: null,
    customer_id: null,
    locale: 'es',
  });
}

export function statusChanged(venueId: string, orderId: string, at: string, from: string, to: string) {
  return event('order.status_changed', venueId, at, { order_id: orderId, from, to, actor_kind: 'staff' });
}

export function orderCollected(venueId: string, orderId: string, at: string, totalCents: number) {
  return event('order.collected', venueId, at, { order_id: orderId, customer_id: null, total_cents: totalCents });
}

export function orderCancelled(venueId: string, orderId: string, at: string) {
  return event('order.cancelled', venueId, at, { order_id: orderId, reason: null, cancelled_by: null });
}

export interface PlacedOrder {
  totalCents: number;
  number?: number;
  channel?: string;
  pickupAt?: string;
  items?: { variant_id: string; name: string; qty: number }[];
}

/** order.created with a channel, a pickup time and lines. */
export function orderPlaced(venueId: string, orderId: string, at: string, order: PlacedOrder) {
  return event('order.created', venueId, at, {
    order_id: orderId,
    number: order.number ?? 1,
    channel: order.channel ?? 'app',
    total_cents: order.totalCents,
    pickup_at: order.pickupAt ?? at,
    customer_email: null,
    customer_id: null,
    customer_name: null,
    customer_phone: null,
    items: order.items ?? [],
    locale: 'es',
  });
}

export interface SettledTicket {
  totalCents: number;
  businessDate: string;
  placedAt: string;
  number?: number;
  channel?: string;
  items?: { variant_id: string; name: string; qty: number }[];
}

/** ticket.settled: a paid bill of the bar, a table or the phone. */
export function ticketSettled(venueId: string, orderId: string, at: string, ticket: SettledTicket) {
  return event('ticket.settled', venueId, at, {
    order_id: orderId,
    number: ticket.number ?? 1,
    channel: ticket.channel ?? 'table',
    business_date: ticket.businessDate,
    total_cents: ticket.totalCents,
    placed_at: ticket.placedAt,
    items: ticket.items ?? [],
  });
}

/** What buildApp needs for the routes of the browsers, for the tests of the other routes. */
export const noBrowsers: Pick<AppAnalyticsRoutesDeps, 'appEvents' | 'analyticsLimits'> = {
  appEvents: { writeAppEvent: () => Promise.resolve() },
  analyticsLimits: { events: (_req, _res, next) => next(), errors: (_req, _res, next) => next() },
};

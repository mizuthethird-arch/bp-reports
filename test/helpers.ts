import { randomUUID } from 'node:crypto';
import type { ClickHouseClient } from '@clickhouse/client';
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

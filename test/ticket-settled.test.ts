import { randomUUID } from 'node:crypto';
import { withTransaction, type EventEnvelope } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFactsService, type FactsService } from '../src/application/facts.service.js';
import { createAnalytics, type Analytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import { event, statusChanged, testClickhouse, ticketSettled } from './helpers.js';

/** Placed on the evening of the 9th, paid the next morning: the bill belongs to the 9th. */
const DAY = '2026-12-09';
const PLACED = '2026-12-09T20:15:00.000Z';
const PAID = '2026-12-10T09:00:00.000Z';
const SETTLED = '2026-12-10T09:00:01.000Z';
const REFUNDED = '2026-12-10T09:30:00.000Z';
const ITEMS = [
  { variant_id: 'v-pulpo', name: 'Pulpo á feira', qty: 3 },
  { variant_id: 'v-tortilla', name: 'Tortilla', qty: 1 },
];
const DISHES = [
  { variantId: 'v-pulpo', name: 'Pulpo á feira', qty: 3 },
  { variantId: 'v-tortilla', name: 'Tortilla', qty: 1 },
];
const ROW = { number: 12, businessDate: DAY, placedAt: PLACED, channel: 'table', status: 'paid', totalCents: 1850 };

let mysql: MysqlHandle;
let db: TestDatabase;
let clickhouse: ClickHouseClient;
let analytics: Analytics;
let facts: FactsService;
let venueId: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  clickhouse = testClickhouse();
  await runClickhouseMigrations(clickhouse, 'clickhouse');
  analytics = createAnalytics(clickhouse);
  facts = createFactsService({ analytics });
});
afterAll(async () => {
  await clickhouse.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(() => {
  venueId = randomUUID();
});

async function record(...events: unknown[]): Promise<void> {
  for (const item of events) {
    await withTransaction(db.pool, (tx) => facts.record(item as EventEnvelope, tx));
  }
}

/** The three events of one paid bill, and the refund of a part of it. */
function bill(orderId: string) {
  const paymentId = randomUUID();
  const ticket = { totalCents: 1850, number: 12, businessDate: DAY, placedAt: PLACED, items: ITEMS };
  const payment = { payment_id: paymentId, order_id: orderId, method: 'cash', amount_cents: 1850 };
  const refund = { refund_id: randomUUID(), payment_id: paymentId, amount_cents: 350 };
  return {
    settled: ticketSettled(venueId, orderId, SETTLED, ticket),
    status: statusChanged(venueId, orderId, PAID, 'open', 'paid'),
    payment: event('payment.succeeded', venueId, PAID, payment),
    refund: event('payment.refunded', venueId, REFUNDED, refund),
  };
}

const orders = () => analytics.ordersForExport(venueId, '2026-12-01', '2026-12-31');
const dishes = () => analytics.topProducts(venueId, DAY, DAY, 5);

describe('ticket.settled', () => {
  it.each([
    ['settled', 'status', 'payment'],
    ['settled', 'payment', 'status'],
    ['status', 'settled', 'payment'],
    ['status', 'payment', 'settled'],
    ['payment', 'settled', 'status'],
    ['payment', 'status', 'settled'],
  ] as const)('gives the same row on the day of the bill in the order %s, %s, %s', async (...order) => {
    const orderId = randomUUID();
    const events = bill(orderId);
    await record(...order.map((name) => events[name]));
    expect(await orders()).toEqual([ROW]);
    expect(await analytics.paidCents(venueId, orderId)).toBe(1850);
  });

  it('counts its lines in the top dishes of its day when the payment came first', async () => {
    const { payment, settled } = bill(randomUUID());
    await record(payment, settled);
    expect(await dishes()).toEqual(DISHES);
  });

  it('keeps total and channel when a refund lowers the paid sum', async () => {
    const orderId = randomUUID();
    const { settled, status, payment, refund } = bill(orderId);
    await record(settled, status, payment, refund);
    expect(await analytics.paidCents(venueId, orderId)).toBe(1500);
    expect(await orders()).toEqual([ROW]);
  });

  it('takes a bill of 0 euros and a bill without lines', async () => {
    const day = { businessDate: DAY, placedAt: PLACED };
    await record(
      ticketSettled(venueId, randomUUID(), SETTLED, { ...day, number: 1, totalCents: 0, items: ITEMS }),
      ticketSettled(venueId, randomUUID(), SETTLED, { ...day, number: 2, totalCents: 500, items: [] }),
    );
    expect(await orders()).toMatchObject([
      { number: 1, totalCents: 0 },
      { number: 2, totalCents: 500 },
    ]);
    expect(await dishes()).toEqual(DISHES);
  });
});

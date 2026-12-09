import { randomUUID } from 'node:crypto';
import { withTransaction, type EventEnvelope } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFactsService, type FactsService } from '../src/application/facts.service.js';
import { createTodayReport } from '../src/application/today-report.service.js';
import { createAnalytics, type Analytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import { event, orderCancelled, orderCollected, orderCreated, statusChanged, testClickhouse } from './helpers.js';

const NOON = '2026-12-09T12:00:00.000Z';
const TODAY = '2026-12-09';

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

function report(now = NOON) {
  return createTodayReport({ analytics, now: () => new Date(now) }).today(venueId);
}

function placed(totalCents: number, ...moves: string[]): unknown[] {
  const id = randomUUID();
  const events: unknown[] = [orderCreated(venueId, id, NOON, totalCents)];
  let from = 'new';
  moves.forEach((to, index) => {
    const at = `2026-12-09T12:0${String(index + 1)}:00.000Z`;
    if (to === 'cancelled') events.push(orderCancelled(venueId, id, at));
    if (to === 'collected') events.push(orderCollected(venueId, id, at, totalCents));
    events.push(statusChanged(venueId, id, at, from, to));
    from = to;
  });
  return events;
}

describe('GET /reports/today numbers', () => {
  it('reports zeros and no average for a day with no orders', async () => {
    expect(await report()).toEqual({
      business_date: TODAY,
      orders: { total: 0, new: 0, in_progress: 0, ready: 0, collected: 0, cancelled: 0 },
      revenue_cents: 0,
      app_sales_cents: 0,
      average_ticket_cents: null,
      app_vs_whatsapp: { status: 'pending', days_counted: 0, days_required: 7, app_pct: null },
    });
  });

  it('counts each status and sums the billed orders', async () => {
    await record(
      ...placed(1000),
      ...placed(2000, 'preparing'),
      ...placed(3000, 'preparing', 'ready'),
      ...placed(4000, 'preparing', 'ready', 'collected'),
      ...placed(5000, 'cancelled'),
    );
    const body = await report();
    expect(body.orders).toEqual({ total: 5, new: 1, in_progress: 1, ready: 1, collected: 1, cancelled: 1 });
    expect(body.revenue_cents).toBe(10000);
    expect(body.app_sales_cents).toBe(10000);
    expect(body.average_ticket_cents).toBe(2500);
  });

  it('counts only the app channel for app sales', async () => {
    const ticket = randomUUID();
    await record(
      ...placed(1000),
      statusChanged(venueId, ticket, NOON, 'new', 'preparing'),
      orderCollected(venueId, ticket, '2026-12-09T12:20:00.000Z', 500),
      statusChanged(venueId, ticket, '2026-12-09T12:20:00.000Z', 'preparing', 'collected'),
    );
    const body = await report();
    expect(body.app_sales_cents).toBe(1000);
    expect(body.revenue_cents).toBe(1500);
    expect(body.orders.total).toBe(2);
  });

  it('rounds the average ticket', async () => {
    await record(...placed(1000), ...placed(1001), ...placed(1001));
    expect((await report()).average_ticket_cents).toBe(1001);
  });

  it('leaves other days and other venues out', async () => {
    const yesterday = randomUUID();
    await record(orderCreated(venueId, yesterday, '2026-12-08T12:00:00.000Z', 700));
    await record(orderCreated(randomUUID(), randomUUID(), NOON, 900));
    const body = await report();
    expect(body.orders.total).toBe(0);
    expect(body.revenue_cents).toBe(0);
  });

  it('counts a 01:30 order in the business day before', async () => {
    await record(orderCreated(venueId, randomUUID(), '2026-12-10T00:30:00.000Z', 800));
    expect((await report()).orders.total).toBe(1);
    expect((await report('2026-12-10T12:00:00.000Z')).orders.total).toBe(0);
  });

  it('gives the same totals when the same events are replayed', async () => {
    const events = [...placed(1200, 'preparing', 'ready', 'collected'), ...placed(800, 'preparing')];
    await record(...events);
    const first = await report();
    await record(...events);
    expect(await report()).toEqual(first);
    expect(first.revenue_cents).toBe(2000);
  });

  it('takes revenue away from an order cancelled after collection', async () => {
    const id = randomUUID();
    await record(
      orderCreated(venueId, id, NOON, 1500),
      orderCollected(venueId, id, '2026-12-09T12:10:00.000Z', 1500),
      statusChanged(venueId, id, '2026-12-09T12:10:00.000Z', 'ready', 'collected'),
    );
    expect((await report()).revenue_cents).toBe(1500);
    await record(orderCancelled(venueId, id, '2026-12-09T12:20:00.000Z'));
    const body = await report();
    expect(body.revenue_cents).toBe(0);
    expect(body.orders).toMatchObject({ total: 1, collected: 0, cancelled: 1 });
  });

  it('keeps payments of an order and takes refunds away', async () => {
    const id = randomUUID();
    const paymentId = randomUUID();
    await record(
      orderCreated(venueId, id, NOON, 1500),
      event('payment.succeeded', venueId, '2026-12-09T12:05:00.000Z', {
        payment_id: paymentId,
        order_id: id,
        method: 'cash',
        amount_cents: 1500,
      }),
      event('payment.refunded', venueId, '2026-12-09T12:06:00.000Z', {
        refund_id: randomUUID(),
        payment_id: paymentId,
        amount_cents: 500,
      }),
    );
    expect(await analytics.paidCents(venueId, id)).toBe(1000);
    expect(await analytics.paidCents(venueId, randomUUID())).toBe(0);
  });

  it('refuses a refund of a payment it never saw', async () => {
    const refund = event('payment.refunded', venueId, NOON, {
      refund_id: randomUUID(),
      payment_id: randomUUID(),
      amount_cents: 500,
    });
    await expect(record(refund)).rejects.toThrow('unknown payment');
  });

  it('ignores events that do not change an order', async () => {
    await record(
      event('order.items_sent', venueId, NOON, { order_id: randomUUID(), item_ids: [], station: 'kitchen' }),
    );
    expect((await report()).orders.total).toBe(0);
  });

  it('reports App vs WhatsApp once 7 days of tallies exist', async () => {
    for (let day = 3; day <= 8; day += 1) {
      await analytics.writeTally(venueId, `2026-12-0${String(day)}`, 'whatsapp', 4);
    }
    expect((await report()).app_vs_whatsapp).toEqual({
      status: 'pending',
      days_counted: 6,
      days_required: 7,
      app_pct: null,
    });
    await analytics.writeTally(venueId, TODAY, 'whatsapp', 5);
    await record(...placed(1000), ...placed(1000), ...placed(500, 'cancelled'));
    await record(orderCreated(venueId, randomUUID(), '2026-12-01T12:00:00.000Z', 1000));
    expect((await report()).app_vs_whatsapp).toEqual({
      status: 'ready',
      days_counted: 7,
      days_required: 7,
      app_pct: 7,
    });
  });

  it('counts a tally entered twice for a day once, with its last count', async () => {
    for (let day = 3; day <= 9; day += 1) {
      await analytics.writeTally(venueId, `2026-12-0${String(day)}`, 'whatsapp', 1);
    }
    await analytics.writeTally(venueId, TODAY, 'whatsapp', 3);
    await record(...placed(1000));
    expect((await report()).app_vs_whatsapp).toEqual({
      status: 'ready',
      days_counted: 7,
      days_required: 7,
      app_pct: 11,
    });
  });

  it('reports 0% when there are tallies but no app orders', async () => {
    for (let day = 3; day <= 9; day += 1) {
      await analytics.writeTally(venueId, `2026-12-0${String(day)}`, 'whatsapp', 1);
    }
    expect((await report()).app_vs_whatsapp.app_pct).toBe(0);
  });
});

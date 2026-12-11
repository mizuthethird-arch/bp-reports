import { randomUUID } from 'node:crypto';
import { withTransaction, type EventEnvelope } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFactsService, type FactsService } from '../src/application/facts.service.js';
import { createPeriodReports, type PeriodReports } from '../src/application/period-reports.service.js';
import { createAnalytics, type Analytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import { orderCancelled, orderPlaced, statusChanged, testClickhouse, type PlacedOrder } from './helpers.js';

const WEEK = { from: '2026-12-07', to: '2026-12-13' };

let mysql: MysqlHandle;
let db: TestDatabase;
let clickhouse: ClickHouseClient;
let analytics: Analytics;
let facts: FactsService;
let reports: PeriodReports;
let venueId: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  clickhouse = testClickhouse();
  await runClickhouseMigrations(clickhouse, 'clickhouse');
  analytics = createAnalytics(clickhouse);
  facts = createFactsService({ analytics });
  reports = createPeriodReports({ analytics });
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

/** Places an order at `at` and moves it through `moves`, one minute apart, starting at `movesAt`. */
function placed(at: string, order: PlacedOrder, moves: string[] = [], movesAt = at): unknown[] {
  const id = randomUUID();
  const events: unknown[] = [orderPlaced(venueId, id, at, order)];
  let from = 'new';
  moves.forEach((to, index) => {
    const when = new Date(new Date(movesAt).getTime() + (index + 1) * 60_000).toISOString();
    if (to === 'cancelled') events.push(orderCancelled(venueId, id, when));
    events.push(statusChanged(venueId, id, when, from, to));
    from = to;
  });
  return events;
}

const pulpo = (qty: number) => ({ variant_id: 'v-pulpo', name: 'Pulpo á feira', qty });
const tortilla = (qty: number) => ({ variant_id: 'v-tortilla', name: 'Tortilla', qty });

describe('period summary', () => {
  it('reports zeros, no average and no on-time share for an empty period', async () => {
    expect(await reports.summary(venueId, WEEK)).toEqual({
      ...WEEK,
      orders: 0,
      cancelled: 0,
      revenue_cents: 0,
      average_ticket_cents: null,
      on_time_pct: null,
    });
  });

  it('counts the orders of the period and sums the billed ones', async () => {
    await record(
      ...placed('2026-12-07T12:00:00.000Z', { totalCents: 1000 }),
      ...placed('2026-12-13T20:00:00.000Z', { totalCents: 2001 }),
      ...placed('2026-12-10T12:00:00.000Z', { totalCents: 5000 }, ['cancelled']),
      ...placed('2026-12-06T12:00:00.000Z', { totalCents: 9000 }),
      ...placed('2026-12-14T12:00:00.000Z', { totalCents: 9000 }),
    );
    expect(await reports.summary(venueId, WEEK)).toMatchObject({
      orders: 3,
      cancelled: 1,
      revenue_cents: 3001,
      average_ticket_cents: 1501,
    });
  });

  it('counts a 01:30 Monday order in Sunday, outside the week', async () => {
    await record(...placed('2026-12-07T00:30:00.000Z', { totalCents: 1000 }));
    expect((await reports.summary(venueId, WEEK)).orders).toBe(0);
    expect((await reports.summary(venueId, { from: '2026-12-06', to: '2026-12-06' })).orders).toBe(1);
  });

  it('shares on time the orders ready by their pickup time, among those that were ready', async () => {
    const at = '2026-12-09T12:00:00.000Z';
    const pickupAt = '2026-12-09T12:30:00.000Z';
    await record(
      ...placed(at, { totalCents: 1000, pickupAt }, ['preparing', 'ready'], '2026-12-09T12:10:00.000Z'),
      ...placed(at, { totalCents: 1000, pickupAt }, ['preparing', 'ready'], '2026-12-09T12:28:00.000Z'),
      ...placed(at, { totalCents: 1000, pickupAt }, ['preparing', 'ready'], '2026-12-09T12:40:00.000Z'),
      ...placed(at, { totalCents: 1000, pickupAt }, ['preparing']),
    );
    expect((await reports.summary(venueId, WEEK)).on_time_pct).toBe(67);
  });

  it('leaves other venues out', async () => {
    const other = venueId;
    await record(...placed('2026-12-09T12:00:00.000Z', { totalCents: 1000 }));
    venueId = randomUUID();
    expect((await reports.summary(venueId, WEEK)).orders).toBe(0);
    expect((await reports.summary(other, WEEK)).orders).toBe(1);
  });
});

describe('orders by day', () => {
  it('lists every day of the period, empty days at zero, app apart from bar and table, with the WhatsApp count of each day', async () => {
    await record(
      ...placed('2026-12-08T12:00:00.000Z', { totalCents: 1000 }),
      ...placed('2026-12-08T13:00:00.000Z', { totalCents: 1000, channel: 'bar' }),
      ...placed('2026-12-08T14:00:00.000Z', { totalCents: 1000, channel: 'table' }),
      ...placed('2026-12-08T15:00:00.000Z', { totalCents: 1000 }, ['cancelled']),
      ...placed('2026-12-10T12:00:00.000Z', { totalCents: 1000 }),
    );
    await reports.saveTally(venueId, '2026-12-08', 5);
    await reports.saveTally(venueId, '2026-12-09', 0);
    await reports.saveTally(venueId, '2026-12-01', 9);
    expect(await reports.ordersByDay(venueId, { from: '2026-12-07', to: '2026-12-10' })).toEqual({
      from: '2026-12-07',
      to: '2026-12-10',
      days: [
        { business_date: '2026-12-07', app: 0, bar_and_table: 0, total: 0, whatsapp: null },
        { business_date: '2026-12-08', app: 1, bar_and_table: 2, total: 3, whatsapp: 5 },
        { business_date: '2026-12-09', app: 0, bar_and_table: 0, total: 0, whatsapp: 0 },
        { business_date: '2026-12-10', app: 1, bar_and_table: 0, total: 1, whatsapp: null },
      ],
    });
  });
});

describe('top products', () => {
  it('ranks variants by units, leaving cancelled orders and other periods out', async () => {
    await record(
      ...placed('2026-12-09T12:00:00.000Z', { totalCents: 1000, items: [pulpo(1), tortilla(2)] }),
      ...placed('2026-12-09T13:00:00.000Z', { totalCents: 1000, items: [tortilla(1)] }),
      ...placed('2026-12-09T14:00:00.000Z', { totalCents: 1000, items: [pulpo(9)] }, ['cancelled']),
      ...placed('2026-12-01T14:00:00.000Z', { totalCents: 1000, items: [pulpo(9)] }),
    );
    expect(await reports.topProducts(venueId, WEEK)).toEqual({
      ...WEEK,
      products: [
        { variant_id: 'v-tortilla', name: 'Tortilla', qty: 3 },
        { variant_id: 'v-pulpo', name: 'Pulpo á feira', qty: 1 },
      ],
    });
  });

  it('adds up a variant listed twice in one order', async () => {
    await record(...placed('2026-12-09T12:00:00.000Z', { totalCents: 1000, items: [pulpo(1), tortilla(1), pulpo(2)] }));
    expect((await reports.topProducts(venueId, WEEK)).products[0]).toEqual({
      variant_id: 'v-pulpo',
      name: 'Pulpo á feira',
      qty: 3,
    });
  });
  it('keeps at most 10 variants', async () => {
    const items = Array.from({ length: 12 }, (_, index) => ({
      variant_id: `v-${String(index)}`,
      name: 'Ración',
      qty: 1,
    }));
    await record(...placed('2026-12-09T12:00:00.000Z', { totalCents: 1000, items }));
    expect((await reports.topProducts(venueId, WEEK)).products).toHaveLength(10);
  });

  it('counts the lines of an order once when its events are replayed', async () => {
    const events = placed('2026-12-09T12:00:00.000Z', { totalCents: 1000, items: [pulpo(2)] });
    await record(...events);
    await record(...events);
    expect((await reports.topProducts(venueId, WEEK)).products).toEqual([
      { variant_id: 'v-pulpo', name: 'Pulpo á feira', qty: 2 },
    ]);
  });
});

describe('peak hours', () => {
  it('gives 24 Madrid hours with orders and late orders', async () => {
    const pickupAt = '2026-12-09T20:30:00.000Z';
    await record(
      ...placed('2026-12-09T20:05:00.000Z', { totalCents: 1000, pickupAt }, ['ready'], '2026-12-09T20:40:00.000Z'),
      ...placed('2026-12-09T20:10:00.000Z', { totalCents: 1000, pickupAt }, ['ready'], '2026-12-09T20:20:00.000Z'),
      ...placed('2026-12-09T20:15:00.000Z', { totalCents: 1000 }, ['cancelled']),
      ...placed('2026-12-10T00:30:00.000Z', { totalCents: 1000 }),
    );
    const { hours } = await reports.peakHours(venueId, WEEK);
    expect(hours).toHaveLength(24);
    expect(hours[21]).toEqual({ hour: 21, orders: 2, late: 1 });
    expect(hours[1]).toEqual({ hour: 1, orders: 1, late: 0 });
    expect(hours[12]).toEqual({ hour: 12, orders: 0, late: 0 });
  });
});

describe('WhatsApp tally', () => {
  it('stores the count of a day and replaces it when entered again', async () => {
    expect(await reports.saveTally(venueId, '2026-12-09', 4)).toEqual({
      business_date: '2026-12-09',
      channel: 'whatsapp',
      count: 4,
    });
    await reports.saveTally(venueId, '2026-12-09', 6);
    const split = await analytics.channelSplit(venueId, '2026-12-09', '2026-12-09');
    expect(split).toMatchObject({ daysWithTallies: 1, whatsappOrders: 6 });
  });
});

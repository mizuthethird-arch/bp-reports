import { randomUUID } from 'node:crypto';
import { withTransaction, type EventEnvelope } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFactsService, type FactsService } from '../src/application/facts.service.js';
import { createPeriodReports } from '../src/application/period-reports.service.js';
import { rebuildReadModel } from '../src/application/rebuild.service.js';
import { createAnalytics, type Analytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import type { HistoryEntry, OrderingHistory } from '../src/infrastructure/ordering-history.js';
import { event, orderPlaced, statusChanged, testClickhouse } from './helpers.js';

const WEEK = { from: '2026-12-07', to: '2026-12-13' };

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
  venueId = randomUUID();
});
afterAll(async () => {
  await clickhouse.close();
  await db.drop();
  await mysql.stop();
});

async function record(...events: unknown[]): Promise<void> {
  for (const item of events) {
    await withTransaction(db.pool, (tx) => facts.record(item as EventEnvelope, tx));
  }
}

function entry(id: string, number: string, at: string, status: string): HistoryEntry {
  return {
    order_id: id,
    venue_id: venueId,
    number,
    business_date: at.slice(0, 10),
    channel: 'app',
    status,
    total_cents: 1000,
    placed_at: at,
    pickup_at: null,
    ready_at: null,
    items: [{ variant_id: 'v-1', name: 'Tortilla', qty: 2 }],
  };
}

/** A history of two pages that runs `during` while the rebuild reads it. */
function history(pages: HistoryEntry[][], during: () => Promise<void>): OrderingHistory {
  return {
    async page(after) {
      const index = after === null ? 0 : Number(after);
      if (index === 1) await during();
      const next = index + 1 < pages.length ? String(index + 1) : null;
      return { orders: pages[index] ?? [], next_cursor: next };
    },
  };
}

const paid = (venue: string, order: string, payment: string, at: string, cents: number) =>
  event('payment.succeeded', venue, at, { payment_id: payment, order_id: order, amount_cents: cents });

/** One rebuild with ordering holding just this order. */
const rebuildWith = (order: HistoryEntry) =>
  rebuildReadModel({ history: history([[order]], () => Promise.resolve()), analytics, pool: db.pool });

const summary = () => createPeriodReports({ analytics }).summary(venueId, WEEK);
const top = () => createPeriodReports({ analytics }).topProducts(venueId, WEEK);

describe('rebuildReadModel', () => {
  it('refills analytics from ordering with the live totals and keeps events that arrive meanwhile', async () => {
    const a = randomUUID();
    const b = randomUUID();
    const late = randomUUID();
    const items = [{ variant_id: 'v-1', name: 'Tortilla', qty: 2 }];
    await record(
      orderPlaced(venueId, a, '2026-12-08T12:00:00.000Z', { totalCents: 1000, number: 1, items }),
      orderPlaced(venueId, b, '2026-12-09T12:00:00.000Z', { totalCents: 1000, number: 2, items }),
    );
    const live = await summary();
    await clickhouse.command({
      query: `ALTER TABLE analytics.order_facts DELETE WHERE venue_id = '${venueId}' SETTINGS mutations_sync = 1`,
    });
    expect((await summary()).orders).toBe(0);

    const pages = [
      [entry(a, '#1', '2026-12-08T12:00:00.000Z', 'new')],
      [entry(b, '#2', '2026-12-09T12:00:00.000Z', 'new')],
    ];
    const during = async () => {
      await record(
        orderPlaced(venueId, late, '2026-12-10T12:00:00.000Z', { totalCents: 500, number: 3 }),
        statusChanged(venueId, a, new Date().toISOString(), 'new', 'cancelled'),
      );
    };
    const result = await rebuildReadModel({
      history: history(pages, during),
      analytics,
      pool: db.pool,
    });

    expect(result.orders).toBe(2);
    expect(result.caughtUp).toBeGreaterThanOrEqual(2);
    const after = await summary();
    expect(after.orders).toBe(live.orders + 1);
    expect(after.cancelled).toBe(1);
    expect(after.revenue_cents).toBe(1500);
    expect((await top()).products).toEqual([{ variant_id: 'v-1', name: 'Tortilla', qty: 2 }]);
  });

  it('swaps in an empty history and catches up nothing when no order changed', async () => {
    const quiet = { page: () => Promise.resolve({ orders: [], next_cursor: null }) };
    const other = randomUUID();
    const result = await rebuildReadModel({ history: quiet, analytics, pool: db.pool });
    expect(result.orders).toBe(0);
    expect(result.caughtUp).toBe(0);
    expect(other).not.toBe(venueId);
  });

  it('leaves the live tables as they were when reading ordering fails', async () => {
    const before = await summary();
    const failing: OrderingHistory = { page: () => Promise.reject(new Error('ordering down')) };
    await expect(rebuildReadModel({ history: failing, analytics, pool: db.pool })).rejects.toThrow('ordering down');
    expect(await summary()).toEqual(before);
  });

  it('fills an order that was never announced, and a refund after the rebuild does not empty it again', async () => {
    const venue = randomUUID();
    const id = randomUUID();
    const payment = randomUUID();
    await record(
      statusChanged(venue, id, '2026-12-10T23:30:00.000Z', 'open', 'paid'),
      event('payment.succeeded', venue, '2026-12-10T23:31:00.000Z', {
        payment_id: payment,
        order_id: id,
        amount_cents: 1000,
      }),
    );
    const ticket = { ...entry(id, '#5', '2026-12-10T20:00:00.000Z', 'paid'), venue_id: venue, channel: 'table' };
    const read = () => analytics.ordersForExport(venue, WEEK.from, WEEK.to);

    await rebuildReadModel({ history: history([[ticket]], () => Promise.resolve()), analytics, pool: db.pool });
    const rebuilt = await read();
    await record(
      event('payment.refunded', venue, '2026-12-10T23:40:00.000Z', {
        refund_id: randomUUID(),
        payment_id: payment,
        amount_cents: 400,
      }),
    );
    const refunded = await read();

    const row = { number: 5, businessDate: '2026-12-10', channel: 'table', status: 'paid', totalCents: 1000 };
    expect.soft(rebuilt).toMatchObject([row]);
    expect.soft(refunded).toMatchObject([row]);
    expect(await analytics.paidCents(venue, id)).toBe(600);
  });

  it('keeps a never announced order after a refund when ordering was newer than its state', async () => {
    const venue = randomUUID();
    const id = randomUUID();
    const payment = randomUUID();
    await record(
      statusChanged(venue, id, '2026-12-10T20:10:00.000Z', 'open', 'paid'),
      event('payment.succeeded', venue, '2026-12-10T20:11:00.000Z', {
        payment_id: payment,
        order_id: id,
        amount_cents: 1000,
      }),
    );
    const ticket = {
      ...entry(id, '#8', '2026-12-10T20:00:00.000Z', 'paid'),
      venue_id: venue,
      channel: 'bar',
      ready_at: '2026-12-10T20:20:00.000Z',
    };
    const read = () => analytics.ordersForExport(venue, WEEK.from, WEEK.to);
    const row = { number: 8, businessDate: '2026-12-10', channel: 'bar', status: 'paid', totalCents: 1000 };

    await rebuildReadModel({ history: history([[ticket]], () => Promise.resolve()), analytics, pool: db.pool });
    expect(await read()).toMatchObject([row]);
    await record(
      event('payment.refunded', venue, '2026-12-10T20:40:00.000Z', {
        refund_id: randomUUID(),
        payment_id: payment,
        amount_cents: 400,
      }),
    );
    expect(await read()).toMatchObject([row]);
    expect(await analytics.paidCents(venue, id)).toBe(600);
  });

  it('follows the total of an open bill that grows between two rebuilds, also after a refund', async () => {
    const venue = randomUUID();
    const id = randomUUID();
    const rest = randomUUID();
    const bill = { ...entry(id, '#9', '2026-12-10T19:00:00.000Z', 'open'), venue_id: venue, channel: 'table' };
    const read = () => analytics.ordersForExport(venue, WEEK.from, WEEK.to);

    await record(paid(venue, id, randomUUID(), '2026-12-10T19:30:00.000Z', 1000));
    await rebuildWith({ ...bill, total_cents: 2500 });
    expect(await read()).toMatchObject([{ channel: 'table', totalCents: 2500 }]);

    await record(
      paid(venue, id, rest, '2026-12-10T20:30:00.000Z', 2500),
      statusChanged(venue, id, '2026-12-10T20:30:01.000Z', 'open', 'paid'),
    );
    await rebuildWith({ ...bill, status: 'paid', total_cents: 3500 });
    expect.soft(await read()).toMatchObject([{ channel: 'table', status: 'paid', totalCents: 3500 }]);

    await record(
      event('payment.refunded', venue, '2026-12-10T20:40:00.000Z', {
        refund_id: randomUUID(),
        payment_id: rest,
        amount_cents: 500,
      }),
    );
    expect.soft(await read()).toMatchObject([{ channel: 'table', status: 'paid', totalCents: 3500 }]);
  });

  it('corrects the total of a bill that was read as open but paid before the rebuild reached it', async () => {
    const venue = randomUUID();
    const id = randomUUID();
    const bill = { ...entry(id, '#11', '2026-12-10T19:00:00.000Z', 'open'), venue_id: venue, channel: 'table' };
    await record(
      paid(venue, id, randomUUID(), '2026-12-10T20:30:00.000Z', 3500),
      statusChanged(venue, id, '2026-12-10T20:30:01.000Z', 'open', 'paid'),
    );
    // This rebuild may still show the 25 euros it read; only the next one has to be right.
    await rebuildWith({ ...bill, total_cents: 2500 });

    await rebuildWith({ ...bill, status: 'paid', total_cents: 3500 });
    expect(await analytics.ordersForExport(venue, WEEK.from, WEEK.to)).toMatchObject([
      { channel: 'table', status: 'paid', totalCents: 3500 },
    ]);
  });

  it('does not bring back a voided line of an order whose state was not filled yet', async () => {
    const venue = randomUUID();
    const id = randomUUID();
    const kept = { variant_id: 'v-1', name: 'Tortilla', qty: 2 };
    const voided = { variant_id: 'v-2', name: 'Croquetas', qty: 1 };
    const ticket = { ...entry(id, '#10', '2026-12-10T19:00:00.000Z', 'paid'), venue_id: venue, channel: 'table' };
    const dishes = async () => (await createPeriodReports({ analytics }).topProducts(venue, WEEK)).products;
    await record(
      statusChanged(venue, id, '2026-12-10T20:30:00.000Z', 'open', 'paid'),
      paid(venue, id, randomUUID(), '2026-12-10T20:30:01.000Z', 1000),
    );
    await rebuildWith({ ...ticket, items: [kept, voided] });
    expect(await dishes()).toEqual([kept, voided]);
    // Rebuilds before the filling left the lines in the live table and the state empty.
    await db.pool.query(
      `UPDATE order_states SET channel = '', total_cents = 0, number = 0, placed_at = '', pickup_at = '', ready_at = ''
        WHERE order_id = ?`,
      [id],
    );

    await rebuildWith({ ...ticket, items: [kept] });
    expect(await dishes()).toEqual([kept]);
  });

  it('does not write the state of an order that needed no filling again', async () => {
    const id = randomUUID();
    const at = '2026-12-10T12:00:00.000Z';
    await record(
      orderPlaced(venueId, id, at, { totalCents: 1000, number: 6 }),
      statusChanged(venueId, id, '2026-12-10T12:05:00.000Z', 'new', 'preparing'),
    );
    // A write of the same values leaves no trace in the row, so the table refuses every write meanwhile.
    for (const action of ['INSERT', 'UPDATE']) {
      await db.pool.query(
        `CREATE TRIGGER refuse_${action} BEFORE ${action} ON order_states FOR EACH ROW
         SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'state written again'`,
      );
    }
    try {
      const pages = history([[entry(id, '#6', at, 'new')]], () => Promise.resolve());
      const result = await rebuildReadModel({ history: pages, analytics, pool: db.pool });
      expect(result).toEqual({ orders: 1, caughtUp: 0 });
    } finally {
      await db.pool.query('DROP TRIGGER IF EXISTS refuse_INSERT');
      await db.pool.query('DROP TRIGGER IF EXISTS refuse_UPDATE');
    }
  });
});

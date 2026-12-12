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
import { orderPlaced, statusChanged, testClickhouse } from './helpers.js';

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
});

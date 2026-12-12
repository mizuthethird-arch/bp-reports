import { randomUUID } from 'node:crypto';
import { withTransaction, type EventEnvelope } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createExports, type ExportsService } from '../src/application/exports.service.js';
import { createFactsService, type FactsService } from '../src/application/facts.service.js';
import { createPeriodReports } from '../src/application/period-reports.service.js';
import { createAnalytics, type Analytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import type { OpsExportRequest } from '../src/infrastructure/ops-exports.js';
import { orderCancelled, orderPlaced, statusChanged, testClickhouse } from './helpers.js';

const WEEK = { from: '2026-12-07', to: '2026-12-13' };
const READY = {
  id: '6f1c2b1e-8d4a-4c3b-9e2f-1a2b3c4d5e6f',
  kind: 'orders',
  status: 'ready' as const,
  url: 'http://127.0.0.1:8333/x.csv',
  expires_at: '2026-12-09T12:15:00.000Z',
};

let mysql: MysqlHandle;
let db: TestDatabase;
let clickhouse: ClickHouseClient;
let analytics: Analytics;
let facts: FactsService;
let service: ExportsService;
let venueId: string;
const store = vi.fn((request: OpsExportRequest) => Promise.resolve({ ...READY, kind: request.kind }));

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  clickhouse = testClickhouse();
  await runClickhouseMigrations(clickhouse, 'clickhouse');
  analytics = createAnalytics(clickhouse);
  facts = createFactsService({ analytics });
  service = createExports({ analytics, periods: createPeriodReports({ analytics }), ops: { store } });
});
afterAll(async () => {
  await clickhouse.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(() => {
  venueId = randomUUID();
  store.mockClear();
});

async function record(...events: unknown[]): Promise<void> {
  for (const item of events) {
    await withTransaction(db.pool, (tx) => facts.record(item as EventEnvelope, tx));
  }
}

const staff = () => ({ venueId, staffId: 'staff-1' });
const sent = () => store.mock.calls[0]?.[0] as OpsExportRequest;

describe('exports', () => {
  it('sends the orders of the period, newest number last, to ops as kind orders', async () => {
    const id = randomUUID();
    await record(
      orderPlaced(venueId, randomUUID(), '2026-12-09T20:05:00.000Z', { totalCents: 1250, number: 44 }),
      orderPlaced(venueId, id, '2026-12-08T12:00:00.000Z', { totalCents: 900, number: 3, channel: 'bar' }),
      orderCancelled(venueId, id, '2026-12-08T12:05:00.000Z'),
      statusChanged(venueId, id, '2026-12-08T12:05:00.000Z', 'new', 'cancelled'),
      orderPlaced(venueId, randomUUID(), '2026-12-01T12:00:00.000Z', { totalCents: 500, number: 9 }),
      orderPlaced(randomUUID(), randomUUID(), '2026-12-09T12:00:00.000Z', { totalCents: 500, number: 8 }),
    );
    expect(await service.create(staff(), 'orders', WEEK)).toEqual(READY);
    expect(sent()).toEqual({
      venue_id: venueId,
      kind: 'orders',
      requested_by: 'staff-1',
      rows: [
        ['Número', 'Día', 'Hora', 'Canal', 'Estado', 'Total (€)'],
        ['3', '2026-12-08', '13:00', 'bar', 'cancelled', '9,00'],
        ['44', '2026-12-09', '21:05', 'app', 'new', '12,50'],
      ],
    });
  });

  it('sends the units per dish as a reports export', async () => {
    await record(
      orderPlaced(venueId, randomUUID(), '2026-12-09T12:00:00.000Z', {
        totalCents: 1000,
        items: [{ variant_id: 'v-1', name: 'Tortilla', qty: 2 }],
      }),
    );
    await service.create(staff(), 'products', WEEK);
    expect(sent()).toMatchObject({
      kind: 'reports',
      rows: [
        ['Plato', 'Unidades'],
        ['Tortilla', '2'],
      ],
    });
  });

  it('sends 24 hours of load as a reports export', async () => {
    await service.create(staff(), 'peak_hours', WEEK);
    expect(sent().kind).toBe('reports');
    expect(sent().rows).toHaveLength(25);
    expect(sent().rows[13]).toEqual(['12:00', '0', '0']);
  });
});

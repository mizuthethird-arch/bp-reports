import { randomUUID } from 'node:crypto';
import { createAuth, createLogger, withTransaction, type Broker, type EventEnvelope } from '@barpraza/service-kit';
import {
  BAR_PRAZA_VENUE_ID,
  expectMatchesOpenApi,
  startMysql,
  startTestJwks,
  type MysqlHandle,
  type TestDatabase,
  type TestJwks,
} from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createFactsService } from '../src/application/facts.service.js';
import { createPlanning, recordPlanning } from '../src/application/planning.service.js';
import { createAnalytics, type Analytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import { event, orderCancelled, orderPlaced, testClickhouse, noBrowsers } from './helpers.js';

const WEEK = { from: '2026-12-07', to: '2026-12-13' };
const MONDAY = '2026-12-07T12:00:00.000Z';
const TUESDAY = '2026-12-08T12:00:00.000Z';
const PULPO = {
  variant_id: 'v-pulpo',
  name: 'Pulpo',
  price_cents: 1650,
  vat_rate_bp: 1000,
  cost_cents: 600,
  on_menu: true,
};
const FORECAST = {
  day: '2026-12-09',
  weather: { rain_probability: 80, temp_min_c: 9, temp_max_c: 15 },
  matches: ['Celta - Deportivo'],
  items: [{ variant_id: 'v-pulpo', name: 'Pulpo', qty: 12 }],
};

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let clickhouse: ClickHouseClient;
let analytics: Analytics;
let venueId: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  clickhouse = testClickhouse();
  await runClickhouseMigrations(clickhouse, 'clickhouse');
  analytics = createAnalytics(clickhouse);
});
afterAll(async () => {
  await clickhouse.close();
  await jwks.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  venueId = BAR_PRAZA_VENUE_ID;
  for (const table of ['dish_costs', 'forecasts']) await db.pool.query(`DELETE FROM ${table}`);
});

const app = () =>
  buildApp({
    ...noBrowsers,
    serviceName: 'bp-reports',
    broker: {} as Broker,
    logger: createLogger('silent'),
    ping: () => Promise.resolve(true),
    report: { today: vi.fn() },
    periods: {
      summary: vi.fn(),
      ordersByDay: vi.fn(),
      topProducts: vi.fn(),
      peakHours: vi.fn(),
      saveTally: vi.fn(),
    },
    exports: { create: vi.fn() },
    planning: createPlanning({ pool: db.pool, analytics, now: () => new Date(TUESDAY) }),
    venueId,
    now: () => new Date(TUESDAY),
    csrf: { cookieName: '__Host-bp_csrf', allowedOrigins: [] },
    auth: createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer }),
  });

async function asStaff(path: string, perms = ['reports.view']) {
  const token = await jwks.signStaffToken({ role: 'owner', perms });
  return request(app()).get(`/api/v1/reports${path}`).set('Cookie', `bp_staff=${token}`);
}
async function asService(path: string, scope = 'sales.read') {
  const token = await jwks.signServiceToken({ sub: 'intel', scope });
  return request(app()).get(path).set('Authorization', `Bearer ${token}`);
}
const plan = (type: string, at: string, data: object) =>
  withTransaction(db.pool, (tx) =>
    recordPlanning(event(type, venueId, at, data as Record<string, unknown>) as unknown as EventEnvelope, tx),
  );
const cost = (change: object, at = MONDAY) => plan('cost.snapshot_updated', at, { ...PULPO, ...change });

async function sell(at: string, qty: number, cancelled = false): Promise<void> {
  const facts = createFactsService({ analytics });
  const id = randomUUID();
  const items = [{ variant_id: 'v-pulpo', name: 'Pulpo', qty }];
  const events: unknown[] = [orderPlaced(venueId, id, at, { totalCents: 1650, items })];
  if (cancelled) events.push(orderCancelled(venueId, id, at));
  for (const item of events) await withTransaction(db.pool, (tx) => facts.record(item as EventEnvelope, tx));
}

describe('GET /reports/margins', () => {
  const margins = () => asStaff(`/margins?from=${WEEK.from}&to=${WEEK.to}`);

  it('shows the margin without VAT with the units sold, the worst first and the ones without a cost last', async () => {
    await cost({});
    await cost({ variant_id: 'v-none', name: 'Tapa sin receta', cost_cents: null });
    await cost({ variant_id: 'v-loss', name: 'Oferta', price_cents: 110, cost_cents: 150 });
    await sell(MONDAY, 2);
    await sell(TUESDAY, 1);
    await sell(TUESDAY, 5, true);
    const res = await margins();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'reports', 'getReportsMargins');
    expect(res.body).toEqual({
      ...WEEK,
      items: [
        expect.objectContaining({ variant_id: 'v-loss', net_price_cents: 100, margin_cents: -50, margin_bp: -5000 }),
        {
          variant_id: 'v-pulpo',
          name: 'Pulpo',
          price_cents: 1650,
          net_price_cents: 1500,
          cost_cents: 600,
          margin_cents: 900,
          margin_bp: 6000,
          qty: 3,
          total_margin_cents: 2700,
        },
        expect.objectContaining({
          variant_id: 'v-none',
          cost_cents: null,
          margin_cents: null,
          margin_bp: null,
          total_margin_cents: null,
        }),
      ],
    });
  });

  it('shows the new margin when the cost changes, and ignores an older change that comes late', async () => {
    await cost({});
    await cost({ cost_cents: 750 }, TUESDAY);
    await cost({ cost_cents: 100 });
    const { items } = (await margins()).body;
    expect(items).toEqual([expect.objectContaining({ cost_cents: 750, margin_bp: 5000 })]);
  });

  it('leaves out a dish that is off the menu, and orders the ones without a margin by name', async () => {
    await cost({ on_menu: false });
    await cost({ variant_id: 'b', name: 'Zorza', cost_cents: null });
    await cost({ variant_id: 'c', name: 'Agasallo', price_cents: 0, cost_cents: 0 });
    const { items } = (await margins()).body as { items: { name: string; margin_bp: number | null }[] };
    expect(items.map((item) => [item.name, item.margin_bp])).toEqual([
      ['Agasallo', null],
      ['Zorza', null],
    ]);
  });

  it('refuses a wrong period and staff without the permission', async () => {
    expect((await asStaff('/margins?from=2026-12-07')).body.error.code).toBe('validation_error');
    expect((await asStaff('/margins?from=2020-01-01&to=2026-12-07')).body.error.code).toBe('range_too_long');
    expect((await asStaff('/margins?from=2026-12-07&to=2026-12-07', [])).status).toBe(403);
  });
});

describe('GET /reports/forecast', () => {
  it('shows the prep list of tomorrow, and the newest one when two came', async () => {
    await plan('forecast.updated', TUESDAY, FORECAST);
    await plan('forecast.updated', MONDAY, { ...FORECAST, items: [] });
    const res = await asStaff('/forecast');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'reports', 'getReportsForecast');
    expect(res.body).toEqual({ ...FORECAST, generated_at: TUESDAY });
  });

  it('shows another day, also one made without weather', async () => {
    await plan('forecast.updated', MONDAY, { ...FORECAST, day: '2026-12-20', weather: null });
    expect((await asStaff('/forecast?day=2026-12-20')).body).toMatchObject({ day: '2026-12-20', weather: null });
  });

  it('says when a day has no forecast and refuses a wrong day', async () => {
    const none = await asStaff('/forecast');
    expectMatchesOpenApi(none, 'reports', 'getReportsForecast');
    expect(none.body).toEqual({ day: '2026-12-09', generated_at: null, weather: null, matches: [], items: [] });
    expect((await asStaff('/forecast?day=mañana')).status).toBe(422);
  });
});

describe('GET /internal/item-sales', () => {
  it('gives another service the units sold of each dish by day', async () => {
    venueId = randomUUID();
    await sell(MONDAY, 2);
    await sell(TUESDAY, 1);
    await sell(TUESDAY, 3);
    const res = await asService(`/internal/item-sales?from=${WEEK.from}&to=${WEEK.to}`);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'reports', 'getInternalItemSales');
    expect(res.body.items).toEqual([
      { day: '2026-12-07', variant_id: 'v-pulpo', name: 'Pulpo', qty: 2 },
      { day: '2026-12-08', variant_id: 'v-pulpo', name: 'Pulpo', qty: 4 },
    ]);
  });

  it('refuses a wrong period, another scope and a browser', async () => {
    expect((await asService('/internal/item-sales')).status).toBe(422);
    expect((await asService('/internal/item-sales', 'jobs.run')).status).toBe(403);
    expect((await request(app()).get('/internal/item-sales').set('Cookie', 'a=1')).status).toBe(403);
  });
});

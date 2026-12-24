import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID, expectMatchesOpenApi, startTestJwks, type TestJwks } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { noBrowsers } from './helpers.js';
import type { PeriodReports } from '../src/application/period-reports.service.js';

const ORIGIN = 'https://bp.localhost';
const PERIOD = { from: '2026-12-01', to: '2026-12-07' };

const periods = {
  summary: vi.fn(() =>
    Promise.resolve({
      ...PERIOD,
      orders: 3,
      cancelled: 1,
      revenue_cents: 3000,
      average_ticket_cents: 1500,
      on_time_pct: 50,
    }),
  ),
  ordersByDay: vi.fn(() =>
    Promise.resolve({
      ...PERIOD,
      days: [{ business_date: '2026-12-01', app: 1, bar_and_table: 2, total: 3, whatsapp: null }],
    }),
  ),
  topProducts: vi.fn(() => Promise.resolve({ ...PERIOD, products: [{ variant_id: 'v-1', name: 'Pulpo', qty: 4 }] })),
  peakHours: vi.fn(() =>
    Promise.resolve({ ...PERIOD, hours: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, late: 0 })) }),
  ),
  saveTally: vi.fn((_venue: string, date: string, count: number) =>
    Promise.resolve({ business_date: date, channel: 'whatsapp' as const, count }),
  ),
} satisfies PeriodReports;

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  jwks = await startTestJwks();
  app = buildApp({
    ...noBrowsers,
    serviceName: 'bp-reports',
    broker,
    logger: createLogger('silent'),
    ping: () => Promise.resolve(true),
    report: { today: vi.fn() },
    periods,
    exports: { create: vi.fn() },
    planning: { margins: vi.fn(), forecast: vi.fn(), itemSales: vi.fn() },
    venueId: 'venue-1',
    now: () => new Date('2026-12-09T12:00:00.000Z'),
    csrf: { cookieName: '__Host-bp_csrf', allowedOrigins: [ORIGIN] },
    auth: createAuth({
      jwksUrl: `${jwks.url}/jwks`,
      issuer: jwks.issuer,
      denylist: { has: () => Promise.resolve(false) },
    }),
  });
});
afterAll(async () => {
  await jwks.close();
});
beforeEach(() => {
  vi.clearAllMocks();
});

async function cookie(perms = ['reports.view']): Promise<string> {
  const token = await jwks.signStaffToken({ role: 'owner', perms });
  return `bp_staff=${token}; __Host-bp_csrf=tok`;
}

const routes: [string, keyof typeof periods, string][] = [
  ['/api/v1/reports/summary', 'summary', 'getReportsSummary'],
  ['/api/v1/reports/orders-by-day', 'ordersByDay', 'getReportsOrdersByDay'],
  ['/api/v1/reports/top-products', 'topProducts', 'getReportsTopProducts'],
  ['/api/v1/reports/peak-hours', 'peakHours', 'getReportsPeakHours'],
];

describe.each(routes)('GET %s', (path, method, operationId) => {
  it('answers the report of the staff member venue for the period, never cached', async () => {
    const res = await request(app)
      .get(path)
      .query(PERIOD)
      .set('Cookie', await cookie());
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(periods[method]).toHaveBeenCalledWith(BAR_PRAZA_VENUE_ID, PERIOD);
    expectMatchesOpenApi(res, 'reports', operationId);
  });

  it('answers 422 validation_error for a missing or reversed period', async () => {
    const missing = await request(app)
      .get(path)
      .query({ from: '2026-12-01' })
      .set('Cookie', await cookie());
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('validation_error');
    const reversed = await request(app)
      .get(path)
      .query({ from: '2026-12-07', to: '2026-12-01' })
      .set('Cookie', await cookie());
    expect(reversed.body.error.code).toBe('validation_error');
    expect(periods[method]).not.toHaveBeenCalled();
  });

  it('answers 422 range_too_long over 366 days', async () => {
    const res = await request(app)
      .get(path)
      .query({ from: '2025-01-01', to: '2026-12-01' })
      .set('Cookie', await cookie());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('range_too_long');
  });

  it('refuses a staff member without reports.view and a request without a session', async () => {
    const forbidden = await request(app)
      .get(path)
      .query(PERIOD)
      .set('Cookie', await cookie(['orders.view']));
    expect(forbidden.status).toBe(403);
    const anonymous = await request(app).get(path).query(PERIOD);
    expect(anonymous.status).toBe(401);
  });
});

describe('PUT /api/v1/reports/channel-tallies', () => {
  async function put(body: unknown, headers: Record<string, string> = { 'X-CSRF-Token': 'tok', Origin: ORIGIN }) {
    return request(app)
      .put('/api/v1/reports/channel-tallies')
      .set('Cookie', await cookie())
      .set(headers)
      .send(body as object);
  }

  it('stores the WhatsApp count of a day', async () => {
    const res = await put({ business_date: '2026-12-09', channel: 'whatsapp', count: 7 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ business_date: '2026-12-09', channel: 'whatsapp', count: 7 });
    expect(periods.saveTally).toHaveBeenCalledWith(BAR_PRAZA_VENUE_ID, '2026-12-09', 7);
    expectMatchesOpenApi(res, 'reports', 'putReportsChannelTallies');
  });

  it.each([
    [{ business_date: '2026-12-09', channel: 'app', count: 1 }],
    [{ business_date: '2026-12-09', channel: 'whatsapp', count: -1 }],
    [{ business_date: '2026-12-09', channel: 'whatsapp', count: 10001 }],
    [{ business_date: '2026-12-09', channel: 'whatsapp', count: 1.5 }],
    [{ business_date: '9/12/2026', channel: 'whatsapp', count: 1 }],
    [{ business_date: '2026-12-10', channel: 'whatsapp', count: 1 }],
    [{ business_date: '2026-12-09', channel: 'whatsapp', count: 1, extra: true }],
  ])('answers 422 validation_error for %j', async (body) => {
    const res = await put(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_error');
    expect(periods.saveTally).not.toHaveBeenCalled();
  });

  it('refuses a request without the CSRF token or from another origin', async () => {
    const body = { business_date: '2026-12-09', channel: 'whatsapp', count: 1 };
    expect((await put(body, { Origin: ORIGIN })).status).toBe(403);
    expect((await put(body, { 'X-CSRF-Token': 'tok', Origin: 'https://evil.test' })).status).toBe(403);
    expect(periods.saveTally).not.toHaveBeenCalled();
  });

  it('refuses a staff member without reports.view', async () => {
    const res = await request(app)
      .put('/api/v1/reports/channel-tallies')
      .set('Cookie', await cookie(['orders.view']))
      .set({ 'X-CSRF-Token': 'tok', Origin: ORIGIN })
      .send({ business_date: '2026-12-09', channel: 'whatsapp', count: 1 });
    expect(res.status).toBe(403);
  });
});

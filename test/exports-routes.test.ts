import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID, expectMatchesOpenApi, startTestJwks, type TestJwks } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { noBrowsers } from './helpers.js';

const ORIGIN = 'https://bp.localhost';
const READY = {
  id: '6f1c2b1e-8d4a-4c3b-9e2f-1a2b3c4d5e6f',
  kind: 'orders',
  status: 'ready' as const,
  url: 'http://127.0.0.1:8333/bp-exports/x.csv?sig=1',
  expires_at: '2026-12-09T12:15:00.000Z',
};

const exportsService = { create: vi.fn(() => Promise.resolve(READY)) };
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
    periods: {
      summary: vi.fn(),
      ordersByDay: vi.fn(),
      topProducts: vi.fn(),
      peakHours: vi.fn(),
      saveTally: vi.fn(),
    },
    exports: exportsService,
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

async function post(body: unknown, perms = ['reports.view'], headers = { 'X-CSRF-Token': 'tok', Origin: ORIGIN }) {
  const token = await jwks.signStaffToken({ role: 'owner', perms });
  return request(app)
    .post('/api/v1/exports')
    .set('Cookie', `bp_staff=${token}; __Host-bp_csrf=tok`)
    .set(headers)
    .send(body as object);
}

const VALID = { kind: 'orders', from: '2026-12-01', to: '2026-12-07' };

describe('POST /api/v1/exports', () => {
  it('builds the export of the staff member venue and answers 201 with the link', async () => {
    const res = await post(VALID);
    expect(res.status).toBe(201);
    expect(res.body).toEqual(READY);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(exportsService.create).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: BAR_PRAZA_VENUE_ID }),
      'orders',
      { from: '2026-12-01', to: '2026-12-07' },
    );
    expectMatchesOpenApi(res, 'reports', 'postExports');
  });

  it.each([
    [{ ...VALID, kind: 'stock' }],
    [{ ...VALID, extra: 1 }],
    [{ kind: 'orders', from: '2026-12-07', to: '2026-12-01' }],
    [{ kind: 'orders' }],
  ])('answers 422 validation_error for %j', async (body) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_error');
    expect(exportsService.create).not.toHaveBeenCalled();
  });

  it('answers 422 range_too_long over 366 days', async () => {
    const res = await post({ ...VALID, from: '2025-01-01', to: '2026-12-01' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('range_too_long');
  });

  it('answers 503 unavailable without details when the file cannot be stored', async () => {
    exportsService.create.mockRejectedValueOnce(new Error('ops down at 10.0.0.9'));
    const res = await post(VALID);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('unavailable');
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.9');
  });

  it('refuses without reports.view, without CSRF and without a session', async () => {
    expect((await post(VALID, ['orders.view'])).status).toBe(403);
    expect((await post(VALID, ['reports.view'], { Origin: ORIGIN } as never)).status).toBe(403);
    expect((await post(VALID, ['reports.view'], { 'X-CSRF-Token': 'tok' } as never)).status).toBe(403);
    expect((await request(app).post('/api/v1/exports').send(VALID)).status).toBe(401);
    expect(exportsService.create).not.toHaveBeenCalled();
  });
});

import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import {
  BAR_PRAZA_VENUE_ID,
  checkPermissionMatrix,
  expectMatchesOpenApi,
  routesMissingFromContract,
  startTestJwks,
  type TestJwks,
} from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { TodayReport } from '../src/application/today-report.service.js';

const REPORT: TodayReport = {
  business_date: '2026-12-09',
  orders: { total: 2, new: 1, in_progress: 0, ready: 0, collected: 1, cancelled: 0 },
  revenue_cents: 2400,
  app_sales_cents: 2400,
  average_ticket_cents: 1200,
  app_vs_whatsapp: { status: 'pending', days_with_tallies: 0, days_needed: 7 },
};

const today = vi.fn(() => Promise.resolve(REPORT));
const pool = { query: () => Promise.resolve([[{ ok: 1 }], []]) } as unknown as DbPool;
const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  jwks = await startTestJwks();
  app = buildApp({
    serviceName: 'bp-reports',
    pool,
    broker,
    logger: createLogger('silent'),
    ping: () => Promise.resolve(),
    report: { today },
    auth: createAuth({
      jwksUrl: jwks.url,
      issuer: jwks.issuer,
      staffCookie: '__Host-bp_s_at',
      denylist: { has: () => Promise.resolve(false) },
    }),
  });
});
afterAll(async () => {
  await jwks.close();
});

async function asStaff(perms: string[]) {
  const token = await jwks.signStaffToken({ role: 'owner', perms });
  return request(app).get('/api/v1/reports/today').set('Cookie', `__Host-bp_s_at=${token}`);
}

describe('GET /api/v1/reports/today', () => {
  it('answers the report of the staff member venue, never cached', async () => {
    const res = await asStaff(['reports.view']);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(REPORT);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(today).toHaveBeenCalledWith(BAR_PRAZA_VENUE_ID);
    expectMatchesOpenApi(res, 'reports', 'reportsToday');
  });

  it('refuses a staff member without reports.view', async () => {
    const res = await asStaff(['orders.view']);
    expect(res.status).toBe(403);
  });

  it('refuses a request without a session', async () => {
    const res = await request(app).get('/api/v1/reports/today');
    expect(res.status).toBe(401);
  });

  it('answers 500 without details when the report fails', async () => {
    today.mockRejectedValueOnce(new Error('clickhouse down at 10.0.0.1'));
    const res = await asStaff(['reports.view']);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.1');
  });

  it('refuses every caller the contract says it must refuse', async () => {
    expect(await checkPermissionMatrix(app, 'reports', jwks)).toEqual([]);
  });

  it('registers no route the contract does not declare', () => {
    expect(routesMissingFromContract(app, 'reports')).toEqual([]);
  });
});

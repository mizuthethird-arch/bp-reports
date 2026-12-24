import { randomUUID } from 'node:crypto';
import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import { expectMatchesOpenApi } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppDeps } from '../src/app.js';
import { cleanText } from '../src/domain/browser-error.js';
import { createAnalytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import { noBrowsers, testClickhouse } from './helpers.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const EVENT = { name: 'cart_add', page: '/menu', lang: 'gl' };
const ERROR = { app: 'public', message: 'x is not a function', stack: 'at y (app.js:1:2)', page: '/menu' };

const venueId = randomUUID();
const logger = createLogger('silent');
const logError = vi.spyOn(logger, 'error');
let clickhouse: ClickHouseClient;

beforeAll(async () => {
  clickhouse = testClickhouse();
  await runClickhouseMigrations(clickhouse, 'clickhouse');
});
afterAll(() => clickhouse.close());
beforeEach(() => logError.mockClear());

const app = (limits: Partial<AppDeps['analyticsLimits']> = {}) =>
  buildApp({
    serviceName: 'bp-reports',
    broker: {} as Broker,
    logger: logger as Logger,
    ping: () => Promise.resolve(true),
    report: {} as never,
    periods: {} as never,
    exports: {} as never,
    planning: {} as never,
    csrf: { cookieName: 'csrf', allowedOrigins: [] },
    auth: createAuth({ jwksUrl: 'http://identity.invalid/jwks', issuer: 'x' }),
    appEvents: createAnalytics(clickhouse),
    analyticsLimits: { ...noBrowsers.analyticsLimits, ...limits },
    venueId,
    now: () => NOW,
  });
const send = (kind: 'events' | 'errors', body: object, limits = {}) =>
  request(app(limits)).post(`/api/v1/analytics/${kind}`).send(body);
const code = (res: { status: number; body: { error?: { code: string } } }) => [res.status, res.body.error?.code];

describe('POST /analytics/events', () => {
  it('keeps the step, the page, the language and the time, and nothing else', async () => {
    const res = await send('events', EVENT).set('Cookie', 'bp=1').set('User-Agent', 'phone');
    expect(res.status).toBe(204);
    expect(res.headers['set-cookie']).toBeUndefined();
    expectMatchesOpenApi(res, 'reports', 'postAnalyticsEvents');
    const rows = await clickhouse.query({
      query: 'SELECT * FROM analytics.app_events WHERE venue_id = {venue:String}',
      query_params: { venue: venueId },
      format: 'JSONEachRow',
    });
    expect(await rows.json()).toEqual([{ venue_id: venueId, ...EVENT, at: '2026-12-24 12:00:00.000' }]);
  });

  it.each([
    { name: 'click' },
    { page: '/pedido?token=1' },
    { page: 'https://other.example' },
    { page: `/${'a'.repeat(100)}` },
    { lang: 'fr' },
    { email: 'ana@example.com' },
  ])('refuses %o', async (change) => {
    const res = await send('events', { ...EVENT, ...change });
    expect(code(res)).toEqual([422, 'validation_error']);
    expectMatchesOpenApi(res, 'reports', 'postAnalyticsEvents');
  });
});

describe('POST /analytics/errors', () => {
  it('writes the error to the log without emails or query strings', async () => {
    const message = 'GET /pedido?token=secret of ana@example.com failed';
    const res = await send('errors', { ...ERROR, message });
    expect(res.status).toBe(204);
    expectMatchesOpenApi(res, 'reports', 'postAnalyticsErrors');
    expect(logError).toHaveBeenCalledExactlyOnceWith(
      { ...ERROR, message: 'GET /pedido?… of [email] failed' },
      'browser error',
    );
  });

  it('takes an error without a stack', async () => {
    const error = { app: ERROR.app, message: ERROR.message, page: ERROR.page };
    expect((await send('errors', error)).status).toBe(204);
    expect(logError.mock.calls[0]?.[0]).toMatchObject({ stack: '' });
  });

  it('refuses a wrong body', async () => {
    expect(code(await send('errors', { ...ERROR, app: 'other' }))).toEqual([422, 'validation_error']);
    expect(code(await send('errors', { ...ERROR, message: '' }))).toEqual([422, 'validation_error']);
    expect(logError).not.toHaveBeenCalled();
  });
});

it('refuses a body that is too big, before reading it', async () => {
  expect(code(await send('events', { ...EVENT, page: 'x'.repeat(1024) }))).toEqual([413, 'too_large']);
  expect(code(await send('errors', { ...ERROR, stack: 'x'.repeat(4096) }))).toEqual([413, 'too_large']);
});

it('limits the events and the errors apart', async () => {
  const refuse: RequestHandler = (_req, res) => void res.status(429).end();
  expect((await send('events', EVENT, { events: refuse })).status).toBe(429);
  expect((await send('errors', ERROR, { events: refuse })).status).toBe(204);
  expect((await send('errors', ERROR, { errors: refuse })).status).toBe(429);
});

it('leaves a text without emails or addresses as it is', () => {
  expect(cleanText('Cannot read a of undefined (app.js:1:2)')).toBe('Cannot read a of undefined (app.js:1:2)');
});

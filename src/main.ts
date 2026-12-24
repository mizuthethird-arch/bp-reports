import {
  byIp,
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createSessionDenylist,
  createValkeyStore,
  listenForShutdown,
  pingDb,
  rateLimit,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { createExports } from './application/exports.service.js';
import { createPeriodReports } from './application/period-reports.service.js';
import { createPlanning } from './application/planning.service.js';
import { createTodayReport } from './application/today-report.service.js';
import { loadReportsConfig } from './config.js';
import { startReportsConsumer } from './consumers/reports.consumer.js';
import { createAnalytics } from './infrastructure/analytics.js';
import { createClickhouse } from './infrastructure/clickhouse.js';
import { createOpsExports } from './infrastructure/ops-exports.js';

const config = loadReportsConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const clickhouse = createClickhouse({
  url: config.CLICKHOUSE_URL,
  username: config.CLICKHOUSE_USER,
  password: config.CLICKHOUSE_PASSWORD,
});
const analytics = createAnalytics(clickhouse);

const consumer = await startReportsConsumer({
  broker,
  pool,
  analytics,
  logger,
  retryDelaysMs: [1_000, 10_000, 60_000, 300_000],
});

const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: config.STAFF_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'reports',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const periods = createPeriodReports({ analytics });
const ops = createOpsExports({ opsUrl: config.OPS_URL, getServiceToken: auth.getServiceToken });

const limits = createValkeyStore(valkey);
const perMinute = (name: string, limit: number) => rateLimit(limits, [{ name, limit, windowMs: 60_000, key: byIp }]);

const app = buildApp({
  serviceName: config.SERVICE_NAME,
  broker,
  logger,
  ping: async () => (await pingDb(pool)) && (await clickhouse.ping()).success,
  report: createTodayReport({ analytics, now: () => new Date() }),
  periods,
  exports: createExports({ analytics, periods, ops }),
  planning: createPlanning({ pool, analytics, now: () => new Date() }),
  appEvents: analytics,
  analyticsLimits: {
    events: perMinute('analytics-events-ip', config.ANALYTICS_EVENTS_PER_IP_PER_MINUTE),
    errors: perMinute('analytics-errors-ip', config.ANALYTICS_ERRORS_PER_IP_PER_MINUTE),
  },
  venueId: config.VENUE_ID,
  now: () => new Date(),
  csrf: { cookieName: config.CSRF_COOKIE, allowedOrigins: config.CSRF_ALLOWED_ORIGINS },
  auth,
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [
    consumer,
    { stop: () => broker.close() },
    { stop: () => clickhouse.close() },
    { stop: async () => valkey.disconnect() },
  ],
});

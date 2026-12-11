import { createAuth, createPool, createSessionDenylist } from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { rebuildReadModel } from './application/rebuild.service.js';
import { loadReportsConfig } from './config.js';
import { createAnalytics } from './infrastructure/analytics.js';
import { createClickhouse } from './infrastructure/clickhouse.js';
import { createOrderingHistory } from './infrastructure/ordering-history.js';

const config = loadReportsConfig();
const pool = createPool(config);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
const clickhouse = createClickhouse({
  url: config.CLICKHOUSE_URL,
  username: config.CLICKHOUSE_USER,
  password: config.CLICKHOUSE_PASSWORD,
});
const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'reports',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});

const result = await rebuildReadModel({
  history: createOrderingHistory({ orderingUrl: config.ORDERING_URL, getServiceToken: auth.getServiceToken }),
  analytics: createAnalytics(clickhouse),
  pool,
  now: () => new Date(),
});
console.log(`reports rebuilt: ${String(result.orders)} orders, ${String(result.caughtUp)} caught up after the swap`);
await clickhouse.close();
await pool.end();
valkey.disconnect();

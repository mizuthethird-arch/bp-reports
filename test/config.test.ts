import { describe, expect, it } from 'vitest';
import { loadReportsConfig } from '../src/config.js';

const BASE = {
  SERVICE_NAME: 'bp-reports',
  DB_HOST: 'mysql',
  DB_NAME: 'reports',
  DB_USER: 'reports',
  DB_PASSWORD: 'secret',
  RABBITMQ_URL: 'amqp://reports:reports@rabbitmq:5672/bp',
  JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
  JWT_ISSUER: 'https://identity.barpraza.test',
  VALKEY_URL: 'redis://valkey:6379',
  CLICKHOUSE_URL: 'http://clickhouse:8123',
};

describe('loadReportsConfig', () => {
  it('reads ClickHouse and the staff token settings', () => {
    const config = loadReportsConfig({ ...BASE, CLICKHOUSE_USER: 'reports', CLICKHOUSE_PASSWORD: 'pw' });
    expect(config.CLICKHOUSE_URL).toBe('http://clickhouse:8123');
    expect(config.CLICKHOUSE_USER).toBe('reports');
    expect(config.CLICKHOUSE_PASSWORD).toBe('pw');
    expect(config.STAFF_COOKIE).toBe('__Host-bp_s_at');
  });

  it('uses the default ClickHouse user when none is given', () => {
    const config = loadReportsConfig(BASE);
    expect(config.CLICKHOUSE_USER).toBe('default');
    expect(config.CLICKHOUSE_PASSWORD).toBe('');
  });

  it('refuses a ClickHouse address that is not a URL', () => {
    expect(() => loadReportsConfig({ ...BASE, CLICKHOUSE_URL: 'clickhouse' })).toThrow();
  });
});

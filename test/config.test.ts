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
  SERVICE_CLIENT_SECRET: 'client-secret',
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
    expect(config.VENUE_ID).toBe('11111111-1111-1111-1111-111111111111');
    expect(config.CLICKHOUSE_USER).toBe('default');
    expect(config.CLICKHOUSE_PASSWORD).toBe('');
  });

  it('refuses a ClickHouse address that is not a URL', () => {
    expect(() => loadReportsConfig({ ...BASE, CLICKHOUSE_URL: 'clickhouse' })).toThrow();
  });

  it('reads the CSRF cookie and the allowed origins, with the local panel by default', () => {
    expect(loadReportsConfig(BASE)).toMatchObject({
      CSRF_COOKIE: '__Host-bp_csrf',
      CSRF_ALLOWED_ORIGINS: ['https://bp.localhost'],
    });
    const config = loadReportsConfig({ ...BASE, CSRF_ALLOWED_ORIGINS: 'https://a.test, https://b.test' });
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://a.test', 'https://b.test']);
  });

  it('reads where identity and ops are, with the compose names by default, and needs the client secret', () => {
    expect(loadReportsConfig(BASE)).toMatchObject({
      IDENTITY_URL: 'http://identity:3000',
      OPS_URL: 'http://ops:3000',
      ORDERING_URL: 'http://ordering:3000',
      SERVICE_CLIENT_SECRET: 'client-secret',
    });
    const withoutSecret: Record<string, string> = { ...BASE };
    delete withoutSecret['SERVICE_CLIENT_SECRET'];
    expect(() => loadReportsConfig(withoutSecret)).toThrow();
  });
});

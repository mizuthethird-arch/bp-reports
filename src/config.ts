import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-reports on top of the common ones. */
export function loadReportsConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VALKEY_URL: z.url(),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CLICKHOUSE_URL: z.url(),
      CLICKHOUSE_USER: z.string().min(1).default('default'),
      CLICKHOUSE_PASSWORD: z.string().default(''),
    },
    source,
  );
}

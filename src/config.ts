import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-reports on top of the common ones. */
export function loadReportsConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VENUE_ID: z.string().min(1).default('11111111-1111-1111-1111-111111111111'),
      VALKEY_URL: z.url(),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CLICKHOUSE_URL: z.url(),
      CLICKHOUSE_USER: z.string().min(1).default('default'),
      CLICKHOUSE_PASSWORD: z.string().default(''),
      IDENTITY_URL: z.url().default('http://identity:3000'),
      SERVICE_CLIENT_SECRET: z.string().min(1),
      OPS_URL: z.url().default('http://ops:3000'),
      ORDERING_URL: z.url().default('http://ordering:3000'),
      ANALYTICS_EVENTS_PER_IP_PER_MINUTE: z.coerce.number().int().min(1).default(120),
      ANALYTICS_ERRORS_PER_IP_PER_MINUTE: z.coerce.number().int().min(1).default(20),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .default('https://bp.localhost')
        .transform((value) => value.split(',').map((origin) => origin.trim())),
    },
    source,
  );
}

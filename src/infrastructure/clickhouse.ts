import { createClient, type ClickHouseClient } from '@clickhouse/client';

export interface ClickhouseSettings {
  url: string;
  username: string;
  password: string;
}

/** Opens the ClickHouse HTTP client. Inserts wait until the rows are stored, so a read right after sees them. */
export function createClickhouse(settings: ClickhouseSettings): ClickHouseClient {
  return createClient({
    url: settings.url,
    username: settings.username,
    password: settings.password,
    clickhouse_settings: { wait_end_of_query: 1 },
  });
}

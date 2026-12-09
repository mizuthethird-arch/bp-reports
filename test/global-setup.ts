import sharedSetup from '@barpraza/testing/global-setup';
import { ClickHouseContainer } from '@testcontainers/clickhouse';

export const CLICKHOUSE_IMAGE = 'clickhouse/clickhouse-server:25.8';

/** Starts the shared MySQL and RabbitMQ, and one ClickHouse that every test file reuses. */
export default async function setup(): Promise<() => Promise<void>> {
  const stopShared = await sharedSetup();
  const clickhouse = await new ClickHouseContainer(CLICKHOUSE_IMAGE).start();
  process.env['BP_TEST_CLICKHOUSE_URL'] = clickhouse.getHttpUrl();
  process.env['BP_TEST_CLICKHOUSE_USER'] = clickhouse.getUsername();
  process.env['BP_TEST_CLICKHOUSE_PASSWORD'] = clickhouse.getPassword();
  return async () => {
    await clickhouse.stop();
    await stopShared();
  };
}

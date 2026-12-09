import { loadReportsConfig } from './config.js';
import { createClickhouse } from './infrastructure/clickhouse.js';
import { runClickhouseMigrations } from './infrastructure/clickhouse-migrations.js';

const config = loadReportsConfig();
const clickhouse = createClickhouse({
  url: config.CLICKHOUSE_URL,
  username: config.CLICKHOUSE_USER,
  password: config.CLICKHOUSE_PASSWORD,
});
const files = await runClickhouseMigrations(clickhouse, 'clickhouse');
console.log(`clickhouse migrations ran: ${files.join(', ')}`);
await clickhouse.close();

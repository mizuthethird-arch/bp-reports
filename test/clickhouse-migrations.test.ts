import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import { testClickhouse } from './helpers.js';

let clickhouse: ClickHouseClient;

beforeAll(() => {
  clickhouse = testClickhouse();
});
afterAll(async () => {
  await clickhouse.close();
});

async function engineOf(table: string): Promise<string> {
  const result = await clickhouse.query({
    query: 'SELECT engine_full FROM system.tables WHERE database = {db:String} AND name = {table:String}',
    query_params: { db: 'analytics', table },
    format: 'JSONEachRow',
  });
  const rows = await result.json<{ engine_full: string }>();
  return rows[0]?.engine_full ?? '';
}

describe('ClickHouse migrations', () => {
  it('creates analytics.order_facts and analytics.channel_tallies as ReplacingMergeTree', async () => {
    const ran = await runClickhouseMigrations(clickhouse, 'clickhouse');
    expect(ran).toEqual(['0001_order_facts.sql', '0002_channel_tallies.sql']);
    expect(await engineOf('order_facts')).toContain('ReplacingMergeTree(version)');
    expect(await engineOf('channel_tallies')).toContain('ReplacingMergeTree(version)');
  });

  it('can run again without changing anything', async () => {
    await runClickhouseMigrations(clickhouse, 'clickhouse');
    expect(await engineOf('order_facts')).toContain('ORDER BY (venue_id, order_id)');
  });

  it('runs the files of a folder in name order and skips other files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ch-'));
    await writeFile(join(dir, '0002_b.sql'), 'CREATE TABLE IF NOT EXISTS analytics.t_b (x UInt8) ENGINE = Memory');
    await writeFile(join(dir, '0001_a.sql'), 'CREATE DATABASE IF NOT EXISTS analytics');
    await writeFile(join(dir, 'notes.md'), 'not sql');
    expect(await runClickhouseMigrations(clickhouse, dir)).toEqual(['0001_a.sql', '0002_b.sql']);
  });
});

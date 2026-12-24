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

async function engineNameOf(table: string): Promise<string> {
  const result = await clickhouse.query({
    query: 'SELECT engine FROM system.tables WHERE database = {db:String} AND name = {table:String}',
    query_params: { db: 'analytics', table },
    format: 'JSONEachRow',
  });
  const rows = await result.json<{ engine: string }>();
  return rows[0]?.engine ?? '';
}

describe('ClickHouse migrations', () => {
  it('creates analytics.order_facts and analytics.channel_tallies as ReplacingMergeTree', async () => {
    const ran = await runClickhouseMigrations(clickhouse, 'clickhouse');
    expect(ran).toEqual([
      '0001_order_facts.sql',
      '0002_channel_tallies.sql',
      '0003_order_times.sql',
      '0004_order_lines.sql',
      '0005_item_sales_daily.sql',
      '0006_hourly_load.sql',
      '0007_order_number.sql',
      '0008_app_events.sql',
    ]);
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

describe('ClickHouse migrations for period reports', () => {
  it('adds the order times and the order lines, and the item_sales_daily and hourly_load views', async () => {
    await runClickhouseMigrations(clickhouse, 'clickhouse');
    const result = await clickhouse.query({
      query: "SELECT name FROM system.columns WHERE database = 'analytics' AND table = 'order_facts' ORDER BY position",
      format: 'JSONEachRow',
    });
    const columns = (await result.json<{ name: string }>()).map((row) => row.name);
    expect(columns).toEqual(expect.arrayContaining(['placed_at', 'pickup_at', 'ready_at', 'number']));
    expect(await engineOf('order_lines')).toContain('ReplacingMergeTree(version)');
    expect(await engineNameOf('item_sales_daily')).toBe('View');
    expect(await engineNameOf('hourly_load')).toBe('View');
  });
});

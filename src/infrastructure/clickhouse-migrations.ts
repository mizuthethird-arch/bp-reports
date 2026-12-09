import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClickHouseClient } from '@clickhouse/client';

/**
 * Runs every .sql file of the folder in name order, one statement at a time. Each statement is written
 * with IF NOT EXISTS, so running them again changes nothing. Returns the files it ran.
 */
export async function runClickhouseMigrations(client: ClickHouseClient, dir: string): Promise<string[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = await readFile(join(dir, file), 'utf8');
    const statements = sql
      .split(';')
      .map((statement) => statement.trim())
      .filter((statement) => statement !== '');
    for (const statement of statements) {
      await client.command({ query: statement });
    }
  }
  return files;
}

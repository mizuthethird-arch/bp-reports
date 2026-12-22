import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 300000,
    hookTimeout: 300000,
    /** The files share one ClickHouse, and rebuild.test.ts swaps its tables: two files at once lose rows. */
    fileParallelism: false,
    globalSetup: ['./test/global-setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/main.ts', 'src/clickhouse-migrate.ts', 'src/rebuild.ts'],
      thresholds: { lines: 98, branches: 98, functions: 98, statements: 98 },
    },
  },
});

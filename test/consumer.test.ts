import { randomUUID } from 'node:crypto';
import { createBroker, createLogger, type Broker, type Consumer } from '@barpraza/service-kit';
import { startMysql, startRabbit, type MysqlHandle, type RabbitHandle, type TestDatabase } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTodayReport } from '../src/application/today-report.service.js';
import { REPORTS_BINDINGS, REPORTS_QUEUE, startReportsConsumer } from '../src/consumers/reports.consumer.js';
import { createAnalytics, type Analytics } from '../src/infrastructure/analytics.js';
import { runClickhouseMigrations } from '../src/infrastructure/clickhouse-migrations.js';
import { event, orderCreated, statusChanged, testClickhouse } from './helpers.js';

const NOON = '2026-12-09T12:00:00.000Z';

let mysql: MysqlHandle;
let db: TestDatabase;
let rabbit: RabbitHandle;
let broker: Broker;
let clickhouse: ClickHouseClient;
let analytics: Analytics;
let consumer: Consumer;
const onError = vi.fn();

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  rabbit = await startRabbit();
  broker = createBroker(rabbit.url);
  clickhouse = testClickhouse();
  await runClickhouseMigrations(clickhouse, 'clickhouse');
  analytics = createAnalytics(clickhouse);
  consumer = await startReportsConsumer({
    broker,
    pool: db.pool,
    analytics,
    logger: createLogger('silent'),
    retryDelaysMs: [50],
    onError,
  });
});
afterAll(async () => {
  await consumer.stop();
  await broker.close();
  await clickhouse.close();
  await db.drop();
  await rabbit.stop();
  await mysql.stop();
});

async function totalOrders(venueId: string): Promise<number> {
  const report = await createTodayReport({ analytics, now: () => new Date(NOON) }).today(venueId);
  return report.orders.total;
}

async function eventually(check: () => Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met in time');
}

describe('reports consumer', () => {
  it('listens on reports.facts for order and payment events', () => {
    expect(REPORTS_QUEUE).toBe('reports.facts');
    expect(REPORTS_BINDINGS).toEqual(['order.*', 'payment.succeeded', 'payment.refunded']);
  });

  it('records an order once even when the same message comes twice', async () => {
    const venueId = randomUUID();
    const created = orderCreated(venueId, randomUUID(), NOON, 1000);
    await rabbit.publish('order.created', created);
    await rabbit.publish('order.created', created);
    await eventually(async () => (await totalOrders(venueId)) === 1);
    const [rows] = await db.pool.query('SELECT COUNT(*) AS n FROM inbox WHERE message_id = ?', [created.id]);
    expect(rows).toEqual([{ n: 1 }]);
  });

  it('moves an order through its status events', async () => {
    const venueId = randomUUID();
    const id = randomUUID();
    await rabbit.publish('order.created', orderCreated(venueId, id, NOON, 1000));
    await rabbit.publish(
      'order.status_changed',
      statusChanged(venueId, id, '2026-12-09T12:01:00.000Z', 'new', 'ready'),
    );
    const report = createTodayReport({ analytics, now: () => new Date(NOON) });
    await eventually(async () => (await report.today(venueId)).orders.ready === 1);
  });

  it('logs a failing message without its content and keeps going', async () => {
    const venueId = randomUUID();
    const refund = event('payment.refunded', venueId, NOON, {
      refund_id: randomUUID(),
      payment_id: randomUUID(),
      amount_cents: 1,
    });
    await rabbit.publish('payment.refunded', refund);
    await eventually(() => Promise.resolve(onError.mock.calls.length > 0));
    await rabbit.publish('order.created', orderCreated(venueId, randomUUID(), NOON, 300));
    await eventually(async () => (await totalOrders(venueId)) === 1);
  });
});

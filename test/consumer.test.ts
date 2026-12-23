import { randomUUID } from 'node:crypto';
import { createBroker, createLogger, type Broker, type Consumer } from '@barpraza/service-kit';
import { startMysql, startRabbit, type MysqlHandle, type RabbitHandle, type TestDatabase } from '@barpraza/testing';
import type { ClickHouseClient } from '@clickhouse/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlanning } from '../src/application/planning.service.js';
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
const logger = createLogger('silent');
const onError = vi.spyOn(logger, 'error');

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  rabbit = await startRabbit();
  broker = createBroker(rabbit.url, { declareExchanges: true });
  clickhouse = testClickhouse();
  await runClickhouseMigrations(clickhouse, 'clickhouse');
  analytics = createAnalytics(clickhouse);
  consumer = await startReportsConsumer({
    broker,
    pool: db.pool,
    analytics,
    logger,
    retryDelaysMs: [50],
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

async function publishEvent(message: { id: string; type: string }): Promise<void> {
  const channel = await broker.confirmChannel();
  channel.publish('bp.events', message.type, Buffer.from(JSON.stringify(message)), {
    persistent: true,
    messageId: message.id,
    contentType: 'application/json',
  });
  await channel.waitForConfirms();
  await channel.close();
}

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
  it('listens on reports.events for orders, payments, costs and forecasts', () => {
    expect(REPORTS_QUEUE).toBe('reports.events');
    expect(REPORTS_BINDINGS).toEqual([
      'order.*',
      'payment.succeeded',
      'payment.refunded',
      'cost.snapshot_updated',
      'forecast.updated',
    ]);
  });

  it('records an order once even when the same message comes twice', async () => {
    const venueId = randomUUID();
    const created = orderCreated(venueId, randomUUID(), NOON, 1000);
    await publishEvent(created);
    await publishEvent(created);
    await eventually(async () => (await totalOrders(venueId)) === 1);
    const [rows] = await db.pool.query('SELECT COUNT(*) AS n FROM inbox WHERE message_id = ?', [created.id]);
    expect(rows).toEqual([{ n: 1 }]);
  });

  it('moves an order through its status events', async () => {
    const venueId = randomUUID();
    const id = randomUUID();
    await publishEvent(orderCreated(venueId, id, NOON, 1000));
    await publishEvent(statusChanged(venueId, id, '2026-12-09T12:01:00.000Z', 'new', 'ready'));
    const report = createTodayReport({ analytics, now: () => new Date(NOON) });
    await eventually(async () => (await report.today(venueId)).orders.ready === 1);
  });

  it('keeps the cost of a dish and the forecast of a day', async () => {
    const venueId = randomUUID();
    const planning = createPlanning({ pool: db.pool, analytics, now: () => new Date(NOON) });
    const cost = {
      variant_id: 'v1',
      name: 'Pulpo',
      price_cents: 1100,
      vat_rate_bp: 1000,
      cost_cents: 300,
      on_menu: true,
    };
    await publishEvent({ ...event('cost.snapshot_updated', venueId, NOON, cost), producer: 'procurement' });
    const forecast = { day: '2026-12-10', weather: null, matches: [], items: [] };
    await publishEvent({ ...event('forecast.updated', venueId, NOON, forecast), producer: 'intel' });
    const today = { from: '2026-12-09', to: '2026-12-09' };
    await eventually(async () => (await planning.margins(venueId, today)).items.length === 1);
    await eventually(async () => (await planning.forecast(venueId)).generated_at === NOON);
  });

  it('takes an order sent to the kitchen with its ticket', async () => {
    const sent = event('order.items_sent', randomUUID(), NOON, {
      order_id: randomUUID(),
      item_ids: ['line-1'],
      station: 'kitchen',
      ticket: {
        number: '12',
        channel: 'table',
        table_label: '4',
        items: [{ id: 'line-1', name: 'Pulpo á feira', qty: 2, note: null }],
      },
    });
    await publishEvent(sent);
    await eventually(async () => {
      const [rows] = await db.pool.query('SELECT 1 FROM inbox WHERE message_id = ?', [sent.id]);
      return (rows as unknown[]).length === 1;
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('takes an order sent to the kitchen whose lines have modifiers', async () => {
    const sent = event('order.items_sent', randomUUID(), NOON, {
      order_id: randomUUID(),
      item_ids: ['line-1'],
      station: 'kitchen',
      ticket: {
        number: '12',
        channel: 'table',
        table_label: '4',
        items: [{ id: 'line-1', name: 'Hamburguesa', qty: 1, note: null, modifiers: ['Muy hecha', 'Queso'] }],
      },
    });
    await publishEvent(sent);
    await eventually(async () => {
      const [rows] = await db.pool.query('SELECT 1 FROM inbox WHERE message_id = ?', [sent.id]);
      return (rows as unknown[]).length === 1;
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('logs a failing message without its content and keeps going', async () => {
    const venueId = randomUUID();
    const refund = event('payment.refunded', venueId, NOON, {
      refund_id: randomUUID(),
      payment_id: randomUUID(),
      amount_cents: 1,
    });
    await publishEvent(refund);
    await eventually(() => Promise.resolve(onError.mock.calls.length > 0));
    await publishEvent(orderCreated(venueId, randomUUID(), NOON, 300));
    await eventually(async () => (await totalOrders(venueId)) === 1);
  });

  it('records an order.created with a promotion', async () => {
    const venueId = randomUUID();
    const created = orderCreated(venueId, randomUUID(), NOON, 800);
    const promoted = { ...created, data: { ...created.data, promotion_id: 'promo-1', discount_cents: 200 } };
    await publishEvent(promoted);
    await eventually(async () => (await totalOrders(venueId)) === 1);
  });
});

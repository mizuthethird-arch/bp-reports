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
import { event, orderCreated, statusChanged, testClickhouse, ticketSettled } from './helpers.js';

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

/** Takes the messages out of the dead letter queue until this one is there. */
async function deadLettered(messageId: string): Promise<boolean> {
  const channel = await broker.channel();
  try {
    let message = await channel.get(`${REPORTS_QUEUE}.dlq`, { noAck: true });
    while (message) {
      if (message.properties.messageId === messageId) return true;
      message = await channel.get(`${REPORTS_QUEUE}.dlq`, { noAck: true });
    }
    return false;
  } finally {
    await channel.close();
  }
}

describe('reports consumer', () => {
  it('listens on reports.events for orders, settled tickets, payments, costs and forecasts', () => {
    expect(REPORTS_QUEUE).toBe('reports.events');
    expect([...REPORTS_BINDINGS].sort()).toEqual([
      'cost.snapshot_updated',
      'forecast.updated',
      'order.*',
      'payment.refunded',
      'payment.succeeded',
      'ticket.settled',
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

  it('takes a settled ticket into the sales of its day', async () => {
    const venueId = randomUUID();
    const day = '2026-12-09';
    await publishEvent(
      ticketSettled(venueId, randomUUID(), NOON, { totalCents: 1850, businessDate: day, placedAt: NOON }),
    );
    await eventually(async () => (await analytics.dayTotals(venueId, day)).revenueCents === 1850);
  });

  it('changes nothing when the same settled ticket comes again after a refund', async () => {
    const venueId = randomUUID();
    const id = randomUUID();
    const paymentId = randomUUID();
    const day = '2026-12-09';
    const items = [{ variant_id: 'v-pulpo', name: 'Pulpo', qty: 2 }];
    const settled = ticketSettled(venueId, id, NOON, { totalCents: 1850, businessDate: day, placedAt: NOON, items });
    const payment = { payment_id: paymentId, order_id: id, method: 'cash', amount_cents: 1850 };
    const refund = { refund_id: randomUUID(), payment_id: paymentId, order_id: id, method: 'cash', amount_cents: 350 };
    const read = async () => ({
      orders: await analytics.ordersForExport(venueId, day, day),
      dishes: await analytics.topProducts(venueId, day, day, 5),
      paid: await analytics.paidCents(venueId, id),
    });

    await publishEvent(settled);
    await eventually(async () => (await read()).orders.length === 1);
    await publishEvent(event('payment.succeeded', venueId, NOON, payment));
    await eventually(async () => (await read()).paid === 1850);
    await publishEvent(event('payment.refunded', venueId, NOON, refund));
    await eventually(async () => (await read()).paid === 1500);
    const before = await read();
    expect(before).toMatchObject({ orders: [{ totalCents: 1850 }], dishes: [{ variantId: 'v-pulpo', qty: 2 }] });

    await publishEvent(settled);
    const marker = randomUUID();
    await publishEvent(orderCreated(marker, randomUUID(), NOON, 100));
    await eventually(async () => (await totalOrders(marker)) === 1);
    expect(await read()).toEqual(before);
    const [rows] = await db.pool.query('SELECT COUNT(*) AS n FROM inbox WHERE message_id = ?', [settled.id]);
    expect(rows).toEqual([{ n: 1 }]);
  });

  it.each(['2026-02-30', '26-12-2026', '2026-12-9'])(
    'refuses a settled ticket of the day %s and takes the next one',
    async (businessDate) => {
      const venueId = randomUUID();
      const badId = randomUUID();
      const bad = ticketSettled(venueId, badId, NOON, { totalCents: 900, businessDate, placedAt: NOON });
      await publishEvent(bad);
      await eventually(() => deadLettered(bad.id));
      const good = { totalCents: 700, businessDate: '2026-12-09', placedAt: NOON };
      await publishEvent(ticketSettled(venueId, randomUUID(), NOON, good));
      await eventually(async () => (await analytics.dayTotals(venueId, '2026-12-09')).revenueCents === 700);
      expect(await analytics.ordersForExport(venueId, '2026-01-01', '2026-12-31')).toHaveLength(1);
      const [rows] = await db.pool.query('SELECT 1 FROM order_states WHERE order_id = ?', [badId]);
      expect(rows).toEqual([]);
    },
  );
});

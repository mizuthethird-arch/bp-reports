import type { ClickHouseClient } from '@clickhouse/client';
import type { OrderFact } from '../domain/order-fact.js';

/** The day's counts of one venue, read from analytics.order_facts. */
export interface DayTotals {
  total: number;
  new: number;
  inProgress: number;
  ready: number;
  collected: number;
  cancelled: number;
  revenueCents: number;
  appSalesCents: number;
  billed: number;
}

export interface ChannelSplit {
  daysWithTallies: number;
  whatsappOrders: number;
  appOrders: number;
}

export interface Analytics {
  writeFact(fact: OrderFact): Promise<void>;
  dayTotals(venueId: string, date: string): Promise<DayTotals>;
  /** App orders against WhatsApp tallies between from and to, both included. */
  channelSplit(venueId: string, from: string, to: string): Promise<ChannelSplit>;
  writeTally(venueId: string, date: string, channel: string, count: number): Promise<void>;
  paidCents(venueId: string, orderId: string): Promise<number>;
}

const TOTALS_SQL = `
SELECT count() AS total,
       countIf(status = 'new') AS new,
       countIf(status = 'preparing') AS in_progress,
       countIf(status = 'ready') AS ready,
       countIf(status = 'collected') AS collected,
       countIf(status = 'cancelled') AS cancelled,
       sumIf(total_cents, status != 'cancelled') AS revenue,
       sumIf(total_cents, status != 'cancelled' AND channel = 'app') AS app_sales,
       countIf(status != 'cancelled') AS billed
  FROM analytics.order_facts FINAL
 WHERE venue_id = {venue:String} AND business_date = {date:Date}`;

const TALLIES_SQL = `
SELECT uniqExact(business_date) AS days, sum(count) AS orders
  FROM analytics.channel_tallies FINAL
 WHERE venue_id = {venue:String} AND channel = 'whatsapp'
   AND business_date BETWEEN {from:Date} AND {to:Date}`;

const APP_ORDERS_SQL = `
SELECT countIf(status != 'cancelled' AND channel = 'app') AS orders
  FROM analytics.order_facts FINAL
 WHERE venue_id = {venue:String} AND business_date BETWEEN {from:Date} AND {to:Date}`;

const PAID_SQL = `
SELECT paid_cents FROM analytics.order_facts FINAL
 WHERE venue_id = {venue:String} AND order_id = {order:String}`;

type Row = Record<string, string | number>;

/** Reads and writes the analytics tables in ClickHouse. */
export function createAnalytics(client: ClickHouseClient): Analytics {
  async function rows(query: string, params: Record<string, string>): Promise<Row[]> {
    const result = await client.query({ query, query_params: params, format: 'JSONEachRow' });
    return result.json<Row>();
  }

  async function insert(table: string, values: Row[]): Promise<void> {
    await client.insert({
      table,
      values,
      format: 'JSONEachRow',
      clickhouse_settings: { date_time_input_format: 'best_effort' },
    });
  }

  return {
    async writeFact(fact) {
      await insert('analytics.order_facts', [
        {
          venue_id: fact.venueId,
          order_id: fact.orderId,
          business_date: fact.businessDate,
          channel: fact.channel,
          status: fact.status,
          total_cents: fact.totalCents,
          paid_cents: fact.paidCents,
          version: fact.version,
        },
      ]);
    },

    async dayTotals(venueId, date) {
      const row = (await rows(TOTALS_SQL, { venue: venueId, date }))[0] as Row;
      return {
        total: Number(row['total']),
        new: Number(row['new']),
        inProgress: Number(row['in_progress']),
        ready: Number(row['ready']),
        collected: Number(row['collected']),
        cancelled: Number(row['cancelled']),
        revenueCents: Number(row['revenue']),
        appSalesCents: Number(row['app_sales']),
        billed: Number(row['billed']),
      };
    },

    async channelSplit(venueId, from, to) {
      const params = { venue: venueId, from, to };
      const tallies = (await rows(TALLIES_SQL, params))[0] as Row;
      const app = (await rows(APP_ORDERS_SQL, params))[0] as Row;
      return {
        daysWithTallies: Number(tallies['days']),
        whatsappOrders: Number(tallies['orders']),
        appOrders: Number(app['orders']),
      };
    },

    async writeTally(venueId, date, channel, count) {
      await insert('analytics.channel_tallies', [
        { venue_id: venueId, business_date: date, channel, count, version: new Date().toISOString() },
      ]);
    },

    async paidCents(venueId, orderId) {
      const [row] = await rows(PAID_SQL, { venue: venueId, order: orderId });
      return row ? Number(row['paid_cents']) : 0;
    },
  };
}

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

/** Counts of a period, cancelled orders included in total. */
export interface PeriodTotals {
  total: number;
  cancelled: number;
  revenueCents: number;
  billed: number;
  wasReady: number;
  readyOnTime: number;
}

export interface DayCount {
  businessDate: string;
  app: number;
  other: number;
}

/** One order as the orders export lists it. */
export interface OrderLineOut {
  number: number;
  businessDate: string;
  placedAt: string;
  channel: string;
  status: string;
  totalCents: number;
}

export interface DayTally {
  businessDate: string;
  count: number;
}

export interface ProductCount {
  variantId: string;
  name: string;
  qty: number;
}

export interface DaySale {
  day: string;
  variant_id: string;
  name: string;
  qty: number;
}

export interface HourCount {
  hour: number;
  orders: number;
  late: number;
}

export interface OrderLine {
  variant_id: string;
  name: string;
  qty: number;
}

/** One step of the funnel of the public web. */
export interface AppEvent {
  venue_id: string;
  name: string;
  page: string;
  lang: string;
  at: Date;
}

/** The live tables, or the copies a rebuild fills. */
export type Target = 'live' | 'shadow';

const FACTS = { live: 'analytics.order_facts', shadow: 'analytics.order_facts_rebuild' };
const LINES = { live: 'analytics.order_lines', shadow: 'analytics.order_lines_rebuild' };

export interface Analytics {
  writeAppEvent(event: AppEvent): Promise<void>;
  writeLines(fact: OrderFact, lines: OrderLine[], target?: Target): Promise<void>;
  /** Empty copies of order_facts and order_lines that a rebuild fills before it swaps them in. */
  createShadow(): Promise<void>;
  /** Swaps the filled copies with the live tables; the old live tables are then the copies. */
  swapShadow(): Promise<void>;
  /** Copies into the live order_lines the lines the copies hold for these orders. */
  copyShadowLines(orderIds: string[]): Promise<void>;
  dropShadow(): Promise<void>;
  periodTotals(venueId: string, from: string, to: string): Promise<PeriodTotals>;
  /** Billed orders per day; days without orders are left out. */
  ordersByDay(venueId: string, from: string, to: string): Promise<DayCount[]>;
  ordersForExport(venueId: string, from: string, to: string): Promise<OrderLineOut[]>;
  /** WhatsApp counts entered between from and to; days without one are left out. */
  whatsappTallies(venueId: string, from: string, to: string): Promise<DayTally[]>;
  topProducts(venueId: string, from: string, to: string, limit: number): Promise<ProductCount[]>;
  /** Units sold of each dish on each day; days without sales are left out. */
  itemSales(venueId: string, from: string, to: string): Promise<DaySale[]>;
  /** Billed orders per Madrid hour; hours without orders are left out. */
  hourlyLoad(venueId: string, from: string, to: string): Promise<HourCount[]>;
  writeFact(fact: OrderFact, target?: Target): Promise<void>;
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

const PERIOD_SQL = `
SELECT count() AS total,
       countIf(status = 'cancelled') AS cancelled,
       sumIf(total_cents, status != 'cancelled') AS revenue,
       countIf(status != 'cancelled') AS billed,
       countIf(ready_at IS NOT NULL AND pickup_at IS NOT NULL) AS was_ready,
       countIf(ready_at IS NOT NULL AND pickup_at IS NOT NULL AND ready_at <= pickup_at) AS on_time
  FROM analytics.order_facts FINAL
 WHERE venue_id = {venue:String} AND business_date BETWEEN {from:Date} AND {to:Date}`;

const BY_DAY_SQL = `
SELECT toString(business_date) AS day, countIf(channel = 'app') AS app, countIf(channel != 'app') AS other
  FROM analytics.order_facts FINAL
 WHERE venue_id = {venue:String} AND business_date BETWEEN {from:Date} AND {to:Date} AND status != 'cancelled'
 GROUP BY business_date`;

const ORDERS_OUT_SQL = `
SELECT number, toString(business_date) AS day,
       ifNull(formatDateTime(placed_at, '%Y-%m-%dT%H:%i:%S.000Z', 'UTC'), '') AS placed,
       channel, status, total_cents
  FROM analytics.order_facts FINAL
 WHERE venue_id = {venue:String} AND business_date BETWEEN {from:Date} AND {to:Date}
 ORDER BY business_date, placed_at, number`;

const DAY_TALLIES_SQL = `
SELECT toString(business_date) AS day, count
  FROM analytics.channel_tallies FINAL
 WHERE venue_id = {venue:String} AND channel = 'whatsapp' AND business_date BETWEEN {from:Date} AND {to:Date}`;

const TOP_SQL = `
SELECT variant_id, any(name) AS name, sum(qty) AS qty
  FROM analytics.item_sales_daily
 WHERE venue_id = {venue:String} AND business_date BETWEEN {from:Date} AND {to:Date}
 GROUP BY variant_id
 ORDER BY qty DESC, variant_id
 LIMIT {limit:UInt32}`;

const ITEM_SALES_SQL = `
SELECT toString(business_date) AS day, variant_id, name, qty
  FROM analytics.item_sales_daily
 WHERE venue_id = {venue:String} AND business_date BETWEEN {from:Date} AND {to:Date}
 ORDER BY day, variant_id`;

const HOURS_SQL = `
SELECT hour, sum(orders) AS orders, sum(late) AS late
  FROM analytics.hourly_load
 WHERE venue_id = {venue:String} AND business_date BETWEEN {from:Date} AND {to:Date}
 GROUP BY hour`;

const PAID_SQL = `
SELECT paid_cents FROM analytics.order_facts FINAL
 WHERE venue_id = {venue:String} AND order_id = {order:String}`;

type Row = Record<string, string | number | null>;

/** One line per variant: an order that lists a variant twice counts both quantities. */
function sumByVariant(lines: OrderLine[]): OrderLine[] {
  const byVariant = new Map<string, OrderLine>();
  for (const line of lines) {
    const seen = byVariant.get(line.variant_id);
    byVariant.set(line.variant_id, seen ? { ...seen, qty: seen.qty + line.qty } : line);
  }
  return [...byVariant.values()];
}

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
    writeAppEvent: (event) => insert('analytics.app_events', [{ ...event, at: event.at.toISOString() }]),

    async writeFact(fact, target = 'live') {
      await insert(FACTS[target], [
        {
          venue_id: fact.venueId,
          order_id: fact.orderId,
          business_date: fact.businessDate,
          channel: fact.channel,
          status: fact.status,
          total_cents: fact.totalCents,
          paid_cents: fact.paidCents,
          version: fact.version,
          placed_at: fact.placedAt || null,
          pickup_at: fact.pickupAt || null,
          ready_at: fact.readyAt || null,
          number: fact.number,
        },
      ]);
    },

    async writeLines(fact, lines, target = 'live') {
      if (lines.length === 0) return;
      await insert(
        LINES[target],
        sumByVariant(lines).map((line) => ({
          venue_id: fact.venueId,
          order_id: fact.orderId,
          business_date: fact.businessDate,
          variant_id: line.variant_id,
          name: line.name,
          qty: line.qty,
          version: fact.version,
        })),
      );
    },

    async createShadow() {
      for (const target of [FACTS, LINES]) {
        await client.command({ query: `DROP TABLE IF EXISTS ${target.shadow}` });
        await client.command({ query: `CREATE TABLE ${target.shadow} AS ${target.live}` });
      }
    },

    async swapShadow() {
      for (const target of [FACTS, LINES]) {
        await client.command({ query: `EXCHANGE TABLES ${target.shadow} AND ${target.live}` });
      }
    },

    async copyShadowLines(orderIds) {
      if (orderIds.length === 0) return;
      await client.command({
        query: `INSERT INTO ${LINES.live} SELECT * FROM ${LINES.shadow} FINAL WHERE order_id IN {ids:Array(String)}`,
        query_params: { ids: orderIds },
      });
    },

    async dropShadow() {
      for (const target of [FACTS, LINES]) {
        await client.command({ query: `DROP TABLE IF EXISTS ${target.shadow}` });
      }
    },

    async periodTotals(venueId, from, to) {
      const row = (await rows(PERIOD_SQL, { venue: venueId, from, to }))[0] as Row;
      return {
        total: Number(row['total']),
        cancelled: Number(row['cancelled']),
        revenueCents: Number(row['revenue']),
        billed: Number(row['billed']),
        wasReady: Number(row['was_ready']),
        readyOnTime: Number(row['on_time']),
      };
    },

    async ordersByDay(venueId, from, to) {
      const found = await rows(BY_DAY_SQL, { venue: venueId, from, to });
      return found.map((row) => ({
        businessDate: String(row['day']),
        app: Number(row['app']),
        other: Number(row['other']),
      }));
    },

    async ordersForExport(venueId, from, to) {
      const found = await rows(ORDERS_OUT_SQL, { venue: venueId, from, to });
      return found.map((row) => ({
        number: Number(row['number']),
        businessDate: String(row['day']),
        placedAt: String(row['placed']),
        channel: String(row['channel']),
        status: String(row['status']),
        totalCents: Number(row['total_cents']),
      }));
    },

    async whatsappTallies(venueId, from, to) {
      const found = await rows(DAY_TALLIES_SQL, { venue: venueId, from, to });
      return found.map((row) => ({ businessDate: String(row['day']), count: Number(row['count']) }));
    },

    async topProducts(venueId, from, to, limit) {
      const found = await rows(TOP_SQL, { venue: venueId, from, to, limit: String(limit) });
      return found.map((row) => ({
        variantId: String(row['variant_id']),
        name: String(row['name']),
        qty: Number(row['qty']),
      }));
    },

    async itemSales(venueId, from, to) {
      const found = await rows(ITEM_SALES_SQL, { venue: venueId, from, to });
      return found.map((row) => ({
        day: String(row['day']),
        variant_id: String(row['variant_id']),
        name: String(row['name']),
        qty: Number(row['qty']),
      }));
    },

    async hourlyLoad(venueId, from, to) {
      const found = await rows(HOURS_SQL, { venue: venueId, from, to });
      return found.map((row) => ({
        hour: Number(row['hour']),
        orders: Number(row['orders']),
        late: Number(row['late']),
      }));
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

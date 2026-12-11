import { datesBetween, type Period } from '../domain/period.js';
import type { Analytics } from '../infrastructure/analytics.js';

const TOP_PRODUCTS = 10;
const HOURS_A_DAY = 24;

export interface PeriodSummary extends Period {
  orders: number;
  cancelled: number;
  revenue_cents: number;
  average_ticket_cents: number | null;
  on_time_pct: number | null;
}

export interface OrdersByDay extends Period {
  days: { business_date: string; app: number; bar_and_table: number; total: number; whatsapp: number | null }[];
}

export interface TopProducts extends Period {
  products: { variant_id: string; name: string; qty: number }[];
}

export interface PeakHours extends Period {
  hours: { hour: number; orders: number; late: number }[];
}

export interface ChannelTally {
  business_date: string;
  channel: 'whatsapp';
  count: number;
}

export interface PeriodReports {
  summary(venueId: string, period: Period): Promise<PeriodSummary>;
  ordersByDay(venueId: string, period: Period): Promise<OrdersByDay>;
  topProducts(venueId: string, period: Period): Promise<TopProducts>;
  peakHours(venueId: string, period: Period): Promise<PeakHours>;
  saveTally(venueId: string, businessDate: string, count: number): Promise<ChannelTally>;
}

export interface PeriodReportsDeps {
  analytics: Analytics;
}

function share(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round((100 * part) / whole);
}

/** The Informes numbers of a venue for any period, read from ClickHouse, and the WhatsApp count of a day. */
export function createPeriodReports(deps: PeriodReportsDeps): PeriodReports {
  const { analytics } = deps;
  return {
    async summary(venueId, period) {
      const totals = await analytics.periodTotals(venueId, period.from, period.to);
      return {
        ...period,
        orders: totals.total,
        cancelled: totals.cancelled,
        revenue_cents: totals.revenueCents,
        average_ticket_cents: totals.billed === 0 ? null : Math.round(totals.revenueCents / totals.billed),
        on_time_pct: share(totals.readyOnTime, totals.wasReady),
      };
    },

    async ordersByDay(venueId, period) {
      const counts = await analytics.ordersByDay(venueId, period.from, period.to);
      const tallies = await analytics.whatsappTallies(venueId, period.from, period.to);
      const days = datesBetween(period).map((date) => {
        const found = counts.find((count) => count.businessDate === date);
        const app = found?.app ?? 0;
        const other = found?.other ?? 0;
        const tally = tallies.find((item) => item.businessDate === date);
        return { business_date: date, app, bar_and_table: other, total: app + other, whatsapp: tally?.count ?? null };
      });
      return { ...period, days };
    },

    async topProducts(venueId, period) {
      const found = await analytics.topProducts(venueId, period.from, period.to, TOP_PRODUCTS);
      const products = found.map((item) => ({ variant_id: item.variantId, name: item.name, qty: item.qty }));
      return { ...period, products };
    },

    async peakHours(venueId, period) {
      const counts = await analytics.hourlyLoad(venueId, period.from, period.to);
      const hours = Array.from({ length: HOURS_A_DAY }, (_, hour) => {
        const found = counts.find((count) => count.hour === hour);
        return { hour, orders: found?.orders ?? 0, late: found?.late ?? 0 };
      });
      return { ...period, hours };
    },

    async saveTally(venueId, businessDate, count) {
      await analytics.writeTally(venueId, businessDate, 'whatsapp', count);
      return { business_date: businessDate, channel: 'whatsapp', count };
    },
  };
}

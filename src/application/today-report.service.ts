import { businessDate, shiftDate } from '../domain/business-clock.js';
import type { Analytics } from '../infrastructure/analytics.js';

const TALLY_DAYS_NEEDED = 7;

export interface TodayReport {
  business_date: string;
  orders: { total: number; new: number; in_progress: number; ready: number; collected: number; cancelled: number };
  /** Billed orders only: cancelled orders are left out. */
  revenue_cents: number;
  app_sales_cents: number;
  average_ticket_cents: number | null;
  /** Pending until the WhatsApp count was entered on each of the last 7 days. */
  app_vs_whatsapp: { status: 'pending' | 'ready'; days_with_tallies: number; days_needed: number };
}

export interface TodayReportService {
  today(venueId: string): Promise<TodayReport>;
}

export interface TodayReportDeps {
  analytics: Analytics;
  now: () => Date;
}

/** The business day's counts and sales of a venue, from analytics.order_facts. */
export function createTodayReport(deps: TodayReportDeps): TodayReportService {
  return {
    async today(venueId) {
      const date = businessDate(deps.now());
      const totals = await deps.analytics.dayTotals(venueId, date);
      const from = shiftDate(date, 1 - TALLY_DAYS_NEEDED);
      const days = await deps.analytics.daysWithTallies(venueId, 'whatsapp', from, date);
      return {
        business_date: date,
        orders: {
          total: totals.total,
          new: totals.new,
          in_progress: totals.inProgress,
          ready: totals.ready,
          collected: totals.collected,
          cancelled: totals.cancelled,
        },
        revenue_cents: totals.revenueCents,
        app_sales_cents: totals.appSalesCents,
        average_ticket_cents: totals.billed === 0 ? null : Math.round(totals.revenueCents / totals.billed),
        app_vs_whatsapp: {
          status: days >= TALLY_DAYS_NEEDED ? 'ready' : 'pending',
          days_with_tallies: days,
          days_needed: TALLY_DAYS_NEEDED,
        },
      };
    },
  };
}

import { ordersRows, peakHoursRows, productsRows } from '../domain/export-rows.js';
import type { Period } from '../domain/period.js';
import type { Analytics } from '../infrastructure/analytics.js';
import type { ExportReady, OpsExports } from '../infrastructure/ops-exports.js';
import type { PeriodReports } from './period-reports.service.js';

export type ExportKind = 'orders' | 'products' | 'peak_hours';

export interface ExportRequester {
  venueId: string;
  staffId: string;
}

export interface ExportsService {
  create(staff: ExportRequester, kind: ExportKind, period: Period): Promise<ExportReady>;
}

export interface ExportsDeps {
  analytics: Analytics;
  periods: PeriodReports;
  ops: OpsExports;
}

/** Builds the rows of one report for a period and has ops store them as a CSV. */
export function createExports(deps: ExportsDeps): ExportsService {
  async function rowsOf(venueId: string, kind: ExportKind, period: Period): Promise<string[][]> {
    if (kind === 'orders') {
      return ordersRows(await deps.analytics.ordersForExport(venueId, period.from, period.to));
    }
    if (kind === 'products') {
      return productsRows((await deps.periods.topProducts(venueId, period)).products);
    }
    return peakHoursRows((await deps.periods.peakHours(venueId, period)).hours);
  }

  return {
    async create(staff, kind, period) {
      const rows = await rowsOf(staff.venueId, kind, period);
      return deps.ops.store({
        venue_id: staff.venueId,
        kind: kind === 'orders' ? 'orders' : 'reports',
        requested_by: staff.staffId,
        rows,
      });
    },
  };
}

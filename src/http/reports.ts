import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { TodayReportService } from '../application/today-report.service.js';

export interface ReportsRoutesDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  report: TodayReportService;
}

/** GET /api/v1/reports/today: today's counts and sales of the staff member's venue. Never cached. */
export function registerReportsRoutes(app: Express, deps: ReportsRoutesDeps): void {
  app.get('/api/v1/reports/today', deps.auth.requireStaff('reports.view'), async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const staff = res.locals.staff as StaffIdentity;
    res.json(await deps.report.today(staff.venueId));
  });
}

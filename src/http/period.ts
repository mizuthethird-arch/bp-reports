import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { PeriodReports } from '../application/period-reports.service.js';
import { businessDate } from '../domain/business-clock.js';
import { isDate, readPeriod, type Period } from '../domain/period.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

export interface PeriodRoutesDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  periods: PeriodReports;
  now: () => Date;
  csrf: CsrfOptions;
}

type PeriodReader = (venueId: string, period: Period) => Promise<unknown>;

const tally = z
  .object({
    business_date: z.string().refine(isDate),
    channel: z.literal('whatsapp'),
    count: z.number().int().min(0).max(10_000),
  })
  .strict();

function refuse(res: Response, code: string, message: string): void {
  res.status(422).json({ error: { code, message } });
}

/** The Informes routes: KPIs, orders by day, top products and peak hours of a period, and the WhatsApp count. */
export function registerPeriodRoutes(app: Express, deps: PeriodRoutesDeps): void {
  const canView = deps.auth.requireStaff('reports.view');

  function periodRoute(path: string, read: PeriodReader): void {
    app.get(path, canView, async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      const parsed = readPeriod(req.query);
      if (!parsed.ok) {
        refuse(res, parsed.code, 'from and to must be dates, from not after to, at most 366 days');
        return;
      }
      const staff = res.locals.staff as StaffIdentity;
      res.json(await read(staff.venueId, parsed.period));
    });
  }

  periodRoute('/api/v1/reports/summary', deps.periods.summary);
  periodRoute('/api/v1/reports/orders-by-day', deps.periods.ordersByDay);
  periodRoute('/api/v1/reports/top-products', deps.periods.topProducts);
  periodRoute('/api/v1/reports/peak-hours', deps.periods.peakHours);

  app.put('/api/v1/reports/channel-tallies', canView, requireCsrf(deps.csrf), async (req, res) => {
    const parsed = tally.safeParse(req.body);
    if (!parsed.success || parsed.data.business_date > businessDate(deps.now())) {
      refuse(res, 'validation_error', 'A past or current business date and a count from 0 to 10000');
      return;
    }
    const staff = res.locals.staff as StaffIdentity;
    res.json(await deps.periods.saveTally(staff.venueId, parsed.data.business_date, parsed.data.count));
  });
}

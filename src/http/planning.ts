import { AppError, type createAuth, type StaffIdentity } from '@barpraza/service-kit';
import type { Express, NextFunction, Request, Response } from 'express';
import type { Planning } from '../application/planning.service.js';
import { isDate, readPeriod, type Period } from '../domain/period.js';

export interface PlanningRoutesDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireService'>;
  planning: Planning;
  /** The venue the internal routes answer for. */
  venueId: string;
}

function refuse(res: Response, code: string, message: string): void {
  res.status(422).json({ error: { code, message } });
}

/** /internal/* is for services on the compose network only: a request that carries a browser cookie is refused. */
function refuseCookies(req: Request, _res: Response, next: NextFunction): void {
  if (req.headers.cookie) throw new AppError('forbidden', 'Forbidden');
  next();
}

function periodOf(req: Request, res: Response): Period | null {
  const parsed = readPeriod(req.query);
  if (parsed.ok) return parsed.period;
  refuse(res, parsed.code, 'from and to must be dates, from not after to, at most 366 days');
  return null;
}

/** The margins and the prep list for the panel, and the units sold by day for bp-intel. */
export function registerPlanningRoutes(app: Express, { auth, planning, venueId }: PlanningRoutesDeps): void {
  const canView = auth.requireStaff('reports.view');

  app.get('/api/v1/reports/margins', canView, async (req, res) => {
    const period = periodOf(req, res);
    if (period === null) return;
    const staff = res.locals.staff as StaffIdentity;
    res.setHeader('Cache-Control', 'no-store');
    res.json(await planning.margins(staff.venueId, period));
  });

  app.get('/api/v1/reports/forecast', canView, async (req, res) => {
    const { day } = req.query;
    if (day !== undefined && !isDate(day)) {
      refuse(res, 'validation_error', 'day must be a date');
      return;
    }
    const staff = res.locals.staff as StaffIdentity;
    res.setHeader('Cache-Control', 'no-store');
    res.json(await planning.forecast(staff.venueId, day));
  });

  app.get('/internal/item-sales', refuseCookies, auth.requireService('sales.read'), async (req, res) => {
    const period = periodOf(req, res);
    if (period === null) return;
    res.json({ items: await planning.itemSales(venueId, period) });
  });
}

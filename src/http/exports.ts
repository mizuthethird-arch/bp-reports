import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import type { ExportsService } from '../application/exports.service.js';
import { readPeriod } from '../domain/period.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

export interface ExportsRoutesDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  exports: ExportsService;
  csrf: CsrfOptions;
}

const exportBody = z
  .object({ kind: z.enum(['orders', 'products', 'peak_hours']), from: z.unknown(), to: z.unknown() })
  .strict();

/** POST /api/v1/exports: the CSV of one report for a period, stored by ops, with its download link. */
export function registerExportsRoutes(app: Express, deps: ExportsRoutesDeps): void {
  app.post('/api/v1/exports', deps.auth.requireStaff('reports.view'), requireCsrf(deps.csrf), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const period = readPeriod({ ...(req.body as Record<string, unknown>) });
    if (!period.ok) {
      res.status(422).json({ error: { code: period.code, message: 'A period of at most 366 days' } });
      return;
    }
    const body = exportBody.safeParse(req.body);
    if (!body.success) {
      res
        .status(422)
        .json({ error: { code: 'validation_error', message: 'A report kind: orders, products or peak_hours' } });
      return;
    }
    const staff = res.locals.staff as StaffIdentity;
    try {
      const ready = await deps.exports.create(
        { venueId: staff.venueId, staffId: staff.userId },
        body.data.kind,
        period.period,
      );
      res.status(201).json(ready);
    } catch {
      res.status(503).json({ error: { code: 'unavailable', message: 'The export could not be stored' } });
    }
  });
}

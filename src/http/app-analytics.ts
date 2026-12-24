import { metrics } from '@opentelemetry/api';
import type { Express, RequestHandler, Response } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import { cleanText } from '../domain/browser-error.js';
import type { Analytics } from '../infrastructure/analytics.js';

const EVENT_MAX_BYTES = 1024;
const ERROR_MAX_BYTES = 4096;

const page = z
  .string()
  .max(100)
  .regex(/^\/[a-z0-9/-]*$/);
const eventInput = z.strictObject({
  name: z.enum(['page_view', 'menu_view', 'product_view', 'cart_add', 'checkout_start', 'order_placed']),
  page,
  lang: z.enum(['es', 'gl', 'en', 'pt']),
});
const errorInput = z.strictObject({
  app: z.enum(['public', 'panel']),
  message: z.string().min(1).max(300),
  stack: z.string().max(3000).optional(),
  page,
});

export interface AppAnalyticsRoutesDeps {
  appEvents: Pick<Analytics, 'writeAppEvent'>;
  logger: Logger;
  venueId: string;
  now: () => Date;
  /** Limits per client address. */
  analyticsLimits: { events: RequestHandler; errors: RequestHandler };
}

function read<T>(schema: z.ZodType<T>, body: unknown, maxBytes: number, res: Response): T | null {
  const refuse = (status: number, code: string, message: string) => {
    res.status(status).json({ error: { code, message } });
    return null;
  };
  if (Buffer.byteLength(JSON.stringify(body ?? null)) > maxBytes)
    return refuse(413, 'too_large', 'The body is too big');
  const input = schema.safeParse(body);
  return input.success ? input.data : refuse(422, 'validation_error', 'The body does not match the contract');
}

/** What the browsers send: the steps of the funnel and the errors. Without cookies, addresses or anything about the person. */
export function registerAppAnalyticsRoutes(app: Express, deps: AppAnalyticsRoutesDeps): void {
  const meter = metrics.getMeter('bp-reports');
  const events = meter.createCounter('bp.app.events', { description: 'Steps of the funnel of the public web' });
  const errors = meter.createCounter('bp.app.errors', { description: 'Errors of the browsers' });

  app.post('/api/v1/analytics/events', deps.analyticsLimits.events, async (req, res) => {
    const event = read(eventInput, req.body, EVENT_MAX_BYTES, res);
    if (event === null) return;
    events.add(1, { name: event.name, lang: event.lang });
    await deps.appEvents.writeAppEvent({ venue_id: deps.venueId, ...event, at: deps.now() });
    res.status(204).end();
  });

  app.post('/api/v1/analytics/errors', deps.analyticsLimits.errors, (req, res) => {
    const error = read(errorInput, req.body, ERROR_MAX_BYTES, res);
    if (error === null) return;
    errors.add(1, { app: error.app });
    const { message, stack = '' } = error;
    deps.logger.error(
      { app: error.app, page: error.page, message: cleanText(message), stack: cleanText(stack) },
      'browser error',
    );
    res.status(204).end();
  });
}

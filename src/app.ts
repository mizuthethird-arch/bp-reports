import { createService, pingBroker, type Broker } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerAppAnalyticsRoutes, type AppAnalyticsRoutesDeps } from './http/app-analytics.js';
import { registerExportsRoutes, type ExportsRoutesDeps } from './http/exports.js';
import { registerPeriodRoutes, type PeriodRoutesDeps } from './http/period.js';
import { registerPlanningRoutes, type PlanningRoutesDeps } from './http/planning.js';
import { registerReportsRoutes, type ReportsRoutesDeps } from './http/reports.js';

export interface AppDeps
  extends ReportsRoutesDeps, PeriodRoutesDeps, ExportsRoutesDeps, PlanningRoutesDeps, AppAnalyticsRoutesDeps {
  auth: PlanningRoutesDeps['auth'];
  serviceName: string;
  broker: Broker;
  logger: Logger;
  /** Readiness of MySQL and ClickHouse. */
  ping: () => Promise<boolean>;
}

/** Builds bp-reports: the health routes of service-kit (/readyz checks MySQL, ClickHouse and RabbitMQ) the report routes and what the browsers send. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: deps.ping,
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerReportsRoutes(app, deps);
      registerPeriodRoutes(app, deps);
      registerExportsRoutes(app, deps);
      registerPlanningRoutes(app, deps);
      registerAppAnalyticsRoutes(app, deps);
    },
  });
}

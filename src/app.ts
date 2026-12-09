import { createService, pingBroker, type Broker } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerReportsRoutes, type ReportsRoutesDeps } from './http/reports.js';

export interface AppDeps extends ReportsRoutesDeps {
  serviceName: string;
  broker: Broker;
  logger: Logger;
  /** Readiness of MySQL and ClickHouse. */
  ping: () => Promise<boolean>;
}

/** Builds bp-reports: the health routes of service-kit (/readyz checks MySQL, ClickHouse and RabbitMQ) and the report routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: deps.ping,
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => registerReportsRoutes(app, deps),
  });
}

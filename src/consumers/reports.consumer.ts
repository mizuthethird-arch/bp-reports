import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { Logger } from 'pino';
import { createFactsService } from '../application/facts.service.js';
import { recordPlanning } from '../application/planning.service.js';
import type { Analytics } from '../infrastructure/analytics.js';

export const REPORTS_QUEUE = 'reports.events';
export const REPORTS_BINDINGS = [
  'order.*',
  'ticket.settled',
  'payment.succeeded',
  'payment.refunded',
  'cost.snapshot_updated',
  'forecast.updated',
];

export interface ReportsConsumerOptions {
  broker: Broker;
  pool: DbPool;
  analytics: Analytics;
  logger: Logger;
  /** Wait before each retry; the message goes to the DLQ after one more failure. */
  retryDelaysMs: number[];
}

/** Starts the consumer on reports.events: each event is applied once, deduplicated by the MySQL inbox. */
export async function startReportsConsumer(options: ReportsConsumerOptions): Promise<Consumer> {
  const facts = createFactsService({ analytics: options.analytics });
  const logError = (error: unknown): void => {
    options.logger.error({ errorName: (error as Error).name }, 'reports consumer error');
  };
  return consume({
    broker: options.broker,
    pool: options.pool,
    queue: REPORTS_QUEUE,
    bindings: REPORTS_BINDINGS,
    handler: async (event, tx) => {
      await facts.record(event, tx);
      await recordPlanning(event, tx);
    },
    retryDelaysMs: options.retryDelaysMs,
    onError: logError,
  });
}

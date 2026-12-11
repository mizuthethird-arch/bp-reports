import { z } from 'zod';

const TIMEOUT_MS = 30_000;
const PAGE_SIZE = 500;

const entrySchema = z.object({
  order_id: z.string(),
  venue_id: z.string(),
  number: z.string(),
  business_date: z.string(),
  channel: z.string(),
  status: z.string(),
  total_cents: z.number(),
  placed_at: z.string(),
  pickup_at: z.string().nullable(),
  ready_at: z.string().nullable(),
  items: z.array(z.object({ variant_id: z.string(), name: z.string(), qty: z.number() })),
});

const pageSchema = z.object({ orders: z.array(entrySchema), next_cursor: z.string().nullable() });

export type HistoryEntry = z.infer<typeof entrySchema>;
export type HistoryPage = z.infer<typeof pageSchema>;

export interface OrderingHistory {
  page(after: string | null): Promise<HistoryPage>;
}

export interface OrderingHistoryOptions {
  orderingUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

/** Reads every order with its lines from bp-ordering, one page at a time, with an orders.history service token. */
export function createOrderingHistory(options: OrderingHistoryOptions): OrderingHistory {
  return {
    async page(after) {
      const token = await options.getServiceToken('orders.history');
      const query =
        after === null ? `limit=${String(PAGE_SIZE)}` : `limit=${String(PAGE_SIZE)}&after=${encodeURIComponent(after)}`;
      const response = await fetch(`${options.orderingUrl}/internal/orders/history?${query}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`order history request failed: ${String(response.status)}`);
      return pageSchema.parse(await response.json());
    },
  };
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOrderingHistory } from '../src/infrastructure/ordering-history.js';

const PAGE = { orders: [], next_cursor: null };
const getServiceToken = vi.fn(() => Promise.resolve('svc'));
const client = createOrderingHistory({ orderingUrl: 'http://ordering:3000', getServiceToken });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createOrderingHistory', () => {
  it('reads a page with an orders.history token, from the start or after a cursor', async () => {
    const fetcher = vi.fn(() => Promise.resolve(Response.json(PAGE)));
    vi.stubGlobal('fetch', fetcher);
    expect(await client.page(null)).toEqual(PAGE);
    await client.page('o-9');
    const urls = fetcher.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(urls).toEqual([
      'http://ordering:3000/internal/orders/history?limit=500',
      'http://ordering:3000/internal/orders/history?limit=500&after=o-9',
    ]);
    expect(getServiceToken).toHaveBeenCalledWith('orders.history');
  });

  it('throws when ordering refuses or answers another shape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 403 }))),
    );
    await expect(client.page(null)).rejects.toThrow('order history request failed: 403');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ orders: 'x' }))),
    );
    await expect(client.page(null)).rejects.toThrow();
  });
});

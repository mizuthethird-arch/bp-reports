import { describe, expect, it } from 'vitest';
import { historyFact, orderNumber } from '../src/domain/history-fact.js';
import type { OrderFact } from '../src/domain/order-fact.js';

const ENTRY = {
  order_id: 'o-1',
  venue_id: 'v-1',
  number: '#44',
  business_date: '2026-12-09',
  channel: 'app',
  status: 'ready',
  total_cents: 1250,
  placed_at: '2026-12-09T20:05:00.000Z',
  pickup_at: '2026-12-09T20:30:00.000Z',
  ready_at: '2026-12-09T20:20:00.000Z',
  items: [],
};

describe('orderNumber', () => {
  it('keeps the digits of an order number', () => {
    expect(orderNumber('#44')).toBe(44);
    expect(orderNumber('B-12')).toBe(12);
    expect(orderNumber('demo')).toBe(0);
  });
});

describe('historyFact', () => {
  it('builds the fact of an order from ordering history', () => {
    expect(historyFact(ENTRY, null)).toEqual<OrderFact>({
      orderId: 'o-1',
      venueId: 'v-1',
      businessDate: '2026-12-09',
      channel: 'app',
      status: 'ready',
      totalCents: 1250,
      paidCents: 0,
      statusAt: '2026-12-09T20:20:00.000Z',
      version: '2026-12-09T20:20:00.000Z',
      placedAt: '2026-12-09T20:05:00.000Z',
      pickupAt: '2026-12-09T20:30:00.000Z',
      readyAt: '2026-12-09T20:20:00.000Z',
      number: 44,
    });
  });

  it('keeps the payments and the newer state the consumer already merged', () => {
    const state = {
      ...historyFact(ENTRY, null),
      status: 'collected',
      paidCents: 1250,
      version: '2026-12-09T21:00:00.000Z',
    };
    expect(historyFact(ENTRY, state)).toMatchObject({
      status: 'collected',
      paidCents: 1250,
      version: '2026-12-09T21:00:00.000Z',
    });
  });

  it('takes the history when it is newer than the merged state, and dates an order without times by placement', () => {
    const old = { ...historyFact(ENTRY, null), status: 'new', paidCents: 300, version: '2026-12-09T20:05:00.000Z' };
    expect(historyFact(ENTRY, old)).toMatchObject({ status: 'ready', paidCents: 300 });
    const bare = historyFact({ ...ENTRY, pickup_at: null, ready_at: null, status: 'new' }, null);
    expect(bare).toMatchObject({ pickupAt: '', readyAt: '', version: '2026-12-09T20:05:00.000Z' });
  });
});

import { describe, expect, it } from 'vitest';
import { businessDate } from '../src/domain/business-clock.js';
import { applyOrderEvent, type OrderFact, type OrderFactEvent } from '../src/domain/order-fact.js';

const VENUE = 'venue-1';
const ORDER = 'order-1';

function created(at: string, total = 1250, channel = 'app'): OrderFactEvent {
  const pickupAt = '2026-12-09T12:30:00.000Z';
  return {
    type: 'order.created',
    venueId: VENUE,
    occurredAt: at,
    orderId: ORDER,
    channel,
    totalCents: total,
    pickupAt,
    number: 44,
  };
}

function moved(at: string, to: string): OrderFactEvent {
  return { type: 'order.status_changed', venueId: VENUE, occurredAt: at, orderId: ORDER, to };
}

describe('businessDate', () => {
  it('is the Madrid date of an instant', () => {
    expect(businessDate(new Date('2026-12-09T12:00:00Z'))).toBe('2026-12-09');
  });

  it('gives the night until 02:00 Madrid to the previous day', () => {
    expect(businessDate(new Date('2026-12-10T00:30:00Z'))).toBe('2026-12-09');
    expect(businessDate(new Date('2026-12-10T01:00:00Z'))).toBe('2026-12-10');
  });

  it('follows summer time', () => {
    expect(businessDate(new Date('2026-07-01T23:30:00Z'))).toBe('2026-07-01');
    expect(businessDate(new Date('2026-07-02T00:30:00Z'))).toBe('2026-07-02');
  });
});

describe('applyOrderEvent', () => {
  it('starts a new order from order.created', () => {
    const fact = applyOrderEvent(null, created('2026-12-09T12:00:00.000Z'));
    expect(fact).toEqual<OrderFact>({
      orderId: ORDER,
      venueId: VENUE,
      businessDate: '2026-12-09',
      channel: 'app',
      status: 'new',
      totalCents: 1250,
      paidCents: 0,
      statusAt: '2026-12-09T12:00:00.000Z',
      version: '2026-12-09T12:00:00.000Z',
      placedAt: '2026-12-09T12:00:00.000Z',
      pickupAt: '2026-12-09T12:30:00.000Z',
      readyAt: '',
      number: 44,
    });
  });

  it('moves the status forward', () => {
    const fact = applyOrderEvent(null, created('2026-12-09T12:00:00.000Z'));
    const next = applyOrderEvent(fact, moved('2026-12-09T12:05:00.000Z', 'preparing'));
    expect(next.status).toBe('preparing');
    expect(next.version).toBe('2026-12-09T12:05:00.000Z');
  });

  it('keeps the newer status when an older status event arrives late', () => {
    const fact = applyOrderEvent(null, created('2026-12-09T12:00:00.000Z'));
    const ready = applyOrderEvent(fact, moved('2026-12-09T12:10:00.000Z', 'ready'));
    const late = applyOrderEvent(ready, moved('2026-12-09T12:05:00.000Z', 'preparing'));
    expect(late.status).toBe('ready');
    expect(late.version).toBe('2026-12-09T12:10:00.000Z');
  });

  it('fills channel, total and day when order.created arrives after a status change', () => {
    const early = applyOrderEvent(null, moved('2026-12-09T12:05:00.000Z', 'preparing'));
    expect(early.channel).toBe('');
    const fact = applyOrderEvent(early, created('2026-12-09T12:00:00.000Z', 900));
    expect(fact).toMatchObject({ channel: 'app', totalCents: 900, status: 'preparing', businessDate: '2026-12-09' });
  });

  it('dates an order without order.created, like a bar ticket, by its first event', () => {
    const fact = applyOrderEvent(null, moved('2026-12-10T00:30:00.000Z', 'preparing'));
    expect(fact).toMatchObject({ businessDate: '2026-12-09', channel: '', totalCents: 0 });
  });

  it('marks cancelled and collected orders', () => {
    const fact = applyOrderEvent(null, created('2026-12-09T12:00:00.000Z'));
    const cancelled = applyOrderEvent(fact, {
      type: 'order.cancelled',
      venueId: VENUE,
      occurredAt: '2026-12-09T12:01:00.000Z',
      orderId: ORDER,
    });
    expect(cancelled.status).toBe('cancelled');
    const collected = applyOrderEvent(fact, {
      type: 'order.collected',
      venueId: VENUE,
      occurredAt: '2026-12-09T12:30:00.000Z',
      orderId: ORDER,
      totalCents: 1400,
    });
    expect(collected).toMatchObject({ status: 'collected', totalCents: 1400 });
  });

  it('cancels an order cancelled after collection', () => {
    const fact = applyOrderEvent(null, created('2026-12-09T12:00:00.000Z'));
    const collected = applyOrderEvent(fact, {
      type: 'order.collected',
      venueId: VENUE,
      occurredAt: '2026-12-09T12:30:00.000Z',
      orderId: ORDER,
      totalCents: 1250,
    });
    const cancelled = applyOrderEvent(collected, {
      type: 'order.cancelled',
      venueId: VENUE,
      occurredAt: '2026-12-09T12:40:00.000Z',
      orderId: ORDER,
    });
    expect(cancelled.status).toBe('cancelled');
  });

  it('adds payments and takes refunds away', () => {
    const fact = applyOrderEvent(null, created('2026-12-09T12:00:00.000Z'));
    const paid = applyOrderEvent(fact, {
      type: 'payment.succeeded',
      venueId: VENUE,
      occurredAt: '2026-12-09T12:31:00.000Z',
      orderId: ORDER,
      amountCents: 1250,
    });
    const refunded = applyOrderEvent(paid, {
      type: 'payment.refunded',
      venueId: VENUE,
      occurredAt: '2026-12-09T12:32:00.000Z',
      orderId: ORDER,
      amountCents: 250,
    });
    expect(paid.paidCents).toBe(1250);
    expect(refunded.paidCents).toBe(1000);
    expect(refunded.status).toBe('new');
    expect(refunded.version).toBe('2026-12-09T12:32:00.000Z');
  });

  it('never moves the version back', () => {
    const fact = applyOrderEvent(null, moved('2026-12-09T12:10:00.000Z', 'ready'));
    const paid = applyOrderEvent(fact, {
      type: 'payment.succeeded',
      venueId: VENUE,
      occurredAt: '2026-12-09T12:01:00.000Z',
      orderId: ORDER,
      amountCents: 100,
    });
    expect(paid.version).toBe('2026-12-09T12:10:00.000Z');
  });

  it('keeps the first time the order was ready', () => {
    const fact = applyOrderEvent(null, created('2026-12-09T12:00:00.000Z'));
    const ready = applyOrderEvent(fact, moved('2026-12-09T12:20:00.000Z', 'ready'));
    expect(ready.readyAt).toBe('2026-12-09T12:20:00.000Z');
    const again = applyOrderEvent(ready, moved('2026-12-09T12:25:00.000Z', 'ready'));
    expect(again.readyAt).toBe('2026-12-09T12:20:00.000Z');
    const earlier = applyOrderEvent(again, moved('2026-12-09T12:15:00.000Z', 'ready'));
    expect(earlier.readyAt).toBe('2026-12-09T12:15:00.000Z');
  });

  it('keeps placed and pickup times when order.created arrives after the order was ready', () => {
    const ready = applyOrderEvent(null, moved('2026-12-09T12:20:00.000Z', 'ready'));
    expect(ready).toMatchObject({ placedAt: '', pickupAt: '', readyAt: '2026-12-09T12:20:00.000Z' });
    const fact = applyOrderEvent(ready, created('2026-12-09T12:00:00.000Z'));
    expect(fact).toMatchObject({
      placedAt: '2026-12-09T12:00:00.000Z',
      pickupAt: '2026-12-09T12:30:00.000Z',
      readyAt: '2026-12-09T12:20:00.000Z',
    });
  });
});

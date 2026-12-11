import { describe, expect, it } from 'vitest';
import { datesBetween, readPeriod } from '../src/domain/period.js';

describe('readPeriod', () => {
  it('accepts two dates with from before to', () => {
    expect(readPeriod({ from: '2026-12-01', to: '2026-12-09' })).toEqual({
      ok: true,
      period: { from: '2026-12-01', to: '2026-12-09' },
    });
  });

  it('accepts a single day', () => {
    expect(readPeriod({ from: '2026-12-09', to: '2026-12-09' })).toMatchObject({ ok: true });
  });

  it.each([
    [{}],
    [{ from: '2026-12-01' }],
    [{ from: '2026-12-01', to: 'tomorrow' }],
    [{ from: '2026-13-01', to: '2026-12-09' }],
    [{ from: '2026-02-30', to: '2026-03-01' }],
    [{ from: ['2026-12-01'], to: '2026-12-09' }],
    [{ from: '2026-12-09', to: '2026-12-01' }],
  ])('refuses %j with validation_error', (query) => {
    expect(readPeriod(query)).toEqual({ ok: false, code: 'validation_error' });
  });

  it('accepts 366 days and refuses 367 with range_too_long', () => {
    expect(readPeriod({ from: '2024-01-01', to: '2024-12-31' })).toMatchObject({ ok: true });
    expect(readPeriod({ from: '2024-01-01', to: '2025-01-01' })).toEqual({ ok: false, code: 'range_too_long' });
  });
});

describe('datesBetween', () => {
  it('lists every date from from to to, both included', () => {
    expect(datesBetween({ from: '2026-02-27', to: '2026-03-02' })).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
  });

  it('keeps the dates across the October clock change', () => {
    expect(datesBetween({ from: '2026-10-24', to: '2026-10-26' })).toEqual(['2026-10-24', '2026-10-25', '2026-10-26']);
  });
});

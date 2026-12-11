import { shiftDate } from './business-clock.js';

const MAX_DAYS = 366;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A range of Madrid business dates, both included. */
export interface Period {
  from: string;
  to: string;
}

export type PeriodResult = { ok: true; period: Period } | { ok: false; code: 'validation_error' | 'range_too_long' };

/** True for a real YYYY-MM-DD date. */
export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value);
}

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
}

/** Reads from and to of a query: both dates, from not after to, at most 366 days. */
export function readPeriod(query: Record<string, unknown>): PeriodResult {
  const { from, to } = query;
  if (!isDate(from) || !isDate(to) || from > to) return { ok: false, code: 'validation_error' };
  if (daysBetween(from, to) > MAX_DAYS) return { ok: false, code: 'range_too_long' };
  return { ok: true, period: { from, to } };
}

/** Every date of the period, in order. */
export function datesBetween(period: Period): string[] {
  const dates: string[] = [];
  for (let date = period.from; date <= period.to; date = shiftDate(date, 1)) {
    dates.push(date);
  }
  return dates;
}

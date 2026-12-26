const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Madrid',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});

const CLOSE_OF_DAY_HOUR = 2;

/** The date `days` after (or before) a YYYY-MM-DD date. */
export function shiftDate(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** Whether a text is a real day written YYYY-MM-DD: "2026-02-30" is not. */
export function isDay(text: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(text) && shiftDate(text, 0) === text;
}

/** The Madrid business date of an instant, as ordering counts it: until the 02:00 close, the night belongs to the previous day. */
export function businessDate(at: Date): string {
  const parts = Object.fromEntries(formatter.formatToParts(at).map((part) => [part.type, part.value]));
  const date = `${String(parts.year)}-${String(parts.month)}-${String(parts.day)}`;
  return Number(parts.hour) < CLOSE_OF_DAY_HOUR ? shiftDate(date, -1) : date;
}

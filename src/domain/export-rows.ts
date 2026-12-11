import type { OrderLineOut } from '../infrastructure/analytics.js';

const madridTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Cents as euros with a comma: 1250 → "12,50". */
export function euros(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${String(Math.floor(abs / 100))},${String(abs % 100).padStart(2, '0')}`;
}

/** The orders export: one row per order, with no customer data. */
export function ordersRows(orders: OrderLineOut[]): string[][] {
  const rows = orders.map((order) => [
    order.number === 0 ? '' : String(order.number),
    order.businessDate,
    order.placedAt === '' ? '' : madridTime.format(new Date(order.placedAt)),
    order.channel,
    order.status,
    euros(order.totalCents),
  ]);
  return [['Número', 'Día', 'Hora', 'Canal', 'Estado', 'Total (€)'], ...rows];
}

/** The dishes export: units of each variant. */
export function productsRows(products: { name: string; qty: number }[]): string[][] {
  return [['Plato', 'Unidades'], ...products.map((item) => [item.name, String(item.qty)])];
}

/** The peak hours export: orders and late orders per Madrid hour. */
export function peakHoursRows(hours: { hour: number; orders: number; late: number }[]): string[][] {
  const rows = hours.map((item) => [
    `${String(item.hour).padStart(2, '0')}:00`,
    String(item.orders),
    String(item.late),
  ]);
  return [['Hora', 'Pedidos', 'Con retraso'], ...rows];
}

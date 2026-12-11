import { describe, expect, it } from 'vitest';
import { euros, ordersRows, peakHoursRows, productsRows } from '../src/domain/export-rows.js';

describe('euros', () => {
  it('writes cents as euros with a comma', () => {
    expect(euros(1250)).toBe('12,50');
    expect(euros(5)).toBe('0,05');
    expect(euros(0)).toBe('0,00');
    expect(euros(-300)).toBe('-3,00');
  });
});

describe('ordersRows', () => {
  it('writes a header and one row per order with Madrid date and time and no customer data', () => {
    const rows = ordersRows([
      {
        number: 44,
        businessDate: '2026-12-09',
        placedAt: '2026-12-09T20:05:00.000Z',
        channel: 'app',
        status: 'collected',
        totalCents: 1250,
      },
      { number: 0, businessDate: '2026-12-09', placedAt: '', channel: 'bar', status: 'cancelled', totalCents: 900 },
    ]);
    expect(rows).toEqual([
      ['Número', 'Día', 'Hora', 'Canal', 'Estado', 'Total (€)'],
      ['44', '2026-12-09', '21:05', 'app', 'collected', '12,50'],
      ['', '2026-12-09', '', 'bar', 'cancelled', '9,00'],
    ]);
  });
});

describe('productsRows', () => {
  it('writes the units of each variant', () => {
    expect(productsRows([{ variant_id: 'v-1', name: 'Pulpo á feira', qty: 4 }])).toEqual([
      ['Plato', 'Unidades'],
      ['Pulpo á feira', '4'],
    ]);
  });
});

describe('peakHoursRows', () => {
  it('writes each hour with its orders and late orders', () => {
    expect(peakHoursRows([{ hour: 9, orders: 3, late: 1 }])).toEqual([
      ['Hora', 'Pedidos', 'Con retraso'],
      ['09:00', '3', '1'],
    ]);
  });
});

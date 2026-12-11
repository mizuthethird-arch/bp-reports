import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { OrderFact } from '../domain/order-fact.js';

/** Reads the fact of an order and locks its row until the transaction ends. Null when the order is new. */
export async function loadOrderState(tx: PoolConnection, orderId: string): Promise<OrderFact | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT order_id, venue_id, DATE_FORMAT(business_date, '%Y-%m-%d') AS business_date, channel, status,
            total_cents, paid_cents, status_at, version, placed_at, pickup_at, ready_at, number
       FROM order_states WHERE order_id = ? FOR UPDATE`,
    [orderId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    orderId: String(row['order_id']),
    venueId: String(row['venue_id']),
    businessDate: String(row['business_date']),
    channel: String(row['channel']),
    status: String(row['status']),
    totalCents: Number(row['total_cents']),
    paidCents: Number(row['paid_cents']),
    statusAt: String(row['status_at']),
    version: String(row['version']),
    placedAt: String(row['placed_at']),
    pickupAt: String(row['pickup_at']),
    readyAt: String(row['ready_at']),
    number: Number(row['number']),
  };
}

export async function saveOrderState(tx: PoolConnection, fact: OrderFact): Promise<void> {
  await tx.query(
    `INSERT INTO order_states
       (order_id, venue_id, business_date, channel, status, total_cents, paid_cents, status_at, version,
        placed_at, pickup_at, ready_at, number)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE business_date = VALUES(business_date), channel = VALUES(channel),
       status = VALUES(status), total_cents = VALUES(total_cents), paid_cents = VALUES(paid_cents),
       status_at = VALUES(status_at), version = VALUES(version), placed_at = VALUES(placed_at),
       pickup_at = VALUES(pickup_at), ready_at = VALUES(ready_at),
       number = VALUES(number)`,
    [
      fact.orderId,
      fact.venueId,
      fact.businessDate,
      fact.channel,
      fact.status,
      fact.totalCents,
      fact.paidCents,
      fact.statusAt,
      fact.version,
      fact.placedAt,
      fact.pickupAt,
      fact.readyAt,
      fact.number,
    ],
  );
}

export async function savePayment(tx: PoolConnection, paymentId: string, orderId: string): Promise<void> {
  await tx.query('INSERT IGNORE INTO payments (payment_id, order_id) VALUES (?, ?)', [paymentId, orderId]);
}

/** The order a payment belongs to, or null when the payment was never seen. */
export async function orderOfPayment(tx: PoolConnection, paymentId: string): Promise<string | null> {
  const [rows] = await tx.query<RowDataPacket[]>('SELECT order_id FROM payments WHERE payment_id = ?', [paymentId]);
  const row = rows[0];
  return row ? String(row['order_id']) : null;
}

/** The database clock now, as text the database compares exactly. */
export async function databaseNow(pool: Pool): Promise<string> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT DATE_FORMAT(NOW(3), '%Y-%m-%d %H:%i:%s.%f') AS at");
  return String(rows[0]?.['at']);
}

/** The order ids whose merged state was written at or after a databaseNow() mark. */
export async function ordersChangedSince(pool: Pool, mark: string): Promise<string[]> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT order_id FROM order_states WHERE updated_at >= ?', [mark]);
  return rows.map((row) => String(row['order_id']));
}

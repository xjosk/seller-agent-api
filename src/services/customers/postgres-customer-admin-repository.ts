import type { Customer, CustomerListQuery, CustomerPage } from '../../models/customer-admin.model.js';
import { queryRows, type PostgresPool } from '../database/postgres-database.js';

const customerFields = `
  customers.id::text, custom_name AS "customName", NULLIF(btrim(phone_number), '') AS "phoneNumber",
  COALESCE(custom_name, NULLIF(btrim(display_name), ''), NULLIF(btrim(phone_number), ''), 'Sin nombre') AS "displayName"
`;

export class PostgresCustomerAdminRepository {
  constructor(private readonly pool: PostgresPool) {}

  async list({ page, pageSize }: CustomerListQuery): Promise<CustomerPage> {
    const offset = (BigInt(page) - 1n) * BigInt(pageSize);
    const rows = await queryRows<({ id: null } | Customer) & { total: string }>(this.pool, `
      SELECT page_rows.*, counts.total
      FROM (SELECT count(*)::text AS total FROM customers WHERE archived_at IS NULL) AS counts
      LEFT JOIN (
        SELECT ${customerFields}
        FROM customers JOIN whatsapp_senders USING (whatsapp_sender_id)
        WHERE archived_at IS NULL
        ORDER BY customers.id DESC
        LIMIT $1 OFFSET $2
      ) AS page_rows ON true
      ORDER BY page_rows.id::bigint DESC
    `, [pageSize, offset.toString()]);
    return {
      customers: rows.filter((row) => row.id !== null)
        .map(({ id, customName, displayName, phoneNumber }) => ({ id, customName, displayName, phoneNumber })),
      total: Number(rows[0]?.total ?? 0),
      page,
      pageSize,
    };
  }

  async findById(id: string): Promise<Customer | undefined> {
    const [customer] = await queryRows<Customer>(this.pool, `
      SELECT ${customerFields}
      FROM customers JOIN whatsapp_senders USING (whatsapp_sender_id)
      WHERE customers.id = $1 AND archived_at IS NULL
    `, [id]);
    return customer;
  }

  async updateName(id: string, name: string | null): Promise<Customer | undefined> {
    const [customer] = await queryRows<Customer>(this.pool, `
      UPDATE customers SET custom_name = $2, updated_at = NOW()
      FROM whatsapp_senders
      WHERE customers.id = $1 AND customers.archived_at IS NULL
        AND customers.whatsapp_sender_id = whatsapp_senders.whatsapp_sender_id
      RETURNING ${customerFields}
    `, [id, name]);
    return customer;
  }

  async archive(id: string): Promise<boolean> {
    const result = await this.pool.query(`
      UPDATE customers SET archived_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND archived_at IS NULL
    `, [id]);
    return result.rowCount === 1;
  }
}

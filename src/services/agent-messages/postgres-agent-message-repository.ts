import type { PoolClient } from 'pg';
import type {
  AgentMessage,
  CreateAgentMessageInput,
  UpdateAgentMessageBatchItem,
  UpdateAgentMessageInput,
} from '../../models/agent-message.model.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';
import {
  AgentMessageNotFoundError,
  type AgentMessageAdministrationRepository,
} from './agent-message-administration.service.js';

interface AgentMessageRow {
  id: string;
  text: string;
  show_when: AgentMessage['showWhen'];
  position: number;
  created_at: Date;
  updated_at: Date;
}

const columns = 'id, text, show_when, position, created_at, updated_at';

function toMessage(row: AgentMessageRow): AgentMessage {
  return {
    id: row.id,
    text: row.text,
    showWhen: row.show_when,
    position: row.position,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function insertMessage(
  database: PostgresPool | PoolClient,
  input: CreateAgentMessageInput,
): Promise<AgentMessage> {
  const { rows } = await database.query<AgentMessageRow>(`
    INSERT INTO agent_messages (text, show_when, position)
    VALUES ($1, $2, $3)
    RETURNING ${columns}
  `, [input.text, input.showWhen, input.position]);
  const [row] = rows;
  if (!row) {
    throw new Error('Agent message insert returned no row');
  }
  return toMessage(row);
}

async function updateMessage(
  database: PostgresPool | PoolClient,
  id: string,
  input: UpdateAgentMessageInput,
): Promise<AgentMessage> {
  const { rows } = await database.query<AgentMessageRow>(`
    UPDATE agent_messages
    SET text = COALESCE($2, text),
        show_when = COALESCE($3, show_when),
        position = COALESCE($4, position),
        updated_at = GREATEST(updated_at, statement_timestamp())
    WHERE id = $1
    RETURNING ${columns}
  `, [id, input.text ?? null, input.showWhen ?? null, input.position ?? null]);
  const [row] = rows;
  if (!row) {
    throw new AgentMessageNotFoundError();
  }
  return toMessage(row);
}

export class PostgresAgentMessageRepository implements AgentMessageAdministrationRepository {
  constructor(private readonly pool: PostgresPool) {}

  async list(): Promise<readonly AgentMessage[]> {
    const rows = await queryRows<AgentMessageRow>(
      this.pool,
      `SELECT ${columns} FROM agent_messages ORDER BY position ASC, id ASC`,
    );
    return rows.map(toMessage);
  }

  async findById(id: string): Promise<AgentMessage | null> {
    const [row] = await queryRows<AgentMessageRow>(
      this.pool,
      `SELECT ${columns} FROM agent_messages WHERE id = $1`,
      [id],
    );
    return row ? toMessage(row) : null;
  }

  create(input: CreateAgentMessageInput): Promise<AgentMessage> {
    return insertMessage(this.pool, input);
  }

  createBatch(inputs: readonly CreateAgentMessageInput[]): Promise<readonly AgentMessage[]> {
    return withTransaction(this.pool, async (client) => {
      const messages: AgentMessage[] = [];
      for (const input of inputs) {
        messages.push(await insertMessage(client, input));
      }
      return messages;
    });
  }

  update(id: string, input: UpdateAgentMessageInput): Promise<AgentMessage> {
    return updateMessage(this.pool, id, input);
  }

  updateBatch(inputs: readonly UpdateAgentMessageBatchItem[]): Promise<readonly AgentMessage[]> {
    return withTransaction(this.pool, async (client) => {
      const messages: AgentMessage[] = [];
      for (const { id, ...input } of inputs) {
        messages.push(await updateMessage(client, id, input));
      }
      return messages;
    });
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM agent_messages WHERE id = $1', [id]);
    return result.rowCount === 1;
  }
}

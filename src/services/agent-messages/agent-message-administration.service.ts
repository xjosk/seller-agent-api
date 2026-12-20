import type {
  AgentMessage,
  CreateAgentMessageInput,
  UpdateAgentMessageBatchItem,
  UpdateAgentMessageInput,
} from '../../models/agent-message.model.js';

export class AgentMessageNotFoundError extends Error {
  constructor() {
    super('Agent message not found');
  }
}

export interface AgentMessageAdministrationRepository {
  list(): Promise<readonly AgentMessage[]>;
  findById(id: string): Promise<AgentMessage | null>;
  create(input: CreateAgentMessageInput): Promise<AgentMessage>;
  createBatch(inputs: readonly CreateAgentMessageInput[]): Promise<readonly AgentMessage[]>;
  update(id: string, input: UpdateAgentMessageInput): Promise<AgentMessage>;
  updateBatch(inputs: readonly UpdateAgentMessageBatchItem[]): Promise<readonly AgentMessage[]>;
  delete(id: string): Promise<boolean>;
}

export class AgentMessageAdministrationService {
  constructor(private readonly repository: AgentMessageAdministrationRepository) {}

  list(): Promise<readonly AgentMessage[]> {
    return this.repository.list();
  }

  async findById(id: string): Promise<AgentMessage> {
    const message = await this.repository.findById(id);
    if (!message) {
      throw new AgentMessageNotFoundError();
    }
    return message;
  }

  create(input: CreateAgentMessageInput): Promise<AgentMessage> {
    return this.repository.create(input);
  }

  createBatch(inputs: readonly CreateAgentMessageInput[]): Promise<readonly AgentMessage[]> {
    return this.repository.createBatch(inputs);
  }

  update(id: string, input: UpdateAgentMessageInput): Promise<AgentMessage> {
    return this.repository.update(id, input);
  }

  updateBatch(inputs: readonly UpdateAgentMessageBatchItem[]): Promise<readonly AgentMessage[]> {
    return this.repository.updateBatch(inputs);
  }

  async delete(id: string): Promise<void> {
    if (!(await this.repository.delete(id))) {
      throw new AgentMessageNotFoundError();
    }
  }
}

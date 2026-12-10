import type {
  CreateFaqInput,
  Faq,
  UpdateFaqInput,
} from '../models/faq.model.js';
import type {
  FaqAdministrationRepository,
  FaqIndexCoordinator,
} from './faq-repository.js';

export interface FaqAuditEvent {
  readonly actor: string;
  readonly action: 'create' | 'update' | 'delete';
  readonly faqId: string;
  readonly timestamp: string;
  readonly result: 'success';
}

export class FaqConflictError extends Error {
  constructor(readonly faqId: string) {
    super(`FAQ already exists: ${faqId}`);
    this.name = 'FaqConflictError';
  }
}

export class FaqNotFoundError extends Error {
  constructor(readonly faqId: string) {
    super(`FAQ not found: ${faqId}`);
    this.name = 'FaqNotFoundError';
  }
}

export class FaqAdministrationService {
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly repository: FaqAdministrationRepository,
    private readonly index: FaqIndexCoordinator,
    private readonly now: () => Date = () => new Date(),
    private readonly audit: (event: FaqAuditEvent) => void = () => undefined,
  ) {}

  list(): Promise<readonly Faq[]> {
    return this.repository.list();
  }

  async findById(id: string): Promise<Faq> {
    const faq = await this.repository.findById(id);
    if (!faq) {
      throw new FaqNotFoundError(id);
    }
    return faq;
  }

  create(actor: string, input: CreateFaqInput): Promise<Faq> {
    return this.serialize(() => this.createInternal(actor, input));
  }

  private async createInternal(actor: string, input: CreateFaqInput): Promise<Faq> {
    if (await this.repository.findById(input.id)) {
      throw new FaqConflictError(input.id);
    }

    const timestamp = this.now().toISOString();
    const faq: Faq = {
      ...input,
      alternativeQuestions: input.alternativeQuestions ?? [],
      enabled: input.enabled ?? true,
      uploadedAt: timestamp,
      updatedAt: timestamp,
      recordVersion: 1,
    };
    const prepared = await this.prepareCandidate(faq);
    await this.repository.create(faq);
    prepared.publish();
    this.record(actor, 'create', faq.id);
    return faq;
  }

  update(actor: string, id: string, input: UpdateFaqInput): Promise<Faq> {
    return this.serialize(() => this.updateInternal(actor, id, input));
  }

  private async updateInternal(actor: string, id: string, input: UpdateFaqInput): Promise<Faq> {
    const current = await this.repository.findById(id);
    if (!current) {
      throw new FaqNotFoundError(id);
    }

    const faq: Faq = {
      id: current.id,
      question: input.question ?? current.question,
      answer: input.answer ?? current.answer,
      alternativeQuestions: input.alternativeQuestions ?? current.alternativeQuestions,
      enabled: input.enabled ?? current.enabled,
      uploadedAt: current.uploadedAt,
      updatedAt: this.now().toISOString(),
      recordVersion: current.recordVersion + 1,
    };
    const prepared = await this.prepareCandidate(faq, current.id);
    await this.repository.update(faq);
    prepared.publish();
    this.record(actor, 'update', id);
    return faq;
  }

  delete(actor: string, id: string): Promise<void> {
    return this.serialize(() => this.deleteInternal(actor, id));
  }

  private async deleteInternal(actor: string, id: string): Promise<void> {
    if (!(await this.repository.findById(id))) {
      throw new FaqNotFoundError(id);
    }

    const prepared = await this.prepareCandidate(undefined, id);
    await this.repository.delete(id);
    prepared.publish();
    this.record(actor, 'delete', id);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation);
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async prepareCandidate(
    changed: Faq | undefined,
    replacedId?: string,
  ): ReturnType<FaqIndexCoordinator['prepare']> {
    const faqs = await this.repository.list();
    const candidate = faqs.filter((faq) => faq.id !== replacedId);
    if (changed) {
      candidate.push(changed);
    }
    return this.index.prepare(candidate);
  }

  private record(
    actor: string,
    action: FaqAuditEvent['action'],
    faqId: string,
  ): void {
    this.audit({
      actor,
      action,
      faqId,
      timestamp: this.now().toISOString(),
      result: 'success',
    });
  }
}

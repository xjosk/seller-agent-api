import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { SystemMessage, type BaseMessage } from '@langchain/core/messages';
import { z } from 'zod';

export type InventoryIntent = 'inventory' | 'other' | 'unknown';

export interface InventoryIntentClassifier {
  classify(messages: readonly BaseMessage[]): Promise<InventoryIntent>;
}

const inventoryIntentSchema = z.object({ inventory: z.boolean() });

const classifierInstructions = `Classify whether the latest human message is an inventory request about articles for sale.
Return inventory=true for direct requests about availability, articles, prices, types, brands, models, or today's catalog. Also return true for contextual follow-ups such as requests for more results, another page, details, filtering, or references to previously listed articles.
Return inventory=false only when the latest human message is clearly unrelated to inventory, including when earlier inventory messages exist but the user has changed topic. Base the decision on the recent conversation rather than isolated keywords.`;

export class LlmInventoryIntentClassifier implements InventoryIntentClassifier {
  constructor(private readonly model: BaseChatModel) {}

  async classify(messages: readonly BaseMessage[]): Promise<InventoryIntent> {
    try {
      const classifier = this.model.withStructuredOutput(inventoryIntentSchema);
      const result = await classifier.invoke([
        new SystemMessage(classifierInstructions),
        ...messages.slice(-20),
      ]);
      return result.inventory ? 'inventory' : 'other';
    } catch {
      return 'unknown';
    }
  }
}

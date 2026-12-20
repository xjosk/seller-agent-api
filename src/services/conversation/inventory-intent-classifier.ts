import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { SystemMessage, type BaseMessage } from '@langchain/core/messages';
import { z } from 'zod';

export type InventoryIntent = 'inventory' | 'detail' | 'other' | 'unknown';

export interface InventoryIntentClassifier {
  classify(messages: readonly BaseMessage[]): Promise<InventoryIntent>;
}

const inventoryIntentSchema = z.object({
  inventory: z.boolean(),
  detail: z.boolean(),
});

const classifierInstructions = `Classify whether the latest human message is an inventory request about articles for sale.
Return inventory=true for direct requests about availability, articles, prices, types, brands, models, product photos, or the current catalog. Also return true for contextual follow-ups such as requests for more results, another page, details, filtering, or to see how a previously listed product looks.
Set detail=true when the user wants the details, a specification, price, or photo of a specific catalog product (named or referenced from context). Set detail=false for listing or filtering options, comparing categories, or asking how many products are available.
General requests to browse the catalog or see which products or devices are available are inventory=true and detail=false, even when phrased as a command or without a model or category. Examples: "Ver catálogo", "Muestra el catálogo", "Quiero ver el catálogo", "Deseo ver los productos", "¿Qué dispositivo tienen disponibles?". Recognize equivalent wording. Requests about items already in the customer's own order or cart are not inventory requests.
Return inventory=false for general FAQ or policy questions that do not ask about a specific catalog product, even when earlier messages were about inventory. Base the decision on the recent conversation rather than isolated keywords.`;

export class LlmInventoryIntentClassifier implements InventoryIntentClassifier {
  constructor(private readonly model: BaseChatModel) {}

  async classify(messages: readonly BaseMessage[]): Promise<InventoryIntent> {
    try {
      const classifier = this.model.withStructuredOutput(inventoryIntentSchema);
      const result = await classifier.invoke([
        new SystemMessage(classifierInstructions),
        ...messages.slice(-20),
      ]);
      if (!result.inventory) return 'other';
      return result.detail ? 'detail' : 'inventory';
    } catch {
      return 'unknown';
    }
  }
}

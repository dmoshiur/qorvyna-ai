import type { AIMessage } from "@/lib/ai/groq";
import { estimateMessages, estimateTokens } from "@/lib/ai/orchestrator/context";

/**
 * Deterministic, provider-independent conversation budget. Provider usage
 * remains the source of truth; this conservative estimate only bounds input
 * before the request is sent.
 */
const MAX_HISTORY_TOKENS = 4_000;
const MAX_SYSTEM_TOKENS = 750;
const TRIM_MARKER = "\n[…older context trimmed to fit the conversation window…]\n";

export type ContextOptimizationResult = {
  messages: AIMessage[];
  beforeChars: number;
  afterChars: number;
  beforeTokens: number;
  afterTokens: number;
  droppedMessages: number;
  trimmedMessages: number;
};

function trimMessage(message: AIMessage, budget: number): AIMessage | null {
  const content = Array.from(message.content);
  const markerCost = estimateTokens(TRIM_MARKER);
  const available = Math.max(0, budget - markerCost);
  let headBudget = Math.floor(available * 0.65);
  let tailBudget = available - headBudget;

  const take = (tokens: number, fromEnd: boolean) => {
    let low = 0;
    let high = content.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const part = fromEnd ? content.slice(-middle).join("") : content.slice(0, middle).join("");
      if (estimateTokens(part) <= tokens) low = middle;
      else high = middle - 1;
    }
    return fromEnd ? content.slice(-low).join("") : content.slice(0, low).join("");
  };

  let head = take(headBudget, false);
  let tail = take(tailBudget, true);
  while (estimateTokens(`${head}${TRIM_MARKER}${tail}`) > budget && (head || tail)) {
    if (tailBudget >= headBudget && tail) tailBudget = Math.max(0, tailBudget - 1);
    else if (head) headBudget = Math.max(0, headBudget - 1);
    head = take(headBudget, false);
    tail = take(tailBudget, true);
  }
  const result = `${head}${TRIM_MARKER}${tail}`;
  return estimateTokens(result) <= budget ? { ...message, content: result } : null;
}

export function optimizeConversationContext(messages: AIMessage[]): ContextOptimizationResult {
  const beforeChars = messages.reduce((total, message) => total + message.content.length, 0);
  const beforeTokens = estimateMessages(messages);
  const systemMessages: AIMessage[] = [];
  const conversationMessages: AIMessage[] = [];
  let systemUsed = 0;

  for (const message of messages) {
    if (message.role !== "system") {
      conversationMessages.push(message);
      continue;
    }
    const remaining = MAX_SYSTEM_TOKENS - systemUsed - 4;
    if (remaining <= 0) continue;
    if (estimateTokens(message.content) <= remaining) {
      systemMessages.push(message);
      systemUsed += estimateTokens(message.content) + 4;
    } else {
      const clipped = trimMessage(message, remaining);
      if (clipped) {
        systemMessages.push(clipped);
        systemUsed += estimateTokens(clipped.content) + 4;
      }
    }
  }

  const conversationBudget = Math.max(0, MAX_HISTORY_TOKENS - systemUsed);
  const kept: AIMessage[] = [];
  let used = 0;
  let trimmedMessages = 0;
  for (let index = conversationMessages.length - 1; index >= 0; index--) {
    const message = conversationMessages[index];
    const cost = estimateTokens(message.content) + 4;
    const remaining = conversationBudget - used;
    if (remaining <= 4) break;
    if (cost <= remaining) {
      kept.unshift(message);
      used += cost;
      continue;
    }

    const clipped = trimMessage(message, remaining - 4);
    if (clipped) {
      kept.unshift(clipped);
      trimmedMessages++;
    }
    break;
  }

  const optimized = [...systemMessages, ...kept];
  const afterChars = optimized.reduce((total, message) => total + message.content.length, 0);
  return {
    messages: optimized,
    beforeChars,
    afterChars,
    beforeTokens,
    afterTokens: estimateMessages(optimized),
    droppedMessages: conversationMessages.length - kept.length,
    trimmedMessages,
  };
}

import "server-only";

import type { AIProvider, AIProviderRequest, AIProviderResponse, AIProviderToolCall } from "@/lib/ai/groq";
import { AIProviderError, providerErrorFromException, providerErrorFromResponse } from "@/lib/ai/provider-error";
import { cachedRealHealthCheck, healthCacheKey } from "@/lib/ai/provider-health";

type OllamaOptions = { contextTokens: number };
type OllamaMessage = { role?: string; content?: string; thinking?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }> };

/** Ollama's native API exposes Qwen's think=false control (the OpenAI shim does not). */
export class OllamaProvider implements AIProvider {
  readonly supportsToolCalls = true;
  private readonly baseUrl: string;

  constructor(baseUrl: string, private readonly defaultModel: string, private readonly options: OllamaOptions) {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Invalid Ollama URL");
    if (parsed.username || parsed.password) throw new Error("Ollama URL must not contain credentials");
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private body(req: AIProviderRequest, stream: boolean) {
    const messages: Record<string, unknown>[] = req.messages.map((m) => ({ role: m.role, content: m.content, ...(m.name ? { name: m.name } : {}), ...(m.role === "tool" && m.name ? { tool_name: m.name } : {}), ...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map((c) => ({ function: { name: c.function.name, arguments: JSON.parse(c.function.arguments || "{}") } })) } : {}) }));
    const last = messages[messages.length - 1];
    if (req.imageDataUrl && last) last.images = [req.imageDataUrl.replace(/^data:image\/[^;]+;base64,/, "")];
    return {
      model: req.model,
      messages,
      stream,
      think: false,
      keep_alive: "30m",
      options: { num_ctx: this.options.contextTokens, num_predict: req.maxTokens ?? 1024, temperature: req.temperature ?? 0.5 },
      ...(req.tools?.length ? { tools: req.tools } : {}),
      ...(req.jsonMode ? { format: "json" } : {}),
    };
  }

  private async request(req: AIProviderRequest, stream: boolean): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(`${this.baseUrl}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", ...(req.requestId ? { "X-Request-ID": req.requestId } : {}) }, body: JSON.stringify(this.body(req, stream)), signal: req.signal ?? AbortSignal.timeout(180_000) });
    } catch (error) { throw providerErrorFromException("Ollama", req.model, error, req.requestId); }
    if (!response.ok) throw await providerErrorFromResponse("Ollama", req.model, response, await response.text().catch(() => ""), req.requestId);
    return response;
  }

  async chat(req: AIProviderRequest): Promise<AIProviderResponse> {
    const response = await this.request(req, false);
    let data: { message?: OllamaMessage; model?: string; prompt_eval_count?: number; eval_count?: number; done_reason?: string };
    try { data = await response.json() as typeof data; } catch (error) { throw providerErrorFromException("Ollama", req.model, error, req.requestId); }
    const calls: AIProviderToolCall[] = (data.message?.tool_calls ?? []).flatMap((c, i) => c.function?.name ? [{ id: `${req.requestId ?? "ollama"}-${i}`, type: "function" as const, function: { name: c.function.name, arguments: JSON.stringify(c.function.arguments ?? {}) } }] : []);
    return { content: data.message?.content ?? "", model: data.model ?? req.model, finishReason: data.done_reason, toolCalls: calls, usage: { promptTokens: data.prompt_eval_count ?? 0, completionTokens: data.eval_count ?? 0, totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0) } };
  }

  async *streamChat(req: AIProviderRequest): AsyncGenerator<string> {
    const response = await this.request(req, true);
    if (!response.body) throw new AIProviderError({ provider: "Ollama", model: req.model, type: "provider_unavailable", detail: "Ollama returned an empty stream", requestId: req.requestId });
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let event: { error?: string; message?: OllamaMessage; prompt_eval_count?: number; eval_count?: number; done?: boolean };
          try { event = JSON.parse(line) as typeof event; } catch { continue; }
          if (event.error) throw new AIProviderError({ provider: "Ollama", model: req.model, type: "provider_unavailable", detail: event.error, requestId: req.requestId });
          if (event.prompt_eval_count !== undefined || event.eval_count !== undefined) {
            const promptTokens = event.prompt_eval_count ?? 0; const completionTokens = event.eval_count ?? 0;
            req.onUsage?.({ promptTokens, completionTokens, totalTokens: promptTokens + completionTokens });
          }
          if (event.message?.content) yield event.message.content;
        }
      }
      if (buffer.trim()) { try { const event = JSON.parse(buffer) as { message?: OllamaMessage }; if (event.message?.content) yield event.message.content; } catch { /* final partial line */ } }
    } catch (error) { if (error instanceof AIProviderError) throw error; throw providerErrorFromException("Ollama", req.model, error, req.requestId); }
    finally { reader.releaseLock(); }
  }

  async healthCheck(model = this.defaultModel): Promise<boolean> {
    const probe = async () => {
      try {
        const response = await fetch(`${this.baseUrl}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply OK" }], stream: false, think: false, keep_alive: "30m", options: { num_ctx: this.options.contextTokens, num_predict: 1 } }), signal: AbortSignal.timeout(30_000) });
        return { ok: response.ok, status: response.status, detail: response.ok ? "ok" : (await response.text().catch(() => "")).slice(0, 200) };
      } catch (error) { return { ok: false, status: null, detail: error instanceof Error ? error.message : "network error" }; }
    };
    return (await cachedRealHealthCheck(healthCacheKey(["ollama", this.baseUrl, model]), probe)).ok;
  }
}

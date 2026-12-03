import { orderedPool, recordUsage, PoolKey } from "./keys";
import { buildMessages } from "./persona";

export interface ChatOpts {
  lessonText?: string;
  lessonTitle?: string;
  question: string;
  extraInstruction?: string;
  history?: { role: "user" | "assistant"; content: string }[];
  /** Prefer the strong model (70B) for hard questions; default is the small fast one. */
  hard?: boolean;
}

export class AiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Model routing (Groq free tier, verified 2026):
 *  - llama-3.1-8b-instant: 500k tokens/day, 14,400 req/day — default, fast.
 *  - llama-3.3-70b-versatile: 100k tokens/day, 1,000 req/day — hard questions.
 *  - qwen3-32b: 500k tokens/day — stronger Arabic than Llama 8B.
 *  - gemini-2.0-flash: Gemini pool member.
 * Each key entry in the pool carries its own provider+model; the pool
 * decides the model, so a key is never used with the wrong model. */
export function pickModelFor(key: PoolKey, hard: boolean): string {
  if (hard && key.provider === "groq" && key.model === "llama-3.1-8b-instant") {
    return "llama-3.3-70b-versatile";
  }
  return key.model;
}

async function callGroq(key: PoolKey, model: string, messages: any[]): Promise<string> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, temperature: 0.7, max_tokens: 1200 }),
  });
  if (res.status === 429) throw new AiError(429, "Groq rate limit / quota exhausted for this key");
  if (!res.ok) throw new AiError(res.status, `Groq error ${res.status}`);
  const data: any = await res.json();
  return data.choices?.[0]?.message?.content || "";
}

async function callGemini(key: PoolKey, model: string, messages: any[]): Promise<string> {
  // Gemini uses a different payload shape: convert chat messages to contents.
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  const system = messages.find((m) => m.role === "system");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key.key}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents,
        systemInstruction: system ? { parts: [{ text: system.content }] } : undefined,
        generationConfig: { temperature: 0.7, maxOutputTokens: 1200 },
      }),
    }
  );
  if (res.status === 429) throw new AiError(429, "Gemini quota exhausted for this key");
  if (!res.ok) throw new AiError(res.status, `Gemini error ${res.status}`);
  const data: any = await res.json();
  return data.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join("") || "";
}

async function callOpenRouter(key: PoolKey, model: string, messages: any[]): Promise<string> {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key.key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://mdhakara-proxy.vercel.app",
      "X-Title": "Mdhakara - Hamadeh tutor",
    },
    body: JSON.stringify({ model, messages, temperature: 0.7, max_tokens: 1200 }),
  });
  if (res.status === 429) throw new AiError(429, "OpenRouter rate limit for this key");
  if (!res.ok) throw new AiError(res.status, `OpenRouter error ${res.status}`);
  const data: any = await res.json();
  return data.choices?.[0]?.message?.content || "";
}

/**
 * Ask the AI pool. Tries keys round-robin; on 429/quota errors it falls
 * back to the next key automatically. Throws only if every key failed.
 */
export async function askPool(opts: ChatOpts): Promise<{ reply: string; provider: string; model: string }> {
  const messages = buildMessages(opts);
  const pool = await orderedPool();
  if (pool.length === 0) {
    throw new AiError(
      503,
      "No AI keys configured. Add a key in the admin page (/admin.html) or set AI_KEYS."
    );
  }
  const errors: string[] = [];
  for (const key of pool) {
    const model = pickModelFor(key, Boolean(opts.hard));
    try {
      let reply = "";
      if (key.provider === "groq") reply = await callGroq(key, model, messages);
      else if (key.provider === "gemini") reply = await callGemini(key, model, messages);
      else if (key.provider === "openrouter") reply = await callOpenRouter(key, model, messages);
      else throw new AiError(400, `Unknown provider ${key.provider}`);
      if (!reply.trim()) throw new AiError(502, "Empty reply from provider");
      await recordUsage(key.id, Math.ceil(reply.length / 4), true);
      return { reply: reply.trim(), provider: key.provider, model };
    } catch (e: any) {
      errors.push(`${key.provider}/${model}: ${e.message || e}`);
      await recordUsage(key.id, 0, false);
      // 429 / quota / 5xx -> try the next key. 4xx auth errors -> also try next.
      continue;
    }
  }
  throw new AiError(503, `All AI keys failed: ${errors.join(" | ")}`);
}

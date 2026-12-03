import { supabase, supabaseConfigured } from "./supabase";

export type Provider = "groq" | "gemini" | "openrouter";

export interface ApiKey {
  id: string;
  provider: Provider;
  model: string;
  key: string; // full secret — never send to clients, never log
  label?: string;
  dailyLimit?: number | null;
  enabled: boolean;
  usageCount: number;
}

export interface PoolKey {
  id: string;
  provider: Provider;
  model: string;
  key: string;
}

/** Parse the optional AI_KEYS env seed: "provider:model:key,provider:model:key" */
function envSeedKeys(): PoolKey[] {
  const raw = process.env.AI_KEYS || "";
  const out: PoolKey[] = [];
  for (const part of raw.split(",")) {
    const [provider, model, key] = part.trim().split(":");
    if (provider && model && key) {
      out.push({ id: `env:${provider}:${model}`, provider: provider as Provider, model, key });
    }
  }
  return out;
}

let roundRobin = 0;

/** Load all enabled keys: Supabase table first, env seed as fallback. */
export async function loadKeyPool(): Promise<PoolKey[]> {
  const pool: PoolKey[] = [];
  if (supabaseConfigured()) {
    try {
      const { data, error } = await supabase()
        .from("api_keys")
        .select("id, provider, model, key, enabled")
        .eq("enabled", true)
        .order("created_at", { ascending: true });
      if (!error && data) {
        for (const row of data as any[]) {
          pool.push({ id: row.id, provider: row.provider, model: row.model, key: row.key });
        }
      }
    } catch {
      // DB unreachable — fall through to env keys
    }
  }
  pool.push(...envSeedKeys());
  return pool;
}

/** Round-robin ordered pool: each request starts at the next key. */
export async function orderedPool(): Promise<PoolKey[]> {
  const pool = await loadKeyPool();
  if (pool.length === 0) return pool;
  const start = roundRobin % pool.length;
  roundRobin += 1;
  return [...pool.slice(start), ...pool.slice(0, start)];
}

/** Record usage for a key (best-effort; never fails the request). */
export async function recordUsage(keyId: string, tokens: number, ok: boolean): Promise<void> {
  if (!supabaseConfigured() || keyId.startsWith("env:")) return;
  try {
    await supabase().from("usage_log").insert({
      api_key_id: keyId,
      tokens,
      ok,
    });
    await supabase().rpc("bump_key_usage", { p_key_id: keyId });
  } catch {
    // usage logging must never break answers
  }
}

/** Mask a key for admin display: show first 4 + last 4 chars only. */
export function maskKey(key: string): string {
  if (key.length <= 10) return "***";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

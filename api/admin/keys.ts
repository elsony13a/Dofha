import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../../lib/supabase";
import { maskKey } from "../../lib/keys";
import { readJson, sendJson, sendError, requireAdmin } from "../../lib/http";

/**
 * Admin key pool management. Requires header x-admin-token: <ADMIN_TOKEN>.
 *
 * GET    /api/admin/keys     -> list keys (masked, never full secrets)
 * POST   /api/admin/keys     { provider, model, key, label?, dailyLimit? } -> add
 * DELETE /api/admin/keys?id=<uuid>  -> disable (soft delete)
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (!requireAdmin(req, res)) return;
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Supabase is not configured: set SUPABASE_URL and SUPABASE_SERVICE_KEY.");
  }
  const db = supabase();

  if (req.method === "GET") {
    const { data, error } = await db
      .from("api_keys")
      .select("id, provider, model, key, label, daily_limit, enabled, usage_count, created_at")
      .order("created_at", { ascending: true });
    if (error) return sendError(res, 500, error.message);
    const keys = (data || []).map((k: any) => ({ ...k, key: maskKey(k.key) }));
    return sendJson(res, 200, { ok: true, keys });
  }

  if (req.method === "POST") {
    const body = await readJson(req);
    const { provider, model, key, label, dailyLimit } = body;
    if (!provider || !model || !key) return sendError(res, 400, "provider, model and key are required.");
    if (!["groq", "gemini", "openrouter"].includes(provider)) {
      return sendError(res, 400, "provider must be groq, gemini or openrouter.");
    }
    const { data, error } = await db
      .from("api_keys")
      .insert({ provider, model, key: String(key).trim(), label: label || null, daily_limit: dailyLimit || null, enabled: true })
      .select("id, provider, model, label, daily_limit, enabled, created_at")
      .single();
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true, key: data });
  }

  if (req.method === "DELETE") {
    const id = String(req.query.id || "");
    if (!id) return sendError(res, 400, "id query param is required.");
    const { error } = await db.from("api_keys").update({ enabled: false }).eq("id", id);
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true, disabled: id });
  }

  return sendError(res, 405, "GET, POST or DELETE only.");
}

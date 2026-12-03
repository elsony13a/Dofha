import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../../lib/supabase";
import { sendJson, sendError, requireAdmin } from "../../lib/http";

/**
 * GET /api/admin/usage — per-key usage totals + today's AI calls.
 * Requires header x-admin-token: <ADMIN_TOKEN>.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (!requireAdmin(req, res)) return;
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Supabase is not configured.");
  }
  const db = supabase();
  const { data: keys } = await db
    .from("api_keys")
    .select("id, provider, model, label, enabled, usage_count")
    .order("created_at", { ascending: true });
  const today = new Date().toISOString().slice(0, 10);
  const { data: quota } = await db
    .from("chat_quota")
    .select("kind, used")
    .eq("day", today);
  const callsToday = (quota || []).reduce((sum: number, r: any) => sum + (r.used || 0), 0);
  return sendJson(res, 200, {
    ok: true,
    day: today,
    callsToday,
    byKind: quota || [],
    keys: keys || [],
  });
}

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../../lib/supabase";
import { readJson, sendJson, sendError, requireAdmin, validGroup } from "../../lib/http";
import { tokensForTarget, sendPush } from "../../lib/fcm";

/**
 * Admin: create a task for the whole batch or one group (V12).
 * Requires header x-admin-token: <ADMIN_TOKEN env var>.
 *
 * POST /api/admin/tasks
 *   { title, description?, instructor?, target: "all" | "group",
 *     group?: "1".."4" (required when target=group),
 *     dueAt?: ISO date-time string }
 *   -> { ok, task, fcm }
 *
 * Students read it with GET /api/tasks?studentId=..&group=.. — only their
 * own group's tasks (or batch-wide ones) are returned. After saving, it
 * also sends a real FCM push (with the app's custom chime sound) to the
 * matching devices — that part needs FIREBASE_SERVICE_ACCOUNT_JSON in
 * Vercel; without it the push is skipped and students see the task when
 * they open the app. NOTE: the admin_tasks table must exist in Supabase
 * — run the section 10 SQL in supabase/schema.sql in the SQL Editor.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (!requireAdmin(req, res)) return;
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Tasks need Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql.");
  }
  const body = await readJson(req);
  const { title, description, instructor, target, group, dueAt } = body;
  if (!title || !String(title).trim()) {
    return sendError(res, 400, "title is required.");
  }
  if (!["all", "group"].includes(target)) {
    return sendError(res, 400, 'target must be "all" or "group".');
  }
  if (target === "group" && !validGroup(group)) {
    return sendError(res, 400, "Group must be 1-4.");
  }
  let due: string | null = null;
  if (dueAt) {
    const d = new Date(String(dueAt));
    if (isNaN(d.getTime())) return sendError(res, 400, "dueAt must be a valid date-time.");
    due = d.toISOString();
  }
  const db = supabase();
  const { data, error } = await db
    .from("admin_tasks")
    .insert({
      title: String(title).slice(0, 200),
      description: String(description || "").slice(0, 2000),
      instructor_name: String(instructor || "").slice(0, 100),
      target_type: target,
      target_group: target === "group" ? String(group) : null,
      due_at: due,
      created_by: "admin",
    })
    .select("id, title, description, instructor_name, target_type, target_group, due_at, created_at")
    .single();
  if (error) return sendError(res, 500, error.message);
  // Real push outside the app (FCM, custom chime sound). Skipped silently
  // when Firebase is not configured in Vercel.
  const tokens = await tokensForTarget(
    db,
    target,
    target === "group" ? String(group) : null,
    null
  );
  const who = target === "group" ? `جروب ${group}` : "كل الدفعة";
  const fcm = await sendPush(
    db,
    tokens,
    `تاسك جديد 📋: ${String(title).slice(0, 120)}`,
    `${who}${instructor ? ` • بشمهندس ${String(instructor).slice(0, 60)}` : ""}${due ? ` • التسليم: ${due.slice(0, 10)}` : ""}`
  );
  return sendJson(res, 200, { ok: true, task: data, fcm });
}

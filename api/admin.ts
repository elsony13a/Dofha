import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../lib/supabase";
import { maskKey } from "../lib/keys";
import { readJson, sendJson, sendError, requireAdmin, validGroup } from "../lib/http";
import { tokensForTarget, sendPush } from "../lib/fcm";

/**
 * Admin router — one serverless function for all admin endpoints, to stay
 * under Vercel's Hobby-plan limit of 12 functions per deployment.
 * Every route requires header x-admin-token: <redacted>
 *
 * vercel.json rewrites:
 *   POST           /api/admin/notify -> /api/admin?route=notify
 *   GET/POST/DELETE /api/admin/keys  -> /api/admin?route=keys
 *   GET            /api/admin/usage  -> /api/admin?route=usage
 *   POST           /api/admin/tasks  -> /api/admin?route=tasks
 *
 * Each handler below is the logic of the old api/admin/notify.ts,
 * api/admin/keys.ts, api/admin/usage.ts and api/admin/tasks.ts — same
 * request and response shapes, same auth, same FCM behaviour.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const route = String(req.query.route || "");
  if (route === "notify") return notifyHandler(req, res);
  if (route === "keys") return keysHandler(req, res);
  if (route === "usage") return usageHandler(req, res);
  if (route === "tasks") return adminTasksHandler(req, res);
  return sendError(res, 404, "Unknown admin route.");
}

/**
 * Admin: send a notification to the whole batch, one group, or one student.
 * Requires header x-admin-token: <redacted>
 *
 * POST /api/admin/notify
 *   { title, body, target: "all" | "group" | "student",
 *     group?: "1".."4" (required when target=group),
 *     studentId?: string (required when target=student) }
 *   -> { ok, notification }
 *
 * Students read it back with GET /api/notifications?studentId=..&group=..
 * After saving, it also sends a real FCM push to the matching devices
 * (lib/fcm.ts) — that part needs FIREBASE_SERVICE_ACCOUNT_JSON in Vercel;
 * without it the push is skipped and the in-app polling still works.
 * NOTE: the app_notifications table must exist in Supabase — run the
 * section 8 SQL in supabase/schema.sql in the Supabase SQL Editor.
 */
async function notifyHandler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (!requireAdmin(req, res)) return;
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Notifications need Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql.");
  }
  const body = await readJson(req);
  const { title, body: text, target, group, studentId } = body;
  if (!title || !String(title).trim() || !text || !String(text).trim()) {
    return sendError(res, 400, "title and body are required.");
  }
  if (!["all", "group", "student"].includes(target)) {
    return sendError(res, 400, 'target must be "all", "group" or "student".');
  }
  if (target === "group" && !validGroup(group)) {
    return sendError(res, 400, "Group must be 1-4.");
  }
  if (target === "student" && (!studentId || !String(studentId).trim())) {
    return sendError(res, 400, "studentId is required when target is student.");
  }
  const db = supabase();
  const { data, error } = await db
    .from("app_notifications")
    .insert({
      title: String(title).slice(0, 200),
      body: String(text).slice(0, 2000),
      target_type: target,
      target_group: target === "group" ? String(group) : null,
      target_student_id: target === "student" ? String(studentId).trim() : null,
      created_by: "admin",
    })
    .select("id, title, body, target_type, target_group, target_student_id, created_at")
    .single();
  if (error) return sendError(res, 500, error.message);
  // Real push outside the app (FCM). If Firebase is not configured yet
  // (no FIREBASE_SERVICE_ACCOUNT_JSON in Vercel), this is skipped and the
  // notification is still visible in-app via GET /api/notifications polling.
  const tokens = await tokensForTarget(
    db,
    target,
    target === "group" ? String(group) : null,
    target === "student" ? String(studentId).trim() : null
  );
  const fcm = await sendPush(db, tokens, String(title).slice(0, 200), String(text).slice(0, 2000));
  return sendJson(res, 200, { ok: true, notification: data, fcm });
}

/**
 * Admin key pool management. Requires header x-admin-token: <redacted>
 *
 * GET    /api/admin/keys     -> list keys (masked, never full secrets)
 * POST   /api/admin/keys     { provider, model, key, label?, dailyLimit? } -> add
 * DELETE /api/admin/keys?id=<uuid>  -> disable (soft delete)
 */
async function keysHandler(req: VercelRequest, res: VercelResponse) {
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

/**
 * GET /api/admin/usage — per-key usage totals + today's AI calls.
 * Requires header x-admin-token: <redacted>
 */
async function usageHandler(req: VercelRequest, res: VercelResponse) {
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

/**
 * Admin: create a task for the whole batch or one group (V12).
 * Requires header x-admin-token: <redacted>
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
async function adminTasksHandler(req: VercelRequest, res: VercelResponse) {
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

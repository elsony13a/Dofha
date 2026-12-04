import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../../lib/supabase";
import { readJson, sendJson, sendError, requireAdmin, validGroup } from "../../lib/http";
import { tokensForTarget, sendPush } from "../../lib/fcm";

/**
 * Admin: send a notification to the whole batch, one group, or one student.
 * Requires header x-admin-token: <ADMIN_TOKEN env var>.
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
export default async function handler(req: VercelRequest, res: VercelResponse) {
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

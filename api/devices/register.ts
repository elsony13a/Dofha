import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../../lib/supabase";
import { readJson, sendJson, sendError, validGroup } from "../../lib/http";

/**
 * Register (or refresh) a device's FCM token for real push notifications.
 * Called by the APK on login and whenever Firebase rotates the token.
 *
 * POST /api/devices/register
 *   { studentId, group: "1".."4", fcmToken }
 *   -> { ok: true }
 *
 * No auth header: the token itself is device-scoped, and the endpoint
 * only ever writes that student's own row. A token is upserted by
 * (student_id, fcm_token); an old token for the same student is left in
 * place until FCM reports it invalid (then /api/admin/notify deletes it).
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Push registration needs Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql.");
  }
  const body = await readJson(req);
  const { studentId, group, fcmToken } = body;
  if (!studentId || !String(studentId).trim()) {
    return sendError(res, 400, "studentId is required.");
  }
  if (!validGroup(group)) {
    return sendError(res, 400, "Group must be 1-4.");
  }
  if (!fcmToken || !String(fcmToken).trim() || String(fcmToken).length < 20) {
    return sendError(res, 400, "A valid fcmToken is required.");
  }
  const db = supabase();
  const { error } = await db.from("devices").upsert(
    {
      student_id: String(studentId).trim(),
      group_no: String(group),
      fcm_token: String(fcmToken).trim(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "student_id,fcm_token" }
  );
  if (error) return sendError(res, 500, error.message);
  return sendJson(res, 200, { ok: true });
}

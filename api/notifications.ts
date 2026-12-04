import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../lib/supabase";
import { sendJson, sendError, validGroup } from "../lib/http";

/**
 * Student-facing notifications (read-only).
 *
 * GET /api/notifications?studentId=...&group=...
 *   -> { ok, notifications: [...] } newest first, limit 50.
 * Returns notifications targeted to: the whole batch ('all'), the
 * student's own group ('group' + target_group), or that student ID
 * ('student' + target_student_id). At least one of studentId/group is
 * required. No auth header needed — the query itself is the scope.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "GET") return sendError(res, 405, "GET only.");
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Notifications need Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql.");
  }
  const studentId = req.query.studentId ? String(req.query.studentId) : null;
  const group = req.query.group ? String(req.query.group) : null;
  if (!studentId && !group) {
    return sendError(res, 400, "studentId or group is required.");
  }
  if (group && !validGroup(group)) {
    return sendError(res, 400, "Group must be 1-4.");
  }
  const db = supabase();
  // Supabase .or() with PostgREST syntax: all, or this group, or this student.
  const orParts = ["target_type.eq.all"];
  if (group) orParts.push(`and(target_type.eq.group,target_group.eq.${group})`);
  if (studentId) orParts.push(`and(target_type.eq.student,target_student_id.eq.${studentId})`);
  const { data, error } = await db
    .from("app_notifications")
    .select("id, title, body, target_type, target_group, target_student_id, created_by, created_at")
    .or(orParts.join(","))
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return sendError(res, 500, error.message);
  const notifications = (data || []).map((n: any) => ({
    id: n.id,
    title: n.title,
    body: n.body,
    target: n.target_type === "all" ? "all" : n.target_type === "group" ? "group" : "id",
    targetValue: n.target_type === "group" ? n.target_group : n.target_type === "student" ? n.target_student_id : "",
    createdAt: n.created_at,
  }));
  return sendJson(res, 200, { ok: true, notifications });
}

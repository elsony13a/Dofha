import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../lib/supabase";
import { sendJson, sendError, validGroup } from "../lib/http";

/**
 * Student-facing admin tasks (read-only).
 *
 * GET /api/tasks?studentId=...&group=...
 *   -> { ok, tasks: [...] } newest first, limit 100.
 * Returns tasks targeted to the whole batch ('all') or to the student's
 * own group ('group' + target_group). Students CANNOT create tasks here
 * — only the admin can (POST /api/admin/tasks). At least one of
 * studentId/group is required. No auth header needed — the query itself
 * is the scope.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "GET") return sendError(res, 405, "GET only.");
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Tasks need Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql.");
  }
  const group = req.query.group ? String(req.query.group) : null;
  const studentId = req.query.studentId ? String(req.query.studentId) : null;
  if (!studentId && !group) {
    return sendError(res, 400, "studentId or group is required.");
  }
  if (group && !validGroup(group)) {
    return sendError(res, 400, "Group must be 1-4.");
  }
  const db = supabase();
  const orParts = ["target_type.eq.all"];
  if (group) orParts.push(`and(target_type.eq.group,target_group.eq.${group})`);
  const { data, error } = await db
    .from("admin_tasks")
    .select("id, title, description, instructor_name, target_type, target_group, due_at, created_by, created_at")
    .or(orParts.join(","))
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return sendError(res, 500, error.message);
  const tasks = (data || []).map((t: any) => ({
    id: t.id,
    title: t.title,
    description: t.description || "",
    instructor: t.instructor_name || "",
    target: t.target_type,
    group: t.target_group || "",
    dueAt: t.due_at || "",
    createdAt: t.created_at,
  }));
  return sendJson(res, 200, { ok: true, tasks });
}

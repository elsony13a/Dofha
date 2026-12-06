import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase, supabaseConfigured } from "../lib/supabase";
import { roomsHandler, voiceTokenHandler } from "../lib/rooms";
import { readJson, sendJson, sendError, validGroup } from "../lib/http";

/**
 * Student-facing router — one serverless function for community,
 * notifications and device registration, to stay under Vercel's Hobby-plan
 * limit of 12 functions per deployment.
 *
 * vercel.json rewrites:
 *   GET/POST /api/community              -> /api/community?route=community
 *   GET      /api/notifications          -> /api/community?route=notifications
 *   POST     /api/devices/register       -> /api/community?route=devices
 *   GET/POST /api/rooms                  -> /api/community?route=rooms
 *     (Shared Study Rooms — logic in lib/rooms.ts)
 *   POST     /api/rooms/voice-token       -> /api/community?route=voice-token
 *     (LiveKit voice token — logic in lib/rooms.ts, voiceTokenHandler)
 *
 * Each handler below is the logic of the old api/community.ts,
 * api/notifications.ts and api/devices/register.ts — same request and
 * response shapes, same errors.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const route = String(req.query.route || "community");
  if (route === "community") return communityHandler(req, res);
  if (route === "notifications") return notificationsHandler(req, res);
  if (route === "devices") return devicesHandler(req, res);
  if (route === "rooms") return roomsHandler(req, res);
  if (route === "voice-token") return voiceTokenHandler(req, res);
  return sendError(res, 404, "Unknown route.");
}

/**
 * Community API (shared across devices — needs Supabase).
 *
 * GET  /api/community?type=posts&room=general            -> list posts
 * GET  /api/community?type=posts&room=group:2            -> group room (student must belong to that group)
 * POST /api/community  { action:"post", studentId, name, group, room, text }
 * POST /api/community  { action:"like", postId, studentId }
 * POST /api/community  { action:"summary", studentId, name, group, lessonId, title, text }
 * POST /api/community  { action:"rate", summaryId, studentId, stars }
 * GET  /api/community?type=summaries&lessonId=1         -> lesson summaries + best
 *
 * Rooms: "general" (everyone) or "group:1".."group:4" (members only).
 */
async function communityHandler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Community needs Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql.");
  }
  const db = supabase();

  if (req.method === "GET") {
    const type = String(req.query.type || "posts");
    if (type === "summaries") {
      const lessonId = req.query.lessonId ? String(req.query.lessonId) : null;
      let q = db.from("summaries").select("*, summary_ratings(stars)").order("created_at", { ascending: false }).limit(50);
      if (lessonId) q = q.eq("lesson_id", lessonId);
      const { data, error } = await q;
      if (error) return sendError(res, 500, error.message);
      const summaries = (data || []).map((s: any) => {
        const ratings = (s.summary_ratings || []).map((r: any) => r.stars);
        const avg = ratings.length ? ratings.reduce((a: number, b: number) => a + b, 0) / ratings.length : 0;
        return { ...s, summary_ratings: undefined, avgStars: Math.round(avg * 10) / 10, ratingsCount: ratings.length };
      });
      summaries.sort((a: any, b: any) => b.avgStars - a.avgStars || b.ratingsCount - a.ratingsCount);
      const best = summaries[0]?.ratingsCount ? summaries[0] : null;
      return sendJson(res, 200, { ok: true, summaries, best });
    }
    // posts
    const room = String(req.query.room || "general");
    const group = req.query.group ? String(req.query.group) : null;
    if (room.startsWith("group:") && group && room !== `group:${group}`) {
      return sendError(res, 403, "You can only read your own group's room.");
    }
    const { data, error } = await db
      .from("community_posts")
      .select("*")
      .eq("room", room)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true, posts: data || [] });
  }

  if (req.method !== "POST") return sendError(res, 405, "GET or POST only.");
  const body = await readJson(req);
  const { action } = body;

  if (action === "post") {
    const { studentId, name, group, room, text } = body;
    if (!studentId || !text || !String(text).trim()) return sendError(res, 400, "studentId and text are required.");
    if (!validGroup(group)) return sendError(res, 400, "Group must be 1-4.");
    const r = String(room || "general");
    if (r.startsWith("group:") && r !== `group:${group}`) {
      return sendError(res, 403, "You can only post in your own group's room.");
    }
    const { data, error } = await db
      .from("community_posts")
      .insert({ student_id: String(studentId), name: String(name || "طالب"), group_no: String(group), room: r, text: String(text).slice(0, 2000) })
      .select()
      .single();
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true, post: data });
  }

  if (action === "like") {
    const { postId } = body;
    if (!postId) return sendError(res, 400, "postId is required.");
    const { error } = await db.rpc("like_post", { p_post_id: postId });
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true });
  }

  if (action === "summary") {
    const { studentId, name, group, lessonId, title, text } = body;
    if (!studentId || !lessonId || !title || !text) return sendError(res, 400, "studentId, lessonId, title and text are required.");
    if (!validGroup(group)) return sendError(res, 400, "Group must be 1-4.");
    const { data, error } = await db
      .from("summaries")
      .insert({ student_id: String(studentId), name: String(name || "طالب"), group_no: String(group), lesson_id: String(lessonId), title: String(title).slice(0, 200), text: String(text).slice(0, 10000) })
      .select()
      .single();
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true, summary: data });
  }

  if (action === "rate") {
    const { summaryId, studentId, stars } = body;
    if (!summaryId || !studentId || !stars) return sendError(res, 400, "summaryId, studentId and stars are required.");
    const n = Number(stars);
    if (n < 1 || n > 5) return sendError(res, 400, "Stars must be 1-5.");
    const { data: s } = await db.from("summaries").select("student_id").eq("id", summaryId).maybeSingle();
    if (s && s.student_id === String(studentId)) return sendError(res, 400, "You cannot rate your own summary.");
    const { error } = await db.from("summary_ratings").upsert(
      { summary_id: summaryId, student_id: String(studentId), stars: n },
      { onConflict: "summary_id,student_id" }
    );
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 400, "Unknown action.");
}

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
async function notificationsHandler(req: VercelRequest, res: VercelResponse) {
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
async function devicesHandler(req: VercelRequest, res: VercelResponse) {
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

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { askPool } from "../lib/ai";
import { checkAndConsume, capMessage } from "../lib/caps";
import { readJson, sendJson, sendError } from "../lib/http";
import { supabase, supabaseConfigured } from "../lib/supabase";

/**
 * POST /api/chat
 * Body: { studentId, group, lessonId, lessonTitle, lessonText, message, history? }
 * Live chat with Hamadeh (via the AI key pool + Hamadeh persona).
 * Daily cap: 30 messages per student.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  const body = await readJson(req);
  const { studentId, group, lessonId, lessonTitle, lessonText, message, history } = body;
  if (!studentId || typeof message !== "string" || !message.trim()) {
    return sendError(res, 400, "studentId and message are required.");
  }
  if (message.length > 1200) return sendError(res, 400, "Message too long (max 1200 chars).");
  if (group && !["1", "2", "3", "4"].includes(String(group))) {
    return sendError(res, 400, "Group must be 1-4.");
  }

  const quota = await checkAndConsume(String(studentId), "chat");
  if (!quota.ok) return sendError(res, 429, capMessage("chat", quota.limit));

  try {
    const { reply, provider, model } = await askPool({
      lessonText: lessonText ? String(lessonText) : undefined,
      lessonTitle: lessonTitle ? String(lessonTitle) : undefined,
      question: message,
      history: Array.isArray(history) ? history.slice(-10) : undefined,
    });
    if (supabaseConfigured()) {
      try {
        await supabase().from("chat_messages").insert({
          student_id: String(studentId),
          lesson_id: lessonId ? String(lessonId) : null,
          role: "user",
          content: message,
        });
        await supabase().from("chat_messages").insert({
          student_id: String(studentId),
          lesson_id: lessonId ? String(lessonId) : null,
          role: "assistant",
          content: reply,
        });
      } catch {
        // chat history must never break the reply
      }
    }
    return sendJson(res, 200, { ok: true, reply, provider, model, usedToday: quota.used, limit: quota.limit });
  } catch (e: any) {
    return sendError(res, e.status || 503, e.message || "AI failed.");
  }
}

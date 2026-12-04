import type { VercelRequest, VercelResponse } from "@vercel/node";
import { askPool } from "../lib/ai";
import { checkAndConsume, capMessage } from "../lib/caps";
import { readJson, sendJson, sendError } from "../lib/http";
import { supabase, supabaseConfigured } from "../lib/supabase";

/**
 * AI router — one serverless function for all four AI endpoints, to stay
 * under Vercel's Hobby-plan limit of 12 functions per deployment.
 *
 * vercel.json rewrites:
 *   POST /api/chat      -> /api/ai?route=chat
 *   POST /api/explain   -> /api/ai?route=explain
 *   POST /api/summarize -> /api/ai?route=summarize
 *   POST /api/generate  -> /api/ai?route=generate
 *
 * Each handler below is byte-for-byte the logic of the old api/chat.ts,
 * api/explain.ts, api/summarize.ts and api/generate.ts — same request and
 * response shapes, same daily caps, same errors.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const route = String(req.query.route || "");
  if (route === "chat") return chatHandler(req, res);
  if (route === "explain") return explainHandler(req, res);
  if (route === "summarize") return summarizeHandler(req, res);
  if (route === "generate") return generateHandler(req, res);
  return sendError(res, 404, "Unknown AI route.");
}

/**
 * POST /api/chat
 * Body: { studentId, group, lessonId, lessonTitle, lessonText, message, history? }
 * Live chat with Hamadeh (via the AI key pool + Hamadeh persona).
 * Daily cap: 30 messages per student.
 */
async function chatHandler(req: VercelRequest, res: VercelResponse) {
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

/**
 * POST /api/explain
 * Body: { studentId, lessonTitle, lessonText, question, correctAnswer, studentAnswer }
 * Explains a wrong quiz question in Egyptian Arabic. Cap: 20/day.
 */
async function explainHandler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  const body = await readJson(req);
  const { studentId, lessonTitle, lessonText, question, correctAnswer, studentAnswer } = body;
  if (!studentId || !question) return sendError(res, 400, "studentId and question are required.");

  const quota = await checkAndConsume(String(studentId), "explain");
  if (!quota.ok) return sendError(res, 429, capMessage("explain", quota.limit));

  try {
    const { reply, provider, model } = await askPool({
      lessonText: lessonText ? String(lessonText) : undefined,
      lessonTitle: lessonTitle ? String(lessonTitle) : undefined,
      question: String(question),
      extraInstruction: [
        "اشرح للطالب ليه إجابته غلط والإجابة الصح إيه، بالمصري وببساطة.",
        `إجابة الطالب: ${studentAnswer || "(مش موجودة)"}`,
        `الإجابة الصح: ${correctAnswer || "(مش موجودة)"}`,
        "ابدأ بجملة تشجيع، واختم بسؤال: تحب أديك سؤال شبهه تجرب فيه؟",
      ].join("\n"),
    });
    return sendJson(res, 200, { ok: true, reply, provider, model, usedToday: quota.used, limit: quota.limit });
  } catch (e: any) {
    return sendError(res, e.status || 503, e.message || "AI failed.");
  }
}

/**
 * POST /api/summarize
 * Body: { studentId, lessonTitle, lessonText }
 * Lesson summary + 10 key points, in Egyptian Arabic. Cap: 10/day.
 */
async function summarizeHandler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  const body = await readJson(req);
  const { studentId, lessonTitle, lessonText } = body;
  if (!studentId || !lessonText) return sendError(res, 400, "studentId and lessonText are required.");

  const quota = await checkAndConsume(String(studentId), "summarize");
  if (!quota.ok) return sendError(res, 429, capMessage("summarize", quota.limit));

  try {
    const { reply, provider, model } = await askPool({
      lessonText: String(lessonText),
      lessonTitle: lessonTitle ? String(lessonTitle) : undefined,
      question: "لخّص الدرس ده بالمصري وببساطة.",
      extraInstruction:
        "الرد يكون: ملخص قصير في 5-7 سطور، وبعدين قائمة «أهم 10 نقط» مرقمة، كل نقطة سطر واحد. بالمصري بس، ومن نص الدرس بس.",
    });
    return sendJson(res, 200, { ok: true, reply, provider, model, usedToday: quota.used, limit: quota.limit });
  } catch (e: any) {
    return sendError(res, e.status || 503, e.message || "AI failed.");
  }
}

/**
 * POST /api/generate
 * Body: { studentId, lessonTitle, lessonText }
 * Generates exactly 5 new MCQs from the lesson (JSON array). Cap: 10/day.
 * Response: { ok, questions: [{q, options[4], answer, why}], provider, model }
 */
async function generateHandler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  const body = await readJson(req);
  const { studentId, lessonTitle, lessonText } = body;
  if (!studentId || !lessonText) return sendError(res, 400, "studentId and lessonText are required.");

  const quota = await checkAndConsume(String(studentId), "generate");
  if (!quota.ok) return sendError(res, 429, capMessage("generate", quota.limit));

  try {
    const { reply, provider, model } = await askPool({
      lessonText: String(lessonText),
      lessonTitle: lessonTitle ? String(lessonTitle) : undefined,
      question: "ولّد 5 أسئلة اختيار من متعدد جديدة من الدرس ده.",
      extraInstruction: [
        "ولّد بالظبط 5 أسئلة، كل سؤال من نص الدرس بس، بإجابة واحدة صح من 4 اختيارات.",
        "الرد يكون JSON فقط، من غير أي كلام قبله أو بعده، بالشكل ده:",
        '[{"q":"...","options":["...","...","...","..."],"answer":0,"why":"شرح بالمصري ليه دي الصح"}]',
        "الأسئلة والاختيارات والشرح كلهم بالمصري. answer هو رقم الاختيار الصح (0-3).",
      ].join("\n"),
      hard: true,
    });
    let questions: any[] = [];
    try {
      const start = reply.indexOf("[");
      const end = reply.lastIndexOf("]");
      questions = JSON.parse(reply.slice(start, end + 1));
    } catch {
      return sendError(res, 502, "The AI returned questions in a bad format. Try again.");
    }
    questions = questions.filter((q) => q && q.q && Array.isArray(q.options) && q.options.length === 4).slice(0, 5);
    return sendJson(res, 200, { ok: true, questions, provider, model, usedToday: quota.used, limit: quota.limit });
  } catch (e: any) {
    return sendError(res, e.status || 503, e.message || "AI failed.");
  }
}

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { askPool } from "../lib/ai";
import { checkAndConsume, capMessage } from "../lib/caps";
import { readJson, sendJson, sendError } from "../lib/http";

/**
 * POST /api/explain
 * Body: { studentId, lessonTitle, lessonText, question, correctAnswer, studentAnswer }
 * Explains a wrong quiz question in Egyptian Arabic. Cap: 20/day.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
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

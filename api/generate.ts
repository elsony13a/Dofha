import type { VercelRequest, VercelResponse } from "@vercel/node";
import { askPool } from "../lib/ai";
import { checkAndConsume, capMessage } from "../lib/caps";
import { readJson, sendJson, sendError } from "../lib/http";

/**
 * POST /api/generate
 * Body: { studentId, lessonTitle, lessonText }
 * Generates exactly 5 new MCQs from the lesson (JSON array). Cap: 10/day.
 * Response: { ok, questions: [{q, options[4], answer, why}], provider, model }
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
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

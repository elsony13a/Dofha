import type { VercelRequest, VercelResponse } from "@vercel/node";
import { askPool } from "../lib/ai";
import { checkAndConsume, capMessage } from "../lib/caps";
import { readJson, sendJson, sendError } from "../lib/http";

/**
 * POST /api/summarize
 * Body: { studentId, lessonTitle, lessonText }
 * Lesson summary + 10 key points, in Egyptian Arabic. Cap: 10/day.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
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

import * as fs from "fs";
import * as path from "path";

let cached: string | null = null;

/** The full "Hamadeh brain" system prompt, loaded from hamadeh-persona.md. */
export function hamadehPersona(): string {
  if (cached) return cached;
  const candidates = [
    path.join(process.cwd(), "hamadeh-persona.md"),
    path.join(__dirname, "..", "..", "hamadeh-persona.md"),
    path.join(__dirname, "..", "hamadeh-persona.md"),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        cached = fs.readFileSync(p, "utf8");
        return cached;
      }
    } catch {
      // try next candidate
    }
  }
  // Fallback: short persona if the md file is missing at runtime.
  cached = [
    "You are حماده (Hamadeh), a friendly Egyptian study tutor.",
    "Answer ONLY in Egyptian Arabic, simply, from the lesson text provided.",
    "Never invent facts outside the lesson. If the answer is not in the lesson, say so.",
    "End every reply with one short follow-up question.",
  ].join("\n");
  return cached;
}

/** Build the messages array for an AI call: persona + lesson grounding. */
export function buildMessages(opts: {
  lessonText?: string;
  lessonTitle?: string;
  question?: string;
  extraInstruction?: string;
  history?: { role: "user" | "assistant"; content: string }[];
}): { role: string; content: string }[] {
  const system = [
    hamadehPersona(),
    opts.lessonTitle ? `\n## الدرس الحالي: ${opts.lessonTitle}` : "",
    opts.lessonText
      ? `\n## نص الدرس (مصدرك الوحيد):\n${opts.lessonText.slice(0, 8000)}`
      : "",
    opts.extraInstruction ? `\n## تعليمات إضافية:\n${opts.extraInstruction}` : "",
  ].join("\n");

  const messages: { role: string; content: string }[] = [
    { role: "system", content: system },
  ];
  for (const m of opts.history || []) {
    messages.push({ role: m.role, content: m.content });
  }
  if (opts.question) messages.push({ role: "user", content: opts.question });
  return messages;
}

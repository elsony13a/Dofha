import { supabase, supabaseConfigured } from "./supabase";

/** Per-student daily caps (same numbers as the Muse website version). */
export const DAILY_CAPS: Record<string, number> = {
  chat: 30,
  explain: 20,
  summarize: 10,
  generate: 10,
};

/** Check + consume one unit of a student's daily quota. Returns ok=false when capped. */
export async function checkAndConsume(
  studentId: string,
  kind: keyof typeof DAILY_CAPS
): Promise<{ ok: boolean; used: number; limit: number }> {
  const limit = DAILY_CAPS[kind];
  if (!supabaseConfigured()) {
    // No DB yet: allow (admin must configure Supabase before going public).
    return { ok: true, used: 0, limit };
  }
  const today = new Date().toISOString().slice(0, 10);
  const db = supabase();
  const { data } = await db
    .from("chat_quota")
    .select("used")
    .eq("student_id", studentId)
    .eq("kind", kind)
    .eq("day", today)
    .maybeSingle();
  const used = data?.used || 0;
  if (used >= limit) return { ok: false, used, limit };
  await db.from("chat_quota").upsert(
    { student_id: studentId, kind, day: today, used: used + 1 },
    { onConflict: "student_id,kind,day" }
  );
  return { ok: true, used: used + 1, limit };
}

export function capMessage(kind: string, limit: number): string {
  return `وصلت للحد اليومي بتاعك (${limit} مرة في اليوم) للنوع ده. جرّب تاني بكرة، أو اسأل في الـ Community — ممكن زميلك يكون عارف الإجابة.`;
}

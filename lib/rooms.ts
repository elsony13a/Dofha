import type { VercelRequest, VercelResponse } from "@vercel/node";
import { AccessToken } from "livekit-server-sdk";
import { askPool } from "./ai";
import { readJson, sendJson, sendError, validGroup } from "./http";
import { supabase, supabaseConfigured } from "./supabase";

/**
 * Shared Study Rooms (V20) — lives inside the community router
 * (api/community.ts, route=rooms) to stay under Vercel's Hobby-plan
 * limit of 12 serverless functions per deployment.
 *
 * vercel.json rewrite:
 *   GET/POST /api/rooms -> /api/community?route=rooms
 *
 * GET  /api/rooms?code=ABC123&studentId=..            -> full room state
 * GET  /api/rooms?code=ABC123&studentId=..&view=summary -> end-of-session summary
 * POST /api/rooms { action, ... }
 *   create { studentId, name, group, subject, lessonId, lessonTitle }
 *   join   { studentId, name, group, code }
 *   leave  { studentId, code }
 *   note   { studentId, name, code, text }
 *   pin    { studentId, code, noteId }            (host only)
 *   chat   { studentId, name, code, text }
 *   quizStart  { studentId, code, lessonId }      (any member)
 *   quizAnswer { studentId, name, code, sessionId, questionIdx, questionText, answer, correctAnswer, why }
 *   quizFinish { studentId, code, sessionId }
 *   askAi  { studentId, name, code, question, lessonTitle?, lessonText? } (cap 15 per room)
 *   pomodoro { studentId, code, mode: idle|study|break, minutes? }
 *   raiseHand { studentId, code, raised }
 *   mute   { studentId, code, targetId, muted }   (host only)
 *   remove { studentId, code, targetId }           (host only)
 *
 * Rules: max 6 members per room (enforced server-side); every write
 * requires membership; rooms with no activity for 2 hours auto-close
 * (lazy check on access — no background job, free-tier friendly).
 * Polling is client-side, only while the room screen is open (~5-10s).
 */

const STALE_MS = 2 * 60 * 60 * 1000;
const MAX_MEMBERS = 6;
const MAX_AI_PER_ROOM = 15;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function genCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

function isStale(room: any): boolean {
  if (!room?.last_activity_at) return false;
  return Date.now() - new Date(room.last_activity_at).getTime() > STALE_MS;
}

async function loadRoom(db: any, code: string): Promise<any | null> {
  const { data, error } = await db
    .from("study_rooms")
    .select("*")
    .eq("code", String(code).toUpperCase().trim())
    .maybeSingle();
  if (error || !data) return null;
  if (data.status === "open" && isStale(data)) {
    await db.from("study_rooms").update({ status: "closed" }).eq("id", data.id);
    data.status = "closed";
  }
  return data;
}

async function getMember(db: any, roomId: string, studentId: string): Promise<any | null> {
  const { data } = await db
    .from("room_members")
    .select("*")
    .eq("room_id", roomId)
    .eq("student_id", String(studentId))
    .maybeSingle();
  return data || null;
}

async function touchRoom(db: any, roomId: string): Promise<void> {
  await db
    .from("study_rooms")
    .update({ last_activity_at: new Date().toISOString() })
    .eq("id", roomId);
}

async function touchMember(db: any, roomId: string, studentId: string): Promise<void> {
  await db
    .from("room_members")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("room_id", roomId)
    .eq("student_id", String(studentId));
}

function publicRoom(room: any) {
  return {
    id: room.id,
    code: room.code,
    subject: room.subject,
    lessonId: room.lesson_id,
    lessonTitle: room.lesson_title,
    hostId: room.host_id,
    hostName: room.host_name,
    status: room.status,
    lastActivityAt: room.last_activity_at,
    createdAt: room.created_at,
  };
}

/** Full room state for the app: members, notes, chat, quiz, AI, pomodoro, points. */
async function roomState(db: any, room: any) {
  const [membersRes, notesRes, msgsRes, sessionsRes, aiRes, pomoRes] = await Promise.all([
    db.from("room_members").select("*").eq("room_id", room.id).order("created_at", { ascending: true }),
    db.from("room_notes").select("*").eq("room_id", room.id).order("created_at", { ascending: false }).limit(100),
    db.from("room_messages").select("*").eq("room_id", room.id).order("created_at", { ascending: true }).limit(100),
    db.from("room_quiz_sessions").select("*").eq("room_id", room.id).order("started_at", { ascending: false }).limit(5),
    db.from("room_ai_questions").select("*").eq("room_id", room.id).order("created_at", { ascending: false }).limit(15),
    db.from("room_pomodoro").select("*").eq("room_id", room.id).maybeSingle(),
  ]);
  const members = (membersRes.data || []).map((m: any) => ({
    id: m.id,
    studentId: m.student_id,
    name: m.name,
    group: m.group_no,
    role: m.role,
    muted: m.muted,
    handRaised: m.hand_raised,
    lastSeenAt: m.last_seen_at,
  }));
  const notes = (notesRes.data || []).map((n: any) => ({
    id: n.id,
    studentId: n.student_id,
    name: n.name,
    text: n.text,
    pinned: n.pinned,
    createdAt: n.created_at,
  }));
  notes.sort((a: any, b: any) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  const messages = (msgsRes.data || []).map((m: any) => ({
    id: m.id,
    studentId: m.student_id,
    name: m.name,
    text: m.text,
    createdAt: m.created_at,
  }));
  const sessions = sessionsRes.data || [];
  const activeSession = sessions.find((s: any) => s.status === "active") || null;
  // Answers for all recent sessions (points + progress + results).
  let answers: any[] = [];
  if (sessions.length) {
    const ids = sessions.map((s: any) => s.id);
    const { data } = await db.from("room_quiz_answers").select("*").in("session_id", ids).order("created_at", { ascending: true });
    answers = (data || []).map((a: any) => ({
      id: a.id,
      sessionId: a.session_id,
      studentId: a.student_id,
      name: a.name,
      questionIdx: a.question_idx,
      questionText: a.question_text,
      answer: a.answer,
      correctAnswer: a.correct_answer,
      correct: a.correct,
      why: a.why,
      createdAt: a.created_at,
    }));
  }
  // Points: 1 per correct answer, across all sessions of this room.
  const points: Record<string, { name: string; points: number; correct: number; total: number }> = {};
  for (const a of answers) {
    const p = points[a.studentId] || { name: a.name, points: 0, correct: 0, total: 0 };
    p.total += 1;
    if (a.correct) {
      p.correct += 1;
      p.points += 1;
    }
    points[a.studentId] = p;
  }
  const leaderboard = Object.entries(points)
    .map(([studentId, v]: any) => ({ studentId, ...v }))
    .sort((a: any, b: any) => b.points - a.points || b.correct - a.correct);
  const aiQuestions = (aiRes.data || []).map((q: any) => ({
    id: q.id,
    studentId: q.student_id,
    name: q.name,
    question: q.question,
    answer: q.answer,
    createdAt: q.created_at,
  }));
  const pomo = pomoRes.data
    ? { mode: pomoRes.data.mode, endsAt: pomoRes.data.ends_at, startedBy: pomoRes.data.started_by }
    : { mode: "idle", endsAt: null, startedBy: "" };
  return {
    room: publicRoom(room),
    members,
    memberCount: members.length,
    notes,
    messages,
    activeSession: activeSession
      ? { id: activeSession.id, lessonId: activeSession.lesson_id, status: activeSession.status, startedAt: activeSession.started_at }
      : null,
    sessions: sessions.map((s: any) => ({
      id: s.id,
      lessonId: s.lesson_id,
      status: s.status,
      startedAt: s.started_at,
      endedAt: s.ended_at,
    })),
    answers,
    leaderboard,
    aiQuestions,
    aiUsed: aiQuestions.length,
    aiLimit: MAX_AI_PER_ROOM,
    pomodoro: pomo,
  };
}

export async function roomsHandler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Rooms need Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql (§11).");
  }
  const db = supabase();

  // ---- GET: room state / summary ----
  if (req.method === "GET") {
    const code = String(req.query.code || "");
    const studentId = String(req.query.studentId || "");
    if (!code || !studentId) return sendError(res, 400, "code and studentId are required.");
    const room = await loadRoom(db, code);
    if (!room) return sendError(res, 404, "مفيش غرفة بالكود ده — اتأكد من الكود وجرّب تاني.");
    const member = await getMember(db, room.id, studentId);
    if (!member) return sendError(res, 403, "انت مش عضو في الغرفة دي — ادخل بالكود الأول.");
    await touchMember(db, room.id, studentId);
    if (String(req.query.view || "") === "summary") {
      const state = await roomState(db, room);
      const wrong = state.answers.filter((a: any) => !a.correct);
      return sendJson(res, 200, {
        ok: true,
        summary: {
          room: state.room,
          members: state.members,
          pinnedNotes: state.notes.filter((n: any) => n.pinned),
          notes: state.notes,
          wrongQuestions: wrong,
          leaderboard: state.leaderboard,
          aiQuestions: state.aiQuestions,
          aiUsed: state.aiUsed,
        },
      });
    }
    const state = await roomState(db, room);
    return sendJson(res, 200, { ok: true, ...state });
  }

  if (req.method !== "POST") return sendError(res, 405, "GET or POST only.");
  const body = await readJson(req);
  const action = String(body.action || "");

  // ---- CREATE ----
  if (action === "create") {
    const { studentId, name, group, subject, lessonId, lessonTitle } = body;
    if (!studentId || !subject || !lessonId) {
      return sendError(res, 400, "studentId, subject and lessonId are required.");
    }
    if (!validGroup(group)) return sendError(res, 400, "Group must be 1-4.");
    let code = "";
    let room: any = null;
    for (let i = 0; i < 5; i++) {
      code = genCode();
      const { data, error } = await db
        .from("study_rooms")
        .insert({
          code,
          subject: String(subject).slice(0, 100),
          lesson_id: String(lessonId),
          lesson_title: String(lessonTitle || "").slice(0, 200),
          host_id: String(studentId),
          host_name: String(name || "طالب").slice(0, 100),
          status: "open",
        })
        .select()
        .single();
      if (!error) {
        room = data;
        break;
      }
    }
    if (!room) return sendError(res, 500, "معرفتش أعمل الغرفة — جرّب تاني.");
    await db.from("room_members").insert({
      room_id: room.id,
      student_id: String(studentId),
      name: String(name || "طالب").slice(0, 100),
      group_no: String(group),
      role: "host",
    });
    return sendJson(res, 200, { ok: true, room: publicRoom(room), code });
  }

  // ---- All other actions need a room + membership ----
  const code = String(body.code || "");
  const studentId = String(body.studentId || "");
  if (!code || !studentId) return sendError(res, 400, "code and studentId are required.");
  const room = await loadRoom(db, code);
  if (!room) return sendError(res, 404, "مفيش غرفة بالكود ده — اتأكد من الكود وجرّب تاني.");
  if (room.status !== "open") return sendError(res, 410, "الغرفة دي اتقفلت (مفيهاش نشاط من ساعتين) — اعمل غرفة جديدة.");
  const member = await getMember(db, room.id, studentId);
  const name = String(body.name || member?.name || "طالب").slice(0, 100);

  if (action === "join") {
    if (!validGroup(body.group)) return sendError(res, 400, "Group must be 1-4.");
    if (member) {
      const state = await roomState(db, room);
      return sendJson(res, 200, { ok: true, alreadyMember: true, ...state });
    }
    const { count } = await db.from("room_members").select("id", { count: "exact", head: true }).eq("room_id", room.id);
    if ((count || 0) >= MAX_MEMBERS) {
      return sendError(res, 403, "الغرفة دي مليانة (6 طلاب) — جرّب غرفة تانية.");
    }
    const { error } = await db.from("room_members").insert({
      room_id: room.id,
      student_id: studentId,
      name,
      group_no: String(body.group),
      role: "member",
    });
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    const state = await roomState(db, room);
    return sendJson(res, 200, { ok: true, ...state });
  }

  if (!member) return sendError(res, 403, "انت مش عضو في الغرفة دي — ادخل بالكود الأول.");
  const isHost = member.role === "host";

  if (action === "leave") {
    await db.from("room_members").delete().eq("room_id", room.id).eq("student_id", studentId);
    const { data: rest } = await db
      .from("room_members")
      .select("*")
      .eq("room_id", room.id)
      .order("created_at", { ascending: true });
    if (!rest || rest.length === 0) {
      await db.from("study_rooms").update({ status: "closed" }).eq("id", room.id);
    } else if (isHost) {
      const next = rest[0];
      await db.from("room_members").update({ role: "host" }).eq("id", next.id);
      await db.from("study_rooms").update({ host_id: next.student_id, host_name: next.name }).eq("id", room.id);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (member.muted && (action === "note" || action === "chat" || action === "askAi")) {
    return sendError(res, 403, "صاحب الغرفة كتمك — مش هتقدر تبعت دلوقتي.");
  }

  if (action === "note") {
    const text = String(body.text || "").trim();
    if (!text) return sendError(res, 400, "text is required.");
    const { data, error } = await db
      .from("room_notes")
      .insert({ room_id: room.id, student_id: studentId, name, text: text.slice(0, 1000) })
      .select()
      .single();
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    return sendJson(res, 200, { ok: true, note: { id: data.id, studentId, name, text: data.text, pinned: false, createdAt: data.created_at } });
  }

  if (action === "pin") {
    if (!isHost) return sendError(res, 403, "التثبيت لصاحب الغرفة بس.");
    const noteId = String(body.noteId || "");
    if (!noteId) return sendError(res, 400, "noteId is required.");
    await db.from("room_notes").update({ pinned: false }).eq("room_id", room.id);
    const { error } = await db.from("room_notes").update({ pinned: true }).eq("id", noteId).eq("room_id", room.id);
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    return sendJson(res, 200, { ok: true });
  }

  if (action === "chat") {
    const text = String(body.text || "").trim();
    if (!text) return sendError(res, 400, "text is required.");
    const { data, error } = await db
      .from("room_messages")
      .insert({ room_id: room.id, student_id: studentId, name, text: text.slice(0, 2000) })
      .select()
      .single();
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    return sendJson(res, 200, { ok: true, message: { id: data.id, studentId, name, text: data.text, createdAt: data.created_at } });
  }

  if (action === "quizStart") {
    const lessonId = String(body.lessonId || room.lesson_id);
    await db.from("room_quiz_sessions").update({ status: "finished", ended_at: new Date().toISOString() }).eq("room_id", room.id).eq("status", "active");
    const { data, error } = await db
      .from("room_quiz_sessions")
      .insert({ room_id: room.id, lesson_id: lessonId, status: "active" })
      .select()
      .single();
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    return sendJson(res, 200, { ok: true, session: { id: data.id, lessonId: data.lesson_id, status: "active", startedAt: data.started_at } });
  }

  if (action === "quizAnswer") {
    const sessionId = String(body.sessionId || "");
    const questionIdx = Number(body.questionIdx);
    const answer = Number(body.answer);
    const correctAnswer = Number(body.correctAnswer);
    if (!sessionId || Number.isNaN(questionIdx) || Number.isNaN(answer) || Number.isNaN(correctAnswer)) {
      return sendError(res, 400, "sessionId, questionIdx, answer and correctAnswer are required.");
    }
    const { data: session } = await db.from("room_quiz_sessions").select("*").eq("id", sessionId).eq("room_id", room.id).maybeSingle();
    if (!session || session.status !== "active") return sendError(res, 400, "مفيش كويز شغال دلوقتي في الغرفة.");
    const correct = answer === correctAnswer;
    const { error } = await db.from("room_quiz_answers").upsert(
      {
        session_id: sessionId,
        student_id: studentId,
        name,
        question_idx: questionIdx,
        question_text: String(body.questionText || "").slice(0, 1000),
        answer,
        correct_answer: correctAnswer,
        correct,
        why: String(body.why || "").slice(0, 2000),
      },
      { onConflict: "session_id,student_id,question_idx" }
    );
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    return sendJson(res, 200, { ok: true, correct });
  }

  if (action === "quizFinish") {
    const sessionId = String(body.sessionId || "");
    if (!sessionId) return sendError(res, 400, "sessionId is required.");
    await db.from("room_quiz_sessions").update({ status: "finished", ended_at: new Date().toISOString() }).eq("id", sessionId).eq("room_id", room.id);
    await touchRoom(db, room.id);
    const state = await roomState(db, room);
    return sendJson(res, 200, { ok: true, ...state });
  }

  if (action === "askAi") {
    const question = String(body.question || "").trim();
    if (!question) return sendError(res, 400, "question is required.");
    if (question.length > 1200) return sendError(res, 400, "السؤال طويل أوي (أقصى حاجة 1200 حرف).");
    const { count } = await db.from("room_ai_questions").select("id", { count: "exact", head: true }).eq("room_id", room.id);
    if ((count || 0) >= MAX_AI_PER_ROOM) {
      return sendError(res, 429, "الغرفة دي خلصت أسئلة الـ AI بتاعتها (15 سؤال) — اعملوا غرفة جديدة لو محتاجين أكتر.");
    }
    try {
      const { reply, provider, model } = await askPool({
        lessonText: body.lessonText ? String(body.lessonText) : undefined,
        lessonTitle: body.lessonTitle ? String(body.lessonTitle) : room.lesson_title,
        question,
        extraInstruction: "جاوب بالمصري وببساطة، ومن محتوى الشابتر ده بس لو متاح. السؤال ده من غرفة مذاكرة جماعية، فالرد هيتشاف من كل اللي في الغرفة.",
      });
      const { data, error } = await db
        .from("room_ai_questions")
        .insert({ room_id: room.id, student_id: studentId, name, question: question.slice(0, 1200), answer: reply })
        .select()
        .single();
      if (error) return sendError(res, 500, error.message);
      await touchRoom(db, room.id);
      return sendJson(res, 200, {
        ok: true,
        reply,
        provider,
        model,
        aiUsed: (count || 0) + 1,
        aiLimit: MAX_AI_PER_ROOM,
        qa: { id: data.id, studentId, name, question, answer: reply, createdAt: data.created_at },
      });
    } catch (e: any) {
      return sendError(res, e.status || 503, e.message || "AI failed.");
    }
  }

  if (action === "pomodoro") {
    const mode = String(body.mode || "idle");
    if (!["idle", "study", "break"].includes(mode)) return sendError(res, 400, "mode must be idle, study or break.");
    const minutes = Number(body.minutes || 0);
    const endsAt = mode === "idle" || !minutes ? null : new Date(Date.now() + minutes * 60 * 1000).toISOString();
    const { error } = await db.from("room_pomodoro").upsert(
      { room_id: room.id, mode, ends_at: endsAt, started_by: studentId, updated_at: new Date().toISOString() },
      { onConflict: "room_id" }
    );
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    return sendJson(res, 200, { ok: true, pomodoro: { mode, endsAt, startedBy: studentId } });
  }

  if (action === "raiseHand") {
    const raised = Boolean(body.raised);
    const { error } = await db.from("room_members").update({ hand_raised: raised }).eq("room_id", room.id).eq("student_id", studentId);
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true, handRaised: raised });
  }

  if (action === "mute") {
    if (!isHost) return sendError(res, 403, "الكتم لصاحب الغرفة بس.");
    const targetId = String(body.targetId || "");
    const muted = Boolean(body.muted);
    if (!targetId || targetId === studentId) return sendError(res, 400, "targetId is required.");
    const { error } = await db.from("room_members").update({ muted }).eq("room_id", room.id).eq("student_id", targetId);
    if (error) return sendError(res, 500, error.message);
    return sendJson(res, 200, { ok: true, muted });
  }

  if (action === "remove") {
    if (!isHost) return sendError(res, 403, "الإخراج لصاحب الغرفة بس.");
    const targetId = String(body.targetId || "");
    if (!targetId || targetId === studentId) return sendError(res, 400, "targetId is required.");
    const { error } = await db.from("room_members").delete().eq("room_id", room.id).eq("student_id", targetId);
    if (error) return sendError(res, 500, error.message);
    await touchRoom(db, room.id);
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 400, "Unknown action.");
}

/**
 * LiveKit voice token (V21) — audio-only voice chat inside a study room.
 * No camera: the app publishes microphone only, the token itself does not
 * restrict track sources.
 *
 * POST /api/rooms/voice-token  { roomCode, studentId, studentName }
 *   -> { ok: true, token, url, roomName }
 *
 * Stateless: mints a LiveKit AccessToken (identity = studentId,
 * room = "study-" + roomCode, join + publish + subscribe + publish-data).
 * Env needed on the server: LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET.
 * No new DB tables — membership is checked against study_rooms/room_members,
 * same query pattern as the other room actions.
 */
export async function voiceTokenHandler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  if (req.method !== "POST") return sendError(res, 405, "POST only.");
  if (!supabaseConfigured()) {
    return sendError(res, 503, "Rooms need Supabase: set SUPABASE_URL and SUPABASE_SERVICE_KEY, then run supabase/schema.sql (§11).");
  }
  const body = await readJson(req);
  const roomCode = String(body.roomCode || "").trim();
  const studentId = String(body.studentId || "").trim();
  const studentName = String(body.studentName || "طالب").slice(0, 100);
  if (!roomCode || !studentId) {
    return sendError(res, 400, "roomCode و studentId مطلوبين.");
  }
  const db = supabase();
  const room = await loadRoom(db, roomCode);
  if (!room) return sendError(res, 404, "مفيش غرفة بالكود ده — اتأكد من الكود وجرّب تاني.");
  if (room.status !== "open") return sendError(res, 410, "الغرفة دي اتقفلت (مفيهاش نشاط من ساعتين) — اعمل غرفة جديدة.");
  const member = await getMember(db, room.id, studentId);
  if (!member) return sendError(res, 403, "انت مش عضو في الغرفة دي — ادخل بالكود الأول.");
  const url = process.env.LIVEKIT_URL;
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  if (!url || !apiKey || !apiSecret) {
    // Deliberately vague about which var is missing — setup hint only.
    return sendError(res, 503, "الصوت لسه متظبطش على السيرفر — LiveKit مش متظبط لسه، اسأل الأدمن يضيف إعدادات LiveKit.");
  }
  const roomName = `study-${room.code}`;
  const token = new AccessToken(apiKey, apiSecret, {
    identity: studentId,
    name: studentName,
    ttl: "2h",
  });
  token.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  const jwt = await token.toJwt();
  return sendJson(res, 200, { ok: true, token: jwt, url, roomName });
}

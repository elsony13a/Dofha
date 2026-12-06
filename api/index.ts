import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sendJson } from "../lib/http";

export default function handler(_req: VercelRequest, res: VercelResponse) {
  sendJson(res, 200, {
    ok: true,
    service: "mdhakara-proxy",
    version: "1.6.0",
    note: "AI here is Groq/Gemini/OpenRouter with the Hamadeh persona — NOT Muse (Muse has no public API).",
    endpoints: [
      "POST /api/chat",
      "POST /api/explain",
      "POST /api/summarize",
      "POST /api/generate",
      "GET/POST /api/community",
      "GET /api/notifications?studentId=..&group=..",
      "GET/POST /api/rooms (Shared Study Rooms — max 6, AI cap 15/room)",
      "POST /api/rooms/voice-token (LiveKit voice token — room members only)",
      "GET /api/tasks?studentId=..&group=..",
      "POST /api/admin/tasks (x-admin-token)",
      "POST /api/devices/register",
      "POST /api/admin/notify (x-admin-token)",
      "GET/POST/DELETE /api/admin/keys (x-admin-token)",
      "GET /api/admin/usage (x-admin-token)",
    ],
  });
}

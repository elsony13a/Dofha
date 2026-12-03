import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sendJson } from "../lib/http";

export default function handler(_req: VercelRequest, res: VercelResponse) {
  sendJson(res, 200, {
    ok: true,
    service: "mdhakara-proxy",
    version: "1.0.0",
    note: "AI here is Groq/Gemini/OpenRouter with the Hamadeh persona — NOT Muse (Muse has no public API).",
    endpoints: [
      "POST /api/chat",
      "POST /api/explain",
      "POST /api/summarize",
      "POST /api/generate",
      "GET/POST /api/community",
      "GET/POST/DELETE /api/admin/keys (x-admin-token)",
      "GET /api/admin/usage (x-admin-token)",
    ],
  });
}

import type { VercelRequest, VercelResponse } from "@vercel/node";

export function cors(res: VercelResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-admin-token");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
}

export function sendJson(res: VercelResponse, status: number, body: unknown): void {
  cors(res);
  res.status(status).json(body);
}

export function sendError(res: VercelResponse, status: number, message: string): void {
  sendJson(res, status, { ok: false, error: message });
}

export async function readJson(req: VercelRequest): Promise<any> {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** Admin auth: header x-admin-token must equal ADMIN_TOKEN env var. */
export function requireAdmin(req: VercelRequest, res: VercelResponse): boolean {
  const token = process.env.ADMIN_TOKEN;
  const given = req.headers["x-admin-token"];
  if (!token || given !== token) {
    sendError(res, 401, "Admin token required (header x-admin-token).");
    return false;
  }
  return true;
}

/** Validate group is 1-4 (the batch has 4 groups only). */
export function validGroup(group: unknown): group is string {
  return typeof group === "string" && ["1", "2", "3", "4"].includes(group);
}

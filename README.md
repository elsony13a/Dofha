# mdhakara-proxy — Vercel Intermediary Server for مذاكرة الدفعة

The middle server between the Flutter APK / website and the AI models.
It receives student questions, answers them with the **Hamadeh persona**
(Egyptian Arabic, grounded in the lesson), and returns the answer.

## ⚠️ Honest truth — read this first

**This proxy does NOT call Muse.** Muse inference only runs inside the
Muse Spaces runtime; there is no public API or key that lets an external
Vercel server call Ibrahim's Muse account or consume his Muse quota.
Anyone who told you otherwise was wrong (that mistake was made earlier
in this project and is corrected here).

What this proxy does instead: it calls **other AI providers** — Groq,
Gemini, OpenRouter — with a system prompt ("Hamadeh brain",
`hamadeh-persona.md`) that makes any model answer like Hamadeh: Egyptian
Arabic, simple, grounded ONLY in the lesson text, with a follow-up
question. The student gets the same style of explanation; the model
behind it is not Muse.

## What it does

1. **API key pool / rotation (Ibrahim's idea):** the admin adds MANY
   API keys (Gemini, Groq, OpenRouter...) from the admin page
   (`/admin.html`). Requests are distributed **round-robin** across
   keys; when a key hits its quota / rate limit (HTTP 429), the proxy
   automatically falls back to the next key. Keys live in Supabase —
   never hard-coded in the repo, never logged, shown masked in the admin
   page.
2. **Hamadeh brain:** `hamadeh-persona.md` + `lib/persona.ts` inject
   the persona and the lesson text into every AI call, with few-shot
   Egyptian examples.
3. **Per-student daily caps:** chat 30, explain 20, summarize 10,
   generate 10 (same as the website version).
4. **Shared community:** general room + private group rooms (groups
   **1–4 only**), summaries with star ratings — stored in Supabase so
   every device sees the same posts.
5. **Admin panel:** add/list/disable keys, see usage.

## Endpoints

| Method | Path | Body / notes |
|---|---|---|
| GET | `/api/` | health check |
| POST | `/api/chat` | `{studentId, group, lessonId, lessonTitle, lessonText, message, history?}` — cap 30/day |
| POST | `/api/explain` | `{studentId, lessonTitle, lessonText, question, correctAnswer, studentAnswer}` — cap 20/day |
| POST | `/api/summarize` | `{studentId, lessonTitle, lessonText}` — cap 10/day |
| POST | `/api/generate` | `{studentId, lessonTitle, lessonText}` — returns 5 MCQs JSON — cap 10/day |
| GET/POST | `/api/community` | posts + summaries + ratings (see file header) |
| GET/POST/DELETE | `/api/admin/keys` | header `x-admin-token: <ADMIN_TOKEN>` |
| GET | `/api/admin/usage` | header `x-admin-token` |
| GET | `/admin.html` | admin web page |

## Model routing (Groq free tier)

- Default: `llama-3.1-8b-instant` — 500k tokens/day, 14,400 req/day.
- Hard questions (`hard: true`, used by `/api/generate`): `llama-3.3-70b-versatile` — 100k tokens/day, 1,000 req/day.
- Arabic-strong option: `qwen3-32b` — 500k tokens/day.
- Gemini pool member: `gemini-2.0-flash`.
- Each key entry records its own provider + model; the pool never uses
  a key with the wrong model.

## Setup (short version — full beginner guide in DEPLOY-AR.md)

1. **Supabase (free):** create a project at supabase.com, run
   `supabase/schema.sql` in the SQL Editor, copy the project URL and
   the **service_role** key.
2. **GitHub:** create a repo, upload these files (web UI, no git needed).
3. **Vercel:** Import the repo, set env vars:
   `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `ADMIN_TOKEN`
   (optional seed: `AI_KEYS=groq:llama-3.1-8b-instant:gsk_...`).
   Deploy.
4. **Admin page:** open `https://<your-app>.vercel.app/admin.html`,
   enter the server URL + `ADMIN_TOKEN`, add your AI keys
   (Groq: console.groq.com, Gemini: aistudio.google.com).
5. **Test:** `curl https://<your-app>.vercel.app/api/` then a chat call
   (see DEPLOY-AR.md for the exact curl).
6. **App:** point the Flutter app at the Vercel URL for AI + community.

## Project structure

```
api/            Vercel serverless functions
  chat.ts  explain.ts  summarize.ts  generate.ts  community.ts
  index.ts (health)
  admin/keys.ts  admin/usage.ts
lib/            shared code
  ai.ts        provider callers + pool fallback
  keys.ts      key pool, round-robin, masking
  persona.ts   Hamadeh brain (loads hamadeh-persona.md)
  caps.ts      daily caps
  supabase.ts  Supabase client
  http.ts      JSON/admin-auth helpers
public/admin.html   admin page (add keys, see usage)
supabase/schema.sql database tables + helpers
hamadeh-persona.md  the persona every model must follow
```

## Security

- Admin endpoints require `ADMIN_TOKEN` (env var, header `x-admin-token`).
- Student requests require `studentId`; group must be 1–4.
- Keys are stored in Supabase, shown masked, never logged, never in git.
- `.env` is git-ignored; only `.env.example` is committed.

## Real push notifications (FCM) — setup by Ibrahim

Admin notifications are saved in `app_notifications` AND pushed via Firebase
Cloud Messaging, so they arrive even when the app is closed. Until the steps
below are done, only the in-app copy works (the APK polls
`GET /api/notifications` every 20s while open).

1. **Supabase SQL Editor** — run sections 8 + 9 of `supabase/schema.sql`
   (tables `app_notifications` and `devices`). Without them, `/api/notify`
   and `/api/devices/register` return 500.
2. **Firebase Console** (https://console.firebase.google.com) — create a
   project (free Spark plan is enough), add an Android app with package
   `com.ibrahim.mdhakara`, download `google-services.json` (the APK builder
   needs it to enable real FCM in the app).
3. **Service account** — Firebase Console → Project settings → Service
   accounts → Generate new private key (JSON).
4. **Vercel** — Dashboard → mozakar → Settings → Environment Variables:
   add `FIREBASE_SERVICE_ACCOUNT_JSON` = the whole JSON file content on one
   line. Then Deployments → Redeploy.
5. Check `GET https://mozakar.vercel.app/api/` lists the notify endpoint,
   and send a test notification from the APK admin panel: the response
   contains `fcm: { configured: true, sent: N, ... }`. If
   `configured: false`, the env var is missing or the redeploy didn't happen.

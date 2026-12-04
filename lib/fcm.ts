import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Real push notifications via Firebase Cloud Messaging (FCM).
 *
 * Setup (done once by Ibrahim, in Vercel — NEVER in code or the repo):
 *   1. Create a Firebase project, add an Android app
 *      (package com.ibrahim.mdhakara).
 *   2. Service Accounts -> Generate new private key (JSON).
 *   3. In Vercel: set env var FIREBASE_SERVICE_ACCOUNT_JSON to the whole
 *      JSON content (one line), then Redeploy.
 *
 * If the env var is missing, FCM is silently skipped: the notification is
 * still saved in app_notifications and students see it in-app by polling
 * GET /api/notifications. The APK must therefore keep polling as fallback.
 *
 * firebase-admin is a lazy require() so the proxy still boots (and tsc
 * still typechecks the rest) even if the package is not installed.
 */

let adminApp: any = null;
let adminTried = false;

function getAdmin(): any | null {
  if (adminTried) return adminApp;
  adminTried = true;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const admin = require("firebase-admin");
    const creds = JSON.parse(raw);
    adminApp = admin.apps.length
      ? admin.apps[0]
      : admin.initializeApp({ credential: admin.credential.cert(creds) });
    return adminApp;
  } catch (e) {
    console.error("[fcm] Firebase Admin init failed:", (e as Error).message);
    return null;
  }
}

export function fcmConfigured(): boolean {
  return getAdmin() !== null;
}

/** FCM tokens matching an admin-notification target. */
export async function tokensForTarget(
  db: SupabaseClient,
  target: string,
  group?: string | null,
  studentId?: string | null
): Promise<string[]> {
  let q = db.from("devices").select("fcm_token");
  if (target === "group" && group) q = q.eq("group_no", group);
  if (target === "student" && studentId) q = q.eq("student_id", studentId);
  const { data, error } = await q;
  if (error || !data) return [];
  const tokens = [...new Set((data as any[]).map((d) => d.fcm_token).filter(Boolean))];
  return tokens;
}

export interface PushResult {
  configured: boolean;
  attempted: number;
  sent: number;
  failed: number;
  removedTokens: number;
}

/**
 * Send a push to the given tokens. Invalid/expired tokens are deleted
 * from the devices table so they stop being retried.
 */
export async function sendPush(
  db: SupabaseClient,
  tokens: string[],
  title: string,
  body: string,
  // V12: the app's custom chime (android/app/src/main/res/raw/chime.wav).
  // FCM looks the sound up by name on the device; if an older app build
  // does not have it yet, Android falls back to the default sound.
  sound: string = "chime"
): Promise<PushResult> {
  const app = getAdmin();
  if (!app) {
    return { configured: false, attempted: 0, sent: 0, failed: 0, removedTokens: 0 };
  }
  if (tokens.length === 0) {
    return { configured: true, attempted: 0, sent: 0, failed: 0, removedTokens: 0 };
  }
  try {
    const messaging = app.messaging();
    const res = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: { type: "admin_notification" },
      android: { priority: "high", notification: { sound } },
    });
    const bad: string[] = [];
    (res.responses || []).forEach((r: any, i: number) => {
      if (!r.success) {
        const code = r.error?.code || "";
        if (
          code === "messaging/invalid-registration-token" ||
          code === "messaging/registration-token-not-registered"
        ) {
          bad.push(tokens[i]);
        }
      }
    });
    if (bad.length) {
      await db.from("devices").delete().in("fcm_token", bad);
    }
    return {
      configured: true,
      attempted: tokens.length,
      sent: res.successCount || 0,
      failed: res.failureCount || 0,
      removedTokens: bad.length,
    };
  } catch (e) {
    console.error("[fcm] send failed:", (e as Error).message);
    return { configured: true, attempted: tokens.length, sent: 0, failed: tokens.length, removedTokens: 0 };
  }
}

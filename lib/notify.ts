import { db } from "@/lib/supabase-server";
import {
  MAX_NOTIFY_BODY_LEN,
  MAX_NOTIFY_TITLE_LEN,
  normaliseSource,
  type NotifySource,
} from "@/lib/notifications";

export { MAX_NOTIFY_BODY_LEN, MAX_NOTIFY_TITLE_LEN, normaliseSource, type NotifySource };

/** Stores a notification; the web client polls /api/notifications/recent to display it. */
export async function storeNotification(n: { title: string; body: string; source: NotifySource }) {
  return db.from("notifications").insert(n).select("id").single();
}

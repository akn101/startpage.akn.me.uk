import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { NO_STORE } from "@/lib/auth";
import { validateNotifyInput } from "@/lib/notifications";
import { storeNotification } from "@/lib/notify";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(req: NextRequest) {
  const expected = process.env.NOTIFY_API_KEY;
  const apiKey = req.headers.get("x-api-key");
  if (!expected || !apiKey) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const a = createHash("sha256").update(apiKey).digest();
  const b = createHash("sha256").update(expected).digest();
  if (!timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const validated = validateNotifyInput(body);
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400, headers: NO_STORE });
  }

  const { data, error } = await storeNotification({
    title: validated.title,
    body: validated.body,
    source: validated.source,
  });

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? "Failed to store notification" },
      { status: 500, headers: NO_STORE }
    );
  }

  return NextResponse.json({ ok: true, id: data.id }, { headers: NO_STORE });
}

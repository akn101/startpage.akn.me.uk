import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { normaliseSource, storeNotification } from "@/lib/notify";

export async function POST(req: NextRequest) {
  const expected = process.env.NOTIFY_API_KEY;
  const apiKey = req.headers.get("x-api-key");
  if (!expected || !apiKey) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const a = createHash("sha256").update(apiKey).digest();
  const b = createHash("sha256").update(expected).digest();
  if (!timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { title?: string; body?: string; source?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body.title || !body.body) {
    return NextResponse.json({ error: "title and body are required" }, { status: 400 });
  }

  const { data, error } = await storeNotification({
    title: body.title,
    body: body.body,
    source: normaliseSource(body.source),
  });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true, id: data.id });
}

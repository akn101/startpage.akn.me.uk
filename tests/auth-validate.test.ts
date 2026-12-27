import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/auth/validate/route";

function makeReq(body: unknown, ip: string): NextRequest {
  return new NextRequest("https://startpage.akn.me.uk/api/auth/validate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/auth/validate", () => {
  it("fails closed with 401 when STARTPAGE_ACCESS_CODE is unset", async () => {
    vi.stubEnv("STARTPAGE_ACCESS_CODE", "");
    vi.stubEnv("SESSION_SECRET", "unit-test-session-secret-not-real-012345");
    const res = await POST(makeReq({ code: "anything" }, "198.51.100.1"));
    expect(res.status).toBe(401);
  });

  it("rejects non-string, missing, and incorrect codes with 401", async () => {
    vi.stubEnv("STARTPAGE_ACCESS_CODE", "correct-test-code");
    vi.stubEnv("SESSION_SECRET", "unit-test-session-secret-not-real-012345");
    expect((await POST(makeReq({}, "198.51.100.2"))).status).toBe(401);
    expect((await POST(makeReq({ code: 123456 }, "198.51.100.2"))).status).toBe(401);
    expect((await POST(makeReq({ code: "wrong-test-code" }, "198.51.100.2"))).status).toBe(401);
  });

  it("accepts the matching access code and sets an HttpOnly session cookie", async () => {
    vi.stubEnv("STARTPAGE_ACCESS_CODE", "correct-test-code");
    vi.stubEnv("SESSION_SECRET", "unit-test-session-secret-not-real-012345");
    const res = await POST(makeReq({ code: "correct-test-code" }, "198.51.100.3"));
    expect(res.status).toBe(200);
    const cookie = res.cookies.get("sp_session");
    expect(cookie?.value).toBeTruthy();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("strict");
  });
});

import { describe, it, expect, beforeEach } from "vitest";
import { authorizeAknclient, missingOwner, readJsonObject } from "@/lib/aknclient-auth";

describe("authorizeAknclient", () => {
  beforeEach(() => { process.env.AKNCLIENT_API_KEY = "k1"; });
  const req = (h?: string) => new Request("http://t/", { headers: h ? { authorization: h } : {} });
  it("503 with no-store when env var missing or blank", async () => {
    delete process.env.AKNCLIENT_API_KEY;
    const res = authorizeAknclient(req("Bearer k1"))!;
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    process.env.AKNCLIENT_API_KEY = "   \n";
    expect(authorizeAknclient(req("Bearer k1"))!.status).toBe(503);
  });
  it("401 with no-store for missing / wrong / non-bearer", () => {
    for (const r of [req(), req("Bearer nope"), req("k1")]) {
      const denied = authorizeAknclient(r)!;
      expect(denied.status).toBe(401);
      expect(denied.headers.get("cache-control")).toBe("no-store, private");
    }
  });
  it("null when correct (including trimmed env key)", () => {
    expect(authorizeAknclient(req("Bearer k1"))).toBeNull();
    process.env.AKNCLIENT_API_KEY = "k1\n";
    expect(authorizeAknclient(req("Bearer k1"))).toBeNull();
  });
  it("missingOwner sets no-store", () => {
    const res = missingOwner();
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
  });
  it("readJsonObject rejects invalid JSON and non-objects with 400 + no-store", async () => {
    for (const raw of ["{bad", "null", "[]", '"str"', "42"]) {
      const res = await readJsonObject(new Request("http://t/", { method: "POST", body: raw }));
      expect(res).toBeInstanceOf(Response);
      const r = res as Response;
      expect(r.status).toBe(400);
      expect(r.headers.get("cache-control")).toBe("no-store, private");
    }
    const ok = await readJsonObject(new Request("http://t/", { method: "POST", body: '{"a":1}' }));
    expect(ok).toEqual({ a: 1 });
  });
});

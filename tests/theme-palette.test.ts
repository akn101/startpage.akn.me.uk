import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const globalsCss = readFileSync(
  path.join(process.cwd(), "app/globals.css"),
  "utf8"
);

function stripCommentLines(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("Obsidian / Signal Orange palette integrity", () => {
  const activeCss = stripCommentLines(globalsCss);

  it("keeps the Obsidian base surface and Signal Orange accent tokens", () => {
    expect(activeCss).toContain("background: #0A0A09;");
    expect(activeCss).toContain("color: #F2EDE4;");
    expect(activeCss).toContain("rgba(17, 16, 14, 0.76)");
    expect(activeCss).toContain("color: #FF5B12;");
  });

  it("has no leftover purple or lavender widget tints or fallbacks", () => {
    const legacyHex = /#(?:9678ff|a78bfa|b48eff|c4b5fd|8b5cf6|7c3aed|6d28d9|06060f|13112a)\b/gi;
    const legacyLavenderRgba =
      /rgba\(\s*(?:1[6-9][0-9]|2[0-3][0-9])\s*,\s*(?:1[2-9][0-9]|2[0-3][0-9])\s*,\s*2(?:4[0-9]|5[0-5])\s*,/gi;

    expect(activeCss.match(legacyHex)).toBeNull();
    expect(activeCss.match(legacyLavenderRgba)).toBeNull();
  });

  it("uses Obsidian rather than cool-slate glass backgrounds on feed cards and AirPlay menu", () => {
    expect(activeCss).not.toContain("rgba(15, 16, 22,");
    expect(activeCss).not.toContain("rgba(18, 19, 26,");
  });
});

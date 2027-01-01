import { describe, expect, it } from "vitest";
import {
  DEFAULT_BG_BRIGHTNESS,
  DEFAULT_DISPLAY_IDLE_MS,
  MAX_BUBBLES,
  MIN_BUBBLES,
  computeBubbleCount,
  extractVersionId,
  nextBubbleScale,
  parseBgBrightness,
  parseDimLevel,
  parseDisplayIdleMs,
  safeReadStorage,
  safeWriteStorage,
  shouldOpenPaletteOnKey,
  shouldReloadForVersion,
} from "@/lib/startpage-shell";

describe("startpage shell storage parsers", () => {
  it("accepts only valid dim levels", () => {
    expect(parseDimLevel("0")).toBe(0);
    expect(parseDimLevel("25")).toBe(25);
    expect(parseDimLevel(50)).toBe(50);
    expect(parseDimLevel(" 75 ")).toBe(75);
    expect(parseDimLevel(90)).toBe(90);

    expect(parseDimLevel("")).toBeNull();
    expect(parseDimLevel("   ")).toBeNull();
    expect(parseDimLevel("42")).toBeNull();
    expect(parseDimLevel("NaN")).toBeNull();
    expect(parseDimLevel(null)).toBeNull();
    expect(parseDimLevel(true)).toBeNull();
  });

  it("clamps background brightness and rejects invalid values", () => {
    expect(parseBgBrightness("100")).toBe(100);
    expect(parseBgBrightness("140")).toBe(140);
    expect(parseBgBrightness(200)).toBe(200);
    expect(parseBgBrightness("500")).toBe(200);
    expect(parseBgBrightness("0")).toBe(10);
    expect(parseBgBrightness("-25")).toBe(10);
    expect(parseBgBrightness("139.6")).toBe(140);

    expect(parseBgBrightness("")).toBe(DEFAULT_BG_BRIGHTNESS);
    expect(parseBgBrightness("bright")).toBe(DEFAULT_BG_BRIGHTNESS);
    expect(parseBgBrightness(Number.POSITIVE_INFINITY)).toBe(DEFAULT_BG_BRIGHTNESS);
    expect(parseBgBrightness(null)).toBe(DEFAULT_BG_BRIGHTNESS);
  });

  it("validates and clamps idle display duration in minutes", () => {
    expect(parseDisplayIdleMs("15")).toBe(15 * 60_000);
    expect(parseDisplayIdleMs("0.5")).toBe(60_000);
    expect(parseDisplayIdleMs("5000")).toBe(1440 * 60_000);
    expect(parseDisplayIdleMs("0")).toBe(DEFAULT_DISPLAY_IDLE_MS);
    expect(parseDisplayIdleMs("-10")).toBe(DEFAULT_DISPLAY_IDLE_MS);
    expect(parseDisplayIdleMs("oops")).toBe(DEFAULT_DISPLAY_IDLE_MS);
    expect(parseDisplayIdleMs("")).toBe(DEFAULT_DISPLAY_IDLE_MS);
    expect(parseDisplayIdleMs(null)).toBe(DEFAULT_DISPLAY_IDLE_MS);
  });

  it("swallows storage access exceptions safely", () => {
    const throwingStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(safeReadStorage("sp_dim", throwingStorage)).toBeNull();
    expect(() => safeWriteStorage("sp_dim", "50", throwingStorage)).not.toThrow();
    expect(safeReadStorage("sp_dim", null)).toBeNull();
  });
});

describe("version reload guards", () => {
  it("extracts only non-empty trimmed string ids", () => {
    expect(extractVersionId({ id: "dpl_abc123" })).toBe("dpl_abc123");
    expect(extractVersionId({ id: "  sha_123  " })).toBe("sha_123");
    expect(extractVersionId({ id: "" })).toBeNull();
    expect(extractVersionId({ id: "   " })).toBeNull();
    expect(extractVersionId({ id: 123 })).toBeNull();
    expect(extractVersionId({})).toBeNull();
    expect(extractVersionId(["dpl_abc"])).toBeNull();
    expect(extractVersionId(null)).toBeNull();
  });

  it("never triggers reload for missing or matching ids or active sessions", () => {
    expect(shouldReloadForVersion("dpl_1", "dpl_2", 600_001, 600_000)).toBe(true);
    expect(shouldReloadForVersion("dpl_1", "dpl_2", 600_000, 600_000)).toBe(false);
    expect(shouldReloadForVersion("dpl_1", "dpl_1", 900_000, 600_000)).toBe(false);
    expect(shouldReloadForVersion("dpl_1", null, 900_000, 600_000)).toBe(false);
    expect(shouldReloadForVersion(null, "dpl_2", 900_000, 600_000)).toBe(false);
    expect(shouldReloadForVersion("dpl_1", "dpl_2", Number.NaN, 600_000)).toBe(false);
  });
});

describe("global command palette keydown guard", () => {
  it("opens for plain printable keys on neutral targets", () => {
    expect(shouldOpenPaletteOnKey({ key: "k", tagName: "BODY" })).toBe(true);
    expect(shouldOpenPaletteOnKey({ key: "/", tagName: "DIV" })).toBe(true);
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "BODY" })).toBe(true);
  });

  it("blocks form controls, contentEditable, IME composition, modifiers, and overlays", () => {
    expect(shouldOpenPaletteOnKey({ key: "a", tagName: "INPUT" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", tagName: "TEXTAREA" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", tagName: "SELECT" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", tagName: "OPTION" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", tagName: "DIV", isContentEditable: true })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", isComposing: true, tagName: "BODY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", keyCode: 229, tagName: "BODY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", defaultPrevented: true, tagName: "BODY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", metaKey: true, tagName: "BODY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", ctrlKey: true, tagName: "BODY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "a", altKey: true, tagName: "BODY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "1", overlayOpen: true, tagName: "BODY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: "Enter", tagName: "BODY" })).toBe(false);
  });

  it("does not intercept Spacebar on focused buttons, links, summaries, or interactive ARIA roles", () => {
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "BUTTON" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "A" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "SUMMARY" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "DIV", role: "tab" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "DIV", role: "checkbox" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "SPAN", role: "button" })).toBe(false);
    expect(shouldOpenPaletteOnKey({ key: " ", tagName: "DIV", role: "switch" })).toBe(false);
  });
});

describe("screensaver sizing helpers", () => {
  it("guards resize scale factors against zero or non-finite dimensions", () => {
    expect(nextBubbleScale(0, 1440)).toBe(1);
    expect(nextBubbleScale(1440, 0)).toBe(1);
    expect(nextBubbleScale(Number.NaN, 900)).toBe(1);
    expect(nextBubbleScale(1000, 1500)).toBe(1.5);
  });

  it("bounds bubble counts across tiny, phone, laptop, and 4K viewports", () => {
    expect(computeBubbleCount(0, 900)).toBe(0);
    expect(computeBubbleCount(390, 844)).toBe(MIN_BUBBLES);
    expect(computeBubbleCount(1440, 900)).toBe(32);
    expect(computeBubbleCount(3840, 2160)).toBe(MAX_BUBBLES);
  });
});

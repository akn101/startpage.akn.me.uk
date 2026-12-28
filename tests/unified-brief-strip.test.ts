import { describe, expect, it } from "vitest";
import {
  DEFAULT_NAVIDROME_URL,
  briefingHeading,
  extractAirPlayDevices,
  extractSubsonicTracks,
  extractTrack,
  formatFreshness,
  getMusicWarning,
  isBriefingApiResponse,
  isBriefingTab,
  isMusicApiResponse,
  localSlotKind,
  normalizeStripError,
  parseBriefingBlocks,
  parseBriefingDoc,
  safeExternalUrl,
  safeStreamUrl,
} from "@/lib/unified-brief-strip";

describe("UnifiedBriefStrip helpers", () => {
  it("resolves briefing tabs, time slots, and headings", () => {
    expect(isBriefingTab("morning")).toBe(true);
    expect(isBriefingTab("weekly")).toBe(true);
    expect(isBriefingTab("auto")).toBe(false);
    expect(isBriefingTab(null)).toBe(false);

    expect(localSlotKind(5)).toBe("morning");
    expect(localSlotKind(12)).toBe("morning");
    expect(localSlotKind(13)).toBe("midday");
    expect(localSlotKind(17)).toBe("midday");
    expect(localSlotKind(18)).toBe("evening");
    expect(localSlotKind(2)).toBe("evening");

    expect(briefingHeading("weekly")).toBe("Weekly Digest");
    expect(briefingHeading("MIDDAY")).toBe("Midday Pulse");
    expect(briefingHeading(null, 8)).toBe("Morning Briefing");
    expect(briefingHeading(undefined, 20)).toBe("Evening Recap");
  });

  it("formats freshness timestamps safely", () => {
    const now = Date.parse("2026-12-28T12:00:00Z");
    expect(formatFreshness(undefined, now)).toBe("");
    expect(formatFreshness("not-a-date", now)).toBe("");
    expect(formatFreshness("2026-12-28T12:05:00Z", now)).toBe("Just now");
    expect(formatFreshness("2026-12-28T11:45:00Z", now)).toBe("15m ago");
    expect(formatFreshness("2026-12-28T09:00:00Z", now)).toBe("3h ago");
    expect(formatFreshness("2026-12-20T12:00:00Z", now)).toBe("20 Dec");
  });

  it("validates external links and audio stream URLs", () => {
    expect(safeExternalUrl("https://cloud.akn.me.uk/music")).toBe("https://cloud.akn.me.uk/music");
    expect(safeExternalUrl("http://localhost:4533/app")).toBe("http://localhost:4533/app");
    expect(safeExternalUrl("javascript:alert(1)")).toBe(DEFAULT_NAVIDROME_URL);
    expect(safeExternalUrl("data:text/html,<script>")).toBe(DEFAULT_NAVIDROME_URL);
    expect(safeExternalUrl("ftp://music.example.test")).toBe(DEFAULT_NAVIDROME_URL);
    expect(safeExternalUrl("")).toBe(DEFAULT_NAVIDROME_URL);

    expect(safeStreamUrl("/api/music/subsonic/stream/tr-1")).toBe("/api/music/subsonic/stream/tr-1");
    expect(safeStreamUrl("/api/music/subsonic/stream/../secret")).toBeNull();
    expect(safeStreamUrl("//evil.example/a.mp3")).toBeNull();
    expect(safeStreamUrl("javascript:alert(1)")).toBeNull();
    expect(safeStreamUrl("https://cdn.example.test/song.mp3")).toBe("https://cdn.example.test/song.mp3");
  });

  it("validates API response envelopes and parses briefing documents", () => {
    expect(isBriefingApiResponse({ configured: true, briefing: null })).toBe(true);
    expect(isBriefingApiResponse({ configured: "yes" })).toBe(false);
    expect(isBriefingApiResponse([])).toBe(false);
    expect(isMusicApiResponse({ configured: false })).toBe(true);
    expect(isMusicApiResponse(null)).toBe(false);

    expect(parseBriefingDoc(null)).toBeNull();
    expect(parseBriefingDoc({ title: "   ", bullets: ["", "  "] })).toBeNull();

    const doc = parseBriefingDoc({
      id: "b-1",
      kind: "morning",
      headline: "  London morning  ",
      tldr: "Focus on Q1 prep.",
      bullets: ["  Item 1 ", "", "Item 2", "Item 3", "Item 4", "Item 5", "Item 6", "Item 7"],
      content: "# Heading\r\n- bullet\r\nParagraph",
      generated_at: "2026-12-28T07:00:00Z",
    });
    expect(doc).toEqual({
      id: "b-1",
      kind: "morning",
      title: "London morning",
      summary: "Focus on Q1 prep.",
      highlights: ["Item 1", "Item 2", "Item 3", "Item 4", "Item 5", "Item 6"],
      body_md: "# Heading\r\n- bullet\r\nParagraph",
      created_at: "2026-12-28T07:00:00Z",
    });

    expect(parseBriefingBlocks("# Heading\r\n- one\r\n* two\r\n\r\nBody line")).toEqual([
      { kind: "heading", text: "Heading" },
      { kind: "list", items: ["one", "two"] },
      { kind: "p", text: "Body line" },
    ]);
  });

  it("sanitizes Subsonic tracks, extracts current track, and deduplicates AirPlay devices", () => {
    const valid = extractSubsonicTracks([
      { id: "tr-1", title: "Midnight", artist: "Artist", streamUrl: "/api/music/subsonic/stream/tr-1", duration: 210 },
      { id: "tr-bad", title: "Bad", streamUrl: "javascript:alert(1)" },
      { id: "", title: "No id", streamUrl: "/api/music/subsonic/stream/x" },
      null,
    ]);
    expect(valid).toEqual([
      {
        id: "tr-1",
        title: "Midnight",
        artist: "Artist",
        album: null,
        coverUrl: null,
        streamUrl: "/api/music/subsonic/stream/tr-1",
        duration: 210,
      },
    ]);

    expect(
      extractTrack(
        { apple_music: { title: "Nights", artist: "Frank", state: "Playing" } },
        valid
      )
    ).toEqual({
      title: "Nights",
      artist: "Frank",
      album: null,
      source: "Apple Music",
      isPlaying: true,
    });

    expect(extractTrack({ now_playing: { title: "   " } }, valid)).toEqual({
      id: "tr-1",
      title: "Midnight",
      artist: "Artist",
      album: null,
      source: "Navidrome",
      isPlaying: true,
      streamUrl: "/api/music/subsonic/stream/tr-1",
    });

    expect(
      extractAirPlayDevices({
        airplay_devices: [
          "Office HomePod",
          { name: "Office HomePod", active: true },
          { name: "Desk", selected: false },
          { name: "  " },
        ],
      })
    ).toEqual([
      { name: "Office HomePod", active: true },
      { name: "Desk", active: false },
    ]);
  });

  it("normalizes HTTP errors and partial music outages", () => {
    expect(normalizeStripError(401, { error: "Unauthorized" }, "Briefing unavailable")).toBe(
      "Session expired — sign in again"
    );
    expect(normalizeStripError(423, { error: "locked" }, "Briefing unavailable")).toBe(
      "Unlock PIN to view"
    );
    expect(normalizeStripError(502, null, "Music unavailable")).toBe("Music unavailable (HTTP 502)");
    expect(normalizeStripError(400, { error: "Invalid kind" }, "Briefing unavailable")).toBe(
      "Invalid kind"
    );
    expect(normalizeStripError(500, {}, "Briefing unavailable")).toBe("HTTP 500");

    expect(getMusicWarning(null, "Music unavailable", true, true)).toBe("Music unavailable");
    expect(
      getMusicWarning({ configured: true, lifeError: true, subsonic: { configured: true, nowPlaying: [], random: [], error: true } }, null, true, true)
    ).toBe("Music sources unavailable");
    expect(
      getMusicWarning({ configured: true, lifeError: true, subsonic: { configured: false, nowPlaying: [], random: [] } }, null, true, false)
    ).toBe("Mac Music unavailable");
    expect(
      getMusicWarning({ configured: true, lifeError: false, subsonic: { configured: true, nowPlaying: [], random: [], error: true } }, null, true, true)
    ).toBe("Navidrome unavailable");
    expect(
      getMusicWarning({ configured: true, lifeError: false, subsonic: { configured: true, nowPlaying: [], random: [], error: false } }, null, true, true)
    ).toBeNull();
  });
});

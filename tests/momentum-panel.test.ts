import { describe, it, expect } from "vitest";
import {
  extractMomentumStats,
  extractRecentPursuits,
  getMomentumWarning,
  isLifeSnapshot,
  normalizeMomentumError,
} from "@/lib/momentum-panel";

const NOW = new Date("2026-12-27T15:00:00Z");

describe("isLifeSnapshot", () => {
  it("accepts objects with boolean configured field and rejects malformed payloads", () => {
    expect(isLifeSnapshot({ configured: false })).toBe(true);
    expect(isLifeSnapshot({ configured: true, brief: null, pursuits: null })).toBe(true);
    expect(isLifeSnapshot(null)).toBe(false);
    expect(isLifeSnapshot([])).toBe(false);
    expect(isLifeSnapshot({ configured: "yes" })).toBe(false);
    expect(isLifeSnapshot({})).toBe(false);
  });
});

describe("extractMomentumStats", () => {
  it("computes health, food sums (ignoring non-finite), and pursuit counts from entries", () => {
    const stats = extractMomentumStats(
      {
        configured: true,
        brief: { health: { sleep_minutes: 443, steps: 8123 } },
        food: {
          entries: [
            { date: "2026-12-27T08:00:00Z", calories: 450, protein_g: 28, water_ml: 300 },
            { date: "2026-12-27T12:30:00Z", calories: Number.NaN, protein_g: 32, water_ml: 250 },
            { date: "2026-12-20T12:00:00Z", calories: 900, protein_g: 60, water_ml: 500 },
          ],
        },
        pursuits: {
          entries: [
            { date: "2026-12-27T09:00:00Z", pursuit: "Latin", duration_min: 20 },
            { date: "2026-12-23T18:00:00Z", pursuit: "Piano", duration_min: 30 },
            { date: "2026-12-10T18:00:00Z", pursuit: "Running", duration_min: 45 },
          ],
        },
      },
      NOW
    );

    expect(stats).toEqual({
      sleepHours: 7.4,
      steps: 8123,
      calories: 450,
      proteinG: 60,
      waterMl: 550,
      pursuitsToday: 1,
      pursuitsWeek: 2,
    });
  });

  it("prefers explicit totals and returns null (not 0) when pursuits upstream is missing or errored", () => {
    const withTotals = extractMomentumStats(
      {
        configured: true,
        brief: { health: { sleep_hours: 8, steps: 10000 } },
        food: { today: { calories: 2100, protein_g: 130, water_ml: 1800 } },
        pursuits: { today_count: 3, week_count: 11, entries: [] },
      },
      NOW
    );
    expect(withTotals.pursuitsToday).toBe(3);
    expect(withTotals.pursuitsWeek).toBe(11);
    expect(withTotals.calories).toBe(2100);

    const erroredPursuits = extractMomentumStats(
      {
        configured: true,
        brief: null,
        food: null,
        pursuits: { today_count: 0, week_count: 0, entries: [] },
        errors: { pursuits: true },
      },
      NOW
    );
    expect(erroredPursuits.pursuitsToday).toBeNull();
    expect(erroredPursuits.pursuitsWeek).toBeNull();
    expect(erroredPursuits.calories).toBeNull();

    const nullPursuits = extractMomentumStats(
      { configured: true, pursuits: null },
      NOW
    );
    expect(nullPursuits.pursuitsToday).toBeNull();
    expect(nullPursuits.pursuitsWeek).toBeNull();
  });
});

describe("extractRecentPursuits", () => {
  it("guards against non-string labels, blank strings, and invalid durations", () => {
    const rows = extractRecentPursuits(
      {
        items: [
          { id: 101, pursuit: { bad: true }, name: "  Latin  ", duration_min: 20 },
          { title: "Piano", duration_min: 15.5 },
          { pursuit: "   ", duration_min: -5 },
          { pursuit: "Skipped", duration_min: 10 },
        ],
      },
      3
    );

    expect(rows).toEqual([
      { key: "101", label: "Latin", duration: "20m" },
      { key: "Piano-1", label: "Piano", duration: "15.5m" },
      { key: "Pursuit-2", label: "Pursuit", duration: "" },
    ]);
  });
});

describe("getMomentumWarning", () => {
  it("surfaces errors for displayed slices and ignores unused activities", () => {
    expect(getMomentumWarning(null)).toBeNull();
    expect(getMomentumWarning({ configured: true, errors: { activities: true } })).toBeNull();
    expect(
      getMomentumWarning({ configured: true, errors: { brief: true, pursuits: true, activities: true } })
    ).toBe("Unavailable: health, pursuits");
  });
});

describe("normalizeMomentumError", () => {
  it("maps 401, 423, 503, upstream error messages, and fallbacks cleanly", () => {
    expect(normalizeMomentumError(401, { error: "Unauthorized" })).toBe("Session expired — sign in again");
    expect(normalizeMomentumError(423, null)).toBe("Locked — unlock PIN to view Momentum");
    expect(normalizeMomentumError(503, null)).toBe("Life API not configured");
    expect(normalizeMomentumError(502, { error: "Upstream returned 502" })).toBe("Upstream returned 502");
    expect(normalizeMomentumError(500, "not-an-object", "Save failed")).toBe("Save failed");
  });
});

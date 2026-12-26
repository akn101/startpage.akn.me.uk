import { describe, it, expect } from "vitest";
import { formatSleepHours } from "@/components/MomentumPanel";

describe("formatSleepHours", () => {
  it("rounds floating-point sleep hours cleanly to one decimal place", () => {
    expect(formatSleepHours(7.387018595669005)).toBe("7.4h");
    expect(formatSleepHours(6.14)).toBe("6.1h");
  });

  it("omits trailing .0 for whole hours", () => {
    expect(formatSleepHours(8)).toBe("8h");
    expect(formatSleepHours(7.96)).toBe("8h");
  });
});

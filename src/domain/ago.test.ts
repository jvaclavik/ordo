import { describe, expect, it } from "vitest";
import { exactTime, timeAgo } from "./ago.ts";

const now = new Date(2026, 10, 4, 14, 30);
const at = (...parts: [number, number, number, number?, number?]) =>
  new Date(parts[0], parts[1], parts[2], parts[3] ?? 12, parts[4] ?? 0).toISOString();

describe("time ago", () => {
  it("counts minutes and hours within today", () => {
    expect(timeAgo(at(2026, 10, 4, 14, 30), now)).toBe("právě teď");
    expect(timeAgo(at(2026, 10, 4, 14, 29), now)).toBe("před minutou");
    expect(timeAgo(at(2026, 10, 4, 14, 5), now)).toBe("před 25 minutami");
    expect(timeAgo(at(2026, 10, 4, 13, 0), now)).toBe("před hodinou");
    expect(timeAgo(at(2026, 10, 4, 0, 10), now)).toBe("před 14 hodinami");
  });

  it("counts calendar days, weeks, months and years", () => {
    expect(timeAgo(at(2026, 10, 3, 23, 50), now)).toBe("včera");
    expect(timeAgo(at(2026, 10, 1), now)).toBe("před 3 dny");
    expect(timeAgo(at(2026, 9, 28), now)).toBe("před týdnem");
    expect(timeAgo(at(2026, 9, 14), now)).toBe("před 3 týdny");
    expect(timeAgo(at(2026, 9, 1), now)).toBe("před měsícem");
    expect(timeAgo(at(2026, 4, 1), now)).toBe("před 6 měsíci");
    expect(timeAgo(at(2025, 9, 1), now)).toBe("před rokem");
    expect(timeAgo(at(2023, 9, 1), now)).toBe("před 3 lety");
  });

  it("shows the exact moment, with the year only for other years", () => {
    expect(exactTime(at(2026, 10, 1, 9, 5), now)).toBe("1. 11. 9:05");
    expect(exactTime(at(2025, 0, 2, 18, 0), now)).toBe("2. 1. 2025 18:00");
  });
});

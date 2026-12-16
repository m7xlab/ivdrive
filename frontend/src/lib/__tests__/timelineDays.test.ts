import { describe, expect, it } from "vitest";

import { dayLabel, groupByDayNewestFirst } from "../timelineDays";

const NOW = new Date(2026, 11, 16, 20, 0);   // Wed 16 Dec 2026, local time

describe("groupByDayNewestFirst", () => {
  it("puts the newest event first and starts a new group on every day change", () => {
    const at = (s: string) => new Date(s);
    const events = ["2026-12-15T05:46:00", "2026-12-16T09:16:00", "2026-12-16T06:13:00", "2026-12-14T21:40:00"];
    const groups = groupByDayNewestFirst(events, at, NOW);
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday", "Mon 14 Dec"]);
    expect(groups[0].items).toEqual(["2026-12-16T09:16:00", "2026-12-16T06:13:00"]);
    expect(groups[1].items).toEqual(["2026-12-15T05:46:00"]);
  });

  it("is empty for no events", () => {
    expect(groupByDayNewestFirst([], (x: Date) => x, NOW)).toEqual([]);
  });
});

describe("dayLabel", () => {
  it("adds the year only outside the current year", () => {
    expect(dayLabel(new Date(2026, 10, 3), NOW)).toBe("Tue 3 Nov");
    expect(dayLabel(new Date(2025, 10, 3), NOW)).toBe("Mon 3 Nov 2025");
  });
});

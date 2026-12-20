import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MAX_PERIOD_DAYS,
  defaultPeriod,
  formatLocalDate,
  parseLocalDate,
  parsePeriod,
  parseStoredPeriod,
  periodQuerySuffix,
  periodStorageKey,
  resolvePeriod,
  samePeriod,
  serializePeriod,
  serializeStoredPeriod,
  withPeriodQuery,
  withoutPeriodQuery,
} from "../statsPeriod";

// Local-date behaviour depends on the zone; run in one with DST and restore afterwards. Set at
// load time, before NOW below is built.
const originalTz = process.env.TZ;
process.env.TZ = "Europe/Vilnius";
beforeAll(() => {
  expect(new Date(2026, 0, 15).getTimezoneOffset()).toBe(-120);
});
afterAll(() => {
  process.env.TZ = originalTz;
});

const NOW = new Date(2026, 11, 20, 15, 30); // 20 Dec 2026, local afternoon

describe("parseLocalDate / formatLocalDate", () => {
  it("round-trips a date as local midnight", () => {
    const d = parseLocalDate("2026-12-20");
    expect(d).not.toBeNull();
    expect([d!.getFullYear(), d!.getMonth(), d!.getDate(), d!.getHours()]).toEqual([2026, 11, 20, 0]);
    expect(formatLocalDate(d!)).toBe("2026-12-20");
  });

  it.each([
    ["", "empty"],
    ["2026-2-1", "unpadded"],
    ["2026-02-30", "not a real day"],
    ["2026-13-01", "month 13"],
    ["2026-00-10", "month 0"],
    ["2025-02-29", "not a leap year"],
    ["1999-12-31", "before 2000"],
    ["2101-01-01", "after 2100"],
    ["2026-12-20T00:00", "has a time"],
    [" 2026-12-20", "leading space"],
    ["<script>", "junk"],
  ])("rejects %s (%s)", (value) => {
    expect(parseLocalDate(value)).toBeNull();
  });

  it("accepts 29 Feb in a leap year", () => {
    expect(formatLocalDate(parseLocalDate("2028-02-29")!)).toBe("2028-02-29");
  });

  it("formats the local date, not the UTC one", () => {
    // 00:30 local on 21 Dec is still 20 Dec in UTC (Vilnius is UTC+2 in winter).
    const justAfterMidnight = new Date(2026, 11, 21, 0, 30);
    expect(justAfterMidnight.toISOString().slice(0, 10)).toBe("2026-12-20");
    expect(formatLocalDate(justAfterMidnight)).toBe("2026-12-21");
  });
});

describe("parsePeriod / serializePeriod", () => {
  it("round-trips from start of `from` to end of `to`", () => {
    const p = parsePeriod("2026-01-01", "2026-12-20")!;
    expect(p.from).toEqual(new Date(2026, 0, 1, 0, 0, 0, 0));
    expect(p.to).toEqual(new Date(2026, 11, 20, 23, 59, 59, 999));
    expect(serializePeriod(p)).toEqual({ from: "2026-01-01", to: "2026-12-20" });
    expect(serializePeriod(parsePeriod(serializePeriod(p).from, serializePeriod(p).to)!)).toEqual(
      serializePeriod(p),
    );
  });

  it("allows a single day", () => {
    expect(serializePeriod(parsePeriod("2026-12-20", "2026-12-20")!)).toEqual({ from: "2026-12-20", to: "2026-12-20" });
  });

  it("rejects from after to", () => {
    expect(parsePeriod("2026-12-21", "2026-12-20")).toBeNull();
  });

  it.each([
    [null, "2026-12-20"],
    ["2026-12-01", undefined],
    ["2026-12-01", "2026-12-32"],
    ["yesterday", "today"],
  ])("rejects missing or invalid ends (%s, %s)", (from, to) => {
    expect(parsePeriod(from, to)).toBeNull();
  });

  it("shortens a period longer than the cap at the start, keeping `to`", () => {
    const p = parsePeriod("2000-01-01", "2026-12-20")!;
    expect(formatLocalDate(p.to)).toBe("2026-12-20");
    const days = Math.round((p.to.getTime() + 1 - p.from.getTime()) / 86_400_000);
    expect(days).toBe(MAX_PERIOD_DAYS);
  });

  it("keeps a period of exactly the cap", () => {
    // 2016-12-19 .. 2026-12-19, both ends counted, is 3653 days; one day earlier is cut.
    expect(formatLocalDate(parsePeriod("2016-12-19", "2026-12-19")!.from)).toBe("2016-12-19");
    expect(formatLocalDate(parsePeriod("2016-12-18", "2026-12-19")!.from)).toBe("2016-12-19");
  });

  it("keeps whole local days across the spring-forward change (23-hour day)", () => {
    // Vilnius moves to summer time on 29 Mar 2026.
    const p = parsePeriod("2026-03-29", "2026-03-29")!;
    expect(p.from.getTimezoneOffset()).not.toBe(p.to.getTimezoneOffset());
    expect(p.from.getHours()).toBe(0);
    expect([p.to.getHours(), p.to.getMinutes()]).toEqual([23, 59]);
    expect(serializePeriod(p)).toEqual({ from: "2026-03-29", to: "2026-03-29" });
  });

  it("keeps whole local days across the fall-back change (25-hour day)", () => {
    // Back to winter time on 25 Oct 2026.
    const p = parsePeriod("2026-10-24", "2026-10-26")!;
    expect(serializePeriod(p)).toEqual({ from: "2026-10-24", to: "2026-10-26" });
    expect(p.to.getTime() - p.from.getTime()).toBe(3 * 86_400_000 + 3_600_000 - 1);
  });
});

describe("defaultPeriod", () => {
  it("is the last 7 days up to the end of today", () => {
    expect(serializePeriod(defaultPeriod(NOW))).toEqual({ from: "2026-12-13", to: "2026-12-20" });
  });

  it("uses the local day just after midnight", () => {
    expect(serializePeriod(defaultPeriod(new Date(2026, 11, 21, 0, 5)))).toEqual({ from: "2026-12-14", to: "2026-12-21" });
  });
});

describe("stored period", () => {
  it("round-trips through the stored string", () => {
    const p = parsePeriod("2025-12-20", "2026-12-20")!;
    expect(samePeriod(parseStoredPeriod(serializeStoredPeriod(p)), p)).toBe(true);
  });

  it.each([null, "", "not json", "null", "42", '{"from":1,"to":2}', '{"from":"2026-12-20","to":"2026-12-01"}'])(
    "ignores bad stored value %s",
    (raw) => {
      expect(parseStoredPeriod(raw)).toBeNull();
    },
  );

  it("keys storage per vehicle", () => {
    expect(periodStorageKey("veh-a")).not.toBe(periodStorageKey("veh-b"));
  });
});

describe("resolvePeriod", () => {
  const stored = serializeStoredPeriod(parsePeriod("2026-11-01", "2026-11-30")!);

  it("a valid URL range beats the stored one", () => {
    const r = resolvePeriod({ urlFrom: "2025-12-20", urlTo: "2026-12-20", stored, now: NOW });
    expect(r.source).toBe("url");
    expect(serializePeriod(r.period)).toEqual({ from: "2025-12-20", to: "2026-12-20" });
  });

  it("falls back to the stored range when the URL has none", () => {
    const r = resolvePeriod({ urlFrom: null, urlTo: null, stored, now: NOW });
    expect(r.source).toBe("stored");
    expect(serializePeriod(r.period)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("falls back to the stored range when the URL range is invalid", () => {
    const r = resolvePeriod({ urlFrom: "2026-12-20", urlTo: "2026-12-01", stored, now: NOW });
    expect(r.source).toBe("stored");
  });

  it("falls back to the last 7 days when neither is usable", () => {
    const r = resolvePeriod({ urlFrom: "2026-02-30", urlTo: "2026-03-01", stored: "garbage", now: NOW });
    expect(r.source).toBe("default");
    expect(serializePeriod(r.period)).toEqual({ from: "2026-12-13", to: "2026-12-20" });
  });
});

describe("query helpers", () => {
  const p = parsePeriod("2026-01-01", "2026-12-20")!;

  it("sets from/to and keeps other parameters", () => {
    const q = new URLSearchParams(withPeriodQuery("x=1&from=2020-01-01", p));
    expect(q.get("x")).toBe("1");
    expect(q.get("from")).toBe("2026-01-01");
    expect(q.get("to")).toBe("2026-12-20");
  });

  it("withoutPeriodQuery drops from/to and keeps other parameters", () => {
    expect(withoutPeriodQuery("x=1&from=2026-01-01&to=2026-12-20")).toBe("x=1");
    expect(withoutPeriodQuery("")).toBe("");
  });

  it("periodQuerySuffix forwards only single from/to values", () => {
    expect(periodQuerySuffix({ from: "2026-01-01", to: "2026-12-20", other: "x" })).toBe("?from=2026-01-01&to=2026-12-20");
    expect(periodQuerySuffix({ from: ["a", "b"] })).toBe("");
    expect(periodQuerySuffix(undefined)).toBe("");
  });
});

import { describe, expect, it } from "vitest";
import { chargerType, energyBreakdown, planState } from "../chargingBreakdown";

const untagged = (kwh: number) => ({ plan_id: null, plan_name: "Untagged", total_kwh: kwh, total_paid: 0 });
const plan = (id: string, name: string, kwh: number, paid = 1) => ({ plan_id: id, plan_name: name, total_kwh: kwh, total_paid: paid });
const s = (type: string | null, kwh: number | null) => ({ charging_type: type, energy_kwh: kwh });

describe("chargerType", () => {
  it("reads AC/DC and calls anything else Unknown", () => {
    expect(chargerType("AC")).toBe("AC");
    expect(chargerType(" dc ")).toBe("DC");
    expect(chargerType(null)).toBe("Unknown");
    expect(chargerType("OFF")).toBe("Unknown");
  });
});

describe("planState", () => {
  it("none, single or mixed", () => {
    expect(planState([untagged(10)])).toEqual({ kind: "none" });
    expect(planState([])).toEqual({ kind: "none" });
    expect(planState([plan("p", "Home", 10)])).toEqual({ kind: "single", name: "Home" });
    expect(planState([plan("p", "Home", 10), untagged(2)])).toEqual({ kind: "mixed" });
    // a plan with no energy in the range does not count
    expect(planState([plan("p", "Home", 0), untagged(5)])).toEqual({ kind: "none" });
  });
});

describe("energyBreakdown", () => {
  it("keeps the plan donut when two or more plans carry energy, largest first", () => {
    const b = energyBreakdown([plan("a", "Home", 30), untagged(50), plan("z", "Empty", 0)], []);
    expect(b.kind).toBe("plans");
    if (b.kind !== "plans") return;
    expect(b.slices.map((x) => x.name)).toEqual(["Untagged", "Home"]);
    expect(b.totalKwh).toBe(80);
  });

  it("one 100 % Untagged slice becomes an AC/DC split when sessions name both", () => {
    const b = energyBreakdown([untagged(194.3)], [s("AC", 40), s("DC", 64.3), s("AC", 90)]);
    expect(b).toEqual({
      kind: "type",
      totalKwh: 194.3,
      plan: { kind: "none" },
      slices: [
        { name: "AC", kwh: 130, sessions: 2 },
        { name: "DC", kwh: 64.3, sessions: 1 },
      ],
    });
  });

  it("an unknown charger type is its own slice, never folded into AC or DC", () => {
    const b = energyBreakdown([untagged(50)], [s("AC", 40), s(null, 10)]);
    expect(b.kind).toBe("type");
    if (b.kind !== "type") return;
    expect(b.slices.map((x) => [x.name, x.kwh])).toEqual([["AC", 40], ["Unknown", 10]]);
  });

  it("a single type is just the total, with the plan state for the hint", () => {
    expect(energyBreakdown([plan("p", "Home", 30)], [s("AC", 10), s("AC", 20)])).toEqual({
      kind: "total", totalKwh: 30, sessions: 2, chargerType: "AC", plan: { kind: "single", name: "Home" },
    });
    expect(energyBreakdown([untagged(5)], [s(null, 5)])).toEqual({
      kind: "total", totalKwh: 5, sessions: 1, chargerType: null, plan: { kind: "none" },
    });
  });

  it("ignores sessions without energy; with no energy anywhere there is nothing to show", () => {
    expect(energyBreakdown([], [s("AC", null), s("DC", 0)])).toEqual({ kind: "empty" });
    expect(energyBreakdown(undefined, undefined)).toEqual({ kind: "empty" });
  });

  it("falls back to the plan total when sessions carry no energy", () => {
    expect(energyBreakdown([untagged(12)], [])).toEqual({
      kind: "total", totalKwh: 12, sessions: 0, chargerType: null, plan: { kind: "none" },
    });
  });
});

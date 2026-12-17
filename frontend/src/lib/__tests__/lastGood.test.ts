import { describe, expect, it } from "vitest";

import { keepLastGood, type LastGoodSlot } from "../lastGood";

describe("keepLastGood (review of #277)", () => {
  it("a failed refresh keeps the previous answer for the same view", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    expect(await keepLastGood(Promise.resolve("econ-1"), slot, "week")).toBe("econ-1");
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "week")).toBe("econ-1");
  });

  it("a failure on a first load, or after the view changed, is null, never another period's data", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "week")).toBeNull();
    await keepLastGood(Promise.resolve("econ-week"), slot, "week");
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "month")).toBeNull();
  });

  it("a late answer for an older view does not overwrite the newer one (review of #277)", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    let releaseWeek!: (v: string) => void;
    const week = keepLastGood(new Promise<string>((r) => { releaseWeek = r; }), slot, "week");
    await keepLastGood(Promise.resolve("econ-month"), slot, "month");   // started later, answers first
    releaseWeek("econ-week");
    expect(await week).toBeNull();   // the stale week answer is not handed to the caller (review of #278)
    expect(slot.key).toBe("month");
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "month")).toBe("econ-month");
  });

  it("an older answer landing after a newer request failed does not overwrite the slot (review of #278)", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    await keepLastGood(Promise.resolve("econ-month"), slot, "month");
    let releaseWeek!: (v: string) => void;
    const week = keepLastGood(new Promise<string>((r) => { releaseWeek = r; }), slot, "week");   // older request
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "month")).toBe("econ-month");   // newer, fails
    releaseWeek("econ-week");
    expect(await week).toBeNull();
    expect(slot.key).toBe("month");
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "month")).toBe("econ-month");
  });

  it("an older answer for the same view is kept when the newer request for that view failed (review of #278)", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    let releaseOld!: (v: string) => void;
    const older = keepLastGood(new Promise<string>((r) => { releaseOld = r; }), slot, "month");
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "month")).toBeNull();   // first load, nothing yet
    releaseOld("econ-month");
    expect(await older).toBe("econ-month");   // same view: its data is handed out and kept
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "month")).toBe("econ-month");
  });

  it("an older answer never replaces a newer successful answer for the same view", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    let releaseOld!: (v: string) => void;
    const older = keepLastGood(new Promise<string>((r) => { releaseOld = r; }), slot, "month");
    expect(await keepLastGood(Promise.resolve("econ-new"), slot, "month")).toBe("econ-new");
    releaseOld("econ-old");
    expect(await older).toBe("econ-new");   // the caller gets the newer data, not the stale answer
    expect(slot.value).toBe("econ-new");
  });
});

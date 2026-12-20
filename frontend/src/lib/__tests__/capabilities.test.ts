import { describe, expect, it } from "vitest";

import {
  FALLBACK_ICON,
  STAGGER_MAX_STEPS,
  STAGGER_STEP_MS,
  buildConsole,
  capabilityCategory,
  capabilityIcon,
  capabilityName,
  capabilityState,
  compareFeatures,
  staggerDelayMs,
  statusReasons,
  toFeature,
} from "../capabilities";

describe("capabilityName", () => {
  it("turns underscores into spaces with sentence case", () => {
    expect(capabilityName("AIR_CONDITIONING")).toBe("Air conditioning");
    expect(capabilityName("honk_and_flash")).toBe("Honk and flash");
    expect(capabilityName("ROUTE_PLANNING_5_CHARGERS")).toBe("Route planning 5 chargers");
  });

  it("keeps common abbreviations upper-case, wherever they sit", () => {
    expect(capabilityName("EV_ROUTE_PLANNING")).toBe("EV route planning");
    expect(capabilityName("POI_SEARCH")).toBe("POI search");
    expect(capabilityName("ONLINE_SPEECH_GPS")).toBe("Online speech GPS");
    expect(capabilityName("ICE_VEHICLE_RTS")).toBe("ICE vehicle RTS");
    expect(capabilityName("CHARGING_MEB")).toBe("Charging MEB");
  });

  it("uses set spellings and never returns an empty name", () => {
    expect(capabilityName("WIFI_HOTSPOT")).toBe("Wi-Fi hotspot");
    expect(capabilityName("__")).toBe("Unnamed feature");
  });
});

describe("capabilityIcon / capabilityCategory", () => {
  it.each([
    ["AIR_CONDITIONING", "climate", "climate"],
    ["WINDOW_HEATING", "window-heating", "climate"],
    ["DEPARTURE_TIMERS", "timer", "climate"],
    ["PLUG_AND_CHARGE", "plug-zap", "energy"],
    ["CHARGING", "charging", "energy"],
    ["CHARGING_STATIONS", "pin", "energy"],
    ["BATTERY_SUPPORT", "battery", "energy"],
    ["ACCESS", "lock", "access"],
    ["HONK_AND_FLASH", "honk", "access"],
    ["EXTERIOR_LIGHTS", "lights", "access"],
    ["WINDOWS_CONTROL", "windows", "access"],
    ["NAVIGATION", "navigation", "navigation"],
    ["PARKING_POSITION", "parking", "navigation"],
    ["EV_ROUTE_PLANNING", "route", "navigation"],
    ["VEHICLE_HEALTH_WARNINGS", "health", "health"],
  ] as const)("%s -> %s (%s)", (id, icon, category) => {
    expect(capabilityIcon(id)).toBe(icon);
    expect(capabilityCategory(id)).toBe(category);
  });

  it("falls back to the generic icon and the services section for unknown ids", () => {
    expect(capabilityIcon("SOMETHING_NEW_42")).toBe(FALLBACK_ICON);
    expect(capabilityCategory("SOMETHING_NEW_42")).toBe("services");
    expect(capabilityIcon("")).toBe(FALLBACK_ICON);
  });
});

describe("capabilityState / statusReasons", () => {
  it("is active with no statuses, conditional with any", () => {
    expect(capabilityState({ id: "A", statuses: [] })).toBe("active");
    expect(capabilityState({ id: "A", statuses: null })).toBe("active");
    expect(capabilityState({ id: "A" })).toBe("active");
    expect(capabilityState({ id: "A", statuses: ["LICENSE_EXPIRED"] })).toBe("conditional");
  });

  it("says known codes plainly, humanises unknown ones, reads object entries, drops duplicates", () => {
    expect(
      statusReasons(["LICENSE_EXPIRED", "SOME_NEW_REASON", { status: "LICENSE_EXPIRED" }, { reason: "AC_OFF" }, 7, null]),
    ).toEqual(["Licence expired", "Some new reason", "AC off"]);
  });

  it("a conditional feature whose statuses cannot be read still says why it is amber", () => {
    expect(toFeature({ id: "X", statuses: [{}] }).reasons).toEqual(["Conditional"]);
    expect(toFeature({ id: "X", statuses: [] }).reasons).toEqual([]);
  });
});

describe("sorting and the console model", () => {
  it("puts conditional features first, then sorts by name", () => {
    const list = [
      toFeature({ id: "B_FEATURE", statuses: [] }),
      toFeature({ id: "Z_FEATURE", statuses: ["DISABLED_BY_USER"] }),
      toFeature({ id: "A_FEATURE", statuses: [] }),
    ].sort(compareFeatures);
    expect(list.map((f) => f.id)).toEqual(["Z_FEATURE", "A_FEATURE", "B_FEATURE"]);
  });

  it("groups by category in console order, counts active of total, and keeps every feature", () => {
    const model = buildConsole([
      { id: "WEB_RADIO", statuses: [] },
      { id: "AIR_CONDITIONING", statuses: [] },
      { id: "CHARGING", statuses: ["INSUFFICIENT_BATTERY_LEVEL"] },
      { id: "PLUG_AND_CHARGE", statuses: [] },
      { id: "AIR_CONDITIONING", statuses: ["DUPLICATE_IGNORED"] },
    ]);
    expect(model.total).toBe(4);
    expect(model.active).toBe(3);
    expect(model.conditional).toBe(1);
    expect(model.groups.map((g) => g.category)).toEqual(["energy", "climate", "services"]);
    expect(model.groups[0].features.map((f) => f.id)).toEqual(["CHARGING", "PLUG_AND_CHARGE"]);
    expect(model.groups[0].conditional).toBe(1);
  });

  it("is empty for no capabilities", () => {
    expect(buildConsole(null)).toEqual({ total: 0, active: 0, conditional: 0, groups: [] });
  });
});

describe("staggerDelayMs", () => {
  it("steps per tile and stops growing at the cap", () => {
    expect(staggerDelayMs(0)).toBe(0);
    expect(staggerDelayMs(3)).toBe(3 * STAGGER_STEP_MS);
    expect(staggerDelayMs(500)).toBe(STAGGER_MAX_STEPS * STAGGER_STEP_MS);
    expect(staggerDelayMs(-2)).toBe(0);
  });
});

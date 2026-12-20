/**
 * Pure helpers for the Features & Capabilities console (components/vehicle/CapabilitiesConsole).
 *
 * The connector reports each capability as `{ id: "AIR_CONDITIONING", statuses: [...] }`. An empty
 * `statuses` list means the feature is active; anything in it is a reason the feature is only
 * conditionally available (licence expired, disabled in the user profile, ...).
 */

export interface RawCapability {
  id: string;
  statuses?: unknown[] | null;
}

/** Icon names; the component maps each one to a lucide icon. */
export type CapabilityIcon =
  | "plug-zap"
  | "charging"
  | "battery"
  | "climate"
  | "window-heating"
  | "thermometer"
  | "timer"
  | "lock"
  | "honk"
  | "lights"
  | "navigation"
  | "route"
  | "pin"
  | "parking"
  | "traffic"
  | "speed"
  | "emergency"
  | "service"
  | "health"
  | "statistics"
  | "radio"
  | "speech"
  | "wake"
  | "users"
  | "subscription"
  | "shield"
  | "fuel"
  | "state"
  | "automation"
  | "update"
  | "windows"
  | "search"
  | "phone"
  | "generic";

export const FALLBACK_ICON: CapabilityIcon = "generic";

export type CapabilityCategory =
  | "energy"
  | "climate"
  | "access"
  | "navigation"
  | "health"
  | "services";

/** Console section order and labels. "services" also collects everything unrecognised. */
export const CATEGORY_ORDER: readonly CapabilityCategory[] = [
  "energy",
  "climate",
  "access",
  "navigation",
  "health",
  "services",
];

export const CATEGORY_LABEL: Record<CapabilityCategory, string> = {
  energy: "Charging & energy",
  climate: "Climate & comfort",
  access: "Access & security",
  navigation: "Navigation & driving",
  health: "Vehicle health & service",
  services: "Connected services",
};

/**
 * First match wins, so the more specific keywords come first (PLUG_AND_CHARGE before CHARG,
 * WINDOW_HEATING before WINDOW, CHARGING_STATIONS before CHARG). Keywords are matched against
 * the upper-cased id with underscores kept.
 */
const RULES: ReadonlyArray<{ match: RegExp; icon: CapabilityIcon; category: CapabilityCategory }> = [
  { match: /PLUG_AND_CHARGE/, icon: "plug-zap", category: "energy" },
  { match: /CHARGING_STATION|POWERPASS/, icon: "pin", category: "energy" },
  { match: /EV_ROUTE|ROUTE_PLANNING/, icon: "route", category: "navigation" },
  { match: /DEPARTURE|TIMER/, icon: "timer", category: "climate" },
  { match: /CHARG/, icon: "charging", category: "energy" },
  { match: /BATTERY/, icon: "battery", category: "energy" },
  { match: /FUEL|RANGE/, icon: "fuel", category: "energy" },
  { match: /WINDOW_HEAT|DEFROST|SEAT_HEAT|HEATING/, icon: "window-heating", category: "climate" },
  { match: /AIR_CONDITION|CLIMA|VENTILATION|AUXILIARY/, icon: "climate", category: "climate" },
  { match: /TEMPERATURE/, icon: "thermometer", category: "climate" },
  { match: /WINDOW|SUNROOF/, icon: "windows", category: "access" },
  { match: /HONK|FLASH/, icon: "honk", category: "access" },
  { match: /LOCK|ACCESS|DOOR|KEY/, icon: "lock", category: "access" },
  { match: /LIGHT/, icon: "lights", category: "access" },
  { match: /MISUSE|THEFT|ALARM|GUARD|GEOFENC|AREA_ALERT/, icon: "shield", category: "access" },
  { match: /GUEST|USER|PROFILE/, icon: "users", category: "access" },
  { match: /PARKING/, icon: "parking", category: "navigation" },
  { match: /TRAFFIC/, icon: "traffic", category: "navigation" },
  { match: /SPEED/, icon: "speed", category: "navigation" },
  { match: /ROUTE|ROUTING/, icon: "route", category: "navigation" },
  { match: /NAVIGATION|GPS|MAP/, icon: "navigation", category: "navigation" },
  { match: /DESTINATION|POI|LOCATION|POSITION/, icon: "pin", category: "navigation" },
  { match: /SEARCH/, icon: "search", category: "navigation" },
  { match: /TRIP|STATISTIC|MEASUREMENT|MILEAGE|ODOMETER/, icon: "statistics", category: "navigation" },
  { match: /EMERGENCY|ROADSIDE|ECALL|BREAKDOWN/, icon: "emergency", category: "health" },
  { match: /HEALTH|INSPECTION|WARNING|DIAGNOS/, icon: "health", category: "health" },
  { match: /SERVICE|MAINTENANCE|WORKSHOP|PARTNER/, icon: "service", category: "health" },
  { match: /UPDATE|BACKUP|OTA/, icon: "update", category: "health" },
  { match: /STATE|STATUS|READINESS|UNAVAILABILITY/, icon: "state", category: "health" },
  { match: /SPEECH|VOICE/, icon: "speech", category: "services" },
  { match: /RADIO|MEDIA|MUSIC/, icon: "radio", category: "services" },
  { match: /WAKE/, icon: "wake", category: "services" },
  { match: /SUBSCRIPTION|LICEN[CS]E|TARIFF|PAYMENT|DIGICERT|CERT/, icon: "subscription", category: "services" },
  { match: /AUTOMATION|ROUTINE|SCENARIO/, icon: "automation", category: "services" },
  { match: /PHONE|SMARTPHONE|APP/, icon: "phone", category: "services" },
];

function classify(id: string): { icon: CapabilityIcon; category: CapabilityCategory } {
  const key = id.toUpperCase();
  for (const rule of RULES) {
    if (rule.match.test(key)) return { icon: rule.icon, category: rule.category };
  }
  return { icon: FALLBACK_ICON, category: "services" };
}

export function capabilityIcon(id: string): CapabilityIcon {
  return classify(id).icon;
}

export function capabilityCategory(id: string): CapabilityCategory {
  return classify(id).category;
}

/** Abbreviations that stay upper-case inside a name, and words with a set spelling. */
const KEEP_UPPER = new Set([
  "AC", "DC", "EV", "ID", "POI", "GPS", "SOS", "SIM", "OTA", "PIN", "RTS", "MEB", "ICE", "USB",
  "API", "TV", "SMS", "NFC", "LED", "HUD", "ABS", "ESP", "QR", "UI", "PHEV", "BEV", "V2G", "V2H",
]);
const SPELLING: Record<string, string> = { WIFI: "Wi-Fi", WLAN: "WLAN", ECALL: "eCall" };

/** Words joined by underscores or dashes, upper-case abbreviations kept, first word capitalised. */
export function humanize(raw: string): string {
  const words = raw.split(/[_\-\s]+/).filter(Boolean);
  return words
    .map((word, i) => {
      const upper = word.toUpperCase();
      if (KEEP_UPPER.has(upper)) return upper;
      if (Object.hasOwn(SPELLING, upper)) return SPELLING[upper];
      const lower = word.toLowerCase();
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(" ");
}

/** The readable feature name for a capability id: "AIR_CONDITIONING" -> "Air conditioning". */
export function capabilityName(id: string): string {
  const name = humanize(id);
  return name || "Unnamed feature";
}

/** Known status codes, said plainly. Unknown ones are humanised as they come. */
const STATUS_TEXT: Record<string, string> = {
  LICENSE_EXPIRED: "Licence expired",
  LICENCE_EXPIRED: "Licence expired",
  DISABLED_BY_USER: "Turned off by the user",
  DEACTIVATED_BY_ACTIVE_VEHICLE_USER_PROFILE: "Turned off in the active user profile",
  INITIALLY_DISABLED: "Not activated yet",
  INSUFFICIENT_SPIN: "Needs the S-PIN",
  INSUFFICIENT_BATTERY_LEVEL: "Battery level too low",
  LOCATION_DATA_DISABLED: "Location data is off",
  MISSING_OPERATION: "Not offered for this car",
  MISSING_RENDER: "No image available",
  TERMS_AND_CONDITIONS_NOT_ACCEPTED: "Terms not accepted",
  FUNCTIONALITY_DISABLED: "Turned off",
  NOT_AVAILABLE: "Not available",
};

/** Read one status entry, whatever its shape: a code string, or an object with a code field. */
function statusCode(status: unknown): string | null {
  if (typeof status === "string") return status.trim() || null;
  if (status && typeof status === "object") {
    const rec = status as Record<string, unknown>;
    for (const key of ["status", "reason", "code", "id", "name", "message"]) {
      const v = rec[key];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return null;
}

/** Readable reasons a capability is conditional, de-duplicated, in the order reported. */
export function statusReasons(statuses: unknown[] | null | undefined): string[] {
  if (!Array.isArray(statuses)) return [];
  const out: string[] = [];
  for (const s of statuses) {
    const code = statusCode(s);
    if (!code) continue;
    const text = STATUS_TEXT[code.toUpperCase()] ?? humanize(code);
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

export type CapabilityState = "active" | "conditional";

/** Active when the connector reports no statuses; anything reported makes it conditional. */
export function capabilityState(cap: RawCapability): CapabilityState {
  return !cap.statuses || cap.statuses.length === 0 ? "active" : "conditional";
}

export interface ConsoleFeature {
  id: string;
  name: string;
  icon: CapabilityIcon;
  category: CapabilityCategory;
  state: CapabilityState;
  /** Readable reasons; non-empty only for conditional features ("Conditional" when unreadable). */
  reasons: string[];
}

/** Conditional features first, then by name; stable for equal names. */
export function compareFeatures(a: ConsoleFeature, b: ConsoleFeature): number {
  if (a.state !== b.state) return a.state === "conditional" ? -1 : 1;
  return a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id);
}

export function toFeature(cap: RawCapability): ConsoleFeature {
  const { icon, category } = classify(cap.id);
  const state = capabilityState(cap);
  const reasons = state === "conditional" ? statusReasons(cap.statuses) : [];
  return {
    id: cap.id,
    name: capabilityName(cap.id),
    icon,
    category,
    state,
    reasons: state === "conditional" && reasons.length === 0 ? ["Conditional"] : reasons,
  };
}

export interface FeatureGroup {
  category: CapabilityCategory;
  label: string;
  features: ConsoleFeature[];
  conditional: number;
}

export interface ConsoleModel {
  total: number;
  active: number;
  conditional: number;
  groups: FeatureGroup[];
}

/**
 * Everything the console renders: features grouped by category in CATEGORY_ORDER (empty groups
 * dropped), conditional ones first inside each group. Duplicate ids keep the first entry.
 */
export function buildConsole(caps: readonly RawCapability[] | null | undefined): ConsoleModel {
  const seen = new Set<string>();
  const features: ConsoleFeature[] = [];
  for (const cap of caps ?? []) {
    if (!cap || typeof cap.id !== "string" || seen.has(cap.id)) continue;
    seen.add(cap.id);
    features.push(toFeature(cap));
  }
  const groups = CATEGORY_ORDER.map((category) => {
    const list = features.filter((f) => f.category === category).sort(compareFeatures);
    return {
      category,
      label: CATEGORY_LABEL[category],
      features: list,
      conditional: list.filter((f) => f.state === "conditional").length,
    };
  }).filter((g) => g.features.length > 0);
  const conditional = features.filter((f) => f.state === "conditional").length;
  return { total: features.length, active: features.length - conditional, conditional, groups };
}

/** Stagger steps are capped so a fifty-tile console still arrives in well under half a second. */
export const STAGGER_STEP_MS = 18;
export const STAGGER_MAX_STEPS = 24;

export function staggerDelayMs(index: number): number {
  return Math.min(Math.max(0, index), STAGGER_MAX_STEPS) * STAGGER_STEP_MS;
}

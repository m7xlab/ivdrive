/** The Advanced statistics pages, in tab order. */
export const VALID_TABS = [
  "car-overview",
  "trips",
  "movement",
  "driving",
  "charging",
  "battery-soh",
  "climate",
  "efficiency",
  "ice-tco",
  "predictive-soc",
] as const;

export type StatisticsTab = (typeof VALID_TABS)[number];

/**
 * Old or alternative slugs and the page that now holds their content. The sixteen pages became
 * ten: bookmarks and links to a merged page land on the page it moved into.
 */
export const TAB_ALIASES: Record<string, StatisticsTab> = {
  // Merged into Driving
  "driving-stats": "driving",
  mileage: "driving",
  // Merged into Charging
  "charging-stats": "charging",
  "charging-curve": "charging",
  "charging-curve-integrals": "charging",
  // Merged into Climate
  "climate-penalty": "climate",
  "hvac-isolation": "climate",
  // Merged into Efficiency
  "speed-temp-matrix": "efficiency",
  "route-efficiency": "efficiency",
  "elevation-penalty": "efficiency",
  // Older short slugs
  elevation: "efficiency",
  "speed-temp": "efficiency",
  "ice-vs-ev": "ice-tco",
  "arrival-soc": "predictive-soc",
};

/** The canonical tab for a slug, or null when the slug is unknown. */
export function resolveStatisticsTab(tab: string): StatisticsTab | null {
  const canonical = TAB_ALIASES[tab] ?? tab;
  return (VALID_TABS as readonly string[]).includes(canonical) ? (canonical as StatisticsTab) : null;
}

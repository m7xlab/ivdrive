/**
 * "based on 1 of 2 drives" when a period's energy covers only some of its drives (review of #277):
 * the backend sums only trips with a real kWh figure and says how many those are, so a partly
 * measured day is not shown as if it were the day's whole consumption. Null when complete or unknown.
 */
export function energyCoverageText(p: { drives_count: number; energy_drives_count?: number; total_kwh_consumed: number | null }): string | null {
  if (p.total_kwh_consumed == null || p.energy_drives_count == null) return null;
  if (p.energy_drives_count >= p.drives_count) return null;
  return `based on ${p.energy_drives_count} of ${p.drives_count} drives`;
}

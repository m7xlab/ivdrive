/**
 * Activity Timeline on the Movement page: newest first, grouped under a day heading. Before this the
 * list was oldest first with times only, so a week read "5:46 AM, 9:16 PM, 6:13 AM" with nothing to
 * say those were different days.
 */

export interface DayGroup<T> {
  key: string;      // yyyy-mm-dd in local time
  label: string;    // "Today", "Yesterday", "Mon 14 Dec"
  items: T[];       // newest first
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function dayLabel(d: Date, now: Date = new Date()): string {
  const today = dayKey(now);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const k = dayKey(d);
  if (k === today) return "Today";
  if (k === dayKey(y)) return "Yesterday";
  const base = `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

export function groupByDayNewestFirst<T>(items: T[], at: (item: T) => Date, now: Date = new Date()): DayGroup<T>[] {
  const sorted = [...items].sort((a, b) => at(b).getTime() - at(a).getTime());
  const groups: DayGroup<T>[] = [];
  for (const item of sorted) {
    const d = at(item);
    const key = dayKey(d);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(d, now), items: [item] });
  }
  return groups;
}

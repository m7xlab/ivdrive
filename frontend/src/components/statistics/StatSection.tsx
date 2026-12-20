import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { SectionHeading } from "@/components/ui/Panel";

/**
 * The one quiet line a merged statistics page shows for a section whose data is empty for the
 * selected period, e.g. "Charging curve: needs a DC session with power samples in this period".
 * A merged page never draws an empty chart or a row of "—" tiles for such a section.
 */
export function sectionNeedsLine(title: string, needs: string): string {
  return `${title}: needs ${needs}`;
}

/** True when a section has nothing to draw: no response, or every listed collection is empty. */
export function isSectionEmpty(data: unknown, ...collections: Array<ArrayLike<unknown> | null | undefined>): boolean {
  if (data == null) return true;
  if (collections.length === 0) return false;
  return collections.every((c) => c == null || c.length === 0);
}

/** The quiet line for a section whose request failed: a failure is never reported as missing data. */
export function sectionFailedLine(title: string): string {
  return `${title}: could not be loaded for this period.`;
}

export function SectionFailed({ title }: { title: string }) {
  return (
    <p data-section-collapsed={title} data-section-failed="" className="px-1 text-sm text-iv-muted">
      {sectionFailedLine(title)}
    </p>
  );
}

export function SectionCollapsed({ title, needs }: { title: string; needs: string }) {
  return (
    <p data-section-collapsed={title} className="px-1 text-sm text-iv-muted">
      {sectionNeedsLine(title, needs)}
    </p>
  );
}

/** A titled section inside a merged statistics page. */
export function StatSection({
  id,
  title,
  icon,
  children,
}: {
  id: string;
  title: string;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} data-stat-section={id} className="space-y-4">
      <SectionHeading icon={icon}>{title}</SectionHeading>
      {children}
    </section>
  );
}

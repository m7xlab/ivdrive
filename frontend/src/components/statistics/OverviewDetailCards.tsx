"use client";

import type { ReactElement, ReactNode } from "react";
import { BatteryCharging, MapPin, Thermometer, ThermometerSnowflake } from "lucide-react";

import { InfoTip } from "@/components/ui/InfoTip";
import { cn } from "@/lib/cn";
import { fillSpanClasses, type FillColumns } from "@/lib/gridFill";
import { useLocale } from "@/lib/locale";

/**
 * The shell of a detail card on the vehicle Statistics tab: the StatCard surface and label, the
 * faded corner icon top-right, and the info button bottom-right on the footer line, where it
 * never meets the corner icon.
 */
export function DetailCard({
  title,
  icon,
  bgIcon,
  bgTone = "text-iv-muted",
  how,
  footer,
  className,
  testId,
  children,
}: {
  title: string;
  icon: ReactElement;
  bgIcon?: ReactElement;
  /** Text colour of the faded corner icon. */
  bgTone?: string;
  how: string;
  footer?: ReactNode;
  className?: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("glass rounded-2xl p-4 sm:p-5 relative overflow-hidden group flex flex-col", className)} data-testid={testId}>
      {bgIcon && (
        <div className={cn("absolute -top-1 -right-1 p-3 pointer-events-none iv-bg-icon", bgTone)} aria-hidden="true">
          {bgIcon}
        </div>
      )}
      <h3 className="iv-stat-label text-iv-muted flex items-center gap-1.5 min-w-0 relative">
        <span className="shrink-0" aria-hidden="true">{icon}</span>
        <span className="truncate">{title}</span>
      </h3>
      <div className="mt-3 relative">{children}</div>
      <div className="mt-auto pt-2 flex items-end justify-between gap-2 relative">
        <span className="text-xs text-iv-muted leading-snug tabular-nums min-w-0">{footer}</span>
        <InfoTip label={title} text={how} className="shrink-0 -mb-2 -mr-2 sm:-mb-3 sm:-mr-3" />
      </div>
    </div>
  );
}

/** AC vs DC by session count. Rendered only when there is at least one session. */
export function ChargingMixCard({ total, acPercent, dcPercent }: { total: number; acPercent: number; dcPercent: number }) {
  return (
    <DetailCard
      title="Charging Mix"
      icon={<BatteryCharging size={14} className="text-iv-green" />}
      bgIcon={<BatteryCharging size={72} />}
      bgTone="text-iv-green"
      how="The last 30 days' charging sessions split by count, not by energy: the share tagged AC, and the rest, including sessions of unknown type, as DC."
      footer={`${total} session${total === 1 ? "" : "s"} · last 30 days`}
      testId="detail-charging-mix"
    >
      <div className="flex items-center gap-4">
        <div className="relative h-12 w-12 rounded-full">
          <svg viewBox="0 0 36 36" className="h-full w-full -rotate-90" aria-hidden="true">
            <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="var(--iv-warning)" strokeWidth="4" />
            <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="var(--iv-cyan)" strokeWidth="4" strokeDasharray={`${acPercent}, 100`} />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-iv-text">{total}</div>
        </div>
        <div>
          <div className="flex items-center gap-2 text-sm">
            <span className="w-2 h-2 rounded-full bg-iv-cyan" aria-hidden="true"></span>
            <span className="font-semibold text-iv-text">{acPercent}% AC</span>
          </div>
          <div className="flex items-center gap-2 text-sm mt-1">
            <span className="w-2 h-2 rounded-full bg-iv-warning" aria-hidden="true"></span>
            <span className="font-semibold text-iv-text">{dcPercent}% DC</span>
          </div>
        </div>
      </div>
    </DetailCard>
  );
}

/** Cold vs warm consumption. Rendered only when the penalty is known (trips on both sides). */
export function ColdWeatherCard({
  penaltyPct,
  coldTrips,
  warmTrips,
  coldEff,
  warmEff,
}: {
  penaltyPct: number;
  coldTrips: number;
  warmTrips: number;
  coldEff: number | null;
  warmEff: number | null;
}) {
  const { formatTemp, formatConsumption } = useLocale();
  return (
    <DetailCard
      title="Cold Weather Impact"
      icon={<Thermometer size={14} className="text-iv-cyan" />}
      bgIcon={<ThermometerSnowflake size={72} />}
      bgTone="text-iv-cyan"
      how={`Consumption of the period's trips below ${formatTemp(7)} against trips above ${formatTemp(12)}, each distance-weighted over its own trips with an energy figure. Trips in between are not used.`}
      footer={`${coldTrips + warmTrips} trips compared`}
      testId="detail-cold-weather"
    >
      <div className="flex items-baseline gap-1.5">
        <span className="iv-stat-value text-xl font-semibold text-iv-warning">{penaltyPct >= 0 ? "+" : ""}{penaltyPct.toFixed(0)}%</span>
        <span className="text-xs text-iv-muted">consumption</span>
      </div>
      <div className="mt-3 flex flex-col gap-1 text-xs">
        <div className="flex justify-between gap-2">
          <span className="text-iv-muted">Cold (&lt;{formatTemp(7)}) · {coldTrips} trips</span>
          <span className="font-mono text-iv-text">{formatConsumption(coldEff)}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-iv-muted">Warm (&gt;{formatTemp(12)}) · {warmTrips} trips</span>
          <span className="font-mono text-iv-text">{formatConsumption(warmEff)}</span>
        </div>
      </div>
    </DetailCard>
  );
}

/** Short / commute / long split. Rendered only when some trip has an energy figure. */
export function TripTypesCard({
  trips,
  shortPct,
  mediumPct,
  longPct,
}: {
  trips: number;
  shortPct: number | null;
  mediumPct: number | null;
  longPct: number | null;
}) {
  const { formatDistance } = useLocale();
  const rows = [
    ["Short / City", `<${formatDistance(15)}`, shortPct, "bg-iv-cyan"],
    ["Commute", `${formatDistance(15)}-${formatDistance(80)}`, mediumPct, "bg-iv-green"],
    ["Long Haul", `>${formatDistance(80)}`, longPct, "bg-iv-warning"],
  ] as const;
  return (
    <DetailCard
      title="Trip Types"
      icon={<MapPin size={14} className="text-iv-text" />}
      bgIcon={<MapPin size={72} />}
      how={`The period's trips with an energy figure, split by distance: under ${formatDistance(15)}, ${formatDistance(15)} to ${formatDistance(80)}, and ${formatDistance(80)} or more. Each bar is that group's share of the trip count.`}
      footer={`${trips} trip${trips === 1 ? "" : "s"} with an energy figure`}
      testId="detail-trip-types"
    >
      <div className="space-y-3">
        {rows.map(([label, range, pct, bar]) => (
          <div key={label}>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-iv-muted">{label} ({range})</span>
              <span className="text-iv-text font-mono">{pct != null ? `${pct.toFixed(0)}%` : "—"}</span>
            </div>
            <div className="h-1.5 w-full bg-iv-surface rounded-full overflow-hidden">
              <div className={`h-full ${bar}`} style={{ width: `${pct ?? 0}%` }} />
            </div>
          </div>
        ))}
      </div>
    </DetailCard>
  );
}

/**
 * One titled group of cards on the Statistics tab. Only the visible cards are passed in; their
 * column spans fill every row (`fillSpanClasses`), so no row ends ragged whatever subset shows.
 * A group with no card is not rendered.
 */
export function OverviewSection({
  id,
  title,
  cols,
  cards,
}: {
  id: string;
  title: string;
  cols: FillColumns;
  cards: ReadonlyArray<{ key: string; node: ReactNode }>;
}) {
  if (!cards.length) return null;
  const spans = fillSpanClasses(cards.length, cols);
  const headingId = `overview-section-${id}`;
  return (
    <section aria-labelledby={headingId} data-testid={`overview-section-${id}`}>
      <h3 id={headingId} className="iv-stat-label text-iv-muted mb-2">{title}</h3>
      <div className="iv-stagger grid grid-cols-12 gap-3 sm:gap-4 auto-rows-fr">
        {cards.map((card, i) => (
          <div key={card.key} className={cn("min-w-0 grid", spans[i])} data-card={card.key}>
            {card.node}
          </div>
        ))}
      </div>
    </section>
  );
}

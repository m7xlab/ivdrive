"use client";

import { useId, useMemo, type CSSProperties } from "react";
import {
  Activity,
  AirVent,
  AlarmClock,
  AppWindow,
  BadgeCheck,
  BatteryCharging,
  BatteryMedium,
  ChartLine,
  CircuitBoard,
  Cpu,
  Fuel,
  Gauge,
  Heater,
  HeartPulse,
  Lightbulb,
  Lock,
  MapPin,
  Megaphone,
  Mic,
  Navigation,
  PlugZap,
  Power,
  Radio,
  RefreshCw,
  Route,
  Search,
  ShieldAlert,
  Siren,
  Smartphone,
  SquareParking,
  Thermometer,
  TrafficCone,
  Users,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/cn";
import {
  buildConsole,
  staggerDelayMs,
  type CapabilityIcon,
  type ConsoleFeature,
  type RawCapability,
} from "@/lib/capabilities";
import { useMotionPreference } from "@/lib/hooks/use-reduced-motion";

const ICONS: Record<CapabilityIcon, LucideIcon> = {
  "plug-zap": PlugZap,
  charging: BatteryCharging,
  battery: BatteryMedium,
  climate: AirVent,
  "window-heating": Heater,
  thermometer: Thermometer,
  timer: AlarmClock,
  lock: Lock,
  honk: Megaphone,
  lights: Lightbulb,
  navigation: Navigation,
  route: Route,
  pin: MapPin,
  parking: SquareParking,
  traffic: TrafficCone,
  speed: Gauge,
  emergency: Siren,
  service: Wrench,
  health: HeartPulse,
  statistics: ChartLine,
  radio: Radio,
  speech: Mic,
  wake: Power,
  users: Users,
  subscription: BadgeCheck,
  shield: ShieldAlert,
  fuel: Fuel,
  state: Activity,
  automation: Workflow,
  update: RefreshCw,
  windows: AppWindow,
  search: Search,
  phone: Smartphone,
  generic: CircuitBoard,
};

type DelayStyle = CSSProperties & { "--iv-delay"?: string };

function FeatureTile({ feature, delayMs }: { feature: ConsoleFeature; delayMs: number | null }) {
  const Icon = ICONS[feature.icon] ?? CircuitBoard;
  const conditional = feature.state === "conditional";
  const reason = feature.reasons.join(" · ");
  const style: DelayStyle | undefined = delayMs == null ? undefined : { "--iv-delay": `${delayMs}ms` };
  return (
    <li
      className={cn(
        "iv-console-tile relative flex items-start gap-3 overflow-hidden rounded-lg border p-3",
        "bg-iv-surface/70",
        conditional ? "border-iv-warning/35" : "border-iv-border/60 hover:border-iv-cyan/35",
      )}
      data-state={feature.state}
      data-capability={feature.id}
      style={style}
      title={conditional ? `${feature.name}: ${reason}` : undefined}
    >
      {/* Light catching the top edge of the key. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-iv-glow/15 to-transparent"
      />
      <span
        aria-hidden
        className={cn(
          "iv-console-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-iv-black/40 ring-1 ring-inset",
          conditional ? "text-iv-warning ring-iv-warning/25" : "text-iv-cyan ring-iv-border/70",
        )}
      >
        <Icon size={16} strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium leading-snug text-iv-text">{feature.name}</p>
        {/* The LED's label carries the state for screen readers; the reason adds the why. */}
        {conditional && (
          <p className="mt-0.5 text-xs leading-snug text-iv-muted" data-reason>
            {reason}
          </p>
        )}
      </div>
      <span
        className={cn("iv-led mt-1.5 h-2 w-2 shrink-0 rounded-full", conditional ? "bg-iv-warning" : "bg-iv-green")}
        data-tone={conditional ? "amber" : "green"}
        role="img"
        aria-label={conditional ? "Conditional" : "Active"}
      />
    </li>
  );
}

/**
 * Features & Capabilities on the Specifications tab: every capability the car reports, shown at
 * once as console keys grouped by system. A green LED is an active feature; an amber LED is one
 * the connector reports as conditional, with its reason underneath. Conditional keys sort first in
 * each group. On mount the keys rise in one after another and the LEDs power on once; under
 * reduced motion they only fade, and where motion cannot be read (server render) nothing moves.
 */
export function CapabilitiesConsole({
  capabilities,
  className,
}: {
  capabilities: readonly RawCapability[] | null | undefined;
  className?: string;
}) {
  const model = useMemo(() => buildConsole(capabilities), [capabilities]);
  const motion = useMotionPreference();
  const headingId = useId();
  if (model.total === 0) return null;

  // Each group's first position in the whole console, so the stagger runs through every key once.
  const offsets = model.groups.map((_, gi) =>
    model.groups.slice(0, gi).reduce((n, g) => n + g.features.length, 0),
  );
  return (
    <section
      className={cn("iv-console glass rounded-xl p-5 space-y-5", className)}
      data-motion={motion}
      aria-labelledby={headingId}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={headingId} className="flex items-center gap-2 text-sm font-medium text-iv-muted">
          <Cpu size={14} aria-hidden /> Features & Capabilities
        </h3>
        <div className="flex items-center gap-2 text-xs tabular-nums">
          <span
            className="inline-flex items-center gap-2 rounded-full bg-iv-surface/80 px-2.5 py-1 text-iv-text ring-1 ring-inset ring-iv-border/60"
            data-readout
          >
            <span aria-hidden className="iv-led h-1.5 w-1.5 rounded-full bg-iv-green" data-tone="green" />
            {model.active} of {model.total} active
          </span>
          {model.conditional > 0 && (
            <span className="inline-flex items-center gap-2 rounded-full bg-iv-surface/80 px-2.5 py-1 text-iv-text ring-1 ring-inset ring-iv-warning/30">
              <span aria-hidden className="iv-led h-1.5 w-1.5 rounded-full bg-iv-warning" data-tone="amber" />
              {model.conditional} conditional
            </span>
          )}
        </div>
      </div>

      {model.groups.map((group, gi) => (
        <div key={group.category} role="group" aria-label={group.label}>
          <div className="mb-2 flex items-center gap-3">
            <span className="iv-stat-label text-iv-muted">{group.label}</span>
            <span aria-hidden className="h-px flex-1 bg-gradient-to-r from-iv-border to-transparent" />
            <span className="text-[11px] tabular-nums text-iv-muted">{group.features.length}</span>
          </div>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {group.features.map((feature, fi) => (
              <FeatureTile
                key={feature.id}
                feature={feature}
                delayMs={motion === "full" ? staggerDelayMs(offsets[gi] + fi) : null}
              />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

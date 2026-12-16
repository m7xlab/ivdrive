"use client";

/**
 * Exterior & Interior gallery on the vehicle Specifications tab.
 *
 * One image at a time. The old version stacked every render with a 1 s crossfade and a scale on an
 * 8 s autoplay, so for long stretches two renders were ghosted over each other and the caption
 * lagged the picture. Now: no autoplay, a short opacity change only (no scale, no movement), the
 * caption belongs to the image it sits under, rounded thumbnails in a scroll-snapping strip, arrow
 * keys and swipe. Reduced motion drops the fade entirely.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { carouselStep, clampIndex, thumbScrollBehavior, viewTypeLabel } from "./carouselNav";

interface Render {
  url: string;
  viewType: string;
}

interface VehicleCarouselProps {
  renders: Render[];
}

const SWIPE_THRESHOLD_PX = 40;

export function VehicleCarousel({ renders }: VehicleCarouselProps) {
  const [rawIndex, setIndex] = useState(0);
  const stripRef = useRef<HTMLDivElement>(null);
  const pointerStart = useRef<number | null>(null);
  const count = renders?.length ?? 0;
  // A refetch with fewer renders must not leave caption, counter and aria-label past the end.
  const index = clampIndex(rawIndex, count);

  const go = useCallback((delta: number) => setIndex((i) => carouselStep(clampIndex(i, count), delta, count)), [count]);

  const reducedMotion = usePrefersReducedMotion();

  // Keep the selected thumbnail in view, without moving the page; no animated scroll under reduced motion.
  useEffect(() => {
    const strip = stripRef.current;
    const thumb = strip?.children[index] as HTMLElement | undefined;
    if (!strip || !thumb) return;
    const left = thumb.offsetLeft - strip.clientWidth / 2 + thumb.clientWidth / 2;
    strip.scrollTo({ left, behavior: thumbScrollBehavior(reducedMotion) });
  }, [index, reducedMotion]);

  if (count === 0) return null;
  const current = renders[index];

  return (
    <div className="space-y-3">
      <div
        className="relative group aspect-[16/9] md:aspect-[21/9] w-full rounded-3xl overflow-hidden bg-gradient-to-b from-white/[0.06] to-white/[0.02] border border-white/10 select-none"
        tabIndex={0}
        role="region"
        aria-roledescription="carousel"
        aria-label={`Vehicle images, ${index + 1} of ${count}`}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
          if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
        }}
        onPointerDown={(e) => {
          // A press on an arrow button is a click, not the start of a swipe (else a drag off the
          // button advanced twice). Capture the pointer so a release outside still ends the gesture.
          if ((e.target as HTMLElement).closest("button")) { pointerStart.current = null; return; }
          e.currentTarget.setPointerCapture?.(e.pointerId);
          pointerStart.current = e.clientX;
        }}
        onPointerUp={(e) => {
          if (pointerStart.current === null) return;
          const dx = e.clientX - pointerStart.current;
          pointerStart.current = null;
          if (Math.abs(dx) >= SWIPE_THRESHOLD_PX) go(dx < 0 ? 1 : -1);
        }}
        onPointerCancel={() => { pointerStart.current = null; }}
      >
        {/* key forces a fresh element per image: only one is ever on screen */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={current.url}
          src={current.url}
          alt={viewTypeLabel(current.viewType)}
          draggable={false}
          className="absolute inset-0 w-full h-full object-contain p-6 md:p-10 iv-fade"
        />

        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between px-5 pb-4 pt-10 bg-gradient-to-t from-black/40 to-transparent pointer-events-none">
          <p className="text-xs font-medium text-white/80 tracking-wide">{viewTypeLabel(current.viewType)}</p>
          <p className="text-xs tabular-nums text-white/60">{index + 1} / {count}</p>
        </div>

        {count > 1 && (
          <>
            <button
              type="button"
              aria-label="Previous image"
              onClick={() => go(-1)}
              className="absolute left-4 top-1/2 -translate-y-1/2 h-10 w-10 grid place-items-center rounded-full bg-black/35 text-white backdrop-blur-md border border-white/10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-[opacity,transform] duration-150 active:scale-95"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              aria-label="Next image"
              onClick={() => go(1)}
              className="absolute right-4 top-1/2 -translate-y-1/2 h-10 w-10 grid place-items-center rounded-full bg-black/35 text-white backdrop-blur-md border border-white/10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-[opacity,transform] duration-150 active:scale-95"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}
      </div>

      {count > 1 && (
        <div
          ref={stripRef}
          className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {renders.map((r, i) => (
            <button
              key={`${r.url}-${i}`}
              type="button"
              aria-label={`Show ${viewTypeLabel(r.viewType)}`}
              aria-current={i === index}
              onClick={() => setIndex(i)}
              className={cn(
                "snap-center shrink-0 w-28 md:w-36 aspect-[16/10] rounded-2xl overflow-hidden border bg-white/[0.04] transition-[opacity,border-color,transform] duration-150 active:scale-[0.97]",
                i === index ? "border-iv-cyan opacity-100 ring-2 ring-iv-cyan/30" : "border-white/10 opacity-60 hover:opacity-90",
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={r.url} alt="" draggable={false} className="w-full h-full object-contain p-2" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

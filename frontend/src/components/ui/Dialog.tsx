"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { usePresence } from "@/lib/hooks/use-presence";
import { useMotionPreference } from "@/lib/hooks/use-reduced-motion";
import { exitDurationMs } from "@/lib/motion/preference";

/** Exit length; must match `.iv-dialog[data-state="closed"]` in globals.css. */
export const DIALOG_EXIT_MS = 160;

export interface DialogProps {
  open: boolean;
  /** Backdrop click and Escape call this. Omit (or set `dismissible={false}`) to block both. */
  onClose?: () => void;
  /** False while a request runs, so a stray click cannot drop it. */
  dismissible?: boolean;
  /** id of the heading inside, for aria-labelledby. */
  labelledBy?: string;
  /** Accessible name when there is no heading. */
  label?: string;
  /** Classes for the panel (width, padding, extra effects). Defaults to a 384 px card. */
  className?: string;
  /** Stacking level of the whole layer, e.g. "z-[600]" above the AI widget. */
  zIndex?: string;
  children: ReactNode;
}

/**
 * Modal dialog: a dimming backdrop that fades and a glass panel that scales up from 0.96 with a
 * spring, and leaves along the same path (scale back to 0.96 and fade) instead of vanishing.
 * Closing keeps it mounted for the exit; reopening mid-exit turns it around from where it is.
 * The closing layer ignores the pointer, so the page is usable at once. Escape closes; focus
 * moves into the panel on open and back to the opener on close. Reduced motion: opacity only.
 */
export function Dialog({
  open,
  onClose,
  dismissible = true,
  labelledBy,
  label,
  className,
  zIndex = "z-[100]",
  children,
}: DialogProps) {
  const pref = useMotionPreference();
  const { mounted, state } = usePresence(open, exitDurationMs(pref, DIALOG_EXIT_MS));
  const panelRef = useRef<HTMLDivElement>(null);
  const canClose = dismissible && onClose != null;

  // Escape to close, only while open (not during the exit).
  useEffect(() => {
    if (!open || !canClose) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose?.();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, canClose, onClose]);

  // The opener is read while rendering the open, before any autoFocus child has taken focus.
  const [wasOpen, setWasOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && typeof document !== "undefined") {
      setOpener(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }
  }

  // Focus in on open (unless a child already took it with autoFocus), back to the opener on close.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    return () => {
      if (opener && opener !== document.body && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [open, opener]);

  if (!mounted) return null;

  return (
    <div
      className={cn("fixed inset-0 flex items-center justify-center p-4", zIndex, state === "closed" && "pointer-events-none")}
      data-state={state}
    >
      <div
        className="iv-backdrop absolute inset-0 bg-black/60 backdrop-blur-sm"
        data-state={state}
        aria-hidden="true"
        onClick={canClose ? onClose : undefined}
        data-testid="dialog-backdrop"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        tabIndex={-1}
        data-state={state}
        className={cn("glass iv-dialog relative w-full max-w-sm rounded-2xl p-6 outline-none", className)}
      >
        {children}
      </div>
    </div>
  );
}

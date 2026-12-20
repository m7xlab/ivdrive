"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { usePresence } from "@/lib/hooks/use-presence";
import { useMotionPreference } from "@/lib/hooks/use-reduced-motion";
import { exitDurationMs } from "@/lib/motion/preference";

/** Exit length; must match `.iv-dialog[data-state="closed"]` in globals.css. */
export const DIALOG_EXIT_MS = 160;

/**
 * Open dialogs in the order they opened. Only the last one (topmost) reacts to Escape and traps
 * Tab, so one Escape closes one dialog, e.g. a confirm opened from inside another dialog.
 */
const OPEN_DIALOGS: object[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Elements Tab can reach inside `panel`, in document order (hidden ones skipped). */
export function focusableIn(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.closest("[inert]") && el.getAttribute("aria-hidden") !== "true" && !el.closest('[aria-hidden="true"]'),
  );
}

/**
 * Keeps Tab / Shift+Tab inside the panel: from the last element Tab wraps to the first, from the
 * first (or the panel itself) Shift+Tab wraps to the last, and focus that has escaped is pulled back.
 */
export function trapTab(e: Pick<KeyboardEvent, "shiftKey" | "preventDefault">, panel: HTMLElement): void {
  const items = focusableIn(panel);
  const active = document.activeElement as HTMLElement | null;
  if (items.length === 0) {
    e.preventDefault();
    panel.focus({ preventScroll: true });
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const inside = active != null && panel.contains(active);
  // Plain focus() (no preventScroll): in a scrolling panel the wrap target may be out of view,
  // and the browser scrolls it in just as far as needed, like a normal Tab would.
  if (e.shiftKey && (!inside || active === first || active === panel)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (!inside || active === last)) {
    e.preventDefault();
    first.focus();
  }
}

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
  /**
   * Called once the dialog has fully left (exit finished, content unmounted). Owners of form
   * state use it to drop what was typed, e.g. by bumping a key: a closed dialog must not keep
   * credentials in memory just because it stayed mounted for its exit animation.
   */
  onExited?: () => void;
  children: ReactNode;
}

/**
 * Modal dialog: a dimming backdrop that fades and a glass panel that scales up from 0.96 with a
 * spring, and leaves along the same path (scale back to 0.96 and fade) instead of vanishing.
 * Closing keeps it mounted for the exit; reopening mid-exit turns it around from where it is.
 * The closing layer ignores the pointer, so the page is usable at once. Escape closes; focus
 * moves into the panel on open, Tab cycles inside it, and focus returns to the opener on close.
 * Reduced motion: opacity only.
 */
export function Dialog({
  open,
  onClose,
  dismissible = true,
  labelledBy,
  label,
  className,
  zIndex = "z-[100]",
  onExited,
  children,
}: DialogProps) {
  const pref = useMotionPreference();
  const { mounted, state } = usePresence(open, exitDurationMs(pref, DIALOG_EXIT_MS));
  const panelRef = useRef<HTMLDivElement>(null);
  const canClose = dismissible && onClose != null;

  // Fire onExited once per close, after the exit has finished and the content is gone.
  const shownRef = useRef(false);
  useEffect(() => {
    if (mounted) {
      shownRef.current = true;
    } else if (shownRef.current) {
      shownRef.current = false;
      onExited?.();
    }
  }, [mounted, onExited]);

  // Join the stack of open dialogs for as long as this one is open (its own effect, keyed on
  // `open` only, so a new onClose identity never reorders the stack).
  const tokenRef = useRef<object>({});
  useEffect(() => {
    if (!open) return;
    const token = tokenRef.current;
    OPEN_DIALOGS.push(token);
    return () => {
      const i = OPEN_DIALOGS.lastIndexOf(token);
      if (i >= 0) OPEN_DIALOGS.splice(i, 1);
    };
  }, [open]);

  // While open and topmost: Escape closes (when allowed) and Tab stays inside the panel.
  // aria-modal tells assistive tech the page behind is hidden, so keyboard focus must not walk
  // into it either. A dialog under another one (a confirm opened from a dialog) ignores both.
  useEffect(() => {
    if (!open) return;
    const token = tokenRef.current;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (OPEN_DIALOGS[OPEN_DIALOGS.length - 1] !== token) return;
      if (e.key === "Escape" && canClose) {
        e.stopPropagation();
        onClose?.();
        return;
      }
      if (e.key === "Tab" && panelRef.current) trapTab(e, panelRef.current);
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

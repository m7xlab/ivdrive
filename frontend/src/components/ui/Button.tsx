"use client";

import { forwardRef, type ButtonHTMLAttributes, type KeyboardEvent, type PointerEvent } from "react";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/cn";

export type ButtonVariant = "primary" | "accent" | "secondary" | "outline" | "ghost" | "danger" | "danger-soft";
export type ButtonTone = "neutral" | "green" | "cyan" | "danger";
export type ButtonSize = "sm" | "md" | "icon";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-iv-green/15 text-iv-green hover:bg-iv-green/25",
  accent: "bg-iv-cyan/20 text-iv-cyan font-semibold hover:bg-iv-cyan/30",
  secondary: "border border-iv-border text-iv-muted hover:bg-iv-surface hover:text-iv-text",
  outline: "border border-iv-border text-iv-muted",
  ghost: "text-iv-muted hover:bg-iv-surface hover:text-iv-text",
  danger: "bg-iv-danger text-white font-semibold hover:bg-iv-danger/90",
  "danger-soft": "bg-iv-danger/15 text-iv-danger font-semibold hover:bg-iv-danger/25",
};

/** Hover tint for the `outline` variant (the header actions: Refresh, Advanced, Delete). */
const OUTLINE_TONE: Record<ButtonTone, string> = {
  neutral: "hover:text-iv-text hover:border-iv-text/30 hover:bg-iv-surface",
  green: "hover:text-iv-green hover:border-iv-green/40 hover:bg-iv-green/10",
  cyan: "hover:text-iv-cyan hover:border-iv-cyan/40 hover:bg-iv-cyan/10",
  danger: "hover:text-iv-danger hover:border-iv-danger/40 hover:bg-iv-danger/10",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "px-3 py-2 text-sm",
  md: "px-4 py-2.5 text-sm",
  icon: "h-9 w-9 p-0",
};

/**
 * Class list for anything that should look and press like a Button — use it on a next/link
 * `<Link>` so links and buttons share one feedback system. `iv-press` (globals.css) gives the
 * pointer-down scale and the transitions; the focus ring is keyboard-only (`:focus-visible`).
 */
export function buttonClasses({
  variant = "secondary",
  tone = "neutral",
  size = "md",
  className,
}: { variant?: ButtonVariant; tone?: ButtonTone; size?: ButtonSize; className?: string } = {}): string {
  return cn(
    "iv-press iv-focus-ring relative inline-flex items-center justify-center gap-2 rounded-lg font-medium select-none whitespace-nowrap",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
    VARIANT[variant],
    variant === "outline" && OUTLINE_TONE[tone],
    SIZE[size],
    className,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  tone?: ButtonTone;
  size?: ButtonSize;
  /** Busy: shows a spinner in place of the label, keeps the button's width, blocks clicks. */
  loading?: boolean;
}

function release(el: HTMLElement) {
  delete el.dataset.pressed;
}

/**
 * The app's button. Feedback starts on pointer-down, not on click: `data-pressed` is set the
 * moment the pointer (or Space/Enter) goes down and cleared when it lifts, leaves or is
 * cancelled, so the press scale shows even on touch browsers that delay `:active`.
 * While `loading` the label stays in the layout (invisible) under a centred spinner, so the
 * width never jumps, and the button is disabled and `aria-busy`.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    tone = "neutral",
    size = "md",
    loading = false,
    disabled,
    className,
    children,
    type = "button",
    onPointerDown,
    onPointerUp,
    onPointerLeave,
    onPointerCancel,
    onKeyDown,
    onKeyUp,
    onBlur,
    ...rest
  },
  ref,
) {
  const inactive = disabled || loading;
  return (
    <button
      ref={ref}
      type={type}
      disabled={inactive}
      aria-busy={loading || undefined}
      data-loading={loading ? "true" : undefined}
      className={buttonClasses({ variant, tone, size, className })}
      onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
        if (!inactive && e.button === 0) e.currentTarget.dataset.pressed = "true";
        onPointerDown?.(e);
      }}
      onPointerUp={(e) => {
        release(e.currentTarget);
        onPointerUp?.(e);
      }}
      onPointerLeave={(e) => {
        release(e.currentTarget);
        onPointerLeave?.(e);
      }}
      onPointerCancel={(e) => {
        release(e.currentTarget);
        onPointerCancel?.(e);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
        if (!inactive && (e.key === " " || e.key === "Enter")) e.currentTarget.dataset.pressed = "true";
        onKeyDown?.(e);
      }}
      onKeyUp={(e) => {
        release(e.currentTarget);
        onKeyUp?.(e);
      }}
      onBlur={(e) => {
        release(e.currentTarget);
        onBlur?.(e);
      }}
      {...rest}
    >
      {loading ? (
        <>
          {/* Keeps the width; visibility:hidden also drops it from the accessibility tree… */}
          <span className="invisible inline-flex items-center gap-2" data-testid="button-label">
            {children}
          </span>
          <span className="absolute inset-0 flex items-center justify-center" data-testid="button-spinner">
            {/* …so the name is repeated for screen readers, with aria-busy on the button. */}
            <span className="sr-only">{children}</span>
            <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          </span>
        </>
      ) : (
        children
      )}
    </button>
  );
});

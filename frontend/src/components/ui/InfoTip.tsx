"use client";

import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Info } from "lucide-react";

import { cn } from "@/lib/cn";

/**
 * The ⓘ "how is this calculated" button. A real button, so it opens with a tap, a click, Enter or
 * Space; the explanation shows in a small popover that Escape or a tap outside closes. A `title`
 * attribute would show on mouse hover only, never on touch or keyboard.
 */
export function InfoTip({ label, text, className }: { label?: string; text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label ? `How ${label} is calculated` : "How this is calculated"}
          className={cn(
            "inline-flex h-6 w-6 items-center justify-center rounded-full text-iv-muted hover:text-iv-text",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-iv-cyan/60",
            "transition-colors motion-reduce:transition-none",
            open && "text-iv-text",
            className,
          )}
          data-testid="info-tip"
        >
          <Info size={14} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="iv-popover z-50 max-w-[18rem] rounded-xl border border-iv-border bg-iv-charcoal px-3 py-2 text-xs leading-snug text-iv-text shadow-xl shadow-black/20"
          data-testid="info-tip-content"
        >
          {text}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

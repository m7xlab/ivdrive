"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, Plus } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import {
  chargesLabel,
  cleanProviderName,
  filterProviders,
  matchingProvider,
  type UserProvider,
} from "@/lib/providerNames";

type Option = { kind: "provider"; provider: UserProvider } | { kind: "add"; name: string };

export interface ProviderComboboxProps {
  /** id of the text field, for the <label htmlFor>. */
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** The user's providers, most used first. */
  providers: UserProvider[];
  placeholder?: string;
  className?: string;
}

/**
 * Charging provider field: type to filter the providers already used (most used first, with their
 * charge counts), pick one with the mouse or the keyboard, or add a new name. A typed name that is
 * a spelling of an existing provider ("provider a" for "ProviderA") shows "Looks like ProviderA".
 *
 * WAI-ARIA combobox with a listbox popup: the text field keeps focus, aria-activedescendant marks
 * the active option. ArrowDown/ArrowUp move (and open), Enter picks, Escape closes the list only.
 */
export function ProviderCombobox({ id, value, onChange, providers, placeholder = "Provider name", className }: ProviderComboboxProps) {
  const listId = useId();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listRef = useRef<HTMLUListElement>(null);

  const typed = cleanProviderName(value);
  const match = matchingProvider(value, providers);
  const options = useMemo<Option[]>(() => {
    const out: Option[] = filterProviders(value, providers).map((provider) => ({ kind: "provider", provider }));
    if (typed && !match) out.push({ kind: "add", name: typed });
    return out;
  }, [value, typed, match, providers]);
  // A spelling of a provider the user has, but not exactly it: the backend would store that one.
  const nearMatch = match && typed && match.name !== typed ? match : null;
  const expanded = open && options.length > 0;
  const optionId = (i: number) => `${listId}-opt-${i}`;

  const close = () => {
    setOpen(false);
    setActive(-1);
  };
  const pick = (opt: Option) => {
    onChange(opt.kind === "provider" ? opt.provider.name : opt.name);
    close();
  };
  const move = (next: number) => {
    setActive(next);
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (options.length === 0) return;
      e.preventDefault();
      if (!expanded) {
        setOpen(true);
        move(e.key === "ArrowDown" ? 0 : options.length - 1);
        return;
      }
      const step = e.key === "ArrowDown" ? 1 : -1;
      move((active + step + options.length) % options.length);
    } else if (e.key === "Enter") {
      if (expanded && active >= 0 && active < options.length) {
        e.preventDefault();          // picks the option; the form is not submitted
        pick(options[active]);
      }
    } else if (e.key === "Escape") {
      if (expanded) {
        e.preventDefault();
        e.stopPropagation();         // closes the list, not the dialog around it
        close();
      }
    } else if (e.key === "Tab") {
      close();
    }
  };

  return (
    <div className={cn("relative", className)}>
      <div className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
          aria-describedby={nearMatch ? hintId : undefined}
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={close}
          onKeyDown={onKeyDown}
          className="w-full rounded-lg bg-iv-surface border border-iv-border py-2.5 pl-4 pr-10 text-iv-text focus:border-iv-cyan focus:ring-1 focus:ring-iv-cyan outline-none transition-all"
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label="Show your providers"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (expanded) close();
            else {
              setOpen(true);
              document.getElementById(id)?.focus();
            }
          }}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-iv-text-muted hover:text-iv-text"
        >
          <ChevronDown className={cn("h-4 w-4 transition-transform", expanded && "rotate-180")} aria-hidden="true" />
        </button>
      </div>
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Your charging providers"
        hidden={!expanded}
        data-state={expanded ? "open" : "closed"}
        className="iv-popover absolute left-0 right-0 z-10 mt-1 max-h-56 overflow-y-auto rounded-lg border border-iv-border bg-iv-charcoal p-1 shadow-xl"
      >
        {options.map((opt, i) => (
          <li
            key={opt.kind === "provider" ? opt.provider.provider_key : "__add__"}
            id={optionId(i)}
            data-index={i}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => e.preventDefault()}   // keep focus in the field
            onMouseEnter={() => setActive(i)}
            onClick={() => pick(opt)}
            className={cn(
              "flex cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2 text-sm",
              i === active ? "bg-iv-cyan/15 text-iv-text" : "text-iv-text",
            )}
          >
            {opt.kind === "provider" ? (
              <>
                <span className="truncate">{opt.provider.name}</span>
                <span className="shrink-0 text-xs tabular-nums text-iv-text-muted">{chargesLabel(opt.provider.sessions_count)}</span>
              </>
            ) : (
              <span className="flex items-center gap-2 text-iv-cyan">
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add &lsquo;{opt.name}&rsquo;
              </span>
            )}
          </li>
        ))}
      </ul>
      <div role="status" aria-live="polite" className="min-h-0">
        {nearMatch && (
          <p id={hintId} className="mt-1 flex flex-wrap items-center gap-2 text-xs text-amber-500">
            {/* No claim about what is stored: an unchanged legacy spelling keeps its own name (review of #291). */}
            <span>Looks like {nearMatch.name} ({chargesLabel(nearMatch.sessions_count)}).</span>
            <Button
              size="sm"
              variant="ghost"
              className="px-2 py-0.5 text-xs text-iv-cyan"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onChange(nearMatch.name)}
            >
              Use {nearMatch.name}
            </Button>
          </p>
        )}
      </div>
    </div>
  );
}

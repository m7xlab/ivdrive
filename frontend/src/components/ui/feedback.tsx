"use client";

/**
 * App-wide feedback primitives styled to the iVDrive design system.
 *
 *   const confirm = useConfirm();
 *   if (await confirm({ title, message, variant: "danger", confirmText: "Delete" })) { ... }
 *
 *   const toast = useToast();
 *   toast.error("Failed to save");   toast.success("Saved");
 *
 * Replaces the native window.confirm()/alert() dialogs. Mount <FeedbackProvider>
 * once near the app root. The confirm dialog and the toasts animate in and out along the same
 * path (ui/Dialog, `.iv-toast` in globals.css); under reduced motion they cross-fade.
 */

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import {
  AlertTriangle, CheckCircle2, Info, XCircle, X,
} from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useMotionPreference } from "@/lib/hooks/use-reduced-motion";
import { exitDurationMs } from "@/lib/motion/preference";

// ─── Confirm ──────────────────────────────────────────────────────────────
type ConfirmVariant = "default" | "danger";
type ConfirmOptions = {
  title: string;
  message?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: ConfirmVariant;
};
type PendingConfirm = ConfirmOptions & { resolve: (ok: boolean) => void };

const ConfirmCtx = createContext<(o: ConfirmOptions) => Promise<boolean>>(
  async () => false,
);
export const useConfirm = () => useContext(ConfirmCtx);

// ─── Toast ──────────────────────────────────────────────────────────────────
type ToastType = "success" | "error" | "info" | "warning";
type ToastItem = { id: number; type: ToastType; message: ReactNode; leaving?: boolean };
type ToastApi = {
  show: (type: ToastType, message: ReactNode) => void;
  success: (m: ReactNode) => void;
  error: (m: ReactNode) => void;
  info: (m: ReactNode) => void;
  warning: (m: ReactNode) => void;
};

const ToastCtx = createContext<ToastApi>({
  show: () => {}, success: () => {}, error: () => {}, info: () => {}, warning: () => {},
});
export const useToast = () => useContext(ToastCtx);

/** Toast exit length; matches `.iv-toast[data-state="closed"]` (--iv-exit-ms). */
const TOAST_EXIT_MS = 160;
const TOAST_LIFETIME_MS = 4500;

// ─── Provider ────────────────────────────────────────────────────────────────
export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  // The last request stays rendered while the dialog plays its exit.
  const [shown, setShown] = useState<PendingConfirm | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const idRef = useRef(0);
  const pref = useMotionPreference();
  const toastExitMs = exitDurationMs(pref, TOAST_EXIT_MS);

  const confirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      const next = { ...opts, resolve };
      setPending(next);
      setShown(next);
    });
  }, []);

  const dropShown = useCallback(() => setShown(null), []);

  const close = useCallback((ok: boolean) => {
    setPending((p) => {
      p?.resolve(ok);
      return null;
    });
  }, []);

  // Every pending timer per toast (lifetime, exit). A toast's timers are cleared when it is
  // removed, and all of them when the provider unmounts, so none fires for a gone toast.
  const timersRef = useRef(new Map<number, Set<ReturnType<typeof setTimeout>>>());
  const schedule = useCallback((id: number, fn: () => void, ms: number) => {
    const timers = timersRef.current;
    const handle = setTimeout(() => {
      timers.get(id)?.delete(handle);
      fn();
    }, ms);
    if (!timers.has(id)) timers.set(id, new Set());
    timers.get(id)!.add(handle);
  }, []);
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const set of timers.values()) for (const h of set) clearTimeout(h);
      timers.clear();
    };
  }, []);

  const remove = useCallback((id: number) => {
    const set = timersRef.current.get(id);
    if (set) for (const h of set) clearTimeout(h);
    timersRef.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  // Dismiss = play the exit, then remove. Without motion it is removed at once. A second dismiss
  // (the lifetime timer after a click) is ignored because the click already cleared that timer.
  const dismiss = useCallback((id: number) => {
    if (toastExitMs <= 0) {
      remove(id);
      return;
    }
    const set = timersRef.current.get(id);
    if (set) for (const h of set) clearTimeout(h);
    timersRef.current.delete(id);
    setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
    schedule(id, () => remove(id), toastExitMs);
  }, [remove, schedule, toastExitMs]);

  const show = useCallback((type: ToastType, message: ReactNode) => {
    const id = ++idRef.current;
    setToasts((t) => [...t, { id, type, message }]);
    schedule(id, () => dismiss(id), TOAST_LIFETIME_MS);
  }, [dismiss, schedule]);

  const toastApi: ToastApi = useMemo(() => ({
    show,
    success: (m) => show("success", m),
    error: (m) => show("error", m),
    info: (m) => show("info", m),
    warning: (m) => show("warning", m),
  }), [show]);

  return (
    <ConfirmCtx.Provider value={confirm}>
      <ToastCtx.Provider value={toastApi}>
        {children}
        {/* `shown` only lives through the exit animation: dropped (with its resolve) once it has left. */}
        <ConfirmDialog open={pending != null} request={shown} onClose={close} onExited={dropShown} />
        <ToastViewport toasts={toasts} onDismiss={dismiss} />
      </ToastCtx.Provider>
    </ConfirmCtx.Provider>
  );
}

// ─── Confirm dialog ──────────────────────────────────────────────────────────
function ConfirmDialog({ open, request, onClose, onExited }: {
  open: boolean; request: PendingConfirm | null; onClose: (ok: boolean) => void; onExited: () => void;
}) {
  const danger = request?.variant === "danger";
  const cancel = useCallback(() => onClose(false), [onClose]);
  return (
    <Dialog open={open && request != null} onClose={cancel} onExited={onExited} labelledBy="iv-confirm-title" zIndex="z-[600]">
      {request && (
        <>
          <div className="flex items-start gap-3 mb-2">
            <span className={`shrink-0 mt-0.5 p-1.5 rounded-lg ${danger ? "bg-red-500/15 text-red-400" : "bg-iv-cyan/15 text-iv-cyan"}`}>
              <AlertTriangle size={18} aria-hidden="true" />
            </span>
            <h2 id="iv-confirm-title" className="text-lg font-semibold text-iv-text leading-snug">{request.title}</h2>
          </div>
          {request.message && (
            <p className="text-sm text-iv-muted leading-relaxed mb-6 pl-[2.6rem]">{request.message}</p>
          )}
          <div className="flex gap-3">
            <Button variant="secondary" className="flex-1 rounded-xl" onClick={cancel}>
              {request.cancelText || "Cancel"}
            </Button>
            <Button
              autoFocus
              variant={danger ? "danger-soft" : "accent"}
              className="flex-1 rounded-xl"
              onClick={() => onClose(true)}
            >
              {request.confirmText || "Confirm"}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

// ─── Toast viewport ──────────────────────────────────────────────────────────
const TOAST_STYLE: Record<ToastType, { icon: ReactNode; accent: string }> = {
  success: { icon: <CheckCircle2 size={18} />, accent: "text-emerald-400" },
  error: { icon: <XCircle size={18} />, accent: "text-red-400" },
  info: { icon: <Info size={18} />, accent: "text-iv-cyan" },
  warning: { icon: <AlertTriangle size={18} />, accent: "text-amber-400" },
};

function ToastViewport({ toasts, onDismiss }: {
  toasts: ToastItem[]; onDismiss: (id: number) => void;
}) {
  return (
    <div
      className="fixed top-4 right-4 z-[700] flex flex-col gap-2 w-full max-w-sm pointer-events-none"
      role="status"
      aria-live="polite"
    >
      {toasts.map((t) => {
        const s = TOAST_STYLE[t.type];
        return (
          <div
            key={t.id}
            data-state={t.leaving ? "closed" : "open"}
            className={`glass iv-toast flex items-start gap-3 rounded-xl px-4 py-3 shadow-lg ${t.leaving ? "pointer-events-none" : "pointer-events-auto"}`}
          >
            <span className={`shrink-0 mt-0.5 ${s.accent}`} aria-hidden="true">{s.icon}</span>
            <div className="flex-1 text-sm text-iv-text leading-snug">{t.message}</div>
            <button type="button"
              onClick={() => onDismiss(t.id)}
              className="iv-press shrink-0 rounded-md text-iv-muted hover:text-iv-text"
              aria-label="Dismiss"
            >
              <X size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

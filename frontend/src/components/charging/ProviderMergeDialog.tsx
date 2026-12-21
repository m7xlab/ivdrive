"use client";

import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { chargesLabel, type UserProvider } from "@/lib/providerNames";

export interface ProviderMergeDialogProps {
  open: boolean;
  providers: UserProvider[];
  onClose: () => void;
  /** Runs the merge; throws to keep the dialog open with an error. */
  onMerge: (source: string, target: string) => Promise<void>;
}

const SELECT =
  "w-full rounded-lg bg-iv-surface border border-iv-border px-4 py-2.5 text-iv-text focus:border-iv-cyan focus:ring-1 focus:ring-iv-cyan outline-none transition-all";

/**
 * Merge one of the user's providers into another: every charge of the first is renamed to the
 * second (all its spellings, on all the user's vehicles). Two steps: pick, then confirm.
 */
export function ProviderMergeDialog({ open, providers, onClose, onMerge }: ProviderMergeDialogProps) {
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setSource("");
    setTarget("");
    setConfirming(false);
    setBusy(false);
    setError(null);
  };
  const from = providers.find((p) => p.provider_key === source) ?? null;
  const into = providers.find((p) => p.provider_key === target) ?? null;
  const ready = from != null && into != null && from.provider_key !== into.provider_key;

  const run = async () => {
    if (!from || !into) return;
    setBusy(true);
    setError(null);
    try {
      await onMerge(from.name, into.name);
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not merge the providers. Please try again.");
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} onExited={reset} dismissible={!busy} labelledBy="provider-merge-title" zIndex="z-[600]" className="max-w-md space-y-4">
      <h3 id="provider-merge-title" className="text-lg font-semibold text-iv-text">Merge providers</h3>
      {!confirming ? (
        <>
          <p className="text-sm text-iv-text-muted">
            Moves every charge of one provider to another, for example a typo into the right name. Only your own charges change.
          </p>
          <div>
            <label htmlFor="provider-merge-source" className="mb-1 block text-sm font-medium text-iv-text-muted">Merge</label>
            <select id="provider-merge-source" value={source} onChange={(e) => setSource(e.target.value)} className={SELECT}>
              <option value="">Choose a provider</option>
              {providers.map((p) => (
                <option key={p.provider_key} value={p.provider_key}>{p.name} ({chargesLabel(p.sessions_count)})</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="provider-merge-target" className="mb-1 block text-sm font-medium text-iv-text-muted">Into</label>
            <select id="provider-merge-target" value={target} onChange={(e) => setTarget(e.target.value)} className={SELECT}>
              <option value="">Choose a provider</option>
              {providers.filter((p) => p.provider_key !== source).map((p) => (
                <option key={p.provider_key} value={p.provider_key}>{p.name} ({chargesLabel(p.sessions_count)})</option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button variant="accent" disabled={!ready} onClick={() => setConfirming(true)}>Continue</Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-iv-text">
            Rename {chargesLabel(from?.sessions_count ?? 0)} from <strong>{from?.name}</strong> to <strong>{into?.name}</strong>?
            This cannot be undone.
          </p>
          {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
          <div className="flex justify-end gap-3">
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Back</Button>
            <Button variant="danger" loading={busy} onClick={run}>Merge</Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

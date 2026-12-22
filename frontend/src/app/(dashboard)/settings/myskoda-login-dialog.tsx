"use client";

import { useCallback, useState } from "react";
import { KeyRound } from "lucide-react";

import { PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";

export interface MyskodaCredentials {
  username: string;
  password: string;
  spin: string;
}

const FIELD =
  "w-full rounded-lg bg-iv-surface border border-iv-border px-3 py-2 text-sm text-iv-text placeholder:text-iv-muted/60 focus:outline-none focus:border-iv-cyan/50 transition-colors";

/**
 * The fields live here, not in the settings page: the form is remounted (empty) as soon as the
 * dialog has finished closing, so the MyŠkoda e-mail, password and S-PIN never outlive the
 * dialog — whether it was closed by Cancel, Escape, the backdrop or a successful re-login.
 */
function MyskodaLoginForm({
  loading,
  error,
  onCancel,
  onSubmit,
}: {
  loading: boolean;
  error?: string | null;
  onCancel: () => void;
  onSubmit: (c: MyskodaCredentials) => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [spin, setSpin] = useState("");
  return (
    <>
      <h2 id="reauth-title" className="text-lg font-semibold text-iv-text mb-2 flex items-center gap-2">
        <KeyRound size={18} className="text-iv-cyan" aria-hidden="true" /> MyŠkoda login
      </h2>
      <p className="text-xs text-iv-muted mb-4">
        Change the email and password used for this car anytime — not only when login fails.
      </p>
      <div className="space-y-3 mb-6">
        <input
          type="text"
          aria-label="MyŠkoda email"
          placeholder="Email (optional)"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          disabled={loading}
          className={FIELD}
        />
        <PasswordInput
          aria-label="MyŠkoda password"
          placeholder="Password (optional)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={loading}
          autoComplete="new-password"
          wrapperClassName="w-full"
          className={FIELD}
        />
        <PasswordInput
          aria-label="S-PIN"
          placeholder="S-PIN (optional)"
          value={spin}
          onChange={(e) => setSpin(e.target.value)}
          disabled={loading}
          autoComplete="off"
          wrapperClassName="w-full"
          className={FIELD}
        />
      </div>
      {error ? (
        <p role="alert" className="mb-4 rounded-lg border border-iv-danger/40 bg-iv-danger/10 px-3 py-2 text-xs text-iv-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-3">
        <Button variant="secondary" className="flex-1 rounded-xl" onClick={onCancel} disabled={loading}>
          Cancel
        </Button>
        <Button variant="accent" className="flex-1 rounded-xl" onClick={() => onSubmit({ username, password, spin })} loading={loading}>
          Re-login
        </Button>
      </div>
    </>
  );
}

/** "MyŠkoda login" (re-authenticate a car), opened from Settings › Vehicles. */
export function MyskodaLoginDialog({
  open,
  loading,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  loading: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (c: MyskodaCredentials) => void;
}) {
  const [formKey, setFormKey] = useState(0);
  const dropForm = useCallback(() => setFormKey((k) => k + 1), []);
  return (
    <Dialog open={open} onClose={onClose} onExited={dropForm} dismissible={!loading} labelledBy="reauth-title">
      <MyskodaLoginForm key={formKey} loading={loading} error={error} onCancel={onClose} onSubmit={onSubmit} />
    </Dialog>
  );
}

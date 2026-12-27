"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mail, Send, Loader2, AlertTriangle } from "lucide-react";

import { api } from "@/lib/api";
import type {
  AnnouncementTemplateInfo,
  AnnouncementAudienceItem,
  UserAnnouncementSendResult,
} from "@/lib/api/admin";

const MAX_STRIKES = 3;

/**
 * Admin "User emails" panel (#admin-user-emails): pick a template, the matching audience loads,
 * tick recipients, edit the body, preview, and send. Rule templates (not "custom") advance a
 * per-recipient strike on send and flag the recipient for one-click removal at 3 — never deletes.
 */
export function UserEmailsPanel() {
  const [templates, setTemplates] = useState<AnnouncementTemplateInfo[]>([]);
  const [templateKey, setTemplateKey] = useState<string>("");
  const [audience, setAudience] = useState<AnnouncementAudienceItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [body, setBody] = useState("");
  const [loadingAudience, setLoadingAudience] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<UserAnnouncementSendResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const template = useMemo(() => templates.find((t) => t.key === templateKey), [templates, templateKey]);

  useEffect(() => {
    api.adminListAnnouncementTemplates()
      .then((t) => {
        setTemplates(t);
        if (t.length && !templateKey) setTemplateKey(t[0].key);
      })
      .catch(() => setError("Could not load templates."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Monotonic request id: a slower earlier fetch (e.g. 'custom' = all users) must never overwrite
  // the audience of a template the admin has since switched to — otherwise "Select all" could strike
  // users who don't match the selected rule.
  const reqRef = useRef(0);

  const loadAudience = useCallback((key: string, defaultBody: string) => {
    const req = ++reqRef.current;
    setLoadingAudience(true);
    setSelected(new Set());
    setResult(null);
    setError(null);
    setBody(defaultBody);
    api.adminAnnouncementAudience(key)
      .then((a) => { if (req === reqRef.current) setAudience(a); })
      .catch(() => { if (req === reqRef.current) { setAudience([]); setError("Could not load recipients."); } })
      .finally(() => { if (req === reqRef.current) setLoadingAudience(false); });
  }, []);

  useEffect(() => {
    if (template) loadAudience(template.key, template.default_body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template?.key]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const allSelected = audience.length > 0 && selected.size === audience.length;
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(audience.map((a) => a.id)));

  const send = async () => {
    if (!template || selected.size === 0) return;
    if (template.key === "custom" && !body.trim()) { setError("Enter a message for the custom template."); return; }
    setSending(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.adminSendUserAnnouncements({
        template: template.key,
        recipient_ids: Array.from(selected),
        body_text: body,
      });
      setResult(res);
      setSelected(new Set());
      // Refresh strike/flag state WITHOUT resetting the result banner or the admin's typed body
      // (loadAudience would setResult(null)/setBody(default) in the same batch and hide the result).
      // Guarded by the same request id so a template switch mid-send can't apply a stale refresh.
      const req = ++reqRef.current;
      api.adminAnnouncementAudience(template.key)
        .then((a) => { if (req === reqRef.current) setAudience(a); })
        .catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send.");
    } finally {
      setSending(false);
    }
  };

  const field = "w-full rounded-lg bg-iv-surface/60 border border-iv-border/60 px-3 py-2 text-sm text-iv-text";

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <Mail size={18} className="text-iv-cyan" />
        <h2 className="text-sm font-semibold text-iv-text">User emails</h2>
      </div>
      <p className="text-xs text-iv-muted">
        Send a branded email to specific users. The three rule templates count a strike per send and
        flag a recipient for one-click removal after {MAX_STRIKES} — they are never auto-deleted.
      </p>

      {/* Template picker */}
      <div className="flex flex-wrap gap-2">
        {templates.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTemplateKey(t.key)}
            // Locked during a send: switching mid-send would race the in-flight audience refresh.
            disabled={sending}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border disabled:opacity-50 ${
              t.key === templateKey
                ? "border-iv-cyan/50 bg-iv-cyan/10 text-iv-cyan"
                : "border-iv-border/60 text-iv-muted hover:text-iv-text"
            }`}
          >
            {t.heading}
            {t.counts_strike ? <span className="ml-1.5 text-[9px] text-amber-500">strike</span> : null}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="flex items-center gap-1.5 text-xs text-iv-danger">
          <AlertTriangle size={12} /> {error}
        </p>
      )}

      {template && (
        <div className="grid gap-5 lg:grid-cols-2">
          {/* Recipients */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-iv-muted uppercase tracking-wide">
                Recipients {audience.length > 0 && `(${selected.size}/${audience.length})`}
              </span>
              {audience.length > 0 && (
                <button type="button" onClick={toggleAll} className="text-[11px] text-iv-cyan hover:underline">
                  {allSelected ? "Clear all" : "Select all"}
                </button>
              )}
            </div>
            <div className="max-h-72 overflow-y-auto rounded-lg border border-iv-border/60 divide-y divide-iv-border/40">
              {loadingAudience ? (
                <p className="p-3 text-xs text-iv-muted flex items-center gap-2"><Loader2 size={12} className="animate-spin" /> Loading…</p>
              ) : audience.length === 0 ? (
                <p className="p-3 text-xs text-iv-muted">No matching recipients.</p>
              ) : (
                audience.map((a) => (
                  <label key={a.id} className="flex items-center gap-2 p-2.5 text-xs cursor-pointer hover:bg-iv-surface/40">
                    <input type="checkbox" checked={selected.has(a.id)} onChange={() => toggle(a.id)} className="accent-iv-cyan" />
                    <span className="flex-1 min-w-0 truncate text-iv-text">{a.display_name || a.email}</span>
                    {template.counts_strike && (
                      <span className={`px-1.5 py-0.5 rounded text-[9px] ${a.strikes >= MAX_STRIKES ? "bg-iv-danger/15 text-iv-danger" : "bg-amber-500/10 text-amber-500"}`}>
                        {a.strikes}/{MAX_STRIKES}
                      </span>
                    )}
                    {a.flagged && <span className="px-1.5 py-0.5 rounded text-[9px] bg-iv-danger/15 text-iv-danger">flagged</span>}
                  </label>
                ))
              )}
            </div>
          </div>

          {/* Compose + preview */}
          <div className="space-y-3">
            <label className="block text-[11px] text-iv-muted">
              Message {template.key === "custom" ? "(required)" : "(edit or keep the default)"}
              <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} className={`${field} mt-1 resize-y`} />
            </label>
            <div className="rounded-lg border border-iv-border/60 bg-[#141419] p-4">
              <p className="text-[9px] uppercase tracking-widest text-iv-muted mb-1">Preview</p>
              <p className="text-sm font-semibold text-iv-cyan mb-1">{template.heading}</p>
              <div className="text-xs text-iv-muted whitespace-pre-wrap leading-relaxed">
                {(body.trim() || template.default_body) || "(empty)"}
              </div>
              {template.cta_label && (
                <span className="inline-block mt-3 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-gradient-to-r from-iv-green to-iv-cyan text-black">
                  {template.cta_label} →
                </span>
              )}
              {template.counts_strike && (
                <p className="mt-3 text-[10px] text-iv-muted">This is reminder N of {MAX_STRIKES}. After {MAX_STRIKES}, an administrator may remove an inactive account.</p>
              )}
            </div>
            <button
              type="button"
              onClick={send}
              disabled={sending || selected.size === 0}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold bg-iv-cyan/20 text-iv-cyan hover:bg-iv-cyan/30 disabled:opacity-50"
            >
              {sending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
              Send to {selected.size} recipient{selected.size === 1 ? "" : "s"}
            </button>
            {result && (
              <p className="text-xs text-iv-muted" data-testid="send-result">
                Sent <span className="text-iv-green">{result.sent}</span>
                {result.failed > 0 && <>, failed <span className="text-iv-danger">{result.failed}</span></>}.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

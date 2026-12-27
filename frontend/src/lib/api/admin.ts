import { apiFetch, clearApiCache } from "./core";

// User-announcement (templated strike email) types (#admin-user-emails).
export interface AnnouncementTemplateInfo {
  key: "credentials" | "no_vehicle" | "finalize_login" | "custom";
  subject: string;
  heading: string;
  default_body: string;
  cta_label: string | null;
  counts_strike: boolean;
}
export interface AnnouncementAudienceItem {
  id: string;
  email: string;
  display_name: string | null;
  kind: "user" | "invite";
  strikes: number;
  flagged: boolean;
}
export interface UserAnnouncementSendItem {
  recipient_id: string;
  sent: boolean;
  strikes: number;
  flagged: boolean;
  error: string | null;
}
export interface UserAnnouncementSendResult {
  sent: number;
  failed: number;
  results: UserAnnouncementSendItem[];
}

export const adminApi = {
  async adminListInvites() {
    const res = await apiFetch("/api/v1/admin/invites");
    return res.json();
  },

  async adminApproveInvite(email: string) {
    const res = await apiFetch("/api/v1/admin/invites/approve", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  async adminRejectInvite(email: string) {
    const res = await apiFetch("/api/v1/admin/invites/reject", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  async adminRefreshUserVehicles(userId: string) {
    const res = await apiFetch(`/api/v1/admin/users/${userId}/refresh-vehicles`, { method: "POST" });
    return res.json();
  },

  async adminHardRefreshAllVehicles(): Promise<{
    status: string;
    queued: number;
    skipped?: number;
    message: string;
  }> {
    const res = await apiFetch("/api/v1/admin/vehicles/refresh-all", { method: "POST" });
    return res.json();
  },

  async adminListUsers() {
    const res = await apiFetch("/api/v1/admin/users");
    return res.json();
  },

  async adminPromoteUser(email: string) {
    const res = await apiFetch("/api/v1/admin/users/promote", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  async adminDemoteUser(email: string) {
    const res = await apiFetch("/api/v1/admin/users/demote", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  async adminDeleteUser(id: string) {
    await apiFetch(`/api/v1/admin/users/${id}`, { method: "DELETE" });
  },

  async adminDeleteInvite(id: string) {
    await apiFetch(`/api/v1/admin/invites/${id}`, { method: "DELETE" });
  },

  async adminResendInvite(email: string) {
    const res = await apiFetch("/api/v1/admin/invites/resend", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  async adminCleanupInvites(): Promise<{ deleted: number }> {
    const res = await apiFetch("/api/v1/admin/invites/cleanup", { method: "POST" });
    return res.json();
  },

  async adminCreateAnnouncement(data: {
    title: string;
    message: string;
    type: "info" | "success" | "warning" | "critical";
    expires_at?: string | null;
  }) {
    const res = await apiFetch("/api/v1/admin/announcements", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return res.json();
  },

  async adminListAnnouncements() {
    const res = await apiFetch("/api/v1/admin/announcements");
    return res.json();
  },

  async adminGetStatistics() {
    const res = await apiFetch("/api/v1/admin/statistics");
    return res.json();
  },

  async adminDeleteAnnouncement(id: string) {
    await apiFetch(`/api/v1/admin/announcements/${id}`, { method: "DELETE" });
  },

  // ── User announcements (templated strike emails) ─────────────────────────────
  async adminListAnnouncementTemplates(): Promise<AnnouncementTemplateInfo[]> {
    const res = await apiFetch("/api/v1/admin/announcement-templates");
    return res.json();
  },
  async adminAnnouncementAudience(template: string): Promise<AnnouncementAudienceItem[]> {
    const res = await apiFetch(`/api/v1/admin/announcement-audience?template=${encodeURIComponent(template)}`);
    return res.json();
  },
  async adminSendUserAnnouncements(payload: {
    template: string;
    recipient_ids: string[];
    body_text: string;
  }): Promise<UserAnnouncementSendResult> {
    const res = await apiFetch("/api/v1/admin/user-announcements", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return res.json();
  },

  // ── AI Assistant premium feature ─────────────────────────────────────────
  async adminListAIProviders(): Promise<{
    providers: { name: string; kind: string; base_url: string | null; default_model: string; has_key: boolean }[];
    fallback: string;
  }> {
    const res = await apiFetch("/api/v1/admin/ai/providers");
    return res.json();
  },
  async adminListAITiers() {
    const res = await apiFetch("/api/v1/admin/ai/tier-configs");
    return res.json();
  },
  async adminUpdateAITier(tier: string, updates: {
    max_questions_per_day?: number;
    max_questions_per_month?: number;
    model_provider?: string;
    model_name?: string;
    daily_cost_limit_usd?: number;
    description?: string;
  }) {
    const res = await apiFetch(`/api/v1/admin/ai/tier-configs/${tier}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    });
    return res.json();
  },
  async adminListAIUsers(filters: { tier?: string; enabled?: boolean } = {}) {
    const qs = new URLSearchParams();
    if (filters.tier) qs.set("tier", filters.tier);
    if (filters.enabled !== undefined) qs.set("enabled", String(filters.enabled));
    const res = await apiFetch(`/api/v1/admin/ai/users${qs.toString() ? `?${qs}` : ""}`);
    return res.json();
  },
  async adminUpdateUserAI(userId: string, updates: {
    ai_enabled?: boolean;
    ai_tier?: "free" | "pro" | "team";
    max_questions_per_day?: number | null;
    max_questions_per_month?: number | null;
    model_provider?: string | null;
    model_name?: string | null;
    note?: string | null;
  }) {
    const res = await apiFetch(`/api/v1/admin/ai/users/${userId}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    });
    return res.json();
  },
  async adminGetAIUsageSummary() {
    const res = await apiFetch("/api/v1/admin/ai/usage/summary");
    return res.json();
  },
  async adminGetAIUsage(filters: {
    user_id?: string; user_email?: string; blocked_only?: boolean;
    from_date?: string; to_date?: string; limit?: number;
  } = {}) {
    const qs = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== "") qs.set(k, String(v)); });
    const res = await apiFetch(`/api/v1/admin/ai/usage${qs.toString() ? `?${qs}` : ""}`);
    return res.json();
  },

  // ── RAG embeddings: status + manual backfill ─────────────────────────────
  async adminGetAIEmbeddingStatus() {
    const res = await apiFetch("/api/v1/admin/ai/embeddings/status");
    return res.json();
  },
  async adminBackfillAIEmbeddings(mode: "missing" | "all" = "missing") {
    const res = await apiFetch("/api/v1/admin/ai/embeddings/backfill", {
      method: "POST",
      body: JSON.stringify({ mode }),
    });
    return res.json();
  },

  // ── Battery Passport (#222) ───────────────────────────────────────────────
  async adminListBatteryTiers() {
    const res = await apiFetch("/api/v1/admin/battery/tier-configs");
    return res.json();
  },
  async adminUpdateBatteryTier(tier: string, updates: {
    pdf_enabled?: boolean;
    alerts_enabled?: boolean;
    resale_calc_enabled?: boolean;
    estimate_frequency?: "daily" | "weekly" | "monthly";
    min_confidence_required?: "low" | "medium" | "high";
    monthly_price_eur?: number;
    description?: string;
  }) {
    const res = await apiFetch(`/api/v1/admin/battery/tier-configs/${tier}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    });
    return res.json();
  },
  async adminListBatteryUsers() {
    const res = await apiFetch("/api/v1/admin/battery/users");
    return res.json();
  },
  /** A field sent as null clears that field (back to the tier default); a field left out keeps its value. */
  async adminUpdateBatteryUserOverride(userId: string, updates: {
    tier_override?: "free" | "plus" | "pro" | null;
    pdf_enabled_override?: boolean | null;
    alerts_enabled_override?: boolean | null;
    note?: string | null;
  }) {
    const res = await apiFetch(`/api/v1/admin/battery/users/${userId}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    });
    return res.json();
  },
  async adminClearBatteryUserOverride(userId: string) {
    const res = await apiFetch(`/api/v1/admin/battery/users/${userId}/override`, { method: "DELETE" });
    return res.json();
  },
  async adminGetBatteryEligibility(vehicleId: string) {
    const res = await apiFetch(`/api/v1/admin/battery/vehicles/${vehicleId}/eligibility`);
    return res.json();
  },
  async adminListBatteryReports(filters: { user_id?: string; include_tests?: boolean; limit?: number } = {}) {
    const qs = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== "") qs.set(k, String(v)); });
    const res = await apiFetch(`/api/v1/admin/battery/reports${qs.toString() ? `?${qs}` : ""}`);
    return res.json();
  },
  async adminSendBatteryTestReport(vehicleId: string) {
    const res = await apiFetch(`/api/v1/admin/battery/vehicles/${vehicleId}/test-report`, { method: "POST" });
    // The mutation path names a vehicle, so apiFetch only drops that vehicle's cache; the admin lists must refetch too.
    clearApiCache();
    return res.json();
  },
  async adminGetBatteryUsageSummary() {
    const res = await apiFetch("/api/v1/admin/battery/usage/summary");
    return res.json();
  },
};

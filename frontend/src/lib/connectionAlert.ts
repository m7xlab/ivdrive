/**
 * The connection-health banner on Settings → Vehicles. For a car that needs the user (auth_failed /
 * token_error) the specific reason the backend stored wins over the last cycle's error text: after a
 * refused sign-in (#246) last_error_text could still say the password was wrong while the reason said
 * it was not.
 */
export interface ConnectionHealth {
  collection_enabled: boolean;
  connector_status?: string | null;
  needs_user_reauth_reason?: string | null;
  last_error_text?: string | null;
  consecutive_failures?: number | null;
  last_success_at?: string | null;
}

export interface ConnectionAlertInfo {
  level: "auth" | "degraded";
  title: string;
  detail: string;
}

export function vehicleConnectionAlert(v: ConnectionHealth, formatDate: (iso: string) => string = (s) => new Date(s).toLocaleString()): ConnectionAlertInfo | null {
  if (!v.collection_enabled) return null;   // sync intentionally paused
  if (v.connector_status === "token_error" || v.connector_status === "auth_failed") {
    return {
      level: "auth",
      title: "Reconnect required",
      detail: v.needs_user_reauth_reason
        || v.last_error_text
        || "Your Škoda login has expired or was rejected. Please reconnect your account to resume data collection.",
    };
  }
  if ((v.consecutive_failures ?? 0) >= 3) {
    const since = v.last_success_at ? formatDate(v.last_success_at) : "a while ago";
    return {
      level: "degraded",
      title: "Can't reach your vehicle",
      detail: `${v.last_error_text || "We're having trouble reaching the Škoda service."} Last successful sync: ${since}. This often resolves on its own; if it keeps happening, try reconnecting.`,
    };
  }
  return null;
}

"use client";



import { useEffect, useState, useCallback, type ReactNode } from "react";

import {

  User,

  KeyRound,

  MapPin,

  PlugZap,

  Trash2,

  Plus,

  LogOut,

  Loader2,

  CheckCircle2,

  XCircle,

  Shield,

  Car,




  Download,

  Upload,

  Database,

  Sliders,


  Monitor,

  RefreshCcw,

  Eye,

  EyeOff,
  AlertTriangle,
  BatteryCharging,
} from "lucide-react";

import Image from "next/image";

import { useAuth } from "@/lib/auth-context";

import { api } from "@/lib/api";

import { ThemeSection } from "./theme-section";
import { AbrpSection } from "./abrp-section";
import { VehicleListRow } from "./vehicle-list-row";
import { PasswordInput } from "@/components/password-input";

import { ECB_CURRENCIES } from "@/lib/currency";

import { useLocale } from "@/lib/locale";

import { cToF, distanceLabel, fToC, kmhToMph, mphToKmh, parseUnitSystem, usesFahrenheit, usesMiles, type UnitSystem } from "@/lib/units";



interface SettingsVehicle {

  id: string;

  display_name: string | null;

  manufacturer: string | null;

  model: string | null;

  model_year: number | null;

  collection_enabled: boolean;

  incognito_mode: boolean;

  active_interval_seconds: number;

  parked_interval_seconds: number;

  wltp_range_km: number | null;

  country_code: string | null;

  connector_status: string | null;

  last_fetch_at: string | null;
  last_success_at: string | null;
  consecutive_failures: number;
  last_error_text: string | null;
  created_at: string;

  // Efficiency calibration

  charger_power_kw: number | null;

  ice_l_per_100km: number | null;

  uphill_kwh_per_100km_per_100m: number | null;

  downhill_kwh_per_100km_per_100m: number | null;

  speed_city_threshold_kmh: number | null;

  speed_highway_threshold_kmh: number | null;

  temp_cold_max_celsius: number | null;

  temp_optimal_min_celsius: number | null;

  temp_optimal_max_celsius: number | null;

}


/** Mirrors backend app/constants/calibration.py — used if GET /vehicles/calibration-defaults fails. */
const CALIBRATION_FALLBACK_DEFAULTS: Record<string, number> = {
  charger_power_kw: 22.0,
  ice_l_per_100km: 8.0,
  uphill_kwh_per_100km_per_100m: 0.20,
  downhill_kwh_per_100km_per_100m: 0.15,
  speed_city_threshold_kmh: 50.0,
  speed_highway_threshold_kmh: 90.0,
  temp_cold_max_celsius: 5.0,
  temp_optimal_min_celsius: 15.0,
  temp_optimal_max_celsius: 25.0,
};

interface Geofence {

  id: string;

  name: string;

  latitude: number;

  longitude: number;

  radius_meters: number;

  address: string | null;

  is_charging_place?: boolean;

  tariff_eur_per_kwh?: number | null;

  charging_loss_pct?: number | null;

  created_at: string;

}

interface ChargingPlan {
  id: string;
  name: string;
  plan_type: "subscription" | "home" | "public";
  periodicity: string | null;
  subscription_start_date: string | null;
  monthly_fee_eur: number | null;
  kwh_allotment: number | null;
  overage_price_per_kwh_eur: number | null;
  price_per_kwh_eur: number | null;
  geofence_id: string | null;
  notes: string | null;
}

function Toast({ status, message, onDismiss }: { status: "success" | "error"; message: string; onDismiss: () => void }) {

  useEffect(() => { const t = setTimeout(onDismiss, 4000); return () => clearTimeout(t); }, [onDismiss]);

  return (

    <div className={`flex items-center gap-2 rounded-lg px-4 py-3 text-sm ${status === "success" ? "bg-iv-green/10 text-iv-green" : "bg-iv-danger/10 text-iv-danger"}`}>

      {status === "success" ? <CheckCircle2 size={16} /> : <XCircle size={16} />}

      <span className="flex-1">{message}</span>

      <button type="button" onClick={onDismiss} className="opacity-60 hover:opacity-100">×</button>

    </div>

  );

}



function SectionCard({ icon: Icon, title, children }: { icon: React.ElementType; title: string; children: React.ReactNode }) {

  return (

    <div className="glass rounded-xl overflow-hidden">

      <div className="flex items-center gap-3 border-b border-iv-border px-5 py-4">

        <Icon size={18} className="text-iv-green flex-shrink-0" />

        <h2 className="text-base font-semibold text-iv-text">{title}</h2>

      </div>

      <div className="p-5">{children}</div>

    </div>

  );

}

type SettingsCategory = "account" | "vehicle" | "security" | "energy" | "integrations" | "data";

/** Render children only when this settings category is active. */

function ToggleSwitch({
  checked,
  onChange,
  accent = "green",
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  accent?: "green" | "cyan";
}) {
  return (
    <label className="relative inline-flex cursor-pointer shrink-0">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only peer"
      />
      <div
        className={`h-5 w-9 rounded-full peer-focus:outline-none peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-white after:bg-white after:transition-all peer-checked:after:border-white ${
          accent === "cyan" ? "bg-iv-border peer-checked:bg-iv-cyan" : "bg-iv-border peer-checked:bg-iv-green"
        }`}
      />
    </label>
  );
}

function Cat({ active, id, children }: { active: SettingsCategory; id: SettingsCategory; children: ReactNode }) {
  return active === id ? <>{children}</> : null;
}

const SETTINGS_CATEGORIES: Array<{
  id: SettingsCategory;
  label: string;
  icon: React.ElementType;
  hint: string;
}> = [
  { id: "account", label: "Account", icon: User, hint: "Profile, preferences, theme" },
  { id: "vehicle", label: "Vehicles", icon: Car, hint: "Cars, login & sync" },
  { id: "security", label: "Security", icon: Shield, hint: "Password & 2FA" },
  { id: "energy", label: "Energy", icon: BatteryCharging, hint: "Geofences & charging plans" },
  { id: "integrations", label: "Integrations", icon: PlugZap, hint: "ABRP & external services" },
  { id: "data", label: "Data & Privacy", icon: Database, hint: "Export, logout, danger zone" },
];

function SettingsCategoryNav({
  active,
  onChange,
}: {
  active: SettingsCategory;
  onChange: (id: SettingsCategory) => void;
}) {
  return (
    <nav aria-label="Settings sections" className="w-full lg:w-56 lg:sticky lg:top-6 shrink-0">
      <ul className="flex lg:flex-col gap-1.5 overflow-x-auto lg:overflow-visible pb-1 lg:pb-0 -mx-1 px-1">
        {SETTINGS_CATEGORIES.map((c) => {
          const Icon = c.icon;
          const isActive = active === c.id;
          return (
            <li key={c.id} className="shrink-0 lg:shrink">
              <button
                type="button"
                onClick={() => onChange(c.id)}
                aria-current={isActive ? "page" : undefined}
                className={[
                  "w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors",
                  isActive
                    ? "bg-iv-green/15 text-iv-green border border-iv-green/25"
                    : "text-iv-muted hover:text-iv-text hover:bg-iv-surface border border-transparent",
                ].join(" ")}
              >
                <Icon size={16} className="flex-shrink-0" />
                <span className="flex-1">
                  <span className="block">{c.label}</span>
                  <span className="hidden lg:block text-[11px] font-normal opacity-70 mt-0.5">
                    {c.hint}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}



const inputClasses = "w-full rounded-lg bg-iv-surface border border-iv-border px-4 py-2.5 text-sm text-iv-text placeholder:text-iv-muted/60 focus:outline-none focus:border-iv-green/50 transition-colors";

const btnPrimaryClasses = "rounded-lg bg-iv-green/15 px-5 py-2.5 text-sm font-medium text-iv-green transition-colors hover:bg-iv-green/25 disabled:opacity-50 disabled:cursor-not-allowed";



/** Derives a user-facing connection-health alert from the vehicle's connector health fields. */
function vehicleConnectionAlert(v: SettingsVehicle): { level: "auth" | "degraded"; title: string; detail: string } | null {
  // Sync intentionally paused — no reconnect/degraded prompts apply.
  if (!v.collection_enabled) return null;
  if (v.connector_status === "token_error" || v.connector_status === "auth_failed") {
    return {
      level: "auth",
      title: "Reconnect required",
      detail: v.last_error_text
        || "Your Škoda login has expired or was rejected. Please reconnect your account to resume data collection.",
    };
  }
  // Persistent inability to reach the vehicle (transient Škoda outage / network).
  if (v.collection_enabled && (v.consecutive_failures ?? 0) >= 3) {
    const since = v.last_success_at ? new Date(v.last_success_at).toLocaleString() : "a while ago";
    return {
      level: "degraded",
      title: "Can't reach your vehicle",
      detail: `${v.last_error_text || "We're having trouble reaching the Škoda service."} Last successful sync: ${since}. This often resolves on its own; if it keeps happening, try reconnecting.`,
    };
  }
  return null;
}

function ConnectionAlert({ v, onReconnect }: { v: SettingsVehicle; onReconnect: () => void }) {
  const alert = vehicleConnectionAlert(v);
  if (!alert) return null;
  const isAuth = alert.level === "auth";
  const box = isAuth
    ? "border-iv-danger/30 bg-iv-danger/10 text-iv-danger"
    : "border-iv-warning/30 bg-iv-warning/10 text-iv-warning";
  const btn = isAuth
    ? "border-iv-danger/40 hover:bg-iv-danger/15"
    : "border-iv-warning/40 hover:bg-iv-warning/15";
  return (
    <div className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 ${box}`}>
      <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-xs font-semibold">{alert.title}</p>
        <p className="mt-0.5 text-xs opacity-90 break-words">{alert.detail}</p>
      </div>
      <button
        onClick={onReconnect}
        className={`flex-shrink-0 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${btn}`}
      >
        <RefreshCcw size={13} />
        Reconnect
      </button>
    </div>
  );
}

export default function SettingsPage() {

  const { user, logout, refreshUser } = useAuth();

  const { currency, unitSystem, fxRate, fxAsOf, fromEur, toEur, formatMoneyFromEur, displayToKm } = useLocale();

  const [toast, setToast] = useState<{ status: "success" | "error"; message: string } | null>(null);
  const [category, setCategory] = useState<SettingsCategory>("account");



  const [displayName, setDisplayName] = useState("");

  const [defaultCurrency, setDefaultCurrency] = useState("EUR");

  const [unitSystemDraft, setUnitSystemDraft] = useState<UnitSystem>("metric");

  const [currencies, setCurrencies] = useState<Array<{ code: string; name: string; as_of?: string }>>([]);

  const [profileSaving, setProfileSaving] = useState(false);



  const [oldPassword, setOldPassword] = useState("");

  const [newPassword, setNewPassword] = useState("");

  const [confirmPassword, setConfirmPassword] = useState("");

  const [passwordSaving, setPasswordSaving] = useState(false);

  const [showPasswords, setShowPasswords] = useState(false);



  const [vehicles, setVehicles] = useState<SettingsVehicle[]>([]);
  const [expandedVehicle, setExpandedVehicle] = useState<string | null>(null);

  const [vehiclesLoading, setVehiclesLoading] = useState(true);

  const [, setVehicleDeleting] = useState<string | null>(null);

  const [deleteModalId, setDeleteModalId] = useState<string | null>(null);

  const [reauthModalId, setReauthModalId] = useState<string | null>(null);

  const [reauthUsername, setReauthUsername] = useState("");

  const [reauthPassword, setReauthPassword] = useState("");

  const [reauthSpin, setReauthSpin] = useState("");

  const [reauthLoading, setReauthLoading] = useState(false);

  const [editingInterval, setEditingInterval] = useState<string | null>(null);

  const [editForms, setEditForms] = useState<Record<string, {

    activeInterval: number;

    parkedInterval: number;

    collectionEnabled: boolean;

    incognitoMode: boolean;

    wltpRange: string;

    countryCode: string;

  }>>({});



  const [geofences, setGeofences] = useState<Geofence[]>([]);

  const [geofencesLoading, setGeofencesLoading] = useState(true);

  const [showAddForm, setShowAddForm] = useState(false);

  const [gfName, setGfName] = useState("");

  const [gfLat, setGfLat] = useState("");

  const [gfLon, setGfLon] = useState("");

  const [gfRadius, setGfRadius] = useState("100");

  const [gfAddress, setGfAddress] = useState("");

  // Charging place (#188): tariff and loss price the charges matched to this geofence.
  const [gfIsChargingPlace, setGfIsChargingPlace] = useState(false);
  const [gfTariff, setGfTariff] = useState("");
  const [gfLoss, setGfLoss] = useState("");
  const [gfEditingId, setGfEditingId] = useState<string | null>(null);

  const [gfSaving, setGfSaving] = useState(false);

  const [gfDeleting, setGfDeleting] = useState<string | null>(null);

  const emptyPlanForm = {
    name: "",
    plan_type: "subscription" as ChargingPlan["plan_type"],
    periodicity: "monthly",
    subscription_start_date: "",
    monthly_fee_eur: "",
    kwh_allotment: "",
    overage_price_per_kwh_eur: "",
    price_per_kwh_eur: "",
    geofence_id: "",
    notes: "",
  };
  const [chargingPlans, setChargingPlans] = useState<ChargingPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [showPlanForm, setShowPlanForm] = useState(false);
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [planForm, setPlanForm] = useState(emptyPlanForm);
  const [planSaving, setPlanSaving] = useState(false);
  const [planDeleting, setPlanDeleting] = useState<string | null>(null);

  const [showDeleteAccountModal, setShowDeleteAccountModal] = useState(false);

  const [deleteAccountConfirmText, setDeleteAccountConfirmText] = useState("");

  const [accountDeleting, setAccountDeleting] = useState(false);



    const [exporting, setExporting] = useState(false);

  const [exportJobs, setExportJobs] = useState<
    Array<{ job_id: string; status: string; created_at: string; [key: string]: unknown }>
  >([]);

  const [exportEnabled, setExportEnabled] = useState(false);

  const [downloadPasswords, setDownloadPasswords] = useState<Record<string, string>>({});



  const [is2FASettingLoading, setIs2FASettingLoading] = useState(false);

  const [show2FASetup, setShow2FASetup] = useState(false);

  const [twoFactorData, setTwoFactorData] = useState<{ secret: string; provisioning_uri: string; qr_code_base64: string; recovery_codes: string[] } | null>(null);

  const [twoFactorCode, setTwoFactorCode] = useState("");

  const [twoFactorPassword, setTwoFactorPassword] = useState("");

  const [show2FADisable, setShow2FADisable] = useState(false);

  const [showRecoveryCodes, setShowRecoveryCodes] = useState(false);



  const [showCommands, setShowCommands] = useState(false);

  const [calibrationExpanded, setCalibrationExpanded] = useState<string | null>(null);
  const [calibrationDefaults, setCalibrationDefaults] = useState<Record<string, number> | null>(null);



  useEffect(() => {
    if (user) {
      setDisplayName(user.display_name || "");
      setDefaultCurrency(user.default_currency || "EUR");
      setUnitSystemDraft(parseUnitSystem(user.unit_system));
    }
  }, [user]);



  // The commands toggle is an account setting (users.show_commands) so it holds on every device.
  // Before v1.3.14 it lived in this browser's localStorage; carry a "true" over once, then drop the key.
  useEffect(() => {
    if (!user) return;
    const legacy = localStorage.getItem("ivdrive_show_commands");
    if (legacy === "true" && !user.show_commands) {
      api.updateMe({ show_commands: true })
        .then(() => { setShowCommands(true); refreshUser(); })
        .catch(() => setShowCommands(false))
        .finally(() => localStorage.removeItem("ivdrive_show_commands"));  // one attempt only; the toggle is a click away
      return;
    }
    if (legacy !== null) localStorage.removeItem("ivdrive_show_commands");
    setShowCommands(Boolean(user.show_commands));
  }, [user, refreshUser]);



  const toggleCommands = async () => {
    const newValue = !showCommands;
    setShowCommands(newValue);
    try {
      await api.updateMe({ show_commands: newValue });
      refreshUser();
      showToast("success", `Vehicle commands ${newValue ? "enabled" : "disabled"} for your account`);
    } catch (e) {
      setShowCommands(!newValue);
      showToast("error", e instanceof Error ? e.message : "Could not save the setting");
    }
  };



  const loadVehicles = useCallback(async () => {

    try { const data = await api.getVehicles(); setVehicles(data); }

    finally { setVehiclesLoading(false); }

  }, []);



  const loadGeofences = useCallback(async () => {

    try { const data = await api.getGeofences(); setGeofences(data); }

    finally { setGeofencesLoading(false); }

  }, []);

  const loadChargingPlans = useCallback(async () => {
    try { const data = await api.getChargingPlans(); setChargingPlans(data); }
    finally { setPlansLoading(false); }
  }, []);



    const loadExportJobs = useCallback(async () => {

    try {

      const config = await api.getExportConfig();

      setExportEnabled(config.export_enabled);

      if (config.export_enabled) {

        const data = await api.getExportStatus();

        setExportJobs(data);

      }

    } catch {}

  }, []);



  useEffect(() => {
    api.getCurrencies().then(setCurrencies).catch(() => setCurrencies([]));
  }, []);

  useEffect(() => {
    api.getCalibrationDefaults().then(setCalibrationDefaults).catch(() => setCalibrationDefaults(null));
  }, []);

  useEffect(() => {
    loadVehicles();
    loadGeofences();
    loadChargingPlans();
    loadExportJobs();
  }, [loadVehicles, loadGeofences, loadChargingPlans, loadExportJobs]);

  useEffect(() => {
    const hasPending = exportJobs.some(j => j.status === "PENDING" || j.status === "PROCESSING");

    if (hasPending) {

      const timer = setInterval(loadExportJobs, 3000);

      return () => clearInterval(timer);

    }

  }, [exportJobs, loadExportJobs]);

  const effectiveCalibDefaults = calibrationDefaults ?? CALIBRATION_FALLBACK_DEFAULTS;

  const SPEED_CALIB_KEYS = new Set(["speed_city_threshold_kmh", "speed_highway_threshold_kmh"]);
  const TEMP_CALIB_KEYS = new Set(["temp_cold_max_celsius", "temp_optimal_min_celsius", "temp_optimal_max_celsius"]);
  const siToCalibDisplay = (key: string, si: number) => {
    if (!usesMiles(unitSystem)) return si;
    if (SPEED_CALIB_KEYS.has(key)) return Math.round(kmhToMph(si));
    if (TEMP_CALIB_KEYS.has(key)) return usesFahrenheit(unitSystem) ? Math.round(cToF(si)) : si;
    return si;
  };
  const calibDisplayToSi = (key: string, display: number) => {
    if (!usesMiles(unitSystem)) return display;
    if (SPEED_CALIB_KEYS.has(key)) return mphToKmh(display);
    if (TEMP_CALIB_KEYS.has(key)) return usesFahrenheit(unitSystem) ? fToC(display) : display;
    return display;
  };

  const showToast = (status: "success" | "error", message: string) => setToast({ status, message });



  const handleDeleteVehicle = async (id: string) => {

    setVehicleDeleting(id);

    setDeleteModalId(null);

    try { await api.deleteVehicle(id); await loadVehicles(); showToast("success", "Vehicle removed"); }

    catch (err) { showToast("error", err instanceof Error ? err.message : "Failed to delete vehicle"); }

    finally { setVehicleDeleting(null); }

  };



  const handleReauthVehicle = async (id: string) => {

    setReauthLoading(true);

    try {

      await api.reauthenticateVehicle(id, {

        skoda_username: reauthUsername.trim() || undefined,

        skoda_password: reauthPassword || undefined,

        skoda_spin: reauthSpin.trim() || undefined,

      });

      showToast("success", "Re-authenticated successfully");

      setReauthModalId(null);

      await loadVehicles();

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Re-auth failed");

    } finally {

      setReauthLoading(false);

    }

  };



  const handleSaveInterval = async (id: string) => {

    try {

      const form = editForms[id];

      if (!form) return;

      const parsedWltp = form.wltpRange !== "" ? parseFloat(form.wltpRange) : null;

      await api.updateVehicle(id, {

        active_interval_seconds: form.activeInterval,

        parked_interval_seconds: form.parkedInterval,

        collection_enabled: form.collectionEnabled,

        incognito_mode: form.incognitoMode,

        wltp_range_km: parsedWltp && !isNaN(parsedWltp) ? displayToKm(parsedWltp) : null,

        country_code: form.countryCode.trim() ? form.countryCode.trim().toUpperCase() : null,

      });

      await loadVehicles();

      setEditingInterval(null);

      showToast("success", "Vehicle settings updated");

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Failed to update vehicle settings");

    }

  };



  const handleProfileSave = async () => {

    setProfileSaving(true);

    try { await api.updateMe({ display_name: displayName, default_currency: defaultCurrency, unit_system: unitSystemDraft }); await refreshUser(); showToast("success", "Profile updated"); }

    catch (err) { showToast("error", err instanceof Error ? err.message : "Failed to update profile"); }

    finally { setProfileSaving(false); }

  };



  const handlePasswordChange = async () => {

    if (newPassword !== confirmPassword) { showToast("error", "Passwords do not match"); return; }

    if (newPassword.length < 8) { showToast("error", "Password must be at least 8 characters"); return; }

    setPasswordSaving(true);

    try {

      await api.changePassword(oldPassword, newPassword);

      setOldPassword(""); setNewPassword(""); setConfirmPassword("");

      showToast("success", "Password changed successfully");

    } catch (err) { showToast("error", err instanceof Error ? err.message : "Failed to change password"); }

    finally { setPasswordSaving(false); }

  };



  const resetGeofenceForm = () => {
    setGfName(""); setGfLat(""); setGfLon(""); setGfRadius("100"); setGfAddress("");
    setGfIsChargingPlace(false); setGfTariff(""); setGfLoss(""); setGfEditingId(null); setShowAddForm(false);
  };

  const handleEditGeofence = (gf: Geofence) => {
    setGfEditingId(gf.id); setGfName(gf.name); setGfLat(String(gf.latitude)); setGfLon(String(gf.longitude));
    setGfRadius(String(gf.radius_meters)); setGfAddress(gf.address || "");
    setGfIsChargingPlace(!!gf.is_charging_place);
    setGfTariff(gf.tariff_eur_per_kwh != null ? String(gf.tariff_eur_per_kwh) : "");
    setGfLoss(gf.charging_loss_pct != null ? String(gf.charging_loss_pct) : "");
    setShowAddForm(true);
  };

  const handleAddGeofence = async () => {

    if (!gfName || !gfLat || !gfLon || !gfRadius) { showToast("error", "Name, latitude, longitude, and radius are required"); return; }

    const tariff = gfIsChargingPlace && gfTariff !== "" ? parseFloat(gfTariff) : null;
    const loss = gfIsChargingPlace && gfLoss !== "" ? parseFloat(gfLoss) : null;
    if (tariff != null && (!Number.isFinite(tariff) || tariff < 0)) { showToast("error", "Tariff must be a non-negative number"); return; }
    if (loss != null && (!Number.isFinite(loss) || loss < 0 || loss > 100)) { showToast("error", "Charging loss must be between 0 and 100 %"); return; }

    setGfSaving(true);

    try {

      const body = {
        name: gfName, latitude: parseFloat(gfLat), longitude: parseFloat(gfLon), radius_meters: parseInt(gfRadius, 10),
        address: gfAddress || undefined, is_charging_place: gfIsChargingPlace, tariff_eur_per_kwh: tariff, charging_loss_pct: loss,
      };
      if (gfEditingId) await api.updateGeofence(gfEditingId, { ...body, address: gfAddress || null });
      else await api.createGeofence(body);

      const wasEditing = !!gfEditingId;
      resetGeofenceForm();

      await loadGeofences(); showToast("success", wasEditing ? "Geofence updated" : "Geofence created");

    } catch (err) { showToast("error", err instanceof Error ? err.message : "Failed to save geofence"); }

    finally { setGfSaving(false); }

  };



  const handleSetup2FA = async () => {

    setIs2FASettingLoading(true);

    try {

      const data = await api.setup2FA();

      setTwoFactorData(data);

      setShow2FASetup(true);

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Failed to load 2FA setup");

    } finally {

      setIs2FASettingLoading(false);

    }

  };



  const handleEnable2FA = async () => {

    if (!twoFactorCode || !twoFactorData) return;

    setIs2FASettingLoading(true);

    try {

      await api.enable2FA({

        code: twoFactorCode,

        secret: twoFactorData.secret,

        recovery_codes: twoFactorData.recovery_codes

      });

      showToast("success", "2FA enabled successfully");

      setShow2FASetup(false);

      setTwoFactorCode("");

      setShowRecoveryCodes(true); // Show recovery codes after success

      await refreshUser();

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Invalid code");

    } finally {

      setIs2FASettingLoading(false);

    }

  };



  const handleDisable2FA = async () => {

    if (!twoFactorPassword) return;

    setIs2FASettingLoading(true);

    try {

      await api.disable2FA(twoFactorPassword);

      showToast("success", "2FA disabled successfully");

      setShow2FADisable(false);

      setTwoFactorPassword("");

      await refreshUser();

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Invalid password");

    } finally {

      setIs2FASettingLoading(false);

    }

  };



  const handleDeleteGeofence = async (id: string) => {

    setGfDeleting(id);

    try { await api.deleteGeofence(id); await loadGeofences(); showToast("success", "Geofence deleted"); }

    catch (err) { showToast("error", err instanceof Error ? err.message : "Failed to delete geofence"); }

    finally { setGfDeleting(null); }

  };

  const resetPlanForm = () => {
    setPlanForm(emptyPlanForm);
    setEditingPlanId(null);
    setShowPlanForm(false);
  };

  const openPlanCreate = () => {
    setPlanForm(emptyPlanForm);
    setEditingPlanId(null);
    setShowPlanForm(true);
  };

  const openPlanEdit = (plan: ChargingPlan) => {
    setEditingPlanId(plan.id);
    setPlanForm({
      name: plan.name,
      plan_type: plan.plan_type,
      periodicity: plan.periodicity || "monthly",
      subscription_start_date: plan.subscription_start_date || "",
      monthly_fee_eur: plan.monthly_fee_eur != null ? String(fromEur(plan.monthly_fee_eur) ?? "") : "",
      kwh_allotment: plan.kwh_allotment != null ? String(plan.kwh_allotment) : "",
      overage_price_per_kwh_eur: plan.overage_price_per_kwh_eur != null ? String(fromEur(plan.overage_price_per_kwh_eur, 4) ?? "") : "",
      price_per_kwh_eur: plan.price_per_kwh_eur != null ? String(fromEur(plan.price_per_kwh_eur, 4) ?? "") : "",
      geofence_id: plan.geofence_id || "",
      notes: plan.notes || "",
    });
    setShowPlanForm(true);
  };

  const parseOptionalNumber = (value: string) => {
    if (!value.trim()) return null;
    const n = Number.parseFloat(value);
    return Number.isNaN(n) ? null : n;
  };

  const handleSavePlan = async () => {
    if (!planForm.name.trim()) { showToast("error", "Plan name is required"); return; }
    setPlanSaving(true);
    const payload: Record<string, unknown> = {
      name: planForm.name.trim(),
      plan_type: planForm.plan_type,
      periodicity: planForm.plan_type === "subscription" ? planForm.periodicity : null,
      subscription_start_date: planForm.subscription_start_date || null,
      monthly_fee_eur: toEur(parseOptionalNumber(planForm.monthly_fee_eur), 2),
      kwh_allotment: parseOptionalNumber(planForm.kwh_allotment),
      overage_price_per_kwh_eur: toEur(parseOptionalNumber(planForm.overage_price_per_kwh_eur), 4),
      price_per_kwh_eur: toEur(parseOptionalNumber(planForm.price_per_kwh_eur), 4),
      geofence_id: planForm.geofence_id || null,
      notes: planForm.notes || null,
    };
    try {
      if (editingPlanId) await api.updateChargingPlan(editingPlanId, payload);
      else await api.createChargingPlan(payload);
      resetPlanForm();
      await loadChargingPlans();
      showToast("success", editingPlanId ? "Charging plan updated" : "Charging plan created");
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to save charging plan");
    } finally {
      setPlanSaving(false);
    }
  };

  const handleDeletePlan = async (id: string) => {
    setPlanDeleting(id);
    try {
      await api.deleteChargingPlan(id);
      await loadChargingPlans();
      showToast("success", "Charging plan deleted");
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to delete charging plan");
    } finally {
      setPlanDeleting(null);
    }
  };



  const handleDeleteAccount = async () => {

    if (deleteAccountConfirmText !== "DELETE" && deleteAccountConfirmText !== user?.email) return;

    setAccountDeleting(true);

    try {

      await api.deleteAccount();

      // A full page load on purpose: it drops every cached client-side state of the deleted account.
      window.location.assign("/"); // eslint-disable-line @next/next/no-location-assign-relative-destination

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Failed to delete account");

      setAccountDeleting(false);

    }

  };



    const handleExport = async () => {

    setExporting(true);

    try {

      await api.exportUserData();

      showToast("success", "Export initiated! It will appear below when ready.");

      await loadExportJobs();

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Failed to generate export");

    } finally {

      setExporting(false);

    }

  };



  const handleDownload = async (jobId: string) => {

    try {

      const linkData = await api.getExportDownloadLink(jobId);

      setDownloadPasswords(prev => ({ ...prev, [jobId]: linkData.password }));

      

      const a = document.createElement("a");

      a.href = linkData.url;

      a.target = "_blank";

      document.body.appendChild(a);

      a.click();

      document.body.removeChild(a);

    } catch (err) {

      showToast("error", err instanceof Error ? err.message : "Failed to get download link");

    }

  };



  const intervalLabel = (s: number) => {

    if (s < 60) return `${s}s`;

    const m = Math.floor(s / 60);

    return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;

  };



  return (

    <div className="mx-auto max-w-6xl space-y-6">

      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-bold text-iv-text">Settings</h1>
      </div>

      {toast && <Toast status={toast.status} message={toast.message} onDismiss={() => setToast(null)} />}

      <div className="flex flex-col lg:flex-row items-start gap-6">
        <SettingsCategoryNav active={category} onChange={setCategory} />

        <div className="flex-1 min-w-0 w-full space-y-6">

      {/* Preferences */}

      <Cat active={category} id="account">
      <SectionCard icon={Sliders} title="Preferences">

         <div className="flex items-center justify-between">

            <div>

               <p className="text-sm font-medium text-iv-text">Vehicle Commands (Beta)</p>

               <p className="text-xs text-iv-muted mt-0.5">Enable remote control features (Lock, Unlock, Climate, etc.)</p>

            </div>

            <label aria-label="Vehicle Commands toggle" className="relative inline-flex items-center cursor-pointer">

              <input type="checkbox" checked={showCommands} onChange={toggleCommands} className="sr-only peer" />

              <div className="w-11 h-6 bg-iv-border peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-iv-green transition-colors"></div>

            </label>

         </div>

      </SectionCard>
      </Cat>

      {/* Vehicles */}

      <Cat active={category} id="vehicle">
      <SectionCard icon={Car} title="Vehicles">

        <div className="space-y-2">

          {vehiclesLoading ? (

            <div className="flex items-center justify-center py-8"><Loader2 size={20} className="animate-spin text-iv-muted" /></div>

          ) : vehicles.length === 0 ? (

            <div className="text-center py-8">

              <Car size={28} className="mx-auto mb-2 text-iv-muted" />

              <p className="text-sm text-iv-muted">No vehicles added yet</p>

            </div>

          ) : (

            vehicles.map((v) => (
              <VehicleListRow
                key={v.id}
                v={v}
                expanded={expandedVehicle === v.id}
                onToggle={() =>
                  setExpandedVehicle((cur) => (cur === v.id ? null : v.id))
                }
                onSaved={loadVehicles}
                onToast={showToast}
                onDelete={() => setDeleteModalId(v.id)}
                onOpenCalibrate={() =>
                  setCalibrationExpanded((cur) => (cur === v.id ? null : v.id))
                }
                alert={
                  <ConnectionAlert
                    v={v}
                    onReconnect={() => {
                      setReauthUsername("");
                      setReauthPassword("");
                      setReauthSpin("");
                      setReauthModalId(v.id);
                    }}
                  />
                }
                syncForm={
                  editingInterval === v.id ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <p className="text-sm text-iv-text">Sync enabled</p>
                          <p className="text-[11px] text-iv-muted">Collect telemetry in the background</p>
                        </div>
                        <ToggleSwitch
                          checked={editForms[v.id]?.collectionEnabled ?? true}
                          onChange={(checked) =>
                            setEditForms((prev) => ({
                              ...prev,
                              [v.id]: { ...prev[v.id], collectionEnabled: checked },
                            }))
                          }
                        />
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <p className="text-sm text-iv-text">Incognito</p>
                          <p className="text-[11px] text-iv-muted">No GPS; keep battery & charging stats</p>
                        </div>
                        <ToggleSwitch
                          checked={editForms[v.id]?.incognitoMode ?? false}
                          onChange={(checked) =>
                            setEditForms((prev) => ({
                              ...prev,
                              [v.id]: { ...prev[v.id], incognitoMode: checked },
                            }))
                          }
                          accent="cyan"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-iv-muted w-28">Active poll</span>
                        <input
                          type="range"
                          min={60}
                          max={1800}
                          step={60}
                          value={editForms[v.id]?.activeInterval ?? 300}
                          onChange={(e) =>
                            setEditForms((prev) => ({
                              ...prev,
                              [v.id]: { ...prev[v.id], activeInterval: Number(e.target.value) },
                            }))
                          }
                          className="flex-1 accent-iv-green min-w-0"
                        />
                        <span className="text-xs text-iv-cyan font-mono w-14 text-right">
                          {intervalLabel(editForms[v.id]?.activeInterval ?? 300)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-iv-muted w-28">Parked poll</span>
                        <input
                          type="range"
                          min={300}
                          max={7200}
                          step={300}
                          value={editForms[v.id]?.parkedInterval ?? 1800}
                          onChange={(e) =>
                            setEditForms((prev) => ({
                              ...prev,
                              [v.id]: { ...prev[v.id], parkedInterval: Number(e.target.value) },
                            }))
                          }
                          className="flex-1 accent-iv-cyan min-w-0"
                        />
                        <span className="text-xs text-iv-cyan font-mono w-14 text-right">
                          {intervalLabel(editForms[v.id]?.parkedInterval ?? 1800)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-iv-muted w-28">WLTP ({distanceLabel(unitSystem)})</span>
                        <input
                          type="number"
                          min={1}
                          max={2000}
                          value={editForms[v.id]?.wltpRange ?? ""}
                          onChange={(e) =>
                            setEditForms((prev) => ({
                              ...prev,
                              [v.id]: { ...prev[v.id], wltpRange: e.target.value },
                            }))
                          }
                          placeholder="e.g. 510"
                          className="flex-1 min-w-0 rounded-lg border border-iv-border bg-iv-surface px-2 py-1.5 text-xs text-iv-text"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-iv-muted w-28">Region</span>
                        <input
                          type="text"
                          maxLength={2}
                          value={editForms[v.id]?.countryCode ?? ""}
                          onChange={(e) =>
                            setEditForms((prev) => ({
                              ...prev,
                              [v.id]: { ...prev[v.id], countryCode: e.target.value.toUpperCase() },
                            }))
                          }
                          placeholder="LT"
                          className="w-20 rounded-lg border border-iv-border bg-iv-surface px-2 py-1.5 text-xs uppercase"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleSaveInterval(v.id)}
                          className="rounded-lg bg-iv-green px-3 py-1.5 text-xs font-semibold text-iv-bg"
                        >
                          Save sync
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingInterval(null)}
                          className="rounded-lg border border-iv-border px-3 py-1.5 text-xs text-iv-muted"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <p className="text-xs text-iv-muted">
                        Active {intervalLabel(v.active_interval_seconds)} · Parked{" "}
                        {intervalLabel(v.parked_interval_seconds)}
                        {v.wltp_range_km != null ? ` · WLTP ${Math.round(v.wltp_range_km)} km` : ""}
                        {v.country_code ? ` · ${v.country_code}` : ""}
                        {v.collection_enabled ? "" : " · Sync paused"}
                        {v.incognito_mode ? " · Incognito" : ""}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingInterval(v.id);
                          setEditForms((prev) => ({
                            ...prev,
                            [v.id]: {
                              activeInterval: v.active_interval_seconds,
                              parkedInterval: v.parked_interval_seconds,
                              collectionEnabled: v.collection_enabled ?? true,
                              incognitoMode: v.incognito_mode ?? false,
                              wltpRange:
                                v.wltp_range_km != null ? String(Math.round(v.wltp_range_km)) : "",
                              countryCode: v.country_code || "",
                            },
                          }));
                        }}
                        className="text-xs text-iv-cyan hover:underline"
                      >
                        Edit sync
                      </button>
                    </div>
                  )
                }
                calibrate={
                  calibrationExpanded === v.id ? (
                    <div className="space-y-3">
                      <p className="text-[11px] text-iv-muted">
                        Efficiency calibration — leave blank to use app defaults.
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {(
                          [
                            { key: "charger_power_kw", label: "Charger kW", step: "1", min: "1", max: "350" },
                            { key: "ice_l_per_100km", label: "ICE L/100km", step: "0.1", min: "1", max: "20" },
                            { key: "uphill_kwh_per_100km_per_100m", label: "Uphill kWh", step: "0.01", min: "0.01", max: "2" },
                            { key: "downhill_kwh_per_100km_per_100m", label: "Downhill kWh", step: "0.01", min: "0.01", max: "2" },
                            { key: "speed_city_threshold_kmh", label: "City speed", step: "5", min: "10", max: "150" },
                            { key: "speed_highway_threshold_kmh", label: "Highway speed", step: "5", min: "50", max: "250" },
                            { key: "temp_cold_max_celsius", label: "Cold °C", step: "1", min: "-20", max: "30" },
                            { key: "temp_optimal_min_celsius", label: "Opt min °C", step: "1", min: "-10", max: "40" },
                            { key: "temp_optimal_max_celsius", label: "Opt max °C", step: "1", min: "-10", max: "50" },
                          ] as const
                        ).map(({ key, label, step, min, max }) => {
                          const f = (editForms[v.id] ?? {}) as unknown as Record<string, string | number | null | undefined>;
                          const displayVal = (fieldKey: string) => {
                            let raw = "";
                            const fromForm = f[fieldKey];
                            if (fromForm !== undefined && fromForm !== null) raw = String(fromForm);
                            else {
                              const fromVehicle = v[fieldKey as keyof SettingsVehicle];
                              if (typeof fromVehicle === "number" && Number.isFinite(fromVehicle))
                                raw = String(fromVehicle);
                              else {
                                const d = effectiveCalibDefaults[fieldKey];
                                raw = d !== undefined ? String(d) : "";
                              }
                            }
                            const n = Number(raw);
                            if (raw !== "" && Number.isFinite(n)) return String(siToCalibDisplay(fieldKey, n));
                            return raw;
                          };
                          return (
                            <label key={key} className="text-[10px] text-iv-muted">
                              {label}
                              <input
                                type="number"
                                step={step}
                                min={String(siToCalibDisplay(key, Number(min)))}
                                max={String(siToCalibDisplay(key, Number(max)))}
                                value={displayVal(key)}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  const n = Number(raw);
                                  const stored =
                                    raw !== "" && Number.isFinite(n) ? String(calibDisplayToSi(key, n)) : raw;
                                  setEditForms((prev) => ({
                                    ...prev,
                                    [v.id]: { ...prev[v.id], [key]: stored },
                                  }));
                                }}
                                className="mt-1 w-full rounded-lg border border-iv-border bg-iv-surface px-2 py-1.5 text-xs text-iv-text"
                              />
                            </label>
                          );
                        })}
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const f = (editForms[v.id] ?? {}) as unknown as Record<string, string | number | null>;
                            const calData: Record<string, number | null> = {};
                            Object.keys(CALIBRATION_FALLBACK_DEFAULTS).forEach((k) => {
                              const raw = f[k];
                              if (raw === undefined) return;
                              if (raw === "" || raw === null) {
                                calData[k] = null;
                                return;
                              }
                              const num = Number(raw);
                              if (!isNaN(num)) calData[k] = num;
                            });
                            await api.updateVehicle(v.id, calData);
                            await loadVehicles();
                            setCalibrationExpanded(null);
                            showToast("success", "Calibration saved");
                          }}
                          className="rounded-lg bg-iv-green px-3 py-1.5 text-xs font-semibold text-iv-bg"
                        >
                          Save calibration
                        </button>
                        <button
                          type="button"
                          onClick={() => setCalibrationExpanded(null)}
                          className="rounded-lg border border-iv-border px-3 py-1.5 text-xs text-iv-muted"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null
                }
              />
            ))

          )}

        </div>

      </SectionCard>
      </Cat>

      {/* Theme Settings */}

      <Cat active={category} id="account">
      <SectionCard icon={Monitor} title="Theme Preferences">

        <ThemeSection />

      </SectionCard>



      {/* Profile */}

      <SectionCard icon={User} title="Profile">

        <div className="space-y-4">

          <div>

            <label htmlFor="profile-email" className="block text-xs font-medium text-iv-muted mb-1.5">Email</label>

            <div id="profile-email" className="rounded-lg bg-iv-surface border border-iv-border px-4 py-2.5 text-sm text-iv-muted">{user?.email}</div>

          </div>

          <div>

            <label htmlFor="profile-display-name" className="block text-xs font-medium text-iv-muted mb-1.5">Display Name</label>

            <input id="profile-display-name" type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Your name" className={inputClasses} />

          </div>

          <div>

            <label htmlFor="profile-currency" className="block text-xs font-medium text-iv-muted mb-1.5">Display currency</label>

            <select id="profile-currency" value={defaultCurrency} onChange={(e) => setDefaultCurrency(e.target.value)} className={inputClasses}>
              {(currencies.length > 0 ? currencies : ECB_CURRENCIES).map((row) => (
                <option key={row.code} value={row.code}>{row.code} — {row.name}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-iv-muted">
              Full European Central Bank list versus the euro, not filtered by region. Costs stay stored in EUR{fxAsOf ? `; rates as of ${fxAsOf}` : ""}. 1 EUR = {fxRate.toLocaleString(undefined, { maximumFractionDigits: 4 })} {defaultCurrency}.
            </p>

          </div>

          <div>

            <label htmlFor="profile-units" className="block text-xs font-medium text-iv-muted mb-1.5">Units</label>

            <select id="profile-units" value={unitSystemDraft} onChange={(e) => setUnitSystemDraft(e.target.value as UnitSystem)} className={inputClasses}>
              <option value="metric">Metric (km, km/h, °C)</option>
              <option value="uk">UK (miles, mph, °C)</option>
              <option value="us">US (miles, mph, °F)</option>
            </select>
            <p className="mt-1 text-xs text-iv-muted">Your display preference, not inferred from country. Vehicle data stays in km and °C. Energy stays kWh.</p>

          </div>

          <div className="flex justify-end">

            <button type="button" onClick={handleProfileSave} disabled={profileSaving} className={btnPrimaryClasses}>

              {profileSaving ? <span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" />Saving...</span> : "Save Profile"}

            </button>

          </div>

        </div>

      </SectionCard>
      </Cat>

      {/* Change Password */}

      <Cat active={category} id="security">
      <SectionCard icon={KeyRound} title="Change Password">

        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); handlePasswordChange(); }}>

          <input type="text" autoComplete="username" value={user?.email || ""} hidden readOnly />

          <div>

            <label htmlFor="pwd-current" className="block text-xs font-medium text-iv-muted mb-1.5">Current Password</label>

            <div className="relative">

              <input id="pwd-current" type={showPasswords ? "text" : "password"} value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} placeholder="Enter current password" className={inputClasses + " pr-10"} autoComplete="current-password" />

              <button type="button" onClick={() => setShowPasswords(!showPasswords)} className="absolute right-3 top-1/2 -translate-y-1/2 text-iv-muted hover:text-iv-text transition-colors">

                {showPasswords ? <EyeOff size={16} /> : <Eye size={16} />}

              </button>

            </div>

          </div>

          <div>

            <label htmlFor="pwd-new" className="block text-xs font-medium text-iv-muted mb-1.5">New Password</label>

            <div className="relative">

              <input id="pwd-new" type={showPasswords ? "text" : "password"} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Enter new password" className={inputClasses + " pr-10"} autoComplete="new-password" />

              <button type="button" onClick={() => setShowPasswords(!showPasswords)} className="absolute right-3 top-1/2 -translate-y-1/2 text-iv-muted hover:text-iv-text transition-colors">

                {showPasswords ? <EyeOff size={16} /> : <Eye size={16} />}

              </button>

            </div>

          </div>

          <div>

            <label htmlFor="pwd-confirm" className="block text-xs font-medium text-iv-muted mb-1.5">Confirm New Password</label>

            <div className="relative">

              <input id="pwd-confirm" type={showPasswords ? "text" : "password"} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Confirm new password" className={inputClasses + " pr-10"} autoComplete="new-password" />

              <button type="button" onClick={() => setShowPasswords(!showPasswords)} className="absolute right-3 top-1/2 -translate-y-1/2 text-iv-muted hover:text-iv-text transition-colors">

                {showPasswords ? <EyeOff size={16} /> : <Eye size={16} />}

              </button>

            </div>

          </div>

          <div className="flex justify-end">

            <button type="submit" disabled={passwordSaving || !oldPassword || !newPassword || !confirmPassword} className={btnPrimaryClasses}>

              {passwordSaving ? <span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" />Changing...</span> : "Change Password"}

            </button>

          </div>

        </form>

      </SectionCard>



      {/* Two-Factor Authentication */}

      <SectionCard icon={Shield} title="Two-Factor Authentication (2FA)">

        <div className="space-y-4">

          <div className="flex items-center justify-between">

            <div>

              <p className="text-sm font-medium text-iv-text">Status: {user?.is_totp_enabled ? "Enabled" : "Disabled"}</p>

              <p className="text-xs text-iv-muted mt-0.5">

                Protect your account with an additional security layer using a mobile authenticator app.

              </p>

            </div>

            {user?.is_totp_enabled ? (

              <button type="button"

                onClick={() => setShow2FADisable(true)}

                className="rounded-lg bg-iv-danger/10 px-4 py-2 text-sm font-medium text-iv-danger transition-colors hover:bg-iv-danger/20"

              >

                Disable 2FA

              </button>

            ) : (

              <button type="button"

                onClick={handleSetup2FA}

                disabled={is2FASettingLoading}

                className={btnPrimaryClasses}

              >

                {is2FASettingLoading ? <Loader2 size={16} className="animate-spin" /> : "Enable 2FA"}

              </button>

            )}

          </div>



          {show2FASetup && twoFactorData && (

            <div className="rounded-lg bg-iv-surface border border-iv-border p-4 space-y-4">

              <div className="flex flex-col items-center gap-4 text-center">

                <p className="text-sm text-iv-text">Scan this QR code with your authenticator app (Google Authenticator, Authy, etc.)</p>

                <div className="bg-white p-2 rounded-lg">

                  <Image src={twoFactorData.qr_code_base64} alt="2FA QR Code" width={192} height={192} />

                </div>

                <div className="w-full">

                  <p className="text-xs text-iv-muted mb-2">Or enter this secret manually:</p>

                  <code className="block bg-black/20 p-2 rounded text-iv-cyan text-sm font-mono break-all">

                    {twoFactorData.secret}

                  </code>

                </div>

              </div>

              

              <div className="p-3 bg-iv-warning/10 border border-iv-warning/30 rounded-lg">

                <p className="text-xs text-iv-warning font-medium">Important: Recovery Codes</p>

                <p className="text-[10px] text-iv-muted mt-1">

                  You will receive 10 recovery codes after successful verification. Save them in a safe place.

                </p>

              </div>



              <div>

                <label htmlFor="2fa-code" className="block text-xs font-medium text-iv-muted mb-1.5">Verification Code</label>

                <input

                  id="2fa-code"

                  type="text"

                  maxLength={6}

                  value={twoFactorCode}

                  onChange={(e) => setTwoFactorCode(e.target.value.replace(/\D/g, ""))}

                  placeholder="Enter 6-digit code"

                  className={inputClasses}

                />

              </div>

              <div className="flex justify-end gap-2">

                <button type="button"

                  onClick={() => {

                    setShow2FASetup(false);

                    setTwoFactorData(null);

                  }}

                  className="rounded-lg px-4 py-2 text-sm text-iv-muted hover:text-iv-text"

                >

                  Cancel

                </button>

                <button type="button"

                  onClick={handleEnable2FA}

                  disabled={is2FASettingLoading || twoFactorCode.length !== 6}

                  className={btnPrimaryClasses}

                >

                  {is2FASettingLoading ? "Enabling..." : "Verify & Enable"}

                </button>

              </div>

            </div>

          )}



          {showRecoveryCodes && twoFactorData && (

            <div className="rounded-lg bg-iv-green/5 border border-iv-green/20 p-4 space-y-4">

              <div className="text-center space-y-2">

                <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-iv-green/20 text-iv-green mb-1">

                  <CheckCircle2 size={20} />

                </div>

                <h3 className="text-sm font-bold text-iv-text">Save your recovery codes!</h3>

                <p className="text-xs text-iv-muted">

                  If you lose your phone, these codes are the ONLY way to access your account.

                </p>

              </div>

              

              <div className="grid grid-cols-2 gap-2 bg-black/20 p-4 rounded-lg font-mono text-xs">

                {twoFactorData.recovery_codes.map((code) => (

                  <div key={code} className="text-iv-cyan">{code}</div>

                ))}

              </div>



              <div className="flex justify-center">

                <button type="button"

                  onClick={() => {

                    setShowRecoveryCodes(false);

                    setTwoFactorData(null);

                  }}

                  className="text-xs font-medium text-iv-green hover:underline"

                >

                  I have saved these codes

                </button>

              </div>

            </div>

          )}



          {show2FADisable && (

            <div className="rounded-lg bg-iv-surface border border-iv-border p-4 space-y-4">

              <p className="text-sm text-iv-text">To disable 2FA, please enter your password to confirm.</p>

              <div>

                <label htmlFor="2fa-disable-pwd" className="block text-xs font-medium text-iv-muted mb-1.5">Current Password</label>

                <PasswordInput
                  id="2fa-disable-pwd"
                  value={twoFactorPassword}
                  onChange={(e) => setTwoFactorPassword(e.target.value)}
                  placeholder="Password"
                  wrapperClassName="w-full"
                  className={inputClasses}
                />

              </div>

              <div className="flex justify-end gap-2">

                <button type="button"

                  onClick={() => setShow2FADisable(false)}

                  className="rounded-lg px-4 py-2 text-sm text-iv-muted hover:text-iv-text"

                >

                  Cancel

                </button>

                <button type="button"

                  onClick={handleDisable2FA}

                  disabled={is2FASettingLoading || !twoFactorPassword}

                  className="rounded-lg bg-iv-danger px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-iv-danger/90"

                >

                  {is2FASettingLoading ? "Disabling..." : "Confirm & Disable"}

                </button>

              </div>

            </div>

          )}

        </div>

      </SectionCard>
      </Cat>

      {/* Geofences */}

      <Cat active={category} id="energy">
      <SectionCard icon={MapPin} title="Geofences">

        <div className="space-y-4">

          {geofencesLoading ? (

            <div className="flex items-center justify-center py-8"><Loader2 size={20} className="animate-spin text-iv-muted" /></div>

          ) : geofences.length === 0 && !showAddForm ? (

            <div className="text-center py-8">

              <MapPin size={28} className="mx-auto mb-2 text-iv-muted" />

              <p className="text-sm text-iv-muted">No geofences configured</p>

            </div>

          ) : (

            <div className="space-y-2">

              {geofences.map((gf) => (

                <div key={gf.id} className="flex items-center gap-3 rounded-lg bg-iv-surface border border-iv-border p-3">

                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-iv-cyan/10">

                    <MapPin size={14} className="text-iv-cyan" />

                  </div>

                  <div className="flex-1 min-w-0">

                    <p className="text-sm font-medium text-iv-text truncate">{gf.name}</p>

                    <p className="text-xs text-iv-muted truncate">

                      {gf.address || `${gf.latitude.toFixed(4)}, ${gf.longitude.toFixed(4)}`} · {gf.radius_meters}m radius

                    </p>

                    {gf.is_charging_place && (
                      <p className="text-xs text-iv-green truncate">
                        Charging place
                        {gf.tariff_eur_per_kwh != null ? ` · ${formatMoneyFromEur(gf.tariff_eur_per_kwh, 4)}/kWh` : " · no tariff"}
                        {gf.charging_loss_pct != null && gf.charging_loss_pct > 0 ? ` · ${gf.charging_loss_pct}% loss` : ""}
                      </p>
                    )}

                  </div>

                  <button type="button" onClick={() => handleEditGeofence(gf)} aria-label={`Edit ${gf.name}`}
                    className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-iv-muted hover:text-iv-cyan hover:bg-iv-cyan/10 transition-colors">
                    <PlugZap size={14} />
                  </button>

                  <button type="button" onClick={() => handleDeleteGeofence(gf.id)} disabled={gfDeleting === gf.id}

                    className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-iv-muted hover:text-iv-danger hover:bg-iv-danger/10 transition-colors disabled:opacity-50">

                    {gfDeleting === gf.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}

                  </button>

                </div>

              ))}

            </div>

          )}



          {showAddForm ? (

            <div className="rounded-lg bg-iv-surface border border-iv-border p-4 space-y-3">

              <div>

                <label htmlFor="gf-name" className="block text-xs font-medium text-iv-muted mb-1">Name</label>

                <input id="gf-name" type="text" value={gfName} onChange={(e) => setGfName(e.target.value)} placeholder="Home, Work, etc." className={inputClasses} />

              </div>

              <div className="grid grid-cols-2 gap-3">

                <div>

                  <label htmlFor="gf-lat" className="block text-xs font-medium text-iv-muted mb-1">Latitude</label>

                  <input id="gf-lat" type="number" step="any" value={gfLat} onChange={(e) => setGfLat(e.target.value)} placeholder="54.6872" className={inputClasses} />

                </div>

                <div>

                  <label htmlFor="gf-lon" className="block text-xs font-medium text-iv-muted mb-1">Longitude</label>

                  <input id="gf-lon" type="number" step="any" value={gfLon} onChange={(e) => setGfLon(e.target.value)} placeholder="25.2797" className={inputClasses} />

                </div>

              </div>

              <div className="grid grid-cols-2 gap-3">

                <div>

                  <label htmlFor="gf-radius" className="block text-xs font-medium text-iv-muted mb-1">Radius (meters)</label>

                  <input id="gf-radius" type="number" value={gfRadius} onChange={(e) => setGfRadius(e.target.value)} placeholder="100" className={inputClasses} />

                </div>

                <div>

                  <label htmlFor="gf-address" className="block text-xs font-medium text-iv-muted mb-1">Address (optional)</label>

                  <input id="gf-address" type="text" value={gfAddress} onChange={(e) => setGfAddress(e.target.value)} placeholder="123 Main St" className={inputClasses} />

                </div>

              </div>

              <label htmlFor="gf-charging-place" className="flex items-center gap-2 text-sm text-iv-text">
                <input id="gf-charging-place" type="checkbox" checked={gfIsChargingPlace} onChange={(e) => setGfIsChargingPlace(e.target.checked)} className="h-4 w-4 rounded border-iv-border accent-iv-green" />
                Charging place
                <span className="text-xs text-iv-muted">charges that end inside this geofence are matched to it</span>
              </label>

              {gfIsChargingPlace && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="gf-tariff" className="block text-xs font-medium text-iv-muted mb-1">Tariff (EUR per billed kWh, optional)</label>
                    <input id="gf-tariff" type="number" step="0.0001" min="0" value={gfTariff} onChange={(e) => setGfTariff(e.target.value)} placeholder="0.2500" className={inputClasses} />
                  </div>
                  <div>
                    <label htmlFor="gf-loss" className="block text-xs font-medium text-iv-muted mb-1">Charging loss (%, optional)</label>
                    <input id="gf-loss" type="number" step="0.1" min="0" max="100" value={gfLoss} onChange={(e) => setGfLoss(e.target.value)} placeholder="10" className={inputClasses} />
                  </div>
                  <p className="col-span-2 text-xs text-iv-muted">
                    Billed kWh = battery kWh × (1 + loss / 100); cost = billed kWh × tariff. A paid amount entered on a charge always wins. Charges at an unknown place get no tariff.
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">

                <button type="button" onClick={resetGeofenceForm} className="rounded-lg px-4 py-2 text-sm text-iv-muted hover:text-iv-text transition-colors">Cancel</button>

                <button type="button" onClick={handleAddGeofence} disabled={gfSaving} className={btnPrimaryClasses}>

                  {gfSaving ? <span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" />Saving...</span> : gfEditingId ? "Save Geofence" : "Create Geofence"}

                </button>

              </div>

            </div>

          ) : (

            <button type="button" onClick={() => setShowAddForm(true)}

              className="flex items-center gap-2 rounded-lg border border-dashed border-iv-border px-4 py-2.5 text-sm text-iv-muted hover:text-iv-green hover:border-iv-green/40 transition-colors w-full justify-center">

              <Plus size={16} />

              Add Geofence

            </button>

          )}

        </div>

      </SectionCard>

      <SectionCard icon={PlugZap} title="Charging Plans">
        <div className="space-y-4">
          <p className="text-sm text-iv-muted">
            Subscriptions with included kWh or a discounted kWh rate, plus home tariff and public chargers. Optional geofence for location auto-fill. Network-wide plans should skip the geofence and be selected on each session.
          </p>
          {plansLoading ? (
            <div className="flex items-center justify-center py-8"><Loader2 size={20} className="animate-spin text-iv-muted" /></div>
          ) : chargingPlans.length === 0 && !showPlanForm ? (
            <div className="text-center py-8">
              <PlugZap size={28} className="mx-auto mb-2 text-iv-muted" />
              <p className="text-sm text-iv-muted">No charging plans configured</p>
            </div>
          ) : (
            <div className="space-y-2">
              {chargingPlans.map((plan) => (
                <div key={plan.id} className="flex items-center gap-3 rounded-lg bg-iv-surface border border-iv-border p-3">
                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-iv-cyan/10">
                    <PlugZap size={14} className="text-iv-cyan" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-iv-text">{plan.name}</p>
                    <p className="text-xs text-iv-muted capitalize">
                      {plan.plan_type}
                      {plan.plan_type === "subscription" && plan.monthly_fee_eur != null ? ` · ${formatMoneyFromEur(plan.monthly_fee_eur)}/period` : ""}
                      {plan.kwh_allotment != null ? ` · ${plan.kwh_allotment} kWh included` : ""}
                      {plan.plan_type === "subscription" && plan.monthly_fee_eur != null && plan.kwh_allotment
                        ? ` · ${formatMoneyFromEur(plan.monthly_fee_eur / plan.kwh_allotment, 3)}/kWh included`
                        : ""}
                      {plan.overage_price_per_kwh_eur != null ? ` · walk-up ${formatMoneyFromEur(plan.overage_price_per_kwh_eur, 3)}/kWh` : ""}
                      {plan.price_per_kwh_eur != null ? ` · ${formatMoneyFromEur(plan.price_per_kwh_eur, 4)}/kWh` : ""}
                    </p>
                  </div>
                  <button type="button" onClick={() => openPlanEdit(plan)} className="text-xs text-iv-cyan hover:underline">Edit</button>
                  <button type="button" onClick={() => handleDeletePlan(plan.id)} disabled={planDeleting === plan.id} className="text-iv-muted hover:text-iv-danger">
                    {planDeleting === plan.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  </button>
                </div>
              ))}
            </div>
          )}
          {showPlanForm ? (
            <div className="space-y-3 rounded-lg border border-iv-border p-4">
              <div>
                <label htmlFor="cp-name" className="block text-xs font-medium text-iv-muted mb-1.5">Name</label>
                <input id="cp-name" value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} className={inputClasses} placeholder="Home, monthly pass, highway DC" />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="cp-type" className="block text-xs font-medium text-iv-muted mb-1.5">Type</label>
                  <select id="cp-type" value={planForm.plan_type} onChange={(e) => setPlanForm({ ...planForm, plan_type: e.target.value as ChargingPlan["plan_type"] })} className={inputClasses}>
                    <option value="subscription">Subscription</option>
                    <option value="home">Home</option>
                    <option value="public">Public</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cp-geofence" className="block text-xs font-medium text-iv-muted mb-1.5">Geofence (optional)</label>
                  <select id="cp-geofence" value={planForm.geofence_id} onChange={(e) => setPlanForm({ ...planForm, geofence_id: e.target.value })} className={inputClasses}>
                    <option value="">None — pick on session</option>
                    {geofences.map((gf) => (
                      <option key={gf.id} value={gf.id}>{gf.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              {planForm.plan_type === "subscription" && (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="cp-start" className="block text-xs font-medium text-iv-muted mb-1.5">Start date</label>
                      <input id="cp-start" type="date" value={planForm.subscription_start_date} onChange={(e) => setPlanForm({ ...planForm, subscription_start_date: e.target.value })} className={inputClasses} />
                    </div>
                    <div>
                      <label htmlFor="cp-period" className="block text-xs font-medium text-iv-muted mb-1.5">Periodicity</label>
                      <select id="cp-period" value={planForm.periodicity} onChange={(e) => setPlanForm({ ...planForm, periodicity: e.target.value })} className={inputClasses}>
                        <option value="monthly">Monthly</option>
                        <option value="yearly">Yearly</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="cp-fee" className="block text-xs font-medium text-iv-muted mb-1.5">Period fee ({currency})</label>
                      <input id="cp-fee" type="number" step="0.01" min="0" value={planForm.monthly_fee_eur} onChange={(e) => setPlanForm({ ...planForm, monthly_fee_eur: e.target.value })} className={inputClasses} placeholder="49" />
                    </div>
                    <div>
                      <label htmlFor="cp-allotment" className="block text-xs font-medium text-iv-muted mb-1.5">Included kWh (optional)</label>
                      <input id="cp-allotment" type="number" step="0.01" min="0" value={planForm.kwh_allotment} onChange={(e) => setPlanForm({ ...planForm, kwh_allotment: e.target.value })} className={inputClasses} placeholder="300" />
                    </div>
                  </div>
                  {(() => {
                    const fee = Number.parseFloat(planForm.monthly_fee_eur);
                    const allotment = Number.parseFloat(planForm.kwh_allotment);
                    const feeEur = toEur(fee);
                    if (feeEur == null || !Number.isFinite(allotment) || allotment <= 0) return null;
                    return (
                      <p className="text-xs text-iv-cyan">
                        Included rate {formatMoneyFromEur(feeEur / allotment, 3)}/kWh (period fee ÷ included kWh). Each charge uses this slice automatically.
                      </p>
                    );
                  })()}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="cp-overage" className="block text-xs font-medium text-iv-muted mb-1.5">Public walk-up rate ({currency}/kWh)</label>
                      <input id="cp-overage" type="number" step="0.0001" min="0" value={planForm.overage_price_per_kwh_eur} onChange={(e) => setPlanForm({ ...planForm, overage_price_per_kwh_eur: e.target.value })} className={inputClasses} placeholder="0.59" />
                      <p className="mt-1 text-[11px] leading-4 text-iv-muted">
                        Used after the included kWh is gone, and to show savings vs paying as a guest. If the network has several speeds, enter the highest rate you want as the conservative figure.
                      </p>
                    </div>
                    <div>
                      <label htmlFor="cp-sub-rate" className="block text-xs font-medium text-iv-muted mb-1.5">Discounted {currency}/kWh</label>
                      <input id="cp-sub-rate" type="number" step="0.0001" min="0" value={planForm.price_per_kwh_eur} onChange={(e) => setPlanForm({ ...planForm, price_per_kwh_eur: e.target.value })} className={inputClasses} placeholder="leave empty if included kWh" />
                    </div>
                  </div>
                </>
              )}
              {planForm.plan_type !== "subscription" && (
                <div>
                  <label htmlFor="cp-rate" className="block text-xs font-medium text-iv-muted mb-1.5">Price per kWh ({currency})</label>
                  <input id="cp-rate" type="number" step="0.0001" min="0" value={planForm.price_per_kwh_eur} onChange={(e) => setPlanForm({ ...planForm, price_per_kwh_eur: e.target.value })} className={inputClasses} placeholder="0.20" />
                </div>
              )}
              {geofences.length === 0 && (
                <p className="text-xs text-iv-muted">Create a geofence first if you want GPS auto-fill for home or a specific charger.</p>
              )}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={resetPlanForm} className="rounded-lg px-4 py-2 text-sm text-iv-muted hover:text-iv-text">Cancel</button>
                <button type="button" onClick={handleSavePlan} disabled={planSaving} className={btnPrimaryClasses}>
                  {planSaving ? <span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" />Saving...</span> : (editingPlanId ? "Save Plan" : "Create Plan")}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={openPlanCreate}
              className="flex items-center gap-2 rounded-lg border border-dashed border-iv-border px-4 py-2.5 text-sm text-iv-muted hover:text-iv-green hover:border-iv-green/40 transition-colors w-full justify-center">
              <Plus size={16} />
              Add Charging Plan
            </button>
          )}
        </div>
      </SectionCard>
      </Cat>

      {/* Official MyŠkoda Public API */}
      <Cat active={category} id="integrations">
      <SectionCard icon={PlugZap} title="Integrations — ABRP">
        <AbrpSection />
      </SectionCard>
      </Cat>

      {/* Data Sovereignty */}
      <Cat active={category} id="data">

      {exportEnabled && (

      <SectionCard icon={Database} title="Data & Privacy">

        <div className="space-y-4">

          <div className="flex items-start justify-between gap-4">

            <div className="flex-1">

              <p className="text-sm font-medium text-iv-text">Extract My Data</p>

              <p className="text-xs text-iv-muted mt-1 leading-relaxed">

                Download a full snapshot of your vehicle telemetry from the last 12 months. 

                This ZIP file contains a standardized JSON format that can be imported into self-hosted iVDrive instances.

              </p>

            </div>

                        <button type="button"

              onClick={handleExport}

              disabled={exporting}

              className="flex items-center gap-2 rounded-lg bg-iv-cyan/10 px-4 py-2.5 text-sm font-medium text-iv-cyan transition-colors hover:bg-iv-cyan/20 disabled:opacity-50"

            >

              {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}

              {exporting ? "Requesting..." : "Request Export"}

            </button>

          </div>



          {exportJobs.length > 0 && (

            <div className="space-y-2 pt-2">

              {exportJobs.map(job => (

                <div key={job.job_id} className="flex items-center justify-between rounded-lg bg-iv-surface border border-iv-border p-3 text-sm">

                  <div>

                    <p className="font-medium text-iv-text flex items-center gap-2">

                      Export Archive

                      {job.status === "COMPLETED" && <span className="text-[10px] bg-iv-green/20 text-iv-green px-2 py-0.5 rounded uppercase font-bold">Ready</span>}

                      {(job.status === "PENDING" || job.status === "PROCESSING") && <span className="text-[10px] bg-iv-warning/20 text-iv-warning px-2 py-0.5 rounded uppercase font-bold flex items-center gap-1"><Loader2 size={10} className="animate-spin" /> {job.status}</span>}

                      {job.status === "FAILED" && <span className="text-[10px] bg-iv-danger/20 text-iv-danger px-2 py-0.5 rounded uppercase font-bold">Failed</span>}

                    </p>

                    <p className="text-xs text-iv-muted">{new Date(job.created_at).toLocaleString()}</p>

                    

                    {downloadPasswords[job.job_id] && (

                      <p className="text-xs text-iv-warning mt-2 font-mono bg-iv-warning/10 p-1.5 rounded inline-block border border-iv-warning/20">

                        Password: {downloadPasswords[job.job_id]}

                      </p>

                    )}

                  </div>

                  

                  {job.status === "COMPLETED" && (

                    <button type="button"

                      onClick={() => handleDownload(job.job_id)}

                      className="text-iv-cyan hover:underline text-xs font-medium"

                    >

                      Download ZIP

                    </button>

                  )}

                </div>

              ))}

            </div>

          )}

          

          <div className="flex items-start justify-between gap-4 border-t border-iv-border pt-4">

            <div className="flex-1">

              <p className="text-sm font-medium text-iv-text">Restore from Snapshot</p>

              <p className="text-xs text-iv-muted mt-1 leading-relaxed">

                Coming soon: Import your historical data from a previously exported ZIP file.

              </p>

            </div>

            <button type="button"

              disabled

              className="flex items-center gap-2 rounded-lg bg-iv-surface border border-iv-border px-4 py-2.5 text-sm font-medium text-iv-muted cursor-not-allowed"

            >

              <Upload size={16} />

              Import

            </button>

          </div>

        </div>

      </SectionCard>

      )}



      {/* Danger Zone */}

      <SectionCard icon={Shield} title="Danger Zone">

        <div className="flex items-center justify-between">

          <div>

            <p className="text-sm font-medium text-iv-text">Sign out</p>

            <p className="text-xs text-iv-muted mt-0.5">End your current session</p>

          </div>

          <button type="button" onClick={logout}

            className="flex items-center gap-2 rounded-lg bg-iv-danger/10 px-4 py-2.5 text-sm font-medium text-iv-danger transition-colors hover:bg-iv-danger/20">

            <LogOut size={16} />

            Logout

          </button>

        </div>

        

        <div className="mt-6 border-t border-iv-border pt-6 flex items-center justify-between">

          <div>

            <p className="text-sm font-medium text-iv-danger">Delete Account</p>

            <p className="text-xs text-iv-muted mt-0.5">Permanently delete your account and all collected data</p>

          </div>

          <button type="button" onClick={() => setShowDeleteAccountModal(true)}

            className="flex items-center gap-2 rounded-lg bg-iv-danger px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-iv-danger/90">

            <Trash2 size={16} />

            Delete Account

          </button>

        </div>

      </SectionCard>
      </Cat>
      </div>
      </div>

      {/* Re-authenticate modal */}

      {reauthModalId && (

        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">

          <div role="button" tabIndex={0} aria-label="Close modal" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => !reauthLoading && setReauthModalId(null)} onKeyDown={(e) => e.key === "Escape" && !reauthLoading && setReauthModalId(null)} />

          <div className="glass relative w-full max-w-sm rounded-2xl p-6">

            <h2 className="text-lg font-semibold text-iv-text mb-2 flex items-center gap-2"><KeyRound size={18} className="text-iv-cyan" /> MyŠkoda login</h2>

            <p className="text-xs text-iv-muted mb-4">

              Change the email and password used for this car anytime — not only when login fails.

            </p>

            <div className="space-y-3 mb-6">

              <input type="text" placeholder="Email (optional)" value={reauthUsername} onChange={(e) => setReauthUsername(e.target.value)} disabled={reauthLoading} className="w-full rounded-lg bg-iv-surface border border-iv-border px-3 py-2 text-sm text-iv-text placeholder:text-iv-muted/60 focus:outline-none focus:border-iv-cyan/50 transition-colors" />

              <PasswordInput
                placeholder="Password (optional)"
                value={reauthPassword}
                onChange={(e) => setReauthPassword(e.target.value)}
                disabled={reauthLoading}
                autoComplete="new-password"
                wrapperClassName="w-full"
                className="w-full rounded-lg bg-iv-surface border border-iv-border px-3 py-2 text-sm text-iv-text placeholder:text-iv-muted/60 focus:outline-none focus:border-iv-cyan/50 transition-colors"
              />

              <PasswordInput
                placeholder="S-PIN (optional)"
                value={reauthSpin}
                onChange={(e) => setReauthSpin(e.target.value)}
                disabled={reauthLoading}
                autoComplete="off"
                wrapperClassName="w-full"
                className="w-full rounded-lg bg-iv-surface border border-iv-border px-3 py-2 text-sm text-iv-text placeholder:text-iv-muted/60 focus:outline-none focus:border-iv-cyan/50 transition-colors"
              />

            </div>

            <div className="flex gap-3">

              <button type="button" onClick={() => setReauthModalId(null)} disabled={reauthLoading}

                className="flex-1 rounded-xl border border-iv-border px-4 py-2.5 text-sm font-medium text-iv-muted transition-colors hover:bg-iv-surface hover:text-iv-text">

                Cancel

              </button>

              <button type="button" onClick={() => handleReauthVehicle(reauthModalId)} disabled={reauthLoading}

                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-iv-cyan/20 px-4 py-2.5 text-sm font-semibold text-iv-cyan transition-all hover:bg-iv-cyan/30 disabled:opacity-50">

                {reauthLoading ? <Loader2 size={14} className="animate-spin" /> : "Re-login"}

              </button>

            </div>

          </div>

        </div>

      )}



      {/* Delete confirmation modal */}

      {deleteModalId && (

        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">

          <div role="button" tabIndex={0} aria-label="Close modal" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setDeleteModalId(null)} onKeyDown={(e) => e.key === "Escape" && setDeleteModalId(null)} />

          <div className="glass relative w-full max-w-sm rounded-2xl p-6">

            <h2 className="text-lg font-semibold text-iv-text mb-2">Delete Vehicle</h2>

            <p className="text-sm text-iv-muted mb-6">

              Are you sure? All collected data will be permanently removed.

            </p>

            <div className="flex gap-3">

              <button type="button" onClick={() => setDeleteModalId(null)}

                className="flex-1 rounded-xl border border-iv-border px-4 py-2.5 text-sm font-medium text-iv-muted transition-colors hover:bg-iv-surface hover:text-iv-text">

                Cancel

              </button>

              <button type="button" onClick={() => handleDeleteVehicle(deleteModalId)}

                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-iv-danger px-4 py-2.5 text-sm font-semibold text-white transition-all hover:bg-iv-danger/90">

                Delete

              </button>

            </div>

          </div>

        </div>

      )}



      {/* Delete Account Modal */}

      {showDeleteAccountModal && (

        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">

          <div role="button" tabIndex={0} aria-label="Close modal" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => !accountDeleting && setShowDeleteAccountModal(false)} onKeyDown={(e) => e.key === "Escape" && !accountDeleting && setShowDeleteAccountModal(false)} />

          <div className="glass relative w-full max-w-sm rounded-2xl p-6">

            <h2 className="text-lg font-semibold text-iv-danger mb-2">Delete Account</h2>

            <p className="text-sm text-iv-text mb-4">

              This action is <span className="font-bold">irreversible</span>. All your vehicles, telemetry data, and settings will be permanently deleted.

            </p>

            <p className="text-sm text-iv-muted mb-2">

              Please type <span className="font-bold text-iv-text">DELETE</span> or your email address <span className="font-bold text-iv-text">{user?.email}</span> to confirm.

            </p>

            <input 

              type="text" 

              value={deleteAccountConfirmText}

              onChange={(e) => setDeleteAccountConfirmText(e.target.value)}

              placeholder="Confirm deletion"

              className={inputClasses + " mb-6"}

            />

            <div className="flex gap-3">

              <button type="button" onClick={() => { setShowDeleteAccountModal(false); setDeleteAccountConfirmText(""); }} disabled={accountDeleting}

                className="flex-1 rounded-xl border border-iv-border px-4 py-2.5 text-sm font-medium text-iv-muted transition-colors hover:bg-iv-surface hover:text-iv-text">

                Cancel

              </button>

              <button type="button" onClick={handleDeleteAccount} disabled={accountDeleting || (deleteAccountConfirmText !== "DELETE" && deleteAccountConfirmText !== user?.email)}

                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-iv-danger px-4 py-2.5 text-sm font-semibold text-white transition-all hover:bg-iv-danger/90 disabled:opacity-50 disabled:cursor-not-allowed">

                {accountDeleting ? <Loader2 size={14} className="animate-spin" /> : "Delete Account"}

              </button>

            </div>

          </div>

        </div>

      )}

    </div>

  );

}

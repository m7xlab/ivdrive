import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// page.tsx is a heavy "use client" module; stub its app-level deps so we can
// import the small, pure pieces (ActivenessCell / UsersTable) in isolation.
vi.mock("@/lib/api", () => ({ api: {} }));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/components/ui/feedback", () => ({ useConfirm: () => () => Promise.resolve(true) }));
vi.mock("@/components/ui/TabIndicator", () => ({ TabIndicator: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("../statistics", () => ({ StatisticsDashboard: () => null }));
vi.mock("@/components/admin/AIAssistantPanel", () => ({ AIAssistantPanel: () => null }));
vi.mock("@/components/admin/BatteryPassportPanel", () => ({ BatteryPassportPanel: () => null }));

import { ActivenessCell, UsersTable } from "../page";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const baseUser = {
  id: "u2",
  email: "someone@example.com",
  display_name: "Someone",
  is_active: true,
  is_superuser: false,
  created_at: "2025-01-01T00:00:00Z",
  vehicle_count: 1,
};

describe("ActivenessCell dots (#admin-user-activeness)", () => {
  it("renders green dot for ok, red for failed, muted for none", () => {
    act(() => root.render(<ActivenessCell loginStatus="ok" apiStatus="failed" />));
    expect(host.querySelector(".bg-iv-green")).toBeTruthy();
    expect(host.querySelector(".bg-iv-danger")).toBeTruthy();
    expect(host.textContent).toContain("Login");
    expect(host.textContent).toContain("API");
    // accessible titles present
    expect(host.innerHTML).toContain("Login: active");
    expect(host.innerHTML).toContain("API key: error");
  });

  it("falls back to muted/none when status is undefined", () => {
    act(() => root.render(<ActivenessCell />));
    expect(host.querySelectorAll(".bg-iv-muted").length).toBe(2);
    expect(host.innerHTML).toContain("Login: not set");
    expect(host.innerHTML).toContain("API key: none");
  });
});

describe("UsersTable flagged-for-removal badge", () => {
  const noop = () => {};
  const props = {
    currentUserId: "me",
    currentEmail: "me@example.com",
    actionLoading: null,
    onPromote: noop,
    onDemote: noop,
    onDelete: noop,
    onRefresh: noop,
  };

  it("shows the Flagged badge with reminder count when login_removal_flagged is true", () => {
    const users = [{ ...baseUser, login_removal_flagged: true, login_reminder_count: 3 }];
    act(() => root.render(<UsersTable users={users} {...props} />));
    expect(host.textContent).toContain("Flagged");
    expect(host.textContent).toContain("3 reminders");
  });

  it("does not show the Flagged badge when not flagged", () => {
    const users = [{ ...baseUser, login_removal_flagged: false }];
    act(() => root.render(<UsersTable users={users} {...props} />));
    expect(host.textContent).not.toContain("Flagged");
  });
});

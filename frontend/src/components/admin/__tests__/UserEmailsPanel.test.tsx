import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const listTemplates = vi.fn();
const audience = vi.fn();
const sendAnnouncements = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    adminListAnnouncementTemplates: (...a: unknown[]) => listTemplates(...a),
    adminAnnouncementAudience: (...a: unknown[]) => audience(...a),
    adminSendUserAnnouncements: (...a: unknown[]) => sendAnnouncements(...a),
  },
}));

import { UserEmailsPanel } from "../UserEmailsPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const TEMPLATES = [
  { key: "credentials", subject: "s", heading: "Keep your data flowing", default_body: "DEFAULT BODY", cta_label: "Open Settings", counts_strike: true },
  { key: "custom", subject: "s", heading: "A message from iVDrive", default_body: "", cta_label: null, counts_strike: false },
];
const AUDIENCE = [
  { id: "u1", email: "a@example.com", display_name: "Alice", kind: "user", strikes: 1, flagged: false },
  { id: "u2", email: "b@example.com", display_name: null, kind: "user", strikes: 2, flagged: false },
];

beforeEach(() => {
  listTemplates.mockReset().mockResolvedValue(TEMPLATES);
  audience.mockReset().mockResolvedValue(AUDIENCE);
  sendAnnouncements.mockReset().mockResolvedValue({ sent: 1, failed: 0, results: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function flush() {
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
}

const button = (text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement;

describe("UserEmailsPanel (#admin-user-emails)", () => {
  it("loads the audience and sends the selected recipients with the template body", async () => {
    act(() => root.render(<UserEmailsPanel />));
    await flush();

    expect(listTemplates).toHaveBeenCalled();
    expect(audience).toHaveBeenCalledWith("credentials");
    // body is pre-filled from the template default
    const textarea = host.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.value).toBe("DEFAULT BODY");

    // tick the first recipient and send
    const boxes = host.querySelectorAll('input[type="checkbox"]');
    act(() => (boxes[0] as HTMLInputElement).click());
    act(() => button("Send to").click());
    await flush();

    expect(sendAnnouncements).toHaveBeenCalledTimes(1);
    expect(sendAnnouncements.mock.calls[0][0]).toEqual({
      template: "credentials",
      recipient_ids: ["u1"],
      body_text: "DEFAULT BODY",
    });
    // the result banner must survive the post-send audience refresh (not be cleared in the batch)
    expect(host.querySelector('[data-testid="send-result"]')?.textContent).toMatch(/Sent\s*1/);
  });

  it("ignores a stale audience response from a template the admin switched away from", async () => {
    const resolvers: Array<(v: unknown) => void> = [];
    audience.mockImplementation(() => new Promise((res) => resolvers.push(res)));
    act(() => root.render(<UserEmailsPanel />));
    await flush();                                   // credentials load in flight (resolvers[0])
    act(() => button("A message from iVDrive").click());
    await flush();                                   // custom load in flight (resolvers[1])

    const CUSTOM = [{ id: "c1", email: "custom@example.com", display_name: null, kind: "user", strikes: 0, flagged: false }];
    const CRED = [{ id: "x1", email: "cred@example.com", display_name: null, kind: "user", strikes: 1, flagged: false }];
    // the current (custom) request resolves first, then the superseded (credentials) one resolves late
    await act(async () => { resolvers[1](CUSTOM); await Promise.resolve(); });
    await act(async () => { resolvers[0](CRED); await Promise.resolve(); });
    await flush();

    const text = host.textContent || "";
    expect(text).toContain("custom@example.com");    // current template's audience wins
    expect(text).not.toContain("cred@example.com");  // stale response discarded
  });

  it("locks the template picker while a send is in flight", async () => {
    let resolveSend: (v: unknown) => void = () => {};
    sendAnnouncements.mockImplementation(() => new Promise((r) => { resolveSend = r; }));
    act(() => root.render(<UserEmailsPanel />));
    await flush();
    act(() => (host.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).click());
    act(() => button("Send to").click());
    await flush();
    const tmplBtn = Array.from(host.querySelectorAll("button"))
      .find((b) => b.textContent?.includes("message from iVDrive")) as HTMLButtonElement;
    expect(tmplBtn.disabled).toBe(true);           // can't switch templates mid-send
    await act(async () => { resolveSend({ sent: 1, failed: 0, results: [] }); await Promise.resolve(); });
    await flush();
    expect(tmplBtn.disabled).toBe(false);           // unlocked after the send settles
  });

  it("refuses to send the custom template with an empty body", async () => {
    audience.mockResolvedValue([AUDIENCE[0]]);
    act(() => root.render(<UserEmailsPanel />));
    await flush();
    // switch to the custom template (empty default body)
    act(() => button("A message from iVDrive").click());
    await flush();
    const boxes = host.querySelectorAll('input[type="checkbox"]');
    act(() => (boxes[0] as HTMLInputElement).click());
    act(() => button("Send to").click());
    await flush();

    expect(sendAnnouncements).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/message/i);
  });
});

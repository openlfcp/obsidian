// E-025b (MVP 0.6 U П2, П4; A§6.3, A§7.3; E26 №6): a bound section's Off, Remove, capacity,
// needs-attention and partly-synced states in the section panel, over a real SectionDriver whose C
// is a FakeControl, the bridge's side (`events`, `bindings`) set by the test as the host writes it.

import { type ResourceId, toBase64url } from "@openlfcp/core";
import { beforeEach, describe, expect, it } from "vitest";
import { SectionDriver } from "../../src/core/reminders/section-driver";
import { statusLine } from "../../src/core/reminders/section-status";
import { SectionReminders } from "../../src/obsidian/section-reminders";
import { SUPPORT_URL } from "../../src/obsidian/ui/reminders-panel";
import { App, FakeElement as Element, type FakeElement, modals } from "../mocks/obsidian";
import { FakeControl } from "../support/fake-control";

const NOW = Date.parse("2026-12-18T15:00:00Z");
const MIN = 60_000;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const C = new Uint8Array(32).fill(1) as ResourceId;
const X = new Uint8Array(32).fill(2) as ResourceId;
const REF = toBase64url(X);
const OPS = [
  "pair-section",
  "preview",
  "turn-on",
  "turn-off",
  "resume-binding",
  "remove",
  "retry-helper",
];

const BOUND = {
  state: "on",
  generation: 4,
  list: "LFCP · Work",
  lastCompleteCheckAt: new Date(NOW - 3 * MIN).toISOString(),
  pending: { toApple: 0, toLfcp: 0 },
  refused: 0,
  unconfirmed: 0,
  needsAttention: null,
  lifecycle: null,
};

let control: FakeControl;
let reminders: SectionReminders;
let parent: FakeElement;
let exported: number;

const bind = (fields: Record<string, unknown>) => {
  control.data.bindings[REF] = { ...BOUND, ...fields };
};
const redraw = async () => {
  parent = new Element("div");
  reminders.draw(parent as unknown as HTMLElement, { resource: REF, title: "Work" });
  await settle();
  await reminders.tick();
  await settle();
};
const text = () => parent.textContent;
/** The row's first line as read: the toggle's label and the status after it. */
const rowLine = () => (parent.children[0]?.children[0]?.children ?? []).map((c) => c.text).join("");
const buttons = (root: FakeElement = parent) => root.findAll("button").map((b) => b.text);
const press = async (label: string, root: FakeElement = parent) => {
  const b = root.findAll("button").find((x) => x.text === label);
  if (b === undefined) throw new Error(`no ${label} in: ${root.textContent}`);
  b.click();
  await settle();
};
const toggle = () => {
  const t = parent.findAll("button").find((x) => x.text === "Show in Reminders");
  if (t === undefined) throw new Error("no toggle");
  return t;
};
const requests = (op: string) =>
  Object.entries(control.data.requests).filter(([, r]) => r.op === op);
/** The bridge's answer to the latest request of `op`. */
const answer = (op: string, event: Record<string, unknown>) => {
  const [rid] = requests(op).at(-1) ?? [];
  if (rid === undefined) throw new Error(`no ${op} request`);
  control.data.events[rid] = event as never;
};

beforeEach(() => {
  modals.length = 0;
  exported = 0;
  control = new FakeControl(C, new Uint8Array(32).fill(3) as never);
  control.data.service = {
    label: "MacBook Air",
    macos: "26.3",
    protocol: { v: 1, ops: OPS },
    cert: { state: "certified" },
  };
  control.data.status = { state: "running", heartbeatAt: new Date(NOW).toISOString() };
  control.data.approvals.P = { role: "section", resource: REF, principal: "P", revoked: false };
  const store = new Map<string, unknown>();
  const driver = new SectionDriver({
    pairings: { start: async () => ({ kind: "busy" }) as never, all: async () => ({}) },
    control: async () => control,
    localState: () => ({
      get: async (k) => store.get(k),
      update: async (k, change) => void store.set(k, change(store.get(k))),
    }),
    now: () => NOW,
    client: { app: "Shared Tasks", protocol: 1 },
  });
  reminders = new SectionReminders({
    app: () => new App() as never,
    driver: () => driver,
    questions: () => null,
    control: () => C,
    online: () => true,
    profile: async () => ({ known: true }),
    updatePlugin: () => undefined,
    exportDiagnostics: () => void exported++,
    mobile: false,
  });
});

describe("the status lines of the states", () => {
  const facts = {
    now: NOW,
    online: true,
    profileKnown: true,
    service: { label: "MacBook Air", cert: { state: "certified" } },
    status: { state: "running", heartbeatAt: new Date(NOW).toISOString() },
  };
  const line = (binding: Record<string, unknown>, o: Record<string, unknown> = {}) =>
    statusLine({ ...facts, ...o, binding: { ...BOUND, ...binding } }).text;

  it("words off, needs attention, paused, needs your answer and partly synced", () => {
    expect(line({ state: "off" })).toBe("Off");
    expect(line({ state: "needs-attention", needsAttention: { code: "unknown_outcome" } })).toBe(
      "Needs attention",
    );
    expect(
      line({}, { status: { state: "paused", heartbeatAt: new Date(NOW).toISOString() } }),
    ).toBe("Paused on MacBook Air");
    expect(line({ state: "needs-answer" })).toBe("Needs your answer");
    expect(line({ state: "partly-synced", refused: 1 })).toBe(
      "Partly synced — 1 change couldn't be saved",
    );
    expect(line({ refused: 1, unconfirmed: 2 })).toBe(
      "Partly synced — 3 changes couldn't be saved",
    );
    expect(line({ state: "partly-synced" })).toBe("Partly synced");
  });

  it("an open Remove is Finishing…, whatever else the binding shows", () => {
    expect(line({ state: "off", lifecycle: { op: "remove", phase: "waiting" } })).toBe(
      "Finishing…",
    );
  });
});

describe("Off", () => {
  it("Turn off asks first, then sends turn-off; the off section says its list stays and its alarms fire", async () => {
    bind({});
    await redraw();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    toggle().click();
    await settle();
    const dialog = modals.at(-1);
    if (dialog === undefined) throw new Error("no dialog");
    expect(dialog.titleEl.textContent).toBe("Pause “Work” in Reminders?");
    expect(dialog.contentEl.textContent).toContain(
      "The list stays; turning it on again continues where it stopped. While it's off, these reminders no longer update; their alarms still fire.",
    );
    expect(requests("turn-off")).toHaveLength(0);
    await press("Turn off", dialog.contentEl);
    expect(requests("turn-off")).toHaveLength(1);
    expect(requests("turn-off")[0]?.[1]).toMatchObject({ binding: REF, generation: 4, args: {} });

    answer("turn-off", { state: "applied" });
    bind({ state: "off" });
    await redraw();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(rowLine()).toBe("Show in Reminders · Off");
    expect(text()).toContain(
      "Turn on again to continue with “LFCP · Work”. These reminders no longer update; their alarms still fire.",
    );
    expect(buttons()).toContain("Remove from Reminders…");
  });

  it("Cancel in the dialog sends nothing", async () => {
    bind({});
    await redraw();
    toggle().click();
    await settle();
    const dialog = modals.at(-1);
    if (dialog === undefined) throw new Error("no dialog");
    await press("Cancel", dialog.contentEl);
    expect(requests("turn-off")).toHaveLength(0);
  });

  it("Turn on again asks resume-binding, with no preview", async () => {
    bind({ state: "off" });
    await redraw();
    toggle().click();
    await settle();
    expect(requests("resume-binding")).toHaveLength(1);
    expect(requests("resume-binding")[0]?.[1]).toMatchObject({ binding: REF, generation: 4 });
    expect(requests("preview")).toHaveLength(0);
    expect(modals).toHaveLength(0);
  });

  it("Off on a bridge without resume-binding is unchecked and disabled", async () => {
    bind({ state: "off" });
    control.data.service = {
      ...control.data.service,
      protocol: { v: 1, ops: OPS.filter((o) => o !== "resume-binding") },
    };
    await redraw();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    toggle().click();
    await settle();
    expect(requests("resume-binding")).toHaveLength(0);
  });

  it("a bridge without turn-off does not get it; the toggle stays", async () => {
    control.data.service = { ...control.data.service, protocol: { v: 1, ops: ["preview"] } };
    bind({});
    await redraw();
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    toggle().click();
    await settle();
    expect(modals).toHaveLength(0);
  });
});

describe("Remove", () => {
  it("names the list, sends remove, and says the list stays as the person's own", async () => {
    bind({ state: "off" });
    await redraw();
    await press("Remove from Reminders…");
    const dialog = modals.at(-1);
    if (dialog === undefined) throw new Error("no dialog");
    expect(dialog.titleEl.textContent).toBe("Remove “Work” from Reminders?");
    expect(dialog.contentEl.textContent).toContain(
      "Syncing stops for good and frees a place. The list “LFCP · Work” and its reminders stay as your own; they no longer update, and their alarms still fire.",
    );
    await press("Remove", dialog.contentEl);
    expect(requests("remove")[0]?.[1]).toMatchObject({ binding: REF, generation: 4, args: {} });

    // The bridge waits for the started effects, then is done: Removing…
    await redraw();
    expect(text()).toContain("Removing “Work”…");
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    expect(buttons()).not.toContain("Remove from Reminders…");

    control.data.approvals = {};
    answer("remove", { state: "applied", detail: JSON.stringify({ markerRetired: true }) });
    control.data.bindings[REF] = { ...BOUND, state: "removed" };
    await redraw();
    expect(text()).toContain(
      "“Work” was removed from Reminders. The list “LFCP · Work” stays as your own: these reminders no longer update; their alarms still fire. You can delete the list in Reminders when you don't need it.",
    );
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await press("OK");
    expect(text()).not.toContain("was removed");
  });

  it("a service reminder the bridge could not retire is said", async () => {
    bind({ state: "off" });
    await redraw();
    await press("Remove from Reminders…");
    await press("Remove", (modals.at(-1) as unknown as { contentEl: FakeElement }).contentEl);
    control.data.approvals = {};
    answer("remove", {
      state: "applied",
      detail: JSON.stringify({ markerRetired: false, reason: "no_tcc" }),
    });
    await redraw();
    expect(text()).toContain(
      "The bridge's hidden service reminder stays in “LFCP · Work”; you can delete it.",
    );
  });

  it("unresolved work asks to Remove anyway; the second request carries ack", async () => {
    bind({ state: "off" });
    await redraw();
    await press("Remove from Reminders…");
    await press("Remove", (modals.at(-1) as unknown as { contentEl: FakeElement }).contentEl);
    answer("remove", {
      state: "rejected",
      code: "unresolved_work",
      detail: JSON.stringify({
        effecting: 0,
        prepared: 0,
        quarantine: 0,
        refused: 1,
        unconfirmed: 0,
      }),
    });
    await redraw();
    expect(text()).toContain(
      "1 change to “Work” wasn't confirmed. Remove anyway? A record stays on the Mac for support.",
    );
    await press("Remove anyway");
    expect(requests("remove")).toHaveLength(2);
    expect(requests("remove")[1]?.[1]).toMatchObject({ args: { ack: true } });
  });

  it("says how many changes weren't confirmed, and Cancel leaves the section off", async () => {
    bind({ state: "off" });
    await redraw();
    await press("Remove from Reminders…");
    await press("Remove", (modals.at(-1) as unknown as { contentEl: FakeElement }).contentEl);
    answer("remove", {
      state: "rejected",
      code: "unresolved_work",
      detail: JSON.stringify({
        effecting: 1,
        prepared: 2,
        quarantine: 0,
        refused: 0,
        unconfirmed: 0,
      }),
    });
    await redraw();
    expect(text()).toContain("3 changes to “Work” weren't confirmed.");
    await press("Cancel");
    expect(requests("remove")).toHaveLength(1);
    expect(text()).not.toContain("weren't confirmed");
    expect(rowLine()).toBe("Show in Reminders · Off");
  });

  it("while the devices' approvals are not revoked yet: Finishing removal", async () => {
    bind({ state: "off" });
    await redraw();
    await press("Remove from Reminders…");
    await press("Remove", (modals.at(-1) as unknown as { contentEl: FakeElement }).contentEl);
    bind({ state: "removed", lifecycle: { op: "remove", phase: "lifecycle" } });
    await redraw();
    expect(text()).toContain("Finishing removal of “Work”…");
    expect(text()).toContain("Open Obsidian on a computer where you manage devices.");
  });

  it("an applied Remove waits for the approvals to be revoked, then names the outcome", async () => {
    bind({ state: "off" });
    await redraw();
    await press("Remove from Reminders…");
    await press("Remove", (modals.at(-1) as unknown as { contentEl: FakeElement }).contentEl);
    answer("remove", { state: "applied" });
    await redraw();
    expect(text()).toContain("Finishing removal of “Work”…");
    expect(buttons()).not.toContain("OK");
    control.data.approvals = {};
    await redraw();
    expect(text()).toContain("“Work” was removed from Reminders.");
  });

  it("a cleaned-up Remove event with the binding removed and no approvals is still done", async () => {
    bind({ state: "off" });
    await redraw();
    await press("Remove from Reminders…");
    await press("Remove", (modals.at(-1) as unknown as { contentEl: FakeElement }).contentEl);
    answer("remove", { state: "applied" });
    control.data.approvals = {};
    bind({ state: "removed" });
    await redraw();
    control.data.events = {};
    await redraw();
    expect(text()).toContain("“Work” was removed from Reminders.");
    expect(text()).not.toContain("Finishing");
  });
});

describe("after Remove and revocation, with the last binding still Off", () => {
  it("the removed generation's old ready does not pair again: a fresh pairing is needed", async () => {
    bind({ state: "off", generation: 4 });
    await redraw();
    await press("Remove from Reminders…");
    await press("Remove", (modals.at(-1) as unknown as { contentEl: FakeElement }).contentEl);
    answer("remove", { state: "applied" });
    control.data.lifecycle = { op: "remove", bindings: [{ binding: REF, generation: 4 }] };
    // An installation's old ready is the newest pair-section request of the section.
    control.data.requests["ffffffff-0000-7000-8000-000000000000"] = {
      op: "pair-section",
      binding: REF,
      args: {},
    };
    control.data.events["ffffffff-0000-7000-8000-000000000000"] = { state: "ready" };
    control.data.approvals = {
      P: { role: "section", resource: REF, principal: "P", revoked: true },
    };
    await redraw();
    expect(text()).toContain("“Work” was removed from Reminders.");
    await press("OK");
    expect(SectionDriver.paired(control.data as never, REF)).toBe(false);
    toggle().click();
    await settle();
    expect(requests("preview")).toHaveLength(0);
    expect(requests("resume-binding")).toHaveLength(0);
    expect(requests("pair-section")).toHaveLength(1);
  });
});

describe("capacity", () => {
  it("8 sections connected: the toggle does nothing and the line says what frees a place", async () => {
    for (let i = 0; i < 8; i++)
      control.data.bindings[toBase64url(new Uint8Array(32).fill(10 + i))] = {
        ...BOUND,
        state: "off",
      };
    control.data.approvals = {};
    await redraw();
    expect(text()).toContain(
      "8 of 8 sections are connected. Remove one from Reminders to add another.",
    );
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    toggle().click();
    await settle();
    expect(requests("preview")).toHaveLength(0);
  });

  it("a removed binding C still lists does not take a place", async () => {
    for (let i = 0; i < 7; i++)
      control.data.bindings[toBase64url(new Uint8Array(32).fill(10 + i))] = {
        ...BOUND,
        state: "off",
      };
    control.data.bindings[toBase64url(new Uint8Array(32).fill(30))] = {
      ...BOUND,
      state: "removed",
    };
    control.data.approvals = {};
    await redraw();
    expect(text()).not.toContain("sections are connected");
  });

  it("a revoked section C.lifecycle names, last published Off, does not take a place", async () => {
    for (let i = 0; i < 7; i++)
      control.data.bindings[toBase64url(new Uint8Array(32).fill(10 + i))] = {
        ...BOUND,
        state: "off",
      };
    const gone = toBase64url(new Uint8Array(32).fill(30));
    control.data.bindings[gone] = { ...BOUND, state: "off", generation: 4 };
    control.data.lifecycle = { op: "remove", bindings: [{ binding: gone, generation: 4 }] };
    control.data.approvals = {
      G: { role: "section", resource: gone, principal: "G", revoked: true },
    };
    await redraw();
    expect(text()).not.toContain("sections are connected");
  });

  it("a section C.lifecycle names whose approval is not revoked yet still takes its place", async () => {
    for (let i = 0; i < 7; i++)
      control.data.bindings[toBase64url(new Uint8Array(32).fill(10 + i))] = {
        ...BOUND,
        state: "off",
      };
    const gone = toBase64url(new Uint8Array(32).fill(30));
    control.data.bindings[gone] = { ...BOUND, state: "off", generation: 4 };
    control.data.lifecycle = { op: "remove", bindings: [{ binding: gone, generation: 4 }] };
    control.data.approvals = {
      G: { role: "section", resource: gone, principal: "G", revoked: false },
    };
    await redraw();
    expect(text()).toContain("8 of 8 sections are connected");
  });

  it("this section's own binding is not counted against it", async () => {
    for (let i = 0; i < 7; i++)
      control.data.bindings[toBase64url(new Uint8Array(32).fill(10 + i))] = { ...BOUND };
    control.data.approvals = {};
    await redraw();
    expect(text()).not.toContain("sections are connected");
    expect(toggle().getAttribute("aria-disabled")).toBeNull();
  });
});

describe("needs attention", () => {
  it("says it needs a check by support, with Export diagnostics and Contact support", async () => {
    bind({ state: "needs-attention", needsAttention: { code: "ambiguous_match" } });
    await redraw();
    expect(rowLine()).toBe("Show in Reminders · Needs attention");
    expect(text()).toContain(
      "“Work” needs attention: something needs a check by support. Other tasks and sections keep syncing where possible.",
    );
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    await press("Export diagnostics");
    expect(exported).toBe(1);
    const link = parent.findAll("a").find((a) => a.text === "Contact support");
    expect(link?.href).toBe(SUPPORT_URL);
    // Remove stays possible (A§6.3), with its confirmation.
    expect(buttons()).toContain("Remove from Reminders…");
  });
});

describe("an unknown needs-attention code", () => {
  it("is Update Shared Tasks, without support controls or Remove", async () => {
    bind({ state: "needs-attention", needsAttention: { code: "from_the_future" } });
    await redraw();
    expect(text()).toContain("Update Shared Tasks to see this");
    expect(buttons()).not.toContain("Remove from Reminders…");
    expect(buttons()).not.toContain("Export diagnostics");
  });
});

describe("partly synced", () => {
  it("shows what couldn't be saved with Try again, which sends retry-helper", async () => {
    bind({ state: "partly-synced", refused: 1 });
    await redraw();
    expect(rowLine()).toBe("Show in Reminders · Partly synced — 1 change couldn't be saved");
    expect(text()).toContain("1 change to “Work” couldn't be saved.");
    await press("Try again");
    expect(requests("retry-helper")).toHaveLength(1);
    expect(requests("retry-helper")[0]?.[1]).toMatchObject({
      binding: REF,
      generation: 4,
      args: {},
    });
    await press("Export diagnostics");
    expect(exported).toBe(1);
  });

  it("without retry-helper, Try again is disabled and says to update the bridge", async () => {
    control.data.service = {
      ...control.data.service,
      protocol: { v: 1, ops: OPS.filter((o) => o !== "retry-helper") },
    } as never;
    bind({ state: "partly-synced", refused: 1 });
    await redraw();
    const t = parent.findAll("button").find((x) => x.text === "Try again");
    expect(t?.getAttribute("aria-disabled")).toBe("true");
    expect(text()).toContain("Update LFCP Bridge on MacBook Air");
  });

  it("a section that is on with a refused change shows the same", async () => {
    bind({ refused: 2 });
    await redraw();
    expect(text()).toContain("2 changes to “Work” couldn't be saved.");
  });

  it("an unknown bridge state is Update Shared Tasks and offers nothing to do", async () => {
    bind({ state: "renamed" });
    await redraw();
    expect(text()).toContain("Update Shared Tasks to see this");
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
  });
});

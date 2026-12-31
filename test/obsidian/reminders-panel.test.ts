// E-025a2 (MVP 0.6 U П2, П4; mockups/plugin.md §2): the section panel's
// "Show in Reminders" row and preview dialog, drawn from the E-025a1 core.
// The row and the dialog over FakeElement; the controller over a real
// SectionDriver whose C is a FakeControl, the bridge's side set by the test.

import { type ResourceId, toBase64url } from "@openlfcp/core";
import { beforeEach, describe, expect, it } from "vitest";
import type { SectionPanel } from "../../src/core/reminders/section-driver";
import { SectionDriver } from "../../src/core/reminders/section-driver";
import { SectionQuestions } from "../../src/core/reminders/section-questions";
import {
  type ControlPreview,
  type ControlService,
  nowSyncsCard,
  previewView,
  type StatusFacts,
  statusLine,
} from "../../src/core/reminders/section-status";
import { SectionReminders } from "../../src/obsidian/section-reminders";
import {
  PREVIEW_FAILED,
  RemindersPreviewModal,
  type RemindersRow,
  renderPreview,
  renderRemindersRow,
} from "../../src/obsidian/ui/reminders-panel";
import { App, FakeElement, modals } from "../mocks/obsidian";
import { FakeControl } from "../support/fake-control";

const NOW = Date.parse("2026-12-18T15:00:00Z");
const MIN = 60_000;
const el = () => new FakeElement("div");
const asEl = (e: FakeElement) => e as unknown as HTMLElement;
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};

/** The first line of the row as read: the toggle's label and the status after it. */
const firstLine = (root: FakeElement) =>
  (root.children[0]?.children ?? []).map((c) => c.text).join("");
const button = (root: FakeElement, text: string) => {
  const b = root.findAll("button").find((x) => x.text === text);
  if (b === undefined) throw new Error(`no button ${text} in: ${root.textContent}`);
  return b;
};

const CERTIFIED: ControlService = {
  label: "MacBook Air",
  macos: "26.3",
  protocol: { v: 1, ops: ["pair-section", "preview", "turn-on"] },
  cert: { state: "certified" },
};
const NEWER: ControlService = { ...CERTIFIED, cert: { state: "uncertified" } };
const UNTESTED: ControlService = {
  ...CERTIFIED,
  cert: { state: "uncertified", relation: "untested" },
};

const ON = {
  state: "on",
  list: "LFCP · Work",
  pending: { toApple: 0, toLfcp: 0 },
  refused: 0,
  unconfirmed: 0,
};
const facts = (o: Partial<StatusFacts> = {}): StatusFacts => ({
  now: NOW,
  online: true,
  profileKnown: true,
  service: CERTIFIED,
  status: { state: "running", heartbeatAt: new Date(NOW - MIN).toISOString() },
  binding: { ...ON, lastCompleteCheckAt: new Date(NOW - 3 * MIN).toISOString() },
  clock: () => "14:05",
  ...o,
});

function row(r: RemindersRow) {
  const root = el();
  const calls: string[] = [];
  renderRemindersRow(asEl(root), r, {
    toggle: () => calls.push("toggle"),
    turnOff: () => calls.push("turn-off"),
    turnOnAgain: () => calls.push("turn-on-again"),
    remove: () => calls.push("remove"),
    notice: (a) => calls.push(`notice:${a}`),
    dismissCard: () => calls.push("dismiss"),
    updatePlugin: () => calls.push("update"),
  });
  return { root, calls };
}
const status = (f: StatusFacts) =>
  row({
    kind: "panel",
    panel: { kind: "status", line: statusLine(f), controls: { toggle: "locked" } },
  });

describe("the Show in Reminders row", () => {
  it("off: an unchecked toggle that asks for the preview; without a bridge, connect first", () => {
    const off = row({ kind: "panel", panel: { kind: "off" } });
    const toggle = button(off.root, "Show in Reminders");
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    toggle.click();
    expect(off.calls).toEqual(["toggle"]);

    const none = row({ kind: "unconnected" });
    expect(none.root.textContent).toContain("Connect Apple Reminders first");
    button(none.root, "Show in Reminders").click();
    expect(none.calls).toEqual([]);
  });

  it("preparing: mixed, and the toggle does nothing meanwhile", () => {
    const r = row({ kind: "panel", panel: { kind: "preparing" } });
    expect(firstLine(r.root)).toBe("Show in Reminders — Preparing…");
    const toggle = button(r.root, "Show in Reminders");
    expect(toggle.getAttribute("aria-checked")).toBe("mixed");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    toggle.click();
    expect(r.calls).toEqual([]);
  });

  it("renders each status line of the core with its exact text", () => {
    const lines: [Partial<StatusFacts>, string][] = [
      [{}, "Show in Reminders · Up to date · checked 3 min ago"],
      [
        { binding: { ...ON, lastCompleteCheckAt: new Date(NOW - 2 * 60 * MIN).toISOString() } },
        "Show in Reminders · Last checked 2 h ago",
      ],
      [
        { status: { state: "running", heartbeatAt: new Date(NOW - 4 * 60 * MIN).toISOString() } },
        "Show in Reminders · Last heard from MacBook Air at 14:05 (changes will sync when it's back)",
      ],
      [{ online: false }, "Show in Reminders · You're offline — status may be out of date"],
      [
        { service: NEWER },
        "Show in Reminders · We haven't checked macOS 26.3 yet — nothing is changed in Reminders",
      ],
      [
        { service: UNTESTED },
        "Show in Reminders · This macOS version isn't in our checks — nothing is changed in Reminders",
      ],
      [
        { profileKnown: false, roster: "MacBook Air" },
        "Show in Reminders · Reminders bridge · MacBook Air — update Shared Tasks",
      ],
      [
        { binding: { ...ON, state: "renamed" } },
        "Show in Reminders · Update Shared Tasks to see this. You can also answer in LFCP Bridge on your Mac.",
      ],
      [{ needs: ["turn-off"] }, "Show in Reminders · Update LFCP Bridge on MacBook Air"],
    ];
    for (const [f, text] of lines) {
      const r = status(facts(f));
      expect(firstLine(r.root)).toBe(text);
      expect(button(r.root, "Show in Reminders").getAttribute("aria-checked")).toBe("true");
      // A§3.5a: [Update…] goes with "update Shared Tasks", and only with it.
      const update = r.root.findAll("button").find((b) => b.text === "Update…");
      expect(update !== undefined).toBe(statusLine(facts(f)).kind === "update-plugin");
      update?.click();
      expect(r.calls).toEqual(update === undefined ? [] : ["update"]);
    }
  });

  it("shows the now-syncs card once with OK, and the Active list line", () => {
    const card = nowSyncsCard("Work", "LFCP · Work 2", "LFCP · Work");
    const panel: SectionPanel = {
      kind: "status",
      line: statusLine(facts()),
      controls: { toggle: "on" },
      activeList: card.activeList,
      card: { text: card.text },
    };
    const r = row({ kind: "panel", panel });
    expect(r.root.textContent).toContain("Active list: LFCP · Work 2");
    expect(r.root.textContent).toContain(
      "“Work” now syncs to “LFCP · Work 2”. The old list “LFCP · Work” no longer updates. When you don't need it, delete it in Reminders (open Reminders → right-click “LFCP · Work” → Delete). Until then its alarms still fire.",
    );
    button(r.root, "OK").click();
    expect(r.calls).toEqual(["dismiss"]);
  });

  it("a failure says so, with Try again only where it may help", () => {
    const again = row({
      kind: "panel",
      panel: { kind: "failed", message: "Couldn't connect “Work” to Reminders.", retry: true },
    });
    expect(again.root.textContent).toContain("Couldn't connect “Work” to Reminders.");
    button(again.root, "Try again").click();
    expect(again.calls).toEqual(["toggle"]);
    const final = row({
      kind: "panel",
      panel: { kind: "failed", message: "Couldn't send — update Shared Tasks", retry: false },
    });
    expect(final.root.findAll("button").map((b) => b.text)).toEqual(["Show in Reminders"]);
  });

  it("mobile: only the status line (U П6)", () => {
    const root = el();
    renderRemindersRow(
      asEl(root),
      {
        kind: "panel",
        panel: { kind: "status", line: statusLine(facts()), controls: { toggle: "on" } },
      },
      {
        toggle: () => undefined,
        turnOff: () => undefined,
        turnOnAgain: () => undefined,
        remove: () => undefined,
        notice: () => undefined,
        dismissCard: () => undefined,
        updatePlugin: () => undefined,
        statusOnly: true,
      },
    );
    expect(root.findAll("button")).toEqual([]);
    expect(firstLine(root)).toBe("Up to date · checked 3 min ago");
  });

  it("mobile: a partly synced section shows no notice or action", () => {
    const root = el();
    renderRemindersRow(
      asEl(root),
      {
        kind: "panel",
        panel: {
          kind: "status",
          line: statusLine(facts()),
          controls: {
            toggle: "on",
            note: "note",
            notice: { text: "1 change couldn't be saved.", actions: ["try-again"] },
          },
        },
      },
      {
        toggle: () => undefined,
        turnOff: () => undefined,
        turnOnAgain: () => undefined,
        remove: () => undefined,
        notice: () => undefined,
        dismissCard: () => undefined,
        updatePlugin: () => undefined,
        statusOnly: true,
      },
    );
    expect(root.findAll("button")).toEqual([]);
    expect(root.textContent).not.toContain("couldn't be saved");
  });
});

const PREVIEW: ControlPreview = {
  id: "p1",
  planHash: "h1",
  filter: "default",
  list: "LFCP · Work 2",
  items: ["Buy milk"],
  counts: { included: 12, assigned_to_others: 4, unassigned_no_due: 3, done: 9 },
  turnOn: true,
};

describe("the preview", () => {
  const draw = (service: ControlService, previousList?: string, changed?: string) => {
    const root = el();
    const calls: string[] = [];
    const view = previewView({
      section: "Work",
      preview: PREVIEW,
      service,
      ...(previousList === undefined ? {} : { previousList }),
    });
    renderPreview(
      asEl(root),
      view,
      {
        choose: (m) => calls.push(`choose:${m}`),
        turnOn: () => calls.push("turn-on"),
        cancel: () => calls.push("cancel"),
      },
      changed,
    );
    return { root, calls };
  };

  it("says what is added and left out, offers the QB10 filters and Turn on", () => {
    const { root, calls } = draw(
      CERTIFIED,
      "LFCP · Work",
      "The tasks changed since you looked: +3 tasks.",
    );
    const text = root.textContent;
    expect(text).toContain("The tasks changed since you looked: +3 tasks.");
    expect(text).toContain("12 tasks will be added to a new list “LFCP · Work 2”.");
    expect(text).toContain(
      "Not added: 9 completed · 4 assigned to others · 3 unassigned without a due date.",
    );
    expect(text).toContain(
      "The old list “LFCP · Work” stays as it is: its reminders no longer update; their alarms still fire.",
    );
    const select = root.findAll("select")[0];
    expect(select?.findAll("option").map((o) => o.text)).toEqual([
      "Assigned to me, plus unassigned tasks with a due date",
      "Assigned to me",
      "All tasks",
    ]);
    if (select === undefined) throw new Error("no filter");
    select.value = "mine";
    select.trigger("change");
    button(root, "Turn on").click();
    button(root, "Cancel").click();
    expect(calls).toEqual(["choose:mine", "turn-on", "cancel"]);
    expect(button(root, "Turn on").getAttribute("aria-disabled")).toBeNull();
  });

  it("on a macOS not certified, Turn on is disabled and says why, in both wordings", () => {
    const newer = draw(NEWER);
    expect(newer.root.textContent).toContain(
      "We haven't checked macOS 26.3 yet. We check new macOS versions once our test Macs get them; until then nothing is changed in Reminders.",
    );
    const on = button(newer.root, "Turn on");
    expect(on.getAttribute("aria-disabled")).toBe("true");
    expect(on.getAttribute("aria-describedby")).not.toBeNull();
    on.click();
    expect(newer.calls).toEqual([]);
    expect(newer.root.findAll("select")).toEqual([]);

    const untested = draw(UNTESTED);
    expect(untested.root.textContent).toContain(
      "This macOS version isn't in our checks. Updating macOS may help.",
    );
    button(untested.root, "Turn on").click();
    expect(untested.calls).toEqual([]);
  });
});

describe("the panel over the section driver", () => {
  const C = new Uint8Array(32).fill(1) as ResourceId;
  const X = new Uint8Array(32).fill(2) as ResourceId;
  const REF = toBase64url(X);
  let control: FakeControl;
  let reminders: SectionReminders;
  let parent: FakeElement;
  let driver: SectionDriver;
  /** The bridge connected here (null: none). */
  let connected: ResourceId | null;
  /** What the roster says of C's profile (A§3.5a). */
  let profile: { known: boolean; roster?: string };
  /** The times Update… asked for the plugin's update flow. */
  let updates: number;
  let exported: number;

  beforeEach(() => {
    modals.length = 0;
    control = new FakeControl(C, new Uint8Array(32).fill(3) as never);
    control.data.service = { ...CERTIFIED };
    control.data.status = { state: "running", heartbeatAt: new Date(NOW).toISOString() };
    control.data.approvals.P = { role: "section", resource: REF, principal: "P", revoked: false };
    const store = new Map<string, unknown>();
    connected = C;
    profile = { known: true };
    updates = 0;
    exported = 0;
    driver = new SectionDriver({
      pairings: {
        start: async () => ({ kind: "busy" }) as never,
        all: async () => ({}),
      },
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
      control: () => connected,
      online: () => true,
      profile: async () => profile,
      updatePlugin: () => void updates++,
      exportDiagnostics: () => void exported++,
      mobile: false,
    });
    parent = el();
  });

  /** The bridge answers the section's latest preview request with `p`. */
  const answer = (p: ControlPreview) => {
    const [rid] =
      Object.entries(control.data.requests)
        .filter(([, r]) => r.op === "preview")
        .at(-1) ?? [];
    if (rid === undefined) throw new Error("no preview request");
    control.data.events[rid] = { state: "applied" };
    control.data.bindings[REF] = { state: "preview", list: p.list, preview: p };
  };

  const openPreview = async () => {
    reminders.draw(asEl(parent), { resource: REF, title: "Work" });
    await settle();
    button(parent, "Show in Reminders").click();
    await settle();
    expect(firstLine(parent.children[0] as FakeElement)).toBe("Show in Reminders — Preparing…");
    answer({ ...PREVIEW, list: "LFCP · Work" });
    await reminders.tick();
    const modal = modals.at(-1);
    if (!(modal instanceof RemindersPreviewModal)) throw new Error("no preview opened");
    return modal;
  };

  it("the toggle opens the preview, and Turn on sends the preview shown", async () => {
    const modal = await openPreview();
    expect(modal.titleEl.text).toBe("Show “Work” in Reminders?");
    expect(modal.contentEl.textContent).toContain(
      "12 tasks will be added to the list “LFCP · Work”.",
    );
    button(modal.contentEl, "Turn on").click();
    await settle();
    expect(modal.showing).toBe(false);
    const turnOn = Object.values(control.data.requests).find((r) => r.op === "turn-on");
    expect(turnOn?.args).toEqual({ previewId: "p1", planHash: "h1" });

    const [rid] = Object.entries(control.data.requests).find(([, r]) => r.op === "turn-on") ?? [];
    control.data.events[rid as string] = { state: "applied" };
    control.data.bindings[REF] = {
      ...ON,
      lastCompleteCheckAt: new Date(NOW - 3 * MIN).toISOString(),
    };
    await reminders.tick();
    expect(firstLine(parent.children[0] as FakeElement)).toBe(
      "Show in Reminders · Up to date · checked 3 min ago",
    );
    expect(modals).toHaveLength(1);
  });

  it("Cancel closes the preview and shows the section off", async () => {
    const modal = await openPreview();
    button(modal.contentEl, "Cancel").click();
    await settle();
    expect(modal.showing).toBe(false);
    expect(
      button(parent.children[0] as FakeElement, "Show in Reminders").getAttribute("aria-checked"),
    ).toBe("false");
    expect(Object.values(control.data.requests).some((r) => r.op === "turn-on")).toBe(false);
  });

  it("on a macOS not certified the preview opens with Turn on disabled, and sends nothing", async () => {
    control.data.service = { ...NEWER };
    const modal = await openPreview();
    const on = button(modal.contentEl, "Turn on");
    expect(on.getAttribute("aria-disabled")).toBe("true");
    on.click();
    await settle();
    expect(modal.showing).toBe(true);
    expect(Object.values(control.data.requests).some((r) => r.op === "turn-on")).toBe(false);
  });
  /** The requests sent to C, in order: op and the args that tell them apart. */
  const sent = () =>
    Object.values(control.data.requests).map((r) =>
      r.op === "preview" ? `preview:${r.args.filter}` : `${r.op}:${JSON.stringify(r.args)}`,
    );

  it("another Which tasks turns Turn on off until its preview comes, then approves that one", async () => {
    const modal = await openPreview();
    const select = modal.contentEl.findAll("select")[0];
    if (select === undefined) throw new Error("no filter");
    select.value = "mine";
    select.trigger("change");
    // At once, before the driver is even asked.
    expect(button(modal.contentEl, "Turn on").getAttribute("aria-disabled")).toBe("true");
    await settle();
    await reminders.tick();
    await settle();
    expect(modal.contentEl.textContent).toContain("Preparing…");
    expect(modal.contentEl.findAll("select")[0]?.value).toBe("mine");
    button(modal.contentEl, "Turn on").click();
    await settle();
    expect(sent()).toEqual(["preview:default", "preview:mine"]);
    // The driver refuses the old plan too: C has not answered the new filter.
    expect(await driver.turnOn(C, X, "Work", { previewId: "p1", planHash: "h1" })).toEqual({
      kind: "unavailable",
    });
    expect(sent()).toEqual(["preview:default", "preview:mine"]);

    answer({ ...PREVIEW, id: "p2", planHash: "h2", filter: "mine", list: "LFCP · Work" });
    await reminders.tick();
    const on = button(modal.contentEl, "Turn on");
    expect(on.getAttribute("aria-disabled")).toBeNull();
    on.click();
    await settle();
    expect(sent()).toEqual([
      "preview:default",
      "preview:mine",
      'turn-on:{"previewId":"p2","planHash":"h2"}',
    ]);
  });

  it("a preview of another Which tasks that fails is said in the dialog, Turn on stays off", async () => {
    const modal = await openPreview();
    const select = modal.contentEl.findAll("select")[0];
    if (select === undefined) throw new Error("no filter");
    select.value = "all";
    select.trigger("change");
    await settle();
    const [rid] =
      Object.entries(control.data.requests)
        .filter(([, r]) => r.op === "preview")
        .at(-1) ?? [];
    control.data.events[rid as string] = { state: "failed" };
    await reminders.tick();
    expect(modal.contentEl.textContent).toContain("Couldn't connect “Work” to Reminders.");
    expect(button(modal.contentEl, "Turn on").getAttribute("aria-disabled")).toBe("true");
  });

  it("a choice that cannot be asked says so in the dialog", async () => {
    const modal = new RemindersPreviewModal(
      new App() as never,
      {
        kind: "preview",
        view: previewView({ section: "Work", preview: PREVIEW, service: CERTIFIED }),
      },
      {
        choose: async () => {
          throw new Error("storage");
        },
        turnOn: async () => ({ kind: "sent" }),
        cancel: async () => undefined,
      },
    );
    modal.open();
    const content = modal.contentEl as unknown as FakeElement;
    const select = content.findAll("select")[0];
    if (select === undefined) throw new Error("no filter");
    select.value = "mine";
    select.trigger("change");
    await settle();
    expect(content.textContent).toContain(PREVIEW_FAILED);
    expect(button(content, "Turn on").getAttribute("aria-disabled")).toBe("true");
  });

  it("an unchanged preview on a tick does not redraw the dialog", async () => {
    const modal = await openPreview();
    const before = modal.contentEl.children[0];
    await reminders.tick();
    await reminders.tick();
    expect(modal.contentEl.children[0]).toBe(before);
    answer({ ...PREVIEW, id: "p2", planHash: "h2", list: "LFCP · Work" });
    control.data.events[Object.keys(control.data.requests).at(-1) as string] = { state: "stale" };
    await reminders.tick();
    expect(modal.contentEl.children[0]).not.toBe(before);
  });

  it("a C of a newer profile shows only the roster's line and is sent nothing (A§3.5a)", async () => {
    profile = { known: false, roster: "MacBook Air" };
    reminders.draw(asEl(parent), { resource: REF, title: "Work" });
    await settle();
    await reminders.tick();
    expect(firstLine(parent.children[0] as FakeElement)).toBe(
      "Show in Reminders · Reminders bridge · MacBook Air — update Shared Tasks",
    );
    expect(sent()).toEqual([]);
  });

  it("an approved Turn on is delivered after the pane is closed or shows another section", async () => {
    const modal = await openPreview();
    control.answer = "offline";
    button(modal.contentEl, "Turn on").click();
    await settle();
    expect(modal.showing).toBe(false);
    expect(sent()).toEqual(["preview:default"]);
    // The pane closed: its row is no longer in the document.
    (parent.children[0] as unknown as { isConnected: boolean }).isConnected = false;
    control.answer = "acknowledged";
    await reminders.tick();
    await reminders.tick();
    expect(sent()).toEqual(["preview:default", 'turn-on:{"previewId":"p1","planHash":"h1"}']);
    expect(control.commits.filter((c) => c.operation.endsWith(":request"))).toHaveLength(2);
  });

  it("a queued Turn on is delivered while the pane shows another section", async () => {
    const modal = await openPreview();
    control.answer = "offline";
    button(modal.contentEl, "Turn on").click();
    await settle();
    const other = toBase64url(new Uint8Array(32).fill(9));
    reminders.draw(asEl(el()), { resource: other, title: "Home" });
    await settle();
    control.answer = "acknowledged";
    await reminders.tick();
    expect(sent()).toEqual(["preview:default", 'turn-on:{"previewId":"p1","planHash":"h1"}']);
  });

  it("a C of a newer profile offers Update…, which opens the plugin's update flow", async () => {
    profile = { known: false, roster: "MacBook Air" };
    reminders.draw(asEl(parent), { resource: REF, title: "Work" });
    await settle();
    button(parent.children[0] as FakeElement, "Update…").click();
    expect(updates).toBe(1);
    expect(sent()).toEqual([]);
  });

  it("the bridge disconnected: the drawn row says Connect Apple Reminders first", async () => {
    const modal = await openPreview();
    button(modal.contentEl, "Turn on").click();
    await settle();
    const [rid] = Object.entries(control.data.requests).find(([, r]) => r.op === "turn-on") ?? [];
    control.data.events[rid as string] = { state: "applied" };
    control.data.bindings[REF] = { ...ON, lastCompleteCheckAt: new Date(NOW).toISOString() };
    await reminders.tick();
    const row = parent.children[0] as FakeElement;
    expect(firstLine(row)).toBe("Show in Reminders · Up to date · checked just now");
    connected = null;
    await reminders.tick();
    expect(row.textContent).toContain("Connect Apple Reminders first");
    expect(button(row, "Show in Reminders").getAttribute("aria-checked")).toBe("false");
  });

  it("mobile shows the status only: no question card, no answer controls", async () => {
    const store = new Map<string, unknown>();
    const questions = new SectionQuestions({
      control: async () => control,
      localState: () => ({
        get: async (k) => store.get(k),
        update: async (k, change) => void store.set(k, change(store.get(k))),
      }),
      now: () => NOW,
    });
    control.data.bindings[REF] = { ...ON, lastCompleteCheckAt: new Date(NOW).toISOString() };
    control.data.questions.q1 = {
      binding: REF,
      kind: "unlink-deleted",
      snapshotHash: "h1",
      items: [],
      counts: { deleted_in_apple: 4 },
      options: ["accept", "recreate"],
      at: new Date(NOW).toISOString(),
    };
    const draw = async (mobile: boolean) => {
      const root = el();
      new SectionReminders({
        app: () => new App() as never,
        driver: () => driver,
        questions: () => questions,
        control: () => connected,
        online: () => true,
        profile: async () => profile,
        updatePlugin: () => void updates++,
        exportDiagnostics: () => undefined,
        mobile,
      }).draw(asEl(root), { resource: REF, title: "Work" });
      await settle();
      return root;
    };
    const desktop = await draw(false);
    expect(desktop.textContent).toContain("Stop syncing them");
    const phone = await draw(true);
    expect(firstLine(phone.children[0] as FakeElement)).toBe("Up to date · checked just now");
    expect(phone.textContent).not.toContain("Stop syncing them");
    expect(phone.textContent).not.toContain("deleted in Reminders");
    expect(phone.findAll("button")).toEqual([]);
  });
});

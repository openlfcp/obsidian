// E-025a1 (MVP 0.6 A§6.1, A§3.3, A§3.5a; U П2): the section's preview and
// Turn on through C, with C stood in by FakeControl and the bridge's side
// (`events`, `bindings`, `service`) set by the test as the host writes it.

import type { ResourceId } from "@openlfcp/core";
import { toBase64url } from "@openlfcp/core";
import { expect, it } from "vitest";
import type { SectionPairing, SectionStart } from "../../../src/core/identity/section-pairing";
import { REQUESTS_KEY, SectionDriver } from "../../../src/core/reminders/section-driver";
import type { ControlPreview } from "../../../src/core/reminders/section-status";
import { FakeControl } from "../../support/fake-control";

const NOW = Date.parse("2026-12-18T15:00:00Z");
const id = (n: number) => new Uint8Array(32).fill(n);
const C = id(1) as ResourceId;
const X = id(2) as ResourceId;
const REF = toBase64url(X);
const BRIDGE = { signer: id(9) as never, writerClass: "service" as const };

function setup(o: { paired?: boolean; ops?: readonly string[] } = {}) {
  const control = new FakeControl(C, id(3) as never);
  control.data.service = {
    label: "MacBook Air",
    macos: "26.3",
    protocol: { v: 1, ops: o.ops ?? ["pair-section", "preview", "turn-on"] },
    cert: { state: "certified" },
  };
  control.data.status = { state: "running", heartbeatAt: new Date(NOW).toISOString() };
  if (o.paired !== false)
    control.data.approvals.P = { role: "section", resource: REF, principal: "P", revoked: false };
  const store = new Map<string, unknown>();
  const starts: ResourceId[] = [];
  let pairing: SectionPairing | undefined;
  const driver = new SectionDriver({
    pairings: {
      start: async (_C, x): Promise<SectionStart> => {
        starts.push(x);
        pairing = { rid: "r0", c: "01".repeat(32), binding: REF, createdAt: NOW, state: "pairing" };
        return { kind: "started", pairing };
      },
      all: async () => (pairing === undefined ? {} : { [pairing.c]: pairing }),
    },
    control: async () => control,
    localState: () => ({
      get: async (k) => store.get(k),
      update: async (k, change) => void store.set(k, change(store.get(k))),
    }),
    now: () => NOW,
    client: { app: "Shared Tasks 0.8.0", protocol: 1 },
  });
  const requests = (op: string) =>
    Object.entries(control.data.requests).filter(([, r]) => r.op === op);
  /** The first request of `op` in C: its rid and value. */
  const first = (op: string): [string, Record<string, unknown>] => {
    const found = requests(op)[0];
    if (found === undefined) throw new Error(`no ${op} request`);
    return found;
  };
  const event = (rid: string, state: string, code?: string) => {
    control.data.events[rid] = (code === undefined ? { state } : { state, code }) as never;
  };
  const show = (p: ControlPreview) => {
    control.data.bindings[REF] = { state: "preview", list: p.list, preview: p };
  };
  const view = () => driver.view(C, X, { section: "Work", online: true });
  return {
    control,
    driver,
    starts,
    requests,
    first,
    event,
    show,
    view,
    store,
    setPairing: (p: SectionPairing) => (pairing = p),
  };
}

const P1 = { previewId: "p1", planHash: "h1" };

const PREVIEW: ControlPreview = {
  id: "p1",
  planHash: "h1",
  filter: "default",
  list: "LFCP · Work",
  items: ["Buy milk"],
  counts: { included: 12, excluded: 7, assigned_to_others: 4, unassigned_no_due: 3 },
  turnOn: true,
};

it("asks a preview, shows it with its labels and reasons, and turns on with its id and planHash", async () => {
  const w = setup();
  expect(await w.view()).toEqual({ kind: "off" });
  expect(await w.driver.toggle(C, X)).toBeUndefined();
  expect(w.starts).toEqual([]);
  const [rid, request] = w.first("preview");
  expect(request).toMatchObject({
    op: "preview",
    binding: REF,
    args: { filter: "default" },
    client: { app: "Shared Tasks 0.8.0", protocol: 1 },
  });
  expect(await w.view()).toEqual({ kind: "preparing" });

  w.event(rid, "executing");
  w.show(PREVIEW);
  expect((await w.view()).kind).toBe("preparing");
  w.event(rid, "applied");
  const shown = await w.view();
  if (shown.kind !== "preview") throw new Error(JSON.stringify(shown));
  expect(shown.view.filterLabel).toBe("Assigned to me, plus unassigned tasks with a due date");
  expect(shown.view.notAdded).toBe(
    "Not added: 4 assigned to others · 3 unassigned without a due date.",
  );
  expect(shown.view.turnOn).toBe(true);

  expect(await w.driver.turnOn(C, X, "Work", shown.view)).toEqual({ kind: "sent" });
  const [turnRid, turnOn] = w.first("turn-on");
  expect(turnOn).toMatchObject({ binding: REF, args: { previewId: "p1", planHash: "h1" } });
  expect(await w.view()).toEqual({ kind: "preparing" });

  w.event(turnRid, "applied");
  w.control.data.bindings[REF] = {
    state: "on",
    list: "LFCP · Work",
    lastCompleteCheckAt: new Date(NOW - 3 * 60_000).toISOString(),
    pending: { toApple: 0, toLfcp: 0 },
    refused: 0,
    unconfirmed: 0,
  };
  expect(await w.view()).toEqual({
    kind: "status",
    line: { kind: "up-to-date", text: "Up to date · checked 3 min ago" },
    // This bridge does not run turn-off (A§3.5a): the toggle does not act.
    controls: {
      toggle: "locked",
      why: "Update LFCP Bridge on MacBook Air to use this (menu → Check for Updates…)",
    },
  });
});

it("asks a new preview when the filter changes", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  await w.driver.choose(C, X, "all");
  const filters = w.requests("preview").map(([, r]) => r.args.filter);
  expect(filters).toEqual(["default", "all"]);
});

it("surfaces a drifted Turn on as the new preview with what changed", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show(PREVIEW);
  w.event(rid, "applied");
  await w.driver.turnOn(C, X, "Work", P1);
  const [turnRid] = w.first("turn-on");
  // The host published a new preview, then rejected the turn-on (A§6.1).
  w.show({ ...PREVIEW, id: "p2", planHash: "h2", counts: { included: 15 } });
  w.event(turnRid, "rejected", "snapshot_changed");
  const v = await w.view();
  if (v.kind !== "changed") throw new Error(JSON.stringify(v));
  expect(v.text).toBe("The tasks changed since you looked: +3 tasks.");
  expect(v.view.added).toBe("15 tasks will be added to the list “LFCP · Work”.");
  // Turn on again approves the new preview, as shown.
  await w.driver.turnOn(C, X, "Work", v.view);
  const args = w.requests("turn-on").map(([, r]) => r.args);
  expect(args).toEqual([
    { previewId: "p1", planHash: "h1" },
    { previewId: "p2", planHash: "h2" },
  ]);
});

it("surfaces the other rejections as states", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show(PREVIEW);
  w.event(rid, "applied");
  await w.driver.turnOn(C, X, "Work", P1);
  const [turnRid] = w.first("turn-on");
  // The gate lost certification after the preview (A§9.1).
  w.control.data.service = { ...w.control.data.service, cert: { state: "uncertified" } };
  w.event(turnRid, "rejected", "uncertified");
  expect(await w.view()).toEqual({
    kind: "failed",
    message:
      "We haven't checked macOS 26.3 yet. We check new macOS versions once our test Macs get them; until then nothing is changed in Reminders.",
    retry: false,
  });
  w.event(turnRid, "rejected", "unsupported_op");
  expect(await w.view()).toMatchObject({
    message: "Update LFCP Bridge on MacBook Air to use this (menu → Check for Updates…)",
  });
  w.event(turnRid, "failed", "not_permitted");
  expect(await w.view()).toEqual({
    kind: "failed",
    message: "Couldn't connect “Work” to Reminders.",
    retry: true,
  });
});

it("does not send an op the bridge does not run, nor Turn on an uncertified preview", async () => {
  const w = setup({ ops: ["pair-section"] });
  await w.driver.toggle(C, X);
  expect(w.requests("preview")).toEqual([]);
  expect(await w.view()).toMatchObject({ kind: "failed", retry: false });

  const v = setup();
  await v.driver.toggle(C, X);
  const [rid] = v.first("preview");
  v.show({ ...PREVIEW, turnOn: false });
  v.event(rid, "applied");
  expect(await v.driver.turnOn(C, X, "Work", P1)).toEqual({ kind: "unavailable" });
  expect(v.requests("turn-on")).toEqual([]);
});

it("pairs an unpaired section first, then asks the preview once it is ready", async () => {
  const w = setup({ paired: false });
  expect(await w.driver.toggle(C, X)).toMatchObject({ kind: "started" });
  expect(w.starts).toEqual([X]);
  expect(await w.view()).toEqual({ kind: "preparing" });
  await w.driver.sync(C, X);
  expect(w.requests("preview")).toEqual([]);
  // The bridge's pair-section reports ready (A§3.3).
  w.control.put("requests", "r0", { op: "pair-section", binding: REF, args: {} } as never, BRIDGE);
  w.event("r0", "ready");
  await w.driver.sync(C, X);
  expect(w.requests("preview")).toHaveLength(1);
});

it("says Couldn't connect when the pairing failed", async () => {
  const w = setup({ paired: false });
  await w.driver.toggle(C, X);
  w.setPairing({ rid: "r0", c: "01".repeat(32), binding: REF, createdAt: NOW, state: "mismatch" });
  expect(await w.view()).toMatchObject({ kind: "failed", retry: true });
});

it("commits a queued request again under the same operation, and a refused one says Couldn't send", async () => {
  const w = setup();
  w.control.answer = "queued";
  await w.driver.toggle(C, X);
  expect(w.requests("preview")).toEqual([]);
  w.control.answer = "acknowledged";
  await w.driver.sync(C, X);
  expect(w.requests("preview")).toHaveLength(1);
  const asked = w.store.get(REQUESTS_KEY) as Record<string, { preview?: { sent?: boolean } }>;
  expect(Object.values(asked)[0]?.preview?.sent).toBe(true);

  const r = setup();
  r.control.refuse = { intent: "request.create", code: "TOO_LARGE" };
  await r.driver.toggle(C, X);
  expect(await r.view()).toEqual({
    kind: "failed",
    message: "Couldn't send — update Shared Tasks",
    retry: false,
  });
});

it("shows the now-syncs card once after a Turn on to a new list", async () => {
  const w = setup();
  w.control.data.bindings[REF] = { state: "off", list: "LFCP · Work" };
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show({ ...PREVIEW, list: "LFCP · Work 2" });
  w.event(rid, "applied");
  const p = await w.view();
  expect(p.kind === "preview" && p.view.oldList).toContain("The old list “LFCP · Work” stays");
  await w.driver.turnOn(C, X, "Work", P1);
  w.control.data.bindings[REF] = {
    state: "on",
    list: "LFCP · Work 2",
    lastCompleteCheckAt: new Date(NOW).toISOString(),
  };
  const v = await w.view();
  if (v.kind !== "status") throw new Error(JSON.stringify(v));
  expect(v.card?.text).toContain("“Work” now syncs to “LFCP · Work 2”.");
  expect(v.activeList).toBe("Active list: LFCP · Work 2");
  await w.driver.dismissCard(C, X);
  const after = await w.view();
  expect(after).toMatchObject({
    kind: "status",
    line: { kind: "up-to-date" },
    activeList: "Active list: LFCP · Work 2",
  });
  expect("card" in after).toBe(false);
});

it("names no old list to delete when the section had no list before (another may own the base name)", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show({ ...PREVIEW, list: "LFCP · Work 2" });
  w.event(rid, "applied");
  const p = await w.view();
  if (p.kind !== "preview") throw new Error(JSON.stringify(p));
  expect(p.view.oldList).toBeUndefined();
  await w.driver.turnOn(C, X, "Work", P1);
  w.control.data.bindings[REF] = {
    state: "on",
    list: "LFCP · Work 2",
    lastCompleteCheckAt: new Date(NOW).toISOString(),
  };
  const v = await w.view();
  expect(v).toMatchObject({ kind: "status", activeList: "Active list: LFCP · Work 2" });
  expect("card" in v).toBe(false);
});

it("says Couldn't connect when the preview went stale with no other one shown, and offers the replacement once shown", async () => {
  for (const code of [undefined, "stale_generation"]) {
    const w = setup();
    await w.driver.toggle(C, X);
    const [rid] = w.first("preview");
    w.event(rid, "stale", code);
    expect(await w.view()).toEqual({
      kind: "failed",
      message: "Couldn't connect “Work” to Reminders.",
      retry: true,
    });
    w.show({ ...PREVIEW, id: "p2", planHash: "h2" });
    expect(await w.view()).toMatchObject({ kind: "preview", view: { previewId: "p2" } });
  }
});

it("does not approve a preview C replaced after it was shown, and offers the new one", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show(PREVIEW);
  w.event(rid, "applied");
  w.show({ ...PREVIEW, id: "p2", planHash: "h2", filter: "all" });
  const r = await w.driver.turnOn(C, X, "Work", P1);
  if (r.kind !== "replaced") throw new Error(JSON.stringify(r));
  expect(r.view).toMatchObject({ previewId: "p2", planHash: "h2", filterLabel: "All tasks" });
  expect(w.requests("turn-on")).toEqual([]);
});

it("follows the new preview when the filter changes after a drift", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show(PREVIEW);
  w.event(rid, "applied");
  await w.driver.turnOn(C, X, "Work", P1);
  const [turnRid] = w.first("turn-on");
  w.show({ ...PREVIEW, id: "p2", planHash: "h2" });
  w.event(turnRid, "rejected", "snapshot_changed");
  expect((await w.view()).kind).toBe("changed");
  await w.driver.choose(C, X, "mine");
  expect(await w.view()).toEqual({ kind: "preparing" });
  const [rid2 = "", second] = w.requests("preview")[1] ?? [];
  expect(second?.args).toEqual({ filter: "mine" });
  w.event(rid2, "rejected", "not_permitted");
  expect(await w.view()).toMatchObject({ kind: "failed", retry: true });
});

it("shows only the roster-based update line for a C of a newer profile (A§3.5a)", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show(PREVIEW);
  w.event(rid, "applied");
  const o = { section: "Work", profileKnown: false, roster: "MacBook Air" };
  expect(await w.driver.view(C, X, { ...o, online: true })).toEqual({
    kind: "status",
    line: { kind: "update-plugin", text: "Reminders bridge · MacBook Air — update Shared Tasks" },
    controls: { toggle: "locked" },
  });
  expect(await w.driver.view(C, X, { ...o, online: false })).toMatchObject({
    line: { kind: "offline" },
  });
});

it("does not start pairing when the bridge does not run pair-section, and says Update LFCP Bridge", async () => {
  const w = setup({ paired: false, ops: ["preview", "turn-on"] });
  expect(await w.driver.toggle(C, X)).toBeUndefined();
  expect(w.starts).toEqual([]);
  const v = await w.view();
  expect(v).toMatchObject({ kind: "failed", retry: false });
  expect(v.kind === "failed" && v.message).toContain("Update LFCP Bridge");
});

it("surfaces a failed drift as a retryable failure, and the changed preview once one is shown", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show(PREVIEW);
  w.event(rid, "applied");
  await w.driver.turnOn(C, X, "Work", P1);
  const [turnRid] = w.first("turn-on");
  w.event(turnRid, "failed", "snapshot_changed");
  expect(await w.view()).toEqual({
    kind: "failed",
    message: "Couldn't connect “Work” to Reminders.",
    retry: true,
  });
  w.show({ ...PREVIEW, id: "p2", planHash: "h2" });
  expect((await w.view()).kind).toBe("changed");
});

it("shows the now-syncs card for each move, keeping the Active list line after dismissal", async () => {
  const w = setup();
  const move = async (old: string, list: string, id: string) => {
    await w.driver.choose(C, X, "default");
    const [rid = ""] = w.requests("preview").at(-1) ?? [];
    w.show({ ...PREVIEW, id, planHash: `h-${id}`, list });
    w.event(rid, "applied");
    const p = await w.view();
    expect(p.kind === "preview" && p.view.oldList).toContain(`The old list “${old}” stays`);
    expect(await w.driver.turnOn(C, X, "Work", { previewId: id, planHash: `h-${id}` })).toEqual({
      kind: "sent",
    });
    w.control.data.bindings[REF] = {
      state: "on",
      list,
      lastCompleteCheckAt: new Date(NOW).toISOString(),
    };
    const v = await w.view();
    if (v.kind !== "status") throw new Error(JSON.stringify(v));
    expect(v.card?.text).toContain(`“Work” now syncs to “${list}”. The old list “${old}”`);
    expect(v.card?.text).toContain(`right-click “${old}” → Delete`);
    await w.driver.dismissCard(C, X);
    const after = await w.view();
    expect(after).toMatchObject({ kind: "status", activeList: `Active list: ${list}` });
    expect("card" in after).toBe(false);
  };
  w.control.data.bindings[REF] = { state: "off", list: "LFCP · Work" };
  await w.driver.toggle(C, X);
  await move("LFCP · Work", "LFCP · Work 2", "p2");
  await move("LFCP · Work 2", "LFCP · Work 3", "p3");
});

it("Cancel in the preview shows the section off again and asks nothing more", async () => {
  const w = setup();
  await w.driver.toggle(C, X);
  const [rid] = w.first("preview");
  w.show(PREVIEW);
  w.event(rid, "applied");
  expect((await w.view()).kind).toBe("preview");
  await w.driver.cancel(C, X);
  expect(await w.view()).toEqual({ kind: "off" });
  await w.driver.sync(C, X);
  expect(w.requests("preview")).toHaveLength(1);
  expect(w.requests("turn-on")).toHaveLength(0);
});

it("an old ready pair-section does not pair a removed binding without approvals", () => {
  const state = {
    requests: { r1: { op: "pair-section", binding: "ref" } },
    events: { r1: { state: "ready" } },
    cancels: {},
    approvals: { a1: { role: "section", resource: "ref", revoked: true } },
    bindings: { ref: { state: "removed" } },
  } as unknown as Parameters<typeof SectionDriver.paired>[0];
  expect(SectionDriver.paired(state, "ref")).toBe(false);
});

it("an old ready does not pair a removed binding while its replacement pairing is not ready", () => {
  const state = {
    requests: {
      r1: { op: "pair-section", binding: "ref" },
      r2: { op: "pair-section", binding: "ref" },
    },
    events: { r1: { state: "ready" } },
    cancels: {},
    approvals: {
      a1: { role: "section", resource: "ref", revoked: true },
      a2: { role: "section", resource: "ref", revoked: false },
    },
    bindings: { ref: { state: "removed" } },
  } as unknown as Parameters<typeof SectionDriver.paired>[0];
  expect(SectionDriver.paired(state, "ref")).toBe(false);
});

it("an old ready does not stand in for the replacement pairing between its approval and its own ready", () => {
  const state = {
    requests: {
      "0001": { op: "pair-section", binding: "ref" },
      "0002": { op: "pair-section", binding: "ref" },
    },
    events: { "0001": { state: "ready" }, "0002": { state: "approved" } },
    cancels: {},
    approvals: {
      a1: { role: "section", resource: "ref", revoked: true },
      a2: { role: "section", resource: "ref", revoked: false },
    },
    bindings: { ref: { state: "off" } },
  } as unknown as Parameters<typeof SectionDriver.paired>[0];
  expect(SectionDriver.paired(state, "ref")).toBe(false);
  (state.events as Record<string, { state: string }>)["0002"] = { state: "ready" };
  expect(SectionDriver.paired(state, "ref")).toBe(true);
});

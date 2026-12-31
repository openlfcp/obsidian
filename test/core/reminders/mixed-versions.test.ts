// E-068 (MVP 0.6 T§3 "Mixed versions", A§3.5a): the plugin's rows of the compatibility
// matrix in one suite, against a "v1+" writer (unknown fields, question kind, binding state
// and needs-attention code) and a bridge "N+1" (an extended `service.protocol`). The wording
// of each row is checked where it is built (`section-status.test.ts`, `section-driver.test.ts`,
// `section-questions.test.ts`, `test/obsidian/reminders-panel.test.ts`); this suite checks the
// rows end to end through the driver and the questions over one C, and what the plugin writes.
// The row for a plugin without profile `C` (<= 0.7.x, SDK without it) is the SDK's refusal
// (`profile-unsupported`). `test/core/collab/join-profile.test.ts` covers only the plugin's
// response to a mocked SECTIONS refusal from `acceptInvitation`; the legacy SDK's own dispatch
// is not exercised here. Its roster name is written by the bridge, and this plugin only reads
// it back (`section-status.test.ts`).

import { type ResourceId, toBase64url } from "@openlfcp/core";
import { describe, expect, it, vi } from "vitest";
import type { SectionPairing } from "../../../src/core/identity/section-pairing";
import { SectionDriver } from "../../../src/core/reminders/section-driver";
import { SectionQuestions } from "../../../src/core/reminders/section-questions";
import { rosterMac } from "../../../src/core/reminders/section-status";
import { FakeControl } from "../../support/fake-control";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const id = (n: number) => new Uint8Array(32).fill(n);
const C = id(1) as ResourceId;
const X = id(2) as ResourceId;
const REF = toBase64url(X);

const GENERIC = "Update Shared Tasks to see this. You can also answer in LFCP Bridge on your Mac.";
const UPDATE_BRIDGE = "Update LFCP Bridge on MacBook Air to use this (menu → Check for Updates…)";
const COULDNT_SEND = "Couldn't send — update Shared Tasks";

/** The ops of a 0.6 bridge that a section needs, and ones only a later bridge runs. */
const OPS = ["pair-section", "preview", "turn-on", "turn-off", "resume-binding", "retry-helper"];
const FUTURE_OPS = ["archive", "move-list"];

/** What a "v1+" bridge writes: fields, a question kind, a state and a code this plugin lacks. */
const service = (ops: readonly string[] = OPS) => ({
  label: "MacBook Air",
  macos: "26.3",
  protocol: { v: 1, ops, questionKinds: ["backlog", "quantum"], future: { x: 1 } },
  cert: { state: "certified", manifestSeq: 7, futureField: true },
  futureField: { nested: [1, 2] },
});
const BINDING = {
  state: "on",
  generation: 1,
  list: "LFCP · Work",
  pending: { toApple: 0, toLfcp: 0, toFuture: 3 },
  refused: 0,
  unconfirmed: 0,
  lastCompleteCheckAt: new Date(NOW).toISOString(),
  futureField: "kept",
};

function setup(o: { ops?: readonly string[] } = {}) {
  const control = new FakeControl(C, id(3) as never);
  control.data.service = service(o.ops);
  control.data.status = { state: "running", heartbeatAt: new Date(NOW).toISOString(), more: 1 };
  control.data.approvals.P = { role: "section", resource: REF, principal: "P", revoked: false };
  control.data.bindings[REF] = { ...BINDING };
  const store = new Map<string, unknown>();
  const localState = () => ({
    get: async (k: string) => store.get(k),
    update: async (k: string, change: (v: unknown) => unknown) =>
      void store.set(k, change(store.get(k))),
  });
  let opened = 0;
  const pairing: SectionPairing = {
    rid: "r0",
    c: "01".repeat(32),
    binding: REF,
    createdAt: NOW,
    state: "connected",
  };
  const driver = new SectionDriver({
    pairings: {
      start: async () => ({ kind: "started", pairing }),
      all: async () => ({ [pairing.c]: pairing }),
    },
    control: async () => {
      opened++;
      return control;
    },
    localState,
    now: () => NOW,
    client: { app: "Shared Tasks 0.8.0", protocol: 1 },
  });
  const questions = new SectionQuestions({
    control: async () => control,
    localState,
    now: () => NOW,
  });
  return {
    control,
    driver,
    questions,
    opened: () => opened,
    view: () => driver.view(C, X, { section: "Work", online: true }),
  };
}

const question = (kind: string, rest: Record<string, unknown> = {}) => ({
  binding: REF,
  kind,
  snapshotHash: "h1",
  items: [],
  counts: { backlog: 3 },
  options: ["accept"],
  at: "2026-12-30T11:00:00Z",
  futureField: { a: 1 },
  ...rest,
});

describe("a v1+ writer (unknown fields, kind, state, code) against this plugin", () => {
  it("shows one generic card for a question kind it does not know, with no buttons", async () => {
    const w = setup();
    w.control.data.bindings[REF] = { ...BINDING, state: "needs-answer" };
    w.control.data.questions.q1 = question("quantum") as never;
    const { card } = await w.questions.view(C, X, { section: "Work" });
    expect(card?.text).toBe(GENERIC);
    expect(card?.buttons).toEqual([]);
    expect(card?.decideLater).toBe(false);
  });

  it("says Update Shared Tasks for a binding state it does not know, and locks the toggle", async () => {
    const w = setup();
    w.control.data.bindings[REF] = { ...BINDING, state: "hibernating" };
    expect(await w.view()).toMatchObject({
      kind: "status",
      line: { kind: "update-plugin", text: "Update Shared Tasks to see this" },
      controls: { toggle: "locked" },
    });
  });

  it("says Update Shared Tasks for a needs-attention code it does not know, with no actions", async () => {
    const w = setup();
    w.control.data.bindings[REF] = {
      ...BINDING,
      state: "needs-attention",
      needsAttention: { code: "quantum_drift", extra: 1 },
    };
    const v = await w.view();
    expect(v).toMatchObject({
      kind: "status",
      line: { kind: "update-plugin", text: "Update Shared Tasks to see this" },
      controls: { toggle: "locked" },
    });
    if (v.kind !== "status") throw new Error("not a status");
    expect(v.controls.remove).toBeUndefined();
    expect(v.controls.notice).toBeUndefined();
  });

  it("ignores unknown fields it reads: a known state with extra fields shows as usual", async () => {
    const w = setup();
    expect(await w.view()).toMatchObject({
      kind: "status",
      line: { kind: "up-to-date" },
      controls: { toggle: "on" },
    });
  });

  it("writes only inserts of its own entries and leaves every foreign field as it was", async () => {
    const w = setup();
    w.control.data.bindings[REF] = { ...BINDING, state: "needs-answer" };
    w.control.data.questions.q1 = question("backlog") as never;
    w.control.data.events.e0 = { state: "applied", futureField: "x" } as never;
    const before = structuredClone(w.control.data);
    const card = (await w.questions.view(C, X, { section: "Work" })).card;
    if (card === undefined) throw new Error("no card");
    await w.questions.answer(C, X, { qid: "q1", snapshotHash: card.snapshotHash }, "accept");
    await w.driver.turnOff(C, X).catch(() => undefined);
    // The writes added their entries; everything the bridge wrote is untouched.
    expect(w.control.commits.length).toBeGreaterThan(0);
    for (const c of w.control.commits)
      for (const i of c.intents)
        expect(["request.create", "answer.create", "cancel.create"]).toContain(i.intent);
    const after = w.control.data;
    for (const k of ["service", "status", "bindings", "questions", "events", "lifecycle"] as const)
      expect(after[k]).toEqual(before[k]);
    expect(after.approvals).toEqual(before.approvals);
    expect(Object.keys(after.answers)).toHaveLength(1);
  });
});

describe("plugin 0.8 against a bridge N+1 (an extended service.protocol)", () => {
  it("ignores ops it has no control for: unknown extra ops change nothing it shows", async () => {
    const plain = await setup().view();
    const next = await setup({ ops: [...OPS, ...FUTURE_OPS] }).view();
    expect(next).toEqual(plain);
  });

  it("does not offer a command outside ops, and says Update LFCP Bridge", async () => {
    const w = setup({ ops: OPS.filter((op) => op !== "turn-off" && op !== "retry-helper") });
    const v = await w.view();
    expect(v).toMatchObject({
      kind: "status",
      controls: { toggle: "locked", why: UPDATE_BRIDGE },
    });
    w.control.data.bindings[REF] = { ...BINDING, state: "partly-synced", refused: 2 };
    expect(await w.view()).toMatchObject({
      controls: {
        toggle: "locked",
        why: UPDATE_BRIDGE,
        notice: { disabled: { action: "try-again", why: UPDATE_BRIDGE } },
      },
    });
  });

  it("does not send an op outside ops, even one a later plugin would", async () => {
    const w = setup({ ops: ["pair-section"] });
    w.control.data.bindings = {};
    await w.driver.toggle(C, X);
    expect(Object.values(w.control.data.requests)).toEqual([]);
    expect(await w.view()).toMatchObject({ kind: "failed", message: UPDATE_BRIDGE, retry: false });
  });

  it("an op the bridge rejects as unsupported is Update LFCP Bridge on that Mac, with no retry", async () => {
    const w = setup({ ops: [...OPS, ...FUTURE_OPS] });
    w.control.data.bindings = {};
    await w.driver.toggle(C, X);
    const [rid] = Object.keys(w.control.data.requests);
    if (rid === undefined) throw new Error("no request");
    w.control.data.events[rid] = { state: "rejected", code: "unsupported_op" };
    const sent = w.control.commits.length;
    const v = await w.view();
    expect(v).toEqual({ kind: "failed", message: UPDATE_BRIDGE, retry: false });
    await w.driver.sync(C, X);
    expect(w.control.commits).toHaveLength(sent);
  });

  it("a question kind the bridge N+1 lists is the generic card until this plugin knows it", async () => {
    const w = setup({ ops: [...OPS, ...FUTURE_OPS] });
    w.control.data.questions.q1 = question("quantum", { options: ["accept", "quantum"] }) as never;
    const { card } = await w.questions.view(C, X, { section: "Work" });
    expect(card?.text).toBe(GENERIC);
    expect(card?.buttons).toEqual([]);
  });
});

describe("a request or an answer admission refuses", () => {
  it("is Couldn't send — update Shared Tasks, and is not sent again", async () => {
    const w = setup();
    w.control.data.bindings = {};
    w.control.refuse = { intent: "request.create", code: "FORBIDDEN_FIELD" };
    const commit = vi.spyOn(w.control, "commit");
    await w.driver.toggle(C, X);
    expect(await w.view()).toEqual({ kind: "failed", message: COULDNT_SEND, retry: false });
    await w.driver.sync(C, X);
    await w.driver.sync(C, X);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(w.control.commits).toEqual([]);
  });

  it("an answer refused says the same, once, and sends nothing more", async () => {
    const w = setup();
    w.control.data.bindings[REF] = { ...BINDING, state: "needs-answer" };
    w.control.data.questions.q1 = question("backlog") as never;
    const card = (await w.questions.view(C, X, { section: "Work" })).card;
    if (card === undefined) throw new Error("no card");
    w.control.refuse = { intent: "answer.create", code: "FORBIDDEN_FIELD" };
    const commit = vi.spyOn(w.control, "commit");
    await w.questions.answer(C, X, { qid: "q1", snapshotHash: card.snapshotHash }, "accept");
    const lines = (await w.questions.view(C, X, { section: "Work" })).lines;
    expect(lines.map((l) => l.text)).toEqual([COULDNT_SEND]);
    await w.questions.flush(C, X);
    expect(commit).toHaveBeenCalledTimes(1);
  });
});

describe("a profile newer than this plugin knows", () => {
  const roster = rosterMac("Reminders bridge · MacBook Air (needs Shared Tasks 0.9)");

  it("shows only the local roster line, and does not open C or read its status", async () => {
    const w = setup();
    const v = await w.driver.view(C, X, {
      section: "Work",
      online: true,
      profileKnown: false,
      ...(roster === undefined ? {} : { roster }),
    });
    expect(v).toEqual({
      kind: "status",
      line: { kind: "update-plugin", text: "Reminders bridge · MacBook Air — update Shared Tasks" },
      controls: { toggle: "locked" },
    });
    expect(w.opened()).toBe(0);
  });

  it("the status the newer C holds is not shown, whatever it says", async () => {
    const w = setup();
    w.control.data.status = { state: "stopped", heartbeatAt: "2020-01-01T00:00:00Z" };
    const v = await w.driver.view(C, X, { section: "Work", online: true, profileKnown: false });
    expect(v).toMatchObject({
      line: { kind: "update-plugin", text: "Reminders bridge · your Mac — update Shared Tasks" },
    });
    expect(JSON.stringify(v)).not.toMatch(/Stopped|Last heard/);
  });
});

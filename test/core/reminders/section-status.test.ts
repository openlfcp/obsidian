// E-025a1 (MVP 0.6 U П2, П4; A§3.5a, A§6.1; E28): the section's Reminders
// status row and its priority, and the preview card's texts.

import { describe, expect, it } from "vitest";
import {
  type ControlPreview,
  changedText,
  FRESH_MS,
  HEARD_MS,
  nowSyncsCard,
  previewView,
  rosterMac,
  type StatusFacts,
  statusLine,
} from "../../../src/core/reminders/section-status";

const NOW = Date.parse("2026-12-18T15:00:00Z");
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const MIN = 60_000;

/** A healthy section: on, checked 12 min ago, heard 12 min ago, certified, bridge runs v1. */
const ok = (over: Partial<StatusFacts> = {}): StatusFacts => ({
  now: NOW,
  online: true,
  profileKnown: true,
  service: {
    label: "MacBook Air",
    macos: "26.3",
    protocol: { v: 1, ops: ["preview", "turn-on"] },
    cert: { state: "certified" },
  },
  status: { state: "running", heartbeatAt: at(12 * MIN) },
  binding: {
    state: "on",
    list: "LFCP · Work",
    lastCompleteCheckAt: at(12 * MIN),
    pending: { toApple: 0, toLfcp: 0 },
    refused: 0,
    unconfirmed: 0,
  },
  needs: ["preview", "turn-on"],
  clock: () => "14:05",
  ...over,
});

describe("statusLine", () => {
  it("is Up to date while the last complete check is at most 75 min old (E28)", () => {
    expect(statusLine(ok())).toEqual({
      kind: "up-to-date",
      text: "Up to date · checked 12 min ago",
    });
    const edge = ok({ binding: { ...ok().binding, lastCompleteCheckAt: at(FRESH_MS) } });
    expect(statusLine(edge).kind).toBe("up-to-date");
    const now = ok({ binding: { ...ok().binding, lastCompleteCheckAt: at(10_000) } });
    expect(statusLine(now).text).toBe("Up to date · checked just now");
  });

  it("is a neutral Last checked from 75 min to 3 h 15 min (E28)", () => {
    const f = ok({
      binding: { ...ok().binding, lastCompleteCheckAt: at(2 * 60 * MIN + 5 * MIN) },
      status: { state: "running", heartbeatAt: at(2 * 60 * MIN) },
    });
    expect(statusLine(f)).toEqual({ kind: "last-checked", text: "Last checked 2 h ago" });
    const just = ok({ binding: { ...ok().binding, lastCompleteCheckAt: at(FRESH_MS + MIN) } });
    expect(statusLine(just).text).toBe("Last checked 1 h ago");
  });

  it("is Last heard once the heartbeat is older than 3 h 15 min (E28)", () => {
    const edge = ok({ status: { state: "running", heartbeatAt: at(HEARD_MS) } });
    expect(statusLine(edge).kind).not.toBe("last-heard");
    const f = ok({ status: { state: "running", heartbeatAt: at(HEARD_MS + MIN) } });
    expect(statusLine(f)).toEqual({
      kind: "last-heard",
      text: "Last heard from MacBook Air at 14:05 (changes will sync when it's back)",
    });
  });

  it("is You're offline above everything else", () => {
    const f = ok({
      online: false,
      profileKnown: false,
      status: { state: "stopped", heartbeatAt: at(HEARD_MS * 2) },
    });
    expect(statusLine(f)).toEqual({
      kind: "offline",
      text: "You're offline — status may be out of date",
    });
  });

  it("words both uncertified macOS cases (U П4)", () => {
    const newer = ok({ service: { ...ok().service, cert: { state: "uncertified" } } });
    expect(statusLine(newer)).toEqual({
      kind: "uncertified",
      text: "We haven't checked macOS 26.3 yet — nothing is changed in Reminders",
    });
    const untested = ok({
      service: { ...ok().service, cert: { state: "uncertified", relation: "untested" } },
    });
    expect(statusLine(untested).text).toBe(
      "This macOS version isn't in our checks — nothing is changed in Reminders",
    );
    const withdrawn = ok({ service: { ...ok().service, cert: { state: "withdrawn" } } });
    expect(statusLine(withdrawn).text).toContain("isn't in our checks");
  });

  it("words the version mismatches of A§3.5a", () => {
    // A newer profile: C is not interpreted, its status not read.
    const profile = ok({
      profileKnown: false,
      roster: "MacBook Air",
      status: { heartbeatAt: at(HEARD_MS * 2) },
    });
    expect(statusLine(profile)).toEqual({
      kind: "update-plugin",
      text: "Reminders bridge · MacBook Air — update Shared Tasks",
    });
    const state = ok({ binding: { ...ok().binding, state: "frozen" } });
    expect(statusLine(state).kind).toBe("update-plugin");
    const op = ok({ service: { ...ok().service, protocol: { v: 1, ops: ["preview"] } } });
    expect(statusLine(op)).toEqual({
      kind: "update-bridge",
      text: "Update LFCP Bridge on MacBook Air",
    });
  });

  it("follows U П4's order top to bottom", () => {
    const old = { state: "running", heartbeatAt: at(HEARD_MS + MIN) };
    const uncert = { ...ok().service, cert: { state: "uncertified" } };
    const noOps = { ...uncert, protocol: { v: 1, ops: [] } };
    // Each row wins over every row below it.
    const rows: [StatusFacts, string][] = [
      [ok({ online: false, status: old }), "offline"],
      [ok({ profileKnown: false, status: old }), "update-plugin"],
      [ok({ status: { ...old, state: "stopped" }, service: noOps }), "last-heard"],
      [ok({ status: { state: "stopped" }, service: noOps }), "stopped"],
      [ok({ status: { state: "paused" }, service: noOps }), "paused"],
      [ok({ service: noOps, binding: { ...ok().binding, state: "frozen" } }), "uncertified"],
      [
        ok({ service: { ...noOps, cert: { state: "certified" } }, binding: { state: "x" } }),
        "update-plugin",
      ],
      [
        ok({
          service: { ...noOps, cert: { state: "certified" } },
          binding: { state: "turning-on" },
        }),
        "update-bridge",
      ],
      [ok({ status: { state: "reconnecting" }, binding: { state: "turning-on" } }), "finishing"],
      [ok({ status: { state: "reconnecting" } }), "reconnecting"],
      [ok({ status: { state: "reconnecting" }, binding: { state: "off" } }), "off"],
      [ok({ binding: { state: "needs-answer" } }), "needs-answer"],
      [ok({ binding: { ...ok().binding, refused: 1, pending: { toApple: 3 } } }), "partly-synced"],
      [ok({ binding: { ...ok().binding, pending: { toApple: 200, toLfcp: 50 } } }), "syncing"],
      [ok(), "up-to-date"],
    ];
    for (const [f, kind] of rows) expect(statusLine(f).kind, kind).toBe(kind);
    const syncing = ok({ binding: { ...ok().binding, pending: { toApple: 200, toLfcp: 50 } } });
    expect(statusLine(syncing).text).toBe("Syncing… · 250 changes");
  });
});

const PREVIEW: ControlPreview = {
  id: "p1",
  planHash: "h1",
  filter: "default",
  list: "LFCP · Work",
  items: ["Buy milk", "Call Sam"],
  counts: {
    included: 12,
    excluded: 16,
    assigned_to_others: 4,
    unassigned_no_due: 3,
    done: 9,
    deleted: 0,
  },
  excluded: [{ reason: "done", title: "Pay rent" }],
  turnOn: true,
};

describe("previewView", () => {
  it("words the counts, the QB10 filter and the exclusion reasons (U П2)", () => {
    const v = previewView({ section: "Work", preview: PREVIEW });
    expect(v.title).toBe("Show “Work” in Reminders?");
    expect(v.added).toBe("12 tasks will be added to the list “LFCP · Work”.");
    expect(v.notAdded).toBe(
      "Not added: 9 completed · 4 assigned to others · 3 unassigned without a due date.",
    );
    expect(v.filterLabel).toBe("Assigned to me, plus unassigned tasks with a due date");
    expect(v.filters.map((f) => f.label)).toEqual([
      "Assigned to me, plus unassigned tasks with a due date",
      "Assigned to me",
      "All tasks",
    ]);
    expect(v.examples).toEqual(["Buy milk", "Call Sam", "Pay rent"]);
    expect(v.turnOn).toBe(true);
    expect(v.oldList).toBeUndefined();
  });

  it("takes C's label for a reason this plugin does not know", () => {
    const p = {
      ...PREVIEW,
      counts: { included: 1, archived: 2 },
      labels: { archived: "Archived" },
    };
    expect(previewView({ section: "Work", preview: p }).notAdded).toBe("Not added: 2 archived.");
  });

  it("names the old list when the section moves to a new one (U П2, E26 №6)", () => {
    const preview = { ...PREVIEW, list: "LFCP · Work 3" };
    const v = previewView({ section: "Work", preview, previousList: "LFCP · Work 2" });
    expect(v.added).toBe("12 tasks will be added to a new list “LFCP · Work 3”.");
    expect(v.oldList).toBe(
      "The old list “LFCP · Work 2” stays as it is: its reminders no longer update; their alarms still fire.",
    );
  });

  it("names no old list when the section's earlier list is not known", () => {
    const v = previewView({ section: "Work", preview: { ...PREVIEW, list: "LFCP · Work 2" } });
    expect(v.added).toBe("12 tasks will be added to a new list “LFCP · Work 2”.");
    expect(v.oldList).toBeUndefined();
  });

  it("offers no Turn on on an uncertified macOS, with either wording", () => {
    const service = { macos: "26.3", cert: { state: "uncertified" } };
    const v = previewView({ section: "Work", preview: { ...PREVIEW, turnOn: false }, service });
    expect(v.turnOn).toBe(false);
    expect(v.blocked).toBe(
      "We haven't checked macOS 26.3 yet. We check new macOS versions once our test Macs get them; until then nothing is changed in Reminders.",
    );
    const beta = { ...service, cert: { state: "uncertified", relation: "untested" } };
    expect(previewView({ section: "Work", preview: PREVIEW, service: beta }).blocked).toBe(
      "This macOS version isn't in our checks. Updating macOS may help.",
    );
  });

  it("offers no Turn on when the bridge does not run it (A§3.5a)", () => {
    const v = previewView({
      section: "Work",
      preview: PREVIEW,
      service: { label: "MacBook Air" },
      canTurnOn: false,
    });
    expect(v.blocked).toBe(
      "Update LFCP Bridge on MacBook Air to use this (menu → Check for Updates…)",
    );
  });
});

describe("the other П2 texts", () => {
  it("words the drift of a Turn on", () => {
    expect(changedText(3)).toBe("The tasks changed since you looked: +3 tasks.");
    expect(changedText(-1)).toBe("The tasks changed since you looked: -1 task.");
    expect(changedText(0)).toBe("The tasks changed since you looked.");
  });

  it("words the now-syncs card and the Active list line", () => {
    expect(nowSyncsCard("Work", "LFCP · Work 2", "LFCP · Work")).toEqual({
      text: "“Work” now syncs to “LFCP · Work 2”. The old list “LFCP · Work” no longer updates. When you don't need it, delete it in Reminders (open Reminders → right-click “LFCP · Work” → Delete). Until then its alarms still fire.",
      activeList: "Active list: LFCP · Work 2",
    });
  });
});

describe("rosterMac", () => {
  it("reads the Mac out of C's roster name (A§3.5a)", () => {
    expect(rosterMac("Reminders bridge · MacBook Air (needs Shared Tasks 0.8)")).toBe(
      "MacBook Air",
    );
    expect(rosterMac("Reminders bridge · Studio")).toBe("Studio");
    expect(rosterMac("Reminders bridge · ")).toBeUndefined();
  });
});

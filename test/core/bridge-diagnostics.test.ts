// LFCP-02-065, MVP 0.6 A§11: the plugin's report holds only codes and counts
// from the control Resource C: no Mac name, list name, section title, task
// text, preview item or event detail, whatever C carries.

import { describe, expect, it } from "vitest";
import { diagnosticReport } from "../../src/core/diagnostics";
import { collectDiagnostics } from "../../src/core/diagnostics-collect";
import { bridgeFacts } from "../../src/core/reminders/bridge-diagnostics";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const CANARIES = [
  "Private mac name 7e1f",
  "Private list name 7e1f",
  "Private note text 7e1f",
  "Private section title 7e1f",
  "Private event detail 7e1f",
  "Private excluded title 7e1f",
];

const state = {
  service: {
    label: "Private mac name 7e1f",
    macos: "15.2",
    protocol: { v: 1 },
    cert: { state: "certified" },
  },
  status: { state: "running", heartbeatAt: "2026-12-01T11:50:00Z" },
  bindings: {
    a: {
      state: "active",
      list: "Private list name 7e1f",
      pending: { toApple: 2, toLfcp: 1 },
      refused: 1,
      unconfirmed: 2,
      needsAttention: { code: "list_missing" },
      lifecycle: { op: "turn-off", phase: "waiting" },
      preview: {
        id: "p",
        planHash: "h",
        filter: "Private note text 7e1f",
        list: "Private list name 7e1f",
        items: ["Private note text 7e1f"],
        excluded: [{ reason: "x", title: "Private excluded title 7e1f" }],
      },
    },
    b: { state: "active", pending: { toApple: 1 } },
    c: { state: "Private section title 7e1f" },
  },
  events: {
    r1: {
      state: "applied",
      detail: "Private event detail 7e1f",
      code: "Private event detail 7e1f",
    },
    r2: { state: "failed", detail: "Private event detail 7e1f" },
  },
};

describe("the bridge in the diagnostics report", () => {
  it("counts C's facts", () => {
    const f = bridgeFacts(state, NOW);
    expect(f).toMatchObject({
      macos: "15.2",
      protocol: 1,
      certification: "certified",
      state: "running",
      heartbeatAgeMinutes: 10,
      pendingToApple: 3,
      pendingToLfcp: 1,
      refused: 1,
      unconfirmed: 2,
      attention: { list_missing: 1 },
      lifecycle: { "turn-off:waiting": 1 },
      requests: { applied: 1, failed: 1 },
    });
    expect(f.bindings.active).toBe(2);
  });

  it("holds no name, title, list or text of C, by default or detailed", async () => {
    const input = await collectDiagnostics({
      runtime: null,
      collab: null,
      sections: null,
      bridge: async () => state,
      events: [],
      plugin: "0.8.0",
      obsidian: "1.13.4",
      platform: "desktop-macos",
      needsRestart: false,
      now: () => NOW,
    });
    for (const detailed of [false, true]) {
      const text = diagnosticReport(input, detailed);
      for (const c of CANARIES) expect(text).not.toContain(c);
      expect(text).toContain("Reminders bridge:");
      expect(text).toContain("macOS 15.2 · protocol 1 · certification certified · state running");
      expect(text).toContain("last heartbeat 10 min ago");
      expect(text).toContain("needs attention: list_missing 1");
      expect(text).toContain("pending to Apple 3 · pending to LFCP 1 · refused 1 · unconfirmed 2");
      expect(text).toContain("(text) 1");
    }
  });

  it("has no bridge section when none is connected or C cannot be read", async () => {
    for (const bridge of [
      null,
      async () => undefined,
      async () => Promise.reject(new Error("x")),
    ]) {
      const input = await collectDiagnostics({
        runtime: null,
        collab: null,
        sections: null,
        bridge,
        events: [],
        plugin: "0.8.0",
        obsidian: "1.13.4",
        platform: "desktop-macos",
        needsRestart: false,
      });
      expect(diagnosticReport(input, false)).not.toContain("Reminders bridge");
    }
  });
});

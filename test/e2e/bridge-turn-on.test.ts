// L2 (MVP 0.6 TESTING.md; E-025a): the plugin core against the real LFCP Bridge host. The host is
// openlfcp/bridge's test host at the commit in bridge.lock (scripts/bridge-test-host.mjs packs it),
// on its fake Reminders account (FakeTransport), started as a child process against the reference
// server. The plugin (DeviceService, no Obsidian UI) connects the bridge ("Connect Apple
// Reminders": the link over IPC openURL, the code compared, [Yes]), pairs section X through C
// (SectionPairings), asks for its preview and turns it on with the preview's previewId and
// planHash (SectionDriver); the host applies it and the binding is on, nothing pending. After the
// host's first clean full pass the section reads "Up to date".
//
// Skipped without the reference server (live-server.ts) or without the packed host; with
// LFCP_REQUIRE_BRIDGE=1 a missing or stale pack is an error (the CI job "l2-bridge").

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateObjectId, type ResourceId, toBase64url } from "@openlfcp/core";
import { afterEach, expect, it, vi } from "vitest";
import { packDir, packMismatch, readLock } from "../../scripts/bridge-test-host.mjs";
import type { SectionPanel } from "../../src/core/reminders/section-driver";
import { newSectionTask } from "../../src/core/sections/task-fields";
import { type Host, startHost } from "../support/bridge-host";
import { sleep } from "../support/lfcp-env";
import { type LiveDevices, until, LiveDevices as World } from "../support/live-devices";
import { type LiveServer, liveSkipReason, startLiveServer } from "../support/live-server";

vi.setConfig({ testTimeout: 480_000, hookTimeout: 60_000 });

const PACK = packDir();
const stale = packMismatch(PACK, readLock());
if (stale !== null && process.env.LFCP_REQUIRE_BRIDGE === "1")
  throw new Error(`LFCP_REQUIRE_BRIDGE=1: ${stale}`);
if (stale !== null) console.warn(`bridge L2 skipped: ${stale}`);
const skip = stale ?? liveSkipReason();

let server: LiveServer | undefined;
let world: LiveDevices | undefined;
let host: Host | undefined;
let dir = "";

afterEach(async () => {
  await host?.stop();
  await world?.stop();
  await server?.stop();
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
  host = undefined;
  world = undefined;
  server = undefined;
  dir = "";
});

it("previews a section and turns it on with its planHash: the host accepts it", async (ctx) => {
  if (skip !== null) ctx.skip(`bridge L2: ${skip}`);
  dir = mkdtempSync(join(tmpdir(), "lfcp-obsidian-bridge-l2-"));
  server = await startLiveServer();
  world = new World(server.url);
  const mac = await world.installation("Mac");
  const X = await mac.section("Work");
  const status = mac.runtime.status;
  if (status.kind !== "ready") throw new Error(status.kind);
  const sectionId = mac.runtime.sectionProfile(X)?.replica.validate().sectionId;
  if (sectionId === undefined) throw new Error("no section");
  let after: string | null = null;
  for (const line of ["- [ ] Buy milk", "- [ ] Call Sam"]) {
    const id = generateObjectId();
    const task = newSectionTask(line, status.principalId, id);
    await mac.runtime.commitSection(
      X,
      [{ intent: "task.create_in_section", task, parent: sectionId, after }],
      { operationId: crypto.randomUUID() },
    );
    after = id;
  }

  host = startHost(server.url, dir);
  const h = host;
  const ready = await until(
    `the host's ready line (stderr: ${h.stderr()})`,
    () => h.lines.find((l) => l.type === "test-host-ready"),
    60_000,
  );
  expect(ready).toMatchObject({ server: server.url, gate: "certified" });

  // A tick before the bridge is connected (the plugin ticks from its start): its C is not in the
  // roster yet, and the later ticks must still find it (svc-31).
  await mac.service.bridgeRevocations().tick();

  // "Connect Apple Reminders": the link to the app over IPC, the code compared, [Yes].
  const connect = mac.service.connector();
  const attempt = await connect.start("Vault", "MacBook Air");
  const link = await connect.link();
  if (link === null) throw new Error("no link");
  h.send({ id: "1", cmd: "openURL", url: link });
  const code = await until(
    "the host's pairing code",
    () => h.lines.find((l) => l.type === "pairing" && l.state === "code")?.code,
    60_000,
  );
  await connect.callback({ event: "request-ready", attempt: attempt.id, vault: "Vault" });
  expect((await connect.attempt())?.state).toBe("confirm-code");
  expect(connect.code()).toBe(code);
  await connect.confirm(true);
  await until(
    "the bridge's service in C",
    async () => {
      const a = await connect.tick();
      if (a === undefined || a.state === "failed") throw new Error(JSON.stringify(a));
      return a.state === "ready" || (await sleep(250), false);
    },
    120_000,
  );
  const C = Uint8Array.from(Buffer.from(attempt.c, "hex")) as ResourceId;

  // "Show in Reminders": X paired through C, then its preview.
  const driver = mac.service.sectionDriver();
  const pairings = mac.service.sectionPairings();
  // "All tasks": the default filter leaves out unassigned tasks without a due date.
  const started = await driver.toggle(C, X, "all");
  expect(started?.kind).toBe("started");
  const panel = (want: SectionPanel["kind"], what: string, ms = 180_000) =>
    until(
      what,
      async () => {
        await pairings.tick();
        await driver.sync(C, X);
        const v = await driver.view(C, X, { section: "Work", online: true });
        if (v.kind === "failed") throw new Error(`${what}: ${v.message}`);
        return v.kind === want ? v : (await sleep(250), undefined);
      },
      ms,
    );
  const shown = await panel("preview", "the preview");
  if (shown.kind !== "preview") throw new Error(shown.kind);
  expect(shown.view).toMatchObject({
    added: "2 tasks will be added to the list “LFCP · Work”.",
    examples: ["Buy milk", "Call Sam"],
    filter: "all",
    turnOn: true,
  });
  expect(shown.view.planHash).not.toBe("");

  // [Turn on]: exactly the preview shown, by its previewId and planHash.
  expect(await driver.turnOn(C, X, "Work", shown.view)).toEqual({ kind: "sent" });
  const port = await mac.service.controlPort(attempt.c);
  if (port === undefined) throw new Error("C not open");
  const ref = toBase64url(X);
  const [rid, request] =
    Object.entries(port.state()?.requests ?? {}).find(
      ([, r]) => r.op === "turn-on" && r.binding === ref,
    ) ?? [];
  if (rid === undefined) throw new Error("no turn-on request in C");
  expect(request?.args).toEqual({
    previewId: shown.view.previewId,
    planHash: shown.view.planHash,
  });

  // The host accepts it: the request applied, the binding on with its list, nothing pending.
  type CState = {
    events?: Record<string, { state?: string }>;
    bindings?: Record<string, Record<string, unknown>>;
    approvals?: Record<string, { role?: string; revoked?: unknown }>;
  };
  const done = await panel("status", "the section on");
  const binding = await until(
    "the turn-on applied",
    async () => {
      await driver.sync(C, X);
      const c = port.state() as CState;
      return c.events?.[rid]?.state === "applied"
        ? c.bindings?.[ref]
        : (await sleep(250), undefined);
    },
    180_000,
  );
  expect(binding).toMatchObject({
    state: "on",
    list: "LFCP · Work",
    filter: "all",
    pending: { toApple: 0, toLfcp: 0 },
  });
  // "Up to date": the host's first clean full pass after the turn-on records the binding's
  // lastCompleteCheckAt in C, and the section's line reads "Up to date".
  const upToDate = await until(
    "the section up to date",
    async () => {
      await driver.sync(C, X);
      const v = await driver.view(C, X, { section: "Work", online: true });
      if (v.kind === "failed") throw new Error(`the section up to date: ${v.message}`);
      return v.kind === "status" && v.line.kind === "up-to-date"
        ? v
        : (await sleep(250), undefined);
    },
    180_000,
  );
  expect(upToDate).toMatchObject({ kind: done.kind, line: { kind: "up-to-date" } });
  expect((port.state() as CState).bindings?.[ref]?.lastCompleteCheckAt).toBeDefined();

  // Turn off (E-034): the bridge holds the section, the row reads Off with its list kept.
  const wait = async (
    what: string,
    pick: (v: Awaited<ReturnType<typeof driver.view>>) => unknown,
  ) => {
    let last = "";
    try {
      return await until(
        what,
        async () => {
          await driver.sync(C, X);
          const v = await driver.view(C, X, { section: "Work", online: true });
          if (v.kind === "failed") throw new Error(`${what}: ${v.message}`);
          last = JSON.stringify({
            v,
            c: (port.state() as CState).bindings?.[ref],
            req: (port.state() as { requests?: unknown }).requests,
            ev: (port.state() as CState).events,
          });
          return pick(v) ? v : (await sleep(250), undefined);
        },
        60_000,
      );
    } catch (e) {
      throw new Error(
        `${(e as Error).message}; last: ${last}; host stderr: ${h.stderr().slice(-1500)}`,
      );
    }
  };
  expect(upToDate.kind === "status" && upToDate.controls).toMatchObject({ toggle: "on" });
  expect(await driver.turnOff(C, X)).toBe(true);
  const off = await wait(
    "the section off",
    (v) => v.kind === "status" && v.line.kind === "off" && v.controls.toggle === "off",
  );
  expect(off.kind === "status" && off.controls).toMatchObject({
    toggle: "off",
    remove: true,
    note: expect.stringContaining("their alarms still fire"),
  });
  expect((port.state() as CState).bindings?.[ref]).toMatchObject({ list: "LFCP · Work" });

  // Turn on again: the same list, no preview, no pairing.
  expect(await driver.turnOnAgain(C, X)).toBe(true);
  await wait(
    "the section on again",
    (v) => v.kind === "status" && v.line.kind !== "off" && v.controls.toggle === "on",
  );

  // Remove (E-034): nothing is unresolved, so the bridge applies it. The section's approval is
  // revoked by the plugin after (A§5.3, E-024), not here: the row waits for it, locked.
  expect(await driver.remove(C, X)).toBe(true);
  const removed = await wait(
    "the section removal finishing",
    (v) =>
      v.kind === "status" &&
      v.controls.toggle === "locked" &&
      (v.controls.notice?.text.includes("Finishing removal") ?? false),
  );
  expect(removed).toMatchObject({ kind: "status" });
  // C.lifecycle names the removed binding and its generation: the revocation of the section's
  // Principal is the plugin's (A§5.3, E-024).
  expect((port.state() as { lifecycle?: unknown }).lifecycle).toMatchObject({
    op: "remove",
    bindings: [{ binding: ref }],
  });

  // The plugin's next ticks act on that lifecycle (A§5.3 (b)): the section's approval is revoked
  // in I and in C, or the SDK's refusal is journaled with its reason (svc-31).
  const revocations = mac.service.bridgeRevocations();
  const cHex = Buffer.from(C).toString("hex");
  const sectionRef = Object.entries((port.state() as CState).approvals ?? {}).find(
    ([, a]) => a.role === "section" && !a.revoked,
  )?.[0];
  expect(sectionRef).toBeDefined();
  let refusal = "";
  await until(
    "the section's approval revoked",
    async () => {
      await revocations.tick();
      await driver.sync(C, X);
      refusal = (await revocations.refusals(cHex)).map((r) => `${r.ref}: ${r.reason}`).join("; ");
      return (
        (port.state() as CState).approvals?.[sectionRef as string]?.revoked === true ||
        refusal !== "" ||
        (await sleep(500), false)
      );
    },
    60_000,
  );
  expect(refusal).toBe("");
  expect((port.state() as CState).approvals?.[sectionRef as string]?.revoked).toBe(true);

  // SIGTERM: the host exits 0 and leaves nothing outside its state directory.
  expect(await h.stop()).toEqual({ code: 0, signal: null });
  expect(readdirSync(join(dir, "home"))).toEqual([]);
  expect(readdirSync(join(dir, "tmp"))).toEqual([]);
});

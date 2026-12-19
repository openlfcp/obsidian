// L2 (MVP 0.6 TESTING.md; E-026): the plugin's question cards against the real LFCP Bridge host.
// The host is openlfcp/bridge's test host at the commit in bridge.lock (scripts/bridge-test-host.mjs),
// connected to the Mac's plugin through C as in bridge-turn-on.test.ts. `test-host.raise-hold` makes
// the host publish a real A§7.2 question in C.questions; the plugin (SectionQuestions) shows its card
// and answers through C, and the host's own arbitration decides the outcome:
//   - two answers to one question (the plugin's, and a second device's) give one applied and one
//     rejected{already_answered}; the card ends as one "Done";
//   - an answer to a question whose held set has since changed is rejected{snapshot_changed}, and the
//     plugin shows the new question.
// The second device is a separate plugin installation, paired with the Mac. As the bridge's
// docs/devel/test-host.md ("Opening C as a plugin device") says, it opens C only once the root of C
// (the Mac) has registered it there (a DEVICE_GRANT and a key package, sent): the Mac's upkeep and
// "Send keys again" do that, and the second device's own upkeep then syncs C and opens it. Each device
// answers from its own writer, so the two answers have their own ids and operation keys.
//
// Skipped without the reference server or the packed host; with LFCP_REQUIRE_BRIDGE=1 a missing or
// stale pack is an error (the CI job "l2-bridge").

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionNetwork, fetchDeks, loadControlChain, syncChain } from "@openlfcp/client";
import type { ResourceId } from "@openlfcp/core";
import { afterEach, expect, it, vi } from "vitest";
import { packDir, packMismatch, readLock } from "../../scripts/bridge-test-host.mjs";
import { type Host, startHost } from "../support/bridge-host";
import { sleep } from "../support/lfcp-env";
import {
  type LiveDevices,
  type LiveInstallation,
  pairDevice,
  until,
  LiveDevices as World,
} from "../support/live-devices";
import { type LiveServer, liveSkipReason, startLiveServer } from "../support/live-server";

vi.setConfig({ testTimeout: 480_000, hookTimeout: 60_000 });

const stale = packMismatch(packDir(), readLock());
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

type CState = {
  events?: Record<string, { state?: string; code?: string }>;
  questions?: Record<string, { snapshotHash: string; resolved?: unknown; superseded?: unknown }>;
};

it("two answers give one applied; a stale answer gives a new question", async (ctx) => {
  if (skip !== null) ctx.skip(`bridge L2: ${skip}`);
  dir = mkdtempSync(join(tmpdir(), "lfcp-obsidian-bridge-q-"));
  server = await startLiveServer();
  world = new World(server.url);
  const mac = await world.installation("Mac");
  const phone = await world.installation("Phone");
  const X = await mac.section("Work");

  host = startHost(server.url, dir);
  const h = host;
  await until(
    `the host's ready line (stderr: ${h.stderr()})`,
    () => h.lines.find((l) => l.type === "test-host-ready"),
    60_000,
  );
  const connect = mac.service.connector();
  const attempt = await connect.start("Vault", "MacBook Air");
  const link = await connect.link();
  if (link === null) throw new Error("no link");
  h.send({ id: "1", cmd: "openURL", url: link });
  await until(
    "the host's pairing code",
    () => h.lines.find((l) => l.type === "pairing" && l.state === "code")?.code,
    60_000,
  );
  await connect.callback({ event: "request-ready", attempt: attempt.id, vault: "Vault" });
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
  const port = await mac.service.controlPort(attempt.c);
  if (port === undefined) throw new Error("C not open");
  // The second device: paired with the Mac, registered in C by the Mac's upkeep (§7.4), then it
  // opens C by its own upkeep.
  // What the doc names: the device syncs C's chain and fetches its keys with its own keys.
  const syncOn = async (who: LiveInstallation): Promise<string> => {
    const c = who.runtime.collaborationContext();
    if (c === null) return "no context";
    try {
      const net = connectionNetwork({ now: c.now, webSocket: who.network.factory });
      const ch = await net.connect(c.principal.signer, who.url);
      try {
        const synced = await syncChain(c.storage, ch, C);
        await fetchDeks(c.storage, c.secrets, ch, synced, {
          signer: c.principal.signer,
          agreement: c.principal.agreement,
        });
      } finally {
        ch.close();
      }
      return `opened: ${await who.runtime.openControl?.(C, who.url)}`;
    } catch (e) {
      return `${(e as Error).name}: ${(e as Error).message}`;
    }
  };
  await pairDevice(mac, phone, "full");
  let last = "";
  await until(
    "C open on the second device",
    async () => {
      const m = await mac.service.upkeep(true);
      const keys = await mac.service.resendKeys(phone.me, "Phone");
      const u = await phone.service.upkeep(true);
      const chainOf = async (who: LiveInstallation) => {
        const st = who.runtime.storage;
        const ch = st === null ? undefined : await loadControlChain(st, C);
        return ch?.kind === "linear"
          ? {
              seq: String(ch.state.seq),
              devices: [...ch.state.devices.keys()].length,
              has: ch.state.devices.has(phone.me),
            }
          : (ch?.kind ?? "none");
      };
      last = JSON.stringify({
        mac: m.issues,
        keys,
        own: u.issues,
        macChain: await chainOf(mac),
        phoneChain: await chainOf(phone),
        sync: await syncOn(phone),
        macDeks: await mac.runtime.storage?.outbound.list(C).then((l) => l.length),
      });
      if (phone.runtime.controlPort?.(C) !== undefined) return true;
      return await sleep(1000), false;
    },
    120_000,
  ).catch((e) => {
    throw new Error(`${(e as Error).message}; last: ${last}`);
  });
  const questions = mac.service.sectionQuestions();
  const phoneQuestions = phone.service.sectionQuestions();
  const state = () => port.state() as CState;

  let n = 0;
  const raise = async (titles: string[]) => {
    const id = `raise-${++n}`;
    h.send({ id, cmd: "test-host.raise-hold", section: Buffer.from(X).toString("hex"), titles });
    const r = await until(
      `the reply to ${id}`,
      () => h.lines.find((l) => l.type === "reply" && l.id === id),
      30_000,
    );
    expect(r).toMatchObject({ ok: true });
  };
  const card = (want?: string) =>
    until(
      "the question card",
      async () => {
        await questions.flush(C, X);
        const v = await questions.view(C, X, { section: "Work" });
        return v.card !== undefined && (want === undefined || v.card.qid !== want)
          ? v
          : (await sleep(300), undefined);
      },
      60_000,
    );
  const outcome = (aid: string) =>
    until(
      `the outcome of ${aid}`,
      async () => {
        const e = state().events?.[aid];
        return e?.state === "applied" || e?.state === "rejected"
          ? e
          : (await sleep(250), undefined);
      },
      60_000,
    );

  // One question: the plugin's card, and its text from the U П3 table.
  await raise(["Buy milk", "Call Ann", "Pay rent", "Water plants"]);
  const first = (await card()).card;
  if (first === undefined) throw new Error("no card");
  expect(first.text).toContain("4 reminders were deleted");

  // Two devices answer it, each through its own writer: the Mac's plugin and the second device.
  await Promise.all([
    questions.answer(C, X, first, "accept"),
    phoneQuestions.answer(C, X, first, "accept"),
  ]);
  const answered = () =>
    Object.values(state().events ?? {}).filter(
      (e) => e.state === "applied" || e.code === "already_answered",
    );
  await until("both answers decided", () => (answered().length >= 2 ? true : undefined), 60_000);
  await until(
    "the question resolved",
    () => (state().questions?.[first.qid]?.resolved !== undefined ? true : undefined),
    60_000,
  );
  const events = answered();
  expect(events.filter((e) => e.state === "applied")).toHaveLength(1);
  expect(events.filter((e) => e.code === "already_answered")).toHaveLength(1);
  const done = await until(
    "the card is done",
    async () => {
      await questions.flush(C, X);
      const v = await questions.view(C, X, { section: "Work" });
      return v.card === undefined && v.lines.length > 0 ? v : (await sleep(300), undefined);
    },
    60_000,
  );
  expect(done.lines).toHaveLength(1);

  // A stale answer: the held set changes under the second question.
  await raise(["Buy milk", "Call Ann", "Pay rent", "Water plants"]);
  const second = (await card(first.qid)).card;
  if (second === undefined) throw new Error("no second card");
  await raise(["Walk dog", "Feed cat", "Read book", "Fix bike", "Mail letter"]);
  await questions.answer(C, X, second, "accept");
  const again = await until(
    "the new question after the stale answer",
    async () => {
      await questions.flush(C, X);
      const v = await questions.view(C, X, { section: "Work" });
      return v.card !== undefined && v.card.qid !== second.qid && v.card.qid !== first.qid
        ? v
        : (await sleep(300), undefined);
    },
    60_000,
  );
  expect(again.card?.text).toContain("5 reminders were deleted");
  expect(again.lines.map((l) => l.text)).toContain("Things changed — here's the updated question.");
});

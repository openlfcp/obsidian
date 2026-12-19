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
// (the Mac) has registered it there (a DEVICE_GRANT and a key package, sent); the test does that by
// hand, and the second device's own upkeep then syncs C's chain and key and opens C. Each device
// answers from its own writer, so the two answers have their own ids and operation keys.
//
// Skipped without the reference server or the packed host; with LFCP_REQUIRE_BRIDGE=1 a missing or
// stale pack is an error (the CI job "l2-bridge").

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dekResolver,
  leafPayload,
  loadControlChain,
  queueControlRecord,
  queueKeyPackage,
  signChain,
} from "@openlfcp/client";
import { dataEpoch, type ResourceId } from "@openlfcp/core";
import { DEVICE_KIND, sealKeyPackage, signControlRecord } from "@openlfcp/wire";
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

/** The Mac, the root of C, registers `other` in C: a DEVICE_GRANT and a key package, sent. */
async function registerInC(mac: LiveInstallation, other: LiveInstallation, C: ResourceId) {
  const own = mac.runtime.collaborationContext();
  const theirs = other.runtime.collaborationContext();
  if (own === null || theirs === null) throw new Error("no collaboration context");
  const chain = await loadControlChain(own.storage, C);
  if (chain?.kind !== "linear") throw new Error("the Mac has no chain of C");
  const dek = await dekResolver(own.storage, own.secrets, C)(chain.state.epoch.epoch);
  if (dek === undefined) throw new Error("the Mac has no key of C");
  const signer = own.principal.signer;
  const root = own.principal.id;
  const cert = signChain(
    chain.state,
    signer,
    leafPayload(root, theirs.principal.signer.descriptor, DEVICE_KIND.PERSONAL, [1n, 2n, 3n], []),
  );
  const grant = signControlRecord(
    { resourceId: C, controlSeq: chain.state.seq + 1n, prevControlId: chain.state.head },
    { type: "DEVICE_GRANT", root, chain: cert },
    signer,
  );
  await queueControlRecord(own.storage, grant.bytes);
  const kp = await sealKeyPackage({
    resourceId: C,
    epoch: dataEpoch(0n),
    controlHead: grant.recordId,
    recipient: theirs.principal.signer.descriptor,
    dek,
    signer,
  });
  await queueKeyPackage(own.storage, kp.bytes);
  await until(
    "the Mac sent the grant",
    async () =>
      (await own.storage.outbound.list(C)).length === 0 ? true : (await sleep(100), false),
    60_000,
  );
}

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
  // The second device: paired with the Mac, registered in C by it, then opens C by its own upkeep.
  await pairDevice(mac, phone, "full");
  await registerInC(mac, phone, C);
  let upkeep = "";
  await until(
    `C open on the second device (${upkeep})`,
    async () => {
      const u = await phone.service.upkeep(true);
      upkeep = JSON.stringify(u.issues);
      return phone.runtime.controlPort?.(C) !== undefined ? true : (await sleep(500), false);
    },
    120_000,
  );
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

// E-026 against the reference server (A§3.4, A§7.2; SERVICE-CONTROL-PROFILE-01 §6): a real C with
// the plugin on the Mac (a second device's answer is written into C beside it) and the bridge's base installation as the writer of the
// service side. The bridge asks a question of section X. Both devices answer it; the bridge's side
// (played here: its arbitration is the bridge's own, tested in openlfcp/bridge) applies the first
// and refuses the second with already_answered. Each device's card ends the same: one "Done". A
// later question whose snapshot changed gives a stale answer and a new question as the card.

import {
  connectionNetwork,
  createServiceControl,
  type IdentityFlowOptions,
  requestPairing,
} from "@openlfcp/client";
import { type ResourceId, toBase64url } from "@openlfcp/core";
import { afterEach, expect, it, vi } from "vitest";
import { identityDocument } from "../../../src/core/identity/document";
import type { DeviceService } from "../../../src/core/identity/service";
import { sleep } from "../../support/lfcp-env";
import {
  type LiveDevices,
  type LiveInstallation,
  until,
  LiveDevices as World,
} from "../../support/live-devices";
import { type LiveServer, liveSkipReason, startLiveServer } from "../../support/live-server";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

const skip = liveSkipReason();
let server: LiveServer | undefined;
let world: LiveDevices | undefined;

afterEach(async () => {
  await world?.stop();
  await server?.stop();
  world = undefined;
  server = undefined;
});

function flowOf(i: LiveInstallation): IdentityFlowOptions {
  const c = i.runtime.collaborationContext();
  if (c === null) throw new Error(`${i.name} is not ready`);
  return {
    installation: { signer: c.principal.signer, agreement: c.principal.agreement },
    storage: c.storage,
    secrets: c.secrets,
    network: connectionNetwork({
      now: c.now,
      ...(c.webSocket === undefined ? {} : { webSocket: c.webSocket }),
      timeout: () => sleep(15_000),
    }),
    now: c.now,
    document: identityDocument,
  };
}

/** What C holds of the bridge's side, as the bridge's port reads it. */
interface Held {
  answers?: Record<string, { qid: string; choice: string; at: string }>;
  events?: Record<string, { state: string }>;
}

const iso = () => new Date().toISOString();

it("an answer from two devices gives one applied; a stale answer gives a new question", async (ctx) => {
  if (skip !== null) ctx.skip(`no reference server: ${skip}`);
  server = await startLiveServer();
  world = new World(server.url);
  const mac = await world.installation("Mac");
  const X = await mac.section("Work");
  const ref = toBase64url(X);

  // C, its first change, and the bridge's base installation approved with it (E-022c).
  const session = await mac.service.startSession("Mac");
  if (session.kind !== "link" || session.result.kind !== "created")
    throw new Error(JSON.stringify(session));
  const f = flowOf(mac);
  const created = await createServiceControl({ ...f, url: server.url, mac: "MacBook Air" });
  if (created.kind !== "created") throw new Error(JSON.stringify(created));
  const C: ResourceId = created.resource;
  expect(await mac.runtime.openControl(C, server.url)).toBe(true);
  const macPort = mac.runtime.controlPort(C);
  if (macPort === undefined) throw new Error("C not open");
  await until("C LIVE on the Mac", () => mac.runtime.phase(C) === "LIVE" || undefined, 60_000);
  await macPort.commit([created.initialize], `${created.operation}:initialize`);
  const bridge = await world.installation("Bridge");
  const requested = await requestPairing({
    ...flowOf(bridge),
    link: session.result.link,
    label: "MacBook Air",
    kind: 1,
    scope: [C],
  });
  if (requested.kind !== "requested") throw new Error(JSON.stringify(requested));
  const review = (
    await until("the bridge's request", async () => {
      const r = await mac.service.requests(session.session);
      return Array.isArray(r) && r.length > 0 ? r : undefined;
    })
  )[0];
  if (review === undefined) throw new Error("no request");
  let view = await mac.service.approve(review, "service", [C], {
    resource: C,
    origin: created.initialize.attemptId,
  });
  await until(
    "the approval acknowledged",
    async () => {
      if (view.kind === "finish")
        view = await mac.service.finishApproval(view.operation, review.label);
      if (view.kind === "stop" || view.kind === "reconfirm") throw new Error(JSON.stringify(view));
      return view.kind === "done" ? view : (await sleep(500), undefined);
    },
    120_000,
  );

  const portOf = async (i: LiveInstallation) => {
    let last = "";
    return until(
      `C open on ${i.name}`,
      async () => {
        // The Mac registers a device of the person in C (upkeep, §7.4); the device then opens C.
        const m = await mac.service.upkeep(true);
        const u = await i.service.upkeep(true);
        last = JSON.stringify({ mac: m.issues, own: u.issues });
        const p = i.runtime.controlPort?.(C);
        if (p !== undefined) return p;
        if (await i.runtime.openControl?.(C, server?.url ?? "")) return i.runtime.controlPort?.(C);
        console.log(`C not open on ${i.name}: ${last}`);
        return await sleep(1000), undefined;
      },
      120_000,
    );
  };
  await bridge.runtime.openControl?.(C, server.url);
  const bridgePort = await portOf(bridge);
  const held = () => bridgePort.state() as unknown as Held | undefined;
  const put = (intent: Record<string, unknown>) =>
    bridgePort.commit([intent as never], `bridge:${crypto.randomUUID()}`);

  const ask = async (qid: string, hash: string, deleted: number) => {
    const r = await put({
      intent: "question.create",
      qid,
      question: {
        binding: ref,
        generation: 0,
        kind: "unlink-deleted",
        snapshotHash: hash,
        items: [],
        counts: { deleted_in_apple: deleted },
        options: ["accept", "recreate"],
        at: iso(),
      },
    });
    expect(r.kind).not.toBe("rejected");
  };
  const devices: [string, DeviceService][] = [["Mac", mac.service]];
  const card = async (s: DeviceService, want: string) =>
    until(
      `the card ${want}`,
      async () => {
        const p = await s.sectionQuestions().view(C, X, { section: "Work" });
        return p.card?.qid === want ? p : (await sleep(300), undefined);
      },
      90_000,
    );

  // One question, the Mac's card shows it, two answers reach C.
  await ask("q-one", "h1", 4);
  const cards = await Promise.all(devices.map(([, s]) => card(s, "q-one")));
  for (const p of cards) expect(p.card?.text).toContain("4 reminders were deleted");
  await mac.service.sectionQuestions().answer(C, X, { qid: "q-one", snapshotHash: "h1" }, "accept");
  // The other device's answer, as C holds it (this version opens C on the Mac only: a second
  // plugin device does not get C's chain yet, so its answer is committed through the Mac's port).
  expect(
    (
      await macPort.commit(
        [
          {
            intent: "answer.create",
            aid: "other-device-answer",
            answer: { qid: "q-one", snapshotHash: "h1", choice: "recreate", at: iso() },
          },
        ],
        "other-device-answer:answer",
      )
    ).kind,
  ).not.toBe("rejected");
  const answers = await until(
    "both answers in C on the bridge's side",
    () => {
      const a = held()?.answers ?? {};
      return Object.keys(a).length === 2 ? a : undefined;
    },
    90_000,
  );
  // The bridge applies the first and refuses the second (its own arbitration).
  const [first, second] = Object.entries(answers).sort(([, a], [, b]) => a.at.localeCompare(b.at));
  if (first === undefined || second === undefined) throw new Error("two answers");
  await put({ intent: "event.put", id: first[0], state: "applied", at: iso() });
  await put({
    intent: "event.put",
    id: second[0],
    state: "rejected",
    code: "already_answered",
    at: iso(),
  });
  await put({
    intent: "question.resolve",
    qid: "q-one",
    resolved: { answerId: first[0], choice: first[1].choice, at: iso() },
  });
  for (const [name, s] of devices) {
    const p = await until(
      `${name} reads the outcome`,
      async () => {
        await s.sectionQuestions().flush(C, X);
        const v = await s.sectionQuestions().view(C, X, { section: "Work" });
        return v.lines.length > 0 && v.card === undefined ? v : (await sleep(300), undefined);
      },
      90_000,
    );
    expect(p.lines).toHaveLength(1);
  }
  const applied = Object.values(held()?.events ?? {}).filter((e) => e.state === "applied");
  expect(applied).toHaveLength(1);

  // A stale answer: the snapshot changed, the bridge refuses with snapshot_changed and asks again.
  await ask("q-two", "h1", 4);
  await card(mac.service, "q-two");
  await mac.service.sectionQuestions().answer(C, X, { qid: "q-two", snapshotHash: "h1" }, "accept");
  const stale = await until("the stale answer", () => {
    const a = Object.entries(held()?.answers ?? {}).find(
      ([, v]) => (v as { qid: string }).qid === "q-two",
    );
    return a?.[0];
  });
  await put({
    intent: "event.put",
    id: stale,
    state: "rejected",
    code: "snapshot_changed",
    at: iso(),
  });
  await put({ intent: "question.supersede", qid: "q-two", by: "q-three" });
  await ask("q-three", "h2", 3);
  const again = await until(
    "the new question after the stale answer",
    async () => {
      const v = await mac.service.sectionQuestions().view(C, X, { section: "Work" });
      return v.card?.qid === "q-three" ? v : (await sleep(300), undefined);
    },
    90_000,
  );
  expect(again.card?.text).toContain("3 reminders were deleted");
  expect(again.lines.map((l) => l.text)).toContain("Things changed — here's the updated question.");
});

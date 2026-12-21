// E-024 (MVP 0.6 A§5.3, A§6.3, T§3 "отзыв (R2-1)"): the plugin revokes a
// bridge's installation only by an approval record of this C written by
// root/personal that the SDK's checks admit, for a cause (`lifecycle` of
// this C, or the human's Disconnect). The SDK's identity flows run over the
// in-memory coordinator; C is stood in by FakeControl (the host's C, E-030,
// is not merged yet). A real section installation is paired first (E-023).

import { loadControlChain, principalRefOf, requestPairing } from "@openlfcp/client";
import { type PrincipalId, type ResourceId, toBase64url, toHex } from "@openlfcp/core";
import {
  type ControlState,
  decodeControlRecord,
  parsePairingUri,
  revocationOf,
} from "@openlfcp/wire";
import { afterEach, expect, it, vi } from "vitest";
import { SERVICE_CONTROL_PROFILE_ID } from "../../../src/core/collab/profiles";
import {
  BridgeRevocations,
  baseConflict,
  DISCONNECT_WAIT_MS,
  NOT_MANAGING,
  REFUSALS_KEY,
  REVOCATIONS_KEY,
} from "../../../src/core/identity/bridge-revocation";
import { type IdentityFlows, SDK_IDENTITY_FLOWS } from "../../../src/core/identity/flows";
import { SectionPairings } from "../../../src/core/identity/section-pairing";
import { DeviceWorld, type Installation, pair, WORLD_URL } from "../../support/device-world";
import { FakeControl } from "../../support/fake-control";

vi.setConfig({ testTimeout: 30_000 });

let world: DeviceWorld;
let skew = 0;
afterEach(() => {
  skew = 0;
  return world.stop();
});

const idOf = (i: Installation) => {
  const p = i.runtime.collaborationContext()?.principal.signer.descriptor.principalId;
  if (p === undefined) throw new Error("not ready");
  return p;
};
const randomId = () => crypto.getRandomValues(new Uint8Array(32)) as ResourceId;
const flowOf = (a: Installation) => ({ ...world.flowOf(a), now: () => Date.now() + skew });

function pairingsOf(a: Installation, control: FakeControl) {
  return new SectionPairings({
    flows: SDK_IDENTITY_FLOWS,
    flow: () => flowOf(a),
    localState: () => a.runtime.localState,
    control: async () => control,
    identity: async () => {
      const I = await a.service.identity();
      const chain =
        I === undefined ? undefined : await loadControlChain(world.flowOf(a).storage, I);
      if (chain?.kind !== "linear") return null;
      const root = chain.state.owner.principalId;
      return {
        live: 0,
        revoked: (J: PrincipalId) => revocationOf(chain.state, root, J) !== undefined,
      };
    },
    exclusive: (work) => a.service.connector().otherDevice(() => work()),
    reserved: async () => [],
    client: { app: "Shared Tasks 0.8.0", protocol: 1 },
  });
}

function revocationsOf(
  a: Installation,
  controls: readonly FakeControl[],
  flows: Pick<typeof SDK_IDENTITY_FLOWS, "revokeDevice"> = SDK_IDENTITY_FLOWS,
  root?: (s: ControlState) => ControlState,
) {
  return new BridgeRevocations({
    flows,
    flow: () => flowOf(a),
    localState: () => a.runtime.localState,
    controls: async () => controls,
    identity: async () => {
      const I = await a.service.identity();
      const chain =
        I === undefined ? undefined : await loadControlChain(world.flowOf(a).storage, I);
      if (chain?.kind !== "linear") return null;
      return {
        root: chain.state.owner.principalId,
        state: root === undefined ? chain.state : root(chain.state),
      };
    },
    client: { app: "Shared Tasks 0.8.0", protocol: 1 },
  });
}

const service = (who: Installation) => ({ signer: idOf(who), writerClass: "service" as const });

/** The devices revoked in I with reason 0–2 (J's consume, reason 3, is not one). */
const revokedInI = (I: ResourceId): string[] =>
  world.server
    .chain(I)
    .records.map((r) => decodeControlRecord(r.signed.bytes).body)
    .flatMap((b) =>
      b.type === "DEVICE_REVOKE" && b.reason !== 3n ? [toHex(b.device as PrincipalId)] : [],
    );

/** A (root) with a device list, a personal device B, section X, and C. */
async function setup(flows: Partial<IdentityFlows> = {}, C: ResourceId = randomId()) {
  world = new DeviceWorld();
  const a = await world.installation(flows);
  const X = await a.section("Home");
  const Y = await a.section("Work");
  const personal = await a.service.startSession("Mac");
  if (personal.kind !== "link" || personal.result.kind !== "created") throw new Error("no link");
  const b = await world.installation();
  await pair(a, b);
  const I = await a.service.identity();
  if (I === undefined) throw new Error("no device list");
  const control = new FakeControl(C, idOf(a));
  return {
    a,
    b,
    X,
    Y,
    I,
    C,
    control,
    J: parsePairingUri(personal.result.link.reveal()).pairingDevice,
  };
}
type World = Awaited<ReturnType<typeof setup>>;

/** The bridge's section installation D_X of `X`, approved through `control` (E-023). */
async function connect(w: World, control: FakeControl, X: ResourceId = w.X) {
  const pairings = pairingsOf(w.a, control);
  const r = await pairings.start(control.resource, X);
  if (r.kind !== "started") throw new Error(JSON.stringify(r));
  const link = String(control.data.requests[r.pairing.rid]?.args.link);
  const bridge = await world.installation();
  const asked = await requestPairing({
    ...world.flowOf(bridge),
    link,
    label: "MacBook Air",
    kind: 1,
    scope: [X],
  });
  if (asked.kind !== "requested") throw new Error(JSON.stringify(asked));
  await pairings.tick();
  const started = (await pairings.all())[toHex(control.resource)];
  const all = await w.a.service.requests(started?.session ?? "");
  const review = Array.isArray(all) ? all[0] : undefined;
  if (review === undefined) throw new Error("no request under J_X");
  control.put(
    "pairing",
    r.pairing.rid,
    {
      descriptor: review.descriptor,
      principal: review.requestKey,
      fp: review.fingerprint,
    } as never,
    service(bridge),
  );
  const after = (await pairings.tick())[toHex(control.resource)];
  if (after?.state !== "connected") throw new Error(JSON.stringify(after));
  const ref = principalRefOf(idOf(bridge));
  const approval = control.data.approvals[ref];
  if (approval === undefined) throw new Error("no approval");
  return { bridge, ref, generation: approval.generation as number };
}

/** An approval record written by root (as A) naming `P`, outside any real pairing. */
function forged(w: World, control: FakeControl, P: PrincipalId, generation = 1) {
  const ref = principalRefOf(P);
  control.put(
    "approvals",
    ref,
    {
      role: "section",
      resource: toBase64url(w.X),
      principal: ref,
      certDigest: toBase64url(new Uint8Array(32)),
      certId: "x",
      generation,
      origin: "x",
      at: "2026-11-20T00:00:00Z",
      revoked: false,
    } as never,
    { signer: idOf(w.a), writerClass: "root" },
  );
}

const lifecycle = (control: FakeControl, X: ResourceId, generation: number, op = "remove") => {
  control.data.lifecycle = {
    op,
    bindings: [{ binding: toBase64url(X), generation }],
    at: "2026-11-20T00:00:00Z",
  };
};

it("lifecycle remove {X, generation}: only the section's installation is revoked, no cascade", async () => {
  const w = await setup();
  const { bridge, ref, generation } = await connect(w, w.control);
  lifecycle(w.control, w.X, generation);
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
  expect(w.control.data.approvals[ref]?.revoked).toBe(true);
  // A second tick finds nothing more to revoke.
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
  expect(await w.a.runtime.localState.get(REVOCATIONS_KEY)).toEqual({});
});

it("T§3 R2-1: lifecycle naming a personal device, a pairing device, another root → nothing", async () => {
  const w = await setup();
  const stranger = await world.installation();
  forged(w, w.control, idOf(w.b));
  lifecycle(w.control, w.X, 1);
  await revocationsOf(w.a, [w.control]).tick();
  for (const P of [w.J, idOf(stranger), idOf(w.a)]) {
    const other = new FakeControl(randomId(), idOf(w.a));
    forged(w, other, P);
    lifecycle(other, w.X, 1);
    await revocationsOf(w.a, [other]).tick();
  }
  expect(revokedInI(w.I)).toEqual([]);
});

it("T§3 R2-1: a stale generation, another bridge's approval, a service-written approval → nothing", async () => {
  const w = await setup();
  const { generation, bridge } = await connect(w, w.control);
  lifecycle(w.control, w.X, generation + 1);
  // Another bridge's C names X too: the approval is in w.control, not in it.
  const other = new FakeControl(randomId(), idOf(w.a));
  lifecycle(other, w.X, generation);
  await revocationsOf(w.a, [w.control, other]).tick();
  expect(revokedInI(w.I)).toEqual([]);
  // The same approval, had it been written by the service class, is never one either.
  const ref = principalRefOf(idOf(bridge));
  w.control.put("approvals", ref, w.control.data.approvals[ref] as never, service(bridge));
  lifecycle(w.control, w.X, generation);
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([]);
});

it("T§3 R2-1: an installation without an approval record (0.5) is never revoked by lifecycle", async () => {
  const w = await setup();
  const { ref, generation } = await connect(w, w.control);
  delete w.control.data.approvals[ref];
  lifecycle(w.control, w.X, generation, "uninstall");
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([]);
});

it("two base approvals: the conflict is shown and lifecycle is not acted on", async () => {
  const w = await setup();
  const { generation } = await connect(w, w.control);
  for (const P of [idOf(w.b), w.J]) {
    forged(w, w.control, P);
    const r = principalRefOf(P);
    const a = w.control.data.approvals[r];
    if (a !== undefined) {
      a.role = "base";
      a.resource = toBase64url(w.C);
    }
  }
  expect(baseConflict(w.control)).toBe(true);
  lifecycle(w.control, w.X, generation);
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([]);
});

it("Disconnect: remove for each section, then the revocations once applied", async () => {
  const w = await setup();
  const { bridge, ref } = await connect(w, w.control);
  const r = revocationsOf(w.a, [w.control]);
  const d = await r.start(w.control);
  expect(d.state).toBe("removing");
  const rid = d.requests[0]?.rid ?? "";
  expect(w.control.data.requests[rid]).toMatchObject({ op: "remove", binding: toBase64url(w.X) });
  await r.tick();
  expect(revokedInI(w.I)).toEqual([]);
  w.control.put("events", rid, { state: "applied" } as never, service(bridge));
  await r.tick();
  expect((await r.disconnect(toHex(w.C)))?.state).toBe("done");
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
  expect(w.control.data.approvals[ref]?.revoked).toBe(true);
});

it("Disconnect: the Mac does not answer → silent; Disconnect anyway revokes without unbind", async () => {
  const w = await setup();
  const { bridge } = await connect(w, w.control);
  const r = revocationsOf(w.a, [w.control]);
  await r.start(w.control);
  skew = DISCONNECT_WAIT_MS;
  await r.tick();
  expect((await r.disconnect(toHex(w.C)))?.state).toBe("silent");
  expect(revokedInI(w.I)).toEqual([]);
  expect((await r.anyway(w.control))?.state).toBe("done");
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
});

it("an approval.revoke not acknowledged yet is finished on a later tick, with the same at", async () => {
  const w = await setup();
  const { bridge, ref, generation } = await connect(w, w.control);
  lifecycle(w.control, w.X, generation);
  w.control.answer = "queued";
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
  expect(w.control.data.approvals[ref]?.revoked).toBe(false);
  w.control.answer = "acknowledged";
  skew = 60_000;
  // A restart: a new instance reads the journal.
  await revocationsOf(w.a, [w.control]).tick();
  expect(w.control.data.approvals[ref]?.revoked).toBe(true);
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
});

it("Disconnect on a device that may not remove devices fails, never done without revocations", async () => {
  const w = await setup();
  const { bridge } = await connect(w, w.control);
  const r = new BridgeRevocations({
    flows: SDK_IDENTITY_FLOWS,
    flow: () => flowOf(w.a),
    localState: () => w.a.runtime.localState,
    controls: async () => [w.control],
    identity: async () => null,
    client: { app: "Shared Tasks 0.8.0", protocol: 1 },
  });
  await r.start(w.control);
  expect((await r.anyway(w.control))?.state).toBe("failed");
  expect((await r.disconnect(toHex(w.C)))?.message).toBe(NOT_MANAGING);
  expect(revokedInI(w.I)).toEqual([]);
  expect(w.control.data.approvals[principalRefOf(idOf(bridge))]?.revoked).toBe(false);
});

// Review r1 of obsidian#124.

it("r1-3: a section revocation not reached now keeps the base for later (the base last)", async () => {
  const w = await setup();
  const x = await connect(w, w.control);
  const y = await connect(w, w.control, w.Y);
  // y's installation stands as the bridge's base in this C (its checks of A§5.3 hold).
  const base = w.control.data.approvals[y.ref];
  if (base === undefined) throw new Error("no approval");
  base.role = "base";
  base.resource = toBase64url(w.C);
  lifecycle(w.control, w.X, x.generation, "uninstall");
  const asked: string[] = [];
  const unreachable = {
    revokeDevice: (async (o) => {
      asked.push(toHex(o.device));
      return { kind: "unavailable", reason: "offline" };
    }) as typeof SDK_IDENTITY_FLOWS.revokeDevice,
  };
  await revocationsOf(w.a, [w.control], unreachable).tick();
  expect(asked).toEqual([toHex(idOf(x.bridge))]);
  // After a restart, reached again: the section first, then the base.
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([toHex(idOf(x.bridge)), toHex(idOf(y.bridge))]);
});

it("r1-4: approval.revoke refused while C still shows it live is kept and said, never dropped", async () => {
  const w = await setup();
  const { bridge, ref } = await connect(w, w.control);
  w.control.refuse = { intent: "approval.revoke", code: "NOT_PERMITTED" };
  const r = revocationsOf(w.a, [w.control]);
  await r.start(w.control);
  const d = await r.anyway(w.control);
  expect(d?.state).toBe("failed");
  expect(d?.message).toMatch(/NOT_PERMITTED/);
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
  expect(w.control.data.approvals[ref]?.revoked).toBe(false);
  const journal = (await w.a.runtime.localState.get(REVOCATIONS_KEY)) as Record<
    string,
    { at: string; revoked?: boolean }
  >;
  expect(journal[toHex(idOf(bridge))]).toMatchObject({ revoked: true });
});

it("r1-5: C not reached while removing still offers Disconnect anyway after the wait", async () => {
  const w = await setup();
  await connect(w, w.control);
  w.control.answer = "offline";
  const r = revocationsOf(w.a, [w.control]);
  expect((await r.start(w.control)).state).toBe("removing");
  skew = DISCONNECT_WAIT_MS;
  await r.tick();
  expect((await r.disconnect(toHex(w.C)))?.state).toBe("silent");
});

it("r1-6: a kind-1 installation of another root, otherwise approved, is never revoked", async () => {
  const w = await setup();
  const { bridge, generation } = await connect(w, w.control);
  const other = idOf(await world.installation());
  // Only the root of D_X in I differs: the approval, digest, kind and scope are its own.
  const foreignRoot = (s: ControlState): ControlState => {
    const devices = new Map(s.devices);
    const hex = toHex(idOf(bridge));
    const d = devices.get(hex);
    if (d === undefined) throw new Error("D_X not in I");
    devices.set(hex, { ...d, root: other });
    return { ...s, devices } as ControlState;
  };
  lifecycle(w.control, w.X, generation);
  const refusing = revocationsOf(w.a, [w.control], SDK_IDENTITY_FLOWS, foreignRoot);
  await refusing.tick();
  expect(revokedInI(w.I)).toEqual([]);
  // The refusal is journaled with its reason, so a stuck "Finishing removal" can be diagnosed.
  const refusals = await refusing.refusals(toHex(w.control.resource));
  expect(refusals).toEqual([
    expect.objectContaining({ ref: principalRefOf(idOf(bridge)), reason: "another root" }),
  ]);
  // The same, with its own root: revoked (the fixture is otherwise lawful), the refusal gone.
  await revocationsOf(w.a, [w.control]).tick();
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
  expect(await w.a.runtime.localState.get(REFUSALS_KEY)).toEqual({});
});

// Arbiter round after review r2 of obsidian#124.

/** A section X and a base (y's installation standing as the bridge's base) in one C. */
async function sectionAndBase(w: World) {
  const x = await connect(w, w.control);
  const y = await connect(w, w.control, w.Y);
  const base = w.control.data.approvals[y.ref];
  if (base === undefined) throw new Error("no approval");
  base.role = "base";
  base.resource = toBase64url(w.C);
  return { x, y };
}

/** Disconnect anyway with approval.revoke refused: failed, the section revoked in I only. */
async function refusedOnce(w: World, r: BridgeRevocations, sectionRef: string) {
  w.control.refuse = { intent: "approval.revoke", code: "NOT_PERMITTED" };
  await r.start(w.control);
  expect((await r.anyway(w.control))?.state).toBe("failed");
  const journal = (await w.a.runtime.localState.get(REVOCATIONS_KEY)) as Record<
    string,
    { ref: string; at: string; operation: string }
  >;
  const kept = Object.values(journal).find((e) => e.ref === sectionRef);
  if (kept === undefined) throw new Error("the refused revocation is not journaled");
  w.control.refuse = undefined;
  return kept;
}

const revokeCommits = (control: FakeControl, ref: string) =>
  control.commits.filter((c) => c.operation === `${ref}:revoke`);

it("r2-1: Try again after a refusal, a minute later: done, section then base, one approval.revoke with its first at", async () => {
  const w = await setup();
  const { x, y } = await sectionAndBase(w);
  const r = revocationsOf(w.a, [w.control]);
  const kept = await refusedOnce(w, r, x.ref);
  skew = 60_000;
  await r.start(w.control); // Try again
  await r.anyway(w.control);
  await r.tick();
  expect((await r.disconnect(toHex(w.C)))?.state).toBe("done");
  expect(revokedInI(w.I)).toEqual([toHex(idOf(x.bridge)), toHex(idOf(y.bridge))]);
  expect(w.control.data.approvals[x.ref]?.revoked).toBe(true);
  expect(w.control.data.approvals[y.ref]?.revoked).toBe(true);
  expect(await w.a.runtime.localState.get(REVOCATIONS_KEY)).toEqual({});
  const commits = revokeCommits(w.control, x.ref);
  expect(commits).toHaveLength(1);
  expect(commits[0]?.intents).toEqual([
    { intent: "approval.revoke", principal: x.ref, at: kept.at },
  ]);
});

it("r2-1: the same with one section only: done, nothing left in the journal", async () => {
  const w = await setup();
  const x = await connect(w, w.control);
  const r = revocationsOf(w.a, [w.control]);
  const kept = await refusedOnce(w, r, x.ref);
  skew = 60_000;
  await r.start(w.control);
  await r.anyway(w.control);
  await r.tick();
  expect((await r.disconnect(toHex(w.C)))?.state).toBe("done");
  expect(await w.a.runtime.localState.get(REVOCATIONS_KEY)).toEqual({});
  expect(revokeCommits(w.control, x.ref).map((c) => c.intents)).toEqual([
    [{ intent: "approval.revoke", principal: x.ref, at: kept.at }],
  ]);
});

it("r2-1: OPERATION_ID_REUSED on approval.revoke is a failure said with its text, not pending for ever", async () => {
  const w = await setup();
  const x = await connect(w, w.control);
  // Another change already kept under this key here (other intents).
  w.control.receipts.set(`${x.ref}:revoke`, "other intents");
  const r = revocationsOf(w.a, [w.control]);
  await r.start(w.control);
  const d = await r.anyway(w.control);
  expect(d?.state).toBe("failed");
  expect(d?.message).toMatch(/OPERATION_ID_REUSED/);
});

it("Remove from the pane revokes the section's approval though the Devices pane never opened (E-054c-2)", async () => {
  // C is in the roster without a name, as a section Remove finds it: the tick must still act on it.
  const C = randomId();
  const unnamed: Partial<IdentityFlows> = {
    loadIdentityDocument: async (o) => {
      const r = await SDK_IDENTITY_FLOWS.loadIdentityDocument(o);
      const roster = o.doc.roster.bind(o.doc);
      Object.assign(o.doc, {
        roster: () =>
          new Map([
            ...roster(),
            [
              toBase64url(C),
              { profile: SERVICE_CONTROL_PROFILE_ID, coordinator: WORLD_URL },
            ] as never,
          ]),
      });
      return r;
    },
  };
  const w = await setup(unnamed, C);
  vi.spyOn(w.a.runtime, "controlPort").mockImplementation((R) =>
    toHex(R) === toHex(C) ? w.control : undefined,
  );
  const { bridge, ref, generation } = await connect(w, w.control);
  // Remove: the bridge's lifecycle names the section; bridges() is never called.
  lifecycle(w.control, w.X, generation);
  await w.a.service.bridgeRevocations().tick();
  expect(w.control.data.approvals[ref]?.revoked).toBe(true);
  expect(revokedInI(w.I)).toEqual([toHex(idOf(bridge))]);
  expect(await w.a.runtime.localState.get(REVOCATIONS_KEY)).toEqual({});
});

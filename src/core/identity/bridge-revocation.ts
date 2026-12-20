// Revoking LFCP Bridge's installations (MVP 0.6 A§5.3, A§6.3, E21; E-024):
// only Principals of approval records this C holds, written by root or
// personal, that the SDK's controlRevocationTargets admits (kind 1 of this
// root, the approved leaf, no certificate issued: no cascade), and only for
// a cause — the human's Disconnect here, or `lifecycle` of this same C
// naming {binding, generation}. Each revocation is journaled before it is
// made (the operation of revokeDevice, then `approvals/<P>.revoked` with
// its `at`), so a restart finishes it with the same intents. Disconnect
// asks the bridge to `remove` every section first; if it does not answer,
// the human may disconnect anyway (no unbind).

import {
  type ControlRevocationCause,
  controlRevocationTargets,
  createdBy,
  type IdentityFlowOptions,
  OperationIdReusedError,
  principalOfRef,
  principalRefOf,
  type ServiceControlPort,
  type ServiceControlStateView,
} from "@openlfcp/client";
import { fromHex, type PrincipalId, type ResourceId, toBase64url, toHex } from "@openlfcp/core";
import { type ControlState, revocationOf } from "@openlfcp/wire";
import type { IdentityFlows } from "./flows";
import { uuid7 } from "./section-pairing";

/** Local state: revocations under way, by Principal (hex). */
export const REVOCATIONS_KEY = "reminders-revocations";
/**
 * Local state: approvals of a C that a cause named and the SDK refused to revoke (§7.2), by
 * `<c>:<ref>`, with the reason: what a stuck "Finishing removal" is diagnosed from.
 */
export const REFUSALS_KEY = "reminders-revocation-refusals";
/** Local state: Disconnects under way, by C (hex). */
export const DISCONNECTS_KEY = "reminders-disconnects";
/** How long Disconnect waits for the bridge to remove its sections before offering "Disconnect anyway". */
export const DISCONNECT_WAIT_MS = 2 * 60_000;

interface Revocation {
  readonly c: string;
  /** `approvals/<ref>`. */
  readonly ref: string;
  /** revokeDevice's operation, made before it is called. */
  readonly operation: string;
  /** `approvals/<ref>.revoked.at`, the same on every repeat. */
  readonly at: string;
  /** Revoked in I: `approvals/<ref>.revoked` is written next. */
  readonly revoked?: true;
  /** Stopped: the server refused it (said, not repeated). */
  readonly message?: string;
}

/** One approval a cause named and §7.2 refused (REFUSALS_KEY). */
export interface RevocationRefusal {
  readonly c: string;
  readonly ref: string;
  readonly reason: string;
  /** The cause: `lifecycle`, or the human's choice. */
  readonly cause: string;
}

export type DisconnectState =
  /** `remove` asked of the bridge for every section; waiting for its events. */
  | "removing"
  /** The bridge did not finish in time: "Disconnect anyway?" */
  | "silent"
  /** The installations are being revoked. */
  | "revoking"
  | "done"
  | "failed";

export interface Disconnect {
  readonly c: string;
  readonly startedAt: number;
  readonly state: DisconnectState;
  /** The `remove` requests, written as one change under `disconnect:<c>:<startedAt>`. */
  readonly requests: readonly { readonly rid: string; readonly intent: Record<string, unknown> }[];
  /** A `remove` the bridge refused or failed (its code), shown with "Disconnect anyway?". */
  readonly code?: string;
  readonly message?: string;
}

export interface BridgeRevocationDeps {
  readonly flows: Pick<IdentityFlows, "revokeDevice">;
  readonly flow: () => IdentityFlowOptions;
  readonly localState: () => {
    get(key: string): Promise<unknown>;
    update(key: string, change: (value: unknown) => unknown): Promise<void>;
  };
  /** The control Resources of the roster open here. */
  readonly controls: () => Promise<readonly ServiceControlPort[]>;
  /** I's verified state and its root; null when this device has no copy of it. */
  readonly identity: () => Promise<{
    readonly root: PrincipalId;
    readonly state: ControlState;
  } | null>;
  /** `requests[].client` (A§3.5a). */
  readonly client: { readonly app: string; readonly protocol: number };
}

/** The non-revoked base approvals of `C` written by root or personal for `C` itself. */
export function baseApprovals(
  port: Pick<ServiceControlPort, "state" | "creatorsOf">,
  resource: ResourceId,
): string[] {
  const state = port.state();
  if (state === undefined) return [];
  const C = toBase64url(resource);
  return Object.entries(state.approvals)
    .filter(
      ([ref, a]) =>
        !a.revoked &&
        a.role === "base" &&
        a.resource === C &&
        createdBy(port.creatorsOf("approvals", ref), ["root", "personal"]),
    )
    .map(([ref]) => ref);
}

/** Whether C's own base approvals name `principal` (hex): where a conflict's base is removed. */
export const holdsBase = (
  port: Pick<ServiceControlPort, "resource" | "state" | "creatorsOf">,
  principal: string,
) => baseApprovals(port, port.resource).includes(principalRefOf(fromHex(principal) as PrincipalId));

/**
 * A§3.1: two non-revoked base approvals — no one is `service` of this C (its
 * writes are refused) until root or personal revokes one. Shown in Devices.
 */
export const baseConflict = (port: Pick<ServiceControlPort, "resource" | "state" | "creatorsOf">) =>
  baseApprovals(port, port.resource).length > 1;

const FINAL = new Set(["applied", "failed", "rejected", "stale", "cancelled"]);

export class BridgeRevocations {
  readonly #d: BridgeRevocationDeps;
  #queue: Promise<unknown> = Promise.resolve();
  #probe: string[] = [];

  constructor(deps: BridgeRevocationDeps) {
    this.#d = deps;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #all<T>(key: string): Promise<Record<string, T>> {
    return ((await this.#d.localState().get(key)) ?? {}) as Record<string, T>;
  }

  async #put<T>(key: string, id: string, value: T | undefined): Promise<void> {
    await this.#d.localState().update(key, (all) => {
      const next = { ...((all ?? {}) as Record<string, T>) };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
  }

  /** The Disconnect of C (hex) under way or ended here, if any. */
  async disconnect(c: string): Promise<Disconnect | undefined> {
    return (await this.#all<Disconnect>(DISCONNECTS_KEY))[c];
  }

  /**
   * One step: revocations journaled are finished, `lifecycle` of each C is
   * acted on (A§5.3 (b)), and Disconnects under way go on.
   */
  tick(): Promise<void> {
    return this.#serial(async () => {
      const ports = await this.#d.controls();
      this.#probe = [`ports=${ports.length}`];
      for (const port of ports) await this.#step(port);
      if (
        typeof window !== "undefined" &&
        (window as unknown as { app?: { plugins?: unknown } }).app?.plugins !== undefined
      )
        throw new Error(`PROBE ${this.#probe.join(" | ")}`);
    });
  }

  async #step(port: ServiceControlPort): Promise<void> {
    const c = toHex(port.resource);
    const journaled = await this.#finishJournal(port);
    this.#probe.push(
      `journal=${typeof journaled === "string" ? journaled : "msg"} conflict=${baseConflict(port)}`,
    );
    // A§3.1: in a conflict, nothing written by a service is acted on.
    if (journaled === "done" && !baseConflict(port))
      await this.#revokeAll(port, { kind: "lifecycle" });
    const d = await this.disconnect(c);
    if (d !== undefined) await this.#disconnectStep(port, d);
  }

  /**
   * [Disconnect…] (U П1, П5; A§6.3): `remove` for every section the bridge
   * has from this C (its section approvals), then the revocations once the
   * bridge has applied them.
   */
  start(port: ServiceControlPort): Promise<Disconnect> {
    return this.#serial(async () => {
      const c = toHex(port.resource);
      const known = await this.disconnect(c);
      if (known !== undefined && known.state !== "done" && known.state !== "failed") return known;
      // "Try again" after a refusal: its revocations are tried once more.
      if (known?.state === "failed")
        await this.#d.localState().update(REVOCATIONS_KEY, (all) =>
          Object.fromEntries(
            Object.entries((all ?? {}) as Record<string, Revocation>).map(([k, r]) => {
              if (r.c !== c) return [k, r];
              const { message: _, ...rest } = r;
              return [k, rest];
            }),
          ),
        );
      const state = port.state();
      const now = this.#d.flow().now();
      const at = iso(now);
      const requests = Object.entries(state?.approvals ?? {})
        .filter(
          ([ref, a]) =>
            !a.revoked &&
            a.role === "section" &&
            createdBy(port.creatorsOf("approvals", ref), ["root", "personal"]),
        )
        .map(([, a]) => {
          const rid = uuid7(now);
          return {
            rid,
            intent: {
              intent: "request.create",
              rid,
              request: {
                op: "remove",
                binding: a.resource,
                generation: a.generation,
                args: {},
                client: this.#d.client,
                at,
              },
            },
          };
        });
      const d: Disconnect = {
        c,
        startedAt: now,
        state: requests.length === 0 ? "revoking" : "removing",
        requests,
      };
      await this.#put(DISCONNECTS_KEY, c, d);
      return this.#disconnectStep(port, d);
    });
  }

  /** [Disconnect anyway]: the installations are revoked without the bridge's unbind. */
  anyway(port: ServiceControlPort): Promise<Disconnect | undefined> {
    return this.#serial(async () => {
      const d = await this.disconnect(toHex(port.resource));
      if (d === undefined || d.state === "done") return d;
      const next: Disconnect = { ...d, state: "revoking" };
      await this.#put(DISCONNECTS_KEY, d.c, next);
      return this.#disconnectStep(port, next);
    });
  }

  /** [Cancel] while the bridge is awaited: this device stops; what the bridge removes stays removed. */
  forget(c: string): Promise<void> {
    return this.#serial(() => this.#put<Disconnect>(DISCONNECTS_KEY, c, undefined));
  }

  /** A§3.1 conflict: the human revokes one base installation (cause (a)). */
  revokeOne(port: ServiceControlPort, principal: PrincipalId): Promise<string | null> {
    return this.#serial(() => this.#revokeAll(port, { kind: "human", principal }));
  }

  async #disconnectStep(port: ServiceControlPort, d: Disconnect): Promise<Disconnect> {
    let next = d;
    if (d.state === "removing") {
      // C not reached (the commit throws): the requests stay journaled as they are, and
      // the deadline still offers "Disconnect anyway".
      const out = await port
        .commit(
          d.requests.map((r) => r.intent),
          `disconnect:${d.c}:${d.startedAt}`,
        )
        .catch(() => undefined);
      const late = this.#d.flow().now() - d.startedAt >= DISCONNECT_WAIT_MS;
      if (out === undefined) {
        if (late) next = { ...d, state: "silent" };
      } else if (out.kind === "rejected") next = { ...d, state: "silent", code: out.code };
      else {
        const events = ((
          port.state() as { events?: Record<string, { state?: unknown; code?: unknown }> }
        )?.events ?? {}) as Record<string, { state?: unknown; code?: unknown }>;
        const ev = d.requests.map((r) => events[r.rid]);
        const bad = ev.find(
          (e) => e !== undefined && FINAL.has(String(e.state)) && e.state !== "applied",
        );
        if (bad !== undefined)
          next = { ...d, state: "silent", code: String(bad.code ?? bad.state) };
        else if (ev.every((e) => e?.state === "applied")) next = { ...d, state: "revoking" };
        else if (late) next = { ...d, state: "silent" };
      }
    }
    // Neither C nor I read here yet: the revocations wait, never "done" without them.
    if (next.state === "revoking" && port.state() === undefined) {
      if (next !== d) await this.#put(DISCONNECTS_KEY, d.c, next);
      return next;
    }
    if (next.state === "revoking" && (await this.#d.identity()) === null)
      next = { ...next, state: "failed", message: NOT_MANAGING };
    if (next.state === "revoking") {
      const message = await this.#revokeAll(port, { kind: "everything" });
      const left = Object.values(await this.#all<Revocation>(REVOCATIONS_KEY)).some(
        (r) => r.c === d.c && r.message === undefined,
      );
      if (message !== null) next = { ...next, state: "failed", message };
      else if (!left) next = { ...next, state: "done" };
    }
    if (next !== d) await this.#put(DISCONNECTS_KEY, d.c, next);
    return next;
  }

  /**
   * Revokes what `cause` names in C and A§5.3 admits (sections first, the
   * base last); "everything" is the human's Disconnect: every approval of
   * this C. The first refusal of the server, else null.
   */
  async #revokeAll(
    port: ServiceControlPort,
    cause: ControlRevocationCause | { readonly kind: "everything" },
  ): Promise<string | null> {
    // The journal first: the targets are read from I and C as it leaves them, never a
    // list from before it finished (arbiter r2: a stale list made a second record).
    const journaled = await this.#finishJournal(port);
    if (journaled !== "done") return typeof journaled === "string" ? null : journaled.message;
    const I = await this.#d.identity();
    const state = port.state();
    this.#probe.push(
      `I=${I === null ? "null" : "ok"} state=${state === undefined ? "undef" : "ok"} life=${JSON.stringify((state as { lifecycle?: unknown } | undefined)?.lifecycle)}`,
    );
    if (I === null || state === undefined) return null;
    const causes: ControlRevocationCause[] =
      cause.kind === "everything"
        ? live(state).map((ref) => ({
            kind: "human",
            principal: principalOfRef(ref) as PrincipalId,
          }))
        : [cause];
    const targets: PrincipalId[] = [];
    const refused: RevocationRefusal[] = [];
    for (const k of causes) {
      const r = controlRevocationTargets({
        root: I.root,
        identity: I.state,
        control: port,
        cause: k,
      });
      targets.push(...r.targets);
      for (const f of r.refused)
        refused.push({
          c: toHex(port.resource),
          ref: f.principal,
          reason: f.reason,
          cause: k.kind,
        });
    }
    await this.#noteRefusals(toHex(port.resource), refused);
    this.#probe.push(
      `targets=${targets.length} refused=${JSON.stringify(refused.map((r) => [r.ref, r.reason]))}`,
    );
    const order = [...targets].sort((a, b) => Number(isBase(state, a)) - Number(isBase(state, b)));
    const journal = await this.#all<Revocation>(REVOCATIONS_KEY);
    for (const P of order) {
      this.#probe.push(
        `P=${principalRefOf(P)} journaled=${journal[toHex(P)] !== undefined} revokedC=${state.approvals[principalRefOf(P)]?.revoked} revokedI=${revocationOf(I.state, I.root, P) !== undefined}`,
      );
      if (journal[toHex(P)] !== undefined) continue;
      // Already revoked, in C or in I: never a new record under its `<ref>:revoke` key.
      if (
        state.approvals[principalRefOf(P)]?.revoked === true ||
        revocationOf(I.state, I.root, P) !== undefined
      )
        continue;
      const r: Revocation = {
        c: toHex(port.resource),
        ref: principalRefOf(P),
        operation: `revoke-device.${toHex(crypto.getRandomValues(new Uint8Array(8)))}`,
        at: iso(this.#d.flow().now()),
      };
      await this.#put(REVOCATIONS_KEY, toHex(P), r);
      const out = await this.#finish(port, r);
      // Not finished now: nothing after it, the base least of all (A§5.3).
      if (out !== "done") return typeof out === "string" ? null : out.message;
    }
    return null;
  }

  /**
   * The refusals of the last pass over C, kept (and logged once each) so that a revocation
   * that never starts can be told from one not asked for.
   */
  async #noteRefusals(c: string, refused: readonly RevocationRefusal[]): Promise<void> {
    const before = await this.#all<RevocationRefusal>(REFUSALS_KEY);
    const key = (r: RevocationRefusal) => `${r.c}:${r.ref}`;
    const same =
      Object.values(before).filter((r) => r.c === c).length === refused.length &&
      refused.every(
        (r) => before[key(r)]?.reason === r.reason && before[key(r)]?.cause === r.cause,
      );
    if (same) return;
    for (const r of refused)
      if (before[key(r)]?.reason !== r.reason)
        console.warn(`LFCP revocation refused (${r.cause}) for ${r.ref} of ${c}: ${r.reason}`);
    await this.#d.localState().update(REFUSALS_KEY, (all) => {
      const next = Object.fromEntries(
        Object.entries((all ?? {}) as Record<string, RevocationRefusal>).filter(
          ([, r]) => r.c !== c,
        ),
      );
      for (const r of refused) next[key(r)] = r;
      return next;
    });
  }

  /** The refusals of the last pass over C (hex), if any. */
  async refusals(c: string): Promise<RevocationRefusal[]> {
    return Object.values(await this.#all<RevocationRefusal>(REFUSALS_KEY)).filter((r) => r.c === c);
  }

  /**
   * The journaled revocations of C, sections before the base: none goes on past one
   * not finished (A§5.3 "the base last", after a restart too).
   */
  async #finishJournal(
    port: ServiceControlPort,
  ): Promise<"done" | "pending" | { readonly message: string }> {
    const c = toHex(port.resource);
    const state = port.state();
    const journaled = Object.values(await this.#all<Revocation>(REVOCATIONS_KEY))
      .filter((r) => r.c === c)
      .sort((a, b) => Number(isBaseRef(state, a.ref)) - Number(isBaseRef(state, b.ref)));
    for (const r of journaled) {
      if (r.message !== undefined) return { message: r.message };
      const out = await this.#finish(port, r);
      if (out !== "done") return out;
    }
    return "done";
  }

  /**
   * Revoked in I, then `approvals/<ref>.revoked`: "done" once both are; "pending" when
   * the server or C is not reached (the next tick repeats it); a refusal is kept with
   * its intents and said.
   */
  async #finish(
    port: ServiceControlPort,
    r: Revocation,
  ): Promise<"done" | "pending" | { readonly message: string }> {
    const P = principalOfRef(r.ref) as PrincipalId;
    let step = r;
    if (step.revoked !== true) {
      const out = await this.#d.flows.revokeDevice({
        ...this.#d.flow(),
        device: P,
        reason: 0n,
        operation: step.operation,
      });
      if (out.kind === "unavailable") return "pending";
      if (out.kind !== "revoked" && out.kind !== "superseded") {
        const message = `The bridge's installation could not be removed (${out.kind}).`;
        await this.#put(REVOCATIONS_KEY, toHex(P), { ...step, message });
        return { message };
      }
      step = { ...step, revoked: true };
      await this.#put(REVOCATIONS_KEY, toHex(P), step);
    }
    const out = await port
      .commit(
        [{ intent: "approval.revoke", principal: step.ref, at: step.at }],
        `${step.ref}:revoke`,
      )
      .catch((e: unknown) => {
        // Other intents under this key already (§3.3): said, not repeated for ever.
        if (e instanceof OperationIdReusedError) return { kind: "reused" as const };
        return undefined;
      });
    if (out?.kind === "reused") {
      const message =
        "The record of the bridge's installation was already changed differently on this device (OPERATION_ID_REUSED).";
      await this.#put(REVOCATIONS_KEY, toHex(P), { ...step, message });
      return { message };
    }
    if (out === undefined || out.kind === "queued") return "pending";
    // Done once acknowledged, or refused while C shows the approval revoked already.
    if (out.kind === "rejected" && port.state()?.approvals[step.ref]?.revoked !== true) {
      const message = `The record of the bridge's installation could not be marked removed (${out.code}).`;
      await this.#put(REVOCATIONS_KEY, toHex(P), { ...step, message });
      return { message };
    }
    await this.#put<Revocation>(REVOCATIONS_KEY, toHex(P), undefined);
    return "done";
  }
}

/** Disconnect on a device that may not remove devices (or without a copy of the device list). */
export const NOT_MANAGING = "Disconnect from a device where you manage devices for your account.";

/** The non-revoked approvals of a state (the cause "Disconnect" names each). */
const live = (state: ServiceControlStateView): string[] =>
  Object.entries(state.approvals)
    .filter(([, a]) => !a.revoked)
    .map(([ref]) => ref);

/** RFC 3339 without fractions, as C's `at` values are. */
const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

const isBase = (state: ServiceControlStateView, P: PrincipalId): boolean =>
  isBaseRef(state, principalRefOf(P));

const isBaseRef = (state: ServiceControlStateView | undefined, ref: string): boolean =>
  state?.approvals[ref]?.role === "base";

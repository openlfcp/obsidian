// The device flows of the plugin (LFCP-04-413, draft §9 O2 + O3;
// IDENTITY-PROFILE-01 §§5–8, decisions I2–I6). Obsidian-free: the adapter
// supplies dialogs; this module calls the SDK's identity flows with the
// installation's keys and storage, and says what each result means
// (pairing-view.ts). It implements no protocol.
//
// - Managing side: "Add my other device…" creates the person's device list
//   (the Identity Resource, §5.1) on the first use, after the warning of
//   compat.ts; a pairing session with its link; its requests, approved with
//   a preset (and, for a service, a narrowed scope) or rejected; the link
//   cancelled. The device list; "Remove device…" with its preview (§8.1);
//   re-certifying devices a removal would suspend.
// - New device's side: "Pair this device with a link…" writes the request,
//   shows the fingerprint, learns the result from the chain (§5.3 step 8),
//   and opens every section of the roster it was added to (§5.3 step 11).
//
// Secrets: a pairing link is a bearer secret. It stays a PairingLinkText
// (redacted when printed or serialized) until a dialog reveals it, and is
// never logged, stored or put in a notice. Journals hold none (§9.8).

import {
  ChannelPool,
  checkIssuance,
  exposingRevocationsSince,
  type FlowOptions,
  heldDeks,
  type IdentityChannel,
  IdentityConflict,
  type IdentityFlowOptions,
  IdentityRefused,
  IdentityUnavailable,
  type LinearChain,
  leafPayload,
  loadControlChain,
  localIdentityResource,
  type MaskPreset,
  mayManageDevices,
  OperationJournal,
  type OutstandingDelivery,
  PackageLedger,
  PairingLinkText as PairingLink,
  type PairingLinkText,
  type PairingReview,
  pendingDekRef,
  planReconciliation,
  principalOfRef,
  type RegistrationResult,
  type RosterEntryValue,
  type RotationOutcome,
  readersAt,
  rotatorTest,
  type ServiceControlPort,
  signChain,
} from "@openlfcp/client";
import {
  bytesEqual,
  type DataEpoch,
  dataEpoch,
  fromBase64url,
  fromHex,
  type PrincipalId,
  type ResourceId,
  secureRandom,
  toHex,
} from "@openlfcp/core";
import { PROFILE_ID } from "@openlfcp/shared-objects";
import { SECTIONS_PROFILE_ID } from "@openlfcp/shared-objects/sections";
import {
  ABILITY,
  actsFor,
  DEVICE_KIND,
  hasAbility,
  invitationPrincipal,
  parseInviteUri,
  revocationOf,
  type Signer,
  validateControlChain,
} from "@openlfcp/wire";
import { classifyProfile, SERVICE_CONTROL_PROFILE_ID } from "../collab/profiles";
import {
  CollabError,
  type Collaboration,
  type DeviceCreate,
  type DeviceJoin,
  type DeviceOrigin,
  type InviteProfile,
} from "../collab/service";
import type { CollaborationContext, RegistryEntry } from "../lfcp/runtime";
import { SectionDriver } from "../reminders/section-driver";
import { SectionQuestions } from "../reminders/section-questions";
import type { BridgeControl } from "./bridge-devices";
import { BridgeRevocations } from "./bridge-revocation";
import { firstPairingWarning, type PairingWarning, pairingSections } from "./compat";
import { BridgeConnect } from "./connect";
import { type DeviceRow, deviceRows } from "./device-list";
import { identityDocument } from "./document";
import { type IdentityFlows, SDK_IDENTITY_FLOWS } from "./flows";
import { ConnectionPacer, DEVICE_FLOW_PACING, type Pacing } from "./pacing";
import {
  type ApprovalView,
  approvalView,
  type CancelView,
  cancelView,
  createView,
  deferredText,
  type Names,
  OFFLINE,
  type OpenFailure,
  type ProgressView,
  progressView,
  type RemovalView,
  type RequestView,
  type RevokeView,
  removalView,
  requestView,
  revokeView,
  type SessionView,
  type Stop,
  sessionView,
  type UpkeepIssue,
  upkeepIssues,
  upkeepText,
} from "./pairing-view";
import { DEVICE_LABELS_KEY, deviceLabelsOf, fingerprintOf, shortId } from "./people";
import { UNIT_PROFILES } from "./profiles";
import type { RosterAdd, RosterWriter } from "./roster";
import { pendingConnections, SectionPairings } from "./section-pairing";

/** The pairing request of this device until every section it brought is opened here (P2-5). */
const PAIRING_KEY = "identity-pairing-request";

/** What the device flows need of the plugin runtime (LfcpRuntime implements it). */
/** What the §7.4 registration gate reads of a control Resource C (SERVICE-CONTROL-PROFILE-01). */
export type ServiceControlView = Pick<
  ServiceControlPort,
  "state" | "requestHistory" | "acknowledged"
>;

export interface DeviceRuntime {
  registry(): Promise<RegistryEntry[]>;
  /** An open section's profile, undefined while it is not open here (LfcpRuntime.sectionProfile). */
  sectionProfile?(resource: ResourceId): unknown;
  /** Opens a control Resource C to read it (LfcpRuntime.openControl): false without its chain here. */
  openControl?(resource: ResourceId, url: string): Promise<boolean>;
  /** This device's port of an open C (LfcpRuntime.controlPort), undefined when not open here. */
  controlPort?(resource: ResourceId): ServiceControlPort | undefined;
  readonly localState: {
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
    /** Read-modify-write of one key, one at a time per key (LfcpRuntime.localState.update). */
    update(key: string, change: (value: unknown) => unknown): Promise<void>;
  };
}

export interface DeviceServiceOptions {
  readonly runtime: () => DeviceRuntime | null;
  readonly context: () => CollaborationContext | null;
  readonly collab: () => Collaboration | null;
  /** The default server: where the person's device list is kept (§5.1). */
  readonly defaultServer: () => string;
  /** "desktop" or "mobile": the managing device's default preset reads it (§5.4). */
  readonly platform: string;
  /** Shared sections are on: their Resources go into the roster. */
  readonly sections: boolean;
  readonly sleep: (ms: number) => Promise<void>;
  /** How long one server request may take before it reads as "could not be reached". */
  readonly requestTimeoutMs?: number;
  readonly flows?: IdentityFlows;
  /**
   * The pace of the connections the device flows open (pacing.ts; decision
   * I18): DEVICE_FLOW_PACING by default, null for none (an in-memory
   * coordinator has no per-IP limit).
   */
  readonly pacing?: Pacing | null;
  /** The pacer's clock (ms): Date.now by default; a test's own, so its pace does not depend on the runner's speed. */
  readonly pacerNow?: () => number;
  /** A section of the roster was opened here (§5.3 step 11): the notes bound to it follow it. */
  readonly opened?: (resource: ResourceId) => void | Promise<void>;
  /** Adds the first device's new sections to the roster (default: the SDK's addToRoster). */
  readonly roster?: RosterWriter;
}

/** The device list as shown. */
export type DeviceList =
  | { readonly kind: "none" }
  | {
      readonly kind: "list";
      readonly rows: readonly DeviceRow[];
      /** Read from the server now; false: from this device's last copy. */
      readonly current: boolean;
      /** This device may add and remove devices. */
      readonly manages: boolean;
      /** Why the server's copy could not be read, when it could not. */
      readonly note: string | null;
    };

/** A step left unfinished, offered again (§9: resumed, never repeated). */
export interface Unfinished {
  /**
   * approval, removal, request: an operation of the SDK's journal, resumed
   * by its own call. registration, key: what the device upkeep finishes
   * (upkeep: a device not added to sections yet; a key change after a
   * removal this device makes; a key this device holds and has not handed
   * to one of the person's devices); `operation` is empty.
   */
  readonly kind:
    | "approval"
    | "removal"
    | "request"
    | "registration"
    | "key"
    | "handover"
    | "roster"
    /** This device lacks keys and asked for them, or cannot ask (design 419 (a)). */
    | "key-wait"
    /** One of the person's devices asks for keys; a managing device (design 419 (a)). */
    | "key-request"
    /** A key change's new key refused to its readers, every time (design 419 (c)). */
    | "refused-handover"
    /** A key change's delivery this device stopped trying (design 419 (c)). */
    | "given-up";
  readonly operation: string;
  readonly label: string;
  /** The sections concerned, by name (registration, key). */
  readonly sections?: readonly string[];
  /** refused-handover, given-up: the Resource (hex) of the key change. */
  readonly resource?: string;
  /** refused-handover: the server's answer; key-wait: why this device cannot ask. */
  readonly refusal?: string;
  /** given-up: when, in milliseconds since the epoch. */
  readonly since?: number;
}

/** What one device upkeep did (§7.1, §8.4). */
export interface UpkeepResult {
  /** Reconciliation of the person's device list and roster ran. */
  readonly reconciled: boolean;
  /** Each key change the rotation policy made or tried. */
  readonly rotations: readonly RotationOutcome[];
  /** What reconciliation left unfinished, by Resource: never dropped (I14). */
  readonly issues: readonly UpkeepIssue[];
  /** The device list's coordinator could not be reached: nothing was decided on its state. */
  readonly offline: boolean;
  /** Resources (hex) whose new key a key change had left owed, handed on now. */
  readonly handedOn: readonly string[];
  /** Sections of the person's roster opened on this device now, by name (§6, §7.2, §7.3). */
  readonly opened: readonly string[];
  /** The whole result in words, the sections by name. */
  readonly summary: string;
}

/** Sections (hex) the first device made or joined after pairing, waiting to be listed in the roster. */
const ROSTER_PENDING_KEY = "identity-roster-pending";

const hexList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Rotation operations the upkeep journals itself (outside the person's roster). */
const UPKEEP = "plugin-upkeep";

/**
 * Key changes whose new key a server refused to some reader (§8.4, §9.2
 * Package): the Resource, the SDK operation that made the change (the
 * upkeep's own, or a reconciliation's), and the readers still owed (hex).
 * Kept in local state until the same operation hands the key on.
 */
const OWED_KEY = "identity-rotation-owed";

interface OwedKey {
  readonly resource: string;
  readonly operation: string;
  readonly recipients: readonly string[];
}

const owedOf = (v: unknown): OwedKey[] =>
  Array.isArray(v)
    ? v.filter(
        (o): o is OwedKey =>
          typeof o === "object" &&
          o !== null &&
          typeof (o as OwedKey).resource === "string" &&
          typeof (o as OwedKey).operation === "string" &&
          Array.isArray((o as OwedKey).recipients),
      )
    : [];

/** This device's stored chains (#localState). */
interface LocalState {
  /** The device list's chain, when this device has one and it is not forked. */
  readonly identity: LinearChain | null;
  /** The device list, when its chain is forked (§9.7): nothing is sealed on its behalf. */
  readonly conflict: ResourceId | null;
  /** This device manages devices in the device list. */
  readonly manages: boolean;
  readonly chains: ReadonlyMap<string, LinearChain>;
}

/**
 * Design 419 (a): the hint this device last wrote in its device list (the
 * epochs it lacks, by Resource hex), what it wants written now, and the
 * SDK's last answer (written, unchanged, not-a-writer, unavailable…).
 */
const KEY_HINT_KEY = "identity-key-hint";

interface KeyHintState {
  readonly written: Readonly<Record<string, readonly string[]>>;
  readonly wanted: Readonly<Record<string, readonly string[]>>;
  readonly result: string;
  /** The refusal's code, or why it was unavailable (review 418r2 R2). */
  readonly code: string;
  /** When `result` was answered (ms). */
  readonly at: number;
  /** The device list's head (hex) when `result` was answered: its authority then. */
  readonly head: string;
}

/**
 * setKeyHints answers that stand while the device list's head (its authority) is the
 * same and what this device lacks is the same (review 419 P3-3, 418r2 R2): asking
 * again would learn the same. Every other answer (a refusal whatever its code, such as
 * RATE_LIMITED, a conflict, an unavailable server) is retried after KEY_HINT_RETRY_MS,
 * or at once by a forced upkeep.
 */
const KEY_HINT_STANDING = new Set(["not-a-writer", "unsupported"]);
const KEY_HINT_RETRY_MS = 60 * 60 * 1000;

const epochMap = (v: unknown): Record<string, string[]> =>
  typeof v === "object" && v !== null
    ? Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, e]) => [k, hexList(e)]),
      )
    : {};

const hintStateOf = (v: unknown): KeyHintState => {
  const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  return {
    written: epochMap(o.written),
    wanted: epochMap(o.wanted),
    result: typeof o.result === "string" ? o.result : "",
    code: typeof o.code === "string" ? o.code : "",
    at: typeof o.at === "number" ? o.at : 0,
    head: typeof o.head === "string" ? o.head : "",
  };
};

const sameEpochMap = (
  a: Readonly<Record<string, readonly string[]>>,
  b: Readonly<Record<string, readonly string[]>>,
) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([k, v]) => {
    const w = b[k];
    return w !== undefined && w.length === v.length && v.every((x, i) => x === w[i]);
  });

/** Design 419 (a): a managing device's last read of its person's key hints, by device (hex). */
const KEY_REQUESTS_KEY = "identity-key-requests";

/** Design 419 (c): the last refusal of each Resource's owed delivery (hex → code). */
const REFUSALS_KEY = "identity-handover-refusals";

/** Design 419 (c): what "Stop trying" gave up, as `<resource>:<epoch>:<recipient>` (hex). */
const ABANDONED_KEY = "identity-handover-given-up";

const recordOf = (v: unknown): Record<string, string> =>
  typeof v === "object" && v !== null
    ? Object.fromEntries(
        Object.entries(v as Record<string, unknown>).filter(
          (e): e is [string, string] => typeof e[1] === "string",
        ),
      )
    : {};

/** Thrown when OpenLFCP is not ready (locked, stopped, starting). */
export class DevicesUnavailable extends Error {
  constructor() {
    super("Shared Tasks is not ready on this device.");
    this.name = "DevicesUnavailable";
  }
}

const NOT_EMPTY =
  "This vault already shares sections under its own identity, so it cannot become a device of another one. Pair a new, empty vault instead.";

const REMOVED =
  "This device was removed from your devices, so it cannot be added again under its identity. To use it again, pair a new, empty vault from one of your devices.";

const reasonText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class DeviceService {
  readonly #o: DeviceServiceOptions;
  readonly #flows: IdentityFlows;

  /** One pace for every device flow of this installation, whatever dialog runs it. */
  readonly pacer: ConnectionPacer | null;

  constructor(o: DeviceServiceOptions) {
    this.#o = o;
    this.#flows = o.flows ?? SDK_IDENTITY_FLOWS;
    const pacing = o.pacing === undefined ? DEVICE_FLOW_PACING : o.pacing;
    this.pacer =
      pacing === null
        ? null
        : new ConnectionPacer({ ...pacing, now: o.pacerNow ?? (() => Date.now()), sleep: o.sleep });
  }

  #context(): CollaborationContext {
    const c = this.#o.context();
    if (c === null) throw new DevicesUnavailable();
    return c;
  }

  #runtime(): DeviceRuntime {
    const r = this.#o.runtime();
    if (r === null) throw new DevicesUnavailable();
    return r;
  }

  /** The inputs of every identity flow, for this installation. */
  #flow(): IdentityFlowOptions {
    const c = this.#context();
    const ms = this.#o.requestTimeoutMs ?? 30_000;
    const network = this.#flows.connectionNetwork({
      now: c.now,
      ...(c.webSocket === undefined ? {} : { webSocket: c.webSocket }),
      timeout: () => this.#o.sleep(ms),
    });
    const pacer = this.pacer;
    return {
      installation: { signer: c.principal.signer, agreement: c.principal.agreement },
      storage: c.storage,
      secrets: c.secrets,
      now: c.now,
      // Every connection a flow opens waits for its turn (decision I18).
      network:
        pacer === null
          ? network
          : {
              connect: async (signer, url) => {
                await pacer.take();
                return network.connect(signer, url);
              },
            },
      document: identityDocument,
      // W §26.3 rule 7 in a rotation's frontier, per unit (SDK 0.3.2): the plugin's profiles.
      profiles: UNIT_PROFILES,
    };
  }

  /** The Identity Resource this installation belongs to, if any. */
  async identity(): Promise<ResourceId | undefined> {
    return localIdentityResource(this.#context().storage);
  }

  /** Names for messages: sections by their name here, devices by their label. */
  async names(): Promise<Names> {
    const registry = await this.#runtime()
      .registry()
      .catch(() => []);
    const sections = new Map(registry.map((e) => [toHex(e.resourceId), e.localName]));
    const roster = await this.#rosterNames();
    const labels = await this.#labels();
    return {
      resource: (hex) =>
        sections.get(hex) ??
        roster.get(hex) ??
        this.#controlNames.get(hex) ??
        `section ${shortId(hex)}`,
      device: (hex) => labels[hex] ?? fingerprintOf(hex),
    };
  }

  /** Roster names a pairing request on this device journaled (§5.3 step 3), by Resource hex. */
  async #rosterNames(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const ops = await new OperationJournal(this.#context().storage).list({
      kind: "pairing-request",
    });
    for (const op of ops) {
      const candidates = op.intent.candidates;
      if (!Array.isArray(candidates)) continue;
      for (const c of candidates as { resource?: unknown; name?: unknown }[])
        if (typeof c.resource === "string" && typeof c.name === "string")
          out.set(c.resource, c.name);
    }
    return out;
  }

  async #labels(): Promise<Readonly<Record<string, string>>> {
    return deviceLabelsOf(await this.#runtime().localState.get(DEVICE_LABELS_KEY));
  }

  /** Steps a crash, a refusal or a lost connection left unfinished on this device. */
  async unfinished(): Promise<Unfinished[]> {
    const journal = new OperationJournal(this.#context().storage);
    const label = (v: unknown, fallback: string) =>
      typeof v === "string" && v !== "" ? v : fallback;
    const names = await this.names();
    const out: Unfinished[] = [];
    for (const op of await journal.list({ kind: "pairing-approval", status: "open" }))
      out.push({
        kind: "approval",
        operation: op.id,
        label: label(op.intent.label, "a new device"),
      });
    for (const op of await journal.list({ kind: "revoke-device", status: "open" }))
      out.push({
        kind: "removal",
        operation: op.id,
        label: typeof op.intent.device === "string" ? names.device(op.intent.device) : "a device",
      });
    for (const op of await journal.list({ kind: "pairing-request", status: "open" }))
      out.push({ kind: "request", operation: op.id, label: label(op.intent.label, "this device") });
    // What reconciliation and the rotation policy still owe, from this device's stored chains.
    const local = await this.#localState();
    const pending = new Map<string, string[]>();
    if (local.identity !== null && local.manages)
      for (const [hex, chain] of local.chains)
        for (const step of planReconciliation(local.identity, chain))
          if (step.kind === "register") {
            const d = toHex(step.device);
            pending.set(d, [...(pending.get(d) ?? []), names.resource(hex)]);
          }
    for (const [device, sections] of pending)
      out.push({ kind: "registration", operation: "", label: names.device(device), sections });
    // Due key changes, and those committed or sent whose key still waits in its pending slot.
    const pendingKeys = await this.#pendingRotations();
    const keys = [
      ...new Set([
        ...[...local.chains].filter(([, chain]) => this.#rotationDue(chain)).map(([hex]) => hex),
        ...pendingKeys,
      ]),
    ].map((hex) => names.resource(hex));
    if (keys.length > 0) out.push({ kind: "key", operation: "", label: "", sections: keys });
    const waiting = hexList(await this.#runtime().localState.get(ROSTER_PENDING_KEY));
    if (waiting.length > 0)
      out.push({
        kind: "roster",
        operation: "",
        label: "",
        sections: waiting.map((r) => names.resource(r)),
      });
    const list = local.identity === null ? "" : toHex(local.identity.state.resourceId);
    const owedKeys = await this.#keysOwed(local);
    // And the readers a key change's new key was refused to (another person's devices too).
    for (const o of owedOf(await this.#runtime().localState.get(OWED_KEY)))
      for (const r of o.recipients)
        if (!(owedKeys.get(r) ?? []).includes(o.resource))
          owedKeys.set(r, [...(owedKeys.get(r) ?? []), o.resource]);
    // And the readers a committed key change still owes its new key, by the SDK's journal:
    // kept across a restart, until every one has it (§9.1, §9.5).
    // A key change refused every time is listed on its own, with "Stop trying" (419 (c)).
    const runtime = this.#runtime();
    const refusals = recordOf(await runtime.localState.get(REFUSALS_KEY));
    const outstanding = await this.#outstanding(local);
    const pendingSet = new Set(pendingKeys);
    const name = (r: string) => (r === list ? "your device list" : names.resource(r));
    for (const o of outstanding) {
      const hex = toHex(o.resource);
      const refusal = refusals[hex];
      if (refusal !== undefined && !pendingSet.has(hex)) {
        out.push({
          kind: "refused-handover",
          operation: o.operation,
          label: o.recipients.map((r) => names.device(r)).join(", "),
          sections: [name(hex)],
          resource: hex,
          refusal,
        });
        continue;
      }
      for (const r of o.recipients)
        if (!(owedKeys.get(r) ?? []).includes(hex))
          owedKeys.set(r, [...(owedKeys.get(r) ?? []), hex]);
    }
    for (const [device, resources] of owedKeys)
      out.push({
        kind: "handover",
        operation: "",
        label: names.device(device),
        sections: resources.map(name),
      });
    // What "Stop trying" gave up, with "Try again" (419 (c)).
    const c = this.#context();
    const journal2 = new OperationJournal(c.storage);
    for (const o of await this.#flows.outstandingDeliveries(
      {
        storage: c.storage,
        installation: { signer: c.principal.signer, agreement: c.principal.agreement },
        ...(local.identity === null ? {} : { identityChain: local.identity }),
      },
      { includeAbandoned: true },
    )) {
      if (o.abandoned !== true) continue;
      const hex = toHex(o.resource);
      const op = await journal2.get(o.operation);
      const at = op?.phases.find((p) => p.id === `rotate:${hex}`)?.facts?.abandonedAt;
      out.push({
        kind: "given-up",
        operation: o.operation,
        label: `${o.recipients.length === 1 ? "1 device" : `${o.recipients.length} devices`}`,
        sections: [name(hex)],
        resource: hex,
        ...(at === undefined ? {} : { since: Number(at) }),
      });
    }
    // Keys this device lacks: asked for in the device list, or not askable here (419 (a)).
    const hint = hintStateOf(await runtime.localState.get(KEY_HINT_KEY));
    if (Object.keys(hint.wanted).length > 0)
      out.push({
        kind: "key-wait",
        operation: "",
        label: "",
        sections: Object.keys(hint.wanted).map(name),
        ...(hint.result === "written" || hint.result === "unchanged"
          ? {}
          : { refusal: hint.result }),
      });
    // A managing device: the person's devices that ask for keys (419 (a)).
    if (local.manages) {
      const requests = ((await runtime.localState.get(KEY_REQUESTS_KEY)) ?? {}) as Record<
        string,
        unknown
      >;
      for (const [device, resources] of Object.entries(requests))
        if (Array.isArray(resources) && resources.length > 0)
          out.push({
            kind: "key-request",
            operation: "",
            label: names.device(device),
            sections: hexList(resources).map(name),
          });
    }
    return out;
  }

  /**
   * §7.1 step 3 by this device's own ledger (§9.5): for each of the
   * person's devices that reads a Resource of the roster (or the device
   * list) at its head, the Resources with an epoch whose key this device
   * holds and has not sent it, by device (hex). A key change accepted
   * after which a package was lost is owed here until it is sent.
   */
  async #keysOwed(local: LocalState): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (local.identity === null || !local.manages) return out;
    const c = this.#context();
    const me = c.principal.id;
    const root = local.identity.state.owner.principalId;
    const ledger = new PackageLedger(c.storage);
    // What "Stop trying" gave up no longer forces a reconciliation (419 (c)); a reconciliation
    // that runs for another reason still sends it (§7.1 step 3).
    const abandoned = new Set(hexList(await this.#runtime().localState.get(ABANDONED_KEY)));
    const all = [local.identity, ...local.chains.values()];
    for (const chain of all) {
      const deks = await heldDeks(c.secrets, chain);
      if (deks.size === 0) continue;
      const R = chain.state.resourceId;
      for (const reader of readersAt(chain.state)) {
        const id = reader.principalId;
        if (bytesEqual(id, me) || !bytesEqual(actsFor(chain.state, id), root)) continue;
        for (const e of deks.keys())
          if (
            !abandoned.has(`${toHex(R)}:${e}:${toHex(id)}`) &&
            !(await ledger.has(R, dataEpoch(BigInt(e)), id))
          ) {
            const hex = toHex(id);
            out.set(hex, [...(out.get(hex) ?? []), toHex(R)]);
            break;
          }
      }
    }
    return out;
  }

  /**
   * This device's stored chains: the device list (when this device is in
   * one and manages devices there) and every section of the registry.
   */
  async #localState(): Promise<LocalState> {
    const c = this.#context();
    const me = c.principal.id;
    const I = await this.identity();
    const stored = I === undefined ? undefined : await loadControlChain(c.storage, I);
    // A fork of the device list (§9.7) is stored as a conflict: no linear chain to act on.
    const forked =
      I !== undefined &&
      ((await c.storage.control.conflict(I)) !== undefined ||
        (stored !== undefined && stored.kind !== "linear"));
    const identity = stored?.kind === "linear" && !forked ? stored : null;
    const chains = new Map<string, LinearChain>();
    for (const e of await this.#runtime().registry()) {
      const chain = await loadControlChain(c.storage, e.resourceId);
      if (chain?.kind === "linear") chains.set(toHex(e.resourceId), chain);
    }
    return {
      identity,
      conflict: forked ? I : null,
      manages:
        identity !== null && mayManageDevices(identity.state, me, identity.state.owner.principalId),
      chains,
    };
  }

  /**
   * IDENTITY-PROFILE-01 §7.1 step 1: the device list every key change and
   * hand-over of this device seals by, so that nothing goes to a device
   * the person removed, even where a section still counts it as active.
   * None without a device list (a key change still works); while the
   * device list is forked (§9.7) nothing is sealed: IdentityConflict.
   */
  #deliveryIdentity(local: LocalState): { readonly identityChain?: LinearChain } {
    if (local.conflict !== null)
      throw new IdentityConflict(local.conflict, "the device list is forked (§9.7)");
    return local.identity === null ? {} : { identityChain: local.identity };
  }

  /** §8.4: an exposing revocation since the current key, and this device may change the key. */
  #rotationDue(chain: LinearChain): boolean {
    return (
      exposingRevocationsSince(chain).length > 0 &&
      rotatorTest(chain.state, this.#context().principal.id).rotator
    );
  }

  #upkeep: Promise<UpkeepResult> | null = null;

  /**
   * The device upkeep (IDENTITY-PROFILE-01 §7.1, §8.4; decision I6): run
   * after start, when a section comes live, and from "Your devices…".
   *
   * - A device that manages the person's device list reconciles it with
   *   the SDK (reconcileDevices): revocations and registrations carried
   *   into every roster section (a device added while a server was down or
   *   lacked identity-01 is added now), keys sent, and the rotation policy
   *   applied to each.
   * - Every other section this device holds where an exposing revocation
   *   (another person's device removed, or one of the person's removed
   *   elsewhere) awaits a key change this device may make, typically as
   *   its owner, is rotated (rotateIfExposed) under an operation the
   *   upkeep journals; one left unfinished is resumed first.
   *
   * Without `force`, reconciliation runs only when the stored chains show
   * work (pending registrations or revocations, a due key change, an
   * unfinished registration). One upkeep at a time.
   */
  upkeep(force = false): Promise<UpkeepResult> {
    if (this.#upkeep !== null) return this.#upkeep;
    const run = this.#serial(() => this.#runUpkeep(force)).finally(() => {
      this.#upkeep = null;
    });
    this.#upkeep = run;
    return run;
  }

  /** The upkeep and "Stop trying" / "Try again" one at a time (review 419 P3-1). */
  #queue: Promise<unknown> = Promise.resolve();

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #runUpkeep(force: boolean): Promise<UpkeepResult> {
    const c = this.#context();
    const flow = this.#flow();
    const journal = new OperationJournal(c.storage);
    // The device list is no section: nothing else brings its new records here. It is read
    // from its coordinator before anything is decided (a removal may be recorded there only).
    let offline = !(await this.#refreshIdentity(flow));
    const local = await this.#localState();
    const rotations: RotationOutcome[] = [];
    const issues: UpkeepIssue[] = [];
    const covered = new Set<string>();
    let reconciled = false;
    // Key changes committed earlier whose new key is still owed (a crash after the change, a
    // dropped connection or a refusal while handing it on), whichever operation made them:
    // resumed by the SDK from its journal (§9.1, §9.5), never another key change.
    const resumed = await this.#resumeDeliveries(flow, local, issues);
    // New keys a server refused to a reader after an earlier key change: the same operation
    // hands them on (§9.1, §9.2 Package), never another key change.
    const handedOn = [...new Set([...resumed, ...(await this.#handOver(flow, local, issues))])];
    // Keys this device lacks: asked for in its device list (§7.1 step 3, 419 (a)).
    if (!offline) await this.#askForKeys(flow, local, force);
    // A managing device: the keys the person's devices ask for make reconciliation due.
    const requested = !offline && (await this.#readKeyRequests(flow, local));
    // This device's sections the roster lacks are queued (a queue write a failure cut short,
    // a device flow whose roster entry was refused), then the queue is listed, before
    // reconciliation reads the roster (§7.1: it registers the person's devices there).
    if (!offline) {
      await this.#recoverRoster(flow);
      await this.#flushRoster(issues);
    }
    /** Key changes made now, with the operation each is journaled under. */
    const made: { readonly rotation: RotationOutcome; readonly operation: string }[] = [];
    if (local.identity !== null && local.manages) {
      const I = local.identity;
      const due =
        force ||
        this.#rotationDue(I) ||
        (await journal.list({ kind: "register-device", status: "open" })).length > 0 ||
        [...local.chains.values()].some(
          (x) => planReconciliation(I, x).length > 0 || this.#rotationDue(x),
        ) ||
        (await this.#keysOwed(local)).size > 0 ||
        requested;
      if (due) {
        try {
          await this.#openControls(flow);
          const r = await this.#flows.reconcileDevices({
            ...flow,
            rotate: true,
            controlResources: this.#controlResources(),
          });
          reconciled = true;
          for (const t of r.targets) {
            if (t.status !== "unreachable") covered.add(toHex(t.resource));
            if (t.rotation !== undefined) {
              rotations.push(t.rotation);
              made.push({ rotation: t.rotation, operation: r.operation });
            }
          }
          issues.push(...upkeepIssues(r.targets, r.document, toHex(I.state.resourceId)));
        } catch (e) {
          if (!(e instanceof IdentityUnavailable || e instanceof IdentityConflict)) throw e;
          offline = true;
        }
      } else for (const hex of local.chains.keys()) covered.add(hex);
    }
    // Rotations an earlier upkeep left unfinished resume from their operation (§9.1).
    for (const op of await journal.list({ kind: "rotate", status: "open" })) {
      if (op.intent.by !== UPKEEP || typeof op.intent.resource !== "string") continue;
      const chain = local.chains.get(op.intent.resource);
      if (chain === undefined) continue;
      const rotation = await this.#rotate(flow, journal, op.id, chain, local);
      rotations.push(rotation);
      made.push({ rotation, operation: op.id });
      covered.add(op.intent.resource);
    }
    for (const [hex, chain] of local.chains) {
      if (covered.has(hex) || !this.#rotationDue(chain)) continue;
      const id = `rotate.${toHex(secureRandom(8))}`;
      await journal.begin({
        id,
        kind: "rotate",
        createdAt: flow.now(),
        intent: { by: UPKEEP, resource: hex },
      });
      const rotation = await this.#rotate(flow, journal, id, chain, local);
      rotations.push(rotation);
      made.push({ rotation, operation: id });
    }
    // A key change whose new key a server refused to a reader is not finished (C1, C2).
    const owed = owedOf(await this.#runtime().localState.get(OWED_KEY));
    for (const { rotation, operation } of made) {
      const skipped = rotation.keys?.skipped ?? [];
      if (skipped.length === 0) continue;
      const resource = toHex(rotation.resource);
      issues.push({
        resource,
        kind: "keys",
        detail: [...new Set(skipped.map((x) => x.reason))].join(", "),
      });
      owed.push({ resource, operation, recipients: skipped.map((x) => x.recipient) });
    }
    if (made.some((m) => (m.rotation.keys?.skipped.length ?? 0) > 0))
      await this.#runtime().localState.put(OWED_KEY, owed);
    // The person's sections this device does not hold yet: created or joined on another of
    // the person's devices after this one was paired (§6; §7.2 step 4, §7.3 roster entries).
    const opened = offline ? [] : await this.#openRoster(flow);
    const result = { reconciled, rotations, issues, offline, handedOn, opened };
    return { ...result, summary: upkeepText(result, await this.names()) };
  }

  /**
   * A section this installation created or joined (LFCP-04-413e item 3).
   * On the first device, once the person has a device list, it is queued
   * for the roster and listed now if it can be; a device that is not the
   * first one lists its sections through the SDK's flows (§7.2, §7.3), and
   * without a device list there is no roster yet (its creation lists every
   * section, §5.1).
   */
  async listInRoster(resource: ResourceId): Promise<void> {
    if ((await this.identity()) === undefined || (await this.origin()) !== null) return;
    await this.#queueRoster(toHex(resource));
    await this.#flushRoster([]);
  }

  /**
   * Queues every section of this device that the roster in the device
   * list does not have (§5.1 fills it with all of them; I17: whoever
   * creates or accepts a section after that adds it). Recovers what a
   * failure between a creation or join and its queue entry left out.
   */
  async #recoverRoster(flow: IdentityFlowOptions): Promise<void> {
    const I = await this.identity();
    if (I === undefined) return;
    const roster = await this.#identityRoster(flow, I);
    if (roster === null) return;
    for (const r of await this.#roster())
      if (!roster.has(toHex(r.resource))) await this.#queueRoster(toHex(r.resource));
  }

  /**
   * A device flow's section whose roster entry was refused (the SDK's
   * `incomplete`): queued, so that "Your devices…" shows it and the
   * upkeep (or Finish now) lists it with addToRoster. The device holds
   * data/write in the device list, or the flow would not have claimed
   * or created it (§7.2, §7.3).
   */
  async #rosterOwed(resource: ResourceId): Promise<void> {
    await this.#queueRoster(toHex(resource)).catch(() => undefined);
  }

  /** Adds a section (hex) to the roster queue, read-modify-write: a concurrent change is kept. */
  async #queueRoster(hex: string): Promise<void> {
    await this.#runtime().localState.update(ROSTER_PENDING_KEY, (v) => {
      const queued = hexList(v);
      return queued.includes(hex) ? queued : [...queued, hex];
    });
  }

  /** Takes sections (hex) off the roster queue, as it is now: what was queued meanwhile stays. */
  async #unqueueRoster(done: ReadonlySet<string>): Promise<void> {
    if (done.size === 0) return;
    await this.#runtime().localState.update(ROSTER_PENDING_KEY, (v) =>
      hexList(v).filter((x) => !done.has(x)),
    );
  }

  #rosterFlush: Promise<void> = Promise.resolve();

  /**
   * Lists every queued section through the roster port; what it cannot
   * list stays queued, as an issue. One flush at a time; each takes off
   * the queue only what it listed (or what is no longer here), so a
   * section queued while it waited for the server is never lost.
   */
  #flushRoster(issues: UpkeepIssue[]): Promise<void> {
    const run = () => this.#flushRosterNow(issues);
    const next = this.#rosterFlush.then(run, run);
    this.#rosterFlush = next.catch(() => undefined);
    return next;
  }

  async #flushRosterNow(issues: UpkeepIssue[]): Promise<void> {
    const runtime = this.#runtime();
    const queued = hexList(await runtime.localState.get(ROSTER_PENDING_KEY));
    if (queued.length === 0) return;
    const entries = new Map((await this.#roster()).map((r) => [toHex(r.resource), r.entry]));
    const writer = this.#o.roster ?? { add: (r, entry) => this.#addToRoster(r, entry) };
    const done = new Set<string>();
    for (const hex of queued) {
      const entry = entries.get(hex);
      // No longer here (discarded, forgotten): nothing to list.
      if (entry === undefined) {
        done.add(hex);
        continue;
      }
      const r = await writer.add(fromHex(hex) as ResourceId, entry);
      if (r.kind === "added") {
        done.add(hex);
        continue;
      }
      issues.push({
        resource: hex,
        kind: "roster",
        ...(r.kind === "refused"
          ? { detail: r.code }
          : r.kind === "unavailable"
            ? { detail: r.reason }
            : {}),
      });
    }
    await this.#unqueueRoster(done);
  }

  /** The SDK's addToRoster (0.3.1): one durable operation; an entry already there is "added". */
  async #addToRoster(resource: ResourceId, entry: RosterEntryValue): Promise<RosterAdd> {
    try {
      const r = await this.#flows.addToRoster({
        ...this.#flow(),
        resource,
        entry,
        ...(entry.name === undefined ? {} : { name: entry.name }),
      });
      switch (r.kind) {
        case "added":
        case "present":
          return { kind: "added" };
        case "unavailable":
          return { kind: "unavailable", reason: r.reason };
        case "needs-writer":
          return { kind: "refused", code: "NEEDS_WRITER" };
        case "document-incomplete":
          return { kind: "refused", code: r.code };
        case "conflict":
          return { kind: "refused", code: "CONTROL_CONFLICT" };
      }
    } catch (e) {
      if (e instanceof IdentityUnavailable) return { kind: "unavailable", reason: e.message };
      if (e instanceof IdentityConflict) return { kind: "refused", code: "CONTROL_CONFLICT" };
      throw e;
    }
  }

  /** Roster names of the control Resources C (hex), as #openControls last read them. */
  readonly #controlNames = new Map<string, string>();
  /** Every control Resource C (hex) of the roster, named or not: what the revocation tick acts on. */
  readonly #controlIds = new Set<string>();
  /** A§3.5a: each C (hex) of a newer service-control profile, with its roster name. */
  readonly #newerControls = new Map<string, string | undefined>();

  /**
   * SERVICE-CONTROL-PROFILE-01 §7.4 (svc-1 R5): every control Resource C of
   * the person's roster, archived ones included, opened here to be read by
   * the registration gate of reconcileDevices and resendKeys, and for
   * nothing else. Its chain and keys are fetched first; one this device
   * cannot read yet (not registered or keyed in it, not reachable) stays
   * closed, and the gate then defers every kind-1 registration with that
   * reason (TargetReconciliation.deferred). Whether a C gone for good may
   * be left out is the owner's question (Q-1), not decided here.
   */
  async #openControls(flow: IdentityFlowOptions): Promise<void> {
    const runtime = this.#runtime();
    const I = await this.identity();
    if (runtime.openControl === undefined || I === undefined) return;
    const roster = await this.#identityRoster(flow, I, { archived: true });
    if (roster === null) return;
    const c = this.#context();
    for (const [hex, entry] of roster) {
      const p = classifyProfile(entry.profile);
      if (p.kind === "newer" && p.family === "service-control")
        this.#newerControls.set(hex, entry.name);
      else this.#newerControls.delete(hex);
      if (entry.profile !== SERVICE_CONTROL_PROFILE_ID) continue;
      this.#controlIds.add(hex);
      if (entry.name !== undefined) this.#controlNames.set(hex, entry.name);
      const C = fromHex(hex) as ResourceId;
      if (runtime.controlPort?.(C) !== undefined) continue;
      let channel: IdentityChannel | undefined;
      try {
        channel = await flow.network.connect(flow.installation.signer, entry.coordinator);
        const chain = await this.#flows.syncChain(c.storage, channel, C);
        await this.#flows.fetchDeks(c.storage, c.secrets, channel, chain, flow.installation);
        await runtime.openControl(C, entry.coordinator);
      } catch (e) {
        // Not readable here yet: the gate defers, a later upkeep tries again.
        if (
          !(
            e instanceof IdentityUnavailable ||
            e instanceof IdentityRefused ||
            e instanceof IdentityConflict
          )
        )
          throw e;
      } finally {
        channel?.close();
      }
    }
  }

  /**
   * A§3.5a: whether this version interprets C (hex), from the roster only; with
   * C's roster name when it does not ("Reminders bridge · <Mac> …").
   */
  async controlProfile(c: string): Promise<{ readonly known: boolean; readonly name?: string }> {
    if (
      !this.#newerControls.has(c) &&
      this.#runtime().controlPort?.(fromHex(c) as ResourceId) === undefined
    )
      await this.#openControls(this.#flow()).catch(() => undefined);
    if (!this.#newerControls.has(c)) return { known: true };
    const name = this.#newerControls.get(c);
    return name === undefined ? { known: false } : { known: false, name };
  }

  /** C's port (hex) for Disconnect and a conflict's removal (E-024); undefined when not open here. */
  controlPort(c: string): Promise<ServiceControlPort | undefined> {
    return this.#controlPortOf(fromHex(c) as ResourceId);
  }

  /** The port of control Resource C, opened here first with the roster's others (#openControls). */
  async #controlPortOf(C: ResourceId): Promise<ServiceControlPort | undefined> {
    const runtime = this.#runtime();
    if (runtime.controlPort?.(C) === undefined) await this.#openControls(this.#flow());
    return runtime.controlPort?.(C);
  }

  /** reconcileDevices' and resendKeys' `controlResources` (§7.4): this device's view of each C. */
  #controlResources(): (resource: ResourceId) => ServiceControlView | undefined {
    const runtime = this.#runtime();
    return (resource) => runtime.controlPort?.(resource);
  }

  /**
   * Opens every section of the person's roster this device does not hold
   * and may use now: registered there, every epoch's key held (the same
   * evidence as §6 "ready"), its profile one this version opens. A section
   * not ready yet is left for a later upkeep. Returns the names opened.
   */
  async #openRoster(flow: IdentityFlowOptions): Promise<string[]> {
    const collab = this.#o.collab();
    const I = await this.identity();
    if (collab === null || I === undefined) return [];
    const roster = await this.#identityRoster(flow, I);
    if (roster === null) return [];
    const c = this.#context();
    const runtime = this.#runtime();
    // Done only once open here: a row stored by an attempt that then failed to open is tried
    // again (openFromRoster opens a stored one again).
    const here = new Set(
      (await runtime.registry())
        .filter(
          (e) =>
            e.profile !== SECTIONS_PROFILE_ID ||
            runtime.sectionProfile === undefined ||
            runtime.sectionProfile(e.resourceId) !== undefined,
        )
        .map((e) => toHex(e.resourceId)),
    );
    const opened: string[] = [];
    for (const [hex, entry] of roster) {
      if (hex === toHex(I) || here.has(hex) || !this.#profileOk(entry.profile)) continue;
      const X = fromHex(hex) as ResourceId;
      let channel: IdentityChannel | undefined;
      try {
        channel = await flow.network.connect(flow.installation.signer, entry.coordinator);
        const chain = await this.#flows.syncChain(c.storage, channel, X);
        const deks = await this.#flows.fetchDeks(
          c.storage,
          c.secrets,
          channel,
          chain,
          flow.installation,
        );
        if (![...chain.state.epochs.keys()].every((e) => deks.has(e))) continue;
        await collab.openFromRoster(X, entry.name ?? null);
        opened.push(entry.name ?? `section ${shortId(hex)}`);
      } catch (e) {
        // Not registered here yet, not reachable, or not openable by this version: later.
        if (
          !(
            e instanceof IdentityUnavailable ||
            e instanceof IdentityRefused ||
            e instanceof IdentityConflict ||
            e instanceof CollabError
          )
        )
          throw e;
      } finally {
        channel?.close();
      }
    }
    return opened;
  }

  /**
   * Hands on the new keys earlier key changes left owed: each owed change
   * is resumed with rotateIfExposed on its own operation, which sends the
   * packages its ledger lacks and changes no key. What is still refused or
   * unreachable stays owed, as an issue. Returns the Resources (hex) whose
   * keys were all handed on.
   */
  async #handOver(flow: FlowOptions, local: LocalState, issues: UpkeepIssue[]): Promise<string[]> {
    const runtime = this.#runtime();
    const owed = owedOf(await runtime.localState.get(OWED_KEY));
    if (owed.length === 0) return [];
    const done: string[] = [];
    const still: OwedKey[] = [];
    for (const o of owed) {
      const chain =
        local.chains.get(o.resource) ??
        (local.identity !== null && toHex(local.identity.state.resourceId) === o.resource
          ? local.identity
          : undefined);
      if (chain === undefined) {
        still.push(o);
        continue;
      }
      let channel: IdentityChannel | undefined;
      try {
        channel = await flow.network.connect(
          flow.installation.signer,
          chain.state.route.coordinatorUrl,
        );
        // The device list's removals hold for the retry too (§7.1 step 1).
        const identity = this.#deliveryIdentity(local);
        const outcome = await this.#flows.rotateIfExposed({
          ...flow,
          ...identity,
          channel,
          operation: o.operation,
          resource: chain.state.resourceId,
        });
        const skipped = outcome.keys?.skipped ?? [];
        if (
          outcome.status === "unreachable" ||
          outcome.status === "refused" ||
          skipped.length > 0
        ) {
          still.push(
            skipped.length > 0 ? { ...o, recipients: skipped.map((x) => x.recipient) } : o,
          );
          issues.push({
            resource: o.resource,
            kind: "keys",
            detail:
              skipped.length > 0
                ? [...new Set(skipped.map((x) => x.reason))].join(", ")
                : (outcome.code ?? outcome.status),
          });
        } else done.push(o.resource);
      } catch (e) {
        if (
          !(
            e instanceof IdentityUnavailable ||
            e instanceof IdentityConflict ||
            e instanceof IdentityRefused
          )
        )
          throw e;
        // This one stays owed and is reported; the next one is still handed on.
        still.push(o);
        issues.push(
          e instanceof IdentityRefused
            ? { resource: o.resource, kind: "refused", detail: e.code }
            : {
                resource: o.resource,
                kind: e instanceof IdentityConflict ? "conflict" : "unreachable",
              },
        );
      } finally {
        channel?.close();
      }
    }
    await runtime.localState.put(OWED_KEY, still);
    return done;
  }

  /**
   * Resources (hex) of the key changes journaled here whose new key still
   * waits in its pending slot (§9.1): the KEY_EPOCH was sent, and may be
   * committed, but the key is not adopted yet. Whatever became of the
   * operation (a refused read closes nothing), they stay owed until the
   * SDK resumes them.
   */
  async #pendingRotations(): Promise<string[]> {
    const c = this.#context();
    const out = new Set<string>();
    for (const op of await new OperationJournal(c.storage).list())
      for (const p of op.phases) {
        if (p.kind !== "rotate" || (p.state !== "pending" && p.state !== "committed-own")) continue;
        const key = await c.secrets.get(pendingDekRef(fromHex(p.resource) as ResourceId, op.id));
        if (key === undefined) continue;
        key.fill(0);
        out.add(p.resource);
      }
    return [...out];
  }

  /**
   * The last answer to each Resource's owed delivery (419 (c)): a refused read, or
   * packages the server refused; a delivery that went through clears it.
   */
  async #recordRefusals(outcomes: readonly RotationOutcome[]): Promise<void> {
    if (outcomes.length === 0) return;
    await this.#runtime().localState.update(REFUSALS_KEY, (v) => {
      const next = recordOf(v);
      for (const o of outcomes) {
        const hex = toHex(o.resource);
        const skipped = o.keys?.skipped ?? [];
        if (o.status === "refused") next[hex] = o.code ?? "refused";
        else if (skipped.length > 0)
          next[hex] = [...new Set(skipped.map((x) => x.reason))].join(", ");
        else if (o.status !== "unreachable") delete next[hex];
      }
      return next;
    });
  }

  /**
   * §7.1 step 3, design 419 (a): the epochs of the device list and of this device's
   * sections whose key this device does not hold, after asking the server for their
   * packages once more, become its own missing_keys hint in the device list; a key
   * that arrives leaves it. Written only when it changes. A device that cannot write
   * the device list (Read, a lost key of the device list itself) shows why instead.
   */
  async #askForKeys(flow: FlowOptions, local: LocalState, force: boolean): Promise<void> {
    if (local.identity === null || local.conflict !== null) return;
    const c = this.#context();
    const runtime = this.#runtime();
    const me = c.principal.id;
    const missing = new Map<ResourceId, DataEpoch[]>();
    // One connection per coordinator for the whole pass (review 419 P3-3).
    const pool = new ChannelPool(flow.network);
    try {
      for (const chain of [local.identity, ...local.chains.values()]) {
        if (!hasAbility(chain.state, me, ABILITY.DATA_READ)) continue;
        const held = await heldDeks(c.secrets, chain);
        let lacking = [...chain.state.epochs.values()]
          .map((e) => e.epoch)
          .filter((e) => !held.has(String(e)));
        if (lacking.length === 0) continue;
        // The packages may be there: the server is asked first (KEY_PACKAGE_GET).
        try {
          const channel = await pool.get(
            flow.installation.signer,
            chain.state.route.coordinatorUrl,
          );
          const deks = await this.#flows.fetchDeks(
            c.storage,
            c.secrets,
            channel,
            chain,
            flow.installation,
          );
          lacking = lacking.filter((e) => !deks.has(String(e)));
        } catch (e) {
          if (
            !(
              e instanceof IdentityUnavailable ||
              e instanceof IdentityRefused ||
              e instanceof IdentityConflict
            )
          )
            throw e;
          continue;
        }
        if (lacking.length > 0) missing.set(chain.state.resourceId, lacking);
      }
    } finally {
      pool.closeAll();
    }
    const wanted: Record<string, string[]> = Object.fromEntries(
      [...missing].map(([R, es]) => [toHex(R), es.map(String)]),
    );
    const last = hintStateOf(await runtime.localState.get(KEY_HINT_KEY));
    if (sameEpochMap(last.written, wanted) && sameEpochMap(last.wanted, wanted)) return;
    // The same need: a standing answer while the device list's authority is the same, or any
    // other answer within its backoff, is not asked again (P3-3, 418r2 R2).
    const head = toHex(local.identity.state.head);
    if (sameEpochMap(last.wanted, wanted) && !force) {
      if (KEY_HINT_STANDING.has(last.result) && last.head === head) return;
      if (
        !KEY_HINT_STANDING.has(last.result) &&
        last.result !== "written" &&
        last.result !== "unchanged" &&
        c.now() - last.at < KEY_HINT_RETRY_MS
      )
        return;
    }
    let result: string;
    let code = "";
    try {
      const r = await this.#flows.setKeyHints({ ...(flow as IdentityFlowOptions), missing });
      result = r.kind;
      if (r.kind === "refused") code = r.code;
      else if (r.kind === "unavailable") code = r.reason;
    } catch (e) {
      if (!(e instanceof IdentityUnavailable || e instanceof IdentityRefused)) throw e;
      result = "unavailable";
      code = e instanceof IdentityRefused ? e.code : e.message;
    }
    const written = result === "written" || result === "unchanged" ? wanted : last.written;
    await runtime.localState.put(KEY_HINT_KEY, {
      written,
      wanted,
      result,
      code,
      at: c.now(),
      head,
    });
  }

  /**
   * A managing device (419 (a)): the person's devices that ask for keys in the device
   * list, kept for "Your devices…"; true when one asks for a key this device can send.
   */
  async #readKeyRequests(flow: FlowOptions, local: LocalState): Promise<boolean> {
    if (local.identity === null || !local.manages || local.conflict !== null) return false;
    const c = this.#context();
    const me = toHex(c.principal.id);
    let hints: Awaited<ReturnType<IdentityFlows["keyHints"]>>;
    try {
      hints = await this.#flows.keyHints(flow as IdentityFlowOptions);
    } catch (e) {
      if (
        !(
          e instanceof IdentityUnavailable ||
          e instanceof IdentityRefused ||
          e instanceof IdentityConflict
        )
      )
        throw e;
      return false;
    }
    const requests: Record<string, string[]> = {};
    let sendable = false;
    const chains = new Map<string, LinearChain>([
      [toHex(local.identity.state.resourceId), local.identity],
      ...local.chains,
    ]);
    for (const [device, byResource] of hints) {
      const d = toHex(device);
      if (d === me) continue;
      requests[d] = [...byResource.keys()].map((R) => toHex(R));
      for (const [R, epochs] of byResource) {
        const chain = chains.get(toHex(R));
        if (chain === undefined) continue;
        // Answered once (review 419 P2-1): a hint this device's reconciliation already
        // answered makes nothing due again until it changes or a day passed.
        if (await this.#flows.hintAnswered(c.storage, R, device, epochs, c.now())) continue;
        const held = await heldDeks(c.secrets, chain);
        if (epochs.some((e) => held.has(String(e)))) sendable = true;
      }
    }
    await this.#runtime().localState.put(KEY_REQUESTS_KEY, requests);
    return sendable;
  }

  /**
   * "Send keys again" (§7.1 step 3, 419 (a)): every key this managing device holds,
   * sealed to `device` (hex) again, whatever its ledger says; for a Read device too.
   */
  async resendKeys(device: string, label: string): Promise<string> {
    const names = await this.names();
    try {
      const flow = this.#flow();
      await this.#openControls(flow);
      const r = await this.#flows.resendKeys({
        ...flow,
        device: fromHex(device) as PrincipalId,
        controlResources: this.#controlResources(),
      });
      const failed = r.targets
        .filter(
          (t) =>
            t.status === "unreachable" || t.status === "conflict" || t.status === "unsupported",
        )
        .map((t) => `"${names.resource(toHex(t.resource))}"`);
      const sent = r.targets.filter((t) =>
        (t.keys?.sent ?? []).some((p) => p.recipient === device),
      ).length;
      // §7.4: where its registration waits for a control Resource C, say why (svc-1 R5).
      const deferred = r.targets.flatMap((t) =>
        (t.deferred ?? [])
          .filter((d) => toHex(d.device) === device)
          .map((d) => ({ resource: toHex(t.resource), reason: d.reason })),
      );
      const waits = [...new Set(deferred.map((d) => d.reason))].map((reason) =>
        deferredText(
          reason,
          label,
          deferred
            .filter((d) => d.reason === reason)
            .map((d) => `"${names.resource(d.resource)}"`)
            .join(", "),
          names,
        ),
      );
      if (failed.length > 0)
        return [
          `Some keys could not be sent: Not reached, tried again later: ${failed.join(", ")}.`,
          ...waits,
        ].join(" ");
      return [
        `Sent the keys of ${sent === 1 ? "1 section" : `${sent} sections`} to ${label}.`,
        ...waits,
      ].join(" ");
    } catch (e) {
      if (e instanceof IdentityUnavailable || e instanceof IdentityRefused)
        return "Your device list could not be reached. Try again later.";
      if (e instanceof IdentityConflict)
        return "Your device list has two conflicting versions on the server; keys are not sent until that is resolved.";
      throw e;
    }
  }

  /**
   * "Stop trying" (419 (c)): the owed delivery of `operation`'s key change of
   * `resource` (hex) is no longer retried, nor does it force a reconciliation; its
   * readers stay without the new key until "Try again". Refused while the key change's
   * key is still pending (it may already be in place, §9.1).
   */
  stopTrying(operation: string, resource: string): Promise<string> {
    return this.#serial(() => this.#stopTrying(operation, resource));
  }

  async #stopTrying(operation: string, resource: string): Promise<string> {
    const c = this.#context();
    const runtime = this.#runtime();
    const R = fromHex(resource) as ResourceId;
    const name = (await this.names()).resource(resource);
    const row = (
      await this.#flows.outstandingDeliveries(
        {
          storage: c.storage,
          installation: { signer: c.principal.signer, agreement: c.principal.agreement },
        },
        { includeAbandoned: true },
      )
    ).find((o) => o.operation === operation && toHex(o.resource) === resource);
    const r = await this.#flows.abandonDelivery({
      storage: c.storage,
      secrets: c.secrets,
      operation,
      resource: R,
      now: c.now,
    });
    if (r === "pending")
      return `Shared Tasks keeps trying to hand on the new key of "${name}": the key change may already be in place.`;
    if (r === "not-owed") return `Nothing to stop: the new key of "${name}" was handed on.`;
    const at = String(row?.epoch ?? 0n);
    const triples = (row?.recipients ?? []).map((d) => `${resource}:${at}:${d}`);
    await runtime.localState.update(ABANDONED_KEY, (v) => [
      ...new Set([...hexList(v), ...triples]),
    ]);
    await runtime.localState.update(OWED_KEY, (v) =>
      owedOf(v).filter((o) => !(o.operation === operation && o.resource === resource)),
    );
    const journal = new OperationJournal(c.storage);
    const op = await journal.get(operation);
    if (op?.kind === "rotate" && op.status === "open") await journal.setStatus(operation, "done");
    return `Stopped sending the new key of "${name}". You can try again later from Given up.`;
  }

  /** "Try again" (419 (c)): a given-up delivery is owed again; the caller runs the upkeep. */
  tryAgain(operation: string, resource: string): Promise<void> {
    return this.#serial(() => this.#tryAgain(operation, resource));
  }

  async #tryAgain(operation: string, resource: string): Promise<void> {
    const c = this.#context();
    await this.#flows.retryDelivery({
      storage: c.storage,
      operation,
      resource: fromHex(resource) as ResourceId,
    });
    await this.#runtime().localState.update(ABANDONED_KEY, (v) =>
      hexList(v).filter((t) => !t.startsWith(`${resource}:`)),
    );
  }

  /** The SDK's committed key changes whose new key is still owed, by this device's state. */
  async #outstanding(local: LocalState): Promise<readonly OutstandingDelivery[]> {
    const c = this.#context();
    return this.#flows.outstandingDeliveries({
      storage: c.storage,
      installation: { signer: c.principal.signer, agreement: c.principal.agreement },
      ...(local.identity === null ? {} : { identityChain: local.identity }),
    });
  }

  /**
   * Hands on what committed key changes still owe (the SDK's delivery
   * marks, §9.1, §9.5): resumeRotations sends the missing packages to the
   * readers of every person, through the device list's removals, and
   * changes no key. Suspended while the device list is forked (§9.7).
   * What is still owed stays listed in "Your devices…" and is an issue.
   * Returns the Resources (hex) whose new key is now with every reader.
   */
  async #resumeDeliveries(
    flow: FlowOptions,
    local: LocalState,
    issues: UpkeepIssue[],
  ): Promise<string[]> {
    // Owed: marked deliveries, and key changes whose committed key may still wait in their
    // pending slot (a lost answer to the KEY_EPOCH): both are resumed by the SDK (§9.1).
    const owedNow = async () =>
      new Set([
        ...(await this.#outstanding(local)).map((o) => toHex(o.resource)),
        ...(await this.#pendingRotations()),
      ]);
    const resources = [...(await owedNow())];
    if (resources.length === 0) return [];
    if (local.conflict !== null) {
      for (const resource of resources) issues.push({ resource, kind: "conflict" });
      return [];
    }
    // The SDK resumes each Resource on its own: one that refuses this device's read
    // (unhosted, access revoked), is forked or unreachable keeps its obligation and is
    // reported with its own outcome; the others are handed on (sdk-ts 0.5.1).
    const pool = new ChannelPool(flow.network);
    let outcomes: readonly RotationOutcome[];
    try {
      outcomes = await this.#flows.resumeRotations({
        ...flow,
        ...this.#deliveryIdentity(local),
        pool,
      });
    } finally {
      pool.closeAll();
    }
    const failed = new Map<string, UpkeepIssue>();
    await this.#recordRefusals(outcomes);
    for (const o of outcomes) {
      const resource = toHex(o.resource);
      if (o.status === "refused")
        failed.set(resource, { resource, kind: "refused", detail: o.code ?? "refused" });
      else if (o.status === "unreachable")
        failed.set(resource, {
          resource,
          kind: o.code === "CONTROL_CONFLICT" ? "conflict" : "unreachable",
        });
    }
    const still = await owedNow();
    for (const resource of still) issues.push(failed.get(resource) ?? { resource, kind: "keys" });
    return resources.filter((r) => !still.has(r));
  }

  /**
   * The device list's chain as its coordinator has it, stored (a fork is
   * stored as a conflict by the SDK). Unreachable or refused: the stored
   * copy stands, and the next upkeep reads it again.
   */
  async #refreshIdentity(flow: FlowOptions): Promise<boolean> {
    const c = this.#context();
    const I = await this.identity();
    if (I === undefined) return true;
    const stored = await loadControlChain(c.storage, I);
    if (stored?.kind !== "linear") return true;
    let channel: IdentityChannel | undefined;
    try {
      channel = await flow.network.connect(
        flow.installation.signer,
        stored.state.route.coordinatorUrl,
      );
      await this.#flows.syncChain(c.storage, channel, I);
      return true;
    } catch (e) {
      if (
        !(
          e instanceof IdentityUnavailable ||
          e instanceof IdentityRefused ||
          e instanceof IdentityConflict
        )
      )
        throw e;
      return !(e instanceof IdentityUnavailable);
    } finally {
      channel?.close();
    }
  }

  /** One key change by the rotation policy, under the upkeep's operation `id`. */
  async #rotate(
    flow: FlowOptions,
    journal: OperationJournal,
    id: string,
    chain: LinearChain,
    local: LocalState,
  ): Promise<RotationOutcome> {
    const resource = chain.state.resourceId;
    let channel: IdentityChannel | undefined;
    let outcome: RotationOutcome;
    // A refused read (unhosted, access revoked, rate limited) is reported, and decides
    // nothing: the key change may be committed with its key still pending (§9.1).
    let readRefused = false;
    try {
      // The device list's removals hold for every key change of this device (§7.1 step 1).
      const identity = this.#deliveryIdentity(local);
      channel = await flow.network.connect(
        flow.installation.signer,
        chain.state.route.coordinatorUrl,
      );
      outcome = await this.#flows.rotateIfExposed({
        ...flow,
        ...identity,
        channel,
        operation: id,
        resource,
      });
    } catch (e) {
      if (e instanceof IdentityRefused) {
        readRefused = true;
        outcome = { resource, status: "refused", code: e.code };
      } else if (e instanceof IdentityUnavailable || e instanceof IdentityConflict)
        outcome = { resource, status: "unreachable" };
      else throw e;
    } finally {
      channel?.close();
    }
    const open =
      readRefused || outcome.status === "unreachable" || outcome.status === "awaiting-key-holder";
    await journal.setStatus(id, open ? "open" : "done");
    return outcome;
  }

  // --- The managing side (O2) ------------------------------------------------

  /**
   * The warning before the person's first pairing (LFCP-04-411, compat.ts):
   * null once a device list exists, or when no section is shared with
   * anyone else. Each section's server is asked whether it supports
   * devices (READY, W §37); one that does not answer is "not known".
   */
  async firstPairingWarning(): Promise<PairingWarning | null> {
    if ((await this.identity()) !== undefined) return null;
    const collab = this.#o.collab();
    const runtime = this.#runtime();
    const entries = (await runtime.registry()).filter((e) => this.#profileOk(e.profile));
    const statuses = new Map<string, Awaited<ReturnType<Collaboration["status"]>>>();
    const support = new Map<string, boolean | null>();
    const flow = this.#flow();
    for (const e of entries) {
      const s = await collab?.status(e.resourceId).catch(() => undefined);
      if (s === undefined) continue;
      statuses.set(toHex(e.resourceId), s);
      if (s.coordinator !== null && !support.has(s.coordinator))
        support.set(s.coordinator, await this.#supports(flow, s.coordinator));
    }
    const sections = await pairingSections({
      resources: async () =>
        entries.map((e) => ({
          resourceId: toHex(e.resourceId),
          name: e.localName ?? `section ${shortId(toHex(e.resourceId))}`,
        })),
      status: async (hex) => {
        const s = statuses.get(hex);
        if (s === undefined) throw new Error("no status");
        return s;
      },
      identityServer: (url) => support.get(url) ?? null,
    });
    return firstPairingWarning({ firstPairing: true, sections });
  }

  /** Whether the server at `url` advertises identity-01; null when it does not answer. */
  async #supports(flow: FlowOptions, url: string): Promise<boolean | null> {
    let channel: IdentityChannel | undefined;
    try {
      channel = await flow.network.connect(flow.installation.signer, url);
      return channel.extensions.includes("identity-01");
    } catch {
      return null;
    } finally {
      channel?.close();
    }
  }

  #profileOk(profile: string): boolean {
    return profile === PROFILE_ID || (this.#o.sections && profile === SECTIONS_PROFILE_ID);
  }

  /**
   * The roster of a new device list (§5.1 step 2): every Resource of this
   * installation with a stored chain. A section not hosted yet is listed
   * too: it reaches the new device once hosted (a discarded draft is no
   * longer in the registry).
   */
  async #roster(): Promise<{ resource: ResourceId; entry: RosterEntryValue }[]> {
    const runtime = this.#runtime();
    const storage = this.#context().storage;
    const out: { resource: ResourceId; entry: RosterEntryValue }[] = [];
    for (const e of await runtime.registry()) {
      if (!this.#profileOk(e.profile)) continue;
      const chain = await loadControlChain(storage, e.resourceId);
      if (chain?.kind !== "linear") continue;
      out.push({
        resource: e.resourceId,
        entry: {
          profile: e.profile,
          endpoints: e.routes.length > 0 ? e.routes : [chain.state.route.coordinatorUrl],
          coordinator: chain.state.route.coordinatorUrl,
          ...(e.localName === null ? {} : { name: e.localName }),
        },
      });
    }
    return out;
  }

  /**
   * "Add my other device…" (§5.1, §5.3 step 1): the device list is
   * created on the first use; an open session of this device is shown
   * again rather than a second one made.
   */
  async startSession(label: string): Promise<SessionView> {
    const flow = this.#flow();
    const stop = await this.#ensureIdentity(label);
    if (stop !== null) return stop;
    // Never the J of a "Connect Apple Reminders" attempt (its link is for LFCP Bridge only):
    // in the attempt's queue, its J found again first, and no session made while it makes J.
    return this.connector().otherDevice((connecting) =>
      // Nor the J_X of a section's installation (A§4.3), found again first; a J_X not made
      // yet sets aside what this makes (E-022d1).
      this.sectionPairings().aside(async (sections) => {
        const open = (await this.#flows.openPairingSessions(flow)).find(
          (s) => s.session !== connecting && !sections.has(s.session),
        );
        try {
          return sessionView(
            open === undefined
              ? await this.#flows.createPairingSession(flow)
              : await this.#flows.resumePairingSession(flow, open.session),
          );
        } catch (e) {
          return this.#thrown(e);
        }
      }),
    );
  }

  /** §5.1: the device list, created on its first use; a stop when it cannot be. */
  async #ensureIdentity(label: string): Promise<Stop | null> {
    if ((await this.identity()) !== undefined) return null;
    const flow = this.#flow();
    const url = this.#o.defaultServer().trim();
    if (url === "")
      return {
        kind: "stop",
        message: "Set a default server in Settings first: your device list is kept there.",
      };
    const created = createView(
      await this.#flows.createIdentityResource({
        ...flow,
        url,
        label,
        platform: this.#o.platform,
        roster: await this.#roster(),
        addedAt: rfc3339(flow.now()),
      }),
    );
    return created.kind === "stop" ? created : null;
  }

  #connector: BridgeConnect | null = null;

  /** "Connect Apple Reminders" (MVP 0.6 A§4.1, E-022d): this device's one attempt at a time. */
  connector(label = "Obsidian"): BridgeConnect {
    this.#connector ??= new BridgeConnect({
      flows: this.#flows,
      flow: () => this.#flow(),
      runtime: () => this.#runtime(),
      defaultServer: () => this.#o.defaultServer(),
      identity: () => this.identity(),
      ensureIdentity: async () => (await this.#ensureIdentity(label))?.message ?? null,
      approve: (review, C, origin) => this.approve(review, "service", [C], { resource: C, origin }),
      finishApproval: (operation, l) => this.finishApproval(operation, l),
    });
    return this.#connector;
  }

  /**
   * The bridges of the person's roster for the device list (U П5, E-023): each
   * control Resource C open here, with its pending section connections.
   */
  async bridges(): Promise<BridgeControl[]> {
    const runtime = this.#runtime();
    const I = await this.identity();
    if (I === undefined) return [];
    await this.#openControls(this.#flow()).catch(() => undefined);
    const chain = await loadControlChain(this.#context().storage, I);
    if (chain?.kind !== "linear") return [];
    const root = chain.state.owner.principalId;
    const revoked = (J: PrincipalId) => revocationOf(chain.state, root, J) !== undefined;
    const out: BridgeControl[] = [];
    for (const [c, name] of this.#controlNames) {
      const port = runtime.controlPort?.(fromHex(c) as ResourceId);
      if (port !== undefined)
        out.push({ c, name, port, pending: pendingConnections(port, revoked) });
    }
    return out;
  }

  #revocations: BridgeRevocations | null = null;

  /**
   * Revoking a bridge's installations by the approval records of its C (MVP 0.6
   * A§5.3, E-024): `lifecycle` acted on at each tick, and Disconnect. The C of
   * the roster are opened once here, then read as they are. A device that may
   * not manage devices revokes nothing.
   */
  bridgeRevocations(app = "Shared Tasks"): BridgeRevocations {
    this.#revocations ??= new BridgeRevocations({
      flows: this.#flows,
      flow: () => this.#flow(),
      localState: () => this.#runtime().localState,
      controls: async () => {
        // Every tick, not once: a C connected after the first tick (the bridge's) is in the
        // roster only then, and a port not open here would leave its lifecycle unacted on.
        await this.#openControls(this.#flow()).catch(() => undefined);
        const runtime = this.#runtime();
        // A C without a roster name (a section Remove from the pane) is acted on too.
        return [...this.#controlIds].flatMap((c) => {
          const port = runtime.controlPort?.(fromHex(c) as ResourceId);
          return port === undefined ? [] : [port];
        });
      },
      identity: async () => {
        const I = await this.identity();
        const chain = I === undefined ? undefined : await loadControlChain(this.#flow().storage, I);
        if (chain?.kind !== "linear") return null;
        const me = toHex(this.#context().principal.id);
        const mine = deviceRows(chain.state, me, {}).find((r) => r.thisDevice);
        if (mine?.manages !== true || mine.state !== "active") return null;
        return { root: chain.state.owner.principalId, state: chain.state };
      },
      client: { app, protocol: 1 },
    });
    return this.#revocations;
  }

  #sectionPairings: SectionPairings | null = null;

  /** A section's installation of LFCP Bridge through its C (MVP 0.6 A§4.3, E-023). */
  sectionPairings(app = "Shared Tasks"): SectionPairings {
    this.#sectionPairings ??= new SectionPairings({
      flows: this.#flows,
      flow: () => this.#flow(),
      localState: () => this.#runtime().localState,
      control: (C) => this.#controlPortOf(C),
      identity: async () => {
        const I = await this.identity();
        const chain = I === undefined ? undefined : await loadControlChain(this.#flow().storage, I);
        if (chain?.kind !== "linear") return null;
        const root = chain.state.owner.principalId;
        return {
          live: chain.state.liveBound.get(toHex(root)) ?? 0,
          revoked: (J) => revocationOf(chain.state, root, J) !== undefined,
        };
      },
      // No pairing session is made meanwhile: neither the base attempt's J nor a personal one.
      exclusive: (work) => this.connector().otherDevice(() => work()),
      reserved: async () => {
        const a = await this.connector().attempt();
        return a?.session === undefined ? [] : [a.session];
      },
      client: { app, protocol: 1 },
    });
    return this.#sectionPairings;
  }

  #sectionDriver: SectionDriver | null = null;

  /** A section's "Show in Reminders": pairing, preview and Turn on through C (A§6.1, E-025a). */
  sectionDriver(app = "Shared Tasks"): SectionDriver {
    this.#sectionDriver ??= new SectionDriver({
      pairings: this.sectionPairings(app),
      control: (C) => this.#controlPortOf(C),
      localState: () => this.#runtime().localState,
      now: () => this.#flow().now(),
      client: { app, protocol: 1 },
    });
    return this.#sectionDriver;
  }

  #sectionQuestions: SectionQuestions | null = null;

  /** A section's questions and answers through C (A§3.4, A§7.2, E-026). */
  sectionQuestions(): SectionQuestions {
    this.#sectionQuestions ??= new SectionQuestions({
      control: (C) => this.#controlPortOf(C),
      localState: () => this.#runtime().localState,
      now: () => this.#flow().now(),
    });
    return this.#sectionQuestions;
  }

  /**
   * The valid requests of a session (§5.3 step 4); null when the server
   * could not be reached (asked again later); a stop when the device list
   * cannot be read (forked, refused).
   */
  async requests(session: string): Promise<readonly PairingReview[] | null | Stop> {
    try {
      return await this.#flows.pairingRequests({ ...this.#flow(), session });
    } catch (e) {
      if (e instanceof IdentityUnavailable) return null;
      return this.#thrown(e);
    }
  }

  /**
   * §5.3 steps 4–10: approves a confirmed request with a preset (a service: within its scope).
   * With `control`, the base installation of a service managed through that control
   * Resource C (SERVICE-CONTROL-PROFILE-01 §7.1): scope exactly [C], and the approval
   * record `approvals[P]` written in C (phase A3, origin `meta.attemptId` of C) after the
   * consume and the grant, before any registration. C is opened here first; while it is
   * not synchronised or the record not acknowledged, the result is "finish"
   * (approval-record-pending) and finishApproval carries the phases on.
   */
  async approve(
    review: PairingReview,
    preset: MaskPreset,
    scope?: readonly ResourceId[],
    control?: { readonly resource: ResourceId; readonly origin: string },
  ): Promise<ApprovalView> {
    const flow = this.#flow();
    try {
      const port = control === undefined ? undefined : await this.#controlPortOf(control.resource);
      const r = await this.#flows.approvePairing({
        ...flow,
        review,
        preset,
        ...(scope === undefined ? {} : { scope }),
        addedAt: rfc3339(flow.now()),
        ...(control === undefined
          ? {}
          : {
              ...(port === undefined ? {} : { control: port }),
              approvalRecord: { role: "base", origin: control.origin },
            }),
      });
      return approvalView(r, review.label, await this.names());
    } catch (e) {
      return this.#thrown(e);
    }
  }

  /**
   * "Finish": resumes an approval from its next phase (§9.1). An open
   * session of a section that stores the approval's record first is the
   * SDK's to absorb (sdk-ts 0.5.2: storeChain accepts a stored chain that
   * already holds it).
   */
  async finishApproval(operation: string, label: string): Promise<ApprovalView> {
    try {
      // An approval with a record in a control Resource C (A3) resumes with C's port (§7.1).
      const op = await new OperationJournal(this.#context().storage).get(operation);
      const record = op?.intent.approvalRecord as { readonly resource?: unknown } | undefined;
      const port =
        typeof record?.resource === "string"
          ? await this.#controlPortOf(fromHex(record.resource) as ResourceId)
          : undefined;
      const r = await this.#flows.resumeApproval(
        { ...this.#flow(), ...(port === undefined ? {} : { control: port }) },
        operation,
      );
      return approvalView(r, label, await this.names());
    } catch (e) {
      return this.#thrown(e);
    }
  }

  /** §5.3 steps 4 and 9: rejects the request `reject` (its key), or only cancels the link. */
  async cancel(session: string, reject?: string): Promise<CancelView> {
    try {
      const r = await this.#flows.cancelPairing({
        ...this.#flow(),
        session,
        ...(reject === undefined ? {} : { reject }),
      });
      return cancelView(r, reject !== undefined);
    } catch (e) {
      return this.#thrown(e);
    }
  }

  /**
   * The person's devices: from the server when it answers (the labels from
   * the device list's document, kept for the next time), else from this
   * device's stored copy of the chain.
   */
  async devices(): Promise<DeviceList> {
    const I = await this.identity();
    if (I === undefined) return { kind: "none" };
    const c = this.#context();
    const flow = this.#flow();
    const me = toHex(c.principal.id);
    let chain = await loadControlChain(c.storage, I);
    let labels = await this.#labels();
    let note: string | null = null;
    let current = false;
    if (chain?.kind === "linear") {
      let channel: IdentityChannel | undefined;
      try {
        channel = await flow.network.connect(
          flow.installation.signer,
          chain.state.route.coordinatorUrl,
        );
        const synced = await this.#flows.syncChain(c.storage, channel, I);
        chain = synced;
        const doc = identityDocument(I, synced.state.owner.principalId);
        await this.#flows.loadIdentityDocument({
          channel,
          chain: synced,
          deks: await this.#flows.fetchDeks(
            c.storage,
            c.secrets,
            channel,
            synced,
            flow.installation,
          ),
          doc,
        });
        const read: Record<string, string> = {};
        for (const [ref, entry] of doc.devices()) {
          const id = principalOfRef(ref);
          if (id !== undefined && entry.label.trim() !== "") read[toHex(id)] = entry.label;
        }
        labels = read;
        await this.#runtime().localState.put(DEVICE_LABELS_KEY, read);
        current = true;
      } catch (e) {
        note =
          e instanceof IdentityRefused
            ? `The server no longer gives this device your device list (${e.code}).`
            : e instanceof IdentityConflict
              ? "Your device list has two conflicting versions on the server."
              : e instanceof IdentityUnavailable
                ? "The server could not be reached: this is this device's last copy."
                : `Your device list could not be read now (${reasonText(e)}).`;
      } finally {
        channel?.close();
      }
    }
    if (chain?.kind !== "linear")
      return {
        kind: "list",
        rows: [],
        current: false,
        manages: false,
        note: note ?? "This device has no copy of your device list yet.",
      };
    const rows = deviceRows(chain.state, me, labels);
    const mine = rows.find((r) => r.thisDevice);
    return {
      kind: "list",
      rows,
      current,
      manages: mine?.manages === true && mine.state === "active",
      note,
    };
  }

  /** §8.1: what removing `device` (hex) does, before the human confirms. */
  async previewRemoval(device: string): Promise<RemovalView | Stop> {
    try {
      const p = await this.#flows.previewRevocation({
        ...this.#flow(),
        device: fromHex(device) as PrincipalId,
      });
      return removalView(p, await this.names());
    } catch (e) {
      return this.#thrown(e);
    }
  }

  /** §8.2–8.5: removes `device` (hex), or resumes `operation`. Reason 0 retired, 1 lost, 2 compromised. */
  async remove(
    device: string,
    reason: 0n | 1n | 2n,
    label: string,
    operation?: string,
  ): Promise<RevokeView> {
    try {
      const r = await this.#flows.revokeDevice({
        ...this.#flow(),
        device: fromHex(device) as PrincipalId,
        reason,
        ...(operation === undefined ? {} : { operation }),
      });
      return revokeView(r, label, await this.names());
    } catch (e) {
      return this.#thrown(e);
    }
  }

  /** "Try again" for an unfinished removal (§9.1): the device is read from its journal. */
  async resumeRemoval(operation: string): Promise<RevokeView> {
    const op = await new OperationJournal(this.#context().storage).load(operation);
    const device = typeof op.intent.device === "string" ? op.intent.device : "";
    const r = op.intent.reason === "1" ? 1n : op.intent.reason === "2" ? 2n : 0n;
    return this.remove(device, r, (await this.names()).device(device), operation);
  }

  /**
   * Re-certifies devices (hex) with a certificate signed by this device
   * (§8.1: "offers to re-certify the affected devices with a chain through
   * A or the root"), the same kind, access and scope (N8). The new
   * certificate is registered in the device list first: only once it is
   * accepted there is the device re-certified. It is then registered in
   * each section the device uses (the roster in the device list; for a
   * service device its signed scope there), since reconciliation leaves
   * an active device's other certificate in place; a section not reached
   * now is said as later, a refusal with its code. This device cannot
   * re-certify itself.
   */
  async recertify(devices: readonly string[]): Promise<string> {
    const I = await this.identity();
    if (I === undefined) return "This device has no device list.";
    const c = this.#context();
    const flow = this.#flow();
    const names = await this.names();
    const stored = await loadControlChain(c.storage, I);
    if (stored?.kind !== "linear") return "This device has no copy of your device list yet.";
    let chain = stored;
    let channel: IdentityChannel | undefined;
    try {
      channel = await flow.network.connect(
        flow.installation.signer,
        stored.state.route.coordinatorUrl,
      );
      chain = await this.#flows.syncChain(c.storage, channel, I);
    } catch (e) {
      return this.#thrown(e).message;
    } finally {
      channel?.close();
    }
    const list = [{ resource: I, url: chain.state.route.coordinatorUrl }];
    const lines: string[] = [];
    const accepted: { hex: string; signed: ReturnType<typeof signChain> }[] = [];
    for (const hex of devices) {
      const name = names.device(hex);
      if (hex === toHex(c.principal.id)) {
        lines.push(`"${name}": a device cannot re-certify itself; do it from your first device.`);
        continue;
      }
      const binding = chain.state.devices.get(hex);
      if (binding?.chain === null || binding === undefined) {
        lines.push(`"${name}": not in your device list.`);
        continue;
      }
      const p = binding.chain.leaf.payload;
      const leaf = leafPayload(binding.root, p.device, p.kind, p.mask, p.scope);
      const feasible = checkIssuance({ chain, issuer: flow.installation.signer, leaf });
      if (!feasible.feasible) {
        lines.push(`"${name}" was not re-certified: not from this device (${feasible.reason}).`);
        continue;
      }
      const signed = signChain(chain.state, flow.installation.signer, leaf);
      try {
        const r = await this.#flows.registerDevice({ ...flow, chain: signed, targets: list });
        const there = r.results[0];
        if (there?.status === "registered") accepted.push({ hex, signed });
        else
          lines.push(
            `"${name}" was not re-certified: ${
              there?.status === "unreachable" || there?.status === "unsupported"
                ? "the server of your device list could not be reached"
                : `your device list refused it (${there?.code ?? there?.status ?? "refused"})`
            }.`,
          );
      } catch (e) {
        lines.push(`"${name}" was not re-certified: ${this.#thrown(e).message}`);
      }
    }
    if (accepted.length === 0) return lines.join(" ");
    // The same certificate in each section the device uses (the roster in the device list;
    // a service device's signed scope within it): registered explicitly, since reconciliation
    // leaves an active device's other certificate in place (§7.1 step 2).
    const roster = await this.#identityRoster(flow, I);
    for (const { hex, signed } of accepted) {
      const name = names.device(hex);
      if (roster === null) {
        lines.push(
          `"${name}" is re-certified in your device list. Its sections could not be reached now: re-certify it again to finish.`,
        );
        continue;
      }
      const payload = signed.leaf.payload;
      const targets = [...roster]
        .filter(
          ([r]) =>
            r !== toHex(I) &&
            (payload.kind !== DEVICE_KIND.SERVICE || payload.scope.some((x) => toHex(x) === r)),
        )
        .map(([r, entry]) => ({ resource: fromHex(r) as ResourceId, url: entry.coordinator }));
      let results: readonly RegistrationResult[] = [];
      try {
        results = (await this.#flows.registerDevice({ ...flow, chain: signed, targets })).results;
      } catch (e) {
        if (!(e instanceof IdentityUnavailable || e instanceof IdentityConflict)) throw e;
        results = targets.map((t) => ({ resource: t.resource, status: "unreachable" as const }));
      }
      const where = (ts: readonly RegistrationResult[]) =>
        ts.map((t) => `"${names.resource(toHex(t.resource))}"`).join(", ");
      const refused = results.filter((t) => t.status === "refused" || t.status === "superseded");
      const later = results.filter(
        (t) => t.status !== "registered" && t.status !== "refused" && t.status !== "superseded",
      );
      const codes = [...new Set(refused.map((t) => t.code ?? t.status))].join(", ");
      lines.push(
        [
          `"${name}" is re-certified in your device list.`,
          ...(later.length === 0
            ? []
            : // Reconciliation finishes a personal device there; a service device's only path is this.
              payload.kind === DEVICE_KIND.SERVICE
              ? [`Not reached yet: ${where(later)}; re-certify it again to finish.`]
              : [`Not reached yet, done later: ${where(later)}.`]),
          ...(refused.length === 0 ? [] : [`Refused there: ${where(refused)} (${codes}).`]),
        ].join(" "),
      );
    }
    return lines.join(" ");
  }

  /**
   * The roster in the device list, as its coordinator has it: Resource
   * (hex) → its entry, archived entries left out. Null when it cannot be
   * read now.
   */
  async #identityRoster(
    flow: IdentityFlowOptions,
    I: ResourceId,
    { archived = false }: { readonly archived?: boolean } = {},
  ): Promise<ReadonlyMap<string, RosterEntryValue> | null> {
    const c = this.#context();
    const stored = await loadControlChain(c.storage, I);
    if (stored?.kind !== "linear") return null;
    let channel: IdentityChannel | undefined;
    try {
      channel = await flow.network.connect(
        flow.installation.signer,
        stored.state.route.coordinatorUrl,
      );
      const chain = await this.#flows.syncChain(c.storage, channel, I);
      const doc = identityDocument(I, chain.state.owner.principalId);
      await this.#flows.loadIdentityDocument({
        channel,
        chain,
        deks: await this.#flows.fetchDeks(c.storage, c.secrets, channel, chain, flow.installation),
        doc,
      });
      const out = new Map<string, RosterEntryValue>();
      for (const [ref, entry] of doc.roster())
        if (archived || entry.archived !== true) out.set(toHex(fromBase64url(ref)), entry);
      return out;
    } catch (e) {
      if (
        e instanceof IdentityUnavailable ||
        e instanceof IdentityRefused ||
        e instanceof IdentityConflict
      )
        return null;
      throw e;
    } finally {
      channel?.close();
    }
  }

  // --- A device that is not the first one (§7.2, §7.3) -------------------------

  /**
   * This installation as a device of a person, or null: no device list, or
   * the first device (the root itself, whose joins and sections are its
   * own already). Read from the stored device list, offline too.
   */
  async origin(): Promise<DeviceOrigin | null> {
    const c = this.#o.context();
    if (c === null) return null;
    const I = await localIdentityResource(c.storage);
    if (I === undefined) return null;
    const chain = await loadControlChain(c.storage, I);
    if (chain?.kind !== "linear" || bytesEqual(chain.state.owner.principalId, c.principal.id))
      return null;
    return {
      profile: (link) => this.#inviteProfile(link),
      accept: (link, name, operation) => this.#acceptAsDevice(link, name, operation),
      create: (o) => this.#createAsDevice(o),
    };
  }

  /** §7.3 with the SDK's createResourceAsDevice: a section owned by the root, Genesis field 5. */
  async #createAsDevice(o: {
    readonly name: string;
    readonly url: string;
    readonly operation: string;
  }): Promise<DeviceCreate> {
    try {
      const r = await this.#flows.createResourceAsDevice({
        ...this.#flow(),
        dataProfile: SECTIONS_PROFILE_ID,
        url: o.url,
        ...(o.name.trim() === "" ? {} : { name: o.name.trim() }),
        operation: o.operation,
      });
      switch (r.kind) {
        case "created":
          return { kind: "created", resourceId: r.resource, listed: r.roster };
        case "incomplete":
          // Made and keyed, but the roster entry was refused: owed, listed by the queue (§7.3).
          await this.#rosterOwed(r.resource);
          return { kind: "created", resourceId: r.resource, listed: false };
        case "not-owner-acting":
          return {
            kind: "refused",
            code: "NOT_OWNER_ACTING",
            message:
              "This device cannot create shared sections for you: share it from your first device or a device with Full access.",
          };
        case "refused":
          return {
            kind: "refused",
            code: r.code,
            message: `The server refused the new section (${r.code}).`,
          };
        case "conflict":
          return {
            kind: "refused",
            code: "CONTROL_CONFLICT",
            message: "Your device list has two conflicting versions on the server.",
          };
        case "unavailable":
          return {
            kind: "unavailable",
            message:
              "The server could not be reached: a device makes your shared sections on the server, so sharing finishes when it is reachable.",
          };
      }
    } catch (e) {
      return { kind: "refused", code: "IDENTITY", message: this.#thrown(e).message };
    }
  }

  /**
   * The Data Profile of an invitation's Resource, before any claim: the
   * chain read from the link's first endpoint as the Invitation Principal
   * (which may read it: it holds invite/claim, W §41), validated here.
   * Nothing is written, stored or sent but the read; the link's secret
   * stays in memory.
   */
  async #inviteProfile(link: string): Promise<InviteProfile> {
    let invitation: ReturnType<typeof parseInviteUri>;
    try {
      invitation = parseInviteUri(link);
    } catch {
      return { kind: "invalid", message: "This invitation link does not work." };
    }
    const secret = invitation.secret;
    const url = invitation.endpoints[0];
    if (secret === undefined || url === undefined)
      return { kind: "invalid", message: "This invitation link does not work." };
    const invitee: Signer = { key: secret.signingKey, descriptor: invitationPrincipal(secret) };
    let channel: IdentityChannel | undefined;
    try {
      channel = await this.#flow().network.connect(invitee, url);
      const chain = validateControlChain([...(await channel.control(invitation.resourceId, 0n))]);
      if (chain.kind !== "linear")
        return { kind: "invalid", message: "This invitation's section does not validate." };
      return { kind: "profile", profile: chain.state.dataProfile };
    } catch (e) {
      if (e instanceof IdentityUnavailable)
        return {
          kind: "unavailable",
          message: "The server could not be reached. Use the same link again to join.",
        };
      if (e instanceof IdentityRefused)
        return {
          kind: "invalid",
          message: "This invitation link does not work: it was used or withdrawn.",
        };
      throw e;
    } finally {
      channel?.close();
    }
  }

  /** §7.2 with the SDK's acceptInvitationAsDevice: the claim names the root. */
  async #acceptAsDevice(link: string, name: string, operation?: string): Promise<DeviceJoin> {
    try {
      const r = await this.#flows.acceptInvitationAsDevice({
        ...this.#flow(),
        link,
        ...(name.trim() === "" ? {} : { name: name.trim() }),
        ...(operation === undefined ? {} : { operation }),
      });
      switch (r.kind) {
        case "claimed":
          return { kind: "claimed", resourceId: r.resource, listed: r.roster };
        case "incomplete":
          // Claimed and keyed, but the roster entry was refused: owed, listed by the queue (§7.2).
          await this.#rosterOwed(r.resource);
          return { kind: "claimed", resourceId: r.resource, listed: false };
        case "needs-writer":
          return {
            kind: "refused",
            code: "NEEDS_WRITER",
            message:
              "This device only reads your device list, so it cannot accept invitations for you. Accept it on your first device or a device with Full access; the invitation is not used.",
          };
        case "invalid-invitation":
          return {
            kind: "refused",
            code: "INVALID_INVITATION",
            message: "This invitation link does not work.",
          };
        case "refused":
          return {
            kind: "refused",
            code: r.code,
            message: `The server refused the invitation (${r.code}).`,
          };
        case "conflict":
          return {
            kind: "refused",
            code: "CONTROL_CONFLICT",
            message: "The section has two conflicting versions on the server.",
          };
        case "unavailable":
          return {
            kind: "unavailable",
            message: "The server could not be reached. Use the same link again to finish joining.",
            ...(r.operation === undefined ? {} : { operation: r.operation }),
          };
      }
    } catch (e) {
      const stop = this.#thrown(e);
      return { kind: "refused", code: "IDENTITY", message: stop.message };
    }
  }

  // --- The new device's side (O3) --------------------------------------------

  /** Why this vault cannot be paired as a device of another installation, or null. */
  async pairRefusal(): Promise<string | null> {
    // A removed device is told so first, even with its pairing unfinished (LFCP-04-414 R1).
    if (await this.#removedHere()) {
      await this.#runtime().localState.put(PAIRING_KEY, null);
      return REMOVED;
    }
    if ((await this.#openRequest()) !== null) return null;
    if ((await this.identity()) !== undefined)
      return 'This device is already in a device list. Add other devices from here with "Add my other device…".';
    if ((await this.#runtime().registry()).length > 0) return NOT_EMPTY;
    return null;
  }

  /**
   * Whether this device is proven removed from the person's devices: it has
   * a device list, and the list (read from the server when it answers; a
   * removed device reads it up to its removal, W §41, else this device's
   * last copy) shows it removed. N5: never added back under the same
   * identity, so a request it still has can never finish.
   */
  async #removedHere(): Promise<boolean> {
    if ((await this.identity()) === undefined) return false;
    const list = await this.devices().catch(() => null);
    const mine = list?.kind === "list" ? list.rows.find((r) => r.thisDevice) : undefined;
    return mine?.state === "removed";
  }

  /**
   * The request of this device still to finish (§9: resumed with its
   * fingerprint): an open one, or the last one whose sections are not all
   * opened here yet (the SDK closes it once every candidate is ready).
   * None once this device is proven removed: that request can never finish.
   */
  async openRequest(): Promise<{
    readonly operation: string;
    readonly fingerprint: string;
  } | null> {
    const open = await this.#openRequest();
    if (open === null) return null;
    if (await this.#removedHere()) {
      await this.#runtime().localState.put(PAIRING_KEY, null);
      return null;
    }
    return open;
  }

  async #openRequest(): Promise<{
    readonly operation: string;
    readonly fingerprint: string;
  } | null> {
    const journal = new OperationJournal(this.#context().storage);
    const open = (await journal.list({ kind: "pairing-request", status: "open" }))[0];
    const kept = await this.#runtime().localState.get(PAIRING_KEY);
    const id =
      open?.id ??
      (typeof kept === "string" && (await journal.get(kept)) !== undefined ? kept : undefined);
    if (id === undefined) return null;
    return { operation: id, fingerprint: fingerprintOf(toHex(this.#context().principal.id)) };
  }

  /** §5.3 steps 2–3: the request with `link`, labelled `label`; the fingerprint to compare. */
  async request(link: PairingLinkText | string, label: string): Promise<RequestView> {
    const refusal = await this.pairRefusal();
    if (refusal !== null) return { kind: "stop", message: refusal };
    const flow = this.#flow();
    try {
      const r = await this.#flows.requestPairing({
        ...flow,
        link: typeof link === "string" ? new PairingLink(link) : link,
        label,
        kind: 0,
        platform: this.#o.platform,
        requestedAt: rfc3339(flow.now()),
      });
      if (r.kind === "requested") await this.#runtime().localState.put(PAIRING_KEY, r.operation);
      return requestView(r);
    } catch (e) {
      return this.#thrown(e);
    }
  }

  /**
   * §5.3 steps 8 and 11: the result so far, and every section the device
   * was added to and holds the keys of, opened here (roster-driven, §6).
   * Resumable at any time; a timeout is never a decision.
   */
  async progress(
    operation: string,
  ): Promise<ProgressView & { readonly opened: readonly string[] }> {
    const names = await this.names();
    const request = await new OperationJournal(this.#context().storage).get(operation);
    const identity = typeof request?.intent.identity === "string" ? request.intent.identity : "";
    let outcome: Awaited<ReturnType<IdentityFlows["completePairing"]>>;
    try {
      outcome = await this.#flows.completePairing({ ...this.#flow(), operation });
    } catch (e) {
      outcome = { kind: "unavailable", reason: this.#thrown(e).message };
    }
    const opened: string[] = [];
    const failures: OpenFailure[] = [];
    if (outcome.kind === "approved") {
      const collab = this.#o.collab();
      for (const c of outcome.candidates) {
        // The device list (the Identity Resource) is not a section: it is never opened as one.
        if (c.status !== "ready" || toHex(c.resource) === identity) continue;
        try {
          if (collab === null) throw new DevicesUnavailable();
          if (await collab.openFromRoster(c.resource, c.name ?? null))
            opened.push(c.name ?? names.resource(toHex(c.resource)));
          await this.#o.opened?.(c.resource);
        } catch (e) {
          failures.push({
            resource: toHex(c.resource),
            newerVersion: e instanceof CollabError && e.code === "NEWER_VERSION_NEEDED",
            reason: reasonText(e),
          });
        }
      }
    }
    const view = progressView(outcome, names, identity, failures);
    // Approved, unfinished, and since removed: it can never finish; asking stops (R1).
    if (outcome.kind === "approved" && !view.final && (await this.#removedHere())) {
      await this.#runtime().localState.put(PAIRING_KEY, null);
      return {
        final: true,
        approved: true,
        headline: REMOVED,
        sections: [],
        deviceList: null,
        paused: false,
        opened,
      };
    }
    // The request is resumed (openRequest) until every section it brought is opened here.
    if (view.final) await this.#runtime().localState.put(PAIRING_KEY, null);
    return { ...view, opened };
  }

  /**
   * §8.6 on a device: for each section the server refuses this device,
   * whether it was proven removed from the person's identity, or only
   * refused. Sections are read from the registry; none is asked when the
   * device has no device list.
   */
  async accessStates(): Promise<{ readonly name: string; readonly text: string }[]> {
    if ((await this.identity()) === undefined) return [];
    const flow = this.#flow();
    const out: { name: string; text: string }[] = [];
    const storage = this.#context().storage;
    for (const e of await this.#runtime().registry()) {
      if (e.refusal?.code !== "AUTHORIZATION_FAILED") continue;
      const chain = await loadControlChain(storage, e.resourceId);
      if (chain?.kind !== "linear") continue;
      const s = await this.#flows
        .revocationStatus({
          ...flow,
          resource: e.resourceId,
          url: chain.state.route.coordinatorUrl,
        })
        .catch(() => ({ kind: "unreachable", reason: "" }) as const);
      const text =
        s.kind === "revocation-proven"
          ? "This device was removed from your identity."
          : s.kind === "access-refused"
            ? "This device no longer has access to this section; it may have been removed from your identity."
            : null;
      if (text !== null)
        out.push({ name: e.localName ?? `section ${shortId(toHex(e.resourceId))}`, text });
    }
    return out;
  }

  /** A thrown flow error as what the dialog says: offline, forked, or the error itself. */
  #thrown(e: unknown): Stop {
    if (e instanceof IdentityUnavailable) return { kind: "stop", message: OFFLINE };
    if (e instanceof IdentityConflict)
      return {
        kind: "stop",
        message:
          "Your device list has two conflicting versions on the server, so devices cannot be added or removed now.",
      };
    if (e instanceof IdentityRefused)
      return { kind: "stop", message: `The server refused this (${e.code}).` };
    if (e instanceof DevicesUnavailable) return { kind: "stop", message: e.message };
    throw e;
  }
}

/** RFC 3339 UTC, whole seconds (the document's `added_at` and `requested_at`). */
export const rfc3339 = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

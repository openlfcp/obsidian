// A section's "Show in Reminders" through the bridge's control Resource C
// (MVP 0.6 A§6.1, A§3.3, A§3.5a; U П2): the toggle pairs the section's
// installation first (SectionPairings, E-023), then asks for a preview
// (`requests/<rid> = {op: preview, binding: X, args: {filter}}`), and
// [Turn on] approves exactly the preview shown (`{op: turn-on, args:
// {previewId, planHash}}`). The bridge answers in `events/<rid>` and shows
// the preview, then the binding, in `bindings/<X>`; a turn-on whose tasks
// drifted is `rejected{snapshot_changed}` with a new preview published.
//
// The requests are journaled in local state before they are committed, so a
// queued one is committed again under the same operation (a receipt) and a
// restart keeps what was asked. No Obsidian here: the panel (E-025a2) reads
// view() and calls toggle(), choose(), turnOn(), dismissCard().

import type { ServiceControlPort, ServiceControlStateView } from "@openlfcp/client";
import { fromBase64url, type ResourceId, toBase64url, toHex } from "@openlfcp/core";
import type { SectionPairings, SectionStart } from "../identity/section-pairing";
import { uuid7 } from "../identity/section-pairing";
import {
  activeListLine,
  baseListName,
  type ControlBinding,
  type ControlService,
  changedText,
  type FilterMode,
  nowSyncsCard,
  type PreviewView,
  previewView,
  type StatusLine,
  statusLine,
  uncertified,
  updateBridge,
} from "./section-status";

/** Local state: what this device asked of each section in C, by `<C hex>:<X ref>`. */
export const REQUESTS_KEY = "reminders-section-requests";

interface Asked {
  readonly rid: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly at: string;
  /** C acknowledged it (or refused it: `refused` holds the code). */
  readonly sent?: true;
  readonly refused?: string;
}

interface SectionAsked {
  /** The person toggled the section on with this filter; a preview is asked once it is paired. */
  readonly want?: FilterMode;
  readonly preview?: Asked;
  /** With the approved preview's included count (the drift's "+N") and its lists. */
  readonly turnOn?: Asked & {
    readonly included: number;
    readonly list: string;
    readonly oldList?: string;
  };
  /** The Turn on (its rid) whose "now syncs to" card was read: each move shows its own card. */
  readonly cardSeen?: string;
  /** The list the section synced to when its latest preview was asked: the old list of a move. */
  readonly lastList?: string;
}

export type SectionPanel =
  | { readonly kind: "off" }
  /** U П2 "Preparing…": pairing, or the preview asked and not shown yet. */
  | { readonly kind: "preparing" }
  | { readonly kind: "preview"; readonly view: PreviewView }
  /** U П2 "preview is out of date": the new preview, with what changed. */
  | { readonly kind: "changed"; readonly text: string; readonly view: PreviewView }
  | {
      readonly kind: "status";
      readonly line: StatusLine;
      /** U П2 "Active list: …" in the details, while the binding's list is not the base name. */
      readonly activeList?: string;
      /** The "now syncs to" card, shown once. */
      readonly card?: { readonly text: string };
    }
  /** U П2 "Couldn't connect “Work” to Reminders." [Try again] (`retry`), or why not. */
  | { readonly kind: "failed"; readonly message: string; readonly retry: boolean };

/** [Turn on]'s outcome; `replaced`: C shows another preview than the one approved, to confirm. */
export type TurnOnResult =
  | { readonly kind: "sent" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "replaced"; readonly view: PreviewView };

export interface SectionDriverDeps {
  readonly pairings: Pick<SectionPairings, "start" | "all">;
  readonly control: (C: ResourceId) => Promise<ServiceControlPort | undefined>;
  readonly localState: () => {
    get(key: string): Promise<unknown>;
    update(key: string, change: (value: unknown) => unknown): Promise<void>;
  };
  readonly now: () => number;
  /** `requests[].client` (A§3.5a). */
  readonly client: { readonly app: string; readonly protocol: number };
}

type State = ServiceControlStateView & {
  readonly service?: ControlService;
  readonly status?: { readonly state?: string; readonly heartbeatAt?: string };
  readonly bindings?: Readonly<Record<string, ControlBinding>>;
  readonly events?: Readonly<Record<string, { readonly state?: string; readonly code?: string }>>;
};

const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const FINAL_BAD: ReadonlySet<string> = new Set(["rejected", "failed", "stale", "cancelled"]);
const FINAL: ReadonlySet<string> = new Set([...FINAL_BAD, "applied", "ready"]);
const PAIR_FAILED: ReadonlySet<string> = new Set(["mismatch", "expired", "cancelled", "failed"]);

export class SectionDriver {
  readonly #d: SectionDriverDeps;

  constructor(deps: SectionDriverDeps) {
    this.#d = deps;
  }

  async #asked(key: string): Promise<SectionAsked> {
    const all = (await this.#d.localState().get(REQUESTS_KEY)) as
      | Record<string, SectionAsked>
      | undefined;
    return all?.[key] ?? {};
  }

  async #save(key: string, change: (a: SectionAsked) => SectionAsked): Promise<SectionAsked> {
    let out: SectionAsked = {};
    await this.#d.localState().update(REQUESTS_KEY, (all) => {
      const map = (all ?? {}) as Record<string, SectionAsked>;
      out = change(map[key] ?? {});
      return { ...map, [key]: out };
    });
    return out;
  }

  /** The bridge has the section's installation ready: its pair-section is `ready`, or approved earlier. */
  static paired(state: State, ref: string): boolean {
    let open = false;
    for (const [rid, r] of Object.entries(state.requests)) {
      if (r.op !== "pair-section" || r.binding !== ref) continue;
      const ev = state.events?.[rid]?.state;
      if (ev === "ready") return true;
      if (state.cancels[rid] === undefined && (ev === undefined || !FINAL.has(ev))) open = true;
    }
    const approved = Object.values(state.approvals).some(
      (a) => a.role === "section" && a.resource === ref && !a.revoked,
    );
    return approved && !open;
  }

  /** The toggle (U П2): pairs the section if needed, then asks for its preview. */
  async toggle(
    C: ResourceId,
    X: ResourceId,
    filter: FilterMode = "default",
  ): Promise<SectionStart | undefined> {
    const key = `${toHex(C)}:${toBase64url(X)}`;
    const state = await this.#ask(C, X, filter);
    if (state !== undefined && SectionDriver.paired(state, toBase64url(X))) {
      await this.sync(C, X);
      return undefined;
    }
    // A§3.5a: a bridge that does not run pair-section is not asked; view() says Update LFCP Bridge.
    if (state !== undefined && !this.#runs(state, "pair-section")) return undefined;
    const r = await this.#d.pairings.start(C, X);
    // Busy with this section's own pairing: it goes on; busy with another's, nothing waits.
    const ours =
      r.kind === "started" || (r.kind === "busy" && r.pairing?.binding === toBase64url(X));
    if (!ours) await this.#save(key, ({ want: _, ...a }) => a);
    return r;
  }

  /** "Which tasks" changed in the preview: a new preview with that filter. */
  async choose(C: ResourceId, X: ResourceId, filter: FilterMode): Promise<void> {
    // A Turn on of the earlier filter is superseded: the new preview is followed instead.
    await this.#ask(C, X, filter);
    await this.sync(C, X);
  }

  /** A new preview is wanted: the asked ones are dropped, the list synced to now is kept. */
  async #ask(C: ResourceId, X: ResourceId, filter: FilterMode): Promise<State | undefined> {
    const ref = toBase64url(X);
    const state = (await this.#d.control(C))?.state() as State | undefined;
    const b = state?.bindings?.[ref];
    const on = b?.state !== undefined && b.state !== "preview" ? b.list : undefined;
    await this.#save(`${toHex(C)}:${ref}`, ({ preview: _, turnOn: _t, ...a }) => {
      const lastList = on ?? a.lastList;
      return { ...a, want: filter, ...(lastList === undefined ? {} : { lastList }) };
    });
    return state;
  }

  /** [Turn on]: approves the preview shown to the person, only if C still shows it. */
  async turnOn(
    C: ResourceId,
    X: ResourceId,
    section: string,
    shown: Pick<PreviewView, "previewId" | "planHash">,
  ): Promise<TurnOnResult> {
    const ref = toBase64url(X);
    const key = `${toHex(C)}:${ref}`;
    const port = await this.#d.control(C);
    const state = port?.state() as State | undefined;
    const p = state?.bindings?.[ref]?.preview;
    if (port === undefined || p === undefined) return { kind: "unavailable" };
    const asked = await this.#asked(key);
    // Another "Which tasks" was asked and C has not answered it: C's preview is of the old one.
    const done =
      asked.preview === undefined ? "applied" : state?.events?.[asked.preview.rid]?.state;
    if (done !== "applied" && done !== "stale") return { kind: "unavailable" };
    const last = asked.lastList;
    const view = previewView({ section, preview: p, ...this.#facts(state, last) });
    if (p.id !== shown.previewId || p.planHash !== shown.planHash)
      return { kind: "replaced", view };
    if (!view.turnOn) return { kind: "unavailable" };
    const now = this.#d.now();
    const saved = await this.#save(key, (a) => ({
      ...a,
      turnOn: {
        rid: uuid7(now),
        args: { previewId: p.id, planHash: p.planHash },
        at: iso(now),
        included: p.counts?.included ?? p.items?.length ?? 0,
        list: p.list,
        ...(last === undefined || last === p.list ? {} : { oldList: last }),
      },
    }));
    await this.#send(port, key, ref, "turn-on", saved.turnOn);
    return { kind: "sent" };
  }

  /**
   * [Cancel] in the preview (U П2): nothing more is asked for the section, which shows as off
   * again. The preview C shows expires by itself (A§6.1); a pairing under way goes on.
   */
  async cancel(C: ResourceId, X: ResourceId): Promise<void> {
    await this.#save(
      `${toHex(C)}:${toBase64url(X)}`,
      ({ want: _, preview: _p, turnOn: _t, ...a }) => a,
    );
  }

  /** The "now syncs to" card of the latest Turn on was read (shown once per move). */
  async dismissCard(C: ResourceId, X: ResourceId): Promise<void> {
    await this.#save(`${toHex(C)}:${toBase64url(X)}`, (a) =>
      a.turnOn === undefined ? a : { ...a, cardSeen: a.turnOn.rid },
    );
  }

  /**
   * The sections of C with something asked and not yet acknowledged (a request queued, or a
   * preview to ask once paired): the periodic step syncs each, shown in a pane or not.
   */
  async queued(C: ResourceId): Promise<ResourceId[]> {
    const all = (await this.#d.localState().get(REQUESTS_KEY)) as
      | Record<string, SectionAsked>
      | undefined;
    const prefix = `${toHex(C)}:`;
    const out: ResourceId[] = [];
    for (const [key, a] of Object.entries(all ?? {})) {
      if (!key.startsWith(prefix)) continue;
      const open =
        (a.want !== undefined && a.preview === undefined) ||
        (a.preview !== undefined && a.preview.sent !== true) ||
        (a.turnOn !== undefined && a.turnOn.sent !== true);
      if (open) out.push(fromBase64url(key.slice(prefix.length)) as ResourceId);
    }
    return out;
  }

  /** The periodic step (and on every push of C): queued requests again, the preview once paired. */
  async sync(C: ResourceId, X: ResourceId): Promise<void> {
    const ref = toBase64url(X);
    const key = `${toHex(C)}:${ref}`;
    const port = await this.#d.control(C);
    const state = port?.state() as State | undefined;
    if (port === undefined || state === undefined) return;
    let a = await this.#asked(key);
    if (a.want !== undefined && a.preview === undefined && SectionDriver.paired(state, ref)) {
      if (!this.#runs(state, "preview")) return;
      const now = this.#d.now();
      const filter = a.want;
      a = await this.#save(key, (x) => ({
        ...x,
        preview: { rid: uuid7(now), args: { filter }, at: iso(now) },
      }));
    }
    await this.#send(port, key, ref, "preview", a.preview);
    await this.#send(port, key, ref, "turn-on", a.turnOn);
  }

  /** A§3.5a: an op the bridge says it does not run is not sent (no `service` yet: sent). */
  #runs(state: State | undefined, op: string): boolean {
    const ops = state?.service?.protocol?.ops;
    return ops === undefined || ops.includes(op);
  }

  #facts(state: State | undefined, previousList?: string) {
    return {
      ...(state?.service === undefined ? {} : { service: state.service }),
      ...(previousList === undefined ? {} : { previousList }),
      canTurnOn: this.#runs(state, "turn-on"),
    };
  }

  async #send(
    port: ServiceControlPort,
    key: string,
    ref: string,
    op: string,
    a?: Asked,
  ): Promise<void> {
    if (a === undefined || a.sent === true) return;
    const r = await port
      .commit(
        [
          {
            intent: "request.create",
            rid: a.rid,
            request: { op, binding: ref, args: a.args, client: this.#d.client, at: a.at },
          },
        ],
        `${a.rid}:request`,
      )
      .catch(() => null);
    if (r === null || r.kind === "queued") return;
    const field = op === "preview" ? "preview" : "turnOn";
    await this.#save(key, (x) => {
      const cur = x[field];
      if (cur?.rid !== a.rid) return x;
      return {
        ...x,
        [field]: { ...cur, sent: true, ...(r.kind === "rejected" ? { refused: r.code } : {}) },
      };
    });
  }

  /** What the section panel shows (U П2, П4). */
  async view(
    C: ResourceId,
    X: ResourceId,
    o: {
      readonly section: string;
      readonly online: boolean;
      readonly profileKnown?: boolean;
      /** The Mac's name from the roster (A§3.5a), for a C this plugin does not interpret. */
      readonly roster?: string;
    },
  ): Promise<SectionPanel> {
    // A§3.5a: a newer profile is not interpreted; only the local, roster-based line is shown.
    if (o.profileKnown === false) {
      const facts = { now: this.#d.now(), online: o.online, profileKnown: false } as const;
      const roster = o.roster === undefined ? {} : { roster: o.roster };
      return { kind: "status", line: statusLine({ ...facts, ...roster }) };
    }
    const ref = toBase64url(X);
    const c = toHex(C);
    const a = await this.#asked(`${c}:${ref}`);
    const state = (await this.#d.control(C))?.state() as State | undefined;
    const b = state?.bindings?.[ref];
    const ev = (x?: Asked) => (x === undefined ? undefined : state?.events?.[x.rid]);
    const couldNot = {
      kind: "failed",
      message: `Couldn't connect “${o.section}” to Reminders.`,
      retry: true,
    } as const;
    const failure = (x: Asked | undefined): SectionPanel | undefined => {
      if (x?.refused !== undefined)
        return { kind: "failed", message: "Couldn't send — update Shared Tasks", retry: false };
      const e = ev(x);
      if (e?.state === undefined || !FINAL_BAD.has(e.state)) return undefined;
      if (e.code === "unsupported_op")
        return { kind: "failed", message: updateBridge(state?.service), retry: false };
      if (e.code === "uncertified")
        return { kind: "failed", message: uncertified(state?.service).preview, retry: false };
      return couldNot;
    };
    const preview = (p: NonNullable<ControlBinding["preview"]>) =>
      previewView({ section: o.section, preview: p, ...this.#facts(state, a.lastList) });

    if (a.turnOn !== undefined) {
      const e = ev(a.turnOn);
      if (
        e?.code === "snapshot_changed" &&
        b?.preview !== undefined &&
        b.preview.id !== a.turnOn.args.previewId
      ) {
        const delta =
          (b.preview.counts?.included ?? b.preview.items?.length ?? 0) - a.turnOn.included;
        return { kind: "changed", text: changedText(delta), view: preview(b.preview) };
      }
      // A rejected drift publishes a new preview (A§6.1): wait for it; a failed one is final.
      const bad =
        e?.code === "snapshot_changed" && e.state === "rejected"
          ? { kind: "preparing" as const }
          : failure(a.turnOn);
      if (bad !== undefined) return bad;
    }
    if (b?.state !== undefined && b.state !== "preview") {
      const line = statusLine({
        now: this.#d.now(),
        online: o.online,
        profileKnown: true,
        ...(state?.service === undefined ? {} : { service: state.service }),
        ...(state?.status === undefined ? {} : { status: state.status }),
        binding: b,
      });
      const t = a.turnOn;
      const moved =
        t?.oldList !== undefined && b.list === t.list && b.state === "on" && a.cardSeen !== t.rid;
      const active =
        b.list === undefined || b.list === baseListName(o.section)
          ? {}
          : { activeList: activeListLine(b.list) };
      return moved && t?.oldList !== undefined
        ? {
            kind: "status",
            line,
            ...active,
            card: { text: nowSyncsCard(o.section, t.list, t.oldList).text },
          }
        : { kind: "status", line, ...active };
    }
    if (a.turnOn !== undefined) return { kind: "preparing" };
    if (a.preview !== undefined) {
      // A stale preview is answered by the one C shows instead; with none, it failed.
      const done = ev(a.preview)?.state;
      if (b?.preview !== undefined && (done === "applied" || done === "stale"))
        return { kind: "preview", view: preview(b.preview) };
      return failure(a.preview) ?? { kind: "preparing" };
    }
    if (a.want === undefined) return { kind: "off" };
    const needs =
      state !== undefined && SectionDriver.paired(state, ref) ? "preview" : "pair-section";
    if (state !== undefined && !this.#runs(state, needs))
      return { kind: "failed", message: updateBridge(state.service), retry: false };
    const p = (await this.#d.pairings.all())[c];
    if (p !== undefined && p.binding === ref && PAIR_FAILED.has(p.state)) return couldNot;
    return { kind: "preparing" };
  }
}

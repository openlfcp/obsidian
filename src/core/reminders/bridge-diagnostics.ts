// The connected Reminders bridge as the plugin's diagnostics report shows it
// (LFCP-02-065, MVP 0.6 A§11): only facts read from the control Resource C,
// and only codes and counts of them. The Mac's name, list names, section
// titles, task text and the bridge's own log never get here: a name or a
// title is dropped by construction (the report reads none), and the facts
// below hold nothing but a code, a number or a state.

import type { ControlBinding, ControlService } from "./section-status";

/** What the report prints of the bridge; every string is a code. */
export interface BridgeFacts {
  /** The macOS version the bridge runs on ("15.2"), or null. */
  readonly macos: string | null;
  /** The control protocol version the bridge speaks, or null. */
  readonly protocol: number | null;
  /** Its certification state ("certified"…), or null. */
  readonly certification: string | null;
  /** C's status state ("running"…), or null. */
  readonly state: string | null;
  /** Whole minutes since the last heartbeat; null when none. */
  readonly heartbeatAgeMinutes: number | null;
  /** Bindings (one per shared section) per state. */
  readonly bindings: Readonly<Record<string, number>>;
  /** Needs-attention codes of the bindings that have one, with how many. */
  readonly attention: Readonly<Record<string, number>>;
  /** Open Turn off or Remove phases ("turn-off:waiting"…), with how many. */
  readonly lifecycle: Readonly<Record<string, number>>;
  readonly pendingToApple: number;
  readonly pendingToLfcp: number;
  readonly refused: number;
  readonly unconfirmed: number;
  /** Requests per state of their event ("applied", "failed"…). */
  readonly requests: Readonly<Record<string, number>>;
}

/** The part of C's state this reads (a structural subset of the driver's view). */
export interface ControlStateForDiagnostics {
  readonly service?: ControlService;
  readonly status?: { readonly state?: string; readonly heartbeatAt?: string };
  readonly bindings?: Readonly<Record<string, ControlBinding>>;
  readonly events?: Readonly<Record<string, { readonly state?: string }>>;
}

const bump = (m: Record<string, number>, key: string): void => {
  m[key] = (m[key] ?? 0) + 1;
};
const sorted = (m: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** Codes and counts of C's state; nothing else is copied out of it. */
export function bridgeFacts(state: ControlStateForDiagnostics, now: number): BridgeFacts {
  const bindings: Record<string, number> = {};
  const attention: Record<string, number> = {};
  const lifecycle: Record<string, number> = {};
  const requests: Record<string, number> = {};
  let toApple = 0;
  let toLfcp = 0;
  let refused = 0;
  let unconfirmed = 0;
  for (const b of Object.values(state.bindings ?? {})) {
    bump(bindings, b.state ?? "unknown");
    if (b.needsAttention?.code !== undefined) bump(attention, b.needsAttention.code);
    if (b.lifecycle?.op !== undefined)
      bump(lifecycle, `${b.lifecycle.op}:${b.lifecycle.phase ?? "unknown"}`);
    toApple += b.pending?.toApple ?? 0;
    toLfcp += b.pending?.toLfcp ?? 0;
    refused += b.refused ?? 0;
    unconfirmed += b.unconfirmed ?? 0;
  }
  for (const e of Object.values(state.events ?? {})) bump(requests, e.state ?? "unknown");
  const beat =
    state.status?.heartbeatAt === undefined ? Number.NaN : Date.parse(state.status.heartbeatAt);
  return {
    macos: state.service?.macos ?? null,
    protocol: state.service?.protocol?.v ?? null,
    certification: state.service?.cert?.state ?? null,
    state: state.status?.state ?? null,
    heartbeatAgeMinutes: Number.isNaN(beat) ? null : Math.max(0, Math.floor((now - beat) / 60_000)),
    bindings: sorted(bindings),
    attention: sorted(attention),
    lifecycle: sorted(lifecycle),
    pendingToApple: toApple,
    pendingToLfcp: toLfcp,
    refused,
    unconfirmed,
    requests: sorted(requests),
  };
}

// Local diagnostics (LFCP-02-065): what a user may copy or save to show a
// failure, built on this device and never sent anywhere. Pure.
//
// By default the report holds versions, states, error codes, counts and a
// log of safe events, and nothing a note, a path, a collaboration's name, a
// Task, an identifier, a server address, a key or an invitation could put
// there: collaborations and sections are numbered, events keep only their
// kind and code-like fields. Identifiers and server addresses are added
// only when the user ticks them in the preview (`detailed`). A last pass
// (redact) removes anything shaped like an invitation secret, a ref, a key,
// a path or (by default) an identifier or an address, whatever field it
// came through.

import type { BridgeFacts } from "./reminders/bridge-diagnostics";

/** One safe event: when, what kind, and code-like details only. */
export interface DiagnosticEvent {
  readonly at: number;
  readonly kind: string;
  readonly detail?: Readonly<Record<string, string>>;
}

export interface ResourceFacts {
  /** Hex Resource ID: shown only in a detailed report. */
  readonly id: string;
  readonly profile: string;
  readonly state: string;
  readonly phase: string;
  readonly hosting: string;
  readonly refusalCode: string | null;
  /** Endpoint URLs: shown only in a detailed report. */
  readonly routes: readonly string[];
  readonly controlSeq: string | null;
  readonly dataEpoch: string | null;
  readonly pendingOutbound: number;
  readonly conflicts: number;
  readonly blockedCollaborators: number;
}

export interface SectionFacts {
  /** "<resource>#<section>": shown only in a detailed report. */
  readonly key: string;
  readonly state: string;
  /** Condition kinds and codes (never node IDs or text). */
  readonly conditions: readonly string[];
  readonly pendingBatches: number;
}

/** A kept local candidate (text that could not be shared): its reason and size, never its text. */
export interface KeptCandidate {
  readonly reason: string;
  readonly characters: number;
  /** A refused edit's code (INVALID_INTENT…), when its operation recorded one. */
  readonly code?: string;
  /** The backfill could not tell which section it belongs to (LFCP-03-048). */
  readonly unkeyed?: true;
}

export interface DiagnosticInput {
  readonly generatedAt: number;
  readonly plugin: string;
  readonly obsidian: string;
  readonly platform: string;
  readonly runtime: string;
  /** Why a locked runtime is locked (a LockReason code), when it is. */
  readonly runtimeReason?: string | null;
  /** The runtime's local encryption summary line ("Local encryption: …"), or null. */
  readonly localEncryption: string | null;
  readonly resources: readonly ResourceFacts[];
  readonly sections: readonly SectionFacts[];
  /** Kept local candidates (text that could not be shared): reasons and codes only. */
  readonly candidates: readonly KeptCandidate[];
  /** Notes that are gone and still have projection bases (LFCP-03-048): how many, how old the oldest. */
  readonly missingNotes?: { readonly notes: number; readonly oldestDays: number };
  /**
   * Section Resources of given-up shares still stored on this device
   * (LFCP-03-002), never listed as collaborations: `sent`, their data may
   * have been sent, so they are kept; `deleting`, their deletion failed or
   * has not run, and the next start tries it again.
   */
  readonly keptShares?: { readonly sent: number; readonly deleting: number };
  /** The connected Reminders bridge: codes and counts read from C (A§11), or absent. */
  readonly bridge?: BridgeFacts;
  readonly events: readonly DiagnosticEvent[];
}

/**
 * The shapes a code has: an UPPER_SNAKE error code or state, a lowercase
 * kind or state (with an optional ":CODE"), a version, a profile ID. Free
 * text, mixed case or anything with a space, is not one.
 */
const CODE =
  /^(?:[A-Z][A-Z0-9_]{0,63}|[a-z][a-z0-9-]{0,47}(?::[A-Z][A-Z0-9_]{0,47})?|\d+(?:\.\d+){0,3}(?:-[a-z0-9.]+)?|[a-z0-9]+(?:\.[a-z0-9-]+)+\/\d+)$/;

/** A value as a code, or "(text)" when it is anything else: free text never passes. */
const code = (v: string | null | undefined): string =>
  v === null || v === undefined ? "none" : CODE.test(v) ? v : "(text)";

/** The Data Profiles this plugin knows, named as they are; any other stays "(text)". */
const KNOWN_PROFILES: ReadonlySet<string> = new Set([
  "org.openlfcp.shared-objects.v1",
  "org.openlfcp.shared-sections.v1",
]);
const profile = (v: string): string => (KNOWN_PROFILES.has(v) ? v : code(v));

/** An event from an SDK or plugin event: its kind and its code-like fields only. */
export function safeEvent(
  at: number,
  kind: string,
  fields: Record<string, unknown>,
): DiagnosticEvent {
  const detail: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!["state", "code", "status", "kind", "reason", "diagnostic"].includes(k)) continue;
    if (typeof v === "string" && CODE.test(v)) detail[k] = v;
  }
  return Object.keys(detail).length > 0
    ? { at, kind: code(kind), detail }
    : { at, kind: code(kind) };
}

/** A bounded, in-memory log of safe events (oldest dropped). */
export class DiagnosticLog {
  readonly #events: DiagnosticEvent[] = [];
  constructor(private readonly limit = 200) {}

  add(event: DiagnosticEvent): void {
    this.#events.push(event);
    if (this.#events.length > this.limit) this.#events.splice(0, this.#events.length - this.limit);
  }

  get events(): readonly DiagnosticEvent[] {
    return [...this.#events];
  }
}

const iso = (ms: number): string => new Date(ms).toISOString();

const PATTERNS: readonly [RegExp, string][] = [
  // An invitation link's secret, wherever it is.
  [/#secret=[^\s"'<>]*/gi, "#secret=[removed]"],
  [/\b(?:secret|key|token|password)=[^\s"'<>&]*/gi, "[removed]"],
  // Refs and markers carry Resource and object IDs.
  [/lfcp1:[A-Za-z0-9_-]+(?:#[A-Za-z]+:[0-9a-f-]+)?/g, "lfcp1:[removed]"],
  // Paths of notes and files.
  [/(?:[^\s"'<>]*\/)?[^\s"'<>/]+\.(?:md|canvas|json|txt)\b/gi, "[path]"],
];
const IDENTIFIERS: readonly [RegExp, string][] = [
  [/\b(?:wss?|https?):\/\/[^\s"'<>]+/gi, "[address]"],
  [/\b[0-9a-f]{32,}\b/gi, "[id]"],
  [/\b[A-Za-z0-9_-]{43}\b/g, "[id]"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]"],
];

/** The last pass over the report: secrets always; identifiers and addresses unless detailed. */
export function redact(text: string, detailed: boolean): string {
  let out = text;
  for (const [re, by] of PATTERNS) out = out.replace(re, by);
  if (!detailed) for (const [re, by] of IDENTIFIERS) out = out.replace(re, by);
  return out;
}

/** What Obsidian's Platform says about the device (an iPhone or iPad also reads as macOS). */
export interface PlatformFlags {
  readonly isMobileApp: boolean;
  readonly isIosApp: boolean;
  readonly isAndroidApp: boolean;
  readonly isMacOS: boolean;
  readonly isWin: boolean;
  readonly isLinux: boolean;
}

/** "desktop-macos", "mobile-ios", …: the app's kind, then its OS (the mobile apps first). */
export function platformName(p: PlatformFlags): string {
  const os = p.isIosApp
    ? "ios"
    : p.isAndroidApp
      ? "android"
      : p.isMacOS
        ? "macos"
        : p.isWin
          ? "windows"
          : p.isLinux
            ? "linux"
            : "other";
  return `${p.isMobileApp ? "mobile" : "desktop"}-${os}`;
}

/** C's own codes are lowercase with "_" or "." ("list_missing", "bootstrap.list.unknown"). */
const SNAKE = /^[a-z][a-z0-9_.-]{0,63}(?::[a-z][a-z0-9_.-]{0,63})?$/;
const bridgeCode = (v: string): string => (SNAKE.test(v) ? v : code(v));

const counted = (m: Readonly<Record<string, number>>): string =>
  Object.entries(m)
    .map(([k, n]) => `${bridgeCode(k)} ${n}`)
    .join(", ") || "none";

/** The Reminders bridge's section: its versions, states and counts from C, no names. */
function bridgeLines(b: BridgeFacts | undefined): string[] {
  if (b === undefined) return [];
  return [
    "",
    "Reminders bridge:",
    `  macOS ${code(b.macos)} · protocol ${b.protocol ?? "none"} · certification ${code(b.certification)} · state ${code(b.state)} · last heartbeat ${b.heartbeatAgeMinutes === null ? "none" : `${b.heartbeatAgeMinutes} min ago`}`,
    `  sections by state: ${counted(b.bindings)}`,
    `  needs attention: ${counted(b.attention)}`,
    `  turn off or remove in progress: ${counted(b.lifecycle)}`,
    `  pending to Apple ${b.pendingToApple} · pending to LFCP ${b.pendingToLfcp} · refused ${b.refused} · unconfirmed ${b.unconfirmed}`,
    `  requests by state: ${counted(b.requests)}`,
  ];
}

/** The report as plain text (LFCP-02-065): safe by default, identifiers only when `detailed`. */
export function diagnosticReport(input: DiagnosticInput, detailed: boolean): string {
  const lines: string[] = [
    "Shared Tasks diagnostics",
    `Generated: ${iso(input.generatedAt)}`,
    `Plugin: ${code(input.plugin)} · Obsidian: ${code(input.obsidian)} · Platform: ${code(input.platform)}`,
    `Runtime: ${code(input.runtime)}${
      input.runtimeReason === null || input.runtimeReason === undefined
        ? ""
        : ` (${code(input.runtimeReason)})`
    }`,
    input.localEncryption ?? "Local encryption: unknown",
    detailed
      ? "Includes identifiers and server addresses (chosen in the preview)."
      : "Identifiers, server addresses, names, notes and paths are left out.",
    "",
    `Collaborations: ${input.resources.length}`,
  ];
  input.resources.forEach((r, i) => {
    lines.push(
      `  ${i + 1}. ${profile(r.profile)} · state ${code(r.state)} · phase ${code(r.phase)} · hosting ${code(r.hosting)} · refusal ${code(r.refusalCode)}`,
      `     control seq ${code(r.controlSeq)} · data epoch ${code(r.dataEpoch)} · pending outbound ${r.pendingOutbound} · conflicts ${r.conflicts} · blocked collaborators ${r.blockedCollaborators}`,
    );
    if (detailed) {
      lines.push(`     id ${r.id}`);
      for (const route of r.routes) lines.push(`     route ${route}`);
    }
  });
  lines.push("", `Shared sections: ${input.sections.length}`);
  input.sections.forEach((s, i) => {
    lines.push(
      `  ${i + 1}. state ${code(s.state)} · pending batches ${s.pendingBatches} · conditions ${s.conditions.map(code).join(", ") || "none"}`,
    );
    if (detailed) lines.push(`     key ${s.key}`);
  });
  // Per reason its count, and the codes of those that have one: "rejected 7: INVALID_INTENT 7".
  const reasons = new Map<string, { n: number; codes: Map<string, number> }>();
  for (const c of input.candidates) {
    const r = reasons.get(code(c.reason)) ?? { n: 0, codes: new Map<string, number>() };
    r.n++;
    if (c.code !== undefined) r.codes.set(code(c.code), (r.codes.get(code(c.code)) ?? 0) + 1);
    reasons.set(code(c.reason), r);
  }
  const counted = [...reasons].map(([r, { n, codes }]) =>
    codes.size === 0
      ? `${r} ${n}`
      : `${r} ${n}: ${[...codes].map(([c, k]) => `${c} ${k}`).join(" / ")}`,
  );
  lines.push(
    "",
    `Text kept on this device, not shared: ${input.candidates.length}${
      counted.length === 0 ? "" : ` (${counted.join(", ")})`
    }`,
    ...(input.candidates.some((c) => c.unkeyed === true)
      ? [
          `  of which without a known section: ${input.candidates.filter((c) => c.unkeyed === true).length}`,
        ]
      : []),
    ...(input.missingNotes === undefined || input.missingNotes.notes === 0
      ? []
      : [
          `Bases of notes that are gone: ${input.missingNotes.notes} (oldest ${input.missingNotes.oldestDays} days; kept so a restored note merges, removed after 30 days)`,
        ]),
    ...(input.keptShares === undefined || input.keptShares.sent === 0
      ? []
      : [
          `Given-up shares kept on this device: ${input.keptShares.sent} (not hosted; not deleted, their data may have left this device)`,
        ]),
    ...(input.keptShares === undefined || input.keptShares.deleting === 0
      ? []
      : [
          `Given-up shares to be deleted at the next start: ${input.keptShares.deleting} (never sent; the deletion did not finish)`,
        ]),
    ...bridgeLines(input.bridge),
    "",
    `Recent events: ${input.events.length}`,
  );
  for (const e of input.events) {
    const detail = Object.entries(e.detail ?? {})
      .map(([k, v]) => `${k}=${code(v)}`)
      .join(" ");
    lines.push(`  ${iso(e.at)} ${code(e.kind)}${detail === "" ? "" : ` ${detail}`}`);
  }
  return `${redact(lines.join("\n"), detailed)}\n`;
}

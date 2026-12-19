// The Reminders status of a section and its preview, as the section panel
// words them (MVP 0.6 UX П2, П4; A§3.5, A§3.5a, A§6.1; E28). Pure: the
// facts are what C shows (`service`, `status`, `bindings/<X>`) and what this
// device knows (online, the clock); the texts are the UX's, in English.
//
// П4 priority, top first, for the rows this module words: offline; a C whose
// profile this plugin does not know (A§3.5a: `status` is not read); last
// heard (heartbeatAt older than 3 h 15 min, E28); stopped; needs attention
// and paused; macOS not certified; versions that do not
// match (A§3.5a); finishing; reconnecting; the other binding states of
// the rest (off, needs your answer, partly synced); syncing; up to date (lastCompleteCheckAt ≤ 75 min); last checked.

/** E28: "Up to date" while the last complete check is at most this old. */
export const FRESH_MS = 75 * 60_000;
/** E28: past this, the heartbeat is "Last heard from …" (and the check is "Last checked"). */
export const HEARD_MS = (3 * 60 + 15) * 60_000;

/** The QB10 filter modes and their labels (A§6.1), the order of the "Which tasks" menu. */
export const FILTER_LABELS = {
  default: "Assigned to me, plus unassigned tasks with a due date",
  mine: "Assigned to me",
  all: "All tasks",
} as const;
export type FilterMode = keyof typeof FILTER_LABELS;

/** The exclusion reasons as "Not added: …" words them (U П2); an unknown one takes C's label. */
const NOT_ADDED: Readonly<Record<string, string>> = {
  assigned_to_others: "assigned to others",
  unassigned: "unassigned",
  unassigned_no_due: "unassigned without a due date",
  done: "completed",
  cancelled: "cancelled",
  deleted: "deleted",
  unreadable: "not readable yet",
};

/** The binding states of A§6.1 this plugin knows; another one is "Update Shared Tasks". */
const KNOWN_STATES: ReadonlySet<string> = new Set([
  "connecting",
  "preview",
  "turning-on",
  "on",
  "needs-answer",
  "needs-attention",
  "partly-synced",
  "off",
  "removing",
  "removed",
]);

/** The needs-attention codes of the bridge's support runbook; another one is "Update Shared Tasks" (A§3.5a). */
const KNOWN_ATTENTION: ReadonlySet<string> = new Set([
  "unknown_outcome",
  "ambiguous_match",
  "shared_item",
  "import_ambiguous",
  "foreign_bridge",
  "ownership_lost",
  "migration",
  "bootstrap.list.unknown",
  "bootstrap.marker.unknown",
  "list_missing",
  "helper_unavailable",
  "safe_mode",
]);

/** A needs-attention binding whose code this plugin does not know (A§3.5a). */
export const unknownAttention = (b?: {
  readonly needsAttention?: { readonly code?: string } | null;
}) => {
  const code = b?.needsAttention?.code;
  return code !== undefined && !KNOWN_ATTENTION.has(code);
};

export interface ControlService {
  readonly label?: string;
  readonly macos?: string;
  readonly protocol?: { readonly v?: number; readonly ops?: readonly string[] };
  /** `relation` is not in A§3.2 yet: "untested" picks the second uncertified wording. */
  readonly cert?: { readonly state?: string; readonly relation?: string };
}

export interface ControlPreview {
  readonly id: string;
  readonly planHash: string;
  readonly filter: string;
  readonly list: string;
  readonly items?: readonly string[];
  readonly counts?: Readonly<Record<string, number>>;
  readonly labels?: Readonly<Record<string, string>>;
  readonly excluded?: readonly { readonly reason: string; readonly title: string }[];
  readonly turnOn?: boolean;
}

export interface ControlBinding {
  readonly state?: string;
  /** The binding's generation: a binding-scoped request names it (SERVICE-CONTROL-PROFILE-01 §6.1). */
  readonly generation?: number;
  readonly list?: string;
  readonly lastCompleteCheckAt?: string;
  readonly pending?: { readonly toApple?: number; readonly toLfcp?: number };
  readonly refused?: number;
  readonly unconfirmed?: number;
  readonly needsAttention?: { readonly code?: string } | null;
  /** The phase of an open Turn off or Remove (A§6.3); null once it ended. */
  readonly lifecycle?: { readonly op?: string; readonly phase?: string } | null;
  readonly preview?: ControlPreview;
}

export interface StatusFacts {
  readonly now: number;
  /** This Obsidian has a network connection. */
  readonly online: boolean;
  /** C's profile is one this plugin interprets (A§3.5a); false: only the roster's name is known. */
  readonly profileKnown: boolean;
  /** The Mac's name in the roster, worded when the profile is not known (A§3.5a). */
  readonly roster?: string;
  readonly service?: ControlService;
  readonly status?: { readonly state?: string; readonly heartbeatAt?: string };
  readonly binding?: ControlBinding;
  /** The ops this section needs from the bridge now (A§3.5a: one missing is "Update LFCP Bridge"). */
  readonly needs?: readonly string[];
  /** Local time of day, "14:05" (injected for tests). */
  readonly clock?: (ms: number) => string;
}

export type StatusKind =
  | "offline"
  | "update-plugin"
  | "last-heard"
  | "stopped"
  | "uncertified"
  | "update-bridge"
  | "finishing"
  | "reconnecting"
  | "needs-attention"
  | "paused"
  | "off"
  | "needs-answer"
  | "partly-synced"
  | "syncing"
  | "up-to-date"
  | "last-checked"
  | "none";

export interface StatusLine {
  readonly kind: StatusKind;
  /** The row after "Reminders · " (empty for "none"). */
  readonly text: string;
}

const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The Mac's name as the person reads it. */
export const macName = (s?: ControlService) => s?.label ?? "your Mac";

/** The Mac in C's roster name, "Reminders bridge · MacBook Air (needs Shared Tasks 0.8)" (A§3.5a). */
export function rosterMac(name: string): string | undefined {
  const mac = name
    .replace(/^Reminders bridge · /, "")
    .replace(/ \(needs [^)]*\)$/, "")
    .trim();
  return mac === "" ? undefined : mac;
}

/** The uncertified macOS wording (U П2, П4): "newer" unless C says it is outside the checks. */
export function uncertified(s: ControlService | undefined): {
  readonly line: string;
  readonly preview: string;
} {
  const newer = s?.cert?.relation !== "untested" && s?.cert?.state === "uncertified";
  if (newer) {
    const os = s?.macos === undefined ? "this macOS version" : `macOS ${s.macos}`;
    return {
      line: `We haven't checked ${os} yet — nothing is changed in Reminders`,
      preview: `We haven't checked ${os} yet. We check new macOS versions once our test Macs get them; until then nothing is changed in Reminders.`,
    };
  }
  return {
    line: "This macOS version isn't in our checks — nothing is changed in Reminders",
    preview: "This macOS version isn't in our checks. Updating macOS may help.",
  };
}

/** A§3.5a: the bridge does not run an op this plugin needs. */
export const updateBridge = (s?: ControlService) =>
  `Update LFCP Bridge on ${macName(s)} to use this (menu → Check for Updates…)`;
export const UPDATE_PLUGIN = "Update Shared Tasks to see this";
export const UPDATE_PLUGIN_DETAIL =
  "Update Shared Tasks to see this. You can also answer in LFCP Bridge on your Mac.";

const ago = (ms: number) => {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return "just now";
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ago`;
};

/** Changes refused or not confirmed (A§3.2 `refused`, `unconfirmed`). */
export const unsaved = (b?: ControlBinding) => (b?.refused ?? 0) + (b?.unconfirmed ?? 0);

const partlySyncedText = (n: number) =>
  n > 0 ? `Partly synced — ${plural(n, "change")} couldn't be saved` : "Partly synced";

/** The П4 row of a section, the first condition that holds. */
export function statusLine(f: StatusFacts): StatusLine {
  const line = (kind: StatusKind, text = ""): StatusLine => ({ kind, text });
  if (!f.online) return line("offline", "You're offline — status may be out of date");
  if (!f.profileKnown)
    return line(
      "update-plugin",
      `Reminders bridge · ${f.roster ?? "your Mac"} — update Shared Tasks`,
    );
  const heard = Date.parse(f.status?.heartbeatAt ?? "");
  if (!Number.isNaN(heard) && f.now - heard > HEARD_MS) {
    const at = (f.clock ?? hhmm)(heard);
    return line(
      "last-heard",
      `Last heard from ${macName(f.service)} at ${at} (changes will sync when it's back)`,
    );
  }
  const bridge = f.status?.state;
  if (bridge === "stopped")
    return line("stopped", `Stopped — open LFCP Bridge on ${macName(f.service)}`);
  const b = f.binding;
  const state = b?.state;
  if (state === "needs-attention")
    return unknownAttention(b)
      ? line("update-plugin", UPDATE_PLUGIN)
      : line("needs-attention", "Needs attention");
  if (bridge === "paused") return line("paused", `Paused on ${macName(f.service)}`);
  const cert = f.service?.cert?.state;
  if (cert !== undefined && cert !== "certified")
    return line("uncertified", uncertified(f.service).line);
  // An unknown needsAttention.code is E-025b's, with the needs-attention row.
  if (state !== undefined && !KNOWN_STATES.has(state)) return line("update-plugin", UPDATE_PLUGIN);
  const ops = f.service?.protocol?.ops ?? [];
  if ((f.needs ?? []).some((op) => !ops.includes(op)))
    return line("update-bridge", `Update LFCP Bridge on ${macName(f.service)}`);
  if (
    state === "connecting" ||
    state === "turning-on" ||
    state === "removing" ||
    b?.lifecycle?.op === "remove"
  )
    return line("finishing", "Finishing…");
  if (state === "off") return line("off", "Off");
  if (bridge === "reconnecting") return line("reconnecting", "Reconnecting to Reminders…");
  if (state === "needs-answer") return line("needs-answer", "Needs your answer");
  if (state === "partly-synced") return line("partly-synced", partlySyncedText(unsaved(b)));
  if (state !== "on") return line("none");
  if (unsaved(b) > 0) return line("partly-synced", partlySyncedText(unsaved(b)));
  const pending = (b?.pending?.toApple ?? 0) + (b?.pending?.toLfcp ?? 0);
  if (pending > 0) return line("syncing", `Syncing… · ${plural(pending, "change")}`);
  const checked = Date.parse(b?.lastCompleteCheckAt ?? "");
  if (Number.isNaN(checked)) return line("finishing", "Finishing…");
  const age = f.now - checked;
  if (age <= FRESH_MS) return line("up-to-date", `Up to date · checked ${ago(age)}`);
  return line("last-checked", `Last checked ${ago(age)}`);
}

export interface PreviewView {
  /** The preview shown, which [Turn on] approves (A§6.1). */
  readonly previewId: string;
  readonly planHash: string;
  readonly title: string;
  /** "12 tasks will be added to the list “LFCP · Work”." */
  readonly added: string;
  /** "Not added: 4 assigned to others · …", or undefined when nothing is left out. */
  readonly notAdded?: string;
  /** U П2: a new list while the old one stays (name taken, or connected again). */
  readonly oldList?: string;
  readonly examples: readonly string[];
  readonly filter: string;
  readonly filterLabel: string;
  readonly filters: readonly { readonly mode: FilterMode; readonly label: string }[];
  /** [Turn on] is offered; otherwise `blocked` says why. */
  readonly turnOn: boolean;
  readonly blocked?: string;
}

/** The list a section gets when its name is free (the bridge's LIST_PREFIX). */
export const baseListName = (section: string) => `LFCP · ${section.trim() || "Untitled"}`;

/**
 * The preview card (U П2). A list other than the base name means the base one is taken, by
 * the section's earlier connection or by another list. Only a list this section is known to
 * have synced to (`previousList`) is named as the old one: another may own the base name.
 */
export function previewView(o: {
  readonly section: string;
  readonly preview: ControlPreview;
  /** The list this section last synced to, when known. */
  readonly previousList?: string;
  readonly service?: ControlService;
  /** Whether the bridge runs `turn-on` (A§3.5a). */
  readonly canTurnOn?: boolean;
}): PreviewView {
  const p = o.preview;
  const counts = p.counts ?? {};
  const included = counts.included ?? p.items?.length ?? 0;
  const reasons = Object.entries(counts)
    .filter(([k, n]) => k !== "included" && k !== "excluded" && n > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([k, n]) => `${n} ${NOT_ADDED[k] ?? p.labels?.[k]?.toLowerCase() ?? k}`);
  const old = o.previousList === p.list ? undefined : o.previousList;
  const into = p.list === baseListName(o.section) ? "the list" : "a new list";
  const cert = o.service?.cert?.state;
  const blocked =
    cert !== undefined && cert !== "certified"
      ? uncertified(o.service).preview
      : o.canTurnOn === false
        ? updateBridge(o.service)
        : p.turnOn === false
          ? uncertified(o.service).preview
          : undefined;
  return {
    previewId: p.id,
    planHash: p.planHash,
    title: `Show “${o.section}” in Reminders?`,
    added: `${plural(included, "task")} will be added to ${into} “${p.list}”.`,
    ...(reasons.length === 0 ? {} : { notAdded: `Not added: ${reasons.join(" · ")}.` }),
    ...(old === undefined
      ? {}
      : {
          oldList: `The old list “${old}” stays as it is: its reminders no longer update; their alarms still fire.`,
        }),
    examples: [...(p.items ?? []), ...(p.excluded ?? []).map((e) => e.title)],
    filter: p.filter,
    filterLabel: FILTER_LABELS[p.filter as FilterMode] ?? p.filter,
    filters: (Object.keys(FILTER_LABELS) as FilterMode[]).map((mode) => ({
      mode,
      label: FILTER_LABELS[mode],
    })),
    turnOn: blocked === undefined,
    ...(blocked === undefined ? {} : { blocked }),
  };
}

/** U П2 "preview is out of date": Turn on found the tasks changed; `delta` is new − old included. */
export function changedText(delta: number): string {
  if (delta === 0) return "The tasks changed since you looked.";
  const sign = delta > 0 ? "+" : "-";
  return `The tasks changed since you looked: ${sign}${plural(Math.abs(delta), "task")}.`;
}

/** U П2: the details' line while a section syncs to a list other than its base name. */
export const activeListLine = (list: string) => `Active list: ${list}`;

/** U П2: the card shown once after a section moved to a new list, and the details' line. */
export function nowSyncsCard(section: string, list: string, oldList: string) {
  return {
    text: `“${section}” now syncs to “${list}”. The old list “${oldList}” no longer updates. When you don't need it, delete it in Reminders (open Reminders → right-click “${oldList}” → Delete). Until then its alarms still fire.`,
    activeList: activeListLine(list),
  };
}

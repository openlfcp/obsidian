// A section's questions and the life of its answers through the bridge's control Resource C
// (MVP 0.6 A§3.4, A§7.1, A§7.2; U П3). The bridge asks a question per anomaly in `questions/<qid>`
// (`kind`, `counts`, up to five `items`, the `options` it offers); the plugin words it from them,
// the person answers (`answers/<aid> = {qid, snapshotHash, choice}`), and the bridge's `events/<aid>`
// say how it went: received → applied | failed | stale, or rejected. One card per section, the oldest
// open question first; [Decide later] closes the card on this device only.
//
// The answer is journaled in local state before it is committed: offline it stays "Saved — will be
// sent when you're online" and is committed again under the same operation. Two devices may answer
// the same question: the bridge applies the first and rejects the second (`already_answered`), whose
// card then tells who won. No Obsidian here: the card (ui/question-card.ts) lays out view() and calls
// answer(), decideLater(), showAgain() and acknowledge().

import type { ServiceControlPort, ServiceControlStateView } from "@openlfcp/client";
import { fromBase64url, type ResourceId, toBase64url, toHex } from "@openlfcp/core";
import { uuid7 } from "../identity/section-pairing";
import { baseListName, type ControlBinding, type ControlService } from "./section-status";

/** Local state: what this device answered and did with each section's cards, by `<C hex>:<X ref>`. */
export const ANSWERS_KEY = "reminders-section-answers";

/** The question as C shows it (SERVICE-CONTROL-PROFILE-01 `Question`). */
export interface ControlQuestion {
  readonly binding: string;
  readonly kind: string;
  readonly snapshotHash: string;
  readonly items?: readonly string[];
  readonly counts?: Readonly<Record<string, number | bigint>>;
  readonly actor?: string;
  readonly options?: readonly string[];
  readonly at: string;
  readonly resolved?: { readonly answerId: string; readonly choice: string };
  readonly superseded?: { readonly by: string };
}

interface ControlEvent {
  readonly state?: string;
  readonly code?: string;
  readonly detail?: string;
}

type State = ServiceControlStateView & {
  readonly service?: ControlService;
  readonly bindings?: Readonly<Record<string, ControlBinding>>;
  readonly questions?: Readonly<Record<string, ControlQuestion>>;
  readonly answers?: Readonly<Record<string, { readonly qid: string }>>;
  readonly events?: Readonly<Record<string, ControlEvent>>;
};

interface Answered {
  readonly aid: string;
  readonly choice: string;
  readonly snapshotHash: string;
  readonly at: string;
  /** C acknowledged it (or refused it: `refused` holds the code). */
  readonly sent?: true;
  readonly refused?: string;
  /** The final outcome once seen, kept so C's cleanup of the event cannot turn it back to "sent". */
  readonly settled?: {
    readonly outcome: Outcome;
    readonly text: string;
    readonly failed?: true;
  };
}

interface SectionAnswers {
  /** By qid: the latest answer of this device. */
  readonly answers?: Readonly<Record<string, Answered>>;
  /** Decide later: the questions whose card is closed here. */
  readonly later?: readonly string[];
  /** The questions whose card was shown here ("Resolved by itself" is told only of these). */
  readonly seen?: readonly string[];
  /** The outcomes (by qid) the person has read. */
  readonly read?: readonly string[];
}

const KEEP = 50;
const last = <T>(xs: readonly T[] | undefined, x: T): T[] =>
  [...(xs ?? []).filter((y) => y !== x), x].slice(-KEEP);

/** The question kinds this plugin words (the bridge's `QUESTION_KINDS`); another is the generic card. */
export const KNOWN_KINDS: ReadonlySet<string> = new Set([
  "unlink-deleted",
  "unlink-moved",
  "unlink-task-gone",
  "unlink-out-of-filter",
  "unlink-mixed",
  "import",
  "status-apple-completed",
  "status-apple-reopened",
  "status-lfcp-completed",
  "status-mixed",
  "count-drop-apple",
  "count-drop-lfcp",
  "backlog",
  "helper-unavailable",
  "helper-stall",
]);

export const GENERIC_QUESTION =
  "Update Shared Tasks to see this. You can also answer in LFCP Bridge on your Mac.";
export const SAVED = "Saved — will be sent when you're online.";
export const SENT = "Sent — waiting for your Mac.";
export const DONE = "Done.";
export const STALE = "Things changed — here's the updated question.";
export const BY_ITSELF = "Resolved by itself.";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const count = (q: ControlQuestion, key: string) => Number(q.counts?.[key] ?? 0);

export interface QuestionButton {
  readonly choice: string;
  readonly label: string;
}

export interface QuestionCard {
  readonly qid: string;
  readonly snapshotHash: string;
  readonly text: string;
  /** U П3: a second sentence in italics (what a choice loses), shown under the buttons. */
  readonly note?: string;
  readonly examples: readonly string[];
  readonly buttons: readonly QuestionButton[];
  /** "“Work” waits until you answer. Other sections keep syncing." */
  readonly waits: string;
  readonly decideLater: boolean;
  /** [Export diagnostics] is offered (helper failures). */
  readonly diagnostics: boolean;
}

/** One line under or instead of the card: where an answer is, or how a question ended. */
export interface QuestionLine {
  readonly key: string;
  readonly text: string;
  /** Final: [OK] reads it and it goes. */
  readonly final: boolean;
  readonly failed?: true;
}

export interface QuestionPanel {
  readonly card?: QuestionCard;
  readonly lines: readonly QuestionLine[];
  /** The card was closed with [Decide later] on this device: [Show the question] opens it again. */
  readonly deferred?: string;
}

interface Words {
  readonly text: string;
  readonly note?: string;
  readonly labels: Readonly<Record<string, string>>;
}

/** The U П3 table: the words of a kind, from its counts. `list` is the binding's Reminders list. */
function words(
  q: ControlQuestion,
  o: { section: string; list: string; mac: string },
): Words | undefined {
  const s = `“${o.section}”`;
  const n = (key: string, alt = "unlinks") => count(q, key) || count(q, alt);
  const total = n("statusChanges");
  const by = q.actor === undefined || q.actor === "" ? undefined : q.actor;
  switch (q.kind) {
    case "unlink-deleted": {
      const c = n("deleted_in_apple");
      return {
        text: `${plural(c, "reminder was", "reminders were")} deleted in Reminders. ${c === 1 ? "Its task stays" : "Their tasks stay"} in ${s}.`,
        note: "New reminders won't have the old notes, alarms or repeat settings.",
        labels: { accept: "Stop syncing them", recreate: "Create new reminders from these tasks" },
      };
    }
    case "unlink-task-gone": {
      const c = n("task_gone");
      const who =
        by === undefined
          ? `${plural(c, "task was", "tasks were")} deleted from`
          : `${by} deleted ${plural(c, "task")} from`;
      return {
        text: `${who} ${s}. ${c === 1 ? "Its reminder stays but stops" : "Their reminders stay but stop"} syncing.`,
        labels: { accept: "OK" },
      };
    }
    case "unlink-moved": {
      const c = n("moved_out");
      return {
        text: `${plural(c, "reminder was", "reminders were")} moved to another list and will stop syncing.`,
        labels: { accept: "OK" },
      };
    }
    case "unlink-out-of-filter": {
      const c = n("out_of_filter");
      return {
        text: `${plural(c, "task")} no longer ${c === 1 ? "matches" : "match"} this list's filter (for example, they lost their due date or were assigned to someone else). Stop syncing their reminders? The reminders stay, but they no longer update; their alarms still fire.`,
        labels: { accept: "Stop syncing them" },
      };
    }
    case "unlink-mixed": {
      const outOfFilter = count(q, "out_of_filter");
      const parts = [
        [count(q, "deleted_in_apple"), "deleted in Reminders"],
        [count(q, "task_gone"), `deleted in ${s}`],
        [count(q, "moved_out"), "moved"],
        [outOfFilter, `no longer ${outOfFilter === 1 ? "matches" : "match"} the filter`],
      ] as const;
      const shown = parts.filter(([c]) => c > 0);
      const sum = shown.reduce((t, [c]) => t + c, 0) || count(q, "unlinks");
      const detail =
        shown.length === 0 ? "" : `: ${shown.map(([c, w]) => `${c} ${w}`).join(" · ")}`;
      return {
        text: `${plural(sum, "reminder")} will stop syncing${detail}.`,
        labels: { accept: "Stop syncing them" },
      };
    }
    case "import": {
      const c = n("imports", "imports");
      return {
        text: `${plural(c, "new reminder")} in “${o.list}”. Add them to ${s}?`,
        labels: { accept: "Add them", suppress: "Keep only in Reminders" },
      };
    }
    case "status-apple-completed":
      return {
        text: `${plural(total, "reminder was", "reminders were")} completed in Reminders. Complete the tasks too?`,
        labels: { accept: "Complete the tasks", prefer_lfcp_status: "Reopen the reminders" },
      };
    case "status-apple-reopened":
      return {
        text: `${plural(total, "reminder was", "reminders were")} reopened in Reminders. Reopen the tasks too?`,
        note: "Completion dates come back without the time.",
        labels: { accept: "Reopen the tasks", prefer_lfcp_status: "Complete the reminders again" },
      };
    case "status-lfcp-completed":
      return {
        text: `${by === undefined ? `${plural(total, "task was", "tasks were")} completed` : `${by} completed ${plural(total, "task")}`} in ${s}. Complete the reminders?`,
        labels: { accept: "Complete the reminders", reopen: "Reopen the tasks for everyone" },
      };
    case "status-mixed":
      return {
        text: `${plural(total, "task")} changed status at once. Sync these changes?`,
        labels: { accept: "Yes, sync them" },
      };
    case "count-drop-apple": {
      const gone = Math.max(0, count(q, "appleBefore") - count(q, "apple")) || count(q, "apple");
      return {
        text: `${plural(gone, "reminder is", "reminders are")} missing from “${o.list}”.`,
        labels: { accept: "Stop syncing them" },
      };
    }
    case "count-drop-lfcp": {
      const gone = Math.max(0, count(q, "lfcpBefore") - count(q, "lfcp")) || count(q, "lfcp");
      return {
        text: `${plural(gone, "task is", "tasks are")} no longer in ${s}.`,
        labels: { accept: "Yes, they were removed" },
      };
    }
    case "backlog":
      return {
        text: `${plural(count(q, "backlog"), "change is", "changes are")} waiting to sync to Reminders.`,
        labels: { accept: "Sync them" },
      };
    case "helper-unavailable":
      return { text: `Reminders isn't responding on ${o.mac}.`, labels: { retry: "Try again" } };
    case "helper-stall":
      return {
        text: `Reminders got stuck reading “${o.list}” (often a repeating reminder).`,
        labels: { retry: "Try again" },
      };
    default:
      return undefined;
  }
}

/** The card of a question (U П3): the generic one when its kind, or all its options, are unknown. */
export function questionCard(
  qid: string,
  q: ControlQuestion,
  o: { readonly section: string; readonly list?: string; readonly mac: string },
): QuestionCard {
  const w = words(q, { section: o.section, list: o.list ?? baseListName(o.section), mac: o.mac });
  const buttons = (q.options ?? []).flatMap((choice) => {
    const label = w?.labels[choice];
    return label === undefined ? [] : [{ choice, label }];
  });
  const helper = q.kind === "helper-unavailable" || q.kind === "helper-stall";
  const known = w !== undefined && buttons.length > 0;
  return {
    qid,
    snapshotHash: q.snapshotHash,
    text: known ? w.text : GENERIC_QUESTION,
    ...(known && w.note !== undefined && buttons.some((b) => b.choice !== "accept")
      ? { note: w.note }
      : {}),
    examples: known ? (q.items ?? []).slice(0, 5) : [],
    buttons: known ? buttons : [],
    waits: `“${o.section}” waits until you answer. Other sections keep syncing.`,
    decideLater: known && !helper,
    diagnostics: known && helper,
  };
}

/** What a choice did, for "Answered on MacBook Air: stopped syncing 4 reminders." */
export function answeredText(q: ControlQuestion | undefined, choice: string): string {
  const unlinked =
    q?.kind.startsWith("unlink-") === true || q?.kind.startsWith("count-drop-") === true;
  const done: Record<string, string> = {
    recreate: "created new reminders",
    suppress: "kept them only in Reminders",
    retry: "tried again",
    reopen: "reopened the tasks",
  };
  if (choice === "prefer_lfcp_status")
    return q?.kind === "status-apple-reopened"
      ? "completed the reminders again"
      : "reopened the reminders";
  if (choice !== "accept") return done[choice] ?? "answered";
  if (unlinked)
    return q?.kind === "unlink-task-gone" || q?.kind === "unlink-moved" ? "OK" : "stopped syncing";
  switch (q?.kind) {
    case "import":
      return "added them";
    case "status-apple-completed":
      return "completed the tasks";
    case "status-apple-reopened":
      return "reopened the tasks";
    case "status-lfcp-completed":
      return "completed the reminders";
    case "backlog":
      return "synced them";
    default:
      return "synced these changes";
  }
}

const IN_FLIGHT: ReadonlySet<string> = new Set(["received", "executing"]);
const STALE_CODES: ReadonlySet<string> = new Set(["snapshot_changed", "stale_generation"]);
const readable = (code?: string) => (code ?? "unknown").replace(/_/g, " ");

/** Where an answer of this device is (A§3.4): the order is the answer's life. */
type Outcome =
  | "queued"
  | "refused"
  | "sent"
  | "received"
  | "applied"
  | "stale"
  | "answered-first"
  | "failed";

function outcomeOf(w: Answered, ev: ControlEvent | undefined): Outcome {
  if (w.settled !== undefined) return w.settled.outcome;
  if (w.refused !== undefined) return "refused";
  if (w.sent !== true) return "queued";
  if (ev?.state === undefined) return "sent";
  if (IN_FLIGHT.has(ev.state)) return "received";
  if (ev.state === "applied") return "applied";
  if (ev.state === "stale" || (ev.code !== undefined && STALE_CODES.has(ev.code))) return "stale";
  return ev.code === "already_answered" ? "answered-first" : "failed";
}

/** An answer that is not over: its card stays closed (a failed or stale one may be given again). */
const UNDER_WAY: ReadonlySet<Outcome> = new Set(["queued", "sent", "received", "applied"]);

export interface SectionQuestionsDeps {
  readonly control: (C: ResourceId) => Promise<ServiceControlPort | undefined>;
  readonly localState: () => {
    get(key: string): Promise<unknown>;
    update(key: string, change: (value: unknown) => unknown): Promise<void>;
  };
  readonly now: () => number;
}

const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

export class SectionQuestions {
  readonly #d: SectionQuestionsDeps;

  constructor(deps: SectionQuestionsDeps) {
    this.#d = deps;
  }

  #key = (C: ResourceId, X: ResourceId) => `${toHex(C)}:${toBase64url(X)}`;

  async #read(key: string): Promise<SectionAnswers> {
    const all = (await this.#d.localState().get(ANSWERS_KEY)) as
      | Record<string, SectionAnswers>
      | undefined;
    return all?.[key] ?? {};
  }

  async #save(key: string, change: (a: SectionAnswers) => SectionAnswers): Promise<SectionAnswers> {
    let out: SectionAnswers = {};
    await this.#d.localState().update(ANSWERS_KEY, (all) => {
      const map = (all ?? {}) as Record<string, SectionAnswers>;
      out = change(map[key] ?? {});
      return { ...map, [key]: out };
    });
    return out;
  }

  /** [a choice] on the card: journals the answer, then commits it (queued when C is not reachable). */
  async answer(
    C: ResourceId,
    X: ResourceId,
    card: Pick<QuestionCard, "qid" | "snapshotHash">,
    choice: string,
  ): Promise<void> {
    const state = (await this.#d.control(C))?.state() as State | undefined;
    const now = this.#d.now();
    await this.#save(this.#key(C, X), (a) => {
      const own = a.answers?.[card.qid];
      // An answer still under way stands; a failed or stale one may be given again.
      if (own !== undefined && UNDER_WAY.has(outcomeOf(own, state?.events?.[own.aid]))) return a;
      return {
        ...a,
        answers: {
          ...a.answers,
          [card.qid]: { aid: uuid7(now), choice, snapshotHash: card.snapshotHash, at: iso(now) },
        },
        read: (a.read ?? []).filter((q) => q !== card.qid),
      };
    });
    await this.flush(C, X);
  }

  /** The answers of the section not yet acknowledged by C, committed again under their operation. */
  async flush(C: ResourceId, X: ResourceId): Promise<void> {
    const key = this.#key(C, X);
    const port = await this.#d.control(C);
    if (port === undefined) return;
    const a = await this.#read(key);
    for (const [qid, w] of Object.entries(a.answers ?? {})) {
      if (w.sent === true) continue;
      const r = await port
        .commit(
          [
            {
              intent: "answer.create",
              aid: w.aid,
              answer: { qid, snapshotHash: w.snapshotHash, choice: w.choice, at: w.at },
            },
          ],
          `${w.aid}:answer`,
        )
        .catch(() => null);
      if (r === null || r.kind === "queued") continue;
      await this.#save(key, (x) => {
        const cur = x.answers?.[qid];
        if (cur?.aid !== w.aid) return x;
        return {
          ...x,
          answers: {
            ...x.answers,
            [qid]: { ...cur, sent: true, ...(r.kind === "rejected" ? { refused: r.code } : {}) },
          },
        };
      });
    }
  }

  /** The sections of C with an answer not yet acknowledged: the periodic step flushes each. */
  async queued(C: ResourceId): Promise<ResourceId[]> {
    const all = (await this.#d.localState().get(ANSWERS_KEY)) as
      | Record<string, SectionAnswers>
      | undefined;
    const prefix = `${toHex(C)}:`;
    return Object.entries(all ?? {})
      .filter(
        ([k, a]) =>
          k.startsWith(prefix) && Object.values(a.answers ?? {}).some((w) => w.sent !== true),
      )
      .map(([k]) => fromBase64url(k.slice(prefix.length)) as ResourceId);
  }

  /** [Decide later]: the card closes on this device; nothing is sent. */
  async decideLater(C: ResourceId, X: ResourceId, qid: string): Promise<void> {
    await this.#save(this.#key(C, X), (a) => ({ ...a, later: last(a.later, qid) }));
  }

  /** [Show the question] after Decide later. */
  async showAgain(C: ResourceId, X: ResourceId, qid: string): Promise<void> {
    await this.#save(this.#key(C, X), (a) => ({
      ...a,
      later: (a.later ?? []).filter((q) => q !== qid),
    }));
  }

  /** [OK] on a line that told how a question ended. */
  async acknowledge(C: ResourceId, X: ResourceId, qid: string): Promise<void> {
    await this.#save(this.#key(C, X), (a) => {
      const { [qid]: _gone, ...answers } = a.answers ?? {};
      return {
        ...a,
        answers,
        seen: (a.seen ?? []).filter((q) => q !== qid),
        read: (a.read ?? []).filter((q) => q !== qid),
      };
    });
  }

  /** What the section shows of its questions (U П3), from C and this device's journal. */
  async view(
    C: ResourceId,
    X: ResourceId,
    o: { readonly section: string },
  ): Promise<QuestionPanel> {
    const ref = toBase64url(X);
    const key = this.#key(C, X);
    const state = (await this.#d.control(C))?.state() as State | undefined;
    if (state === undefined) return { lines: [] };
    const mine = await this.#read(key);
    const mac = state.service?.label ?? "your Mac";
    const list = state.bindings?.[ref]?.list;
    const all = Object.entries(state.questions ?? {})
      .filter(([, q]) => q.binding === ref)
      .sort(([a, p], [b, q]) => (p.at < q.at ? -1 : p.at > q.at ? 1 : a < b ? -1 : 1));
    const open = all.filter(([, q]) => q.resolved === undefined && q.superseded === undefined);
    const lines: QuestionLine[] = [];
    const read = new Set(mine.read ?? []);
    const line = (qid: string, text: string, final: boolean, failed = false) => {
      if (final && read.has(qid)) return;
      lines.push({ key: qid, text, final, ...(failed ? { failed: true as const } : {}) });
    };

    // The person's own answers, by their events (A§3.3, A§3.4).
    for (const [qid, w] of Object.entries(mine.answers ?? {})) {
      const q = state.questions?.[qid];
      const out = outcomeOf(w, state.events?.[w.aid]);
      const ev = state.events?.[w.aid];
      const others = open.some(([id]) => id !== qid);
      if (w.settled !== undefined) {
        line(qid, w.settled.text, true, w.settled.failed === true);
        continue;
      }
      const before = lines.length;
      switch (out) {
        case "refused":
          line(qid, "Couldn't send — update Shared Tasks", true, true);
          break;
        case "queued":
          line(qid, SAVED, false);
          break;
        case "sent":
          line(qid, SENT, false);
          break;
        case "received":
          // A Restore waits for the section's other question (A§7.2).
          line(
            qid,
            others && w.choice !== "accept" && w.choice !== "retry"
              ? `Waiting for the other question in “${o.section}”.`
              : `Received on ${mac}.`,
            false,
          );
          break;
        case "applied":
          line(qid, q?.superseded?.by === "vanished" ? BY_ITSELF : DONE, true);
          break;
        case "stale":
          if (q?.superseded?.by === "vanished") line(qid, BY_ITSELF, true);
          else if (q?.superseded?.by === "answered")
            line(qid, `Couldn't apply: ${ev?.detail ?? readable(ev?.code)}.`, true, true);
          else line(qid, STALE, true);
          break;
        case "answered-first":
          line(
            qid,
            `Answered on ${mac}${q?.resolved === undefined ? "" : `: ${answeredText(q, q.resolved.choice)}`}.`,
            true,
          );
          break;
        default:
          line(qid, `Couldn't apply: ${ev?.detail ?? readable(ev?.code)}.`, true, true);
      }
      const shown = lines.length > before ? lines[lines.length - 1] : undefined;
      if (shown?.final === true && ev !== undefined)
        await this.#save(key, (a) => {
          const cur = a.answers?.[qid];
          if (cur?.aid !== w.aid || cur.settled !== undefined) return a;
          const settled = {
            outcome: out,
            text: shown.text,
            ...(shown.failed === true ? { failed: true as const } : {}),
          };
          return { ...a, answers: { ...a.answers, [qid]: { ...cur, settled } } };
        });
    }

    // What others did to questions this card showed: answered on the Mac or elsewhere, or gone.
    const seen = new Set(mine.seen ?? []);
    for (const [qid, q] of all) {
      if (mine.answers?.[qid] !== undefined) continue;
      if (!seen.has(qid)) continue;
      if (q.resolved !== undefined)
        line(qid, `Answered on ${mac}: ${answeredText(q, q.resolved.choice)}.`, true);
      else if (q.superseded?.by === "vanished") line(qid, BY_ITSELF, true);
      else if (q.superseded?.by === "answered") line(qid, `Answered on ${mac}.`, true);
      else if (q.superseded !== undefined) line(qid, STALE, true);
    }

    // The card: the oldest open question this device has not answered or put off.
    const answering = (qid: string) => {
      const w = mine.answers?.[qid];
      if (w === undefined) return false;
      const out = outcomeOf(w, state.events?.[w.aid]);
      return UNDER_WAY.has(out) || out === "answered-first";
    };
    const next = open.find(([qid]) => !answering(qid));
    if (next === undefined) return { lines };
    const [qid, q] = next;
    if (mine.later?.includes(qid) === true) return { lines, deferred: qid };
    if (!seen.has(qid)) await this.#save(key, (a) => ({ ...a, seen: last(a.seen, qid) }));
    const card = questionCard(qid, q, {
      section: o.section,
      ...(list === undefined ? {} : { list }),
      mac,
    });
    return { card, lines };
  }
}

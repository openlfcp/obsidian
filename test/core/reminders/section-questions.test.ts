// E-026 (MVP 0.6 U П3; A§3.4, A§7.2): the section's question cards and the life of an answer.
// The words of every row of the U П3 table from the bridge's kinds and counts, [Decide later], an
// answer queued → sent → received → applied | failed | stale, "Waiting for the other question",
// "Resolved by itself", two devices answering one question, and the mobile row (status only).

import { type ResourceId, toBase64url } from "@openlfcp/core";
import { beforeEach, describe, expect, it } from "vitest";
import {
  type ControlQuestion,
  questionCard,
  SectionQuestions,
} from "../../../src/core/reminders/section-questions";
import { renderQuestions } from "../../../src/obsidian/ui/question-card";
import { FakeElement } from "../../mocks/obsidian";
import { FakeControl } from "../../support/fake-control";

const NOW = Date.parse("2026-12-19T10:00:00Z");
const C = new Uint8Array(32).fill(1) as ResourceId;
const X = new Uint8Array(32).fill(2) as ResourceId;
const REF = toBase64url(X);
const mac = "MacBook Air";
const o = { section: "Work", list: "LFCP · Work", mac };

const q = (kind: string, counts: Record<string, number>, rest: Partial<ControlQuestion> = {}) =>
  ({
    binding: REF,
    kind,
    snapshotHash: "h1",
    items: [],
    counts,
    options: ["accept"],
    at: "2026-12-19T09:00:00Z",
    ...rest,
  }) as ControlQuestion;

describe("the words of the U П3 table", () => {
  const text = (question: ControlQuestion) => questionCard("q1", question, o).text;
  const labels = (question: ControlQuestion) =>
    questionCard("q1", question, o).buttons.map((b) => b.label);

  it("deleted in Reminders, with Create new reminders and its note", () => {
    const card = questionCard(
      "q1",
      q("unlink-deleted", { deleted_in_apple: 4 }, { options: ["accept", "recreate"] }),
      o,
    );
    expect(card.text).toBe("4 reminders were deleted in Reminders. Their tasks stay in “Work”.");
    expect(card.buttons.map((b) => b.label)).toEqual([
      "Stop syncing them",
      "Create new reminders from these tasks",
    ]);
    expect(card.note).toBe("New reminders won't have the old notes, alarms or repeat settings.");
    expect(card.decideLater).toBe(true);
    expect(card.waits).toBe("“Work” waits until you answer. Other sections keep syncing.");
  });

  it("says one reminder in the singular", () => {
    expect(text(q("unlink-deleted", { deleted_in_apple: 1 }))).toBe(
      "1 reminder was deleted in Reminders. Its task stays in “Work”.",
    );
  });

  it("deleted in the section by Anna, or by nobody named", () => {
    expect(text(q("unlink-task-gone", { task_gone: 4 }, { actor: "Anna" }))).toBe(
      "Anna deleted 4 tasks from “Work”. Their reminders stay but stop syncing.",
    );
    expect(text(q("unlink-task-gone", { task_gone: 4 }))).toBe(
      "4 tasks were deleted from “Work”. Their reminders stay but stop syncing.",
    );
    expect(labels(q("unlink-task-gone", { task_gone: 4 }))).toEqual(["OK"]);
  });

  it("moved, out of the filter, and mixed causes", () => {
    expect(text(q("unlink-moved", { moved_out: 3 }))).toBe(
      "3 reminders were moved to another list and will stop syncing.",
    );
    expect(text(q("unlink-out-of-filter", { out_of_filter: 4 }))).toBe(
      "4 tasks no longer match this list's filter (for example, they lost their due date or were assigned to someone else). Stop syncing their reminders? The reminders stay, but they no longer update; their alarms still fire.",
    );
    const mixed = q("unlink-mixed", { deleted_in_apple: 4, moved_out: 2, out_of_filter: 1 });
    expect(text(mixed)).toBe(
      "7 reminders will stop syncing: 4 deleted in Reminders · 2 moved · 1 no longer matches the filter.",
    );
    expect(labels(mixed)).toEqual(["Stop syncing them"]);
  });

  it("mass import", () => {
    const card = questionCard(
      "q1",
      q("import", { imports: 12 }, { options: ["accept", "suppress"] }),
      o,
    );
    expect(card.text).toBe("12 new reminders in “LFCP · Work”. Add them to “Work”?");
    expect(card.buttons.map((b) => b.label)).toEqual(["Add them", "Keep only in Reminders"]);
  });

  it("status changes: completed, reopened, by someone else, mixed", () => {
    const both = { options: ["accept", "prefer_lfcp_status"] };
    const done = questionCard("q1", q("status-apple-completed", { statusChanges: 8 }, both), o);
    expect(done.text).toBe("8 reminders were completed in Reminders. Complete the tasks too?");
    expect(done.buttons.map((b) => b.label)).toEqual([
      "Complete the tasks",
      "Reopen the reminders",
    ]);
    const reopened = questionCard("q1", q("status-apple-reopened", { statusChanges: 8 }, both), o);
    expect(reopened.text).toBe("8 reminders were reopened in Reminders. Reopen the tasks too?");
    expect(reopened.note).toBe("Completion dates come back without the time.");
    expect(reopened.buttons.map((b) => b.label)).toEqual([
      "Reopen the tasks",
      "Complete the reminders again",
    ]);
    const anna = q(
      "status-lfcp-completed",
      { statusChanges: 8 },
      {
        actor: "Anna",
        options: ["accept", "reopen"],
      },
    );
    expect(text(anna)).toBe("Anna completed 8 tasks in “Work”. Complete the reminders?");
    expect(labels(anna)).toEqual(["Complete the reminders", "Reopen the tasks for everyone"]);
    const mixed = q("status-mixed", { statusChanges: 8 });
    expect(text(mixed)).toBe("8 tasks changed status at once. Sync these changes?");
    expect(labels(mixed)).toEqual(["Yes, sync them"]);
  });

  it("count drops and the backlog", () => {
    expect(text(q("count-drop-apple", { apple: 3, appleBefore: 12 }))).toBe(
      "9 reminders are missing from “LFCP · Work”.",
    );
    expect(labels(q("count-drop-apple", { apple: 3, appleBefore: 12 }))).toEqual([
      "Stop syncing them",
    ]);
    expect(text(q("count-drop-lfcp", { lfcp: 8, lfcpBefore: 20 }))).toBe(
      "12 tasks are no longer in “Work”.",
    );
    expect(labels(q("count-drop-lfcp", { lfcp: 8, lfcpBefore: 20 }))).toEqual([
      "Yes, they were removed",
    ]);
    expect(text(q("backlog", { backlog: 250 }))).toBe(
      "250 changes are waiting to sync to Reminders.",
    );
    expect(labels(q("backlog", { backlog: 250 }))).toEqual(["Sync them"]);
  });

  it("helper failures: Try again and Export diagnostics, no Decide later", () => {
    const down = questionCard("q1", q("helper-unavailable", {}, { options: ["retry"] }), o);
    expect(down.text).toBe("Reminders isn't responding on MacBook Air.");
    expect(down.buttons.map((b) => b.label)).toEqual(["Try again"]);
    expect(down.diagnostics).toBe(true);
    expect(down.decideLater).toBe(false);
    const stuck = questionCard("q1", q("helper-stall", {}, { options: ["retry"] }), o);
    expect(stuck.text).toBe(
      "Reminders got stuck reading “LFCP · Work” (often a repeating reminder).",
    );
  });

  it("shows the examples, five at most", () => {
    const items = ["a", "b", "c", "d", "e", "f"];
    expect(questionCard("q1", q("backlog", { backlog: 6 }, { items }), o).examples).toEqual(
      items.slice(0, 5),
    );
  });

  it("an unknown kind, or only unknown options, is the generic card without buttons", () => {
    const generic =
      "Update Shared Tasks to see this. You can also answer in LFCP Bridge on your Mac.";
    const unknown = questionCard("q1", q("something-new", {}), o);
    expect(unknown.text).toBe(generic);
    expect(unknown.buttons).toEqual([]);
    expect(unknown.decideLater).toBe(false);
    const options = questionCard("q1", q("backlog", { backlog: 3 }, { options: ["later"] }), o);
    expect(options.text).toBe(generic);
    // A known kind keeps the buttons it knows and ignores the option it does not.
    expect(
      questionCard("q1", q("backlog", { backlog: 3 }, { options: ["accept", "new"] }), o).buttons,
    ).toHaveLength(1);
  });
});

describe("the life of an answer", () => {
  let control: FakeControl;
  let questions: SectionQuestions;
  let store: Map<string, unknown>;
  let now: number;

  const ask = (qid: string, question: ControlQuestion) => {
    control.data.questions[qid] = question as never;
  };
  const view = () => questions.view(C, X, { section: "Work" });
  const lines = async () => (await view()).lines.map((l) => l.text);
  const answerOf = () => Object.keys(control.data.answers)[0] as string;

  beforeEach(() => {
    now = NOW;
    store = new Map();
    control = new FakeControl(C, new Uint8Array(32).fill(3) as never);
    control.data.service = { label: mac };
    control.data.bindings[REF] = { state: "needs-answer", list: "LFCP · Work" };
    questions = new SectionQuestions({
      control: async () => control,
      localState: () => ({
        get: async (k) => store.get(k),
        update: async (k, change) => void store.set(k, change(store.get(k))),
      }),
      now: () => now,
    });
    ask("q1", q("unlink-deleted", { deleted_in_apple: 4 }, { options: ["accept", "recreate"] }));
  });

  const answer = async (qid = "q1", choice = "accept") => {
    const card = (await view()).card;
    if (card === undefined) throw new Error("no card");
    await questions.answer(C, X, { qid, snapshotHash: card.snapshotHash }, choice);
  };

  it("offline: Saved, then Sent once C takes it, Received, Done", async () => {
    expect((await view()).card?.qid).toBe("q1");
    control.answer = "queued";
    await answer();
    expect(await lines()).toEqual(["Saved — will be sent when you're online."]);
    expect((await view()).card).toBeUndefined();
    expect(await questions.queued(C)).toEqual([X]);

    control.answer = "acknowledged";
    await questions.flush(C, X);
    expect(await lines()).toEqual(["Sent — waiting for your Mac."]);
    expect(await questions.queued(C)).toEqual([]);
    const sent = control.data.answers[answerOf()];
    expect(sent).toMatchObject({ qid: "q1", snapshotHash: "h1", choice: "accept" });

    control.data.events[answerOf()] = { state: "received" };
    expect(await lines()).toEqual(["Received on MacBook Air."]);
    control.data.events[answerOf()] = { state: "applied" };
    ask(
      "q1",
      q(
        "unlink-deleted",
        { deleted_in_apple: 4 },
        {
          resolved: { answerId: answerOf(), choice: "accept" },
        },
      ),
    );
    const done = await view();
    expect(done.lines.map((l) => l.text)).toEqual(["Done."]);
    expect(done.lines[0]?.final).toBe(true);
    await questions.acknowledge(C, X, "q1");
    expect((await view()).lines).toEqual([]);
  });

  it("a seen outcome stays after C cleans up the event, the answer and the question", async () => {
    await answer();
    control.data.events[answerOf()] = { state: "applied" };
    expect(await lines()).toEqual(["Done."]);
    const aid = answerOf();
    delete control.data.events[aid];
    delete control.data.answers[aid];
    delete control.data.questions.q1;
    const after = await view();
    expect(after.lines.map((l) => l.text)).toEqual(["Done."]);
    expect(after.lines[0]?.final).toBe(true);
    await questions.acknowledge(C, X, "q1");
    expect((await view()).lines).toEqual([]);
  });

  it("acknowledging more outcomes than the marker limit keeps every one dismissed", async () => {
    for (let i = 0; i < 60; i++) {
      const id = `p${i}`;
      ask(id, q("backlog", { backlog: 1 }, { superseded: { by: "vanished" } }));
      await questions.answer(C, X, { qid: id, snapshotHash: "h1" }, "accept");
      await questions.acknowledge(C, X, id);
    }
    expect((await view()).lines).toEqual([]);
  });

  it("commits an offline answer again under the same operation, once", async () => {
    control.answer = "queued";
    await answer();
    await questions.flush(C, X);
    control.answer = "acknowledged";
    await questions.flush(C, X);
    await questions.flush(C, X);
    expect(Object.keys(control.data.answers)).toHaveLength(1);
  });

  it("a second tap while the answer is under way sends nothing more", async () => {
    await answer();
    await questions.answer(C, X, { qid: "q1", snapshotHash: "h1" }, "recreate");
    expect(Object.keys(control.data.answers)).toHaveLength(1);
  });

  it("failed: says why, the card comes back to answer again", async () => {
    await answer();
    control.data.events[answerOf()] = { state: "failed", code: "helper_unavailable" };
    const v = await view();
    expect(v.lines[0]).toMatchObject({ text: "Couldn't apply: helper unavailable.", failed: true });
    expect(v.card?.qid).toBe("q1");
    const first = answerOf();
    await questions.answer(C, X, { qid: "q1", snapshotHash: "h1" }, "accept");
    expect(Object.keys(control.data.answers)).toHaveLength(2);
    expect(Object.keys(control.data.answers)).toContain(first);
  });

  it("stale: Things changed, and the new question is the card", async () => {
    await answer();
    control.data.events[answerOf()] = { state: "rejected", code: "snapshot_changed" };
    ask("q1", q("unlink-deleted", { deleted_in_apple: 4 }, { superseded: { by: "q2" } }));
    ask(
      "q2",
      q(
        "unlink-deleted",
        { deleted_in_apple: 3 },
        { snapshotHash: "h2", at: "2026-12-19T09:30:00Z" },
      ),
    );
    const v = await view();
    expect(v.lines.map((l) => l.text)).toEqual(["Things changed — here's the updated question."]);
    expect(v.card?.qid).toBe("q2");
    expect(v.card?.text).toContain("3 reminders were deleted");
  });

  it("a stale answer by event state is the same", async () => {
    await answer();
    control.data.events[answerOf()] = { state: "stale" };
    expect(await lines()).toEqual(["Things changed — here's the updated question."]);
  });

  it("an incomplete restore failed without a replacement is Couldn't apply", async () => {
    await answer();
    control.data.events[answerOf()] = { state: "failed", code: "snapshot_changed" };
    ask("q1", q("unlink-deleted", { deleted_in_apple: 4 }, { superseded: { by: "answered" } }));
    const v = await view();
    expect(v.lines.map((l) => l.text)).toEqual(["Couldn't apply: snapshot changed."]);
  });

  it("an answer refused as already answered does not hide the next question", async () => {
    ask("q2", q("backlog", { backlog: 250 }, { at: "2026-12-19T09:10:00Z" }));
    await answer("q1", "accept");
    control.data.events[answerOf()] = { state: "failed", code: "already_answered" };
    expect((await view()).card?.qid).toBe("q2");
  });

  it("Restore waits for the other question of the section", async () => {
    ask("q2", q("backlog", { backlog: 250 }, { at: "2026-12-19T09:10:00Z" }));
    await answer("q1", "recreate");
    control.data.events[answerOf()] = { state: "received" };
    const v = await view();
    expect(v.lines.map((l) => l.text)).toEqual(["Waiting for the other question in “Work”."]);
    expect(v.card?.qid).toBe("q2");
  });

  it("Resolved by itself, told of a question the card showed", async () => {
    expect((await view()).card?.qid).toBe("q1");
    ask("q1", q("unlink-deleted", { deleted_in_apple: 4 }, { superseded: { by: "vanished" } }));
    const v = await view();
    expect(v.card).toBeUndefined();
    expect(v.lines.map((l) => l.text)).toEqual(["Resolved by itself."]);
  });

  it("Resolved by itself wins over a stale refusal of a local answer", async () => {
    await answer("q1", "accept");
    control.data.events[answerOf()] = {
      state: "failed",
      code: "snapshot_changed",
    };
    ask("q1", q("unlink-deleted", { deleted_in_apple: 4 }, { superseded: { by: "vanished" } }));
    expect(await lines()).toEqual(["Resolved by itself."]);
  });

  it("does not tell of a question this device never showed", async () => {
    ask("q1", q("unlink-deleted", { deleted_in_apple: 4 }, { superseded: { by: "vanished" } }));
    expect((await view()).lines).toEqual([]);
  });

  it("answered on the Mac, or elsewhere", async () => {
    await view();
    ask(
      "q1",
      q(
        "unlink-deleted",
        { deleted_in_apple: 4 },
        {
          resolved: { answerId: "menu", choice: "accept" },
        },
      ),
    );
    expect(await lines()).toEqual(["Answered on MacBook Air: stopped syncing."]);
  });

  it("two devices answer: one applied, the other is told who was first", async () => {
    // This device answers [accept]; another one (its own journal) answered [recreate] first.
    await view();
    control.data.answers.aidB = {
      qid: "q1",
      snapshotHash: "h1",
      choice: "recreate",
      at: "2026-12-19T09:59:00Z",
    };
    await answer("q1", "accept");
    control.data.events.aidB = { state: "applied" };
    control.data.events[answerOf2()] = { state: "rejected", code: "already_answered" };
    ask(
      "q1",
      q(
        "unlink-deleted",
        { deleted_in_apple: 4 },
        {
          resolved: { answerId: "aidB", choice: "recreate" },
        },
      ),
    );
    const v = await view();
    expect(v.lines.map((l) => l.text)).toEqual(["Answered on MacBook Air: created new reminders."]);
    expect(v.card).toBeUndefined();
  });

  function answerOf2() {
    return Object.keys(control.data.answers).find((k) => k !== "aidB") as string;
  }

  it("Decide later closes the card here, Show the question opens it", async () => {
    await questions.decideLater(C, X, "q1");
    const v = await view();
    expect(v.card).toBeUndefined();
    expect(v.deferred).toBe("q1");
    expect(Object.keys(control.data.answers)).toHaveLength(0);
    await questions.showAgain(C, X, "q1");
    expect((await view()).card?.qid).toBe("q1");
  });

  it("the oldest open question first, one card per section", async () => {
    ask("q0", q("backlog", { backlog: 3 }, { at: "2026-12-19T08:00:00Z" }));
    expect((await view()).card?.qid).toBe("q0");
  });

  it("another section's question is not this section's", async () => {
    ask("q1", q("backlog", { backlog: 3 }, { binding: toBase64url(new Uint8Array(32).fill(9)) }));
    expect((await view()).card).toBeUndefined();
  });

  it("an answer C refuses is told as not sent", async () => {
    control.refuse = { intent: "answer.create", code: "FORBIDDEN" };
    await answer();
    expect((await view()).lines[0]).toMatchObject({
      text: "Couldn't send — update Shared Tasks",
      failed: true,
    });
  });
});

describe("the card on screen", () => {
  const draw = (panel: Parameters<typeof renderQuestions>[1], calls: string[] = []) => {
    const root = new FakeElement("div");
    renderQuestions(root as unknown as HTMLElement, panel, {
      answer: (qid, hash, choice) => calls.push(`answer ${qid} ${hash} ${choice}`),
      decideLater: (qid) => calls.push(`later ${qid}`),
      showAgain: (qid) => calls.push(`show ${qid}`),
      acknowledge: (qid) => calls.push(`ok ${qid}`),
    });
    return root;
  };
  const press = (root: FakeElement, text: string) =>
    root
      .findAll("button")
      .find((b) => b.text === text)
      ?.click();

  it("draws the text, the examples, the buttons and Decide later, and reports clicks", () => {
    const calls: string[] = [];
    const card = questionCard(
      "q1",
      q(
        "unlink-deleted",
        { deleted_in_apple: 2 },
        { items: ["Buy milk", "Call Sam"], options: ["accept", "recreate"] },
      ),
      o,
    );
    const root = draw({ card, lines: [] }, calls);
    const all = root.textContent;
    expect(all).toContain("2 reminders were deleted in Reminders.");
    expect(all).toContain("Buy milk");
    expect(all).toContain("“Work” waits until you answer. Other sections keep syncing.");
    press(root, "Create new reminders from these tasks");
    press(root, "Decide later");
    expect(calls).toEqual(["answer q1 h1 recreate", "later q1"]);
  });

  it("draws the lines, [OK] only on a final one, and Show the question", () => {
    const calls: string[] = [];
    const root = draw(
      {
        lines: [
          { key: "a", text: "Sent — waiting for your Mac.", final: false },
          { key: "b", text: "Done.", final: true },
        ],
        deferred: "q9",
      },
      calls,
    );
    expect(root.findAll("button").map((b) => b.text)).toEqual(["Show the question", "OK"]);
    press(root, "OK");
    press(root, "Show the question");
    expect(calls).toEqual(["ok b", "show q9"]);
  });
});

// A section's question card and the lines about its answer (MVP 0.6 U П3; mockups/plugin.md §2
// "Вопрос"). It lays out what core/reminders/section-questions.ts worded and reports clicks; it
// decides nothing. Every string goes in as text. Mobile shows only the status line (U П6): this
// is not drawn there.

import type { QuestionPanel } from "../../core/reminders/section-questions";
import { ROW_KEY } from "./reminders-panel";

export interface QuestionHandlers {
  readonly answer: (qid: string, snapshotHash: string, choice: string) => void;
  readonly decideLater: (qid: string) => void;
  readonly showAgain: (qid: string) => void;
  /** [OK] on a final line. */
  readonly acknowledge: (qid: string) => void;
  /** [Export diagnostics]; absent where the plugin offers none. */
  readonly exportDiagnostics?: () => void;
}

export const SHOW_QUESTION = "Show the question";
export const DECIDE_LATER = "Decide later";

function button(parent: HTMLElement, text: string, key: string, run: () => void, cls?: string) {
  const b = parent.createEl("button", { text, cls: cls ?? "openlfcp-reminders-button" });
  b.setAttribute(ROW_KEY, key);
  b.addEventListener("click", run);
  return b;
}

/** The card, then the lines (an answer under way or how a question ended). Nothing: nothing drawn. */
export function renderQuestions(el: HTMLElement, panel: QuestionPanel, h: QuestionHandlers): void {
  el.empty();
  const c = panel.card;
  if (c !== undefined) {
    const card = el.createDiv({
      cls: "openlfcp-reminders-card openlfcp-question",
      attr: { role: "group" },
    });
    card.createEl("p", { text: c.text });
    if (c.examples.length > 0) {
      const list = card.createEl("ul", { cls: "openlfcp-question-examples" });
      for (const e of c.examples) list.createEl("li", { text: e });
    }
    if (c.buttons.length > 0 || c.diagnostics) {
      const row = card.createDiv({ cls: "modal-button-container" });
      for (const [i, b] of c.buttons.entries())
        button(
          row,
          b.label,
          `question:${b.choice}`,
          () => h.answer(c.qid, c.snapshotHash, b.choice),
          i === 0 ? "mod-cta" : undefined,
        );
      if (c.diagnostics && h.exportDiagnostics !== undefined)
        button(row, "Export diagnostics", "question:diagnostics", h.exportDiagnostics);
    }
    if (c.note !== undefined) card.createEl("p", { text: c.note, cls: "openlfcp-question-note" });
    if (c.buttons.length > 0) {
      card.createEl("p", { text: c.waits, cls: "setting-item-description" });
      if (c.decideLater)
        button(card, DECIDE_LATER, "question:later", () => h.decideLater(c.qid), "clickable-icon");
    }
  } else if (panel.deferred !== undefined) {
    const qid = panel.deferred;
    button(el, SHOW_QUESTION, "question:show", () => h.showAgain(qid));
  }
  for (const l of panel.lines) {
    const row = el.createDiv({
      cls: `openlfcp-reminders-${l.failed === true ? "failed" : "status"}`,
      attr: { role: "status", [ROW_KEY]: `question-line:${l.key}` },
    });
    row.createSpan({ text: l.text });
    if (l.final) button(row, "OK", `question-ok:${l.key}`, () => h.acknowledge(l.key));
  }
}

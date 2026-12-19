// A section's "Show in Reminders" in the section panel (MVP 0.6 U П2, П4;
// mockups/plugin.md §2): the toggle with the section's status line, the
// "now syncs to" card, and the preview dialog with [Turn on]. It lays out
// what the core worded (core/reminders/section-status.ts, section-driver.ts)
// and reports clicks; it decides nothing. Every string goes in as text.
//
// - The toggle is a native switch button (aria-checked, "mixed" while it is
//   preparing); it acts only where U П2 lets it: off, or after a failure
//   (a bound section's toggle asks to turn it off, or turns it on again).
// - [Turn on] that does not apply now (macOS not certified, an older bridge,
//   A§6.1, A§3.5a) is shown, focusable and disabled (aria-disabled), with the
//   reason next to it; a click does nothing.

import { type App, Modal } from "obsidian";
import type { SectionPanel, TurnOnResult } from "../../core/reminders/section-driver";
import type { Notice, NoticeAction } from "../../core/reminders/section-lifecycle";
import type { FilterMode, PreviewView } from "../../core/reminders/section-status";

export const SHOW_IN_REMINDERS = "Show in Reminders";
/** U П2: the toggle without a connected bridge. */
export const CONNECT_FIRST = "Connect Apple Reminders first";
export const PREPARING = "Preparing…";
/** A§3.5a: the action next to a compatibility line that asks to update Shared Tasks. */
export const UPDATE = "Update…";
/** The preview of another "Which tasks" could not be asked or read. */
export const PREVIEW_FAILED = "Couldn't update the preview. Try again.";

/** What the row draws: no bridge connected here, or the section's panel. */
export type RemindersRow =
  | { readonly kind: "unconnected" }
  | { readonly kind: "panel"; readonly panel: SectionPanel };

/** U П4 "needs attention" and E19: where "Contact support" goes. */
export const SUPPORT_URL = "https://github.com/openlfcp/obsidian/issues";

const NOTICE_LABELS: Readonly<Record<Exclude<NoticeAction, "contact-support">, string>> = {
  "try-again": "Try again",
  "export-diagnostics": "Export diagnostics",
  "remove-anyway": "Remove anyway",
  keep: "Cancel",
  dismiss: "OK",
};

export interface RemindersRowHandlers {
  /** The toggle turned on, or [Try again]. */
  readonly toggle: () => void;
  /** The toggle of a section that is on: asks to turn it off. */
  readonly turnOff: () => void;
  /** The toggle of a section that is off. */
  readonly turnOnAgain: () => void;
  /** "Remove from Reminders…". */
  readonly remove: () => void;
  /** A button of a notice. */
  readonly notice: (action: NoticeAction) => void;
  /** [OK] on the "now syncs to" card. */
  readonly dismissCard: () => void;
  /** [Update…] next to "update Shared Tasks" (A§3.5a): the plugin's own update flow. */
  readonly updatePlugin: () => void;
  /** U П6: on mobile only the status line, no toggle. */
  readonly statusOnly?: boolean;
}

/** The attribute that names a focusable control across redraws (the pane's). */
export const ROW_KEY = "data-pane-key";

function button(parent: HTMLElement, text: string, key: string, run: () => void): HTMLElement {
  const b = parent.createEl("button", { text, cls: "openlfcp-reminders-button" });
  b.setAttribute(ROW_KEY, key);
  b.addEventListener("click", run);
  return b;
}

/** A notice under the row (U П2, П3): its words, then its buttons. */
function renderNotice(el: HTMLElement, n: Notice, run: (a: NoticeAction) => void): void {
  const box = el.createDiv({ cls: "openlfcp-reminders-card", attr: { role: "status" } });
  box.createEl("p", { text: n.text });
  if (n.more !== undefined) box.createEl("p", { text: n.more });
  for (const action of n.actions) {
    if (n.disabled?.action === action) {
      const b = button(
        box,
        NOTICE_LABELS[action as Exclude<NoticeAction, "contact-support">],
        `reminders:notice-${action}`,
        () => {},
      );
      b.setAttribute("aria-disabled", "true");
      box.createEl("p", { text: n.disabled.why, cls: "setting-item-description" });
    } else if (action === "contact-support")
      box.createEl("a", {
        text: "Contact support",
        href: SUPPORT_URL,
        attr: { target: "_blank", rel: "noopener", [ROW_KEY]: "reminders:support" },
      });
    else button(box, NOTICE_LABELS[action], `reminders:notice-${action}`, () => run(action));
  }
}

/** The row: `[ ] Show in Reminders · <status>`, the card, Active list, or why it failed. */
export function renderRemindersRow(
  el: HTMLElement,
  row: RemindersRow,
  h: RemindersRowHandlers,
): void {
  el.empty();
  const panel = row.kind === "panel" ? row.panel : undefined;
  const line = el.createDiv({ cls: "openlfcp-reminders-line" });
  const controls = panel?.kind === "status" ? panel.controls : undefined;
  const full = panel?.kind === "off" ? panel.full : undefined;
  const checked =
    panel === undefined || panel.kind === "off" || panel.kind === "failed"
      ? "false"
      : panel.kind === "status"
        ? controls?.toggle === "off" || controls?.unchecked === true
          ? "false"
          : "true"
        : "mixed";
  const acts =
    (panel?.kind === "off" && full === undefined) ||
    panel?.kind === "failed" ||
    (controls !== undefined && controls.toggle !== "locked");
  if (h.statusOnly !== true) {
    const toggle = line.createEl("button", {
      text: SHOW_IN_REMINDERS,
      cls: "openlfcp-reminders-toggle",
      attr: { role: "switch", "aria-checked": checked },
    });
    toggle.setAttribute(ROW_KEY, "reminders:toggle");
    if (!acts) toggle.setAttribute("aria-disabled", "true");
    toggle.addEventListener("click", () => {
      if (!acts) return;
      if (controls?.toggle === "on") h.turnOff();
      else if (controls?.toggle === "off") h.turnOnAgain();
      else h.toggle();
    });
  }
  const detail = (text: string) =>
    line.createSpan({ text: h.statusOnly === true ? text : ` · ${text}` });
  if (row.kind === "unconnected") {
    el.createDiv({ text: CONNECT_FIRST, cls: "setting-item-description" });
    return;
  }
  const p = row.panel;
  if (p.kind === "preparing" || p.kind === "preview" || p.kind === "changed")
    line.createSpan({ text: ` — ${PREPARING}`, cls: "openlfcp-reminders-status" });
  else if (p.kind === "status") {
    if (p.line.text !== "") detail(p.line.text).addClass("openlfcp-reminders-status");
    if (p.line.kind === "update-plugin") button(el, UPDATE, "reminders:update", h.updatePlugin);
    if (p.activeList !== undefined)
      el.createDiv({ text: p.activeList, cls: "setting-item-description" });
    // U П6, A§7.2: on mobile only the status line.
    if (h.statusOnly !== true) {
      if (controls?.why !== undefined)
        el.createDiv({ text: controls.why, cls: "setting-item-description" });
      if (controls?.note !== undefined)
        el.createDiv({ text: controls.note, cls: "setting-item-description" });
      if (controls?.notice !== undefined) renderNotice(el, controls.notice, h.notice);
    }
    if (controls?.remove === true && h.statusOnly !== true)
      button(el, "Remove from Reminders…", "reminders:remove", h.remove);
    if (p.card !== undefined) {
      const card = el.createDiv({ cls: "openlfcp-reminders-card", attr: { role: "status" } });
      card.createEl("p", { text: p.card.text });
      button(card, "OK", "reminders:card-ok", h.dismissCard);
    }
  } else if (p.kind === "off") {
    if (p.full !== undefined) el.createDiv({ text: p.full, cls: "setting-item-description" });
    if (p.notice !== undefined && h.statusOnly !== true) renderNotice(el, p.notice, h.notice);
  } else if (p.kind === "failed") {
    const f = el.createDiv({ cls: "openlfcp-reminders-failed", attr: { role: "status" } });
    f.createEl("p", { text: p.message });
    if (p.retry) button(f, "Try again", "reminders:retry", h.toggle);
  }
}

export interface PreviewHandlers {
  readonly choose: (mode: FilterMode) => void;
  readonly turnOn: () => void;
  readonly cancel: () => void;
}

let reasonIds = 0;

/**
 * The preview's body (U П2): what is added and left out, Which tasks, [Cancel] [Turn on].
 * `pending`: another "Which tasks" was chosen and its preview is not here yet (or failed,
 * with the text that says so); Turn on approves nothing until it is.
 */
export function renderPreview(
  el: HTMLElement,
  view: PreviewView,
  h: PreviewHandlers,
  /** U П2 "preview is out of date": what changed since the person looked. */
  changed?: string,
  pending?: { readonly mode: FilterMode; readonly failed?: string },
): void {
  el.empty();
  if (changed !== undefined) el.createEl("p", { text: changed, cls: "openlfcp-reminders-changed" });
  if (pending !== undefined)
    el.createEl("p", {
      text: pending.failed ?? PREPARING,
      cls: "openlfcp-reminders-status",
      attr: { role: "status" },
    });
  el.createEl("p", { text: view.added });
  if (view.notAdded !== undefined) el.createEl("p", { text: view.notAdded });
  if (view.oldList !== undefined) el.createEl("p", { text: view.oldList });
  const reason = `openlfcp-reminders-reason-${++reasonIds}`;
  if (view.blocked !== undefined)
    el.createEl("p", {
      text: view.blocked,
      cls: "openlfcp-reminders-blocked",
      attr: { id: reason },
    });
  else {
    // The mockup's "Which tasks" menu: the three QB10 modes, the current one chosen.
    const id = `openlfcp-reminders-filter-${reasonIds}`;
    el.createEl("label", { text: "Which tasks:", attr: { for: id } });
    const select = el.createEl("select", {
      cls: "dropdown",
      attr: { id, [ROW_KEY]: "preview:filter" },
    });
    for (const f of view.filters) {
      const o = select.createEl("option", { text: f.label, value: f.mode });
      if (f.mode === (pending?.mode ?? view.filter)) o.setAttribute("selected", "");
    }
    select.value = pending?.mode ?? view.filter;
    select.addEventListener("change", () => h.choose(select.value as FilterMode));
  }
  const buttons = el.createDiv({ cls: "modal-button-container" });
  button(buttons, "Cancel", "preview:cancel", h.cancel);
  const on = buttons.createEl("button", { text: "Turn on", cls: "mod-cta" });
  on.setAttribute(ROW_KEY, "preview:turn-on");
  const enabled = view.turnOn && pending === undefined;
  if (!enabled) {
    on.setAttribute("aria-disabled", "true");
    on.addClass("is-disabled");
    if (view.blocked !== undefined) on.setAttribute("aria-describedby", reason);
  }
  on.addEventListener("click", () => {
    if (enabled) h.turnOn();
  });
}

export interface PreviewPort {
  readonly choose: (mode: FilterMode) => Promise<void>;
  readonly turnOn: (shown: PreviewView) => Promise<TurnOnResult>;
  /** [Cancel], Escape or the close button: the section is off again. */
  readonly cancel: () => Promise<void>;
}

/** The preview dialog; `update` redraws it with C's newer preview while it is open. */
export class RemindersPreviewModal extends Modal {
  #panel: Extract<SectionPanel, { kind: "preview" | "changed" }>;
  /** Turn on was sent: closing it does not cancel. */
  #sent = false;
  #showing = false;
  /**
   * Another "Which tasks" was chosen: Turn on is off until a preview other than `from`
   * comes, or any once the choice is asked (`asked`); `failed` says it could not be.
   */
  #pending: { mode: FilterMode; from: string; asked: boolean; failed?: string } | undefined;

  constructor(
    app: App,
    panel: Extract<SectionPanel, { kind: "preview" | "changed" }>,
    private readonly port: PreviewPort,
  ) {
    super(app);
    this.#panel = panel;
  }

  /** The view on screen, which [Turn on] approves (previewId, planHash). */
  get shown(): PreviewView {
    return this.#panel.view;
  }

  /** Open now (between onOpen and onClose). */
  get showing(): boolean {
    return this.#showing;
  }

  /** C's preview again (every tick): redrawn only when it is another one. */
  update(panel: Extract<SectionPanel, { kind: "preview" | "changed" }>): void {
    const was = this.#panel;
    const p = this.#pending;
    const answered = p !== undefined && (p.asked || panel.view.previewId !== p.from);
    if (answered) this.#pending = undefined;
    this.#panel = panel;
    const same =
      was.kind === panel.kind &&
      was.view.previewId === panel.view.previewId &&
      was.view.planHash === panel.view.planHash &&
      was.view.turnOn === panel.view.turnOn &&
      (was.kind !== "changed" || panel.kind !== "changed" || was.text === panel.text);
    if (this.#showing && (!same || answered)) this.#render();
  }

  /** The preview asked from the dialog failed: it says so; Turn on stays off. */
  fail(message: string): void {
    if (this.#pending === undefined || this.#pending.failed === message) return;
    this.#pending = { ...this.#pending, failed: message };
    if (this.#showing) this.#render();
  }

  async #choose(mode: FilterMode): Promise<void> {
    const pending = { mode, from: this.#panel.view.previewId, asked: false };
    this.#pending = pending;
    this.#render();
    try {
      await this.port.choose(mode);
      if (this.#pending === pending) pending.asked = true;
    } catch {
      if (this.#pending === pending) this.fail(PREVIEW_FAILED);
    }
  }

  override onOpen(): void {
    this.#showing = true;
    this.modalEl.addClass("openlfcp-reminders-preview");
    this.modalEl.setAttribute("role", "dialog");
    this.#render();
  }

  #render(): void {
    const p = this.#panel;
    // A redraw keeps focus on the control it was on.
    const el = this.contentEl;
    const active = el.ownerDocument?.activeElement ?? null;
    const focused = active !== null && el.contains(active) ? active.getAttribute(ROW_KEY) : null;
    this.setTitle(p.view.title);
    const pending = this.#pending;
    renderPreview(
      el,
      p.view,
      {
        choose: (mode) => void this.#choose(mode),
        turnOn: () => void this.#turnOn(),
        cancel: () => this.close(),
      },
      p.kind === "changed" ? p.text : undefined,
      pending === undefined
        ? undefined
        : {
            mode: pending.mode,
            ...(pending.failed === undefined ? {} : { failed: pending.failed }),
          },
    );
    if (focused !== null) el.querySelector<HTMLElement>(`[${ROW_KEY}="${focused}"]`)?.focus();
  }

  async #turnOn(): Promise<void> {
    const r = await this.port.turnOn(this.#panel.view);
    if (r.kind === "sent") {
      this.#sent = true;
      this.close();
    } else if (r.kind === "replaced") this.update({ kind: "preview", view: r.view });
  }

  override onClose(): void {
    this.#showing = false;
    this.contentEl.empty();
    if (!this.#sent) void this.port.cancel();
  }
}

/** A yes/no dialog for Turn off and Remove (U П2): [Cancel] and the confirming button. */
export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly words: {
      readonly title: string;
      readonly body: string;
      readonly confirm: string;
    },
    private readonly run: () => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.modalEl.setAttribute("role", "dialog");
    this.setTitle(this.words.title);
    const el = this.contentEl;
    el.empty();
    el.createEl("p", { text: this.words.body });
    const buttons = el.createDiv({ cls: "modal-button-container" });
    button(buttons, "Cancel", "confirm:cancel", () => this.close());
    const yes = button(buttons, this.words.confirm, "confirm:yes", () => {
      this.close();
      this.run();
    });
    yes.addClass("mod-cta");
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

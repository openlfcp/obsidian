// A section's "Show in Reminders" in the section panel (MVP 0.6 U П2, П4;
// mockups/plugin.md §2): the toggle with the section's status line, the
// "now syncs to" card, and the preview dialog with [Turn on]. It lays out
// what the core worded (core/reminders/section-status.ts, section-driver.ts)
// and reports clicks; it decides nothing. Every string goes in as text.
//
// - The toggle is a native switch button (aria-checked, "mixed" while it is
//   preparing); it acts only where U П2 lets it: off, or after a failure
//   (Turn off is E-025b).
// - [Turn on] that does not apply now (macOS not certified, an older bridge,
//   A§6.1, A§3.5a) is shown, focusable and disabled (aria-disabled), with the
//   reason next to it; a click does nothing.

import { type App, Modal } from "obsidian";
import type { SectionPanel, TurnOnResult } from "../../core/reminders/section-driver";
import type { FilterMode, PreviewView } from "../../core/reminders/section-status";

export const SHOW_IN_REMINDERS = "Show in Reminders";
/** U П2: the toggle without a connected bridge. */
export const CONNECT_FIRST = "Connect Apple Reminders first";
export const PREPARING = "Preparing…";

/** What the row draws: no bridge connected here, or the section's panel. */
export type RemindersRow =
  | { readonly kind: "unconnected" }
  | { readonly kind: "panel"; readonly panel: SectionPanel };

export interface RemindersRowHandlers {
  /** The toggle turned on, or [Try again]. */
  readonly toggle: () => void;
  /** [OK] on the "now syncs to" card. */
  readonly dismissCard: () => void;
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

/** The row: `[ ] Show in Reminders · <status>`, the card, Active list, or why it failed. */
export function renderRemindersRow(
  el: HTMLElement,
  row: RemindersRow,
  h: RemindersRowHandlers,
): void {
  el.empty();
  const panel = row.kind === "panel" ? row.panel : undefined;
  const line = el.createDiv({ cls: "openlfcp-reminders-line" });
  const checked =
    panel === undefined || panel.kind === "off" || panel.kind === "failed"
      ? "false"
      : panel.kind === "status"
        ? "true"
        : "mixed";
  const acts = panel?.kind === "off" || panel?.kind === "failed";
  if (h.statusOnly !== true) {
    const toggle = line.createEl("button", {
      text: SHOW_IN_REMINDERS,
      cls: "openlfcp-reminders-toggle",
      attr: { role: "switch", "aria-checked": checked },
    });
    toggle.setAttribute(ROW_KEY, "reminders:toggle");
    if (!acts) toggle.setAttribute("aria-disabled", "true");
    toggle.addEventListener("click", () => {
      if (acts) h.toggle();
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
    if (p.activeList !== undefined)
      el.createDiv({ text: p.activeList, cls: "setting-item-description" });
    if (p.card !== undefined) {
      const card = el.createDiv({ cls: "openlfcp-reminders-card", attr: { role: "status" } });
      card.createEl("p", { text: p.card.text });
      button(card, "OK", "reminders:card-ok", h.dismissCard);
    }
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

/** The preview's body (U П2): what is added and left out, Which tasks, [Cancel] [Turn on]. */
export function renderPreview(
  el: HTMLElement,
  view: PreviewView,
  h: PreviewHandlers,
  /** U П2 "preview is out of date": what changed since the person looked. */
  changed?: string,
): void {
  el.empty();
  if (changed !== undefined) el.createEl("p", { text: changed, cls: "openlfcp-reminders-changed" });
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
    const select = el.createEl("select", { cls: "dropdown", attr: { id } });
    for (const f of view.filters) {
      const o = select.createEl("option", { text: f.label, value: f.mode });
      if (f.mode === view.filter) o.setAttribute("selected", "");
    }
    select.value = view.filter;
    select.addEventListener("change", () => h.choose(select.value as FilterMode));
  }
  const buttons = el.createDiv({ cls: "modal-button-container" });
  buttons.createEl("button", { text: "Cancel" }).addEventListener("click", h.cancel);
  const on = buttons.createEl("button", { text: "Turn on", cls: "mod-cta" });
  if (!view.turnOn) {
    on.setAttribute("aria-disabled", "true");
    on.addClass("is-disabled");
    if (view.blocked !== undefined) on.setAttribute("aria-describedby", reason);
  }
  on.addEventListener("click", () => {
    if (view.turnOn) h.turnOn();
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

  update(panel: Extract<SectionPanel, { kind: "preview" | "changed" }>): void {
    this.#panel = panel;
    if (this.#showing) this.#render();
  }

  override onOpen(): void {
    this.#showing = true;
    this.modalEl.addClass("openlfcp-reminders-preview");
    this.modalEl.setAttribute("role", "dialog");
    this.#render();
  }

  #render(): void {
    const p = this.#panel;
    this.setTitle(p.view.title);
    renderPreview(
      this.contentEl,
      p.view,
      {
        choose: (mode) => void this.port.choose(mode),
        turnOn: () => void this.#turnOn(),
        cancel: () => this.close(),
      },
      p.kind === "changed" ? p.text : undefined,
    );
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

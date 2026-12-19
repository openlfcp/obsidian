// "Show in Reminders" of the section the pane is about (MVP 0.6 U П2, П4):
// it draws the row from the last panel the core gave for that section, at
// once, then reads it again (SectionDriver.view) and redraws. The toggle and
// [Try again] go to SectionDriver.toggle; a preview C shows opens the
// preview dialog, whose choices go to choose, turnOn and cancel. The plugin
// calls tick() on its connect timer: the queued requests of the section
// drawn are sent again and its status line stays current (E28 times).

import { fromBase64url, type ResourceId, toBase64url, toHex } from "@openlfcp/core";
import type { App } from "obsidian";
import type { SectionDriver, SectionPanel } from "../core/reminders/section-driver";
import { removeDialog, turnOffDialog } from "../core/reminders/section-lifecycle";
import { returnsFocus } from "./ui/focus-return";
import {
  ConfirmModal,
  RemindersPreviewModal,
  type RemindersRow,
  ROW_KEY,
  renderRemindersRow,
} from "./ui/reminders-panel";

/** The section the pane's card is about. */
export interface RemindersTarget {
  /** Its Resource X (base64url). */
  readonly resource: string;
  readonly title: string;
}

export interface SectionRemindersHost {
  app(): App;
  /** The section driver; null while Shared Tasks is not ready. */
  driver(): SectionDriver | null;
  /** The control Resource C of the bridge connected here, or null (U П2 "Connect Apple Reminders first"). */
  control(): ResourceId | null;
  /** This Obsidian has a network connection. */
  online(): boolean;
  /**
   * A§3.5a: whether this plugin interprets C's profile, from the roster only; when it does
   * not, the Mac's name there.
   */
  profile(C: ResourceId): Promise<{ readonly known: boolean; readonly roster?: string }>;
  /** A§3.5a [Update…]: Obsidian's update flow for this plugin (C is not read). */
  updatePlugin(): void;
  /** "Export diagnostics" of a notice (LFCP-02-065). */
  exportDiagnostics(): void;
  /** U П6: mobile shows only the status line. */
  readonly mobile: boolean;
}

type PreviewPanel = Extract<SectionPanel, { kind: "preview" | "changed" }>;

/** The pane's section as the row needs it: its Resource and the name the bridge sees. */
export function remindersTarget(
  s: {
    readonly key: string;
    readonly sharedTitle: string | null;
    readonly localAlias: string | null;
  } | null,
): RemindersTarget | null {
  if (s === null) return null;
  const at = s.key.indexOf("#");
  return {
    resource: at < 0 ? s.key : s.key.slice(0, at),
    title: s.sharedTitle ?? s.localAlias ?? "Untitled",
  };
}

export class SectionReminders {
  /** The last row of each section drawn (by `<C or "">:<X>`): drawn at once on the next draw. */
  readonly #rows = new Map<string, RemindersRow>();
  #drawn: { readonly el: HTMLElement; readonly target: RemindersTarget } | null = null;
  #modal: { readonly key: string; readonly modal: RemindersPreviewModal } | null = null;

  constructor(private readonly host: SectionRemindersHost) {}

  #key(target: RemindersTarget): string {
    const C = this.host.control();
    return `${C === null ? "" : toHex(C)}:${target.resource}`;
  }

  /** Draws the row of `target` into `parent` (the pane's card), then reads it again. */
  draw(parent: HTMLElement, target: RemindersTarget): void {
    const el = parent.createDiv({ cls: "openlfcp-reminders" });
    this.#drawn = { el, target };
    const row = this.#rows.get(this.#key(target));
    if (row !== undefined) this.#render(el, target, row);
    void this.refresh().catch(() => undefined);
  }

  /**
   * The timer: the queued requests of every section again (an approved Turn on is delivered
   * with the pane closed or on another section), then the row of the section shown. Without
   * a bridge connected here, or with a C this plugin does not interpret (A§3.5a), only the row.
   */
  async tick(): Promise<void> {
    const d = this.#drawn;
    const shown = d !== null && d.el.isConnected !== false ? d : null;
    const driver = this.host.driver();
    const C = this.host.control();
    if (driver !== null && C !== null) {
      const known = await this.host
        .profile(C)
        .then((p) => p.known)
        .catch(() => true);
      if (known) {
        const Xs = await driver.queued(C).catch(() => [] as ResourceId[]);
        const refs = new Set(Xs.map((X) => toBase64url(X)));
        if (shown !== null) refs.add(shown.target.resource);
        for (const ref of refs)
          await driver.sync(C, fromBase64url(ref) as ResourceId).catch(() => undefined);
      }
    }
    if (shown !== null) await this.refresh();
  }

  #X(t: RemindersTarget): ResourceId {
    return fromBase64url(t.resource) as ResourceId;
  }

  /** Reads the drawn section's panel and draws it, opening (or updating) the preview it shows. */
  async refresh(): Promise<void> {
    const d = this.#drawn;
    if (d === null) return;
    const row = await this.#read(d.target);
    if (row === null) return;
    this.#rows.set(this.#key(d.target), row);
    if (this.#drawn?.el === d.el) this.#render(d.el, d.target, row);
    if (row.kind === "panel" && (row.panel.kind === "preview" || row.panel.kind === "changed"))
      this.#preview(d.target, row.panel);
    else if (row.kind === "panel" && row.panel.kind === "failed") {
      // The preview asked from the dialog failed: the dialog says so, Turn on stays off.
      const open = this.#modal;
      if (open?.modal.showing === true && open.key === this.#key(d.target))
        open.modal.fail(row.panel.message);
    }
  }

  async #read(t: RemindersTarget): Promise<RemindersRow | null> {
    const driver = this.host.driver();
    if (driver === null) return null;
    const C = this.host.control();
    if (C === null) return { kind: "unconnected" };
    const profile = await this.host.profile(C).catch(() => ({ known: true }) as const);
    const roster =
      "roster" in profile && profile.roster !== undefined ? { roster: profile.roster } : {};
    // A failed read is thrown: the dialog's "Which tasks" says so (draw, tick and #act drop it).
    const panel = await driver.view(C, this.#X(t), {
      section: t.title,
      online: this.host.online(),
      profileKnown: profile.known,
      ...roster,
    });
    return { kind: "panel", panel };
  }

  #render(el: HTMLElement, target: RemindersTarget, row: RemindersRow): void {
    // A redraw keeps focus on the control it was on.
    const active = el.ownerDocument?.activeElement ?? null;
    const focused = active !== null && el.contains(active) ? active.getAttribute(ROW_KEY) : null;
    renderRemindersRow(el, row, {
      toggle: () => void this.#act(target, (d, C, X) => d.toggle(C, X)),
      dismissCard: () => void this.#act(target, (d, C, X) => d.dismissCard(C, X)),
      updatePlugin: () => this.host.updatePlugin(),
      turnOff: () =>
        this.#confirm(turnOffDialog(target.title), () =>
          this.#act(target, (d, C, X) => d.turnOff(C, X)),
        ),
      turnOnAgain: () => void this.#act(target, (d, C, X) => d.turnOnAgain(C, X)),
      remove: () => {
        const list =
          row.kind === "panel" && row.panel.kind === "status" ? row.panel.controls.list : undefined;
        this.#confirm(removeDialog(target.title, list), () =>
          this.#act(target, (d, C, X) => d.remove(C, X)),
        );
      },
      notice: (action) => {
        if (action === "export-diagnostics") return this.host.exportDiagnostics();
        void this.#act(target, (d, C, X) =>
          action === "try-again"
            ? d.tryAgain(C, X)
            : action === "remove-anyway"
              ? d.remove(C, X, true)
              : d.dismissNotice(C, X),
        );
      },
      ...(this.host.mobile ? { statusOnly: true } : {}),
    });
    if (focused !== null) el.querySelector<HTMLElement>(`[${ROW_KEY}="${focused}"]`)?.focus();
  }

  #confirm(
    words: { readonly title: string; readonly body: string; readonly confirm: string },
    run: () => Promise<void>,
  ): void {
    returnsFocus(new ConfirmModal(this.host.app(), words, () => void run())).open();
  }

  async #act(
    target: RemindersTarget,
    run: (d: SectionDriver, C: ResourceId, X: ResourceId) => Promise<unknown>,
  ): Promise<void> {
    const driver = this.host.driver();
    const C = this.host.control();
    if (driver === null || C === null) return;
    await run(driver, C, this.#X(target)).catch(() => undefined);
    await this.refresh().catch(() => undefined);
  }

  /** The preview dialog of the section: opened once, then kept current while it is open. */
  #preview(target: RemindersTarget, panel: PreviewPanel): void {
    const key = this.#key(target);
    const open = this.#modal;
    if (open?.modal.showing === true) {
      if (open.key === key) open.modal.update(panel);
      return;
    }
    const modal = new RemindersPreviewModal(this.host.app(), panel, {
      // Not #act: a failure reaches the dialog, which keeps Turn on off and says so.
      choose: async (mode) => {
        const driver = this.host.driver();
        const C = this.host.control();
        if (driver === null || C === null) throw new Error("no bridge connected");
        await driver.choose(C, this.#X(target), mode);
        await this.refresh();
      },
      turnOn: async (shown) => {
        const driver = this.host.driver();
        const C = this.host.control();
        if (driver === null || C === null) return { kind: "unavailable" };
        const r = await driver.turnOn(C, this.#X(target), target.title, shown);
        void this.refresh().catch(() => undefined);
        return r;
      },
      cancel: () => this.#act(target, (d, C, X) => d.cancel(C, X)),
    });
    this.#modal = { key, modal };
    returnsFocus(modal).open();
  }
}

// The words of a section's Off, Remove, capacity, needs-attention and
// partly-synced states (MVP 0.6 U П2, П3, П4; A§6.3, A§7.3; E26 №6), in
// English as the UX has them. Pure: no Obsidian, no C.

/** What a notice under the row offers; the panel maps each to a handler. */
export type NoticeAction =
  | "try-again"
  | "export-diagnostics"
  | "contact-support"
  | "remove-anyway"
  /** Leave the unconfirmed Remove: the section stays off. */
  | "keep"
  | "dismiss";

export interface Notice {
  readonly text: string;
  /** A second paragraph (U П2 "ждёт отзыва"). */
  readonly more?: string;
  readonly actions: readonly NoticeAction[];
  /** An action the bridge cannot run: shown disabled, with why (A§3.5a). */
  readonly disabled?: { readonly action: NoticeAction; readonly why: string };
}

/** What the controls of a section's row do. */
export interface SectionControls {
  /**
   * `on`: checked, a click asks to turn it off; `off`: unchecked, a click turns it on again;
   * `locked`: no click acts (turning on, removing, needs attention).
   */
  readonly toggle: "on" | "off" | "locked";
  /** A locked switch that is still shown unchecked (Off without a way to resume). */
  readonly unchecked?: true;
  /** The line under an off section's row. */
  readonly note?: string;
  /** Why the toggle is locked, when the bridge lacks the op (A§3.5a "Update LFCP Bridge"). */
  readonly why?: string;
  readonly notice?: Notice;
  /** "Remove from Reminders…" is offered (with the list the dialog names). */
  readonly remove?: true;
  readonly list?: string;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** The bridge's A§6.3 `unresolved_work` counts in the event's `detail` (a JSON string). */
export function unresolvedCount(detail: string | undefined): number {
  if (detail === undefined) return 1;
  try {
    const counts = JSON.parse(detail) as Record<string, unknown>;
    const n = Object.values(counts).reduce<number>(
      (sum, v) => sum + (typeof v === "number" && v > 0 ? v : 0),
      0,
    );
    return Math.max(1, n);
  } catch {
    return 1;
  }
}

/** Whether the bridge retired its service reminder (the applied Remove's `detail`); unknown counts as retired. */
export function markerRetired(detail: string | undefined): boolean {
  if (detail === undefined) return true;
  try {
    return (JSON.parse(detail) as { markerRetired?: unknown }).markerRetired !== false;
  } catch {
    return true;
  }
}

/** U П2: Turn off, a pause (the dialog). */
export const turnOffDialog = (section: string) => ({
  title: `Pause “${section}” in Reminders?`,
  body: "The list stays; turning it on again continues where it stopped. While it's off, these reminders no longer update; their alarms still fire.",
  confirm: "Turn off",
});

/** U П2: Remove from Reminders… (the dialog). */
export const removeDialog = (section: string, list: string | undefined) => ({
  title: `Remove “${section}” from Reminders?`,
  body: `Syncing stops for good and frees a place. ${
    list === undefined ? "The list" : `The list “${list}”`
  } and its reminders stay as your own; they no longer update, and their alarms still fire.`,
  confirm: "Remove",
});

/** U П2: the line under an off section. */
export const offNote = (list: string | undefined) =>
  `Turn on again to continue with ${
    list === undefined || list === "" ? "this list" : `“${list}”`
  }. These reminders no longer update; their alarms still fire.`;

/** U П2: Remove found work the bridge could not confirm. */
export function unresolvedNotice(section: string, n: number): Notice {
  const changes = `${n} ${plural(n, "change", "changes")}`;
  return {
    text: `${changes} to “${section}” ${plural(n, "wasn't", "weren't")} confirmed. Remove anyway? A record stays on the Mac for support.`,
    actions: ["remove-anyway", "keep"],
  };
}

export const removingNotice = (section: string): Notice => ({
  text: `Removing “${section}”…`,
  actions: [],
});

/** U П2 "ждёт отзыва": the bridge is done, the devices' approvals are still to be revoked. */
export const finishingRemovalNotice = (section: string): Notice => ({
  text: `Finishing removal of “${section}”…`,
  more: "Open Obsidian on a computer where you manage devices.",
  actions: [],
});

export const removeFailedNotice = (section: string): Notice => ({
  text: `Couldn't remove “${section}” from Reminders.`,
  actions: ["dismiss"],
});

/** U П2 "удаляется" → done; the second wording when the bridge left its service reminder. */
export function removedNotice(section: string, list: string | undefined, retired: boolean): Notice {
  const name = list === undefined || list === "" ? "The list" : `The list “${list}”`;
  const where = list === undefined || list === "" ? "the list" : `“${list}”`;
  return {
    text: retired
      ? `“${section}” was removed from Reminders. ${name} stays as your own: these reminders no longer update; their alarms still fire. You can delete the list in Reminders when you don't need it.`
      : `“${section}” was removed from Reminders. ${name} stays as your own: these reminders no longer update; their alarms still fire. The bridge's hidden service reminder stays in ${where}; you can delete it.`,
    actions: ["dismiss"],
  };
}

/** U П3 / E19: a rare case the bridge stops on; the person goes to support. */
export const needsAttentionNotice = (section: string): Notice => ({
  text: `“${section}” needs attention: something needs a check by support. Other tasks and sections keep syncing where possible.`,
  actions: ["export-diagnostics", "contact-support"],
});

/** U П2, П3: changes the server refused or that could not be confirmed. */
export function partlySyncedNotice(section: string, changes: number): Notice {
  return {
    text:
      changes > 0
        ? `${changes} ${plural(changes, "change", "changes")} to “${section}” couldn't be saved.`
        : `Some changes to “${section}” couldn't be saved yet.`,
    actions: ["try-again", "export-diagnostics"],
  };
}

/** U П2 (capacity): the bridge holds the most sections; only Remove frees a place (A§5.2). */
export const capacityLine = (connected: number, max: number) =>
  `${connected} of ${max} sections are connected. Remove one from Reminders to add another.`;

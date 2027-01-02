// The settings tab (OBSIDIAN-ARCHITECTURE-01 §51). Identity (LFCP-059),
// ref placement and the default server.
//
// The UI keeps three things apart: the default server (where new
// collaborations are offered to sync), this vault's LFCP identity (a local
// Principal, not an account), and Resource owners (whoever created each
// Resource). Neither the Principal nor its keys are shown (decision 6);
// the public Principal ID is available to later UI through runtime.status.

import {
  type App,
  Notice,
  Platform,
  PluginSettingTab,
  type Setting,
  type SettingDefinitionItem,
} from "obsidian";
import { type ConnectAction, OTHER_DEVICE_STEPS } from "../core/identity/connect-attempt";
import { hiddenHints, SHOW_HINTS } from "../core/pane/hints";
import { isRefPlacement, isSectionComments } from "../core/settings";
import type OpenLfcpPlugin from "./plugin";
import { confirmAction } from "./ui/confirm";

/** "Delete earlier identity data…" (design 419 (b)): what is lost, and what is not. */
const EARLIER_IDENTITY_CONFIRM =
  "Delete the earlier identity's keys and local data from this device? Changes it had not sent yet are lost. Your notes are not affected, and nothing changes on your other devices or for your collaborators. This can't be undone.";

/**
 * Declarative (Obsidian 1.13+, the plugin's minAppVersion is 1.13.1): the
 * settings are searchable from Obsidian's settings search, and the tab
 * re-renders through update(), never by re-calling display().
 */
export class OpenLfcpSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: OpenLfcpPlugin,
  ) {
    super(app, plugin);
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    const status = () => this.plugin.runtime?.status;
    return [
      {
        name: "Identity on this device",
        searchable: false,
        render: (setting) => this.#identity(setting),
      },
      {
        name: "Data of an earlier identity on this device",
        desc: "When you created a new identity, the previous one's keys and local data stayed on this device. Shared Tasks no longer uses them.",
        searchable: false,
        visible: () => (this.plugin.runtime?.earlierIdentities().length ?? 0) > 0,
        render: (setting) => this.#earlierIdentity(setting),
      },
      {
        name: "Your devices",
        desc: "Use this vault from another device as you: add it with a link, see your devices, remove one you no longer use. A vault that does not share sections yet can instead become a device of yours with a link.",
        searchable: true,
        visible: () => status()?.kind === "ready",
        render: (setting) => this.#devices(setting),
      },
      {
        name: "Apple Reminders",
        searchable: true,
        // U П6: on a phone, the status only, once there is one.
        visible: () =>
          status()?.kind === "ready" && (!Platform.isMobile || this.plugin.reminders.hasAttempt()),
        render: (setting) => this.#reminders(setting),
      },
      {
        name: "Connect from another computer",
        desc: OTHER_DEVICE_STEPS.join(" "),
        searchable: false,
        visible: () =>
          status()?.kind === "ready" &&
          !Platform.isMobile &&
          this.plugin.reminders.view().actions.includes("copy-link"),
        // A block, not an expression: Obsidian calls a truthy return of render() as the row's
        // cleanup, and addButton() returns the Setting.
        render: (setting) => {
          setting.addButton((button) =>
            button.setButtonText("Copy link").onClick(() => void this.plugin.reminders.copyLink()),
          );
        },
      },
      {
        name: "Storage may be cleared",
        desc: "This device did not grant persistent storage. If it clears Shared Tasks' local data, this vault stops writing as its current identity until you create a new one.",
        visible: () => {
          const s = status();
          return s?.kind === "ready" && s.persisted !== true;
        },
      },
      {
        name: "Local encryption",
        searchable: false,
        render: (setting) => this.#encryption(setting),
      },
      {
        name: "Ref placement",
        desc: "Where new lfcp-ref markers go, for shared tasks and in shared sections: on the line after the task (recommended) or on the task line. On the task line, the marker goes before the Tasks plugin's dates and other fields, which that plugin needs to find them. Existing refs keep their placement.",
        control: {
          type: "dropdown",
          key: "refPlacement",
          options: { "child-line": "Child line", inline: "Inline" },
        },
      },
      {
        name: "Show sharing metadata",
        desc: "Show the lines that bind a shared section (its start and end markers, and the marker under each task, paragraph and item) in Live Preview. Hidden by default; Source mode always shows them.",
        control: { type: "toggle", key: "showSharingMetadata" },
      },
      {
        name: "Comments in shared sections",
        desc: "Obsidian comments (%% … %%) and HTML comments you add inside a shared section: kept on this device only (default), or shared with the section like the rest of its text.",
        control: {
          type: "dropdown",
          key: "sectionComments",
          options: { local: "Keep local", shared: "Share" },
        },
      },
      {
        name: "Default server",
        desc: "The sync server offered when you create a collaboration. It is not your identity and does not own your collaborations. Default: the OpenLFCP project server (beta). Clear it to type a server each time.",
        control: { type: "text", key: "defaultServer", placeholder: "wss://…" },
      },
      {
        name: "Tips in the Shared Tasks pane",
        render: (setting) => this.#tips(setting),
      },
    ];
  }

  override getControlValue(key: string): unknown {
    if (key === "refPlacement") return this.plugin.settings.refPlacement;
    if (key === "defaultServer") return this.plugin.settings.defaultServer;
    if (key === "showSharingMetadata") return this.plugin.settings.showSharingMetadata;
    if (key === "sectionComments") return this.plugin.settings.sectionComments;
    return undefined;
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === "showSharingMetadata" && typeof value === "boolean") {
      await this.plugin.setShowSharingMetadata(value);
      return;
    }
    if (key === "refPlacement" && isRefPlacement(value)) this.plugin.settings.refPlacement = value;
    else if (key === "sectionComments" && isSectionComments(value))
      this.plugin.settings.sectionComments = value;
    else if (key === "defaultServer" && typeof value === "string")
      this.plugin.settings.defaultServer = value;
    else return;
    await this.plugin.saveSettings();
  }

  /** LFCP-04-413: the person's devices (IDENTITY-PROFILE-01 §§5–8). */
  /**
   * "Connect Apple Reminders" (U П1, mockups/plugin.md §1): the attempt's
   * text and the buttons of its state; none after [Yes] (A§4.4). The code
   * to compare leads the text.
   */
  #reminders(setting: Setting): void {
    const reminders = this.plugin.reminders;
    const view = reminders.view();
    setting.setDesc([...(view.code === undefined ? [] : [view.code]), ...view.lines].join(" "));
    if (Platform.isMobile) return;
    const labels: Partial<Record<ConnectAction, string>> = {
      connect: reminders.hasAttempt() ? "Connect again" : "Connect Apple Reminders",
      download: "Download for Mac",
      "open-again": "Open LFCP Bridge again",
      cancel: "Cancel",
      no: "No",
      yes: "Yes, it matches",
      "open-devices": "Open Devices",
      "show-it": "Show it",
      disconnect: "Disconnect…",
    };
    const run: Partial<Record<ConnectAction, () => unknown>> = {
      connect: () => reminders.connect(),
      download: () => reminders.download(),
      "open-again": () => reminders.openLink(),
      cancel: () => reminders.cancel(),
      no: () => reminders.confirm(false),
      yes: () => reminders.confirm(true),
      "open-devices": () => this.plugin.openDevices(),
      "show-it": () => this.plugin.openDevices(),
      disconnect: () => {
        const c = reminders.control();
        return c === undefined ? undefined : this.plugin.disconnectBridge(c);
      },
    };
    // "other-ways" and "copy-link" are the next row ("Connect from another computer").
    for (const action of view.actions) {
      const label = labels[action];
      const act = run[action];
      if (label === undefined || act === undefined) continue;
      setting.addButton((button) => {
        button.setButtonText(label).onClick(() => {
          // Shared Tasks may stop meanwhile (unload, a restart): said, never thrown away.
          void Promise.resolve()
            .then(act)
            .catch(() => new Notice("Shared Tasks: that didn't work now. Try again in a moment."));
        });
        if (action === "yes" || action === "connect") button.setCta();
      });
    }
  }

  #devices(setting: Setting): void {
    setting.addButton((button) =>
      button.setButtonText("Your devices…").onClick(() => this.plugin.openDevices()),
    );
    setting.addButton((button) =>
      button.setButtonText("Add my other device…").onClick(() => void this.plugin.addDevice()),
    );
    setting.addButton((button) =>
      button.setButtonText("Pair this device…").onClick(() => this.plugin.pairThisDevice()),
    );
  }

  /** LFCP-03-021: the pane's hidden tips, and "Show tips again". Warnings are never tips. */
  #tips(setting: Setting): void {
    const hidden = hiddenHints(this.plugin.settings.dismissedHints);
    setting.setDesc(
      hidden === 0
        ? "The pane shows a short tip next to what it offers. Hide one with Hide tip."
        : `The pane shows a short tip next to what it offers. ${hidden === 1 ? "1 tip is" : `${hidden} tips are`} hidden in this vault.`,
    );
    setting.addButton((button) =>
      button
        .setButtonText(SHOW_HINTS)
        .setDisabled(hidden === 0)
        .onClick(async () => {
          await this.plugin.setDismissedHints([]);
          this.update();
        }),
    );
  }

  /**
   * LFCP-02-098 §8: the local encryption status line, and rotation. Never
   * key bytes or stored content.
   */
  #encryption(setting: Setting): void {
    const runtime = this.plugin.runtime;
    setting.setDesc(
      "Shared Tasks keeps its local copies (task and section text, recovery copies) encrypted on this device, with a key in the system's secret storage.",
    );
    if (runtime === null) return;
    void runtime.localStateDiagnostics().then((report) => {
      setting.setDesc(
        `Shared Tasks keeps its local copies encrypted on this device, with a key in the system's secret storage. ${runtime.localStateSummary(report)}`,
      );
    });
    setting.addButton((button) =>
      button.setButtonText("Rotate key").onClick(async () => {
        await this.plugin.rotateLocalEncryptionKey();
        this.update();
      }),
    );
  }

  /** "Delete earlier identity data…" (design 419 (b)), only on confirmation. */
  #earlierIdentity(setting: Setting): void {
    setting.addButton((button) =>
      button
        .setButtonText("Delete earlier identity data…")
        .setDestructive()
        .onClick(() => {
          confirmAction(this.app, {
            title: "Delete earlier identity data",
            text: EARLIER_IDENTITY_CONFIRM,
            confirm: "Delete",
            run: async () => {
              await this.plugin.deleteEarlierIdentityData();
              this.update();
            },
          });
        }),
    );
  }

  /** The identity row: its state, and "Create a new identity" when it is locked. */
  #identity(identity: Setting): void {
    const runtime = this.plugin.runtime;
    const status = runtime?.status;
    if (status === undefined) {
      identity.setDesc(
        this.plugin.runtimeError === null
          ? "Starting…"
          : `Shared Tasks could not start: ${this.plugin.runtimeError}`,
      );
      return;
    }
    if (status.kind === "ready") {
      // Decision 6 (LFCP-059): the Principal itself is not shown; no account exists.
      identity.setDesc(
        "Ready. This vault has its own identity on this device: a key pair, not an account. Its private keys never leave this device.",
      );
      return;
    }
    if (status.kind === "needs-restart") {
      identity.setDesc(`${status.message}. Restart Obsidian to continue.`);
      return;
    }
    if (status.kind === "locked") {
      identity.setDesc(
        status.reason === "lock-held"
          ? `Writing is paused. ${status.message} Close other windows on this vault, or restart Obsidian.`
          : `Writing is paused. ${status.message} Your notes are not affected. To get your shared sections here again, add this device to your identity in two steps: 1. Create a new identity here (an empty start on this device; it can't be paired while locked). 2. On your first device, or another with Full access, run "Add my other device…"; here, run "Pair this device with a link…". A new identity on its own is a separate person, without your earlier sections: collaborators then need to invite it again.`,
      );
      if (status.reason !== "lock-held")
        identity.addButton((button) =>
          button.setButtonText("Create a new identity").onClick(async () => {
            await this.plugin.createNewIdentity();
            this.update();
          }),
        );
    }
  }
}

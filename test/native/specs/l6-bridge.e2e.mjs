// L6 (MVP 0.6 T§4 item 3, E-054c): the plugin candidate in a real Obsidian against the installed,
// unmodified LFCP Bridge app, on the reference server at LFCP_SERVER_BIN. Run with NATIVE_L6=1 (L6
// mode, native.yml input bridge_run). Public control only: the plugin's visible controls in Obsidian, and
// for the app its Accessibility driver and the person at Reminders (specs/support/l6.mjs). One ID
// each, in this order, one result file per ID:
//   SMOKE-CONNECT          [Connect Apple Reminders]: the link pasted in the menu, the code read from
//                          the app's window equals the plugin's, [Yes], the window says "Connected."
//   SMOKE-SECTION          a shared section is paired with the bridge and its preview is shown
//   SMOKE-PREVIEW-TURN-ON  [Turn on] from that preview: the section reads on
//   SMOKE-QUESTION-ANSWER  a person adds 11 reminders (over the import limit): the plugin shows the
//                          question, "Add them" is pressed in the bridge's menu, the question resolves
//   SMOKE-TURN-OFF-ON      Turn off (the row reads Off), then Turn on again
//   SMOKE-REMOVE           Turn off, then Remove: the revocation completes, the row reads removed
// SECTION, PREVIEW-TURN-ON, TURN-OFF-ON and REMOVE also read the bridge's menu through the AX driver at
// each stage (no row for a bare preview, on, listed while Off, on again, gone); a wrong menu fails that ID.
// The bridge's menu never reads "Off" for a turned-off binding (its status carries bindings.state, which
// stays active under the user_off hold), so the Off stage checks the row is kept, not its word.
import { execFileSync } from "node:child_process";
import { restartableServer } from "../peer.bundle.mjs";
import { ax, BID, person, scenario, until } from "./support/l6.mjs";

const inA = (fn, ...args) => browser.executeObsidian(fn, ...args);
const FILE = "L6 Work.md";
const TITLE = "Work";
let server;
let X; // the section's Resource (hex)
let C; // the bridge's control Resource (hex)

/** The section's row as the plugin's driver holds it now (read only; the plugin's own timer syncs): JSON-safe facts. */
const row = () =>
  inA(
    async ({ app }, C, X, title) => {
      const bytes = (h) => Uint8Array.from(Buffer.from(h, "hex"));
      const p = app.plugins.plugins["shared-tasks"];
      const d = p.deviceService().sectionDriver();
      const v = await d.view(bytes(C), bytes(X), { section: title, online: true });
      return { kind: v.kind, line: v.line?.kind, toggle: v.controls?.toggle, notice: v.controls?.notice?.text, message: v.message, added: v.view?.added, turnOn: v.view?.turnOn, blocked: v.view?.blocked, binding: (await p.deviceService().controlPort(C))?.state()?.bindings?.[Buffer.from(X, "hex").toString("base64url")]?.state };
    },
    C,
    X,
    TITLE,
  );

/** Clicks the plugin's visible control `data-pane-key=key` (an enabled one only); whether it did. */
const press = (key) =>
  inA((_o, key) => {
    const b = [...document.querySelectorAll(`[data-pane-key="${key}"]`)].find((x) => x.getAttribute("aria-disabled") !== "true");
    b?.click();
    return b !== undefined;
  }, key);

/** The text of the section's row and question cards in the pane, as drawn. */
const paneText = () => inA(() => [...document.querySelectorAll(".openlfcp-reminders, .openlfcp-questions")].map((x) => x.textContent).join("\n"));

/** The toggle's aria-checked in the pane ("true", "false", "mixed"), or "" when not drawn. */
const toggleState = () => inA(() => document.querySelector('[data-pane-key="reminders:toggle"]')?.getAttribute("aria-checked") ?? "");

/** The plugin's "Apple Reminders" row in Settings: its text, and a press of its button by label. */
const settingsText = () =>
  inA(() => [...document.querySelectorAll(".setting-item")].find((i) => i.querySelector(".setting-item-name")?.textContent === "Apple Reminders")?.textContent ?? "");
const settingsPress = (label) =>
  inA((_o, label) => {
    const item = [...document.querySelectorAll(".setting-item")].find((i) => i.querySelector(".setting-item-name")?.textContent === "Apple Reminders");
    const b = [...(item?.querySelectorAll("button") ?? [])].find((x) => x.textContent === label);
    b?.click();
    return b !== undefined;
  }, label);

/** Presses a button of the open dialog by its label. */
const dialogPress = (label) =>
  inA((_o, label) => {
    const b = [...document.querySelectorAll(".modal-container .modal button")].find((x) => x.textContent === label);
    b?.click();
    return b !== undefined;
  }, label);

/** The pane's row for the section, opening the plugin's pane when it is not there. */
const paneRow = () =>
  inA(({ app }) => {
    if (document.querySelector('[data-pane-key="reminders:toggle"]') === null) app.commands.executeCommandById("shared-tasks:open-pane");
    return document.querySelector('[data-pane-key="reminders:toggle"]') !== null;
  });

/** The section row's state word once the bridge binding is active (the pending preview reads "Setting up"). */
const ACTIVE = "Up to date";

const menu = () => {
  try {
    return ax("menu", BID);
  } catch {
    return ""; // not ready; asked again
  }
};

/**
 * The state word of the section's row in the bridge menu ("Work · Off" reads "Off"), "" when the menu has no such row.
 * The row carries the Reminders list's title, which in certification test mode is "LFCP Verify · Work" ("LFCP Verify · Work · Off").
 */
const menuRow = () => {
  const text = menu();
  if (text === "") return null; // unreadable menu: no evidence either way
  return new RegExp(`^\\s*(?:[^·\\n]+ · )?${TITLE} · ([^·]+?)\\s*$`, "m").exec(text)?.[1] ?? "";
};

/** Whether the bridge menu lists the item `title` (as its own line); false for an unreadable menu. */
const menuHas = (title) => menu().split("\n").some((l) => l.trim() === title);

/** Presses a menu item once the menu lists it (the menu refreshes after the host's state changes, not at once). */
const pressWhenListed = async (title, timeout = 60_000) => {
  await until(`${title} in the menu`, () => menuHas(title), timeout);
  ax("menu", BID, title);
};

/**
 * Prompts the host for a fresh status: Pause syncing, then Resume syncing once the menu has refreshed to list
 * it, then waits for the menu to list Pause syncing again. Resume always follows a pause that went through,
 * so a failure never leaves the bridge paused for the next scenario.
 */
const kickStatus = async () => {
  await pressWhenListed("Pause syncing");
  try {
    await until("Resume syncing in the menu", () => menuHas("Resume syncing"), 60_000);
  } finally {
    // The pause went through (or the menu never showed it): resume whenever the menu offers it.
    if (menuHas("Resume syncing")) ax("menu", BID, "Resume syncing");
  }
  await until("Pause syncing back in the menu (syncing resumed)", () => menuHas("Pause syncing"), 60_000);
};

/** Known starting state for a scenario: a bridge left paused (by an earlier failure) is resumed. */
const ensureSyncing = async () => {
  await until("the menu readable", () => menu() !== "", 60_000);
  if (menuHas("Resume syncing")) ax("menu", BID, "Resume syncing");
  await until("syncing running (Pause syncing in the menu)", () => menuHas("Pause syncing"), 60_000);
};

/**
 * Waits until the bridge menu's row for the section satisfies `ok(state)` ("" = no row). The menu lists
 * sections only from the host's next status, so every few misses a pause and resume prompts one, each step
 * waiting for the menu to show it. A timeout names the last row, and so fails the scenario that asked.
 */
const menuShows = async (what, ok, timeout = 180_000) => {
  let seen = null;
  let tries = 0;
  await until(`the bridge menu shows ${what}`, async () => {
    seen = menuRow();
    if (seen !== null && ok(seen)) return true;
    if (++tries % 6 === 0) await kickStatus();
    return false;
  }, timeout).catch(async (e) => {
    await ensureSyncing().catch(() => {});
    throw new Error(`${e.message}; the menu's row for ${TITLE}: ${JSON.stringify(seen)}; menu: ${JSON.stringify(menu())}; plugin row: ${JSON.stringify(await row().catch((x) => String(x)))}`);
  });
  return seen;
};

/**
 * Shares the note's "Work" section (the real flow: a note with a heading, "Share section", hosted) and sets X.
 * A no-op once X is set, so a scenario whose predecessor failed early still starts from a shared section.
 */
const ensureSection = async () => {
  if (X !== undefined) return;
  await inA(async ({ app, obsidian }, file) => {
    const existing = app.vault.getFileByPath(file);
    const f = existing ?? (await app.vault.create(file, "# L6\n\n## Work\n\n- [ ] Call the plumber 📅 2026-12-20\n- [ ] Pay the rent 📅 2026-12-31\n"));
    const leaf = app.workspace.getLeaf(false);
    await leaf.openFile(f);
    app.workspace.setActiveLeaf(leaf, { focus: true });
    const view = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
    view.editor.setCursor({ line: 2, ch: 0 });
    app.commands.executeCommandById("shared-tasks:share-section");
    let share;
    for (let i = 0; i < 80 && share === undefined; i++) {
      await new Promise((r) => setTimeout(r, 50));
      share = [...document.querySelectorAll(".modal-container .modal button")].find((x) => x.textContent === "Share");
    }
    share.click();
  }, FILE);
  X = await until("the section shared and hosted", () =>
    inA(async ({ app }, title) => {
      const p = app.plugins.plugins["shared-tasks"];
      for (const e of await p.runtime.registry()) {
        if (!e.profile.includes("section") || e.localName !== title) continue;
        const hex = Buffer.from(e.resourceId).toString("hex");
        if ((await p.runtime.localState.get(`collab-hosting:${hex}`)) === "hosted") return hex;
      }
      return null;
    }, TITLE),
  );
};

/** The pane's toggle "Show in Reminders" pairs the section; waits for its preview dialog (which opens by itself) and picks "All tasks". */
const openPreview = async () => {
  await until("the pane's toggle", paneRow, 60_000);
  await until("the toggle pressed", () => press("reminders:toggle"), 60_000);
  const dialog = () => inA(() => document.querySelector(".openlfcp-reminders-preview")?.textContent ?? "");
  let last;
  const shown = await until("the preview dialog", async () => {
    last = await dialog();
    return last.includes("Turn on") ? last : "";
  }, 180_000).catch(async (e) => {
    throw new Error(`${e.message}; dialog: ${last}; pane: ${await paneText()}; row: ${JSON.stringify(await row())}`);
  });
  // "All tasks": the default filter leaves out unassigned tasks without a due date.
  await inA(() => {
    const s = document.querySelector('.openlfcp-reminders-preview [data-pane-key="preview:filter"]');
    if (s !== null && s.value !== "all") {
      s.value = "all";
      s.dispatchEvent(new Event("change"));
    }
  });
  return shown;
};

/** Known state: the section is shared and the plugin holds a pairing for it (preview, on or off); a preview is opened when there is none. */
const ensurePreview = async () => {
  await ensureSection();
  if ((await row()).binding === undefined) await openPreview();
};

/** Whether the section reads on in the plugin's row and pane toggle. */
const isOn = async () => {
  const r = await row();
  return r.kind === "status" && r.binding !== "off" && r.toggle === "on" && (await toggleState()) === "true";
};

/** Known state: the section is on (turned on from its preview, or from Off), whatever an earlier scenario left. */
const ensureOn = async () => {
  await ensurePreview();
  let pressed = false;
  await until("the section on", async () => {
    if (await isOn()) return true;
    if (!pressed) {
      const b = (await row()).binding;
      pressed = b === "off" ? await press("reminders:toggle") : (await press("preview:turn-on")) || (await press("reminders:toggle"));
    }
    return false;
  }, 240_000);
};

describe("the plugin candidate against the installed bridge", () => {
  before(async () => {
    server = await restartableServer();
    await inA(async ({ app }, url) => {
      const plugin = app.plugins.plugins["shared-tasks"];
      plugin.settings.defaultServer = url;
      plugin.settings.sectionsDisabled = false;
      await plugin.saveData(plugin.settings);
      await app.plugins.disablePlugin("shared-tasks");
      await app.plugins.enablePlugin("shared-tasks");
      const q = app.plugins.plugins["shared-tasks"];
      for (let i = 0; i < 200 && q.runtime?.status.kind !== "ready"; i++) await new Promise((r) => setTimeout(r, 50));
      if (q.runtime?.status.kind !== "ready") throw new Error(`runtime: ${q.runtime?.status.kind}`);
      // The plugin opens lfcp-bridge:// links outside Obsidian (window.open); the spec carries them to the app itself.
      window.__l6Links = [];
      window.open = (u) => void window.__l6Links.push(u);
    }, server.url);
  });

  after(async () => {
    await server?.stop?.();
  });

  scenario("SMOKE-CONNECT", async () => {
    // The plugin's Settings row: [Connect Apple Reminders], then [Yes, it matches] when the codes match.
    await inA(({ app }) => {
      app.setting.open();
      app.setting.openTabById("shared-tasks");
    });
    await until("[Connect Apple Reminders] in Settings", () => settingsPress("Connect Apple Reminders"));
    const link = await until("the plugin's link", () => inA(() => window.__l6Links.find((u) => u.startsWith("lfcp-bridge:"))));
    // The shell's side of an opened link: on the clipboard, then "Paste connection link…" in the menu
    // (again while the window does not show the code: the app may not have been ready for the first paste).
    let seen = "";
    execFileSync("pbcopy", { input: link });
    ax("menu", BID, "Paste connection link…");
    const text = await until("the code in the app's window", async () => {
      try {
        return ax("text", BID, "code-text", "Your code: ").trim();
      } catch (e) {
        seen = String(e.stderr ?? e.message).slice(-200);
        execFileSync("pbcopy", { input: link });
        ax("menu", BID, "Paste connection link…");
        return "";
      }
    }).catch(async (e) => {
      throw new Error(`${e.message}; link: ${link.slice(0, 24)}; links: ${JSON.stringify(await inA(() => window.__l6Links.map((u) => u.slice(0, 24))))}; ${seen}`);
    });
    const code = /^Your code: (.+?)\. Confirm/.exec(text)?.[1];
    if (code === undefined) throw new Error(`no code in the window: ${text}`);
    // No callback is sent from here: the plugin's own periodic step finds the app's request, and the
    // Settings row then shows the same code and [Yes, it matches].
    const shown = await until("the code and [Yes, it matches] in Settings", async () => {
      const t = await settingsText();
      return t.includes(code) && t.includes("Yes, it matches") ? t : "";
    });
    if (!(await settingsPress("Yes, it matches"))) throw new Error(`no [Yes, it matches]: ${shown}`);
    C = await until("the connection ready", () => inA(({ app }) => app.plugins.plugins["shared-tasks"].reminders.control() ?? null));
    await until("Connected. in the app's window", () => {
      try {
        return ax("text", BID, "code-text", "Connected.");
      } catch {
        return "";
      }
    });
    await until("Disconnect… in Settings", async () => (await settingsText()).includes("Disconnect…"));
    await inA(({ app }) => app.setting.close());
    return `code ${code} matched; C ${C.slice(0, 12)}`;
  });

  scenario("SMOKE-SECTION", async () => {
    await ensureSyncing();
    await ensureSection();
    const shown = await openPreview();
    // A preview is the plugin's view of a pairing, not yet a binding of the bridge: the host's status lists
    // bindings only (turned on), so the menu has no row for the section yet. Asked after a fresh status
    // (pause and resume), the readable menu must not list it, and the plugin's binding must still be the preview.
    await kickStatus();
    await until("the menu readable after the fresh status", () => menu() !== "", 60_000);
    const early = menuRow();
    if (early !== "") throw new Error(`the menu lists ${TITLE} before it is turned on: ${JSON.stringify(early)}`);
    const pre = await row();
    // (The row reads "preparing" while the preview is re-asked after the pause, "preview" once shown: both are the bare pairing.)
    if (pre.binding !== "preview") throw new Error(`the plugin's binding is not a preview: ${JSON.stringify(pre)}`);
    return `preview: ${shown.slice(0, 200)}; menu: no row before Turn on (a preview is not a binding)`;
  });

  scenario("SMOKE-PREVIEW-TURN-ON", async () => {
    await ensureSyncing();
    await ensurePreview();
    // The dialog's own [Turn on], as a user presses it; where it stays unavailable the ID fails.
    let why = "";
    await until("[Turn on] enabled in the preview", async () => {
      if (await press("preview:turn-on")) return true;
      why = await inA(() => document.querySelector(".openlfcp-reminders-preview")?.textContent ?? "no preview dialog");
      return false;
    }, 120_000).catch(async (e) => {
      // What the bridge itself says (cert state and the preview's turnOn), to tell a bridge gate from the plugin's.
      const gate = await inA(async ({ app }, c) => {
        const st = (await app.plugins.plugins["shared-tasks"].deviceService().controlPort(c))?.state();
        const b = Object.values(st?.bindings ?? {})[0];
        return JSON.stringify({ cert: st?.service?.cert, turnOn: b?.preview?.turnOn, blocked: b?.preview?.blocked });
      }, C).catch((x) => String(x));
      throw new Error(`${e.message}; dialog: ${why}; bridge: ${gate}`);
    });
    const on = await until("the section on", async () => {
      const r = await row();
      if (r.kind === "failed") throw new Error(r.message);
      return r.kind === "status" && r.toggle === "on" && (await toggleState()) === "true" ? r : null;
    }, 180_000);
    const menuOn = await menuShows("the section on", (r) => r === ACTIVE);
    return `row: ${on.line}; pane toggle on; menu: ${menuOn}`;
  });

  scenario("SMOKE-QUESTION-ANSWER", async () => {
    await ensureSyncing();
    await ensureOn();
    // A person adds 11 reminders to the section's list: more than the import limit, so the bridge asks.
    const lists = person("lists").lists ?? [];
    const list = lists.find((l) => l.title.includes(TITLE));
    if (list === undefined) throw new Error(`no "${TITLE}" list for the section; lists: ${JSON.stringify(lists.map((l) => l.title))}`);
    for (let i = 1; i <= 11; i++) person("create", list.id, `Human ${i}`);
    const card = await until("the question card in the pane", () =>
      inA(() => {
        const c = document.querySelector(".openlfcp-questions .openlfcp-question");
        return c === null ? null : { text: c.querySelector("p")?.textContent ?? "", buttons: [...c.querySelectorAll("button")].map((b) => b.textContent) };
      }),
    240_000);
    if (card.buttons.length === 0) throw new Error(`the card has no buttons: ${card.text}`);
    // The menu lists a section only from the host's next status: pause and resume, then the card is there.
    await kickStatus();
    await until("the import card in the menu", () => /\d+ new reminders in .*Add them to/.test(menu()) && menu().includes("Add them\n"), 240_000);
    ax("menu", BID, "Add them");
    await until("the question resolved in C", () =>
      inA(async ({ app }, C) => {
        const port = await app.plugins.plugins["shared-tasks"].deviceService().controlPort(C);
        return Object.values(port?.state()?.questions ?? {}).some((q) => q.resolved !== undefined);
      }, C),
    120_000);
    await until("the card gone from the pane", () => inA(() => document.querySelector(".openlfcp-questions .openlfcp-question") === null), 60_000);
    // A readable menu that no longer lists the card; an unreadable one ("") is no evidence, so it is asked again.
    await until("the card gone from the menu", () => {
      const text = menu();
      return text !== "" && !text.split("\n").some((l) => l.trim() === "Add them");
    }, 60_000);
    return `card: ${card.text} [${card.buttons}]`;
  });

  scenario("SMOKE-TURN-OFF-ON", async () => {
    await ensureSyncing();
    await ensureOn();
    // The pane's toggle asks in a dialog, [Turn off] confirms.
    await until("the toggle pressed", () => press("reminders:toggle"), 60_000);
    await until("the Turn off dialog", () => dialogPress("Turn off"), 30_000);
    let last;
    const off = await until("the row reads Off", async () => {
      const r = (last = await row());
      // On a macOS outside the bridge's checks the line reads "uncertified", so the bridge's binding state is the Off.
      return r.kind === "status" && r.binding === "off" && r.toggle === "off" && (await toggleState()) === "false" ? r : null;
    }, 120_000).catch(async (e) => {
      const facts = await inA(async ({ app }, C, X) => {
        const p = app.plugins.plugins["shared-tasks"];
        const ref = Buffer.from(X, "hex").toString("base64url");
        const asked = (await p.runtime.localState.get("reminders-section-requests"))?.[`${C}:${ref}`];
        const st = (await p.deviceService().controlPort(C))?.state();
        return { life: asked?.life, event: st?.events?.[asked?.life?.rid], binding: st?.bindings?.[ref]?.state };
      }, C, X);
      throw new Error(`${e.message}; last: ${JSON.stringify(last)}; ${JSON.stringify(facts)}`);
    });
    // The bridge's menu status reports a binding's stored state, and a turned-off binding (a user_off hold)
    // stays "active" there: its row never reads Off in the menu. What the menu can show is that the row is
    // still listed (not removed, not needing attention).
    const menuOff = await menuShows("the section's row kept while Off", (r) => r !== "" && r !== "Needs attention");
    await until("the toggle pressed to turn on again", () => press("reminders:toggle"), 60_000);
    await until("the section on again", async () => {
      const r = await row();
      return r.kind === "status" && r.binding !== "off" && r.toggle === "on" && (await toggleState()) === "true";
    }, 120_000);
    const menuOn = await menuShows("the section on again", (r) => r === ACTIVE);
    return `Off row note: ${off.notice ?? ""}; menu: ${menuOff}, then ${menuOn}`;
  });

  scenario("SMOKE-REMOVE", async () => {
    await ensureSyncing();
    // "Remove from Reminders…" in the pane, [Remove] in its dialog. "Finishing removal" is the wait for the
    // devices' approvals to be revoked: only the removed outcome passes.
    // The pane offers Remove only for an Off (or needs-attention) section: it is turned off first.
    // Known state: turned off whatever the previous scenario left (it is on after TURN-OFF-ON).
    await ensureOn();
    if ((await row()).binding !== "off") {
      await until("the toggle pressed", () => press("reminders:toggle"), 60_000);
      await until("the Turn off dialog", () => dialogPress("Turn off"), 30_000);
    }
    await until("the section off", async () => (await row()).binding === "off", 120_000);
    await menuShows("the section's row kept while Off", (r) => r !== "" && r !== "Needs attention");
    await until("Remove from Reminders… pressed", () => press("reminders:remove"), 60_000).catch(async (e) => {
      const keys = await inA(() => [...document.querySelectorAll("[data-pane-key]")].map((x) => `${x.dataset.paneKey}${x.getAttribute("aria-disabled") === "true" ? "(disabled)" : ""}`));
      const ops = await inA(async ({ app }, C) => (await app.plugins.plugins["shared-tasks"].deviceService().controlPort(C))?.state()?.service?.ops, C);
      throw new Error(`${e.message}; row: ${JSON.stringify(await row())}; keys: ${keys}; ops: ${JSON.stringify(ops)}; pane: ${await paneText()}`);
    });
    await until("the Remove dialog", () => dialogPress("Remove"), 30_000);
    let last;
    await until("the removal done", async () => {
      const v = (last = await row());
      if (v.kind === "failed") throw new Error(v.message);
      return v.kind === "off" && (await paneText()).includes("was removed from Reminders");
    }, 180_000).catch(async (e) => {
      // The real outcome, with what the pane and the row showed: no workaround, no bridges() call, no Devices pane.
      throw new Error(`${e.message}; last: ${JSON.stringify(last)}; pane: ${await paneText()}`);
    });
    await menuShows("the entry gone", (r) => r === "");
    return `row: ${last.kind}; menu: no entry; ${(await paneText()).slice(0, 160)}`;
  });
});

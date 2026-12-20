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
//   SMOKE-REMOVE           Turn off, then Remove: the bridge finishes it, the revocation completes, the row reads removed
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

const menu = () => {
  try {
    return ax("menu", BID);
  } catch {
    return ""; // not ready; asked again
  }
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
    // The real flow: a note with a heading, "Share section", hosted; then the pane's toggle pairs it with the bridge.
    await inA(async ({ app, obsidian }, file) => {
      await app.vault.create(file, "# L6\n\n## Work\n\n- [ ] Call the plumber 📅 2026-12-20\n- [ ] Pay the rent 📅 2026-12-31\n");
      const leaf = app.workspace.getLeaf(false);
      await leaf.openFile(app.vault.getFileByPath(file));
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
    // The pane's toggle "Show in Reminders" turns on the pairing; its preview dialog opens by itself.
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
    return `preview: ${shown.slice(0, 200)}`;
  });

  scenario("SMOKE-PREVIEW-TURN-ON", async () => {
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
    return `row: ${on.line}; pane toggle on`;
  });

  scenario("SMOKE-QUESTION-ANSWER", async () => {
    // A person adds 11 reminders to the section's list: more than the import limit, so the bridge asks.
    const lists = person("lists").lists ?? [];
    const list = lists.find((l) => l.title.includes(TITLE)) ?? lists[0];
    if (list === undefined) throw new Error("no verification list for the section");
    for (let i = 1; i <= 11; i++) person("create", list.id, `Human ${i}`);
    const card = await until("the question card in the pane", () =>
      inA(() => {
        const c = document.querySelector(".openlfcp-questions .openlfcp-question");
        return c === null ? null : { text: c.querySelector("p")?.textContent ?? "", buttons: [...c.querySelectorAll("button")].map((b) => b.textContent) };
      }),
    240_000);
    if (card.buttons.length === 0) throw new Error(`the card has no buttons: ${card.text}`);
    // The menu lists a section only from the host's next status: pause and resume, then the card is there.
    ax("menu", BID, "Pause syncing");
    await until("Resume syncing in the menu", () => menu().includes("Resume syncing\n"));
    ax("menu", BID, "Resume syncing");
    await until("the import card in the menu", () => /\d+ new reminders in .*Add them to/.test(menu()) && menu().includes("Add them\n"), 240_000);
    ax("menu", BID, "Add them");
    await until("the question resolved in C", () =>
      inA(async ({ app }, C) => {
        const port = await app.plugins.plugins["shared-tasks"].deviceService().controlPort(C);
        return Object.values(port?.state()?.questions ?? {}).some((q) => q.resolved !== undefined);
      }, C),
    120_000);
    await until("the card gone from the pane", () => inA(() => document.querySelector(".openlfcp-questions .openlfcp-question") === null), 60_000);
    if (menu().includes("Add them\n")) throw new Error("the card is still in the menu");
    return `card: ${card.text} [${card.buttons}]`;
  });

  scenario("SMOKE-TURN-OFF-ON", async () => {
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
    await until("the toggle pressed to turn on again", () => press("reminders:toggle"), 60_000);
    await until("the section on again", async () => {
      const r = await row();
      return r.kind === "status" && r.binding !== "off" && r.toggle === "on" && (await toggleState()) === "true";
    }, 120_000);
    return `Off row note: ${off.notice ?? ""}`;
  });

  scenario("SMOKE-REMOVE", async () => {
    // "Remove from Reminders…" in the pane, [Remove] in its dialog. "Finishing removal" is the wait for the
    // devices' approvals to be revoked: only the removed outcome passes.
    // The pane offers Remove only for an Off (or needs-attention) section: it is turned off first.
    await until("the toggle pressed", () => press("reminders:toggle"), 60_000);
    await until("the Turn off dialog", () => dialogPress("Turn off"), 30_000);
    await until("the section off", async () => (await row()).binding === "off", 120_000);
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
      // Who revokes the approvals is this device's tick (a device that manages devices): its journal and C's facts.
      const facts = await inA(async ({ app }, C) => {
        const p = app.plugins.plugins["shared-tasks"];
        const st = (await p.deviceService().controlPort(C))?.state();
        const approvals = Object.entries(st?.approvals ?? {}).map(([k, a]) => `${k.slice(0, 8)}:${a.role}:${a.revoked ? "revoked" : "live"}`);
        const journal = await p.runtime.localState.get("reminders-revocations");
        let tick = "ok";
        await p.deviceService().bridgeRevocations().tick().catch((x) => { tick = `threw ${x?.message}`; });
        const list = await p.deviceService().devices().catch((x) => `threw ${x?.message}`);
        const devices = typeof list === "string" ? list : { kind: list.kind, rows: (list.rows ?? list.devices ?? []).map((r) => ({ this: r.thisDevice, manages: r.manages, state: r.state })) };
        const after = await p.runtime.localState.get("reminders-revocations");
        const port = await p.deviceService().controlPort(C);
        const sec = Object.entries(st?.approvals ?? {}).filter(([, a]) => a.role === "section").map(([k, a]) => ({ ref: k.slice(0, 8), a, creators: port.creatorsOf("approvals", k) }));
        const rows = typeof list === "string" ? list : (list.rows ?? list.devices ?? []);
        const bridges = (await p.deviceService().bridges().catch((x) => `threw ${x?.message}`)).map?.((b) => ({ c: b.c.slice(0, 8), name: b.name })) ?? "threw";
        // The tick above saw only the controls the service had named by then; bridges() reads the roster (as
        // the Devices pane does). A tick that acts only after it points at the plugin's control list, not at
        // the SDK's refusals (controlRevocationTargets is not reachable from here).
        await p.deviceService().bridgeRevocations().tick().catch((x) => { tick = `threw ${x?.message}`; });
        const afterBridges = await p.runtime.localState.get("reminders-revocations");
        const approvalsAfter = Object.entries((await p.deviceService().controlPort(C))?.state()?.approvals ?? {}).map(([k, a]) => `${k.slice(0, 8)}:${a.role}:${a.revoked ? "revoked" : "live"}`);
        const late = approvals.some((x) => x.includes(":section:live")) && approvalsAfter.every((x) => !x.includes(":section:live"));
        const diagnosis = late
          ? "the revocation tick revoked nothing until bridges() had named the control, then revoked the section: DeviceService.bridgeRevocations controls() lists no control (the roster names are read once, #controlsOpened)"
          : `no revocation journaled even after bridges(): approvals ${approvalsAfter}`;
        return { C: C.slice(0, 8), bridges, lifecycle: st?.lifecycle, approvals, journal, tick, devices, after, afterBridges, sec, rows, diagnosis };
      }, C).catch((x) => `facts: ${x.message}`);
      const dump = JSON.stringify(facts, (_k, v) => (typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString("hex").slice(0, 16) : v));
      console.log(`SMOKE-REMOVE facts: ${dump}`);
      // The verdict keeps the last 800 characters: the diagnosis goes last.
      throw new Error(`${e.message}; last: ${JSON.stringify(last)}; pane: ${await paneText()}; diagnosis: ${facts?.diagnosis ?? dump}`);
    });
    return `row: ${last.kind}; ${(await paneText()).slice(0, 160)}`;
  });
});

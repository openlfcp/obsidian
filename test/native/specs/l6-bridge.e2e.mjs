// L6 (MVP 0.6 T§4 item 3, E-054c): the plugin candidate in a real Obsidian against the installed,
// unmodified LFCP Bridge app, on the reference server at LFCP_SERVER_BIN. Run with NATIVE_L6=1 (L6
// mode, native.yml input bridge_run). Public control only: the plugin's own objects in Obsidian, and
// for the app its Accessibility driver and the person at Reminders (specs/support/l6.mjs). One ID
// each, in this order, one result file per ID:
//   SMOKE-CONNECT          [Connect Apple Reminders]: the link pasted in the menu, the code read from
//                          the app's window equals the plugin's, [Yes], the window says "Connected."
//   SMOKE-SECTION          a shared section is paired with the bridge and its preview is shown
//   SMOKE-PREVIEW-TURN-ON  [Turn on] from that preview: the section reads on
//   SMOKE-QUESTION-ANSWER  a person adds 11 reminders (over the import limit): the plugin shows the
//                          question, "Add them" is pressed in the bridge's menu, the question resolves
//   SMOKE-TURN-OFF-ON      Turn off (the row reads Off), then Turn on again
//   SMOKE-REMOVE           Remove: the bridge finishes it, the row waits for the revocation, locked
import { execFileSync } from "node:child_process";
import { restartableServer } from "../peer.bundle.mjs";
import { ax, BID, person, scenario, until } from "./support/l6.mjs";

const inA = (fn, ...args) => browser.executeObsidian(fn, ...args);
const FILE = "L6 Work.md";
const TITLE = "Work";
let server;
let X; // the section's Resource (hex)
let C; // the bridge's control Resource (hex)

/** The section's row as the plugin's driver reads it now (after a sync): JSON-safe facts. */
const row = () =>
  inA(
    async ({ app }, C, X, title) => {
      const bytes = (h) => Uint8Array.from(Buffer.from(h, "hex"));
      const p = app.plugins.plugins["shared-tasks"];
      const d = p.deviceService().sectionDriver();
      await d.sync(bytes(C), bytes(X));
      const v = await d.view(bytes(C), bytes(X), { section: title, online: true });
      return { kind: v.kind, line: v.line?.kind, toggle: v.controls?.toggle, notice: v.controls?.notice?.text, message: v.message, added: v.view?.added, turnOn: v.view?.turnOn, blocked: v.view?.blocked, binding: (await p.deviceService().controlPort(C))?.state()?.bindings?.[Buffer.from(X, "hex").toString("base64url")]?.state };
    },
    C,
    X,
    TITLE,
  );

/** Runs a driver method of the plugin on the section; its result. */
const drive = (method, ...extra) =>
  inA(
    async ({ app }, method, C, X, title, extra) => {
      const bytes = (h) => Uint8Array.from(Buffer.from(h, "hex"));
      const d = app.plugins.plugins["shared-tasks"].deviceService().sectionDriver();
      if (method === "turnOn") {
        const v = await d.view(bytes(C), bytes(X), { section: title, online: true });
        if (v.kind !== "preview") throw new Error(`no preview to turn on: ${v.kind}`);
        if (v.view.turnOn === false) {
          // The bridge's preview says turnOn:false on a macOS outside its checks even in certification
          // test mode, where its turn-on op accepts the verification binding (A§9.4). The plugin offers
          // nothing then, so the request the driver would journal is written for its next sync().
          const b = crypto.getRandomValues(new Uint8Array(16));
          const t = Date.now().toString(16).padStart(12, "0");
          const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
          const rid = `${t.slice(0, 8)}-${t.slice(8)}-7${h.slice(1, 4)}-${(8 + (b[3] & 3)).toString(16)}${h.slice(7, 10)}-${h.slice(10, 22)}`;
          const key = `${C}:${Buffer.from(X, "hex").toString("base64url")}`;
          await app.plugins.plugins["shared-tasks"].runtime.localState.update("reminders-section-requests", (all) => ({
            ...(all ?? {}),
            [key]: { ...(all?.[key] ?? {}), turnOn: { rid, args: { previewId: v.view.previewId, planHash: v.view.planHash }, at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), included: 2, list: v.view.list ?? "" } },
          }));
          await d.sync(bytes(C), bytes(X));
          return { kind: "sent" };
        }
        return d.turnOn(bytes(C), bytes(X), title, v.view);
      }
      return d[method](bytes(C), bytes(X), ...extra);
    },
    method,
    C,
    X,
    TITLE,
    extra,
  );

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
    await inA(({ app }) => app.plugins.plugins["shared-tasks"].reminders.connect());
    const link = await until("the plugin's link", () => inA(() => window.__l6Links.at(-1)));
    // The shell's side of an opened link: on the clipboard, then "Paste connection link…" in the menu.
    execFileSync("pbcopy", { input: link });
    ax("menu", BID, "Paste connection link…");
    const text = await until("the code in the app's window", () => {
      try {
        return ax("text", BID, "code-text", "Your code: ").trim();
      } catch {
        return "";
      }
    });
    const code = /^Your code: (.+?)\. Confirm/.exec(text)?.[1];
    if (code === undefined) throw new Error(`no code in the window: ${text}`);
    await inA(async ({ app }) => {
      const p = app.plugins.plugins["shared-tasks"];
      const a = await p.deviceService().connector().attempt();
      await p.reminders.callback({ event: "request-ready", attempt: a.id, vault: app.vault.getName() });
    });
    const shown = await until("the plugin shows the code to compare", () =>
      inA(async ({ app }) => {
        const r = app.plugins.plugins["shared-tasks"].reminders;
        await r.tick();
        const v = r.view();
        return v.state === "confirm-code" ? v.code : null;
      }),
    );
    if (shown !== code) throw new Error(`the plugin shows ${shown}, the app ${code}`);
    await inA(({ app }) => app.plugins.plugins["shared-tasks"].reminders.confirm(true));
    C = await until("the connection ready", () =>
      inA(async ({ app }) => {
        const r = app.plugins.plugins["shared-tasks"].reminders;
        await r.tick();
        return r.view().state === "ready" ? r.control() : null;
      }),
    );
    await until("Connected. in the app's window", () => {
      try {
        return ax("text", BID, "code-text", "Connected.");
      } catch {
        return "";
      }
    });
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
    // "All tasks": the default filter leaves out unassigned tasks without a due date.
    const started = await drive("toggle", "all");
    if (started?.kind !== "started") throw new Error(`toggle: ${JSON.stringify(started)}`);
    let last;
    const shown = await until("the preview", async () => {
      const r = await row();
      if (r.kind === "failed") throw new Error(r.message);
      last = r;
      return r.kind === "preview" ? r : null;
    }, 180_000).catch((e) => {
      throw new Error(`${e.message}; last: ${JSON.stringify(last)}`);
    });
    return `preview: ${shown.added}`;
  });

  scenario("SMOKE-PREVIEW-TURN-ON", async () => {
    // "unavailable" is the host not having answered the last "Which tasks" yet: ask again.
    const sent = await until("the turn-on sent", async () => {
      const r = await drive("turnOn");
      if (r?.kind === "unavailable") return null;
      if (r?.kind !== "sent") throw new Error(`turnOn: ${JSON.stringify(r)}`);
      return r;
    }, 120_000);
    const on = await until("the section on", async () => {
      const r = await row();
      if (r.kind === "failed") throw new Error(r.message);
      return r.kind === "status" && r.toggle === "on" ? r : null;
    }, 180_000);
    return `row: ${on.line}`;
  });

  scenario("SMOKE-QUESTION-ANSWER", async () => {
    // A person adds 11 reminders to the section's list: more than the import limit, so the bridge asks.
    const lists = person("lists").lists ?? [];
    const list = lists.find((l) => l.title.includes(TITLE)) ?? lists[0];
    if (list === undefined) throw new Error("no verification list for the section");
    for (let i = 1; i <= 11; i++) person("create", list.id, `Human ${i}`);
    const card = await until("the question card in the plugin", () =>
      inA(async ({ app }, C, X, title) => {
        const bytes = (h) => Uint8Array.from(Buffer.from(h, "hex"));
        const p = app.plugins.plugins["shared-tasks"];
        await p.deviceService().sectionDriver().sync(bytes(C), bytes(X));
        const panel = await p.deviceService().sectionQuestions().view(bytes(C), bytes(X), { section: title });
        return panel.card === undefined ? null : { text: panel.card.text, buttons: panel.card.buttons.map((b) => b.label) };
      }, C, X, TITLE),
    240_000);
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
    if (menu().includes("Add them\n")) throw new Error("the card is still in the menu");
    return `card: ${card.text} [${card.buttons}]`;
  });

  scenario("SMOKE-TURN-OFF-ON", async () => {
    if ((await drive("turnOff")) !== true) throw new Error("turnOff was refused");
    let last;
    const off = await until("the row reads Off", async () => {
      const r = (last = await row());
      // On a macOS outside the bridge's checks the line reads "uncertified", so the bridge's binding state is the Off.
      return r.kind === "status" && r.binding === "off" && r.toggle === "off" ? r : null;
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
    if ((await drive("turnOnAgain")) !== true) throw new Error("turnOnAgain was refused");
    await until("the section on again", async () => {
      const r = await row();
      return r.kind === "status" && r.binding !== "off" && r.toggle === "on";
    }, 120_000);
    return `Off row note: ${off.notice ?? ""}`;
  });

  scenario("SMOKE-REMOVE", async () => {
    if ((await drive("remove")) !== true) throw new Error("remove was refused");
    const r = await until("the removal finishing", async () => {
      const v = await row();
      return v.kind === "status" && v.toggle === "locked" && (v.notice ?? "").includes("Finishing removal") ? v : null;
    }, 120_000);
    return `row: ${r.notice}`;
  });
});

// L6 mode of the native harness (MVP 0.6 T§4, E-054c): what the l6-*.e2e.mjs specs share. The specs
// run the plugin candidate against the installed bridge app (scripts/native-bridge-install.sh), with
// the bridge's own outside hands: its Accessibility driver for the menu and windows, and the person
// at Reminders. Each scenario ID leaves one result file {id, status, evidence} in $LFCP_L6_RESULTS,
// the shape openlfcp/bridge's L6 report writer reads (scripts/e2e/l6.mjs, verdict.mjs). Only `pass`
// counts there; an ID that never ran has no file and is missing. Nothing here skips or tolerates.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const BID = "org.openlfcp.bridge";

/** The environment the install script wrote (l6.env); a missing entry is an error, never a skip. */
export function l6Env() {
  const need = (k) => {
    const v = process.env[k];
    if (v === undefined || v === "") throw new Error(`L6 mode: ${k} is not set (scripts/native-bridge-install.sh)`);
    return v;
  };
  return {
    results: need("LFCP_L6_RESULTS"),
    ax: need("LFCP_BRIDGE_AX"),
    cli: need("LFCP_BRIDGE_CLI"),
    person: need("LFCP_BRIDGE_PERSON"),
  };
}

/** The Accessibility driver: `ax("menu", BID)` lists the status item's menu, `ax("menu", BID, title)` presses an item. */
export const ax = (...args) => execFileSync(l6Env().ax, args, { encoding: "utf8", timeout: 90_000 });

/** One command of the person app, through LaunchServices (the bridge's packages/host/test/support/eventkit.ts); its JSON. */
export function person(...args) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lfcp-l6-person-"));
  try {
    const [out, err] = ["out.json", "err.txt"].map((f) => path.join(dir, f));
    for (let attempt = 1; ; attempt++) {
      try {
        execFileSync("open", ["-n", "-W", "-g", "-a", l6Env().person, "--stdout", out, "--stderr", err, "--args", ...args], { timeout: 60_000 });
        break;
      } catch (e) {
        // LaunchServices sometimes loses the app before `open -W` waits on it: the command never ran.
        if (attempt >= 3 || !String(e).includes("Unable to block on applications")) throw e;
      }
    }
    const line = readFileSync(out, "utf8").trim().split("\n").pop() ?? "";
    const r = line === "" ? {} : JSON.parse(line);
    if (r.ok !== true) throw new Error(`person ${args.join(" ")}: ${line || readFileSync(err, "utf8")}`);
    return r;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Polls `fn` (Node side) until it gives a truthy value, which it returns; `what` names it in the error. */
export async function until(what, fn, timeout = 120_000) {
  for (const end = Date.now() + timeout; ; await new Promise((r) => setTimeout(r, 500))) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

/**
 * A mocha test that records its scenario ID: `pass` with the note `body` returns, or `fail` with the
 * error (the test fails too: no known-failing, no retry). The file is written whichever way it ends.
 */
export function scenario(id, body) {
  it(id, async function () {
    this.timeout(600_000); // the bridge's own waits (sync, import) are minutes, not mocha's 2
    const dir = l6Env().results;
    mkdirSync(dir, { recursive: true });
    const write = (status, evidence) => writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify({ id, status, evidence: String(evidence).slice(-800) })}\n`);
    try {
      write("pass", (await body()) ?? "ok");
    } catch (e) {
      write("fail", e instanceof Error ? e.message : e);
      throw e;
    }
  });
}

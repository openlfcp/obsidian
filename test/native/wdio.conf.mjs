// The native harness (LFCP-02-096): the built plugin (the repository root's
// main.js, manifest.json and styles.css) in a real Obsidian, downloaded into
// a cache of its own and run with a throw-away configuration directory and
// a throw-away copy of a test vault. It never uses an installed Obsidian or
// its settings. Run it with `pnpm native` from the repository root; see
// docs/devel/testing/native-harness.md.

import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Where Obsidian builds are downloaded (about 630 MB per version); safe to
 * delete. Not in the temp directory: macOS deletes temp files it has not
 * seen accessed for some days, which left a cached app without its
 * Info.plist and signature, killed at launch (2026-10-10).
 */
export const cacheDir =
  process.env.OPENLFCP_OBSIDIAN_CACHE ??
  path.join(
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Caches")
      : (process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache")),
    "openlfcp-obsidian-cache",
  );

/**
 * The Obsidian versions (app = installer) the specs run on, one after the
 * other. 1.13.4 is the earliest public build at or above the manifest's
 * minAppVersion 1.13.1, which was an Insider-only beta; 1.14.4 is the
 * latest public one. NATIVE_OBSIDIAN=1.14.4 runs only that.
 */
const versions = (process.env.NATIVE_OBSIDIAN ?? "1.13.4,1.14.4")
  .split(",")
  .map((v) => v.trim())
  .filter((v) => v !== "");

/**
 * NATIVE_L6=1 (E-054c, docs/devel/testing/native-harness.md "L6 mode"): only specs/l6-*.e2e.mjs, on the
 * plugin candidate in NATIVE_PLUGIN_DIR (the CI artifact: main.js, manifest.json, styles.css), against
 * the installed bridge app. The other specs never run in this mode, and these never run without it.
 */
const l6 = process.env.NATIVE_L6 === "1";
const candidate = process.env.NATIVE_PLUGIN_DIR;
if (l6 && (candidate === undefined || candidate === "")) throw new Error("NATIVE_L6=1 needs NATIVE_PLUGIN_DIR");

export const config = {
  runner: "local",
  framework: "mocha",
  // NATIVE_PERF=1: the performance measurements (perf/*.perf.mjs, LFCP-03-026) instead of the specs;
  // native.yml runs them only when asked (its "perf" input), never in the gating set.
  // NATIVE_SHOWCASE=1: the launch screenshots (showcase/*.showcase.mjs, LFCP-03-068), likewise never in the set.
  specs: [
    process.env.NATIVE_PERF === "1"
      ? path.join(here, "perf/**/*.perf.mjs")
      : process.env.NATIVE_SHOWCASE === "1"
        ? path.join(here, "showcase/**/*.showcase.mjs")
        : l6
          ? path.join(here, "specs/l6-*.e2e.mjs")
          : path.join(here, "specs/!(l6-)*.e2e.mjs"),
  ],
  // One Obsidian at a time (run.mjs also refuses to start next to another).
  maxInstances: 1,
  capabilities: versions.map((version) => ({
    browserName: "obsidian",
    browserVersion: version,
    "wdio:obsidianOptions": {
      installerVersion: version,
      // The plugin under test, and the ADR 0001 spike plugin (harness only).
      // Obsidian Tasks 8.4.0 (2026-08-25), installed disabled; specs/tasks-plugin enables it.
      plugins: l6 ? [path.resolve(candidate)] : [
        path.resolve(here, "../.."),
        path.join(here, "plugins/cm-spike"),
        // LFCP-02-048 spike, installed disabled; specs/marker-hiding enables it.
        { path: path.join(here, "plugins/marker-spike"), enabled: false },
        // LFCP-02-041..043: the section engine on a fake SDK, installed disabled; specs/section-sync enables it.
        { path: path.join(here, "plugins/section-sync"), enabled: false },
        { id: "obsidian-tasks-plugin", version: "8.4.0", enabled: false },
      ],
      vault: path.join(here, "vaults/basic"),
    },
  })),
  services: ["obsidian"],
  reporters: ["spec"],
  cacheDir,
  // L6: the bridge's own waits (sync, import) are minutes.
  mochaOpts: { ui: "bdd", timeout: l6 ? 600_000 : 120_000 },
  logLevel: "warn",
};

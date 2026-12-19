#!/usr/bin/env node
// The bridge's test host for the L2 tests (test/e2e/bridge-turn-on.test.ts): the real LFCP Bridge
// host on its fake Reminders account (FakeTransport), packed by openlfcp/bridge's own
// scripts/test-host-pack.mjs at the commit in bridge.lock, into vendor/bridge-test-host/
// (gitignored). The host keeps its own SDK pin (the bridge's sdk-ts.lock): it runs as a separate
// process, so this repository's sdk-ts.lock does not have to match it.
//
//   node scripts/bridge-test-host.mjs [--bridge SRC] [--sdk-ts SRC] [--out DIR]
//   node scripts/bridge-test-host.mjs --check [DIR]
//
// SRC is a git repository, a URL or a local clone, that has the commit: openlfcp/bridge on GitHub
// and openlfcp/sdk-ts on GitHub by default. The script fetches the bridge commit of bridge.lock
// into a temporary directory, then the sdk-ts commit of that checkout's sdk-ts.lock, runs the
// bridge's pack there (the SDK packed, pnpm install --frozen-lockfile, tsc -b, the bundle), and
// checks that the pack records the locked commit (its test-host.json). `--check` checks an
// existing pack only. The pack's native module (better-sqlite3) matches the platform and the Node
// version the script ran with: run it with the Node that runs the tests.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const SOURCES = {
  bridge: "https://github.com/openlfcp/bridge.git",
  sdkTs: "https://github.com/openlfcp/sdk-ts.git",
};

/** bridge.lock, checked: openlfcp/bridge at a full commit. */
export function readLock(root = ROOT) {
  const lock = JSON.parse(readFileSync(join(root, "bridge.lock"), "utf8"));
  if (lock.repository !== "openlfcp/bridge" || !/^[0-9a-f]{40}$/.test(lock.commit ?? ""))
    throw new Error(
      `bridge.lock: expected openlfcp/bridge at a full commit, got ${JSON.stringify(lock)}`,
    );
  return lock;
}

/** The default directory of the pack (vendor/bridge-test-host), or $LFCP_BRIDGE_TEST_HOST. */
export function packDir(root = ROOT) {
  const env = process.env.LFCP_BRIDGE_TEST_HOST;
  return env === undefined || env === "" ? join(root, "vendor", "bridge-test-host") : resolve(env);
}

/** Why the pack in `dir` is not the one bridge.lock pins, or null when it is. */
export function packMismatch(dir, lock) {
  const manifest = join(dir, "test-host.json");
  if (!existsSync(join(dir, "bridge-test-host.mjs")) || !existsSync(manifest))
    return `no test host in ${dir} (node scripts/bridge-test-host.mjs)`;
  const m = JSON.parse(readFileSync(manifest, "utf8"));
  if (m.repository !== lock.repository || m.commit !== lock.commit)
    return `the test host in ${dir} is ${m.repository}@${m.commit}, bridge.lock pins ${lock.commit}`;
  const here = `${process.platform}-${process.arch}`;
  if (m.platform !== here) return `the test host in ${dir} is for ${m.platform}, not ${here}`;
  if (m.node?.split(".")[0] !== process.versions.node.split(".")[0])
    return `the test host in ${dir} was packed on Node ${m.node}, this is Node ${process.versions.node}`;
  return null;
}

/** `cmd args` in `cwd`; no path on a pnpm command line (Windows runs it through cmd.exe). */
function run(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
}

/** A new repository in `dir` with only `commit`, fetched from `src`, checked out detached. */
function fetchCommit(src, commit, dir) {
  run("git", ["init", "-q", dir], ROOT);
  run("git", ["fetch", "-q", "--depth", "1", src, commit], dir);
  run("git", ["-c", "advice.detachedHead=false", "switch", "-q", "--detach", commit], dir);
}

function option(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1) return undefined;
  const v = argv[at + 1];
  if (v === undefined || v.startsWith("--")) {
    process.stderr.write(
      "usage: node scripts/bridge-test-host.mjs [--bridge SRC] [--sdk-ts SRC] [--out DIR] | --check [DIR]\n",
    );
    process.exit(2);
  }
  return v;
}

function main(argv) {
  const lock = readLock();
  if (argv.includes("--check")) {
    const at = argv.indexOf("--check");
    const dir = argv[at + 1] === undefined ? packDir() : resolve(argv[at + 1]);
    const why = packMismatch(dir, lock);
    if (why !== null) {
      process.stderr.write(`bridge-test-host: ${why}\n`);
      process.exit(1);
    }
    process.stdout.write(`bridge-test-host: ${dir} is ${lock.repository}@${lock.commit}\n`);
    return;
  }
  const out = resolve(option(argv, "--out") ?? packDir());
  const stage = mkdtempSync(join(tmpdir(), "bridge-test-host-"));
  try {
    const bridge = join(stage, "bridge");
    const sdk = join(stage, "sdk-ts");
    fetchCommit(option(argv, "--bridge") ?? SOURCES.bridge, lock.commit, bridge);
    const sdkLock = JSON.parse(readFileSync(join(bridge, "sdk-ts.lock"), "utf8"));
    fetchCommit(option(argv, "--sdk-ts") ?? SOURCES.sdkTs, sdkLock.commit, sdk);
    run(
      process.execPath,
      [join(bridge, "scripts", "test-host-pack.mjs"), "--sdk-ts", sdk, "--out", out],
      bridge,
    );
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  const why = packMismatch(out, lock);
  if (why !== null) {
    process.stderr.write(`bridge-test-host: ${why}\n`);
    process.exit(1);
  }
  process.stdout.write(`bridge-test-host: ${lock.repository}@${lock.commit} in ${out}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));

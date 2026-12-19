// The bridge's test host (openlfcp/bridge at bridge.lock, packed by scripts/bridge-test-host.mjs) as a
// child process, for the L2 tests that run the plugin against the real host.

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { packDir } from "../../scripts/bridge-test-host.mjs";
import { guardChild } from "./reaper.mjs";

export type Line = {
  readonly type?: string;
  readonly state?: string;
  readonly [k: string]: unknown;
};

export interface Host {
  readonly lines: readonly Line[];
  readonly stderr: () => string;
  send(cmd: Record<string, unknown>): void;
  /** SIGTERM; resolves with the exit. */
  stop(): Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** The test host as a child process (bridge docs/devel/test-host.md): JSON lines on stdout. */
export function startHost(url: string, root: string): Host {
  const state = join(root, "state");
  const env = { ...process.env, HOME: join(root, "home"), TMPDIR: join(root, "tmp") };
  mkdirSync(env.HOME);
  mkdirSync(env.TMPDIR);
  const p: ChildProcess = spawn(
    process.execPath,
    [
      join(packDir(), "bridge-test-host.mjs"),
      "--server",
      url,
      "--state",
      state,
      "--gate",
      "certified",
    ],
    { env, stdio: ["pipe", "pipe", "pipe"] },
  );
  const release = guardChild(p, [root]);
  const lines: Line[] = [];
  let err = "";
  let rest = "";
  p.stdout?.setEncoding("utf8");
  p.stdout?.on("data", (d: string) => {
    rest += d;
    const parts = rest.split("\n");
    rest = parts.pop() ?? "";
    for (const l of parts) if (l !== "") lines.push(JSON.parse(l) as Line);
  });
  p.stderr?.setEncoding("utf8");
  p.stderr?.on("data", (d: string) => {
    err += d;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((ok) =>
    p.once("exit", (code, signal) => ok({ code, signal })),
  );
  return {
    lines,
    stderr: () => err,
    send: (cmd) => p.stdin?.write(`${JSON.stringify({ v: 1, ...cmd })}\n`),
    async stop() {
      if (p.exitCode === null && p.signalCode === null) p.kill("SIGTERM");
      const out = await exited;
      release();
      return out;
    },
  };
}

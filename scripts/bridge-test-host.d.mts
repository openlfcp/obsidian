// Types of scripts/bridge-test-host.mjs for the tests.

export interface BridgeLock {
  readonly repository: string;
  readonly commit: string;
}

/** bridge.lock, checked: openlfcp/bridge at a full commit. */
export function readLock(root?: string): BridgeLock;

/** The default directory of the pack (vendor/bridge-test-host), or $LFCP_BRIDGE_TEST_HOST. */
export function packDir(root?: string): string;

/** Why the pack in `dir` is not the one bridge.lock pins, or null when it is. */
export function packMismatch(dir: string, lock: BridgeLock): string | null;

#!/bin/bash
# The installed bridge for the native harness in L6 mode (MVP 0.6 T§4, E-054c): the Dev-candidate DMG
# of openlfcp/bridge's release chain installed the way a user does, then what the specs need to drive
# it from outside: its status-item menu through Accessibility, a person at Reminders, verification mode.
# The steps and scripts are the bridge's own (scripts/e2e/stand.sh, at the commit the DMG was built from); this one stops
# before any scenario, because the scenarios here are the specs of test/native/specs/l6-*.e2e.mjs.
#
#   scripts/native-bridge-install.sh <bridge checkout, built> <dist dir> <work dir>
#
# <dist dir> holds LFCP-Bridge-*.dmg, artifact-manifest.json and artifact-manifest.pub. It writes
# <work dir>/l6.env (E2E_CLI, E2E_AX, L3_PERSON_APP, ...) for the harness. Hosted macOS runners only.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "native-bridge-install: CI only (installs into /Applications)" >&2; exit 2; }
BRIDGE="$(cd "${1:?usage: native-bridge-install.sh <bridge checkout> <dist dir> <work dir>}" && pwd)"
DIST="$(cd "${2:?dist dir}" && pwd)"
WORK="$(mkdir -p "${3:?work dir}" && cd "$3" && pwd)"
APP="/Applications/LFCP Bridge.app"
DATA="$HOME/Library/Application Support/org.openlfcp.bridge"
LABEL="gui/$(id -u)/org.openlfcp.bridge.agent"
CLI="$APP/Contents/Resources/bin/lfcp-bridge"
fail() { echo "INSTALL FAIL: $*" >&2; exit 1; }
wait_until() { # <seconds> <description> <command...>
  local s="$1" what="$2"; shift 2
  for _ in $(seq 1 $((s * 2))); do "$@" && return 0; sleep 0.5; done
  fail "timed out after ${s}s: $what"
}
[ ! -e "$APP" ] && [ ! -e "$DATA" ] || fail "a fresh runner is needed ($APP or $DATA exists)"
dmg=("$DIST"/LFCP-Bridge-*.dmg)
[ -f "${dmg[0]}" ] && [ -f "$DIST/artifact-manifest.json" ] || fail "no DMG or artifact-manifest.json in $DIST"
PUB="$(cat "$DIST/artifact-manifest.pub")"
check() { "$BRIDGE/scripts/release/artifact-manifest.mjs" check "$1" --manifest "$DIST/artifact-manifest.json" --public-key "$PUB"; }

mnt="$(mktemp -d)"
hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "${dmg[0]}" >/dev/null
trap 'hdiutil detach "$mnt" >/dev/null 2>&1 || true' EXIT
check "$mnt/LFCP Bridge.app" || fail "the DMG's app is not the manifest's build"
ditto "$mnt/LFCP Bridge.app" "$APP"
check "$APP" || fail "the installed app differs from the manifest"

GRANT_ONLY=1 L3_OUT="$WORK/tcc" "$BRIDGE/scripts/l3/tcc-grant.sh" "$APP" || fail "TCC row for the shell"
open "$APP"
wait_until 120 "the first start (support.sock)" test -S "$DATA/support.sock"
pkill -TERM -f "$APP/Contents/MacOS/" || true
wait_until 90 "the first start exited" bash -c "! pgrep -f '$APP/Contents/MacOS/' >/dev/null"
launchctl kickstart -k "$LABEL" || fail "launchctl kickstart $LABEL"
wait_until 120 "the agent's host answers" "$CLI" status
"$CLI" certification-test on || fail "certification-test on"

# The harness's outside hands: the AX driver (S-5 row of the runner) and the person at Reminders.
xcrun swiftc -O -o "$WORK/lfcp-ax" "$BRIDGE/scripts/app/ax/main.swift"
"$BRIDGE/scripts/app/ax-grant.sh" "$WORK/lfcp-ax" || fail "the AX driver is not trusted"
"$BRIDGE/scripts/l3/build-person.sh" "$WORK/person" >/dev/null
L3_OUT="$WORK/tcc" "$BRIDGE/scripts/l3/tcc-grant.sh" "$WORK/person/LFCP L3 Person.app" || fail "Reminders access of the person app"
cat >"$WORK/l6.env" <<EOT
LFCP_BRIDGE_CLI=$CLI
LFCP_BRIDGE_AX=$WORK/lfcp-ax
LFCP_BRIDGE_PERSON=$WORK/person/LFCP L3 Person.app
EOT
echo "bridge installed and in certification-test mode; env in $WORK/l6.env"

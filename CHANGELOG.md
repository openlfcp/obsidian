# Changelog

All notable changes to Shared Tasks (plugin ID `shared-tasks`). The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each entry
is a short summary; the full release notes, with install, upgrade, rollback
and known limits, are the linked files in [docs/releases](docs/releases/).

The Markdown format of your notes and the sync protocol have not changed
since 0.4.0.

## [Unreleased]

## [0.8.0] — Candidate (not released)

Release candidate for the LFCP Bridge app. Notes:
[docs/releases/0.8.0.md](docs/releases/0.8.0.md).

### Added

- **Apple Reminders through the LFCP Bridge app.** Settings → Shared Tasks →
  **Connect Apple Reminders** pairs the bridge app on your Mac with this
  vault; no Terminal. A shared section has **Show in Reminders** in its
  panel: a preview of what will be added, **Turn on**, a status line
  (Up to date, Syncing, Needs your answer, Paused, offline…), **Turn off**
  and **Remove from Reminders…**. Up to 8 sections can be connected.
- **Questions from the bridge** appear as cards in the section panel
  (answer, Decide later), with the answer's states: sent, received,
  applied, failed, stale.
- **Diagnostics include the bridge.** "Export diagnostics" adds a
  "Reminders bridge" part: the bridge's macOS and protocol versions,
  certification and state, minutes since its last heartbeat, and counts of
  its sections by state, of changes waiting, refused or unconfirmed, and of
  requests by state. Only codes and counts from the control resource: no
  Mac name, list name, section title or task text, and not the bridge's
  own log.
- Tasks written in the Tasks plugin's Dataview format sync their fields:
  `[due:: 2026-11-13]`, `[scheduled:: …]`, `[completion:: …]` and
  `[priority:: high]` mean what `📅`, `⏳`, `✅` and `⏫` mean. A task with
  only a Dataview due date used to sync without one. A change from a
  collaborator is written back in the format the line already uses.

### Fixed

- An empty shared section keeps an empty line inside it, so a task typed
  under its heading lands in the section, not below it. This holds for a
  new or inserted section, and for one whose last item was deleted, here or
  by a collaborator.
- A task right below a shared section is flagged in the pane: it is not in
  the section and does not sync. Move it into the section to share it.
- Pickers ("Resource status", insert, invite) list only task collaborations
  and shared sections. A service device's control resource, or one of a
  newer or unknown kind, is no longer shown as a "Task collaboration".

## [0.7.5] — 2026-11-12

Your devices name and disconnect the Apple Reminders bridge, which is
labelled experimental: a tech preview run from the Terminal. Notes:
[docs/releases/0.7.5.md](docs/releases/0.7.5.md).

### Changed

- Your devices: a service device (such as the Apple Reminders bridge) says
  what it is, and its action is "Disconnect…": the same removal, with what
  happens said plainly. The bridge stops syncing; its reminders stay yours.
- Approving a service: the dialog links to the Reminders bridge's runbook
  (how it runs and how to disconnect it).
- The Reminders bridge is called experimental (a tech preview run from the
  Terminal) in the device list, the Disconnect dialog and the approve
  dialog.
- README: "Your devices" describes what ships, and a new section
  introduces the Apple Reminders bridge (experimental).

## [0.7.4] — 2026-11-09

A lost section key comes back, a refused key can be given up, and an
earlier identity's data can be deleted (OpenLFCP SDK 0.5.2). Notes:
[docs/releases/0.7.4.md](docs/releases/0.7.4.md).

### Added

- A device that lacks a section's key asks your other devices for it, and
  your first device (or another with Full access) sends it again at its
  next upkeep. "Your devices…" shows the request, and **Send keys again**
  sends a device every key again (also for a device with Read access).
- **Delete earlier identity data…** in the settings removes the keys and
  local data an earlier "Create a new identity" left on this device. Only on
  confirmation, never automatic.
- **Stop trying** for a section's new key that its server refuses every
  time, and **Try again** under "Given up".

### Fixed

- Approving a device no longer fails when this device's open section stored
  the approval's record first (SDK 0.5.2). Removing a device, adding
  devices to sections and changing a section's key no longer fail that way
  either.
- The headless bridge (`lfcp-node pair`) starts on Windows (SDK 0.5.2).

## [0.7.3] — 2026-11-09

Safer and more reliable key changes after removing a device (OpenLFCP SDK
0.5.1). Notes: [docs/releases/0.7.3.md](docs/releases/0.7.3.md).

### Fixed

- A retried key change no longer hands a section's new key to a device
  removed in your device list, or to a device added through it, while the
  section's server has not recorded the removal yet. While the device list
  has two conflicting versions, no key is handed on for it.
- A key handed on to other people survives Obsidian closing or a dropped
  connection after the key was changed. The next upkeep finishes it without
  another key change, and "Your devices…" lists it until then.
- A section whose server no longer hosts it, or no longer lets this device
  read it, is reported without stopping the other sections' keys. A refusal
  never marks a key change finished.

## [0.7.2] — 2026-11-08

Locked-device explanations and recovery through pairing.
Notes: [docs/releases/0.7.2.md](docs/releases/0.7.2.md).

### Fixed

- When Shared Tasks can't open its local data on a device (its secrets or
  database gone, records that disagree), the pane, the section card, the
  section list, the badge in the note and the status bar say so and why,
  instead of loading forever. They name the way back to your sections in
  two steps, since such a device can't be paired as it is: "Create a new
  identity" in the settings, then "Pair this device with a link…" with a
  link from "Add my other device…" on your first device or another with
  Full access. A new identity on its own is said to be a separate person,
  without your earlier sections. The pane offers "Open settings"; nothing
  is reset by itself. After a new identity, Shared Tasks runs again
  without a restart and says the next step. A guide:
  [a synced vault on another device](docs/guides/devices.md#2-add-a-device).
- "Add my other device…", "Your devices…" and "Pair this device with a
  link…" on such a device say why and what to do, instead of "Try again
  in a moment"; with another window holding the vault's data, they say to
  close it.
- "Open details" opens the section's card while it is still loading, or
  while Shared Tasks can't run, with what is known: whether changes wait
  to sync and your access are said to be unknown, not checked. An open
  card follows when Shared Tasks turns out unable to run, or runs again,
  and gains its buttons (Invite, Resource status) once its section loads.
- The diagnostics report gives the reason of a locked runtime
  (`Runtime: locked (marker-missing)`), logs `runtime-locked` instead of
  `runtime-ready` for it, and names an iPhone or iPad `mobile-ios`.

## [0.7.1] — 2026-11-08

Fixes for linked devices from the final review of the specification.
Notes: [docs/releases/0.7.1.md](docs/releases/0.7.1.md).

### Fixed

- Pairing a device no longer adds a record to every shared section. A
  section keeps a limited number of such records, and enough pairings could
  use them all up: a device removed later could then not be revoked in that
  section. Removing a device still revokes it in every section it was added
  to; a section where it could never act needs no record and is not named.
- Removing a device keeps a name conflict: when two of your devices renamed
  it at the same time, both names stay for you to choose from, instead of
  one being kept by the removal. This holds when "Finish now" completes a
  removal too.
- "Add my other device…" on a device list whose server no longer supports
  devices says so, makes no link and sends that server nothing; before, it
  tried to add the link there anyway.

## [0.7.0] — 2026-11-08

Linked devices: one person, several devices. Add a device with a link and
a fingerprint check, see your devices, remove one.
Notes: [docs/releases/0.7.0.md](docs/releases/0.7.0.md).

### Added

- People, not installations: where someone uses several linked devices,
  the access list shows them once, their devices inside, and their edits,
  local name and assignments count for the person, with the device as
  detail. A local name you give is now the person's, on all their devices.
- Your devices: "Add my other device…" makes a link to open on another
  device; you approve it there after comparing a fingerprint on both
  screens, with an access level (Full, Edit, Read, or Service for a
  bridge). "Pair this device with a link…" on a new vault makes it one of
  your devices, and your shared sections open there. "Your devices…" lists
  them and removes one, warning first which devices stop with it. A phone
  still only reads shared sections.
- Any of your devices with Full access shares a section, accepts an
  invitation and creates sections for you: they are yours on all your
  devices, and sections you create later reach your other devices too.
- Device steps are paced to stay within the sync server's limit on
  connections from one network; the device dialogs ask less often the
  longer they wait (Check now asks at once).
- A guide to your devices: [docs/guides/devices.md](docs/guides/devices.md).

## [0.6.1] — 2026-11-07

Ready for linked devices, which a later version adds.
Notes: [docs/releases/0.6.1.md](docs/releases/0.6.1.md).

### Added

- Ready for linked devices (one person, several devices), which a later
  version adds: a shared section where someone added or removed a device
  stops syncing with "This section now uses a person's linked devices…
  Update the plugin", kept across restarts, instead of a generic error or
  endless loading. Its copy stays readable; edits made here wait on this
  device.
- Join tells a device pairing link (`lfcp://pair/…`) from an invitation:
  "This is a link to add a device, not an invitation…", and uses nothing.

## [0.6.0] — 2026-10-31

The Shared Tasks pane is redrawn: icons at the top, one card for the place
the cursor is on, one button for the next step.
Notes: [docs/releases/0.6.0.md](docs/releases/0.6.0.md).

### Changed

- The pane has a row of icons at the top (Share section, Insert into a
  note, Join with a link, More actions) under its title, Shared Tasks.
- One card for the place the cursor is on: the section's name, its status
  in a word, one line, and one highlighted button for the next step, with
  Open details beside it; no highlighted button when there is nothing to do.
- Times, the server and caveats moved to the section's details; rare and
  destructive actions moved to the More actions menu.
- A problem the card states is not listed again; other problems are listed
  with their place and their own button. The section list has one line per
  section.
- A few messages are worded in sentence case.

### Fixed

- The repair dialog showed a raw marker line instead of the task's text,
  and the pane could show Repair twice
  ([#87](https://github.com/openlfcp/obsidian/issues/87)).
- Timers of shared sections kept running briefly after the plugin was
  turned off ([#81](https://github.com/openlfcp/obsidian/issues/81)).

## [0.5.2] — 2026-10-30

The plugin passes the community directory's lint review.
Notes: [docs/releases/0.5.2.md](docs/releases/0.5.2.md).

### Changed

- The command "Open Shared Tasks pane" has a new ID, `open-pane`
  (it was `open-shared-tasks-pane`), as the Obsidian community review asks.
  A custom hotkey you set on the old command is lost: set it again under
  Settings, Hotkeys.
- The developer pane prototype and its `developerPanePrototype` setting are
  gone. It never shipped in a release build; an old `data.json` that still
  has the key is read as before and the key is ignored.
- Fixes for the warnings of the Obsidian community review: elements are
  made with Obsidian's own helpers, timers come from the window, and the
  damaged-marker line is marked with a solid warning underline instead of
  a wavy one.

## [0.5.1] — 2026-10-25

Sharing a section is harder to get wrong.
Notes: [docs/releases/0.5.1.md](docs/releases/0.5.1.md).

### Changed

- The palette command "Invite to this section…" (new ID `invite-to-section`)
  invites to the shared section at the cursor, as the pane does. With the
  cursor outside every shared section it says so and opens no picker.
- The commands of the older one-task-at-a-time collaborations are named
  "Legacy: …". Except "Legacy: Join task collaboration", they appear in the
  palette only in a vault that already holds such a collaboration (checked
  when the plugin starts and after a join; a vault that joins its first one
  gets them at once). "Legacy: Invite to task collaboration" (the old
  `invite-collaborator` ID, so hotkeys keep working) lists only those
  collaborations, never shared sections.
- A join from the pane or a palette join accepts shared sections only: a
  link to an older task collaboration is refused before it is used, says
  what it is, and still works with "Legacy: Join task collaboration".
- Dead ends say why and what next: "already joined" for an older task
  collaboration, an empty section list on a device with only an older
  collaboration, "Insert shared section…" with nothing to insert yet.
- A section start or end marker changed by a typo shows one problem with
  "Restore", says edits are not sent until it is fixed, and the section
  reads "Damaged in this note"; the pane's main action is the fix.
- With sharing metadata hidden, typing into a marker line in Live Preview
  is refused with a notice; a damaged marker is hidden with a warning mark.

### Fixed

- A one-character change to a section's start marker showed every marker,
  ignored "Show sharing metadata" and silently stopped sending edits (#89).

## [0.5.0] — 2026-10-19

Collaboration you can do without learning the commands.
Notes: [docs/releases/0.5.0.md](docs/releases/0.5.0.md). Pre-releases
(BRAT only): [0.5.0-beta.1](docs/releases/0.5.0-beta.1.md) and
[0.5.0-beta.2](docs/releases/0.5.0-beta.2.md) (fixes #79, #80 and #82, listed
below).

### Added

- The Shared Tasks pane (ribbon icon, command, section card, editor context
  menu): it follows your note and offers the next step, such as "Share
  section…", "Invite collaborator…" or "Insert into a note…", and lists the
  shared sections of this device.
- Share, then invite in one place, with a preview of what a share publishes
  and a one-time invitation of your choice of Read or Read + write.
- "Join with a link…" with visible steps, then insert into a note you choose,
  with a preview. A join that was cut short is checked again, never started
  twice.
- A problem hub that opens the matching conflict dialog or "Repair shared
  sections in this note".
- A share cut short by a restart resumes by itself; an unfinished insert or
  join is listed in the pane, where you continue it or check the result.
- The pane and its dialogs work from the keyboard (commands have no default
  hotkeys).
- Short tips when an action is offered ("Hide tip", "Show tips again"); no
  tour on install or update.

### Changed

- Pasted lines in a section that already syncs are held for your choice
  instead of being replaced by the shared version (closes the 0.4.2 known
  limit, [#41](https://github.com/openlfcp/obsidian/issues/41)).
- A line dropped by Obsidian's merge is reported as missing and can be put
  back with "Repair shared sections in this note".
- Neutral wording on section surfaces; shared sections no longer appear in
  the 0.1 task pickers.
- The pane redraws at once after a cursor move.

### Fixed

- A second Share no longer stays "hosting pending", and the section's
  server record is no longer created twice.
- The first click on "Join with a link…" after a restart and on "Remove
  access…" counts.
- The insert preview no longer says "Not inserted in any note yet" for the
  note the section came from.
- Records of deleted notes are forgotten; your own text is never removed.
- A deletion made while a section is suspended is kept and sent after it
  resumes ([#57](https://github.com/openlfcp/obsidian/issues/57)).
- The stopped-syncing notice names the section and no longer prints the
  server address.
- One "Review conflicts" button beside a single conflict.
- A pending status timer no longer runs after the plugin is unloaded.
- "Choose another note…" in the insert dialog and Apply in the repair and
  recovery dialogs no longer overlap the text.
- "Link copied" is a short confirmation and no longer lingers in the pane.

## [0.4.2] — Task edits in copied sections

Fixes a Task edit in a copy of a shared section that could be lost without a
warning. [Notes](docs/releases/0.4.2.md).

## [0.4.1] — Edits after a restart

Fixes edits to a shared section that could be lost after a restart.
[Notes](docs/releases/0.4.1.md).

## [0.4.0] — Shared sections

Share a heading with everything under it: preview, status marks, conflicts,
removing access, detach, copy and repair. Local encryption of the decrypted
shared state at rest. Developed in twenty betas; one entry here.
[Notes](docs/releases/0.4.0.md), [0.4 compatibility](docs/releases/0.4-compatibility.md).

## [0.3.4] — Security fix

A change from a collaborator with write access could make a collaboration
unusable on your device. [Notes](docs/releases/0.3.4.md).

## [0.3.3] — Security fix

A change from a collaborator with write access could make a collaboration
fail to open. [Notes](docs/releases/0.3.3.md).

## [0.3.2] — Safer with newer collaborations

Safer with newer collaborations and a server that lost data; requires
Obsidian 1.13.4. [Notes](docs/releases/0.3.2.md).

## [0.3.1] — Smaller plugin

`main.js` is 1.9 MB instead of 5.6 MB and builds from a clean clone.
[Notes](docs/releases/0.3.1.md).

## [0.3.0] — Many tasks at once

"Share selected tasks" and "Insert all tasks from collaboration".
[Notes](docs/releases/0.3.0.md).

## [0.2.1] — Refused collaborations say so

A collaboration the server refuses for good now shows one notice and its
reason. [Notes](docs/releases/0.2.1.md).

## [0.2.0] — Shared Tasks

The plugin is renamed Shared Tasks (ID `shared-tasks`) and offers the
project's default server. [Notes](docs/releases/0.2.0.md).

## [0.1.0]

First beta, published as "OpenLFCP" (ID `openlfcp`). Upgrading:
[0.2.0 notes](docs/releases/0.2.0.md).

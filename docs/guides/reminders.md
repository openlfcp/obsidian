# Apple Reminders

Shared Tasks can show a shared section in Apple Reminders, so its tasks
appear on your iPhone, with alarms. A Mac runs a small menu bar app, **LFCP
Bridge**, that does the syncing. You install it and give it access; you do
not use the Terminal.

Needs: a Mac on macOS 15 or later, Shared Tasks 0.8.0 or later, and a shared
section. Obsidian does not have to be open on the Mac for the sync to run.

## Connect

1. Settings → Shared Tasks → **Apple Reminders** → **Connect Apple
   Reminders**.
2. If LFCP Bridge is not installed, choose **Download for Mac**, open the
   download and drag the app to Applications. Then open it; it brings you
   back to Obsidian.
3. macOS asks once for access to Reminders. Allow it.
4. Check that the code in Obsidian matches the one in the app, and choose
   **Yes, it matches**.

If Obsidian does not open, use **Other ways → Paste connection link…** in the
app. **Disconnect…** in the same place (or "Your devices…") ends the
connection; reminders already made stay in Apple Reminders.

## Show a section in Reminders

In the section's panel, turn on **Show in Reminders**. A preview says how
many tasks will be added to the list "LFCP · <section>" and which are not
(for example, assigned to others). Choose **Which tasks**, then **Turn on**.

One bridge connects up to 8 sections. A ninth says so; **Remove from
Reminders…** on another section frees a place.

The status line says what is going on:

| You see | It means |
| --- | --- |
| Up to date · checked 3 min ago | Nothing is waiting |
| Syncing… | Changes are being exchanged |
| Needs your answer | A card asks a question; answer it, or **Decide later** |
| N changes couldn't be saved | Some changes were refused; **Details** |
| Needs attention | This section is stopped; the others keep syncing. **Export diagnostics** |
| *Mac* is offline since 14:05 | Changes sync when the Mac wakes |
| Stopped — open LFCP Bridge | The app needs you (for example, access was withdrawn) |
| Update LFCP Bridge / Update Shared Tasks | The two versions do not match |

**Turn off** pauses a section: its reminders stay but no longer update.
**Remove from Reminders…** ends the sync for that section for good; the
reminders it made stay in Apple Reminders as yours.

## Questions

When the bridge cannot decide alone (for example, a reminder was edited in
both places), a card in the section panel asks you. After you answer, it
shows: *Sent — waiting for your Mac*, *Received*, *Done*, or that it
failed or went stale (then a new question replaces it). The phone shows only
the status.

## Diagnostics

**Export diagnostics** (Command palette → "Export diagnostics…")
makes a text report to copy or save; nothing is sent anywhere. With a
bridge connected it has a "Reminders bridge" part with only codes and
counts read from the connection: the macOS and protocol versions,
certification and state, minutes since the last heartbeat, sections by
state, changes waiting, refused or unconfirmed, and requests by state.

It never has the Mac's name, a list name, a section title, a task, a note
or the bridge's log. The app has its own **Export diagnostics…** for the
Mac side; send both to support if asked.

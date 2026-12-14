# Who edits each app in a shared Space, and changes sent for approval

**Status: Accepted** 2026-12-14, built as below (issue #302). Amends ADR-0029 (Shared Spaces) §6–7 and
uses ADR-0012 (Draft Mode).

In a shared Space every member who can edit gets a Space Writer grant on every drive in the Space's
Drive Registry. A household that shares apps on its home page (a chores list, a recipe site, a holiday
page) wants more than that: some people should edit an app, some should propose changes that someone
else publishes, and some should only open it. Issue #302: "sharing apps on home, allow setting
permissions: who can edit, who needs a draft and needs approving to publish".

## Decision

1. **Levels.** Each app (a drive in the Space) has a level for the people who can edit the Space:
   `edit` (changes go live), `approve` (changes are a Draft sent for approval) or `view`. One level
   for everyone, and one per person where it differs. Owners always edit; people who can only view
   the Space only view its apps (they can still ask for one drive, ADR-0029 §7). Nothing set means
   `edit`, as before. Only an owner of the Space changes it. Record:
   `/.space/apps/<driveKey>.json` in the Space Library. Rules: `shared/space-apps.mjs`.
2. **Enforced by who writes the drive.** `writersToGrant` and `writersToRevoke`
   (`shared/space-library.mjs`) take an `appLevel` lookup: an editor's grant on a drive waits while
   their level there is below `edit`, and a granted key is taken off when it drops. An editor's Device
   no longer asks for a key on such a drive. A drive's own writers (its maker) are not grants and stay.
   A setting that only the UI checked would be a suggestion; this one holds against a modified client.
3. **Edits need approval.** Draft Mode already stages into the person's own Vault whether or not
   they write the drive. For an `approve` app, the editor opens the drive editable, always in Draft
   Mode, and its Publish becomes **Send for approval** (also the explorer's and the location bar's
   Draft menu; `draftStatus` says `approval`). `nomad.fs.publishDraft` sends it only for Nomad's own
   pages: a site can't post a proposal for the user. Sending writes the Draft's files into the Space
   Library (`/.space/proposal-files/<id><path>`, inline like a Draft, at most 200 files and 20 MB)
   and a proposal record (`/.space/proposals/<id>.json`), then clears the Draft.
4. **Approving.** A proposal shows in the home page's Needs you and on My Library → Sharing for
   everyone who edits that app, with each file's new text and the text it replaces. **Publish**
   (on a Device that writes the drive) appends the files to the drive like a Draft's Publish and
   marks the proposal approved; **Decline** marks it declined. The sender sees theirs under Changes
   you sent: **Withdraw** an open one, or **Reopen as Draft** a declined one. Answered proposals are
   cleared after 30 days.
5. **Where it's set.** My Library → Sharing → Who edits each app (owners), and a summary in site
   info's Editors tab with a link there.

## Consequences

- A member's own Device enforces nothing; the Devices that write each drive do, on their next Library
  sync. Until one is online a level change waits, as grants always have.
- The phone doesn't show levels or proposals yet, and a phone's Draft can't be sent for approval.
- Proposal files ride in the Space Library, so every member's Devices replicate them until answered.

// The AI's Notes, Highlights, Reader, Mods, Jobs and memory capabilities (search-execute.mjs CAPABILITIES,
// ADR-0019, ADR-0023, ADR-0030): the
// Vault and Drive reads and writes behind them. ai.ts executeTool calls runVaultTool on a personal turn only
// (the user's own AI); each capability first asks its permission (vault-tools.mjs VAULT_TOOL_PERMS).
//
// Notes belong to the user, or to a Space (ADR-0029). Reader follows belong to a Space. The Space is
// the calling tab's, or, for a turn another Device asked for over the AI Bridge, the one that Device
// sent. The AI sees the user's Notes and that Space's; a Note it creates is the user's.

import * as apps from '../../../../shared/vault-apps.mjs';
import * as vaultApps from './vault-apps';
import * as liveNotes from '../../notes/live-notes';
import { highlightForAi, assertCanHighlight } from '../../ui/highlights';
import * as mods from '../../ui/mods';
import * as homeLayout from '../../ui/home-layout';
import * as jobs from '../../ai/jobs';
import * as chatStore from '../../ai/chat-store';
import * as memory from '../../ai/memory';
import * as aiPackages from '../../ai/packages';
import * as secretStore from '../../ai/secret-store';
import { packageMayUse } from '../../ai/secrets.mjs';
import { cleanFileName, cleanPackageName, packageView, specifierFor } from '../../../../shared/ai-packages.mjs';
import * as calendar from './calendar';
import * as householdContacts from './household-contacts';
import * as assetsBg from './assets';
import {
  ASSETS_DELETE,
  assetForModel,
  deletePromptOpts,
  deleteResult,
  deleteTargets,
  editRequest,
  editResult,
  findAsset,
  listForModel,
  MAX_READ_BYTES,
  tooBig,
} from '../../ai/asset-tools';
import { driveTitle, readJobSource, resolveJobWrites } from './job-source';
import * as vault from '../../hyper/vault';
import { readOffset, textPart, partFields, isPartial } from '../../ai/text-part.mjs';
import { saveWhole, scratchKey } from '../../ai/scratch.mjs';
import { addedWrites, describeSchedule, describeWrites, keepPageActions } from '../../../../shared/jobs.mjs';
import { noteLink, jobLink, MEMORY_LINK, READER_LINK, CALENDAR_LINK, CONTACTS_LINK, HOME_LINK } from '../../../../shared/item-links.mjs';
import fsAPI from './fs';
import * as homeLive from './home-live';
import { liveArgs } from '../../../../shared/home-live.mjs';
import * as webFeeds from './web-feeds';
import {
  VAULT_TOOL_PERMS,
  LIVE_SOURCE_PERMS,
  findNotes,
  findNote,
  noteForModel,
  loadFeedPosts,
  findPosts,
  splitPostUrl,
  POST_BODY_FILES,
  htmlToText,
  findMods,
  modForModel,
  findJobs,
  jobForModel,
} from '../../ai/vault-tools.mjs';

// A live source's result for the model: its shape and a few items, not a whole file.
function previewOf(data: any) {
  const out: any = { ...data };
  if (Array.isArray(out.items) && out.items.length > 5) {
    out.items = out.items.slice(0, 5);
    out.moreItems = data.items.length - 5;
  }
  if (typeof out.text === 'string' && out.text.length > 1500) out.text = out.text.slice(0, 1500) + '…';
  if (out.data && JSON.stringify(out.data).length > 3000) out.data = '(a large value; its lists are in items)';
  if (out.last?.text?.length > 600) out.last = { ...out.last, text: out.last.text.slice(0, 600) + '…' };
  return out;
}

// A feed that doesn't answer in this time is listed with an error, so one offline peer can't stall
// the turn.
const FEED_TIMEOUT_MS = 8000;

type LoadedFeed = { url: string; title: string; posts: any[]; error?: string };

// saveAsset has its permission here too, but ai.ts runs it: its prompt names the Space (ADR-0044).
export function isVaultTool(name) {
  return name !== 'saveAsset' && Object.prototype.hasOwnProperty.call(VAULT_TOOL_PERMS, name);
}

// opts: ctx ({ sender }), space (a Space key from another Device's turn, else null: the sender's
// Space), permit (permission, sender) -> Promise<boolean>, scratch (the chat's scratch store, where a
// long Note's or post's whole text is saved; scratch.mjs).
// `origin` is the chat the turn is in (shared/ai-origin.mjs): a Note it writes keeps it (ADR-0047).
// `checkSend(url)` is the turn's egress check (egress.mjs): following a feed makes this Device, and
// the user's others, fetch it, so after a private read a host the user didn't name asks first.
export async function runVaultTool(
  name,
  args,
  {
    ctx,
    space = null,
    permit,
    scratch = null,
    origin = null,
    checkSend = null,
  }: {
    ctx: any;
    space?: string | null;
    permit: any;
    scratch?: any;
    origin?: any;
    checkSend?: ((url: string) => Promise<void> | void) | null;
  }
) {
  const permission = VAULT_TOOL_PERMS[name];
  if (name === 'highlightText') assertCanHighlight(ctx.sender, args);
  const readerSpace = async () => (apps.isSpaceKey(space) ? space : vaultApps.spaceKey(ctx));
  // Changing or removing Assets: the prompt names the Space, and a removal its files.
  if (name === 'updateAsset' || name === 'deleteAsset') {
    return runAssetChange(name, args, { ctx, space: await readerSpace().catch(() => null), permit, origin });
  }
  // The home page's Space: the one the call names (`space`, a name or key: the sidebar or another
  // program over the loopback MCP may work on any of the user's Spaces), else the turn's.
  const homeSpace = async () =>
    typeof args?.space === 'string' && args.space.trim()
      ? vaultApps.spaceNamed(args.space)
      : readerSpace().catch(() => null);
  // A shared Space's home page is everyone's in it (ADR-0048 amendment): the prompt to change it
  // names the Space and says so.
  let permOpts = undefined;
  if (permission === 'dashboardWrite') {
    const where = await homeSpace();
    const who = await homeLayout.about(where).catch(() => null);
    if (who?.shared) permOpts = { shared: true, space: vaultApps.spaceNameOf(where) };
  }
  if (!(await permit(permission, ctx.sender, permOpts)))
    throw new Error(`The user didn't allow ${permission}`);
  const json = (v) => JSON.stringify(v, null, 2);
  const notes = async () => vaultApps.allNotes(await readerSpace().catch(() => null));

  switch (name) {
    case 'listNotes':
      return json(findNotes(await notes(), args));

    case 'readNote': {
      const note = findNote(await notes(), args);
      if (!note) throw new Error('No note with that id or title. Use listNotes to find it.');
      // Kept so a writeNote from this version goes into the open Note as edits (ADR-0041).
      liveNotes.rememberRead(note);
      return json(
        noteForModel(note, {
          offset: readOffset(args),
          save: (key, text) => saveWhole(scratch, key, text, 'readNote'),
        })
      );
    }

    case 'writeNote': {
      const { id, body, baseUpdatedAt, topics } = args;
      if (typeof body !== 'string') throw new Error('writeNote needs the whole note as `body`');
      if (id) {
        if (!baseUpdatedAt) {
          throw new Error(
            'To edit a note, read it first (readNote) and pass its updatedAt as baseUpdatedAt'
          );
        }
        if (!findNote(await notes(), { id })) throw new Error('No note with that id');
      }
      const turnSpace = await readerSpace().catch(() => null);
      // The Note is open in Notes (here or on another of the user's Devices): type the change into
      // it as a collaborator, with the AI's own cursor, so it merges with what the user is typing
      // (ADR-0041). It falls back to a plain save when the change touches text the user changed
      // since the AI read it, which keeps the AI's version as a conflict copy.
      let note = null;
      if (id && liveNotes.isOpen(id)) {
        const current = findNote(await notes(), { id });
        const base = liveNotes.readVersion(id, baseUpdatedAt) ?? (current && current.updatedAt === baseUpdatedAt ? current.body : null);
        if (base != null) {
          const res = await liveNotes.aiWrite(id, base, body);
          if (res && res.note) note = res.note;
        }
      }
      note =
        note ||
        (await vaultApps.saveNote(ctx, {
          id: id || undefined,
          body,
          baseUpdatedAt,
          inSpace: true, // a new Note is kept in the turn's Space, as in the Notes app
          space: turnSpace,
        }));
      liveNotes.rememberRead(note); // the base of the AI's next edit
      // The Note links back to this chat (ADR-0047). A new Note, or the conflict copy that holds
      // the AI's text, is one the chat made.
      if (origin) {
        note = await vaultApps
          .setNoteOrigin(ctx, { id: note.id, origin, made: !id || note.id !== id, space: turnSpace })
          .catch(() => note);
      }
      // Topics the user's AI sets count as the user's (ADR-0035): the background sort leaves them.
      if (Array.isArray(topics)) {
        note = await vaultApps.setNoteTopics(ctx, { id: note.id, topics: topics.filter((t) => typeof t === 'string'), space: turnSpace });
      }
      return json({
        id: note.id,
        title: apps.noteTitle(note.body),
        url: noteLink(note.id),
        updatedAt: note.updatedAt,
        topics: note.topics || [],
        // It changed on another Device since it was read: this text is a new Note beside it.
        conflictCopy: !!id && note.id !== id,
      });
    }

    // Marks text on the page in the user's tab (ctx.sender), with a Note if the AI wrote one.
    case 'highlightText':
      return json(await highlightForAi(ctx.sender, args));

    case 'listReaderPosts': {
      const { follows, read: hyperRead, webRead } = await vaultApps.readerOf(await readerSpace());
      const read = [...hyperRead, ...apps.webReadUrls(webRead)];
      const only = args.feed ? apps.feedUrl(args.feed) : null;
      if (args.feed && !follows.includes(only))
        throw new Error("The user doesn't follow that feed in Reader");
      const roots = only ? [only] : follows;
      const feeds = await Promise.all(roots.map((root) => loadFeed(ctx, root)));
      return json({
        feeds: feeds.map((f) => ({
          url: f.url,
          title: f.title,
          ...(f.error ? { error: f.error } : {}),
        })),
        posts: findPosts(feeds, read, args),
      });
    }

    case 'readReaderPost': {
      const post = splitPostUrl(args.url);
      if (!post) throw new Error('Pass a post URL from listReaderPosts');
      const { follows, read } = await vaultApps.readerOf(await readerSpace());
      if (!follows.includes(post.root))
        throw new Error("That post isn't from a feed the user follows in Reader");
      return json(await readPost(ctx, post, read, readOffset(args), scratch));
    }

    case 'followFeed': {
      const root = apps.feedUrl(args.url);
      if (!root) throw new Error("Pass the feed's hyper:// URL, or an RSS or Atom feed's URL");
      await checkSend?.(root);
      await vaultApps.followIn(await readerSpace(), root);
      return `Following ${root} in Reader (${READER_LINK})`;
    }

    case 'unfollowFeed': {
      const root = apps.feedUrl(args.url);
      if (!root) throw new Error("Pass the feed's hyper:// URL, or an RSS or Atom feed's URL");
      await vaultApps.unfollowIn(await readerSpace(), root);
      return `Stopped following ${root} in Reader`;
    }

    case 'markPostsRead': {
      const urls = Array.isArray(args.urls) ? args.urls.filter((u) => typeof u === 'string') : [];
      if (!urls.length) throw new Error('Pass the post URLs as `urls`');
      const space = await readerSpace();
      // An RSS or Atom item's mark is kept under the feed that lists it, so load those feeds.
      const loaded = {};
      if (urls.some((u) => !apps.driveRoot(u))) {
        const { follows } = await vaultApps.readerOf(space);
        for (const f of follows.filter(apps.isWebFeed)) {
          try {
            loaded[f] = (await webFeeds.loadWebFeed(f, { session: ctx?.sender?.session })).posts.map((p) => p.url);
          } catch {}
        }
      }
      await vaultApps.saveReadIn(space, urls, loaded);
      return `Marked ${urls.length} post${urls.length === 1 ? '' : 's'} read`;
    }

    // The calendar from `from` for `days` days, as lines the model reads (shared/calendar.mjs agendaText).
    // Feeds due a fetch are fetched first, so "tomorrow" includes the school's latest.
    case 'listCalendarEvents': {
      const space = await readerSpace().catch(() => null);
      await calendar.refreshDue(space).catch(() => {});
      const { text, from, to } = await calendar.agendaText(space, { from: args.from, days: args.days });
      return `Calendar from ${from} to ${to} (the day after the last):\n${text}\n\nLink: ${CALENDAR_LINK}`;
    }

    // The current Space's household contacts, as lines (shared/household-contacts.mjs contactsText).
    case 'listContacts': {
      const space = await readerSpace().catch(() => null);
      const text = await householdContacts.contactsText(space, typeof args.query === 'string' ? args.query.trim() : '');
      return `${text}\n\nLink: ${CONTACTS_LINK}`;
    }

    // The current Space's Assets (ADR-0044 amendment): listed, then read by id or name.
    case 'listAssets': {
      const { assets, folders } = await assetsBg.listForAi(await readerSpace().catch(() => null));
      return json(listForModel(assets, args, folders));
    }

    case 'readAsset': {
      const space = await readerSpace().catch(() => null);
      const { assets } = await assetsBg.listForAi(space);
      const rec = findAsset(assets, args);
      const got = await assetsBg.bytesForAi(space, rec.id, MAX_READ_BYTES);
      if (!got) throw new Error(`${rec.name} hasn't reached this computer yet. Try again in a moment, or ask the user to open it in Assets.`);
      if (!got.bytes) throw tooBig(rec, got.size);
      return json(assetForModel(rec, got.bytes, args, readOffset(args)));
    }

    // The home page (ADR-0048). One per Space, so a Space with none (a window between Spaces) has
    // one too. A shared Space's is everyone's in it, and only its owners and editors change it.
    case 'getDashboard': {
      const where = await homeSpace();
      const spaces = await vaultApps.knownSpaces().catch(() => []);
      return json({
        ...(await homeLayout.forModel(where, vaultApps.spaceNameOf(where) || '')),
        // Every Space has its own home page: pass `space` to read or change another one.
        spaces: spaces.map((s) => ({ name: s.name, ...(s.key === where ? { this: true } : {}) })),
        url: HOME_LINK,
      });
    }

    // A new card (no id; `openui` required) or changes to one. Fields left out keep their values.
    case 'pinDashboardCard': {
      const { id, title, openui, wide } = args;
      if (!id && typeof openui !== 'string') throw new Error('A new card needs `openui`: an openui-lang program');
      const where = await homeSpace();
      const card = await homeLayout.pinCard(where, { id, title, source: openui, wide }, origin);
      return json({
        id: card.id,
        title: card.title,
        ...(card.wide ? { wide: true } : {}),
        pinned: !id,
        space: vaultApps.spaceNameOf(where) || undefined,
        // A Job's card (ADR-0048 amendment) is drawn again on the Job's next run.
        ...(card.job && openui !== undefined
          ? { note: `The Job “${card.job.title}” draws this card again on its next run. To keep a change, change the Job with saveJob.` }
          : {}),
        url: HOME_LINK,
      });
    }

    // What a live card's Query would show now (shared/home-live.mjs), for the model to write the
    // card around. A private drive is the user's; a card may show it, but its files don't go to
    // the model this way.
    case 'previewLiveData': {
      const source = String(args.source || '');
      const extra = LIVE_SOURCE_PERMS[source];
      if (extra && !(await permit(extra, ctx.sender))) throw new Error(`The user didn't allow ${extra}`);
      const clean = liveArgs(source, args.args);
      if (/^hyper:\/\/private\//i.test(clean.url || '')) {
        throw new Error('previewLiveData doesn’t read hyper://private/. Write the card from what you know of the file.');
      }
      const data = await homeLive.query(ctx, source, clean);
      return json({ source, args: clean, data: previewOf(data) });
    }

    case 'removeDashboardCard': {
      const card: any = await homeLayout.removeCard(await homeSpace(), args.id);
      // As on the page: a Job's card goes for good, so the Job stops drawing it.
      const job: any = card.job?.id ? jobs.get(card.job.id) : null;
      if (job?.writes?.home) await jobs.save({ id: job.id, writes: { ...job.writes, home: false } });
      const stopped = job ? ` The Job “${job.title}” no longer keeps a card there.` : '';
      return `Removed the card “${card.title}” from the home page.${stopped}\n\nLink: ${HOME_LINK}`;
    }

    // A whole new layout, or the default one back. The layout it replaces is kept, one step back.
    case 'setDashboard': {
      if (args.reset !== true && typeof args.openui !== 'string') {
        throw new Error('setDashboard needs `openui` (the whole layout), or `reset: true` for the default one');
      }
      const where = await homeSpace();
      const view = await homeLayout.setLayout(where, args.reset === true ? null : args.openui, origin);
      return json({
        layout: view.custom ? 'custom' : 'default',
        space: vaultApps.spaceNameOf(where) || undefined,
        note: 'The user can go back to the layout before this one from Customize on the home page.',
        url: HOME_LINK,
      });
    }

    case 'listMods':
      return json(findMods(mods.list(), args));

    // A new Mod (no id; `site` required) or changes to one. Fields left out keep their values.
    case 'saveMod': {
      const { id, name, site, enabled, presets, hide, css, js } = args;
      if (id && !mods.get(id)) throw new Error('No Mod with that id. Use listMods to find it.');
      if (!id && !site) throw new Error('A new Mod needs `site`, like example.com');
      for (const [key, v] of Object.entries({ presets, hide })) {
        if (v !== undefined && !Array.isArray(v)) throw new Error(`\`${key}\` must be an array of strings`);
      }
      const rec = await mods.save({ id, name, site, enabled, presets, hide, css, js });
      return json({ ...modForModel(rec), created: !id });
    }

    case 'deleteMod': {
      const b = mods.get(args.id);
      if (!b) throw new Error('No Mod with that id. Use listMods to find it.');
      await mods.remove(b.id);
      return `Deleted the Mod “${b.name}” for ${b.site}`;
    }

    case 'listJobs':
      return json(findJobs(jobs.list(), args, await deviceNamer()));

    // A new Job (no id; `prompt` or `source` required) or changes to one. A new Job runs on this
    // computer and reads the Reader of this turn's Space. A source is read now: the user's own drive
    // stays live, anyone else's is copied. The AI can't take a newer version of a copy: the user
    // does, in My Library.
    case 'saveJob': {
      const { id, title, prompt, schedule, notify, timeLimit, enabled } = args;
      const prev = id ? jobs.get(id) : null;
      if (id && !prev) throw new Error('No Job with that id. Use listJobs to find it.');
      if (!id && !prompt && !args.source) {
        throw new Error('A new Job needs `prompt` (what the AI does each run) or `source` (a drive with job.js or job.md)');
      }
      let source;
      let kept = false;
      if (args.source === null) source = null;
      else if (args.source !== undefined) {
        const read = await readJobSource(String(args.source), await readerSpace().catch(() => null));
        kept = !!prev?.source && !prev.source.live && !read.live && prev.source.url === read.url;
        if (!kept) source = read;
      }
      // New write grants ask the user, here and now: the Job will use them with nobody watching.
      let writes;
      if (args.writes !== undefined) {
        // A click the Job may repeat is the user's own yes on a run they watched: the AI can keep one, not add one.
        writes = keepPageActions(prev?.writes, await resolveJobWrites(args.writes, await readerSpace().catch(() => null)));
        const added = addedWrites(prev?.writes, writes);
        if (added) {
          const titles = new Map();
          for (const d of added.drives) titles.set(d.url, await driveTitle(d.url));
          const ok = await permit(`jobWrites:${++jobWriteAsks}`, ctx.sender, {
            title: title || prev?.title || clipTitle(prompt) || 'this Job',
            grants: describeWrites(added, (url) => titles.get(url) || null),
          });
          if (!ok) throw new Error("The user didn't let this Job change those. Save it without `writes`, or ask them.");
        }
      }
      // `chat: "this"` posts each run in the chat this turn is in (ADR-0030 amendment). A channel stays
      // as the user set it: only they pick one.
      let postTo;
      if (args.chat !== undefined) {
        const keep = prev?.postTo?.channel ? { channel: prev.postTo.channel } : null;
        if (args.chat === null) postTo = keep;
        else if (args.chat === 'this') {
          if (!origin?.chat || !apps.isSpaceKey(origin?.space)) {
            throw new Error('chat: "this" is for a chat in the AI Sidebar or the phone’s AI panel. Leave it out here.');
          }
          const found = await chatStore.findSession(undefined, origin.chat, origin.space).catch(() => null);
          postTo = { ...(keep || {}), chat: { id: origin.chat, space: origin.space, title: found?.title || '' } };
        } else throw new Error('chat is "this" or null');
      }
      const space = id ? undefined : await readerSpace().catch(() => null);
      const rec = await jobs.save({ id, title, prompt, source, writes, postTo, schedule, notify, timeLimit, enabled, space });
      const row = jobs.list().find((j) => j.id === rec.id) || rec;
      return json({
        ...jobForModel(row, await deviceNamer()),
        created: !id,
        ...(kept ? { note: 'The Job keeps its copy of this drive. The user takes a newer version in My Library → Jobs.' } : {}),
      });
    }

    case 'runJob': {
      const job = jobs.get(args.id);
      if (!job) throw new Error('No Job with that id. Use listJobs to find it.');
      jobs.runNow(job.id);
      return `Started “${job.title}” in the background. Its answer is saved with the Job: ${jobLink(job.id)}`;
    }

    case 'deleteJob': {
      const job = jobs.get(args.id);
      if (!job) throw new Error('No Job with that id. Use listJobs to find it.');
      await jobs.remove(job.id);
      return `Deleted the Job “${job.title}” (${describeSchedule(job.schedule).toLowerCase()})`;
    }

    // What the AI remembers about the user (bg/ai/memory.js, ADR-0032). A new memory that says what
    // one already says is not saved twice.
    case 'remember': {
      if (!(await memory.isEnabled())) throw new Error('The user turned AI memory off');
      const id = typeof args.id === 'string' && args.id ? args.id : undefined;
      if (id && !memory.get(id)) throw new Error('No memory with that id');
      const rec: any = await memory.save({ id, text: args.text, by: 'ai' });
      if (rec.existed) return `Already remembered [${rec.id}]: ${rec.text} (${MEMORY_LINK})`;
      return `${id ? 'Changed' : 'Remembered'} [${rec.id}]: ${rec.text} (${MEMORY_LINK})`;
    }

    case 'forget': {
      const m = memory.get(args.id);
      if (!m) throw new Error('No memory with that id');
      await memory.remove(m.id);
      return `Forgot: ${m.text}`;
    }

    // The user's packages (bg/ai/packages.ts, ADR-0058). A file that doesn't compile is refused by
    // makePackage, with the compiler's words, so the model can fix it.
    case 'savePackage': {
      const name = cleanPackageName(args.name);
      const prev = aiPackages.get(name);
      if (!prev && !args.description) {
        throw new Error(`"${name}" is a new package: pass a description that says what it is for`);
      }
      const file = cleanFileName(args.file);
      // Secrets the user let Jobs use through this package, for the code it had (ADR-0058
      // amendment): a change here needs their tick again, so the result says so.
      const hadGrants = prev
        ? (await secretStore.list().catch(() => [])).filter((s: any) =>
            packageMayUse(s, name, aiPackages.codeHash(prev))
          )
        : [];
      const rec: any = await aiPackages.save({
        name,
        description: args.description || undefined,
        files: { [file]: String(args.code ?? '') },
        by: 'ai',
      });
      const view = packageView(rec).files.find((f) => f.file === file);
      const exported = view?.exports?.length ? ` It exports ${view.exports.join('; ')}.` : '';
      return (
        `${prev ? 'Saved' : 'Made'} the package “${rec.name}”. Import it with ` +
        `import { … } from '${specifierFor(rec.name, file)}'.${exported} (nomad://ai/packages)` +
        (hadGrants.length && aiPackages.codeHash(rec) !== aiPackages.codeHash(prev)
          ? ` Jobs can't use ${hadGrants.map((s: any) => s.name).join(', ')} through it until the user allows the new code ` +
            `in My Library → Secrets (nomad://library/secrets).`
          : '')
      );
    }

    case 'deletePackage': {
      const name = cleanPackageName(args.name);
      const p = aiPackages.get(name);
      if (!p) throw new Error('No package with that name. search { domain: "package" } lists them.');
      if (args.file) {
        const file = cleanFileName(args.file);
        if (!(file in p.files)) throw new Error(`The package “${name}” has no file ${file}`);
        if (Object.keys(p.files).length > 1) {
          await aiPackages.save({ name, remove: [file], by: p.by });
          return `Deleted ${file} from the package “${name}”`;
        }
      }
      await aiPackages.remove(name);
      return `Deleted the package “${name}”`;
    }
  }
  throw new Error(`Unknown capability ${name}`);
}

// Each ask to give a Job writes is its own prompt (the permission isn't kept).
let jobWriteAsks = 0;

function clipTitle(prompt) {
  const line = String(prompt || '').split('\n')[0].trim();
  return line.length > 60 ? line.slice(0, 59) + '…' : line;
}

// The Feed's published files, as the Reader reads them (never this Device's Draft of it).
function readText(ctx, root, path) {
  return fsAPI.readFile.call(ctx, root + path.replace(/^\//, ''), { draft: false });
}

async function loadFeed(ctx, root): Promise<LoadedFeed> {
  if (apps.isWebFeed(root)) {
    // An RSS or Atom feed (ADR-0033 amendment).
    try {
      const f = await webFeeds.loadWebFeed(root, { session: ctx?.sender?.session });
      return { url: root, title: f.title, posts: f.posts };
    } catch (err) {
      return { url: root, title: root, posts: [], error: err?.message || String(err) };
    }
  }
  let timer;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The feed did not answer')), FEED_TIMEOUT_MS);
  });
  try {
    const load = loadFeedPosts(root, {
      readText: (path) => readText(ctx, root, path),
      listKeys: async (dir) => {
        const entries = await fsAPI.list.call(ctx, root + dir.replace(/^\//, ''), {
          recursive: true,
          draft: false,
        });
        return (entries || []).map((e) => e.key).filter((k) => typeof k === 'string');
      },
    });
    return await Promise.race([load, timeout]);
  } catch (err) {
    return { url: root, title: root, posts: [], error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

// A post's metadata and text: post.json, then the first body file that exists. A long post's text is
// one part of it, from `offset` (text-part.mjs).
async function readPost(ctx, { root, dir }, read, offset = 0, scratch = null) {
  const meta = JSON.parse(await readText(ctx, root, dir + 'post.json'));
  let feedTitle = root;
  try {
    feedTitle = JSON.parse(await readText(ctx, root, '/index.json')).title || root;
  } catch {}
  for (const file of POST_BODY_FILES) {
    let body;
    try {
      body = await readText(ctx, root, dir + file);
    } catch {
      continue;
    }
    const format = file.split('.').pop();
    const text = format === 'html' ? htmlToText(body) : body;
    const part = textPart(text, { offset });
    const url = root + dir.slice(1);
    const saved = isPartial(part) ? saveWhole(scratch, scratchKey('post', url), text, 'readReaderPost') : null;
    return {
      url,
      feedUrl: root,
      feedTitle,
      title: meta.title || '',
      summary: meta.summary || '',
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      createdAt: meta.createdAt || '',
      read: read.includes(root + dir.slice(1)),
      format,
      text: part.text,
      ...partFields(part, 'readReaderPost', 'url', saved),
    };
  }
  throw new Error('This post has no text file');
}

// Names a Device by its Vault key: "this computer", or the name the user gave it.
async function deviceNamer(): Promise<(key: string) => string> {
  const [own, devices] = await Promise.all([
    jobs.ownKey().catch(() => null),
    vault.listDevices().catch(() => []),
  ]);
  const names = new Map<string, string>((devices || []).map((d: any) => [d.key, d.name]));
  return (key) => (key === own ? 'this computer' : names.get(key) || 'another device');
}

// A removal asks every time, numbered so no answer stands for the next one (askOncePerTurn passes
// it through; auto mode doesn't answer it).
let deleteAsks = 0;

// updateAsset and deleteAsset (asset-tools.ts): the user's AI changing or removing the current
// Space's Assets (ADR-0044 amendment, Dec 2026). A change asks `assetsEdit` once a turn; a removal
// asks `assetsDelete:<n>` on every call, naming the files, auto mode or not. A Job may change them
// with its `assets` grant (shared/jobs.mjs) and never removes them.
async function runAssetChange(name, args, { ctx, space, permit, origin }) {
  const place = await assetsBg.placeFor(space);
  const where = { shared: place.shared, space: vaultApps.spaceNameOf(space) || '' };
  if (!place.writable) throw new Error('The user can only view this Space, so its Assets can’t be changed');
  const { assets } = await assetsBg.listForAi(space);
  const json = (v) => JSON.stringify(v, null, 2);
  if (name === 'updateAsset') {
    const edit = editRequest(args);
    const rec = findAsset(assets, args, 'updateAsset');
    if (!(await permit(VAULT_TOOL_PERMS.updateAsset, ctx.sender, where))) throw new Error("The user didn't allow changing Assets");
    const { before, rec: after } = await assetsBg.updateForAi(space, rec.id, edit, { origin });
    return json(editResult(after, before, { content: !!edit.content }));
  }
  const targets = deleteTargets(assets, args);
  // In a shared Space a file someone else added can't be removed: say so before anyone is asked.
  const theirs = targets.filter((a) => a.canDelete === false);
  const mine = targets.filter((a) => a.canDelete !== false);
  if (!mine.length) return json(deleteResult([], theirs));
  const allowed = await permit(`${ASSETS_DELETE}:${++deleteAsks}`, ctx.sender, deletePromptOpts(mine, where));
  if (!allowed) {
    throw new Error("The user didn't let you remove those files. Don't try again; ask what they want done with them.");
  }
  const res = await assetsBg.deleteForAi(space, mine.map((a) => a.id));
  const byId = (ids: string[]) => ids.map((id) => mine.find((a) => a.id === id)).filter(Boolean);
  return json(deleteResult(byId(res.removed), [...theirs, ...byId(res.refused)], byId(res.gone)));
}

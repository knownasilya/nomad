import { durationLabel } from './private-grant-durations.mjs';

const isDriveRegex = /^[a-z0-9]{64}/i;

export const PERMS = {
  js: {
    persist: true,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: true,
    experimental: false,
  },
  network: {
    persist: true,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: true,
    experimental: false,
  },
  createDrive: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  modifyDrive: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  deleteDrive: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  tagDrive: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  listDrives: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  manageDriveWriters: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    experimental: false,
  },
  media: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  geolocation: {
    persist: false,
    idempotent: true,
    alwaysDisallow: true, // NOTE geolocation is disabled, right now
    requiresRefresh: false,
    experimental: false,
  },
  notifications: {
    persist: true,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  midi: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  midiSysex: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  pointerLock: {
    // a game asks again on every click after Esc, so a yes holds for the site (a no doesn't)
    persist: 'allow',
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  fullscreen: {
    persist: true,
    idempotent: false,
    alwaysAllow: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  download: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  dangerousAppControl: {
    persist: true,
    idempotent: false,
    alwaysAllow: false,
    requiresRefresh: false,
    experimental: false,
  },
  // navigator.clipboard.write()/writeText(), Electron's name for it. Chrome lets a page copy with no
  // prompt, and Chromium itself only lets it while the page has a click or key press to show for it.
  // Left out of PERMS, it was refused with no prompt, so a site's Copy button failed with nothing shown.
  // (Reading the clipboard, 'clipboard-read', stays refused.)
  'clipboard-sanitized-write': {
    persist: false,
    idempotent: true,
    alwaysAllow: true,
    requiresRefresh: false,
    experimental: false,
  },
  openExternal: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: false,
  },
  experimentalLibrary: {
    persist: true,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: true,
  },
  experimentalLibraryRequestAdd: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: true,
  },
  experimentalLibraryRequestRemove: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: true,
  },
  experimentalGlobalFetch: {
    persist: true,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: true,
  },
  experimentalDatPeers: {
    persist: true,
    idempotent: true,
    alwaysAllow: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: true,
  },
  experimentalCapturePage: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    experimental: true,
  },
  panesCreate: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
  },
  panesAttach: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
  },
  panesInject: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
  },
  webmcpTools: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
  },
  // The AI's access to the user's Notes and Reader (ADR-0019): four grants, asked even on a trusted
  // nomad:// page (promptTrusted), since the AI asks, not Nomad's own code.
  notesRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  notesWrite: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  readerRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  readerWrite: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI's access to the user's calendar (ADR-0042): reading only. The calendar page changes it.
  calendarRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI's access to the Space's household contacts (ADR-0046): reading only. My Library changes them.
  contactsRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI reading the user's Assets (listAssets, readAsset; ADR-0044 amendment).
  assetsRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI saving files to the user's Assets (saveAsset, ADR-0044). In a shared Space that shows them
  // to everyone in it, so the prompt names the Space. Asked once a turn and never kept, like
  // aiCreateDrive: the Space can differ from one chat to the next.
  assetsWrite: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI changing files in the user's Assets (updateAsset): new content in place, a new name,
  // folder, tags or caption. Asked once a turn and never kept, like assetsWrite.
  assetsEdit: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI removing files from the user's Assets (deleteAsset). Nothing brings them back, so it is
  // asked on every call, naming the files; the param numbers it. Auto mode never answers it.
  assetsDelete: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // The AI's access to the user's home page (ADR-0048): its layout and the cards pinned to it.
  // A card or a layout is drawn from the AI Sidebar's components, so it runs no script.
  dashboardRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  dashboardWrite: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI's access to the user's Mods (ADR-0023). Changing them is dangerous: a Mod can run a
  // script on every page of a site.
  modsRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  modsWrite: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // The AI Sidebar clicking and typing on this site (ADR-0028). Not persisted by the prompt:
  // bg/ui/page-control.js stores a yes as the time it ends, 30 days on. The site-info panel's
  // Allow (1) and Deny (0) don't end.
  aiPageControl: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // The user's own AI making a new drive in their library (createDrive, bg/ai/create-drive.mjs), as
  // the Create Drive dialog does. Asked once a turn and never kept: each chat that makes drives asks.
  aiCreateDrive: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI's access to the user's AI Jobs (ADR-0030). Changing them is dangerous: a Job runs a prompt
  // by itself, reads the user's Notes and Reader each time, and can notify them.
  jobsRead: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  jobsWrite: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // The AI using one of the user's secrets (ADR-0033) for requests to the hosts the user allowed.
  // The param is the secret's name. Asked once a turn per secret, never kept: a yes for one
  // conversation shouldn't become a standing grant to a key.
  aiSecretUse: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // The AI sending a request to a site after it read the user's private data in this chat
  // (ADR-0037): the request could carry that data there. The param is the host. Asked once a turn
  // per host, never kept: a yes is for what this chat holds.
  aiSendData: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // The AI changing what it remembers about the user (ADR-0032). Every personal turn reads the
  // memories, so a memory a hostile page talked it into would follow the user around: ask.
  memoryWrite: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // The AI saving or deleting one of the user's packages (ADR-0058): code later chats import. What
  // the code calls still asks for itself, so this is kept like memoryWrite.
  packagesWrite: {
    persist: 'allow', // dont persist 'deny'
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // One click the AI makes that buys, sends, posts or deletes. Asked each time; the param numbers it.
  aiPageAction: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // A command the user's AI runs in their Linux machine (runLinux, ADR-0050 amendment 1). Asked each
  // time, with the line shown; the param numbers it. Its "for the rest of this chat" box answers
  // 'similar', which bg/ai/linux-run.ts keeps in memory for that chat.
  aiLinuxRun: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // The user's AI asking to make their Linux machine bigger (growLinuxMachine, ADR-0050 amendment 4):
  // more memory, processors or disk, a setting of this computer. Asked each time; the param numbers it.
  aiLinuxGrow: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    promptTrusted: true,
  },
  // A plan of clicks the AI will make (planPageActions): one yes covers the ones in it. Asked each
  // time; the param numbers it.
  aiPagePlan: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // Write grants for an AI Job the AI saves (ADR-0030): the drives, Notes or Reader it may change
  // with nobody watching. Asked each time the AI adds one; the param numbers it.
  jobWrites: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // A site an AI Job may open, or click and type on, on its later runs with nobody watching
  // (ADR-0038). Asked on a run the user watches (Run with me); the yes is kept on the Job, not here.
  // The param numbers it.
  jobPage: {
    persist: false,
    idempotent: false,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
    promptTrusted: true,
  },
  // One file or folder of the user's private drive (hyper://private/), for a limited time. The
  // param is the path. Not persisted here: private-drive-guard.ts keeps the grant and ends it.
  privateRead: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
  },
  privateWrite: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    dangerous: true,
  },
  // A Session's tier 2 (ADR-0031 §8): the site sees the Persona's profile (its drive's URL, name and
  // picture). Granted only by the login prompt, as part of a Session; never asked for alone.
  profile: {
    persist: false,
    idempotent: true,
    alwaysDisallow: false,
    requiresRefresh: false,
    sessionOnly: true,
  },
};

export const PERM_ICONS = {
  js: 'fas fa-code',
  network: 'fas fa-cloud',
  createDrive: 'fas fa-folder-open',
  modifyDrive: 'fas fa-folder-open',
  deleteDrive: 'fas fa-folder-open',
  tagDrive: 'fas fa-tag',
  listDrives: 'fas fa-folder-open',
  manageDriveWriters: 'fas fa-user-shield',
  media: 'fas fa-video',
  geolocation: 'fas fa-map-marked',
  notifications: 'fas fa-bell',
  midi: 'fas fa-headphones',
  midiSysex: 'fas fa-headphones',
  pointerLock: 'fas fa-mouse-pointer',
  fullscreen: 'fas fa-arrows-alt',
  download: 'fas fa-download',
  openExternal: 'fas fa-external-link-alt',
  experimentalLibrary: 'fas fa-book',
  experimentalLibraryRequestAdd: 'fas fa-upload',
  experimentalLibraryRequestRemove: 'fas fa-times',
  experimentalGlobalFetch: 'fas fa-download',
  experimentalDatPeers: 'fas fa-exchange-alt',
  experimentalCapturePage: 'fas fa-camera',
  dangerousAppControl: 'fas fa-flask',
  panesCreate: 'fas fa-columns',
  panesAttach: 'fas fa-columns',
  panesInject: 'fas fa-columns',
  webmcpTools: 'fas fa-plug',
  notesRead: 'fas fa-sticky-note',
  notesWrite: 'fas fa-sticky-note',
  readerRead: 'fas fa-rss',
  readerWrite: 'fas fa-rss',
  calendarRead: 'fas fa-calendar-alt',
  contactsRead: 'far fa-address-book',
  assetsRead: 'fas fa-folder-open',
  assetsWrite: 'fas fa-folder-open',
  assetsEdit: 'fas fa-folder-open',
  assetsDelete: 'fas fa-trash',
  dashboardRead: 'fas fa-home',
  dashboardWrite: 'fas fa-home',
  modsRead: 'fas fa-magic',
  modsWrite: 'fas fa-magic',
  jobsRead: 'fas fa-clock',
  jobsWrite: 'fas fa-clock',
  jobWrites: 'fas fa-clock',
  jobPage: 'fas fa-mouse-pointer',
  memoryWrite: 'fas fa-brain',
  packagesWrite: 'fas fa-cube',
  privateRead: 'fas fa-lock',
  privateWrite: 'fas fa-lock',
  profile: 'fas fa-id-badge',
  aiPageControl: 'fas fa-mouse-pointer',
  aiPageAction: 'fas fa-mouse-pointer',
  aiSecretUse: 'fas fa-key',
  aiSendData: 'fas fa-paper-plane',
  aiPagePlan: 'fas fa-list-ol',
  aiCreateDrive: 'fas fa-hdd',
  aiLinuxRun: 'fas fa-terminal',
  aiLinuxGrow: 'fas fa-memory',
};

export function renderPermDesc({ html, bg, url, permId, permParam, permOpts }) {
  const api = bg ? bg.shellMenus || bg.permPrompt : null;
  const openUrl = (url) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    url = isDriveRegex.test(url) ? `hyper://${url}/` : url;
    if (api) api.createTab(url);
    else nomad.browser.openUrl(url, { setActive: true });
  };
  const mediaTypeToTool = (v) => ({ video: 'camera', audio: 'microphone' })[v];
  switch (permId) {
    case 'js':
      return 'Run Javascript';
    case 'media':
      return `Use your ${(permOpts.mediaTypes || ['video', 'audio'])
        .map(mediaTypeToTool)
        .join(' and ')}`;
    case 'geolocation':
      return 'Know your location';
    case 'notifications':
      return 'Create desktop notifications';
    case 'midi':
      return 'Access your MIDI devices';
    case 'midiSysex':
      return 'Access your MIDI devices';
    case 'pointerLock':
      return 'Lock your cursor';
    case 'fullscreen':
      return 'Go fullscreen';
    case 'openExternal':
      return `Open this URL in another program: ${shorten(permOpts.externalURL, 128)}`;
    case 'experimentalLibrary':
      return 'Read and modify your Library';
    case 'experimentalDatPeers':
      return 'Send and receive messages with peers';
    case 'dangerousAppControl':
      return 'Read and write your data, including bookmarks, archives, and files';
    case 'panesCreate':
      return 'Open a page in a new pane';
    case 'panesAttach':
      return 'Attach to other open pages and navigate them';
    case 'panesInject':
      return 'Inject code into other open pages';
    case 'webmcpTools':
      return 'Let the AI assistant use tools this page provides';
    case 'notesRead':
      return 'Let the AI assistant read your Notes';
    case 'notesWrite':
      return 'Let the AI assistant create and edit your Notes and Highlights';
    case 'readerRead':
      return 'Let the AI assistant read your Reader feeds and posts';
    case 'readerWrite':
      return 'Let the AI assistant follow and unfollow feeds and mark posts read';
    case 'calendarRead':
      return 'Let the AI assistant read your calendar and the calendars you follow';
    case 'contactsRead':
      return 'Let the AI assistant read this Space’s contacts';
    case 'assetsRead':
      return 'Let the AI assistant read the files in this Space’s Assets';
    case 'assetsWrite':
      return permOpts?.shared
        ? html`<span
            >Let the AI assistant save files to the Assets of <strong>${permOpts.space || 'this Space'}</strong>, which
            everyone in it sees</span
          >`
        : 'Let the AI assistant save files to your Assets';
    case 'assetsEdit':
      return permOpts?.shared
        ? html`<span
            >Let the AI assistant change files in the Assets of <strong>${permOpts.space || 'this Space'}</strong>,
            which everyone in it sees: their content, names, folders and tags</span
          >`
        : 'Let the AI assistant change files in your Assets: their content, names, folders and tags';
    case 'assetsDelete': {
      const files = Array.isArray(permOpts?.files) ? permOpts.files.map(String) : [];
      const shown = files.slice(0, 10);
      const where = permOpts?.shared
        ? html`the Assets of <strong>${permOpts.space || 'this Space'}</strong>, which everyone in it sees`
        : 'your Assets';
      return html`<span
        >Remove ${files.length === 1 ? 'this file' : files.length ? `these ${files.length} files` : 'files'} from ${where}:
        <ul class="plan-steps">
          ${shown.map((f) => html`<li><strong>${f}</strong></li>`)}
          ${files.length > shown.length ? html`<li>and ${files.length - shown.length} more</li>` : ''}
        </ul>
        <span class="plan-note">This can’t be undone.</span></span
      >`;
    }
    case 'dashboardRead':
      return 'Let the AI assistant read your home page: its layout, the cards pinned to it, and what a live card shows';
    case 'dashboardWrite':
      // A shared Space's home page is everyone's in it (ADR-0048 amendment).
      return permOpts?.shared
        ? html`<span
            >Let the AI assistant change the home page of <strong>${permOpts.space || 'this Space'}</strong>, which
            everyone in it sees: pin and remove cards, and change its layout</span
          >`
        : 'Let the AI assistant change your home page: pin and remove cards, and change its layout';
    case 'modsRead':
      return 'Let the AI assistant read your Mods (your styles and scripts for sites)';
    case 'modsWrite':
      return 'Let the AI assistant create and change your Mods, including scripts that run on those sites';
    case 'aiPageControl':
      return 'Let the AI assistant click, type and scroll on this site for 30 days';
    case 'aiPageAction':
      // A Job on a run the user watches says which Job (ADR-0038).
      return permOpts?.job
        ? `Let the AI Job “${permOpts.job}” ${permOpts?.action || 'do this'}`
        : `Let the AI assistant ${permOpts?.action || 'do this'}`;
    case 'aiSecretUse': {
      const host = permOpts?.host ? ` to ${permOpts.host}` : '';
      // A request from one of the user's packages (ADR-0058 amendment) says which.
      const via = permOpts?.package ? html` through your package <code>${permOpts.package}</code>` : '';
      return html`<span
        >Let the AI assistant send requests${host} with your secret <code>${permParam}</code>${via}. It
        never sees the secret itself.</span
      >`;
    }
    case 'aiSendData':
      return html`<span
        >Send a request to <strong>${permParam}</strong>. It has read your private data in this chat
        (your Notes, Reader, files or a page), and the request could carry some of it there.</span
      >`;
    case 'aiPagePlan': {
      const steps = Array.isArray(permOpts?.steps) ? permOpts.steps : [];
      return html`<span
        >Let the AI assistant do this plan: ${permOpts?.goal || ''}
        <ol class="plan-steps">
          ${steps.map(
            (s) =>
              html`<li>
                ${s.note ? html`${s.note} <span class="plan-what">(${s.what})</span>` : s.what}
              </li>`
          )}
        </ol>
        <span class="plan-note">Other clicks that buy, send, post or delete still ask.</span></span
      >`;
    }
    case 'aiLinuxRun': {
      const where = permOpts?.drive
        ? html`, in <strong>${permOpts.drive}</strong>${permOpts.write ? ', where it can change files' : ' (read-only)'}`
        : '';
      const cut = permOpts?.commandLength > String(permOpts?.command || '').length;
      // The machine, named when the user has more than one (ADR-0050 amendment 7).
      const machine = permOpts?.machine ? html` <strong>${permOpts.machine}</strong>` : '';
      return html`<span
        >Run this in your Linux machine${machine}${where}:
        <code class="block">${permOpts?.command || ''}${cut ? '…' : ''}</code>
        ${permOpts?.privateData
          ? html`<span class="secret-warning"
              ><i class="fas fa-exclamation-triangle"></i
              ><span
                >The machine can reach the internet, and the assistant has read your private data in this
                chat, so this command could send some of it anywhere.</span
              ></span
            >`
          : permOpts?.net
            ? html`<span class="plan-note">The machine can reach the internet.</span>`
            : ''}</span
      >`;
    }
    case 'aiLinuxGrow': {
      const changes = Array.isArray(permOpts?.changes) ? permOpts.changes : [];
      return html`<span
        >Make your Linux machine${permOpts?.machine ? html` <strong>${permOpts.machine}</strong>` : ''} bigger:
        <ul class="plan-steps">
          ${changes.map(
            (c) => html`<li><strong>${c.what}</strong>: ${c.from} → ${c.to}</li>`
          )}
        </ul>
        ${permOpts?.reason ? html`<span class="grow-reason">“${permOpts.reason}”</span>` : ''}
        <span class="plan-note"
          >It restarts before its next command and keeps what you installed.${permOpts?.disk
            ? ' The disk can’t shrink again without a Reset.'
            : ''}
          You can change this in Settings → Experimental.</span
        ></span
      >`;
    }
    case 'aiCreateDrive':
      return permOpts?.title
        ? html`<span>Make a new drive, <strong>${permOpts.title}</strong>, in your library</span>`
        : 'Make a new drive in your library';
    case 'jobsRead':
      return 'Let the AI assistant see your AI Jobs and their results';
    case 'jobsWrite':
      return 'Let the AI assistant create, change and run your AI Jobs, which run prompts on a schedule, read your Notes and Reader, and notify you';
    case 'jobWrites': {
      const grants = Array.isArray(permOpts?.grants) ? permOpts.grants : [];
      return html`<span
        >Let the AI Job “${permOpts?.title || 'Untitled'}” change these on its own, with nobody watching:
        <ul class="plan-steps">
          ${grants.map((g) => html`<li>${g}</li>`)}
        </ul>
        <span class="plan-note">You can take this back in My Library → Jobs.</span></span
      >`;
    }
    case 'jobPage': {
      const title = permOpts?.title || 'Untitled';
      const site = permOpts?.site || 'this site';
      return permOpts?.control
        ? html`<span
            >Let the AI Job “${title}” click, type and scroll on <strong>${site}</strong>, signed in as you, each
            time it runs, with nobody watching.
            <span class="plan-note"
              >It still can't type passwords or card numbers, and asks before it buys, sends, posts or
              deletes. You can take this back in My Library → Jobs.</span
            ></span
          >`
        : html`<span
            >Let the AI Job “${title}” open and read pages on <strong>${site}</strong>, signed in as you,
            each time it runs, with nobody watching.
            <span class="plan-note">You can take this back in My Library → Jobs.</span></span
          >`;
    }
    case 'profile':
      return permOpts?.title
        ? html`<span>See your name, <strong>${permOpts.title}</strong>, your picture and your profile drive</span>`
        : 'See your name, your picture and your profile drive';
    case 'memoryWrite':
      return 'Let the AI assistant remember things about you for later chats, and forget them';
    case 'packagesWrite':
      return 'Let the AI assistant save code to your packages, to use again in later chats, and delete it';
    case 'privateRead':
    case 'privateWrite': {
      const verb = permId === 'privateWrite' ? 'Read and change' : 'Read';
      const what = permParam.endsWith('/') ? `${verb} the folder` : verb;
      // The prompt shows a select for how long when the guard offers `durations`; the text leaves
      // the length out then, since it's the user's pick (lib/private-grant-durations.mjs).
      const m = permOpts?.minutes || 0;
      const picks = Array.isArray(permOpts?.durations) && permOpts.durations.length;
      const time = m && !picks ? ` for ${durationLabel(m)}` : '';
      return html`<span
        >${what} <code>hyper://private${permParam}</code> in your private drive${time}</span
      >`;
    }

    case 'network':
      if (permParam === '*') return 'Access the network freely';
      return 'contact ' + permParam;

    case 'download':
      return html`<span>Download ${permOpts.filename}</span>`;

    case 'createDrive':
      if (permOpts.tags) return `Create a new hyperdrive tagged "${permOpts.tags.join(', ')}"`;
      if (permOpts.title) return `Create a new hyperdrive, "${permOpts.title}"`;
      return 'Create a new hyperdrive';

    case 'modifyDrive': {
      let viewArchive = openUrl(permParam);
      return html`<span>Write files to <a @click=${viewArchive}>${permOpts.title}</a></span>`;
    }

    case 'deleteDrive': {
      let viewArchive = openUrl(permParam);
      return html`<span
        >Remove the hyperdrive <a @click=${viewArchive}>${permOpts.title}</a> from your
        library</span
      >`;
    }

    case 'tagDrive': {
      let viewArchive = openUrl(permParam);
      return html`<span
        >Add the tags "${permOpts.tags.join(', ')}" to the hyperdrive
        <a @click=${viewArchive}>${permOpts.title}</a></span
      >`;
    }

    case 'listDrives':
      if (permParam) return `Read the hyperdrives tagged "${permParam}" in your library`;
      return `Read all the hyperdrives in your library`;

    case 'manageDriveWriters': {
      let viewArchive = openUrl(permParam);
      return html`<span
        >Manage who can write to <a @click=${viewArchive}>${permOpts.title}</a></span
      >`;
    }

    case 'experimentalLibraryRequestAdd': {
      let viewArchive = openUrl(permParam);
      return html`<span>Host <a @click=${viewArchive}>${permOpts.title}</a></span>`;
    }

    case 'experimentalLibraryRequestRemove': {
      let viewArchive = openUrl(permParam);
      return html`<span>Stop hosting <a @click=${viewArchive}>${permOpts.title}</a></span>`;
    }

    case 'experimentalGlobalFetch': {
      let viewPage = openUrl(permParam);
      return html`<span>Fetch data from <a @click=${viewPage}>${permParam}</a></span>`;
    }

    case 'experimentalCapturePage': {
      let viewPage = openUrl(permParam);
      return html`<span>Take a screenshot of <a @click=${viewPage}>${permParam}</a></span>`;
    }
  }
}

export function getPermId(permissionToken) {
  return permissionToken.split(':')[0];
}

export function getPermParam(permissionToken) {
  return permissionToken.split(':').slice(1).join(':');
}

function shorten(str, n = 6) {
  if (str.length > n + 3) {
    return str.slice(0, n) + '...';
  }
  return str;
}

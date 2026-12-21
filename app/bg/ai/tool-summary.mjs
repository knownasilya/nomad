// Plain words for what the AI is doing right now, one line per search, execute or capability
// call. The AI Sidebar and the phone's AI panel show them as the turn's steps. A CLI runtime
// names Nomad's MCP tools mcp__nomad__search and mcp__nomad__execute, so that prefix goes first.

// What each capability does, for an execute module that calls it: "Running code to read a file".
const PURPOSES = {
  readDriveFile: 'read a file',
  listDriveFiles: 'list files',
  searchDrives: 'search your drives',
  driveHistory: 'look at a drive\'s history',
  runTerminalCommand: 'run terminal commands',
  runLinux: 'run a Linux command',
  growLinuxMachine: 'ask to make the Linux machine bigger',
  writeDriveFile: 'write a file',
  createDrive: 'make a drive',
  fetchUrl: 'fetch a web page',
  currentTab: 'check your current tab',
  readCurrentPage: 'read this page',
  screenshotCurrentPage: 'take a screenshot of this page',
  openTab: 'open a tab',
  snapshotPage: 'look at the controls on this page',
  clickElement: 'click on this page',
  typeText: 'type on this page',
  pressKey: 'press a key on this page',
  selectOption: 'choose an option on this page',
  scrollPage: 'scroll this page',
  clickAt: 'click on this page',
  planPageActions: 'show you a plan of clicks to approve',
  listNotes: 'look through your Notes',
  readNote: 'read a Note',
  writeNote: 'save a Note',
  highlightText: 'highlight text on this page',
  listReaderPosts: 'look through Reader',
  readReaderPost: 'read a Reader post',
  followFeed: 'follow a feed',
  unfollowFeed: 'unfollow a feed',
  markPostsRead: 'mark posts as read',
  listJobs: 'look through your Jobs',
  saveJob: 'save a Job',
  runJob: 'run a Job',
  deleteJob: 'delete a Job',
  suggestJob: 'suggest a Job',
  suggestSecret: 'suggest a secret',
  notify: 'notify your phone',
  setJobCard: 'draw its card on your home page',
  listAssets: 'look through your Assets',
  readAsset: 'read a file in Assets',
  saveAsset: 'save a file to Assets',
  updateAsset: 'change a file in Assets',
  deleteAsset: 'remove files from Assets',
  listSecrets: 'look at your secrets',
  httpRequest: 'send a request',
  remember: 'remember something about you',
  forget: 'forget something about you',
  saveScratch: 'save what it found for later',
  readScratch: 'use what it saved',
  listScratch: 'look at what it saved',
  deleteScratch: 'clear what it saved',
};

// search's domains, as a place to search in and as a list to show.
const DOMAINS = {
  capability: { place: 'what the assistant can do', list: 'Listing what the assistant can do' },
  guide: { place: 'the API guides', list: 'Listing the API guides' },
  page: { place: "this page's tools", list: "Listing this page's tools" },
  drive: { place: 'public drives', list: 'Listing public drives' },
  name: { place: 'your names', list: 'Listing your names' },
  skill: { place: 'your skills', list: 'Listing your skills' },
};

export function toolSummary(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  const tool = String(name || '').replace(/^mcp__nomad__/, '');
  if (tool.startsWith('page_')) return `Using this page's ${tool.slice(5)} tool`;
  switch (tool) {
    case 'search':
      return searchSummary(a);
    case 'execute':
      // The model's own few words for this step, when it gave them (auto-mode.ts cleanDoing).
      return doingOf(a.doing) || executeSummary(a.code);
    case 'readDriveFile':
      return `Reading ${inDrive(a.path || 'a file', a.drive)}`;
    case 'listDriveFiles':
      return `Listing the files in ${inDrive(a.path || '/', a.drive)}`;
    case 'writeDriveFile':
      return `Writing ${inDrive(a.path || 'a file', a.drive)}`;
    case 'searchDrives':
      return a.query ? `Searching your drives for ${quote(a.query)}` : 'Searching your drives';
    case 'driveHistory':
      return a.path ? `Looking at the history of ${inDrive(a.path, a.drive)}` : 'Looking at the drive\'s history';
    case 'runTerminalCommand':
      return a.command ? `Running ${quote(a.command)} in the terminal` : 'Running a terminal command';
    case 'runLinux':
      return a.command ? `Running ${quote(a.command)} in Linux` : 'Running a Linux command';
    case 'growLinuxMachine':
      return 'Asking to make the Linux machine bigger';
    case 'createDrive':
      return a.title ? `Making the drive ${quote(a.title)}` : 'Making a drive';
    case 'fetchUrl':
      return a.url ? `Fetching ${a.url}` : 'Fetching a web page';
    case 'listSecrets':
      return 'Listing your secrets';
    case 'httpRequest':
      return httpSummary(a);
    case 'currentTab':
      return 'Checking which tab you are on';
    case 'readCurrentPage':
      return a.offset > 0 ? 'Reading more of this page' : 'Reading this page';
    case 'screenshotCurrentPage':
      return 'Taking a screenshot of this page';
    case 'openTab': {
      const where = a.group ? ` in the group ${quote(a.group)}` : '';
      return a.url ? `Opening ${a.url} in a new tab${where}` : `Opening a new tab${where}`;
    }
    // A page action replaces these with the control's name once it finds it (a 'detail' event).
    case 'snapshotPage':
      return 'Looking at the controls on this page';
    case 'clickElement':
    case 'clickAt':
      return 'Clicking on this page';
    case 'typeText':
      return a.text ? `Typing ${quote(a.text)}` : 'Typing on this page';
    case 'pressKey':
      return a.key ? `Pressing ${a.key}` : 'Pressing a key';
    case 'selectOption':
      return a.value ? `Choosing ${quote(a.value)}` : 'Choosing an option';
    case 'scrollPage':
      return `Scrolling ${a.direction || 'down'}`;
    case 'planPageActions':
      return a.goal ? `Asking you to approve a plan: ${quote(a.goal)}` : 'Asking you to approve a plan';
    case 'listNotes':
      return a.query ? `Looking in your Notes for ${quote(a.query)}` : 'Listing your Notes';
    case 'readNote':
      if (a.offset > 0) return a.title ? `Reading more of the Note ${quote(a.title)}` : 'Reading more of a Note';
      return a.title ? `Reading the Note ${quote(a.title)}` : 'Reading a Note';
    case 'writeNote': {
      const title = firstLine(a.body);
      return title ? `Saving the Note ${quote(title)}` : 'Saving a Note';
    }
    case 'highlightText': {
      const what = a.text ? quote(a.text) : 'text on this page';
      return a.note ? `Highlighting ${what} and adding a Note` : `Highlighting ${what}`;
    }
    case 'listReaderPosts':
      if (a.query) return `Looking in Reader for ${quote(a.query)}`;
      return a.unread ? 'Checking Reader for unread posts' : 'Checking Reader';
    case 'saveScratch':
      return a.key ? `Saving ${quote(a.key)} for later` : 'Saving what it found for later';
    case 'readScratch':
      return a.key ? `Using what it saved as ${quote(a.key)}` : 'Using what it saved';
    case 'listScratch':
      return 'Looking at what it saved';
    case 'deleteScratch':
      return a.key ? `Clearing ${quote(a.key)}` : 'Clearing what it saved';
    case 'readReaderPost':
      return a.offset > 0 ? 'Reading more of a Reader post' : 'Reading a Reader post';
    case 'followFeed':
      return a.url ? `Following ${a.url}` : 'Following a feed';
    case 'unfollowFeed':
      return a.url ? `Unfollowing ${a.url}` : 'Unfollowing a feed';
    case 'markPostsRead': {
      const n = Array.isArray(a.urls) ? a.urls.length : 0;
      return n ? `Marking ${n} post${n === 1 ? '' : 's'} as read` : 'Marking posts as read';
    }
    case 'listJobs':
      return 'Listing your Jobs';
    case 'saveJob':
      if (a.title) return a.id ? `Saving the Job ${quote(a.title)}` : `Making the Job ${quote(a.title)}`;
      return a.id ? 'Saving a Job' : 'Making a Job';
    case 'suggestJob':
      return a.title ? `Suggesting the Job ${quote(a.title)}` : 'Suggesting a Job';
    case 'suggestSecret':
      return a.name ? `Suggesting the secret ${a.name}` : 'Suggesting a secret';
    case 'runJob':
      return 'Running a Job';
    case 'deleteJob':
      return 'Deleting a Job';
    case 'notify':
      return a.title ? `Notifying your phone: ${quote(a.title)}` : 'Notifying your phone';
    case 'setJobCard':
      return a.remove ? 'Taking its card off your home page' : 'Drawing its card on your home page';
    case 'listAssets':
      return a.query ? `Looking in your Assets for ${quote(a.query)}` : 'Listing your Assets';
    case 'readAsset':
      if (a.offset > 0) return a.name ? `Reading more of ${quote(a.name)} in Assets` : 'Reading more of a file in Assets';
      return a.name ? `Reading ${quote(a.name)} in Assets` : 'Reading a file in Assets';
    case 'saveAsset': {
      const what = a.name || a.title;
      return what ? `Saving ${quote(what)} to Assets` : 'Saving a file to Assets';
    }
    case 'updateAsset':
      return assetEditSummary(a);
    case 'deleteAsset': {
      const names = [a.name, ...(Array.isArray(a.names) ? a.names : [])].filter((n) => typeof n === 'string' && n);
      const n = names.length + (a.id ? 1 : 0) + (Array.isArray(a.ids) ? a.ids.length : 0);
      if (names.length === 1 && n === 1) return `Removing ${quote(names[0])} from Assets`;
      return n > 1 ? `Removing ${n} files from Assets` : 'Removing a file from Assets';
    }
    case 'remember':
      return a.text ? `Remembering ${quote(a.text)}` : 'Remembering something about you';
    case 'forget':
      return 'Forgetting something about you';
    case 'savePackage':
      return a.name ? `Saving the package ${quote(a.name)}` : 'Saving a package';
    case 'deletePackage':
      return a.name ? `Deleting the package ${quote(a.name)}` : 'Deleting a package';
    default:
      return tool ? `Using ${tool}` : 'Working…';
  }
}

// What `doing` may be: a few plain words, on one line.
export const DOING_MAX = 120;

// An execute call's `doing` (the model's few words for the step, ADR-0055), made safe to show: one
// line, no control or bidi characters, spaces collapsed, cut at DOING_MAX with an ellipsis. ''
// when there is nothing to show.
export function doingOf(value) {
  if (typeof value !== 'string') return '';
  const line = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (line.length <= DOING_MAX) return line;
  return line.slice(0, DOING_MAX - 1).replace(/\s+\S*$/, '') + '…';
}

function searchSummary(a) {
  if (a.entity != null) {
    const refs = (Array.isArray(a.entity) ? a.entity : [a.entity]).filter((r) => typeof r === 'string');
    if (refs.length === 1) return refSummary(refs[0]);
    if (refs.length > 1) return `Looking up ${listOf(refs.map((r) => r.slice(r.indexOf(':') + 1)))}`;
  }
  const domain = DOMAINS[a.domain];
  if (a.query) return `Searching ${domain ? domain.place + ' ' : ''}for ${quote(a.query)}`;
  return domain ? domain.list : 'Looking at what the assistant can do';
}

// An entity ref is <domain>:<id>, e.g. guide:nomad.fs or capability:readDriveFile.
function refSummary(ref) {
  const i = ref.indexOf(':');
  const id = ref.slice(i + 1);
  switch (i > 0 ? ref.slice(0, i) : '') {
    case 'guide':
      return `Reading the guide to ${id}`;
    case 'capability':
      return PURPOSES[id] ? `Looking up how to ${PURPOSES[id]}` : `Looking up ${id}`;
    case 'page':
      return `Looking up this page's ${id} tool`;
    case 'drive':
      return `Looking up the drive ${id}`;
    case 'name':
      return `Looking up the name ${quote(id)}`;
    case 'skill':
      return `Reading your skill ${quote(id)}`;
    default:
      return `Looking up ${ref}`;
  }
}

// An execute module calls capabilities as nomad.<name>(…) and page tools as nomad.page.<name>(…).
function executeSummary(code) {
  const purposes = [];
  for (const m of String(code || '').matchAll(/\bnomad\.(page\.)?([A-Za-z_$][\w$]*)\s*\(/g)) {
    const purpose = m[1] ? `use this page's ${m[2]} tool` : PURPOSES[m[2]] || `use ${m[2]}`;
    if (!purposes.includes(purpose)) purposes.push(purpose);
  }
  return purposes.length ? `Running code to ${listOf(purposes)}` : 'Running code';
}

function inDrive(path, drive) {
  if (!drive) return path;
  const key = /^hyper:\/\/([0-9a-f]{64})/i.exec(drive);
  return `${path} in ${key ? `hyper://${key[1].slice(0, 6)}…` : String(drive).replace(/\/+$/, '')}`;
}

function firstLine(text) {
  const line = String(text || '')
    .split('\n')
    .find((l) => l.trim());
  return line ? line.replace(/^#+\s*/, '').trim() : '';
}

function quote(text) {
  const s = String(text).trim();
  return `“${s.length > 60 ? s.slice(0, 59) + '…' : s}”`;
}

function listOf(items) {
  if (items.length < 2) return items[0] || '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// "Sending POST https://api.github.com/… with GITHUB_TOKEN". Names only: a secret's value never
// reaches the model, so it can't be in the arguments either.
function httpSummary(a) {
  const method = String(a.method || 'GET').toUpperCase()
  const names = [...(Array.isArray(a.secrets) ? a.secrets : []), ...(a.secret ? [a.secret] : [])].map(String)
  const target = a.url ? String(a.url).slice(0, 120) : names.length ? 'a saved URL' : 'a request'
  const verb = method === 'GET' ? 'Requesting' : `Sending ${method} to`
  return `${verb} ${target}${names.length ? ` with ${names.join(', ')}` : ''}`
}

// "Moving budget.json to Finance", "Changing notes.md in Assets": the main thing an updateAsset does.
function assetEditSummary(a) {
  const what = a.name ? quote(a.name) : 'a file';
  if (typeof a.text === 'string' || typeof a.base64 === 'string') return `Changing ${what} in Assets`;
  if (typeof a.rename === 'string' && a.rename) return `Renaming ${what} to ${quote(a.rename)}`;
  if (typeof a.folder === 'string') return a.folder ? `Moving ${what} to ${quote(a.folder)}` : `Moving ${what} to the top of Assets`;
  if (a.tags || a.addTags || a.removeTags) return `Tagging ${what} in Assets`;
  return `Changing ${what} in Assets`;
}

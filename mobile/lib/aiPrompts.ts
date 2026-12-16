import type { IconName } from '../components/Icon'
import type { AiPromptRequest } from './useBackend'

// What the phone's prompt for a relayed AI permission says (ADR-0013 §6): the agentic turn runs on
// the desktop Provider, but the human is here on the phone. A modifyDrive prompt names the target
// drive (title + URL) so the user knows exactly what's being edited; the caller resolves that from
// the `modifyDrive:<hexDriveKey>` permission. The Notes and Reader permissions (ADR-0019) each say
// what the AI wants; the Provider asks each once per turn. The icons are desktop's (PERM_ICONS in
// app/lib/permissions.ts).

export interface AiPromptText {
  icon: IconName
  title: string
  message: string
  // The request an aiSendData or aiSecretUse prompt is for, one line each; `warn` marks the lines
  // about the user's secrets.
  request: { text: string; warn?: boolean }[]
}

const VAULT_PROMPTS: Record<string, { icon: IconName; title: string; message: string }> = {
  notesRead: { icon: 'sticky-note', title: 'Allow AI to read your Notes?', message: 'The AI running on your other device wants to read your Notes.' },
  notesWrite: { icon: 'sticky-note', title: 'Allow AI to edit your Notes?', message: 'The AI running on your other device wants to create or change your Notes.' },
  readerRead: { icon: 'rss', title: 'Allow AI to read your Reader?', message: 'The AI running on your other device wants to read the feeds you follow and their posts.' },
  readerWrite: { icon: 'rss', title: 'Allow AI to change your Reader?', message: 'The AI running on your other device wants to follow or unfollow feeds, or mark posts read.' },
  modsRead: { icon: 'magic', title: 'Allow AI to read your Mods?', message: 'The AI running on your other device wants to read your Mods: your own styles and scripts for sites.' },
  modsWrite: { icon: 'magic', title: 'Allow AI to change your Mods?', message: 'The AI running on your other device wants to create or change your Mods. A Mod can run a script on every page of its site.' },
  dashboardRead: { icon: 'home', title: 'Allow AI to read your home page?', message: 'The AI running on your other device wants to read your home page on your computer: its layout, the cards pinned to it, and what a live card shows.' },
  dashboardWrite: { icon: 'home', title: 'Allow AI to change your home page?', message: 'The AI running on your other device wants to change your home page on your computer: pin or remove cards, or change its layout. In a shared Space, everyone in it sees its home page. You can put the layout back from Customize there.' },
  assetsRead: { icon: 'folder-open', title: 'Allow AI to read your Assets?', message: 'The AI running on your other device wants to read the files in this Space’s Assets.' },
  assetsWrite: { icon: 'folder-open', title: 'Allow AI to save to Assets?', message: 'The AI running on your other device wants to save a file to your Assets. In a shared Space, everyone in it sees the file.' },
  assetsEdit: { icon: 'folder-open', title: 'Allow AI to change your Assets?', message: 'The AI running on your other device wants to change files in this Space’s Assets: what is in them, their names, folders or tags. In a shared Space, everyone in it sees the change.' },
  calendarRead: { icon: 'calendar-alt', title: 'Allow AI to read your calendar?', message: 'The AI running on your other device wants to read your calendar, your household’s, and the calendars you follow.' },
  contactsRead: { icon: 'address-book', title: 'Allow AI to read your contacts?', message: 'The AI running on your other device wants to read this Space’s contacts: names, phone numbers, emails and addresses.' },
  jobsRead: { icon: 'clock', title: 'Allow AI to see your Jobs?', message: 'The AI running on your other device wants to see your AI Jobs and their results.' },
  jobsWrite: { icon: 'clock', title: 'Allow AI to change your Jobs?', message: 'The AI running on your other device wants to create, change or run your AI Jobs. A Job runs a prompt by itself, reads your Notes and Reader, and notifies this phone.' },
  aiCreateDrive: { icon: 'hdd', title: 'Allow AI to make a drive?', message: 'The AI running on your other device wants to make a new drive in your library on that computer.' },
  packagesWrite: { icon: 'cube', title: 'Allow AI to save code?', message: 'The AI running on your other device wants to save code to your packages, to use again in later chats, or delete some. You can see and change your packages on the AI page on your computer.' },
  memoryWrite: { icon: 'brain', title: 'Allow AI to remember things?', message: 'The AI running on your other device wants to remember something about you for later chats, or forget something. You can see and change what it remembers on the AI page on your computer.' }
}

export function aiPromptText (permission: string, drive?: { name: string; url: string } | null, request?: AiPromptRequest | null): AiPromptText {
  const vault = VAULT_PROMPTS[permission]
  if (vault) return { ...vault, request: [] }

  // The AI using one of the user's secrets (ADR-0033): `aiSecretUse:<NAME>`. The secret stays on
  // the computer; the phone only says yes or no.
  const secret = /^aiSecretUse:([A-Z][A-Z0-9_]{1,63})$/.exec(permission)
  if (secret) {
    return {
      icon: 'key',
      title: `Allow AI to use ${secret[1]}?`,
      message: `The AI running on your other device wants to send requests with your secret ${secret[1]}, to the sites you allowed for it. It never sees the secret itself.`,
      request: requestLines(request)
    }
  }

  // The AI sending a request to a site after it read the user's private data in this chat
  // (ADR-0037): `aiSendData:<host>`. The request could carry that data there. A newer Provider also
  // sends the request that asks (`request`), so the prompt names its URL and what it sends.
  const send = /^aiSendData:([^\s]{1,300})$/.exec(permission)
  if (send) {
    return {
      icon: 'paper-plane',
      title: `Allow AI to contact ${send[1]}?`,
      message: `The AI running on your other device wants to send a request to ${send[1]}. It has read your private data in this chat (your Notes, Reader, files or a page), and the request could carry some of it there. Allow only if you asked it to use this site.`,
      request: requestLines(request)
    }
  }

  // A command the AI wants to run in the computer's Linux machine (ADR-0050 amendment 1):
  // `aiLinuxRun:<n>`, with the command as `request` (kind 'linux').
  if (/^aiLinuxRun:\d+$/.test(permission)) {
    return { icon: 'terminal', title: 'Allow AI to run a Linux command?', ...linuxPrompt(request) }
  }

  // The AI asking to make the computer's Linux machine bigger (ADR-0050 amendment 4):
  // `aiLinuxGrow:<n>`, with the sizes as `request` (kind 'linuxGrow').
  if (/^aiLinuxGrow:\d+$/.test(permission)) {
    return { icon: 'memory', title: 'Allow AI to make Linux bigger?', ...growPrompt(request) }
  }

  // The AI removing files from Assets (deleteAsset): `assetsDelete:<n>`, with the files as `request`
  // (kind 'assetsDelete'). Asked every time, auto mode or not.
  if (/^assetsDelete:\d+$/.test(permission)) {
    return { icon: 'trash', title: 'Allow AI to remove files?', ...deletePrompt(request) }
  }

  const name = drive?.name || 'this drive'
  const url = drive?.url || ''
  return {
    icon: 'folder-open',
    title: 'Allow AI to edit?',
    message: `The AI running on your other device wants to make changes to this drive:\n\n${name}${url ? `\n${url}` : ''}`,
    request: []
  }
}

// What a Linux command's prompt says: where it runs and the line itself, and a warning when it
// could send the chat's private data out.
export function linuxPrompt (r?: AiPromptRequest | null): { message: string; request: { text: string; warn?: boolean }[] } {
  const where = r?.drive
    ? ` It works in the drive ${r.drive}${r.write ? ', where it can change files' : ', read-only'}.`
    : ''
  // The machine, named when the computer has more than one (ADR-0050 amendment 7).
  const machine = r?.machine ? ` ${r.machine}` : ''
  const message = `The AI running on your other device wants to run this command in that computer’s Linux machine${machine}.${where}`
  if (!r || r.kind !== 'linux' || typeof r.command !== 'string') {
    return { message, request: [{ text: 'The command wasn’t sent. Deny unless you know what it is.', warn: true }] }
  }
  const cut = (r.commandLength || 0) > r.command.length
  const lines: { text: string; warn?: boolean }[] = [{ text: r.command + (cut ? '…' : '') }]
  if (r.privateData) {
    lines.push({ text: 'The machine can reach the internet, and the AI has read your private data in this chat, so this command could send some of it anywhere.', warn: true })
  } else if (r.net) {
    lines.push({ text: 'The machine can reach the internet.' })
  }
  return { message, request: lines }
}

// What a request to make the Linux machine bigger says: each size from and to, the AI's reason,
// and that the machine restarts (and that a disk can't shrink again).
export function growPrompt (r?: AiPromptRequest | null): { message: string; request: { text: string; warn?: boolean }[] } {
  const machine = r?.machine ? ` ${r.machine}` : ''
  const message = `The AI running on your other device wants more room in that computer’s Linux machine${machine}. It restarts before its next command and keeps what you installed.`
  if (!r || r.kind !== 'linuxGrow' || !Array.isArray(r.changes) || !r.changes.length) {
    return { message, request: [{ text: 'The sizes weren’t sent. Deny unless you know what it wants.', warn: true }] }
  }
  const lines: { text: string; warn?: boolean }[] = r.changes.map((c) => ({ text: `${c.what}: ${c.from} → ${c.to}` }))
  if (r.reason) lines.push({ text: `“${r.reason}”` })
  if (r.disk) lines.push({ text: 'The disk can’t shrink again without a Reset.' })
  return { message, request: lines }
}

// The request in a phone prompt: method and URL, then what else it sends, in a few lines.
export function requestLines (r?: AiPromptRequest | null): { text: string; warn?: boolean }[] {
  if (!r || typeof r.url !== 'string' || (!r.url && !r.secrets?.length)) return []
  const url = !r.url ? '(the URL is your secret)' : r.url.length > 300 ? r.url.slice(0, 300) + '…' : r.url
  const lines: { text: string; warn?: boolean }[] = [{ text: r.kind === 'tab' ? `Open ${url}` : `${r.method || 'GET'} ${url}` }]
  if (r.via) lines.push({ text: `From your package ${r.via}` })
  const bodyLength = r.bodyLength || (r.body ? r.body.length : 0)
  if (bodyLength) lines.push({ text: `With a body of ${bodyLength.toLocaleString()} characters` })
  if (Array.isArray(r.headers) && r.headers.length) lines.push({ text: `Headers: ${r.headers.map((h) => h.name).join(', ')}` })
  if (Array.isArray(r.secrets) && r.secrets.length) {
    lines.push({ text: `Sends your ${r.secrets.length > 1 ? 'secrets' : 'secret'} ${r.secrets.join(', ')}`, warn: true })
    for (const d of r.secretDetails || []) {
      if (d.sentAs) lines.push({ text: `${d.name} goes in ${d.sentAs}${d.hosts?.length ? `, only to ${d.hosts.join(', ')}` : ''}`, warn: true })
    }
  }
  return lines
}

// What a removal from Assets says: where, each file (the first ten), and that it can't be undone.
export function deletePrompt (r?: AiPromptRequest | null): { message: string; request: { text: string; warn?: boolean }[] } {
  const files = r && r.kind === 'assetsDelete' && Array.isArray(r.files) ? r.files.map(String) : []
  const where = r?.shared ? `the Assets of ${r.space || 'this Space'}, which everyone in it sees` : 'your Assets'
  const what = files.length === 1 ? 'this file' : files.length ? `these ${files.length} files` : 'files'
  const message = `The AI running on your other device wants to remove ${what} from ${where}. This can’t be undone.`
  if (!files.length) return { message, request: [{ text: 'The files weren’t sent. Deny unless you know which they are.', warn: true }] }
  const lines: { text: string; warn?: boolean }[] = files.slice(0, 10).map((text) => ({ text }))
  if (files.length > 10) lines.push({ text: `and ${files.length - 10} more` })
  return { message, request: lines }
}

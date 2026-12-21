// nomad://chat — chat in a shared Space (ADR-0051): channels, threads, reactions and mentions for
// everyone in the Space, each person shown as the Persona they use there. One to one talk goes
// through the Persona Inbox (ADR-0036), drawn here in the same window.
//
// - Left: the Space (a picker when the person is in more than one shared Space), its channels with
//   unread counts, and its people with who is online. A person opens a direct message.
// - Middle: one channel. Messages group by person; hovering one shows react, reply in thread, edit
//   and delete. Typing @ suggests people. Enter sends, Shift+Enter starts a new line.
// - Right: a thread, when one is open.
// - Everything comes from nomad.spaceChat (bg/web-apis/bg/space-chat.ts); another member's message
//   arrives on watch(). Text is drawn as text: links open in a new tab on a click, nothing loads.
//
// - @Assistant (or @AI) asks the user's own assistant (ADR-0051 amendment). That message is never
//   posted: the question and the answers are a private Assistant Thread in the user's Vault,
//   shown only here, only to them. Asked in a channel it opens on the right like a thread; asked in
//   a thread it sits under that thread. Unlock posts it for everyone (shareAssistant).
//
// Routes: /?space=<key>[&channel=<id>][&thread=<id>]   a channel, and a thread in it
//         /?space=<key>&channel=<id>&ai=<id>             a private Assistant Thread
//         /?space=<key>&dm=<memberId>                    a direct message
//
// Vanilla JS (served as-is, no bundle), styled with the app-stdlib tokens like nomad://messages.

import markdownit from 'nomad://app-stdlib/vendor/markdown-it.js'

const chat = nomad.spaceChat

// The assistant's answers are Markdown, drawn as text: no HTML, no pictures, links open in a tab.
const md = markdownit({ html: false, linkify: true, breaks: false })
md.disable('image')
const linkOpen = md.renderer.rules.link_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet('target', '_blank')
  tokens[idx].attrSet('rel', 'noopener noreferrer')
  return linkOpen(tokens, idx, options, env, self)
}

const state = {
  loading: true,
  error: '',
  spaces: [],
  space: null, // Space key
  ov: null, // nomad.spaceChat.overview()
  channel: 'general',
  thread: null, // root message id
  dm: null, // memberId
  page: null, // { messages, more, newest }
  older: [], // messages loaded with "Show older"
  threadData: null, // { root, replies }
  dmData: null, // nomad.inbox.thread()
  readAtOpen: null, // the read mark when the channel opened, for the "New" line
  drafts: {}, // key -> text
  editing: null, // { id, text }
  picker: null, // { id, anchor } the emoji picker
  mention: null, // { key, start, query, index } @ suggestions for one box
  newChannel: null, // { name, topic, error }
  channelEdit: null, // { name, topic, error }
  showArchived: false,
  typing: { channel: '', thread: '' },
  online: [],
  sending: false,
  // The user's own assistant: their private Assistant Threads in this channel, the one open on
  // the right (`pane`), and the answers being written now, by thread id.
  ai: { threads: [], pane: null, running: {} },
}

init().catch((err) => {
  document.getElementById('app').replaceChildren(
    el('div', { class: 'notice' }, [
      el('div', { class: 'notice-icon' }, [icon('exclamation-triangle')]),
      el('h2', {}, ['Chat failed to start']),
      el('p', {}, [err.message || String(err)]),
    ])
  )
  console.error('[chat] init error:', err)
})

async function init() {
  readRoute()
  state.spaces = await chat.spaces().catch(() => [])
  if (!state.space) {
    const cur = await chat.currentSpace().catch(() => null)
    state.space = state.spaces.find((s) => s.space === cur)?.space || state.spaces[0]?.space || null
    if (state.space) replaceRoute()
  }
  await loadAll()
  state.loading = false
  render()

  const events = chat.watch()
  let t = null
  events.addEventListener('changed', (e) => {
    if (e.space && e.space !== state.space) return refreshSpaces()
    clearTimeout(t)
    t = setTimeout(async () => {
      await loadAll({ keepOlder: true })
      render()
    }, 120)
  })
  events.addEventListener('typing', (e) => {
    if (!e.space || e.space === state.space) updateTyping()
  })
  setInterval(() => {
    if (state.typing.channel || state.typing.thread) updateTyping()
  }, 2000)
  window.addEventListener('focus', () => markRead())
  window.addEventListener('popstate', async () => {
    readRoute()
    await loadAll()
    render()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.picker) state.picker = null
      else if (state.editing) state.editing = null
      else if (state.ai.pane) closeAi()
      else if (state.thread) closeThread()
      else return
      render()
    }
  })
  document.addEventListener('click', (e) => {
    if (state.picker && !e.target.closest('.emoji-picker, .react-btn')) {
      state.picker = null
      render()
    }
  })
  if (window.nomad?.inbox?.watch) {
    nomad.inbox.watch().addEventListener('changed', async () => {
      if (!state.dm) return
      await loadDm()
      render()
    })
  }
}

// Routes
// =

function readRoute() {
  const u = new URL(location.href)
  const space = u.searchParams.get('space')
  if (space && /^[0-9a-f]{64}$/.test(space)) state.space = space
  state.channel = u.searchParams.get('channel') || 'general'
  state.thread = u.searchParams.get('thread') || null
  state.dm = u.searchParams.get('dm') || null
  state.ai.pane = (!state.thread && u.searchParams.get('ai')) || null
}

function routeUrl() {
  const q = new URLSearchParams()
  if (state.space) q.set('space', state.space)
  if (state.dm) q.set('dm', state.dm)
  else {
    if (state.channel && state.channel !== 'general') q.set('channel', state.channel)
    if (state.thread) {
      q.set('channel', state.channel)
      q.set('thread', state.thread)
    } else if (state.ai.pane) {
      q.set('channel', state.channel)
      q.set('ai', state.ai.pane)
    }
  }
  const s = q.toString()
  return '/' + (s ? '?' + s : '')
}

function go() {
  history.pushState({}, '', routeUrl())
}

function replaceRoute() {
  history.replaceState({}, '', routeUrl())
}

// Loading
// =

async function refreshSpaces() {
  state.spaces = await chat.spaces().catch(() => state.spaces)
  render()
}

async function loadAll({ keepOlder = false } = {}) {
  if (!keepOlder) state.older = []
  state.error = ''
  if (!state.space) {
    state.ov = null
    return
  }
  try {
    state.ov = await chat.overview(state.space)
  } catch (e) {
    state.error = e.message || String(e)
    state.ov = null
    return
  }
  if (state.ov.state !== 'ready') return
  const ch = currentChannel()
  if (!ch) state.channel = 'general'
  const opening = state.readAtOpen?.channel !== state.channel
  if (opening) state.readAtOpen = { channel: state.channel, last: currentChannel()?.read || null }
  const jobs = [loadPage(), loadAssistant()]
  if (state.thread) jobs.push(loadThread())
  if (state.dm) jobs.push(loadDm())
  await Promise.all(jobs)
  state.spaces = await chat.spaces().catch(() => state.spaces)
  updateTyping()
  markRead()
}

async function loadPage() {
  try {
    state.page = await chat.messages(state.space, state.channel, { limit: 50 })
  } catch (e) {
    state.page = { messages: [], more: false, newest: null }
    state.error = e.message || String(e)
  }
}

async function loadAssistant() {
  const got = await chat.assistantThreads(state.space, state.channel).catch(() => null)
  if (got) state.ai.threads = got
}

async function loadOlder() {
  const all = [...state.older, ...(state.page?.messages || [])]
  if (!all.length) return
  const got = await chat.messages(state.space, state.channel, { before: all[0].id, limit: 50 })
  state.older = [...got.messages, ...state.older]
  state.olderMore = got.more
  const body = document.querySelector('.chat-body')
  const fromBottom = body ? body.scrollHeight - body.scrollTop : 0
  render()
  const after = document.querySelector('.chat-body')
  if (after) after.scrollTop = after.scrollHeight - fromBottom
}

async function loadThread() {
  try {
    state.threadData = await chat.thread(state.space, state.channel, state.thread)
  } catch {
    state.threadData = null
  }
}

async function loadDm() {
  const p = person(state.dm)
  const persona = state.ov?.persona
  if (!p?.profileUrl || !persona?.id || !window.nomad?.inbox) {
    state.dmData = null
    return
  }
  try {
    state.dmData = await nomad.inbox.thread(persona.id, p.profileUrl)
  } catch (e) {
    state.dmData = { error: e.message || String(e), records: [] }
  }
}

async function updateTyping() {
  if (!state.space || state.ov?.state !== 'ready') return
  const [a, b] = await Promise.all([
    chat.typingNow(state.space, state.channel, null).catch(() => null),
    state.thread ? chat.typingNow(state.space, state.channel, state.thread).catch(() => null) : null,
  ])
  const next = { channel: a?.line || '', thread: b?.line || '' }
  const online = a?.online || []
  const changedOnline = online.join() !== state.online.join()
  state.online = online
  if (next.channel !== state.typing.channel || next.thread !== state.typing.thread) {
    state.typing = next
    for (const [cls, line] of [['.typing-line.main', next.channel], ['.typing-line.side', next.thread]]) {
      const node = document.querySelector(cls)
      if (node) node.textContent = line
    }
  }
  if (changedOnline) render()
}

// Mark what's on screen read, when the person can see it.
function markRead() {
  if (!document.hasFocus() || state.dm || !state.page?.newest) return
  const ch = currentChannel()
  if (ch && ch.read && ch.read >= state.page.newest) return
  chat.markRead(state.space, state.channel, state.page.newest).catch(() => {})
}

// Helpers
// =

function currentChannel() {
  return (state.ov?.channels || []).find((c) => c.id === state.channel) || null
}

function person(memberId) {
  return (state.ov?.people || []).find((p) => p.memberId === memberId) || null
}

function isOnline(memberId) {
  return memberId === state.ov?.memberId || state.online.includes(memberId) || !!person(memberId)?.online
}

function spaceName() {
  return state.ov?.name || state.spaces.find((s) => s.space === state.space)?.name || 'Chat'
}

function initials(name) {
  const s = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, '').trim()
  return (s.split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase()
}

function avatar(memberId, size = '') {
  const p = person(memberId)
  const name = p?.name || 'Someone'
  if (p?.thumbUrl) return el('img', { class: `avatar img ${size}`, src: p.thumbUrl, alt: '', loading: 'lazy' })
  return el('div', { class: `avatar ${size}`, 'aria-hidden': 'true', style: `--hue:${hue(memberId)}` }, [initials(name)])
}

function hue(s) {
  let h = 0
  for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

function timeOf(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function dayOf(iso) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return 'Today'
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

function ago(iso) {
  const ms = Date.now() - new Date(iso).getTime()
  if (ms < 60e3) return 'just now'
  if (ms < 3600e3) return `${Math.floor(ms / 60e3)} min ago`
  if (ms < 86400e3) return `${Math.floor(ms / 3600e3)} h ago`
  return dayOf(iso)
}

function fail(e) {
  alert(e?.message || String(e))
}

// Render
// =

function updateTitle() {
  let item = ''
  if (state.dm) item = person(state.dm)?.name || 'Direct message'
  else if (state.ov?.state === 'ready') {
    const ch = currentChannel()
    item = ch ? `#${ch.name}` : ''
    if (state.thread) item = `Thread · ${item}`
    else if (state.ai.pane) item = `Assistant · ${item}`
  }
  const title = [item, state.space ? spaceName() : '', 'Chat'].filter(Boolean).join(' · ')
  if (document.title !== title) document.title = title
}

function render() {
  const app = document.getElementById('app')
  updateTitle()
  const bodies = [...app.querySelectorAll('.chat-body, .thread-body, .dm-body, .ai-body')].map((b) => ({
    cls: b.className.split(' ')[0],
    atBottom: b.scrollHeight - b.scrollTop - b.clientHeight < 60,
    top: b.scrollTop,
  }))
  const active = document.activeElement
  const focusKey = active?.dataset?.key || null
  const caret = focusKey ? [active.selectionStart, active.selectionEnd] : null
  app.replaceChildren(renderHeader(), el('div', { class: `layout${(state.thread || state.ai.pane) && !state.dm ? ' with-thread' : ''}` }, [renderSidebar(), renderMain(), state.dm ? null : state.thread ? renderThreadPane() : state.ai.pane ? renderAiPane() : null]))
  for (const b of app.querySelectorAll('.chat-body, .thread-body, .dm-body, .ai-body')) {
    const prev = bodies.find((x) => x.cls === b.className.split(' ')[0])
    if (!prev || prev.atBottom) b.scrollTop = b.scrollHeight
    else b.scrollTop = prev.top
  }
  if (focusKey) {
    const node = app.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)
    if (node) {
      node.focus()
      if (caret && node.setSelectionRange) node.setSelectionRange(caret[0], caret[1])
    }
  }
}

function renderHeader() {
  const total = state.spaces.reduce((n, s) => n + (s.unread || 0), 0)
  return el('header', {}, [
    el('div', { class: 'brand' }, [el('img', { src: 'asset:favicon:nomad://chat/', alt: '' }), 'Chat']),
    el('div', { class: 'status' }, [state.loading ? 'Loading…' : total ? `${total > 99 ? '99+' : total} unread` : '']),
    el('div', { class: 'header-actions' }, [
      el('a', { class: 'icon-btn', href: 'nomad://messages', title: 'All your messages', 'aria-label': 'All your messages' }, [icon('inbox')]),
      el('a', { class: 'icon-btn', href: 'nomad://library/personas', title: 'Your Personas', 'aria-label': 'Your Personas' }, [icon('user-circle')]),
      el('a', { class: 'icon-btn', href: 'nomad://library/sharing', title: 'Sharing and members', 'aria-label': 'Sharing and members' }, [icon('user-friends')]),
    ]),
  ])
}

function renderSidebar() {
  const ov = state.ov
  const many = state.spaces.length > 1
  const head = el('div', { class: 'space-head' }, [
    el('span', { class: 'space-dot', style: ov?.color ? `background:${ov.color}` : '' }),
    many
      ? el(
          'select',
          {
            class: 'space-select',
            'aria-label': 'Space',
            title: 'Switch Space',
            onchange: async (e) => {
              state.space = e.target.value
              state.channel = 'general'
              state.thread = null
              state.dm = null
              state.readAtOpen = null
              go()
              await loadAll()
              render()
            },
          },
          state.spaces.map((s) => el('option', { value: s.space, selected: s.space === state.space }, [s.name + (s.unread && s.space !== state.space ? ` (${s.unread > 99 ? '99+' : s.unread})` : '')]))
        )
      : el('span', { class: 'space-name' }, [spaceName()]),
  ])
  if (!ov || ov.state !== 'ready') return el('nav', {}, [state.spaces.length ? head : null])

  const live = ov.channels.filter((c) => !c.archived)
  const archived = ov.channels.filter((c) => c.archived)
  return el('nav', {}, [
    head,
    el('div', { class: 'nav-scroll' }, [
      el('div', { class: 'nav-section' }, [
        el('span', {}, ['Channels']),
        ov.canPost
          ? el('button', { class: 'icon-btn small', title: 'New channel', 'aria-label': 'New channel', onclick: () => { state.newChannel = { name: '', topic: '', error: '' }; render(); document.querySelector('.new-channel input')?.focus() } }, [icon('plus')])
          : null,
      ]),
      state.newChannel ? renderNewChannel() : null,
      ...live.map(renderChannelRow),
      archived.length
        ? el('button', { class: 'nav-more', onclick: () => { state.showArchived = !state.showArchived; render() } }, [
            icon(state.showArchived ? 'chevron-down' : 'chevron-right'),
            ` Archived (${archived.length})`,
          ])
        : null,
      ...(state.showArchived ? archived.map(renderChannelRow) : []),
      el('div', { class: 'nav-section' }, [el('span', {}, ['People'])]),
      ...ov.people.map(renderPersonRow),
    ]),
    renderYou(),
  ])
}

function renderChannelRow(c) {
  const active = !state.dm && state.channel === c.id
  return el(
    'a',
    {
      class: `nav-row${active ? ' active' : ''}${c.unread ? ' unread' : ''}${c.archived ? ' archived' : ''}`,
      href: `/?space=${state.space}&channel=${c.id}`,
      onclick: (e) => {
        e.preventDefault()
        openChannel(c.id)
      },
    },
    [
      el('span', { class: 'hash', 'aria-hidden': 'true' }, ['#']),
      el('span', { class: 'nav-label' }, [c.name]),
      c.unread ? el('span', { class: 'badge', title: `${c.unread > 99 ? '99+' : c.unread} unread`, 'aria-label': `${c.unread} unread` }, [c.unread > 99 ? '99+' : String(c.unread)]) : null,
    ]
  )
}

function renderPersonRow(p) {
  const me = p.memberId === state.ov.memberId
  const active = state.dm === p.memberId
  const canDm = !me && !!p.profileUrl
  return el(
    canDm ? 'a' : 'div',
    {
      class: `nav-row person${active ? ' active' : ''}${canDm ? '' : ' static'}`,
      ...(canDm
        ? {
            href: `/?space=${state.space}&dm=${p.memberId}`,
            title: `Message ${p.name}`,
            onclick: async (e) => {
              e.preventDefault()
              state.dm = p.memberId
              state.thread = null
              go()
              await loadDm()
              render()
            },
          }
        : {}),
    },
    [
      el('span', { class: 'avatar-wrap' }, [avatar(p.memberId, 'tiny'), el('span', { class: `presence${isOnline(p.memberId) ? ' on' : ''}`, title: isOnline(p.memberId) ? 'Online' : 'Away', 'aria-label': isOnline(p.memberId) ? 'Online' : 'Away' })]),
      el('span', { class: 'nav-label' }, [p.name, me ? el('span', { class: 'you' }, [' (you)']) : null]),
      p.role !== 'editor' ? el('span', { class: 'role' }, [p.role === 'owner' ? 'Owner' : 'Viewer']) : null,
    ]
  )
}

function renderYou() {
  const ov = state.ov
  const me = person(ov.memberId)
  const persona = ov.persona
  return el('div', { class: 'you-card' }, [
    avatar(ov.memberId, 'small'),
    el('div', { class: 'you-text' }, [
      el('div', { class: 'you-name' }, [me?.name || 'You']),
      el('div', { class: 'you-sub' }, [
        persona?.title
          ? `Your Persona${persona.label ? ' “' + persona.label + '”' : ''}`
          : 'No Persona for this Space',
      ]),
    ]),
    el('a', { class: 'icon-btn small', href: 'nomad://library/personas', title: 'Change the Persona you chat as', 'aria-label': 'Change the Persona you chat as' }, [icon('exchange-alt')]),
  ])
}

function renderNewChannel() {
  const n = state.newChannel
  const name = el('input', {
    type: 'text',
    placeholder: 'name, like book-club',
    'aria-label': 'Channel name',
    maxlength: '40',
    value: n.name,
    'data-key': 'new-channel-name',
    oninput: (e) => (n.name = e.target.value),
    onkeydown: (e) => {
      if (e.key === 'Enter') createChannel()
      if (e.key === 'Escape') {
        state.newChannel = null
        render()
      }
    },
  })
  const topic = el('input', { type: 'text', placeholder: 'What it’s for (optional)', 'aria-label': 'Topic', maxlength: '200', value: n.topic, 'data-key': 'new-channel-topic', oninput: (e) => (n.topic = e.target.value), onkeydown: (e) => e.key === 'Enter' && createChannel() })
  return el('div', { class: 'new-channel' }, [
    name,
    topic,
    n.error ? el('div', { class: 'form-error' }, [n.error]) : null,
    el('div', { class: 'form-actions' }, [
      el('button', { class: 'btn', onclick: () => { state.newChannel = null; render() } }, ['Cancel']),
      el('button', { class: 'btn primary', onclick: createChannel }, ['Create']),
    ]),
  ])
}

async function createChannel() {
  const n = state.newChannel
  try {
    const ch = await chat.createChannel(state.space, { name: n.name, topic: n.topic })
    state.newChannel = null
    state.ov = await chat.overview(state.space)
    await openChannel(ch.id)
  } catch (e) {
    n.error = e.message || String(e)
    render()
  }
}

async function openChannel(id) {
  state.channel = id
  state.thread = null
  state.ai.pane = null
  state.ai.threads = []
  state.dm = null
  state.editing = null
  state.channelEdit = null
  go()
  await loadAll()
  render()
  document.querySelector('[data-key^="draft:"]')?.focus()
}

function closeThread() {
  state.thread = null
  state.threadData = null
  go()
}

function renderMain() {
  if (state.loading) return el('main', {}, [])
  if (!state.spaces.length && !state.ov?.shared)
    return el('main', {}, [
      notice('comments', 'Chat is for shared Spaces', 'Share a Space with the people you work or live with, and everyone in it can talk here: in channels, in threads, and one to one, each as their own Persona.', [
        el('a', { class: 'btn primary', href: 'nomad://library/sharing' }, ['Share a Space']),
      ]),
    ])
  if (state.error && !state.ov) return el('main', {}, [notice('exclamation-triangle', 'Chat isn’t available', state.error)])
  const ov = state.ov
  if (!ov) return el('main', {}, [])
  if (ov.state === 'unshared')
    return el('main', {}, [
      notice('comments', `${ov.name} isn’t shared`, 'Chat is for shared Spaces. Share this one, or pick another.', [el('a', { class: 'btn primary', href: 'nomad://library/sharing' }, ['Share this Space'])]),
    ])
  if (ov.state === 'none')
    return el('main', {}, [
      ov.canStart
        ? notice('comments', `Start the chat for ${ov.name}`, 'Everyone in this Space can then talk in channels and threads, viewers too. Messages stay among the Space’s members, on their devices.', [
            el('button', { class: 'btn primary', onclick: startChat }, [icon('comments'), ' Start chat']),
          ])
        : notice('hourglass-half', 'No chat here yet', `Someone who can edit ${ov.name} starts its chat. It shows here once they do.`),
    ])
  if (state.dm) return el('main', { class: 'pane' }, [renderDm()])
  return el('main', { class: 'pane' }, [renderChannel()])
}

async function startChat() {
  try {
    state.ov = await chat.start(state.space)
    await loadAll()
    render()
  } catch (e) {
    fail(e)
  }
}

function notice(iconName, title, text, actions = []) {
  return el('div', { class: 'notice' }, [
    el('div', { class: 'notice-icon' }, [icon(iconName)]),
    el('h2', {}, [title]),
    el('p', {}, [text]),
    actions.length ? el('div', { class: 'notice-actions' }, actions) : null,
  ])
}

// A channel
// =

function renderChannel() {
  const ch = currentChannel()
  if (!ch) return notice('hashtag', 'That channel is gone', '')
  const msgs = [...state.older, ...(state.page?.messages || [])]
  const more = state.older.length ? state.olderMore : state.page?.more
  return el('div', { class: 'channel' }, [
    renderChannelHead(ch),
    el('div', { class: 'chat-body' }, [
      more ? el('div', { class: 'older' }, [el('button', { class: 'btn', onclick: loadOlder }, ['Show older messages'])]) : null,
      !more ? renderChannelStart(ch) : null,
      ...renderMessages(withPrivate(msgs, more), { inThread: false, newLine: state.readAtOpen?.channel === ch.id ? state.readAtOpen.last : null }),
    ]),
    el('div', { class: 'typing-line main', 'aria-live': 'polite' }, [state.typing.channel]),
    ch.archived ? el('div', { class: 'composer-note' }, ['This channel is archived. Unarchive it to talk here again.']) : renderComposer(`draft:${ch.id}`, `Message #${ch.name}`, null),
  ])
}

function renderChannelHead(ch) {
  if (state.channelEdit) {
    const e = state.channelEdit
    return el('div', { class: 'channel-head editing' }, [
      el('input', { type: 'text', value: e.name, 'aria-label': 'Channel name', maxlength: '40', disabled: ch.id === 'general', 'data-key': 'edit-name', oninput: (ev) => (e.name = ev.target.value) }),
      el('input', { type: 'text', value: e.topic, 'aria-label': 'Topic', placeholder: 'Topic', maxlength: '200', 'data-key': 'edit-topic', oninput: (ev) => (e.topic = ev.target.value), onkeydown: (ev) => ev.key === 'Enter' && saveChannel() }),
      e.error ? el('div', { class: 'form-error' }, [e.error]) : null,
      el('button', { class: 'btn', onclick: () => { state.channelEdit = null; render() } }, ['Cancel']),
      el('button', { class: 'btn primary', onclick: saveChannel }, ['Save']),
    ])
  }
  const count = state.ov.people.length
  return el('div', { class: 'channel-head' }, [
    el('div', { class: 'channel-title' }, [
      el('div', { class: 'channel-name' }, [el('span', { class: 'hash' }, ['#']), ch.name, ch.archived ? el('span', { class: 'chip' }, ['Archived']) : null]),
      ch.topic ? el('div', { class: 'channel-topic' }, [ch.topic]) : null,
    ]),
    el('div', { class: 'channel-actions' }, [
      el('span', { class: 'members-count', title: `${count} ${count === 1 ? 'person' : 'people'} in ${spaceName()}` }, [icon('user'), ` ${count}`]),
      ch.canChange && state.ov.canPost
        ? el('button', { class: 'icon-btn', title: 'Edit name and topic', 'aria-label': 'Edit name and topic', onclick: () => { state.channelEdit = { name: ch.name, topic: ch.topic || '', error: '' }; render() } }, [icon('pen')])
        : null,
      ch.canArchive && state.ov.canPost
        ? el(
            'button',
            {
              class: 'icon-btn',
              title: ch.archived ? 'Unarchive channel' : 'Archive channel',
              'aria-label': ch.archived ? 'Unarchive channel' : 'Archive channel',
              onclick: () => archiveChannel(ch),
            },
            [icon(ch.archived ? 'box-open' : 'archive')]
          )
        : null,
    ]),
  ])
}

async function saveChannel() {
  const e = state.channelEdit
  const ch = currentChannel()
  try {
    await chat.updateChannel(state.space, { id: ch.id, name: ch.id === 'general' ? null : e.name, topic: e.topic })
    state.channelEdit = null
    await loadAll({ keepOlder: true })
    render()
  } catch (err) {
    e.error = err.message || String(err)
    render()
  }
}

async function archiveChannel(ch) {
  if (!ch.archived && !confirm(`Archive #${ch.name}? Its messages stay, and nobody can post in it until it’s unarchived.`)) return
  try {
    await chat.updateChannel(state.space, { id: ch.id, archived: !ch.archived })
    await loadAll({ keepOlder: true })
    render()
  } catch (e) {
    fail(e)
  }
}

function renderChannelStart(ch) {
  return el('div', { class: 'channel-start' }, [
    el('div', { class: 'start-icon' }, [icon('hashtag')]),
    el('h3', {}, [`This is the start of #${ch.name}`]),
    el('p', {}, [ch.topic || (ch.id === 'general' ? `Everyone in ${spaceName()} is here.` : `A channel in ${spaceName()}.`)]),
    el('p', { class: 'start-note' }, ['Messages stay among the Space’s members, on their own devices. Type @Assistant to ask your own AI: only you see its answer, until you share it.']),
  ])
}

// Messages, grouped: one header (avatar, name, time) per run of one person's messages within a few
// minutes, a line per day, and a "New" line above the first one the person hadn't seen.
function renderMessages(msgs, { inThread, newLine = null, after = null }) {
  const out = []
  let prev = after
  let newShown = false
  for (const m of msgs) {
    if (!prev || dayOf(prev.at) !== dayOf(m.at)) out.push(el('div', { class: 'day' }, [el('span', {}, [dayOf(m.at)])]))
    if (m.privateThread) {
      out.push(renderPrivateItem(m.privateThread))
      prev = { at: m.at, by: null }
      continue
    }
    const isNew = !inThread && newLine !== undefined && !newShown && (newLine === null ? false : m.id > newLine) && m.by !== state.ov.memberId
    if (isNew) {
      newShown = true
      out.push(el('div', { class: 'new-line' }, [el('span', {}, ['New'])]))
    }
    const grouped = !!prev && !isNew && prev.by === m.by && (prev.ai === 'answer') === (m.ai === 'answer') && (prev.ai === 'job') === (m.ai === 'job') && dayOf(prev.at) === dayOf(m.at) && new Date(m.at) - new Date(prev.at) < 5 * 60e3 && !prev.deleted && !m.deleted && !(prev.replies && !inThread)
    out.push(renderMessage(m, { grouped, inThread }))
    prev = m
  }
  return out
}

function renderMessage(m, { grouped, inThread }) {
  const mine = m.by === state.ov.memberId
  const editing = state.editing?.id === m.id
  const answer = m.ai === 'answer'
  // One of the poster's AI Jobs posted it (shared/jobs.mjs postTo): their message, the Job's words.
  const fromJob = m.ai === 'job'
  const canEdit = mine && !m.deleted && state.ov.canPost && !answer
  const canDelete = !m.deleted && state.ov.canPost && (mine || state.ov.role === 'owner')
  const actions =
    m.deleted || editing || !state.ov.canPost
      ? null
      : el('div', { class: 'msg-actions' }, [
          el('button', { class: 'icon-btn small react-btn', title: 'Add a reaction', 'aria-label': 'Add a reaction', onclick: (e) => { e.stopPropagation(); state.picker = state.picker?.id === m.id ? null : { id: m.id }; render() } }, [icon('smile')]),
          !inThread && !m.thread ? el('button', { class: 'icon-btn small', title: 'Reply in thread', 'aria-label': 'Reply in thread', onclick: () => openThread(m.id) }, [icon('comment-dots')]) : null,
          canEdit ? el('button', { class: 'icon-btn small', title: 'Edit message', 'aria-label': 'Edit message', onclick: () => { state.editing = { id: m.id, text: m.text }; render(); document.querySelector(`[data-key="edit:${m.id}"]`)?.focus() } }, [icon('pen')]) : null,
          canDelete ? el('button', { class: 'icon-btn small', title: mine ? 'Delete message' : 'Delete their message', 'aria-label': mine ? 'Delete message' : 'Delete their message', onclick: () => removeMessage(m) }, [icon('trash')]) : null,
        ])
  const body = m.deleted
    ? el('div', { class: 'msg-text deleted' }, ['This message was deleted.'])
    : editing
      ? renderEditBox(m)
      : answer || fromJob
        ? mdNode(m.text, 'msg-text')
        : el('div', { class: 'msg-text' }, [...renderRuns(m.runs || [{ text: m.text }]), m.editedAt ? el('span', { class: 'edited', title: `Edited ${new Date(m.editedAt).toLocaleString()}` }, [' (edited)']) : null])
  const who = m.author || person(m.by)?.name || m.name || 'Someone'
  return el('div', { class: `msg${grouped ? ' grouped' : ''}${mine ? ' mine' : ''}${answer ? ' from-assistant' : ''}`, id: `m-${m.id}` }, [
    el('div', { class: 'msg-gutter' }, [grouped ? el('span', { class: 'msg-time-small', title: new Date(m.at).toLocaleString() }, [timeOf(m.at)]) : answer ? assistantAvatar() : avatar(m.by)]),
    el('div', { class: 'msg-main' }, [
      grouped
        ? null
        : el('div', { class: 'msg-head' }, [
            el('span', { class: 'msg-name' }, [answer ? 'Assistant' : who]),
            answer ? el('span', { class: 'msg-sub' }, [`${mine ? 'your' : who + '’s'} AI, shared by ${mine ? 'you' : who}`]) : null,
            el('span', { class: 'msg-time', title: new Date(m.at).toLocaleString() }, [timeOf(m.at)]),
            m.ai === 'ask' ? el('span', { class: 'chip ai-chip', title: 'Asked the Assistant, then shared' }, [icon('robot'), ' asked the Assistant']) : null,
            fromJob ? el('span', { class: 'chip ai-chip', title: `Posted by ${mine ? 'your' : who + '’s'} AI Job${m.job?.title ? ` “${m.job.title}”` : ''}` }, [icon('robot'), m.job?.title ? ` Job: ${m.job.title}` : ' a Job']) : null,
          ]),
      body,
      m.reactions?.length ? renderReactions(m) : null,
      !inThread && m.replies ? renderReplies(m) : null,
      state.picker?.id === m.id ? renderPicker(m) : null,
    ]),
    actions,
  ])
}

function renderRuns(runs) {
  return runs.map((r) => {
    if (r.link) return el('a', { href: r.link, target: '_blank', rel: 'noopener noreferrer' }, [r.text])
    if (r.mention) return el('span', { class: `mention${r.mention === state.ov.memberId ? ' me' : ''}` }, [r.text])
    return r.text
  })
}

function renderReactions(m) {
  return el(
    'div',
    { class: 'reactions' },
    m.reactions.map((r) => {
      const names = r.by.map((id) => (id === state.ov.memberId ? 'You' : person(id)?.name || 'Someone'))
      const label = `${names.join(', ')} reacted with ${r.emoji}`
      return el(
        'button',
        {
          class: `reaction${r.mine ? ' mine' : ''}`,
          title: label,
          'aria-label': label,
          'aria-pressed': r.mine ? 'true' : 'false',
          disabled: !state.ov.canPost,
          onclick: () => react(m, r.emoji, !r.mine),
        },
        [el('span', { class: 'emoji' }, [r.emoji]), el('span', { class: 'count' }, [String(r.count)])]
      )
    })
  )
}

function renderReplies(m) {
  return el('button', { class: 'replies', onclick: () => openThread(m.id) }, [
    el('span', { class: 'repliers' }, (m.repliers || []).slice(0, 3).map((id) => avatar(id, 'micro'))),
    el('span', { class: 'replies-count' }, [`${m.replies} ${m.replies === 1 ? 'reply' : 'replies'}`]),
    m.lastReplyAt ? el('span', { class: 'replies-when' }, [`Last reply ${ago(m.lastReplyAt)}`]) : null,
  ])
}

function renderPicker(m) {
  const list = state.ov.quickReactions || ['👍', '❤️', '😂', '🎉', '👀', '✅', '🙏', '🔥']
  const more = ['😊', '😮', '😢', '🙌', '💯', '👏', '🤔', '🚀', '⭐', '☕', '🍕', '🌱']
  return el('div', { class: 'emoji-picker', role: 'menu', 'aria-label': 'Reactions' }, [...list, ...more].map((e) =>
    el('button', { class: 'emoji-btn', role: 'menuitem', title: `React with ${e}`, 'aria-label': `React with ${e}`, onclick: () => { state.picker = null; react(m, e, true) } }, [e])
  ))
}

function renderEditBox(m) {
  const box = el('textarea', {
    class: 'edit-box',
    rows: '2',
    maxlength: '4000',
    'aria-label': 'Edit message',
    'data-key': `edit:${m.id}`,
    oninput: (e) => (state.editing.text = e.target.value),
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        saveEdit(m)
      }
    },
  })
  box.value = state.editing.text
  return el('div', { class: 'edit-wrap' }, [
    box,
    el('div', { class: 'form-actions' }, [
      el('span', { class: 'hint' }, ['Enter to save, Escape to cancel']),
      el('button', { class: 'btn', onclick: () => { state.editing = null; render() } }, ['Cancel']),
      el('button', { class: 'btn primary', onclick: () => saveEdit(m) }, ['Save']),
    ]),
  ])
}

async function saveEdit(m) {
  try {
    await chat.edit(state.space, { channel: m.channel, id: m.id, text: state.editing.text })
    state.editing = null
    await reloadVisible()
  } catch (e) {
    fail(e)
  }
}

async function removeMessage(m) {
  const mine = m.by === state.ov.memberId
  if (!confirm(mine ? 'Delete this message for everyone in the Space?' : `Delete ${m.author || 'their'}’s message for everyone in the Space?`)) return
  try {
    await chat.remove(state.space, { channel: m.channel, id: m.id })
    await reloadVisible()
  } catch (e) {
    fail(e)
  }
}

async function react(m, emoji, on) {
  try {
    await chat.react(state.space, { channel: m.channel, id: m.id, emoji, on })
    await reloadVisible()
  } catch (e) {
    fail(e)
  }
}

async function reloadVisible() {
  await Promise.all([loadPage(), loadAssistant(), state.thread ? loadThread() : null])
  render()
}

async function openThread(id) {
  state.thread = id
  state.ai.pane = null
  state.dm = null
  go()
  await loadThread()
  render()
  document.querySelector(`[data-key="draft:${state.channel}:${id}"]`)?.focus()
}

// The composer
// =

function renderComposer(key, placeholder, root) {
  if (!state.ov.canPost)
    return el('div', { class: 'composer-note' }, [
      icon('hourglass-half'),
      ' This device is waiting to be let in to post. It asks on its own, and it’s let in once someone in the Space has a device online.',
    ])
  const box = el('textarea', {
    rows: '1',
    placeholder,
    'aria-label': placeholder,
    maxlength: '4000',
    'data-key': key,
    oninput: (e) => {
      state.drafts[key] = e.target.value
      autosize(e.target)
      suggest(e.target, key)
      const hint = e.target.closest('.composer-wrap')?.querySelector('.composer-hint')
      const priv = toAssistant(key)
      if (hint) hint.hidden = !priv
      // Nobody sees "typing" for a question to the assistant: it is private.
      if (e.target.value.trim() && !priv) chat.typing(state.space, state.channel, root).catch(() => {})
    },
    onkeydown: (e) => {
      if (state.mention?.key === key && mentionKeys(e, key)) return
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        send(key, root)
      }
    },
    onblur: () =>
      setTimeout(() => {
        // A render swaps the box for a new one and focuses that: only a real blur closes the list.
        if (document.activeElement?.dataset?.key === key) return
        if (state.mention?.key === key) {
          state.mention = null
          render()
        }
      }, 150),
  })
  box.value = state.drafts[key] || ''
  requestAnimationFrame(() => autosize(box))
  const inAi = key.startsWith('draft:ai:')
  return el('div', { class: `composer-wrap${inAi ? ' for-ai' : ''}` }, [
    state.mention?.key === key ? renderSuggestions(key) : null,
    inAi ? null : el('div', { class: 'composer-hint', hidden: !toAssistant(key) }, [icon('lock'), ' Only you will see this and the Assistant’s answer. You can share it after.']),
    el('div', { class: 'composer' }, [
      box,
      el('button', { class: 'icon-btn send', title: 'Send', 'aria-label': 'Send', disabled: state.sending, onclick: () => send(key, root) }, [icon('paper-plane')]),
    ]),
  ])
}

function autosize(box) {
  box.style.height = 'auto'
  box.style.height = Math.min(box.scrollHeight, 200) + 'px'
}

async function send(key, root) {
  const text = (state.drafts[key] || '').trim()
  if (!text || state.sending) return
  if (key.startsWith('draft:ai:')) return askAgain(key.slice('draft:ai:'.length), key, text)
  if (asksAssistant(text)) return askAssistant(key, text, root)
  state.sending = true
  try {
    await chat.post(state.space, { channel: state.channel, text, thread: root })
    state.drafts[key] = ''
    state.mention = null
    state.readAtOpen = { channel: state.channel, last: null }
    await reloadVisible()
    for (const b of document.querySelectorAll(root ? '.thread-body' : '.chat-body')) b.scrollTop = b.scrollHeight
  } catch (e) {
    fail(e)
  }
  state.sending = false
}

// @ suggestions: the word being typed right after an @, matched against people's names.
function suggest(box, key) {
  const upto = box.value.slice(0, box.selectionStart)
  const m = /(^|\s)@([\p{L}\p{N}._-]{0,30})$/u.exec(upto)
  const was = state.mention?.key === key
  if (!m) {
    if (was) {
      state.mention = null
      render()
    }
    return
  }
  const query = m[2].toLowerCase()
  const list = matches(query)
  if (!list.length) {
    if (was) {
      state.mention = null
      render()
    }
    return
  }
  state.mention = { key, start: upto.length - m[2].length - 1, query, index: was ? Math.min(state.mention.index, list.length - 1) : 0 }
  render()
}

function matches(query, key = state.mention?.key || '') {
  const people = (state.ov.people || [])
    .filter((p) => p.memberId !== state.ov.memberId)
    .filter((p) => {
      const name = p.name.toLowerCase()
      return name.startsWith(query) || name.split(/\s+/).some((w) => w.startsWith(query))
    })
  // The user's own assistant first, except where they are already talking to it.
  const ai = !key.startsWith('draft:ai:') && ['assistant', 'ai'].some((h) => h.startsWith(query)) ? [{ assistant: true, name: 'Assistant' }] : []
  return [...ai, ...people].slice(0, 6)
}

function mentionKeys(e, key) {
  const list = matches(state.mention.query)
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const n = list.length
    state.mention.index = (state.mention.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
    render()
    return true
  }
  if ((e.key === 'Enter' || e.key === 'Tab') && list[state.mention.index]) {
    e.preventDefault()
    pickMention(key, list[state.mention.index])
    return true
  }
  if (e.key === 'Escape') {
    state.mention = null
    render()
    return true
  }
  return false
}

function pickMention(key, p) {
  const text = state.drafts[key] || ''
  const box = document.querySelector(`[data-key="${CSS.escape(key)}"]`)
  const at = state.mention.start
  const end = box ? box.selectionStart : text.length
  const insert = `@${p.name} `
  state.drafts[key] = text.slice(0, at) + insert + text.slice(end)
  state.mention = null
  render()
  const after = document.querySelector(`[data-key="${CSS.escape(key)}"]`)
  if (after) {
    after.focus()
    after.setSelectionRange(at + insert.length, at + insert.length)
  }
}

function renderSuggestions(key) {
  const list = matches(state.mention.query)
  return el(
    'div',
    { class: 'suggestions', role: 'listbox', 'aria-label': 'People' },
    list.map((p, i) =>
      el('button', { class: `suggestion${i === state.mention.index ? ' active' : ''}`, role: 'option', 'aria-selected': i === state.mention.index ? 'true' : 'false', onmousedown: (e) => { e.preventDefault(); pickMention(key, p) } }, [
        p.assistant ? assistantAvatar('micro') : avatar(p.memberId, 'micro'),
        el('span', {}, [p.name]),
        el('span', { class: 'presence-text' }, [p.assistant ? 'your AI, answers only you' : isOnline(p.memberId) ? 'online' : '']),
      ])
    )
  )
}

// A thread
// =

function renderThreadPane() {
  const t = state.threadData
  const ch = currentChannel()
  const key = `draft:${state.channel}:${state.thread}`
  return el('aside', { class: 'thread-pane' }, [
    el('div', { class: 'thread-head' }, [
      el('div', {}, [el('div', { class: 'thread-title' }, ['Thread']), el('div', { class: 'thread-sub' }, [`#${ch?.name || ''}`])]),
      el('button', { class: 'icon-btn', title: 'Close thread', 'aria-label': 'Close thread', onclick: () => { closeThread(); render() } }, [icon('times')]),
    ]),
    !t
      ? el('div', { class: 'thread-body' }, [el('div', { class: 'empty-small' }, ['That thread is gone.'])])
      : el('div', { class: 'thread-body' }, [
          renderMessage(t.root, { grouped: false, inThread: true }),
          el('div', { class: 'thread-count' }, [t.replies.length ? `${t.replies.length} ${t.replies.length === 1 ? 'reply' : 'replies'}` : 'No replies yet']),
          ...renderMessages(t.replies, { inThread: true, after: { at: t.root.at, by: null } }),
          ...privateThreads().filter((x) => x.thread === state.thread).map(renderPrivateBlock),
        ]),
    el('div', { class: 'typing-line side', 'aria-live': 'polite' }, [state.typing.thread]),
    t && !ch?.archived ? renderComposer(key, 'Reply…', state.thread) : null,
  ])
}

// The user's own assistant (ADR-0051 amendment)
// =

// The same rule as asksAssistant in shared/space-chat.mjs (tests/unit/space-chat.test.js): an
// @Assistant or @AI that isn't the start of a person's name.
function asksAssistant(text) {
  const lower = String(text || '').toLowerCase()
  const names = (state.ov?.people || []).map((p) => String(p.name || '').toLowerCase()).filter(Boolean)
  for (const h of ['assistant', 'ai']) {
    const needle = '@' + h
    let at = lower.indexOf(needle)
    while (at !== -1) {
      const before = at === 0 ? '' : lower.charAt(at - 1)
      const next = lower.charAt(at + needle.length)
      const word = (!before || /\s|[(\[{"'“‘]/.test(before)) && (!next || !/[\p{L}\p{N}_]/u.test(next))
      const person = names.some((n) => n !== h && lower.startsWith('@' + n, at))
      if (word && !person) return true
      at = lower.indexOf(needle, at + 1)
    }
  }
  return false
}

function toAssistant(key) {
  return !key.startsWith('draft:ai:') && asksAssistant(state.drafts[key] || '')
}

// An id that sorts with the channel's messages (shared/space-chat.mjs newMessageId).
function newId() {
  const rand = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('')
  return Date.now().toString(36).padStart(9, '0') + '-' + rand
}

// The Assistant Threads only this person sees: not shared yet.
function privateThreads() {
  return (state.ai.threads || []).filter((t) => !t.shared)
}

function aiThread(id) {
  return (state.ai.threads || []).find((t) => t.id === id) || null
}

// The channel's messages with this person's private threads in their places.
function withPrivate(msgs, more) {
  const first = msgs[0]?.id || ''
  const own = privateThreads()
    .filter((t) => !t.thread && (!more || t.id >= first))
    .map((t) => ({ id: t.id, at: t.turns[0]?.at || new Date().toISOString(), privateThread: t }))
  if (!own.length) return msgs
  return [...msgs, ...own].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function assistantAvatar(size = '') {
  return el('div', { class: `avatar assistant ${size}`, 'aria-hidden': 'true' }, [icon('robot')])
}

function mdNode(text, cls = '') {
  const node = el('div', { class: `md ${cls}` })
  node.innerHTML = md.render(String(text || ''))
  return node
}

function lockChip() {
  return el('span', { class: 'chip private-chip', title: 'Only you can see this' }, [icon('lock'), ' Only you'])
}

// A private thread in the channel: the question, as the person asked it, and how it's going.
function renderPrivateItem(t) {
  const q = t.turns.find((x) => x.role === 'user')
  const answers = t.turns.filter((x) => x.role === 'assistant').length
  const run = state.ai.running[t.id]
  const status = run && run.status !== 'error' ? 'The Assistant is answering…' : run?.status === 'error' ? 'The Assistant couldn’t answer' : answers ? `${answers} ${answers === 1 ? 'answer' : 'answers'} from the Assistant` : 'No answer yet'
  return el('div', { class: `msg mine private${state.ai.pane === t.id ? ' open' : ''}`, id: `ai-${t.id}` }, [
    el('div', { class: 'msg-gutter' }, [avatar(state.ov.memberId)]),
    el('div', { class: 'msg-main' }, [
      el('div', { class: 'msg-head' }, [
        el('span', { class: 'msg-name' }, [person(state.ov.memberId)?.name || 'You']),
        el('span', { class: 'msg-time', title: new Date(q?.at || Date.now()).toLocaleString() }, [timeOf(q?.at || new Date().toISOString())]),
        lockChip(),
      ]),
      el('div', { class: 'msg-text' }, [q?.text || '']),
      el('button', { class: 'replies ai-replies', onclick: () => openAi(t.id) }, [
        assistantAvatar('micro'),
        el('span', { class: 'replies-count' }, [status]),
        el('span', { class: 'replies-when' }, ['Only you can see this']),
      ]),
    ]),
  ])
}

// The questions and answers of one private thread, and the answer being written.
function renderTurns(t) {
  const me = person(state.ov.memberId)
  const out = []
  for (const x of t.turns) {
    if (x.role === 'user') {
      out.push(
        el('div', { class: 'msg mine' }, [
          el('div', { class: 'msg-gutter' }, [avatar(state.ov.memberId)]),
          el('div', { class: 'msg-main' }, [
            el('div', { class: 'msg-head' }, [el('span', { class: 'msg-name' }, [me?.name || 'You']), el('span', { class: 'msg-time', title: new Date(x.at).toLocaleString() }, [timeOf(x.at)])]),
            el('div', { class: 'msg-text' }, [x.text]),
          ]),
        ])
      )
    } else {
      out.push(renderAnswer({ text: x.text, at: x.at, steps: x.steps || [], status: x.stopped ? 'stopped' : 'done' }))
    }
  }
  const run = state.ai.running[t.id]
  if (run) out.push(renderAnswer(run, t.id))
  return out
}

function renderAnswer(a, runningId = null) {
  const live = a.status === 'thinking' || a.status === 'writing'
  const steps = a.steps || []
  return el('div', { class: 'msg from-assistant' }, [
    el('div', { class: 'msg-gutter' }, [assistantAvatar()]),
    el('div', { class: 'msg-main' }, [
      el('div', { class: 'msg-head' }, [
        el('span', { class: 'msg-name' }, ['Assistant']),
        a.at ? el('span', { class: 'msg-time', title: new Date(a.at).toLocaleString() }, [timeOf(a.at)]) : null,
        live ? el('span', { class: 'spinner', 'aria-label': 'Answering' }) : null,
        live && runningId ? el('button', { class: 'icon-btn small stop-btn', title: 'Stop the Assistant', 'aria-label': 'Stop the Assistant', onclick: () => stopAssistant(runningId) }, [icon('stop')]) : null,
      ]),
      steps.length
        ? live
          ? el('div', { class: 'ai-steps' }, steps.slice(-4).map((x) => el('div', { class: `ai-step${x.done ? ' done' : ''}${x.error ? ' failed' : ''}` }, [icon(x.error ? 'times' : x.done ? 'check' : 'circle-notch', x.done || x.error ? '' : 'fa-spin'), ' ', x.label])))
          : el('details', { class: 'ai-steps' }, [
              el('summary', {}, [`${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`]),
              ...steps.map((x) => el('div', { class: `ai-step done${x.error ? ' failed' : ''}` }, [icon(x.error ? 'times' : 'check'), ' ', x.label])),
            ])
        : null,
      a.text ? mdNode(a.text, 'msg-text') : live ? el('div', { class: 'msg-text faint' }, ['Thinking…']) : null,
      a.status === 'stopped' ? el('div', { class: 'faint small' }, ['Stopped.']) : null,
      a.status === 'error' ? el('div', { class: 'form-error', role: 'alert' }, [a.error || 'The Assistant couldn’t answer.']) : null,
    ]),
  ])
}

function privateActions(t, where) {
  const ch = currentChannel()
  const busy = !!state.ai.running[t.id] && state.ai.running[t.id].status !== 'error'
  return [
    state.ov.canPost && !ch?.archived
      ? el('button', { class: 'btn small unlock-btn', title: `Share this with everyone in ${where}`, disabled: busy || !t.turns.some((x) => x.role === 'assistant'), onclick: () => unlockAssistant(t) }, [icon('lock-open'), ' Unlock'])
      : null,
    el('button', { class: 'icon-btn small', title: 'Delete this private thread', 'aria-label': 'Delete this private thread', disabled: busy, onclick: () => deleteAssistant(t) }, [icon('trash')]),
  ]
}

// Asked in a thread: the exchange sits under it, only for this person.
function renderPrivateBlock(t) {
  return el('div', { class: 'ai-block', id: `ai-${t.id}` }, [
    el('div', { class: 'ai-block-head' }, [icon('lock'), el('span', {}, ['Only you can see this']), el('span', { class: 'grow' }), ...privateActions(t, 'this thread')]),
    ...renderTurns(t),
  ])
}

// Asked in a channel: a private thread on the right.
function renderAiPane() {
  const t = aiThread(state.ai.pane)
  const ch = currentChannel()
  return el('aside', { class: 'thread-pane ai-pane' }, [
    el('div', { class: 'thread-head' }, [
      el('div', {}, [
        el('div', { class: 'thread-title' }, [icon('robot'), ' Assistant']),
        el('div', { class: 'thread-sub' }, [icon('lock'), ` Only you can see this · #${ch?.name || ''}`]),
      ]),
      el('div', { class: 'channel-actions' }, [
        ...(t ? privateActions(t, `#${ch?.name || ''}`) : []),
        el('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close', onclick: () => { closeAi(); render() } }, [icon('times')]),
      ]),
    ]),
    !t
      ? el('div', { class: 'thread-body ai-body' }, [el('div', { class: 'empty-small' }, ['That private thread is gone.'])])
      : el('div', { class: 'thread-body ai-body' }, renderTurns(t)),
    t ? renderComposer(`draft:ai:${t.id}`, 'Ask the Assistant more…', null) : null,
  ])
}

async function openAi(id) {
  state.ai.pane = id
  state.thread = null
  state.threadData = null
  state.dm = null
  go()
  render()
  document.querySelector(`[data-key="draft:ai:${CSS.escape(id)}"]`)?.focus()
}

function closeAi() {
  state.ai.pane = null
  go()
}

// @Assistant in a channel: a new private thread, opened on the right. In a thread: the private
// exchange already under it, or a new one.
async function askAssistant(key, text, root) {
  let t = root ? privateThreads().filter((x) => x.thread === root).pop() : null
  if (!t) t = { id: newId(), channel: state.channel, thread: root || null, turns: [], shared: null }
  state.drafts[key] = ''
  state.mention = null
  if (!root) {
    state.ai.pane = t.id
    state.thread = null
    state.threadData = null
    go()
  }
  await runAssistant(t, text)
}

async function askAgain(id, key, text) {
  const t = aiThread(id)
  if (!t) return
  state.drafts[key] = ''
  state.mention = null
  await runAssistant(t, text)
}

async function runAssistant(t, question) {
  if (state.ai.running[t.id] && state.ai.running[t.id].status !== 'error') return
  const space = state.space
  const channel = t.channel
  const turns = [...t.turns, { role: 'user', text: question, at: new Date().toISOString() }]
  let saved
  try {
    saved = await chat.saveAssistant(space, { id: t.id, channel, thread: t.thread, turns })
  } catch (e) {
    return fail(e)
  }
  keepThread(saved)
  const run = { status: 'thinking', text: '', steps: [], at: null, iterator: null }
  state.ai.running[t.id] = run
  render()
  for (const b of document.querySelectorAll(t.thread ? '.thread-body' : '.ai-body')) b.scrollTop = b.scrollHeight

  let frame = 0
  const draw = () => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (state.space === space) render()
    })
  }
  try {
    const prefs = await chat.aiPrefs().catch(() => ({}))
    run.iterator = chat.ask(
      saved.turns.map((x) => ({ role: x.role, content: x.text })),
      {
        space,
        channel,
        thread: t.thread,
        chatId: t.id,
        model: prefs.model || undefined,
        think: prefs.think,
        onToolEvent: (e) => {
          stepOf(run, e)
          draw()
        },
        onReasoning: () => {},
      }
    )
    for (;;) {
      const { value, done } = await run.iterator.next()
      if (done) break
      run.text += value
      run.status = 'writing'
      run.steps = run.steps.map((x) => (x.done ? x : { ...x, done: true }))
      draw()
    }
    if (run.stopped && !run.text) run.text = '_Stopped._'
    const answer = { role: 'assistant', text: run.text || '_No answer._', at: new Date().toISOString(), steps: run.steps.map((x) => ({ label: x.label, ...(x.error ? { error: true } : {}) })), ...(run.stopped ? { stopped: true } : {}) }
    delete state.ai.running[t.id]
    keepThread(await chat.saveAssistant(space, { id: t.id, channel, thread: t.thread, turns: [...saved.turns, answer] }))
  } catch (e) {
    if (run.stopped) {
      delete state.ai.running[t.id]
    } else {
      run.status = 'error'
      run.error = e?.message || String(e)
    }
  }
  render()
}

function stepOf(run, e) {
  if (!e) return
  if (e.phase === 'start' || e.phase === 'note') {
    run.steps = [...run.steps.map((x) => (x.id ? x : { ...x, done: true })), { id: e.phase === 'start' ? e.id : null, label: String(e.summary || e.name || 'Working…').slice(0, 200), done: e.phase === 'note' }]
  } else if (e.phase === 'end') {
    run.steps = run.steps.map((x) => (x.id && x.id === e.id ? { ...x, done: true, error: !!e.error } : x))
  } else if (e.phase === 'detail' && e.summary) {
    run.steps = run.steps.map((x) => (x.id && x.id === e.id ? { ...x, label: String(e.summary).slice(0, 200) } : x))
  }
}

function stopAssistant(id) {
  const run = state.ai.running[id]
  if (!run) return
  run.stopped = true
  run.iterator?.return?.()
}

function keepThread(rec) {
  if (!rec) return
  const rest = (state.ai.threads || []).filter((x) => x.id !== rec.id)
  state.ai.threads = [...rest, rec].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

async function unlockAssistant(t) {
  const ch = currentChannel()
  const where = t.thread ? 'this thread' : `#${ch?.name || 'this channel'}`
  if (!confirm(`Share this with everyone in ${where}? Your question and the Assistant’s answer are posted by you, for the whole Space to see.`)) return
  try {
    const { thread } = await chat.shareAssistant(state.space, t.channel, t.id)
    if (state.ai.pane === t.id) {
      state.ai.pane = null
      state.thread = thread
      go()
    }
    await loadAll({ keepOlder: true })
    render()
  } catch (e) {
    fail(e)
  }
}

async function deleteAssistant(t) {
  if (!confirm('Delete this private thread? Nobody else saw it.')) return
  try {
    await chat.deleteAssistant(state.space, t.channel, t.id)
    state.ai.threads = state.ai.threads.filter((x) => x.id !== t.id)
    delete state.ai.running[t.id]
    if (state.ai.pane === t.id) closeAi()
    render()
  } catch (e) {
    fail(e)
  }
}

// A direct message (the Persona Inbox, ADR-0036)
// =

function renderDm() {
  const p = person(state.dm)
  const persona = state.ov.persona
  if (!p) return notice('user-slash', 'They aren’t in this Space', '')
  const head = el('div', { class: 'channel-head' }, [
    el('div', { class: 'dm-who' }, [
      avatar(p.memberId, 'small'),
      el('div', { class: 'channel-title' }, [
        el('div', { class: 'channel-name' }, [p.name, el('span', { class: `presence-text${isOnline(p.memberId) ? ' on' : ''}` }, [isOnline(p.memberId) ? ' · online' : ''])]),
        el('div', { class: 'channel-topic' }, ['Only the two of you can read this. It goes through your Personas’ Inboxes, not the Space.']),
      ]),
    ]),
    el('div', { class: 'channel-actions' }, [
      persona?.id && p.profileUrl
        ? el('a', { class: 'icon-btn', href: `nomad://messages/?persona=${encodeURIComponent(persona.id)}&with=${encodeURIComponent(p.profileUrl)}`, title: 'Open in Messages', 'aria-label': 'Open in Messages' }, [icon('external-link-alt')])
        : null,
    ]),
  ])
  if (!persona?.id)
    return el('div', { class: 'channel' }, [
      head,
      notice('user-circle', 'Pick a Persona for this Space first', 'Direct messages go from one of your Personas to theirs. Pick the Persona you use in this Space in My Library → Personas.', [el('a', { class: 'btn primary', href: 'nomad://library/personas' }, ['Open Personas'])]),
    ])
  const t = state.dmData
  const records = t?.records || []
  const request = !!t && t.contact !== 'accepted' && t.contact !== 'blocked' && records.some((r) => r.direction === 'in')
  const key = `dm:${p.memberId}`
  return el('div', { class: 'channel' }, [
    head,
    request
      ? el('div', { class: 'request-bar' }, [
          el('span', {}, [`${p.name} wrote to you. Accept to answer them and get a notification for what they send.`]),
          el('button', { class: 'btn primary', onclick: async () => { try { await nomad.inbox.accept(persona.id, p.profileUrl); await loadDm(); render() } catch (e) { fail(e) } } }, ['Accept']),
        ])
      : null,
    el('div', { class: 'dm-body' }, [
      t?.error ? el('div', { class: 'empty-small' }, [t.error]) : null,
      !records.length && !t?.error ? renderDmStart(p) : null,
      ...records.map((r) => renderDmRecord(r, p)),
    ]),
    t?.contact === 'blocked'
      ? el('div', { class: 'composer-note' }, ['You blocked them. Unblock them in Messages to talk again.'])
      : renderDmComposer(key, p, persona),
  ])
}

function renderDmStart(p) {
  return el('div', { class: 'channel-start' }, [
    avatar(p.memberId, 'big'),
    el('h3', {}, [p.name]),
    el('p', {}, ['This is the start of your direct messages. They’re sealed so only your devices and theirs can open them.']),
  ])
}

function renderDmRecord(r, p) {
  const out = r.direction === 'out'
  const by = out ? state.ov.memberId : p.memberId
  let status = ''
  if (out && r.status === 'queued') status = r.attempts ? 'Not delivered yet, trying again' : 'Sending…'
  else if (out && r.status === 'failed') status = 'Not delivered'
  return el('div', { class: 'msg' }, [
    el('div', { class: 'msg-gutter' }, [avatar(by)]),
    el('div', { class: 'msg-main' }, [
      el('div', { class: 'msg-head' }, [
        el('span', { class: 'msg-name' }, [out ? person(state.ov.memberId)?.name || 'You' : p.name]),
        el('span', { class: 'msg-time' }, [timeOf(r.message.createdAt)]),
        status ? el('span', { class: 'msg-status' }, [status]) : null,
      ]),
      el('div', { class: 'msg-text' }, linkRuns(r.message.text || '')),
    ]),
  ])
}

function linkRuns(text) {
  const out = []
  const re = /\b(?:https?|hyper):\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi
  let at = 0
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push(text.slice(at, m.index))
    out.push(el('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, [m[0]]))
    at = m.index + m[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}

function renderDmComposer(key, p, persona) {
  const box = el('textarea', {
    rows: '1',
    placeholder: `Message ${p.name}`,
    'aria-label': `Message ${p.name}`,
    maxlength: '8000',
    'data-key': key,
    oninput: (e) => {
      state.drafts[key] = e.target.value
      autosize(e.target)
    },
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        sendDm(key, p, persona)
      }
    },
  })
  box.value = state.drafts[key] || ''
  return el('div', { class: 'composer-wrap' }, [
    el('div', { class: 'composer' }, [
      box,
      el('button', { class: 'icon-btn send', title: 'Send', 'aria-label': 'Send', disabled: state.sending, onclick: () => sendDm(key, p, persona) }, [icon('paper-plane')]),
    ]),
  ])
}

async function sendDm(key, p, persona) {
  const text = (state.drafts[key] || '').trim()
  if (!text || state.sending) return
  state.sending = true
  try {
    const last = [...(state.dmData?.records || [])].reverse().find((r) => r.direction === 'in')
    await nomad.inbox.send({ personaId: persona.id, to: p.profileUrl, text, inReplyTo: last?.message.id, link: p.messageLink || undefined })
    state.drafts[key] = ''
    await loadDm()
    render()
  } catch (e) {
    fail(e)
  }
  state.sending = false
}

// DOM
// =

function icon(name, cls = '') {
  return el('span', { class: `fas fa-fw fa-${name}${cls ? ' ' + cls : ''}`, 'aria-hidden': 'true' })
}

function el(tag, attrs, children) {
  const node = document.createElement(tag)
  for (const k in attrs || {}) {
    const v = attrs[k]
    if (k === 'class') node.className = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (k === 'value') node.value = v
    else if (v === true) node.setAttribute(k, '')
    else if (v != null && v !== false) node.setAttribute(k, v)
  }
  for (const c of children || []) if (c != null && c !== false) node.append(c)
  return node
}

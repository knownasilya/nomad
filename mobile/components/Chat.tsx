import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Modal, View, Text, ScrollView, TextInput, Pressable, ActivityIndicator, Alert, Image, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import { useTheme, radius, space, type Theme } from '../lib/theme'
import type { Backend, ChatSpace, ChatOverview, ChatChannel, ChatPerson, ChatMessage, ChatPage, ChatThread, ChatTyping } from '../lib/useBackend'
import { chatRows, timeLabel, mentionQuery, mentionMatches, insertMention, initials, repliesLabel, unreadLabel } from '../lib/chatView'
import { ListSection, ListRow, ListEmpty } from './List'
import ActionSheet, { type SheetAction } from './ActionSheet'
import LinkPhone from './LinkPhone'
import ScreenHeader from './ScreenHeader'
import IconButton from './IconButton'
import Icon from './Icon'
import KeyboardInset from './KeyboardInset'
import { showLabel } from '../lib/tooltip'
import ToastHost from './ToastHost'

export interface ChatAt { space?: string; channel?: string; thread?: string }

interface Props {
  visible: boolean
  onClose: () => void
  apps: Backend['apps']
  onVaultChange: Backend['onVaultChange']
  onChatEvent: Backend['onChatEvent']
  onOpenDevices: () => void
  onOpenMessages: () => void // direct messages are Persona Inbox Conversations (ADR-0036)
  onMessagePerson: (link: string) => void // a member's message link: write to their Persona
  onOpenUrl: (url: string) => void
  activeSpace: string | null // the Space the browser is in: its chat opens first
  openAt?: ChatAt // a tapped notification
  onLooking?: (at: ChatAt | null) => void // what's on screen, so it doesn't notify
}

type View_ =
  | { kind: 'home' }
  | { kind: 'channel'; channel: string }
  | { kind: 'thread'; channel: string; id: string }

// The phone's Chat in a shared Space (ADR-0051 §9): the same channels, threads, reactions and
// mentions as nomad://chat on the computer, through the phone's backend (backend/lib/space-chat.mjs).
// Each person shows as the Persona their Space uses. Starting a chat, making channels and asking
// the Assistant stay on the computer.
export default function Chat ({ visible, onClose, apps, onVaultChange, onChatEvent, onOpenDevices, onOpenMessages, onMessagePerson, onOpenUrl, activeSpace, openAt, onLooking }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const appsRef = useRef(apps)
  appsRef.current = apps
  const call = useCallback(((app, action, args) => appsRef.current(app, action, args)) as Backend['apps'], [])

  const [spaces, setSpaces] = useState<ChatSpace[] | null>(null)
  const [noVault, setNoVault] = useState(false)
  const [error, setError] = useState('')
  const [spaceKey, setSpaceKey] = useState<string | null>(null)
  const [ov, setOv] = useState<ChatOverview | null>(null)
  const [view, setView] = useState<View_>({ kind: 'home' })
  const [page, setPage] = useState<ChatPage | null>(null)
  const [older, setOlder] = useState<ChatMessage[]>([])
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [thread, setThread] = useState<ChatThread | null>(null)
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<ChatMessage | null>(null)
  const [sending, setSending] = useState(false)
  const [typing, setTyping] = useState<ChatTyping | null>(null)
  const [sheet, setSheet] = useState<{ kind: 'message'; msg: ChatMessage } | { kind: 'spaces' } | { kind: 'people' } | null>(null)
  const [kb, setKb] = useState(0)
  const scrollRef = useRef<ScrollView>(null)
  const stickToEnd = useRef(true)

  const channels = (ov?.channels || []).filter((c) => !c.archived)
  const people = ov?.people || []
  const me = ov?.memberId || null
  const channelOf = (id: string): ChatChannel | undefined => ov?.channels?.find((c) => c.id === id)
  const personOf = (id: string): ChatPerson | undefined => people.find((p) => p.memberId === id)

  // Loading
  // =

  const loadSpaces = useCallback(async () => {
    const res = await call<ChatSpace[]>('chat', 'spaces', {})
    if (res.noVault) { setNoVault(true); setSpaces(null); return null }
    setNoVault(false)
    if (!res.ok || !res.value) { setError(res.message || 'Couldn’t load your chats'); return null }
    setSpaces(res.value)
    return res.value
  }, [call])

  const loadOverview = useCallback(async (key: string) => {
    const res = await call<ChatOverview>('chat', 'overview', { space: key })
    if (!res.ok || !res.value) { setError(res.message || 'Couldn’t open this chat'); return }
    setError('')
    setOv(res.value)
  }, [call])

  const loadChannel = useCallback(async (key: string, channel: string) => {
    const res = await call<ChatPage>('chat', 'messages', { space: key, channel })
    if (!res.ok || !res.value) { setError(res.message || 'Couldn’t load the messages'); return }
    setPage(res.value)
    if (res.value.newest) call('chat', 'markRead', { space: key, channel, id: res.value.newest })
  }, [call])

  const loadThread = useCallback(async (key: string, channel: string, id: string) => {
    const res = await call<ChatThread | null>('chat', 'thread', { space: key, channel, id })
    if (!res.ok) { setError(res.message || 'Couldn’t open that thread'); return }
    if (!res.value) { setThread(null); setError('That thread is gone'); return }
    setThread(res.value)
    const last = res.value.replies[res.value.replies.length - 1] || res.value.root
    call('chat', 'markRead', { space: key, channel, id: last.id })
  }, [call])

  const loadTyping = useCallback(async () => {
    if (!spaceKey || view.kind === 'home') { setTyping(null); return }
    const res = await call<ChatTyping>('chat', 'typingNow', { space: spaceKey, channel: view.channel, thread: view.kind === 'thread' ? view.id : null })
    if (res.ok && res.value) setTyping(res.value)
  }, [call, spaceKey, view])

  // Opening: a notification's channel or thread, else the browser's Space when it's shared, else
  // the first shared Space.
  useEffect(() => {
    if (!visible) {
      setView({ kind: 'home' }); setPage(null); setOlder([]); setThread(null); setDraft(''); setEditing(null)
      return
    }
    let gone = false
    loadSpaces().then((list) => {
      if (gone || !list) return
      const want = openAt?.space && list.some((x) => x.space === openAt.space)
        ? openAt.space
        : activeSpace && list.some((x) => x.space === activeSpace) ? activeSpace : list[0]?.space || null
      setSpaceKey(want)
      if (openAt?.space === want && openAt?.channel) {
        setView(openAt.thread ? { kind: 'thread', channel: openAt.channel, id: openAt.thread } : { kind: 'channel', channel: openAt.channel })
      }
    })
    return () => { gone = true }
  }, [visible, openAt, activeSpace, loadSpaces])

  useEffect(() => {
    if (visible && spaceKey) loadOverview(spaceKey)
    else setOv(null)
  }, [visible, spaceKey, loadOverview])

  useEffect(() => {
    if (!visible || !spaceKey) return
    stickToEnd.current = true
    setOlder([])
    if (view.kind === 'channel') { setThread(null); loadChannel(spaceKey, view.channel) }
    if (view.kind === 'thread') loadThread(spaceKey, view.channel, view.id)
    loadTyping()
  }, [visible, spaceKey, view, loadChannel, loadThread, loadTyping])

  // Live: a change in this Space's chat (here, or from another Device) reloads what's open.
  useEffect(() => {
    if (!visible) return
    const stopChat = onChatEvent((e) => {
      if (e.space !== spaceKey) {
        if (e.kind === 'changed') loadSpaces()
        return
      }
      if (e.kind === 'typing') { loadTyping(); return }
      loadOverview(e.space)
      if (view.kind === 'channel') loadChannel(e.space, view.channel)
      if (view.kind === 'thread') loadThread(e.space, view.channel, view.id)
    })
    const stopVault = onVaultChange(() => { loadSpaces(); if (spaceKey) loadOverview(spaceKey) })
    return () => { stopChat(); stopVault() }
  }, [visible, spaceKey, view, onChatEvent, onVaultChange, loadSpaces, loadOverview, loadChannel, loadThread, loadTyping])

  // Someone's "typing" frame lasts a few seconds: look again until it's gone.
  useEffect(() => {
    if (!typing?.names.length) return
    const timer = setTimeout(loadTyping, 3000)
    return () => clearTimeout(timer)
  }, [typing, loadTyping])

  useEffect(() => {
    if (!onLooking) return
    onLooking(visible && spaceKey && view.kind !== 'home' ? { space: spaceKey, channel: view.channel, thread: view.kind === 'thread' ? view.id : undefined } : null)
  }, [visible, spaceKey, view, onLooking])

  // Acting
  // =

  const back = () => {
    if (editing) { setEditing(null); setDraft(''); return }
    if (view.kind === 'thread') { setView({ kind: 'channel', channel: view.channel }); return }
    if (view.kind === 'channel') { setView({ kind: 'home' }); setDraft(''); return }
    onClose()
  }

  const reload = () => {
    if (!spaceKey) return
    loadOverview(spaceKey)
    if (view.kind === 'channel') loadChannel(spaceKey, view.channel)
    if (view.kind === 'thread') loadThread(spaceKey, view.channel, view.id)
  }

  const onDraft = (text: string) => {
    setDraft(text)
    if (spaceKey && view.kind !== 'home' && text.trim() && !editing) {
      call('chat', 'typing', { space: spaceKey, channel: view.channel, thread: view.kind === 'thread' ? view.id : null })
    }
  }

  const send = async () => {
    const text = draft.trim()
    if (!text || sending || !spaceKey || view.kind === 'home') return
    setSending(true)
    const res = editing
      ? await call('chat', 'edit', { space: spaceKey, channel: editing.channel, id: editing.id, text })
      : await call('chat', 'post', { space: spaceKey, channel: view.channel, text, thread: view.kind === 'thread' ? view.id : null })
    setSending(false)
    if (!res.ok) { Alert.alert(editing ? 'Couldn’t save it' : 'Couldn’t send it', res.message || 'Unknown error'); return }
    setDraft('')
    setEditing(null)
    stickToEnd.current = true
    reload()
  }

  const react = async (msg: ChatMessage, emoji: string) => {
    if (!spaceKey) return
    const res = await call('chat', 'react', { space: spaceKey, channel: msg.channel, id: msg.id, emoji })
    if (!res.ok) { Alert.alert('Couldn’t react', res.message || 'Unknown error'); return }
    reload()
  }

  const remove = (msg: ChatMessage) => {
    Alert.alert('Delete this message?', 'It goes for everyone in the Space.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          const res = await call('chat', 'remove', { space: spaceKey, channel: msg.channel, id: msg.id })
          if (!res.ok) Alert.alert('Couldn’t delete it', res.message || 'Unknown error')
          else reload()
        }
      }
    ])
  }

  const loadEarlier = async () => {
    if (!spaceKey || view.kind !== 'channel' || loadingOlder) return
    const first = older[0] || page?.messages[0]
    if (!first) return
    setLoadingOlder(true)
    stickToEnd.current = false
    const res = await call<ChatPage>('chat', 'messages', { space: spaceKey, channel: view.channel, before: first.id })
    setLoadingOlder(false)
    if (res.ok && res.value) {
      setOlder((prev) => [...res.value!.messages, ...prev])
      if (!res.value.more) setPage((p) => (p ? { ...p, more: false } : p))
    }
  }

  // Drawing
  // =

  const space_ = spaces?.find((x) => x.space === spaceKey) || null
  const canPost = !!ov?.canPost
  const ownMsg = (m: ChatMessage) => !!me && m.by === me
  const canDelete = (m: ChatMessage) => !m.deleted && (ownMsg(m) || ov?.role === 'owner')
  const canEdit = (m: ChatMessage) => !m.deleted && ownMsg(m) && m.ai !== 'answer'

  const header = () => {
    if (view.kind === 'thread') {
      return <ScreenHeader title='Thread' subtitle={`#${channelOf(view.channel)?.name || 'general'} · ${space_?.name || ''}`} onBack={back} />
    }
    if (view.kind === 'channel') {
      const ch = channelOf(view.channel)
      return (
        <ScreenHeader
          title={`#${ch?.name || 'general'}`}
          subtitle={ch?.topic || space_?.name}
          onBack={back}
          actions={[{ icon: 'users', label: 'People', onPress: () => setSheet({ kind: 'people' }) }]}
        />
      )
    }
    return (
      <ScreenHeader
        title={space_ ? space_.name : 'Chat'}
        subtitle={space_ ? 'Chat' : undefined}
        onBack={onClose}
        actions={[
          ...(spaces && spaces.length > 1 ? [{ icon: 'exchange-alt' as const, label: 'Other Spaces', onPress: () => setSheet({ kind: 'spaces' }) }] : []),
          ...(ov?.state === 'ready' ? [{ icon: 'users' as const, label: 'People', onPress: () => setSheet({ kind: 'people' }) }] : [])
        ]}
      />
    )
  }

  const avatar = (by: string, name: string, small = false) => {
    const p = personOf(by)
    const size = small ? s.avatarSmall : s.avatar
    return p?.picture
      ? <Image source={{ uri: p.picture }} style={[size, s.avatarImg]} accessibilityIgnoresInvertColors />
      : <View style={[size, s.avatarBlank]}><Text style={s.avatarText}>{initials(name)}</Text></View>
  }

  const messageBody = (m: ChatMessage) => {
    if (m.deleted) return <Text style={s.deleted}>This message was deleted.</Text>
    return (
      <Text style={s.text} selectable>
        {m.runs.map((r, i) => r.mention
          ? <Text key={i} style={[s.mention, r.mention === me && s.mentionMe]}>{r.text}</Text>
          : r.link
            ? <Text key={i} style={s.link} onPress={() => onOpenUrl(r.link!)}>{r.text}</Text>
            : r.text)}
        {m.editedAt ? <Text style={s.edited}> (edited)</Text> : null}
      </Text>
    )
  }

  const reactions = (m: ChatMessage) => {
    if (!m.reactions?.length) return null
    return (
      <View style={s.reactions}>
        {m.reactions.map((r) => (
          <Pressable
            key={r.emoji}
            style={[s.reaction, r.mine && s.reactionMine]}
            onPress={() => canPost && react(m, r.emoji)}
            onLongPress={() => showLabel(`${r.emoji} ${r.by.map((id) => personOf(id)?.name || 'Someone').join(', ')}`)}
            accessibilityRole='button'
            accessibilityLabel={`${r.emoji} ${r.count}, ${r.by.map((id) => personOf(id)?.name || 'Someone').join(', ')}${r.mine ? '. Tap to take yours back' : ''}`}
          >
            <Text style={s.reactionText}>{r.emoji} {r.count}</Text>
          </Pressable>
        ))}
      </View>
    )
  }

  const messageRow = (row: { msg: ChatMessage; head: boolean; day: string | null }, inThread: boolean) => {
    const m = row.msg
    const name = m.author || 'Someone'
    return (
      <View key={m.id}>
        {row.day ? <View style={s.dayLine}><View style={s.dayRule} /><Text style={s.dayText}>{row.day}</Text><View style={s.dayRule} /></View> : null}
        <Pressable
          style={({ pressed }) => [s.msg, row.head && s.msgHead, pressed && s.msgPressed]}
          onLongPress={() => !m.deleted && setSheet({ kind: 'message', msg: m })}
          delayLongPress={350}
          accessibilityHint='Touch and hold for reactions and more'
        >
          <View style={s.gutter}>{row.head ? avatar(m.by, name) : null}</View>
          <View style={s.msgBody}>
            {row.head ? (
              <View style={s.msgMeta}>
                <Text style={s.author} numberOfLines={1}>{name}</Text>
                {m.ai ? <View style={s.aiTag}><Icon name='robot' size={10} color={t.accent} /><Text style={s.aiTagText}>{m.ai === 'answer' ? 'Assistant' : m.ai === 'job' ? (m.job?.title ? `Job: ${m.job.title}` : 'A Job') : 'Asked the Assistant'}</Text></View> : null}
                <Text style={s.time}>{timeLabel(m.at)}</Text>
              </View>
            ) : null}
            {messageBody(m)}
            {reactions(m)}
            {!inThread && m.replies ? (
              <Pressable style={s.replies} onPress={() => setView({ kind: 'thread', channel: m.channel, id: m.id })} accessibilityRole='button'>
                <View style={s.repliers}>{(m.repliers || []).slice(0, 3).map((id) => <View key={id}>{avatar(id, personOf(id)?.name || '?', true)}</View>)}</View>
                <Text style={s.repliesText}>{repliesLabel(m.replies)}</Text>
                {m.lastReplyAt ? <Text style={s.time}>{timeLabel(m.lastReplyAt)}</Text> : null}
              </Pressable>
            ) : null}
          </View>
        </Pressable>
      </View>
    )
  }

  const typingLine = typing?.line ? <Text style={s.typing} numberOfLines={1}>{typing.line}</Text> : null

  const suggestions = () => {
    const q = mentionQuery(draft)
    if (!q) return null
    const list = mentionMatches(people, q.query, me)
    if (!list.length) return null
    return (
      <ScrollView horizontal style={s.suggest} contentContainerStyle={s.suggestRow} keyboardShouldPersistTaps='always'>
        {list.map((p) => (
          <Pressable key={p.memberId} style={s.suggestChip} onPress={() => setDraft((d) => insertMention(d, p.name))} accessibilityRole='button' accessibilityLabel={`Mention ${p.name}`}>
            {avatar(p.memberId, p.name, true)}
            <Text style={s.suggestText}>{p.name}</Text>
          </Pressable>
        ))}
      </ScrollView>
    )
  }

  const composer = (placeholder: string) => {
    if (!canPost) {
      return (
        <View style={s.cantPost}>
          <Icon name='hourglass-half' size={14} color={t.textMuted} />
          <Text style={s.cantPostText}>This phone asked to post here. One of your computers, or someone in the Space, lets it in when they’re online.</Text>
        </View>
      )
    }
    return (
      <View style={{ marginBottom: kb }}>
        {suggestions()}
        {editing ? (
          <View style={s.editingBar}>
            <Icon name='pen' size={12} color={t.accent} />
            <Text style={s.editingText}>Editing your message</Text>
            <IconButton icon='times' label='Cancel editing' size={14} onPress={() => { setEditing(null); setDraft('') }} />
          </View>
        ) : null}
        <View style={s.composer}>
          <TextInput
            style={s.input}
            value={draft}
            onChangeText={onDraft}
            placeholder={placeholder}
            placeholderTextColor={t.textMuted}
            multiline
            maxLength={4000}
            accessibilityLabel='Message'
          />
          <IconButton icon={editing ? 'check' : 'paper-plane'} label={editing ? 'Save' : 'Send'} onPress={send} disabled={sending || !draft.trim()} color={t.accent} />
        </View>
      </View>
    )
  }

  const messageList = (list: ChatMessage[], inThread: boolean, top?: ReactNode) => (
    <ScrollView
      ref={scrollRef}
      style={s.fill}
      contentContainerStyle={s.list}
      onContentSizeChange={() => { if (stickToEnd.current) scrollRef.current?.scrollToEnd({ animated: false }) }}
      onScrollBeginDrag={() => { stickToEnd.current = false }}
      keyboardShouldPersistTaps='handled'
    >
      {top}
      {chatRows(list).map((row) => messageRow(row, inThread))}
    </ScrollView>
  )

  const body = () => {
    if (noVault) return <LinkPhone what='Chat' onOpenDevices={onOpenDevices} />
    if (!spaces) return error ? <Text style={s.errText}>{error}</Text> : <View style={s.center}><ActivityIndicator color={t.accent} /></View>
    if (!spaces.length) {
      return (
        <ScrollView contentContainerStyle={s.page}>
          <ListSection footer='Each shared Space has a chat for everyone in it. Share a Space from My Library → Sharing on your computer, or join one from the Space switcher.'>
            <ListEmpty text='You aren’t in a shared Space yet.' />
          </ListSection>
        </ScrollView>
      )
    }
    if (!ov) return error ? <Text style={s.errText}>{error}</Text> : <View style={s.center}><ActivityIndicator color={t.accent} /></View>
    if (ov.state !== 'ready') {
      return (
        <ScrollView contentContainerStyle={s.page}>
          <ListSection footer='Someone who can edit this Space starts its chat from Chat on their computer. It shows up here once it syncs.'>
            <ListEmpty text={`${ov.name} has no chat yet.`} />
          </ListSection>
        </ScrollView>
      )
    }
    if (view.kind === 'channel') {
      if (!page) return <View style={s.center}><ActivityIndicator color={t.accent} /></View>
      const list = [...older, ...page.messages]
      const ch = channelOf(view.channel)
      const top = page.more
        ? <Pressable style={s.earlier} onPress={loadEarlier} accessibilityRole='button'>{loadingOlder ? <ActivityIndicator color={t.accent} /> : <Text style={s.earlierText}>Show earlier messages</Text>}</Pressable>
        : <View style={s.channelStart}><Text style={s.channelStartTitle}>#{ch?.name || 'general'}</Text><Text style={s.hint}>{ch?.topic || `The start of #${ch?.name || 'general'} in ${ov.name}.`}</Text></View>
      return (
        <View style={s.fill}>
          {messageList(list, false, top)}
          {typingLine}
          {composer(`Message #${ch?.name || 'general'}`)}
        </View>
      )
    }
    if (view.kind === 'thread') {
      if (!thread) return error ? <Text style={s.errText}>{error}</Text> : <View style={s.center}><ActivityIndicator color={t.accent} /></View>
      const n = thread.replies.length
      const sep = <View style={s.threadSep}><Text style={s.hint}>{n ? repliesLabel(n) : 'No replies yet'}</Text><View style={s.dayRule} /></View>
      return (
        <View style={s.fill}>
          <ScrollView
            ref={scrollRef}
            style={s.fill}
            contentContainerStyle={s.list}
            onContentSizeChange={() => { if (stickToEnd.current) scrollRef.current?.scrollToEnd({ animated: false }) }}
            onScrollBeginDrag={() => { stickToEnd.current = false }}
          >
            {messageRow({ msg: thread.root, head: true, day: null }, true)}
            {sep}
            {chatRows(thread.replies).map((row) => messageRow({ ...row, day: null }, true))}
          </ScrollView>
          {typingLine}
          {composer('Reply in thread')}
        </View>
      )
    }
    return (
      <ScrollView contentContainerStyle={s.page}>
        <ListSection title='Channels'>
          {channels.length === 0 ? <ListEmpty text='No channels yet.' /> : channels.map((c, i) => (
            <ListRow
              key={c.id}
              title={`# ${c.name}`}
              subtitle={c.topic || undefined}
              divider={i > 0}
              right={c.unread ? <View style={s.badge}><Text style={s.badgeText}>{unreadLabel(c.unread)}</Text></View> : undefined}
              accessibilityLabel={`${c.name}${c.unread ? `, ${c.unread} unread` : ''}`}
              onPress={() => setView({ kind: 'channel', channel: c.id })}
            />
          ))}
        </ListSection>
        <ListSection title='Direct messages' footer='Direct messages go between Personas, so they’re in Messages.'>
          <ListRow title='Open Messages' icon='comments' chevron onPress={onOpenMessages} />
        </ListSection>
        {!canPost ? <Text style={s.hint}>This phone can read this chat. It asked to post here, and can once one of your computers, or someone in the Space, is online.</Text> : null}
        <Text style={s.hint}>Starting channels and asking the Assistant are on your computer for now.</Text>
      </ScrollView>
    )
  }

  const sheetProps = (): { title?: string; subtitle?: string; groups: SheetAction[][]; header?: ReactNode } | null => {
    if (!sheet) return null
    if (sheet.kind === 'spaces') {
      return {
        title: 'Chats',
        groups: [(spaces || []).map((x): SheetAction => ({
          label: x.unread ? `${x.name} (${unreadLabel(x.unread)})` : x.name,
          icon: 'hashtag',
          active: x.space === spaceKey,
          onPress: () => { setSpaceKey(x.space); setView({ kind: 'home' }); setOv(null) }
        }))]
      }
    }
    if (sheet.kind === 'people') {
      return {
        title: `People in ${ov?.name || 'this Space'}`,
        groups: [people.map((p): SheetAction => ({
          label: `${p.name}${p.memberId === me ? ' (you)' : ''}${p.online ? ' · online' : ''}`,
          icon: p.online ? 'circle' : 'user',
          active: p.online,
          disabled: !p.messageLink || p.memberId === me,
          onPress: () => { if (p.messageLink) onMessagePerson(p.messageLink) }
        }))]
      }
    }
    const m = sheet.msg
    const quick = ov?.quickReactions || []
    return {
      title: m.author,
      subtitle: m.text.length > 80 ? m.text.slice(0, 79) + '…' : m.text,
      header: canPost
        ? (
          <View style={s.quickRow}>
            {quick.map((e) => (
              <Pressable
                key={e}
                style={[s.quickBtn, m.reactions?.some((r) => r.emoji === e && r.mine) && s.reactionMine]}
                onPress={() => { setSheet(null); react(m, e) }}
                onLongPress={() => showLabel(`React with ${e}`)}
                accessibilityRole='button'
                accessibilityLabel={`React with ${e}`}
              >
                <Text style={s.quickText}>{e}</Text>
              </Pressable>
            ))}
          </View>
          )
        : undefined,
      groups: [
        [
          { label: 'Reply in thread', icon: 'reply', hidden: view.kind === 'thread' || !!m.thread, onPress: () => setView({ kind: 'thread', channel: m.channel, id: m.id }) },
          { label: 'Copy text', icon: 'copy', onPress: () => { Clipboard.setStringAsync(m.text) } }
        ],
        [
          { label: 'Edit', icon: 'pen', hidden: !canPost || !canEdit(m), onPress: () => { setEditing(m); setDraft(m.text) } },
          { label: 'Delete', icon: 'trash', destructive: true, hidden: !canPost || !canDelete(m), onPress: () => remove(m) }
        ]
      ]
    }
  }
  const sp = sheetProps()

  return (
    <Modal visible={visible} animationType='slide' onRequestClose={back} presentationStyle='fullScreen'>
      <SafeAreaView style={s.root} edges={['top', 'bottom']}>
        <KeyboardInset onChange={setKb} />
        {header()}
        {body()}
        <ActionSheet
          visible={!!sp}
          onClose={() => setSheet(null)}
          title={sp?.title}
          subtitle={sp?.subtitle}
          header={sp?.header}
          groups={sp?.groups || []}
        />
      </SafeAreaView>
      <ToastHost />
    </Modal>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    fill: { flex: 1 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    page: { padding: space.lg, paddingBottom: 32 },
    hint: { color: t.textMuted, fontSize: 12, lineHeight: 17, marginBottom: space.sm },
    errText: { color: t.danger, fontSize: 14, textAlign: 'center', marginTop: 30, paddingHorizontal: space.lg },
    list: { paddingVertical: space.sm },
    badge: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center' },
    badgeText: { color: t.onAccent, fontSize: 12, fontWeight: '700' },
    dayLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, marginVertical: space.sm },
    dayRule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: t.border },
    dayText: { color: t.textMuted, fontSize: 12, fontWeight: '600' },
    msg: { flexDirection: 'row', paddingHorizontal: space.md, paddingVertical: 2 },
    msgHead: { paddingTop: space.sm },
    msgPressed: { backgroundColor: t.surfaceAlt },
    gutter: { width: 44 },
    msgBody: { flex: 1, minWidth: 0 },
    msgMeta: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, marginBottom: 1 },
    author: { color: t.text, fontSize: 15, fontWeight: '700', flexShrink: 1 },
    time: { color: t.textMuted, fontSize: 11 },
    aiTag: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 5, paddingVertical: 1, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, borderColor: t.accent },
    aiTagText: { color: t.accent, fontSize: 10, fontWeight: '600' },
    avatar: { width: 34, height: 34, borderRadius: 8 },
    avatarSmall: { width: 20, height: 20, borderRadius: 5 },
    avatarImg: { backgroundColor: t.surfaceAlt },
    avatarBlank: { backgroundColor: t.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
    avatarText: { color: t.textDim, fontSize: 11, fontWeight: '700' },
    text: { color: t.text, fontSize: 15, lineHeight: 21 },
    deleted: { color: t.textMuted, fontSize: 14, fontStyle: 'italic' },
    edited: { color: t.textMuted, fontSize: 12 },
    mention: { color: t.accent, fontWeight: '600' },
    mentionMe: { backgroundColor: t.mark },
    link: { color: t.accent, textDecorationLine: 'underline' },
    reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs },
    reaction: { minHeight: 28, paddingHorizontal: space.sm, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, backgroundColor: t.surface, justifyContent: 'center' },
    reactionMine: { borderColor: t.accent, backgroundColor: t.selection },
    reactionText: { color: t.text, fontSize: 13 },
    replies: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs, minHeight: 32, alignSelf: 'flex-start', paddingRight: space.sm },
    repliers: { flexDirection: 'row', gap: 2 },
    repliesText: { color: t.accent, fontSize: 13, fontWeight: '600' },
    typing: { color: t.textMuted, fontSize: 12, fontStyle: 'italic', paddingHorizontal: space.lg, paddingVertical: 3 },
    composer: { flexDirection: 'row', alignItems: 'flex-end', gap: space.xs, paddingHorizontal: space.md, paddingVertical: space.sm, backgroundColor: t.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    input: { flex: 1, minHeight: 44, maxHeight: 140, paddingHorizontal: space.md, paddingVertical: 10, borderRadius: radius.md, backgroundColor: t.inputBg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, color: t.text, fontSize: 15 },
    cantPost: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, backgroundColor: t.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    cantPostText: { flex: 1, color: t.textDim, fontSize: 13, lineHeight: 18 },
    editingBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: space.lg, backgroundColor: t.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    editingText: { flex: 1, color: t.accent, fontSize: 13, fontWeight: '600' },
    suggest: { flexGrow: 0, backgroundColor: t.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    suggestRow: { gap: space.sm, padding: space.sm },
    suggestChip: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 36, paddingHorizontal: space.sm, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, backgroundColor: t.bg },
    suggestText: { color: t.text, fontSize: 14 },
    earlier: { alignSelf: 'center', minHeight: 40, paddingHorizontal: space.lg, justifyContent: 'center' },
    earlierText: { color: t.accent, fontSize: 14, fontWeight: '600' },
    channelStart: { paddingHorizontal: space.lg, paddingVertical: space.md },
    channelStartTitle: { color: t.text, fontSize: 20, fontWeight: '700', marginBottom: space.xs },
    threadSep: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, marginTop: space.sm },
    quickRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', paddingHorizontal: space.md, paddingBottom: space.sm },
    quickBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: 'transparent' },
    quickText: { fontSize: 24 }
  })
}

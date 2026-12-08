import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, PermissionsAndroid, Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'
import type { Backend, ChatNotifications } from './useBackend'
import { notifyHere } from './deviceActivity'

// Notifications for Chat in a shared Space (ADR-0051 §9): someone mentions you, or answers in a
// thread you started or wrote in. The same rule as the computer's (shared/space-chat.mjs
// mentionAlerts), and a tap opens the channel or the thread.
//
// No push server, like Messages (useMessageNotifications): the phone learns about a message while
// its backend runs (the app open, and a few minutes after it leaves the screen) or the next time it
// starts. The marks of what's been looked at are this phone's own, one per chat (the newest message
// id), so a chat seen for the first time notifies nothing older. While the user is on one of their
// computers, that one shows it and this phone doesn't (deviceActivity.ts).
//
// The setting is this phone's own: Settings → Notifications → Chat (CHAT_NOTIFY_KEY).

const SINCE_KEY = 'nomad:chat-notifications:since'
export const CHAT_NOTIFY_KEY = 'nomad:chat-notifications:on'
const CHANNEL = 'chat'
const MAX_AT_ONCE = 3

export interface OpenChatAt { space?: string; channel?: string; thread?: string }

export function useChatNotifications (backend: Pick<Backend, 'apps' | 'onVaultChange' | 'onChatEvent'>, onOpen: (at: OpenChatAt) => void, looking: () => OpenChatAt | null) {
  const appsRef = useRef(backend.apps)
  appsRef.current = backend.apps
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  const lookingRef = useRef(looking)
  lookingRef.current = looking

  useEffect(() => {
    const mine = (data: any) => data?.kind === 'chat'
    const open = (data: any) => onOpenRef.current({ space: data?.space || undefined, channel: data?.channel || undefined, thread: data?.thread || undefined })
    const sub = Notifications.addNotificationResponseReceivedListener((res) => {
      const data = res.notification.request.content.data
      if (mine(data)) open(data)
    })
    Notifications.getLastNotificationResponseAsync()
      .then((res) => {
        if (!res || !mine(res.notification.request.content.data)) return
        open(res.notification.request.content.data)
        Notifications.clearLastNotificationResponseAsync().catch(() => {})
      })
      .catch(() => {})
    return () => sub.remove()
  }, [])

  useEffect(() => {
    let busy = false
    let again = false
    let asked = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const check = async () => {
      if (busy) { again = true; return }
      busy = true
      try {
        do {
          again = false
          await checkOnce()
        } while (again)
      } catch {} finally {
        busy = false
      }
    }
    const soon = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; check() }, 800)
    }
    const checkOnce = async () => {
      const raw = await AsyncStorage.getItem(SINCE_KEY).catch(() => null)
      let stored: Record<string, string> = {}
      try { stored = raw ? JSON.parse(raw) || {} : {} } catch {}
      const res = await appsRef.current<ChatNotifications>('chat', 'notifications', { since: stored })
      if (!res.ok || !res.value) return
      const at = lookingRef.current()
      // Not for what the user is reading right now.
      const notify = res.value.notify.filter((n) => !(at && at.space === n.space && at.channel === n.channel && (at.thread || null) === (n.thread || null)))
      const on = (await AsyncStorage.getItem(CHAT_NOTIFY_KEY).catch(() => null)) !== '0'
      if (on && notify.length && (await notifyHere(appsRef.current))) {
        if (!asked) {
          asked = true
          await ensurePermission()
        }
        if (notify.length > MAX_AT_ONCE) {
          const first = notify[notify.length - 1]
          await show(`${notify.length} mentions and answers in Chat`, notify.map((n) => n.body).slice(-2).join(' · '), { kind: 'chat', space: first.space, channel: first.channel })
        } else {
          for (const n of notify) await show(n.title, n.body, { kind: 'chat', space: n.space, channel: n.channel, thread: n.thread || '' })
        }
      }
      const next = JSON.stringify(res.value.since)
      if (next !== raw) await AsyncStorage.setItem(SINCE_KEY, next).catch(() => {})
    }
    check()
    const stopVault = backend.onVaultChange(soon)
    const stopChat = backend.onChatEvent((e) => { if (e.kind === 'changed') soon() })
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') check() })
    return () => { stopVault(); stopChat(); sub.remove(); if (timer) clearTimeout(timer) }
  }, [backend.onVaultChange, backend.onChatEvent])
}

async function show (title: string, body: string, data: Record<string, string>) {
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title, body, data, ...(Platform.OS === 'android' ? { channelId: CHANNEL } : {}) },
      trigger: null
    })
  } catch (err) {
    console.warn('[chat] could not show a notification', err)
  }
}

// Asked the first time someone mentions or answers you: the moment the user expects it.
async function ensurePermission () {
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: 'Chat',
        description: 'Mentions and answers in your shared Spaces’ chats',
        importance: Notifications.AndroidImportance.HIGH
      })
      if (Number(Platform.Version) >= 33) {
        await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
      }
      return
    }
    const { status } = await Notifications.getPermissionsAsync()
    if (status !== 'granted') await Notifications.requestPermissionsAsync()
  } catch {}
}

// Settings → Notifications: this phone's switch for Chat notifications (on unless turned off).
export function useChatNotifySetting (): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(true)
  useEffect(() => {
    AsyncStorage.getItem(CHAT_NOTIFY_KEY).then((v) => setOn(v !== '0')).catch(() => {})
  }, [])
  const set = useCallback((next: boolean) => {
    setOn(next)
    AsyncStorage.setItem(CHAT_NOTIFY_KEY, next ? '1' : '0').catch(() => {})
  }, [])
  return [on, set]
}

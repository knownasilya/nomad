// The phone's own toast: a short line at the bottom of the screen that goes by itself, or with a
// swipe to either side or a tap (#305). Android's system toasts can't be swiped away, and on Android
// 11+ they can't be styled or dismissed either, so this replaces ToastAndroid everywhere.
//
// Any number of ToastHosts can be mounted: the app's root and every Modal (each Modal is a window of
// its own, so a toast drawn at the root would sit under it). The one mounted last is on top, and
// only it draws the toast.

export interface ToastMsg { id: number; text: string; ms: number }

export const TOAST_SHORT_MS = 2000
export const TOAST_LONG_MS = 3500

type Host = (msg: ToastMsg | null) => void
const hosts: Host[] = []
let current: ToastMsg | null = null
let seq = 0

/** Show `text`; `long` keeps it up a little longer. A new toast takes the place of the one up. */
export function toast (text: string, long = false) {
  if (!text) return
  current = { id: ++seq, text: String(text), ms: long ? TOAST_LONG_MS : TOAST_SHORT_MS }
  hosts[hosts.length - 1]?.(current)
}

/** Take the toast `id` away (its time is up, or it was swiped). */
export function dismissToast (id: number) {
  if (current?.id !== id) return
  current = null
  for (const h of hosts) h(null)
}

/**
 * A host joins on mount and leaves on unmount. The newest host shows the toast that is up, so one
 * shown just before a Modal opened moves into it, and back out when it closes.
 */
export function joinToasts (host: Host) {
  hosts[hosts.length - 1]?.(null)
  hosts.push(host)
  host(current)
  return () => {
    const i = hosts.indexOf(host)
    if (i >= 0) hosts.splice(i, 1)
    if (i === hosts.length) hosts[hosts.length - 1]?.(current)
  }
}

/** For tests. */
export function _resetToasts () {
  hosts.length = 0
  current = null
}

// Where each drive's widgets are on a home page (ADR-0060), for My Library's Drives page: asked
// while `open`, and again when the Vault changes (a widget added or removed on a computer).
// The backend reads every Space's home page cards (RPC_APPS `home`/`widgetPlaces`).

import { useEffect, useState } from 'react'
import type { Backend } from './useBackend'
import type { WidgetPlace } from './widgetBadges'

export type WidgetPlaces = Record<string, WidgetPlace[]>

export function useWidgetPlaces (apps: Backend['apps'], onVaultChange: Backend['onVaultChange'], open: boolean): WidgetPlaces {
  const [places, setPlaces] = useState<WidgetPlaces>({})
  useEffect(() => {
    if (!open) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const load = () => {
      apps<WidgetPlaces>('home', 'widgetPlaces').then((res) => {
        if (live && res.ok && res.value && typeof res.value === 'object') setPlaces(res.value)
      }).catch(() => {})
    }
    load()
    const off = onVaultChange(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(load, 800)
    })
    return () => { live = false; off(); if (timer) clearTimeout(timer) }
  }, [apps, onVaultChange, open])
  return places
}

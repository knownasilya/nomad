// Opening the tab grid (app/tabs.tsx) from the tab count on the browser screen.
//
// The tab count sits on the browser screen, so a tap on it means nothing covers that screen. If the
// router still holds a route over it (a grid that never showed, or that went away on screen while the
// router kept it), pushing the grid again only stacks another one behind what is shown, and the
// button looks dead from then on. So a tap first drops whatever the router holds over the browser
// screen, then opens the grid.
//
// A tap is also ignored while the one before it is still opening the grid (its thumbnail capture
// gets a short head start), and for a moment after the grid was pushed, while it fades in: that is a
// double tap, not a stuck grid. Both waits are bounded in time, so nothing can hold the button off
// for good.

export const OPENING_MAX_MS = 2000 // the longest one tap's opening blocks the next
export const FADE_IN_MS = 800 // after a push, the grid over the browser screen is still arriving

export interface StackRoute { name: string }
export interface StackState { routes: readonly StackRoute[] }

// How many routes the router holds over the browser screen (the topmost `index` route).
export function routesOverBrowser (state: StackState | null | undefined): number {
  const routes = state?.routes ?? []
  let at = -1
  for (let i = routes.length - 1; i >= 0; i--) {
    if (routes[i].name === 'index') { at = i; break }
  }
  return at === -1 ? 0 : routes.length - 1 - at
}

export type GridTap =
  | { action: 'wait' } // a tap is already opening the grid, or it was just pushed
  | { action: 'open', drop: number } // drop that many routes over the browser screen, then push the grid

export function planGridTap ({ now, openingSince, pushedAt, over }: {
  now: number
  openingSince: number // when the tap still opening the grid started; 0 when none is
  pushedAt: number // when the grid was last pushed; 0 if never
  over: number // routesOverBrowser of the router's state
}): GridTap {
  if (openingSince && now - openingSince < OPENING_MAX_MS) return { action: 'wait' }
  if (over > 0 && pushedAt && now - pushedAt < FADE_IN_MS) return { action: 'wait' }
  return { action: 'open', drop: over }
}

// Closing a tab from the grid. The card goes at once, and the other cards slide into its place
// (LayoutAnimation), but the tab itself closes in the browser screen a moment later, once that
// animation has had its commit. LayoutAnimation animates everything in the app's next commit, not
// only the grid: when the tab closed in the same commit, the browser screen's page panes were
// animated too (the closed tab's WebView fading out, the next one sliding in), and on Android that
// could leave the closed tab's page drawn over the tab you went back to, until something else
// redrew it (a back). Anything that leaves the grid or reopens a tab runs what's waiting first.
export const CLOSE_AFTER_MS = 350 // LayoutAnimation's easeInEaseOut preset runs 300 ms

export interface CloseQueue {
  add: (id: string) => void // close this tab after CLOSE_AFTER_MS, once
  flush: () => void // close every tab still waiting, now
  pending: () => string[]
}

export function closeQueue (close: (id: string) => void, delay = CLOSE_AFTER_MS): CloseQueue {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const run = (id: string) => {
    const timer = timers.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(id)
    close(id)
  }
  return {
    add (id) {
      if (!timers.has(id)) timers.set(id, setTimeout(() => run(id), delay))
    },
    flush () {
      for (const id of [...timers.keys()]) run(id)
    },
    pending: () => [...timers.keys()]
  }
}

import { useCallback, useEffect, useRef, useState } from 'react'

// How long after focus the field may still be laid out with its starting text (a value set a
// moment after the sheet mounts). Long before anyone can tap and type.
const SETTLE_MS = 150

/**
 * Select a field's text when it gains focus, once, until `arm()` is called again.
 *
 * React Native's `selectTextOnFocus` alone isn't safe on Android: ReactEditText also selects
 * everything on the first layout pass that finds the field focused, and only such a pass uses
 * that up. A field focused after its first layout (a sheet that focuses it a moment after it
 * opens) keeps it, so the first edit lays the text out again and selects it all, and the next
 * Backspace erases the whole field (issue #310). Turning the prop off once the field has had
 * focus clears that flag; TextView selected the text when it took focus.
 */
export function useSelectAllOnFocus (): { selectTextOnFocus: boolean, onFocus: () => void, arm: () => void } {
  const [armed, setArmed] = useState(true)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }
  const onFocus = useCallback(() => {
    clear()
    timer.current = setTimeout(() => { timer.current = null; setArmed(false) }, SETTLE_MS)
  }, [])
  const arm = useCallback(() => { clear(); setArmed(true) }, [])
  useEffect(() => clear, [])
  return { selectTextOnFocus: armed, onFocus, arm }
}

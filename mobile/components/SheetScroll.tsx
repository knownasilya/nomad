import { createContext, forwardRef, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { FlatList, Platform, ScrollView, type FlatListProps, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps } from 'react-native'
import { listFlickCloses } from '../lib/sheetDrag'

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>

// What a BottomSheet hears from the lists in it. The sheet follows a finger down from anywhere on
// it only while every list in it is at its top; until then a drag down scrolls the list back up.
export interface SheetDrag {
  // A list says whether it is at its top. `id` names the list for as long as it is mounted.
  atTop: (id: number, top: boolean) => void
  forget: (id: number) => void
  // A list at its top took a flick down for itself (it got the touch before the sheet did): close.
  flick: (vy: number) => void
}

export const SheetDragContext = createContext<SheetDrag | null>(null)

let nextId = 1

interface Handlers {
  onScroll?: ((e: ScrollEvent) => void) | null
  onScrollBeginDrag?: ((e: ScrollEvent) => void) | null
  onScrollEndDrag?: ((e: ScrollEvent) => void) | null
}

// The scroll handlers a vertical list in a BottomSheet needs, wrapped around the list's own. Outside
// a sheet it changes nothing. Use SheetScrollView or SheetFlatList rather than this where you can.
export function useSheetScroll ({ onScroll, onScrollBeginDrag, onScrollEndDrag }: Handlers = {}) {
  const sheet = useContext(SheetDragContext)
  const id = useRef(0)
  if (!id.current) id.current = nextId++
  const own = useRef({ onScroll, onScrollBeginDrag, onScrollEndDrag })
  own.current = { onScroll, onScrollBeginDrag, onScrollEndDrag }
  const top = useRef(true)
  const dragFromTop = useRef(false)

  useEffect(() => {
    if (!sheet) return
    const me = id.current
    sheet.atTop(me, top.current)
    return () => sheet.forget(me)
  }, [sheet])

  const handleScroll = useCallback((e: ScrollEvent) => {
    const now = e.nativeEvent.contentOffset.y <= 1
    if (now !== top.current) {
      top.current = now
      sheet?.atTop(id.current, now)
    }
    own.current.onScroll?.(e)
  }, [sheet])
  const begin = useCallback((e: ScrollEvent) => {
    dragFromTop.current = e.nativeEvent.contentOffset.y <= 1
    own.current.onScrollBeginDrag?.(e)
  }, [])
  const end = useCallback((e: ScrollEvent) => {
    const { contentOffset, velocity } = e.nativeEvent
    // Android gives the finger's speed (down is positive); iOS gives the content's, and bounces
    // instead, so only Android closes this way.
    if (sheet && Platform.OS === 'android' && listFlickCloses(dragFromTop.current, contentOffset.y, velocity?.y ?? 0)) {
      sheet.flick(velocity?.y ?? 0)
    }
    dragFromTop.current = false
    own.current.onScrollEndDrag?.(e)
  }, [sheet])

  return useMemo(() => sheet
    ? { onScroll: handleScroll, onScrollBeginDrag: begin, onScrollEndDrag: end, scrollEventThrottle: 16 }
    : { onScroll: onScroll ?? undefined, onScrollBeginDrag: onScrollBeginDrag ?? undefined, onScrollEndDrag: onScrollEndDrag ?? undefined },
  [sheet, handleScroll, begin, end, onScroll, onScrollBeginDrag, onScrollEndDrag])
}

// A vertical ScrollView for inside a BottomSheet: the sheet knows when it is scrolled to its top,
// so a drag down anywhere on the sheet then closes it. Sideways ScrollViews (chips) don't need it.
export const SheetScrollView = forwardRef<ScrollView, ScrollViewProps>(function SheetScrollView (props, ref) {
  const scroll = useSheetScroll(props)
  return <ScrollView ref={ref} {...props} {...scroll} />
})

// The same for a FlatList.
export function SheetFlatList<T> (props: FlatListProps<T>) {
  const scroll = useSheetScroll(props)
  return <FlatList {...props} {...scroll} />
}

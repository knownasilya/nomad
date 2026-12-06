import { useMemo } from 'react'
import { Platform, StyleSheet, Text, ToastAndroid, TouchableOpacity, View } from 'react-native'
import { useTheme, type Theme } from '../lib/theme'
import IconButton from './IconButton'
import type { Backend } from '../lib/useBackend'
import { dismissJustUpdated, useDesktopUpdates, useJustUpdated } from '../lib/deviceUpdates'

// Right after the phone updated itself: a strip at the bottom of the browser offering to update the user's
// computers that still run an older Nomad. Tapping Update asks each of them to install the newest
// release and restart (lib/deviceUpdates.ts) and closes the strip; Settings → Your computers shows
// how it goes.
export default function DesktopUpdateBanner ({ apps }: { apps: Backend['apps'] }) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const updatedTo = useJustUpdated()
  const { desktops, request } = useDesktopUpdates(apps, !!updatedTo)

  if (!updatedTo) return null
  const behind = desktops.filter((d) => d.behind)
  if (!behind.length) return null

  const names = (list: typeof desktops) => list.map((d) => d.name).join(' and ')
  // The strip goes as soon as the computers are asked: how each update goes shows in Settings →
  // Your computers, not at the bottom of the browser.
  const updateAll = async () => {
    const list = behind.slice()
    dismissJustUpdated()
    say(`Asked ${names(list)} to update. Follow it in Settings → Your computers.`)
    const failed: string[] = []
    for (const d of list) if (!(await request(d.key))) failed.push(d.name)
    if (failed.length) say(`Couldn’t ask ${failed.join(' and ')} to update. Try again in Settings → Your computers.`)
  }

  return (
    <View style={s.banner}>
      <View style={s.row}>
        <View style={s.text}>
          <Text style={s.title} numberOfLines={1}>{`Nomad updated to ${updatedTo}`}</Text>
          <Text style={s.sub} numberOfLines={2}>
            {`${names(behind)} ${behind.length === 1 ? `runs ${behind[0].version}` : 'run an older version'}. Update and restart ${behind.length === 1 ? 'it' : 'them'} too?`}
          </Text>
        </View>
        <TouchableOpacity onPress={updateAll} hitSlop={6} accessibilityRole='button'>
          <Text style={s.action}>Update</Text>
        </TouchableOpacity>
        <IconButton icon='times' label='Dismiss' onPress={dismissJustUpdated} size={15} color={t.textMuted} style={s.close} />
      </View>
    </View>
  )
}

function say (text: string) {
  if (Platform.OS === 'android') ToastAndroid.show(text, ToastAndroid.LONG)
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    banner: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border, backgroundColor: t.surface, paddingHorizontal: 16, paddingVertical: 10 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    text: { flex: 1 },
    title: { color: t.text, fontSize: 13, fontWeight: '600' },
    sub: { color: t.textDim, fontSize: 12, marginTop: 2, lineHeight: 17 },
    action: { color: t.accent, fontSize: 15, fontWeight: '600' },
    close: { width: 40, height: 40, marginVertical: -8, marginRight: -10 }
  })
}

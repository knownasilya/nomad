import { useMemo, useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { useTheme, space, type Theme } from '../lib/theme'
import { LANGUAGES, VAD, dictationLanguage, languageByCode, megabytes, packById, packFile, packFor } from '../lib/dictation'
import {
  currentLanguage, dictationUnavailable, installedPacks, packLanguages, phoneLocales, removePack, setDictationLanguage,
  stopDownload, useDictationStore
} from '../lib/useDictation'
import { ListSection, ListRow } from './List'
import BottomSheet from './BottomSheet'
import { SheetFlatList } from './SheetScroll'
import Icon from './Icon'

// Settings → Dictation: the language the microphone types in, and the speech models on the phone.
export default function DictationSettings () {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const store = useDictationStore()
  const [picking, setPicking] = useState(false)
  const { height } = useWindowDimensions()
  if (dictationUnavailable()) return null

  const lang = currentLanguage(store)
  const phoneLang = dictationLanguage(null, phoneLocales())
  const name = (code: string) => languageByCode(code)?.name ?? code
  const packs = installedPacks(store).map(id => packById(id)!).filter(Boolean)
  const dl = store.download
  const dlPack = dl ? packById(dl.pack) : null
  const pct = dl && dl.total > 0 ? Math.min(99, Math.floor((dl.received / dl.total) * 100)) : 0

  const remove = (id: string) => {
    const p = packById(id)
    if (!p) return
    Alert.alert('Remove this speech model?', `Dictation in ${packLanguages(p)} downloads it again the next time.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => removePack(p) }
    ])
  }

  // The phone's own choice first, then the languages a model on the phone already types, then the rest.
  const ready = (code: string) => {
    const p = packFor(code, installedPacks(store))
    return !!p && store.installed.includes(packFile(p).name) && store.installed.includes(VAD.name)
  }
  const langs = [...LANGUAGES].sort((a, b) => Number(ready(b.code)) - Number(ready(a.code)))
  const rows = [{ code: null as string | null, name: `Same as the phone (${name(phoneLang)})` }, ...langs.map(l => ({ code: l.code as string | null, name: l.name }))]
  const choose = (code: string | null) => {
    setDictationLanguage(code)
    setPicking(false)
  }

  return (
    <>
      <ListSection title='Dictation' footer='Tap the microphone in the AI panel to type by voice. Speech is turned into text on this phone, by TinyASR: what you say never leaves it.'>
        <ListRow
          icon='microphone'
          title='Language'
          subtitle={store.picked ? name(lang) : `${name(lang)}, as the phone`}
          chevron
          onPress={() => setPicking(true)}
        />
        {dlPack ? (
          <ListRow
            icon='download'
            iconColor={t.accent}
            title={`Downloading ${packLanguages(dlPack)}`}
            subtitle={`${pct}% of ${megabytes(dl!.total)}`}
            subtitleLines={1}
            divider
            right={<Pressable onPress={stopDownload} hitSlop={8} accessibilityRole='button' accessibilityLabel='Stop the download'><Text style={s.action}>Stop</Text></Pressable>}
          />
        ) : null}
        {packs.map(p => (
          <ListRow
            key={p.id}
            icon='file-audio'
            title={packLanguages(p)}
            titleLines={2}
            subtitle='Speech model on this phone'
            divider
            right={<Pressable onPress={() => remove(p.id)} hitSlop={8} accessibilityRole='button' accessibilityLabel={`Remove the speech model for ${packLanguages(p)}`}><Text style={s.danger}>Remove</Text></Pressable>}
          />
        ))}
      </ListSection>

      <BottomSheet visible={picking} onClose={() => setPicking(false)} style={[s.sheet, { maxHeight: height * 0.8 }]}>
        <View style={s.head}>
          <Text style={s.title}>Dictation language</Text>
          <Text style={s.sub}>One language at a time. A language whose model is on the phone starts at once.</Text>
        </View>
        <SheetFlatList
          data={rows}
          keyExtractor={(r) => r.code ?? 'phone'}
          initialNumToRender={20}
          renderItem={({ item }) => {
            const on = item.code === store.picked || (!item.code && !store.picked)
            const p = packFor(item.code ?? phoneLang, installedPacks(store))
            const onPhone = ready(item.code ?? phoneLang)
            return (
              <Pressable
                onPress={() => choose(item.code)}
                android_ripple={{ color: t.ripple }}
                style={s.row}
                accessibilityRole='radio'
                accessibilityState={{ checked: on }}
                accessibilityLabel={item.name}
              >
                <View style={s.rowText}>
                  <Text style={[s.rowTitle, on && { color: t.accent }]}>{item.name}</Text>
                  {item.code ? <Text style={s.rowSub}>{onPhone ? 'On this phone' : p ? `${megabytes(p.bytes + VAD.bytes)} download` : ''}</Text> : null}
                </View>
                {on ? <Icon name='check' size={14} color={t.accent} /> : null}
              </Pressable>
            )
          }}
        />
      </BottomSheet>
    </>
  )
}

function makeStyles (t: Theme) {
  return StyleSheet.create({
    action: { color: t.accent, fontSize: 15, fontWeight: '600' },
    danger: { color: t.danger, fontSize: 15, fontWeight: '600' },
    sheet: { backgroundColor: t.surface, paddingBottom: space.sm },
    head: { paddingHorizontal: space.xl, paddingBottom: space.md },
    title: { color: t.text, fontSize: 16, fontWeight: '600' },
    sub: { color: t.textMuted, fontSize: 13, marginTop: 4 },
    row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xl, gap: space.md },
    rowText: { flex: 1, paddingVertical: 8 },
    rowTitle: { color: t.text, fontSize: 15 },
    rowSub: { color: t.textMuted, fontSize: 12, marginTop: 2 }
  })
}

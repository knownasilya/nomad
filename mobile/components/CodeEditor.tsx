import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import editorHtml from '../lib/codeEditorHtml'
import { useTheme, type Theme } from '../lib/theme'
import IconButton from './IconButton'
import KeyboardInset from './KeyboardInset'

// A drive's code editor on the phone (#309): CodeMirror in a WebView (app/userland/editor/js/phone.js,
// bundled into lib/codeEditorHtml.ts by `npm run build:code-editor`), with syntax colors for the
// languages a drive is made of, line numbers, matching brackets, completion, undo, find and replace.
// A row of buttons sits above the keyboard for what a phone keyboard lacks: Tab, Undo, Redo, Find,
// comment and line wrap. The text comes back a moment after typing stops (onChange).

export interface CodeEditorHandle {
  // The text was saved: it is no longer changed.
  saved: (text: string) => void
}

interface Props {
  path: string
  text: string
  readOnly: boolean
  onChange: (text: string, dirty: boolean) => void
  // Ctrl+S on a hardware keyboard.
  onSave: () => void
}

interface EditorUiState { undo: boolean, redo: boolean, wrap: boolean, find: boolean, line: number, col: number }

const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor ({ path, text, readOnly, onChange, onSave }, ref) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])
  const insets = useSafeAreaInsets()
  const web = useRef<WebView>(null)
  const [ready, setReady] = useState(false)
  const [ui, setUi] = useState<EditorUiState>({ undo: false, redo: false, wrap: true, find: false, line: 1, col: 1 })
  const [keyboard, setKeyboard] = useState(0)
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  const saveRef = useRef(onSave)
  saveRef.current = onSave

  const send = useCallback((msg: object) => {
    web.current?.injectJavaScript(`window.__codeEditor && window.__codeEditor(${JSON.stringify(msg)});true;`)
  }, [])

  useImperativeHandle(ref, () => ({ saved: (saved) => send({ type: 'saved', text: saved }) }), [send])

  // Load the file once the page is up, and again for another file. Not on every keystroke: the
  // page has the text being typed.
  useEffect(() => {
    if (!ready) return
    send({ type: 'load', text, path, readOnly, theme: t, wrap: ui.wrap })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, path, readOnly, t, send])

  const onMessage = (e: WebViewMessageEvent) => {
    let msg: any
    try { msg = JSON.parse(e.nativeEvent.data) } catch { return }
    if (msg.type === 'ready') setReady(true)
    else if (msg.type === 'change' && typeof msg.text === 'string') changeRef.current(msg.text, !!msg.dirty)
    else if (msg.type === 'state') {
      setUi({ undo: !!msg.undo, redo: !!msg.redo, wrap: msg.wrap !== false, find: !!msg.find, line: Number(msg.line) || 1, col: Number(msg.col) || 1 })
    } else if (msg.type === 'save') saveRef.current()
  }

  const command = (name: string) => send({ type: 'command', name })
  const lift = Math.max(0, keyboard - insets.bottom)

  return (
    <View style={[s.root, lift ? { paddingBottom: lift } : null]}>
      <WebView
        ref={web}
        style={s.web}
        originWhitelist={['*']}
        source={{ html: editorHtml }}
        onMessage={onMessage}
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView
        setSupportMultipleWindows={false}
        // The page is the editor only: never let it go to a site.
        onShouldStartLoadWithRequest={(req) => !/^(https?|hyper):/i.test(req.url)}
      />
      <View style={s.bar}>
        {readOnly ? null : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps='always' contentContainerStyle={s.barRow}>
            <IconButton icon='undo' label='Undo' size={16} onPress={() => command('undo')} disabled={!ui.undo} />
            <IconButton icon='redo' label='Redo' size={16} onPress={() => command('redo')} disabled={!ui.redo} />
            <IconButton icon='indent' label='Indent' size={16} onPress={() => command('indent')} />
            <IconButton icon='outdent' label='Outdent' size={16} onPress={() => command('dedent')} />
            <IconButton icon='hashtag' label='Comment or uncomment the line' size={15} onPress={() => command('comment')} />
            <IconButton icon='search' label={ui.find ? 'Close find and replace' : 'Find and replace'} size={15} onPress={() => command('find')} active={ui.find} />
            <IconButton icon='paragraph' label={ui.wrap ? 'Stop wrapping long lines' : 'Wrap long lines'} size={15} onPress={() => command('wrap')} active={ui.wrap} />
          </ScrollView>
        )}
        {readOnly ? (
          <View style={s.barRow}>
            <IconButton icon='search' label={ui.find ? 'Close find' : 'Find'} size={15} onPress={() => command('find')} active={ui.find} />
            <IconButton icon='paragraph' label={ui.wrap ? 'Stop wrapping long lines' : 'Wrap long lines'} size={15} onPress={() => command('wrap')} active={ui.wrap} />
          </View>
        ) : null}
        <Text style={s.pos} accessibilityLabel={`Line ${ui.line}, column ${ui.col}`}>{ui.line}:{ui.col}</Text>
      </View>
      <KeyboardInset onChange={setKeyboard} />
    </View>
  )
})

export default CodeEditor

const makeStyles = (t: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: t.surface },
    web: { flex: 1, backgroundColor: t.surface },
    bar: { flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border, backgroundColor: t.bg, minHeight: 48 },
    barRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
    pos: { marginLeft: 'auto', paddingHorizontal: 12, color: t.textMuted, fontSize: 12, fontVariant: ['tabular-nums'] }
  })

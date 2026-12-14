import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Pressable,
  FlatList,
  ScrollView,
  ActivityIndicator,
  Platform,
  Alert,
  StyleSheet
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import ScreenHeader from './ScreenHeader'
import ActionSheet from './ActionSheet'
import IconButton from './IconButton'
import Icon from './Icon'
import b4a from 'b4a'
import { useTheme, radius, type Theme } from '../lib/theme'
import { type DriveType } from '../lib/hyperUrl'
import type { DirEntry } from '../lib/types'
import type { Backend } from '../lib/useBackend'
import { pickMedia, pickFiles, type PickedFile } from '../lib/assetFiles'
import { freeName } from '../lib/fileNames'
import { useRefreshControl } from './PullRefresh'
import ToastHost from './ToastHost'
import CodeEditor, { type CodeEditorHandle } from './CodeEditor'
import { toast } from '../lib/toast'
import { folderOf, skipsDraft } from '../lib/driveEditor'

// The drive an explorer session targets. Always one you own (it carries `ns`),
// so every op below opens it writable in the backend.
export interface ExplorerDrive {
  url: string
  key: string // drive key hex
  name: string
  type: DriveType
  ns: string
}

interface Props {
  visible: boolean
  drive: ExplorerDrive | null
  backend: Backend
  onClose: () => void
  // A collaborative drive's version history, or one file's (components/VersionHistory.tsx).
  onHistory?: (path?: string) => void
  // Open this file in the editor first (Edit this page in the browser's menu).
  openPath?: string | null
}

// A collaborative drive's Draft (ADR-0012), as draftStatus gives it: Draft Mode on or off, the
// staged changes, and the paths that always save live (#292).
interface DraftInfo { mode: boolean, changes: number, live: string[] }

// Files whose extension (or text-ish mime) we'll open in the editor; everything
// else is treated as binary and shown read-only.
const TEXT_EXT =
  /\.(txt|md|markdown|html?|css|js|mjs|cjs|jsx|ts|tsx|json|jsonc|xml|svg|csv|tsv|yml|yaml|toml|ini|conf|sh|bash|zsh|py|rb|go|rs|c|h|cc|cpp|hpp|java|kt|swift|php|sql|log|map|gitignore|env)$/i

function isEditable (mime: string | undefined, path: string): boolean {
  if (mime && (mime.startsWith('text/') || /(json|javascript|ecmascript|xml|svg|x-sh|yaml|toml)/.test(mime))) return true
  if (TEXT_EXT.test(path)) return true
  // Extensionless files (README, LICENSE, Dockerfile) are usually text.
  if (/\/[^/.]+$/.test(path)) return true
  return false
}

// Folder placeholder the backend writes for empty dirs — hidden from the UI.
const PLACEHOLDER = '.keep'

const ensureSlash = (p: string) => (p.endsWith('/') ? p : p + '/')
const joinPath = (folder: string, name: string) => ensureSlash(folder) + name
function parentOf (folder: string): string {
  const f = folder.replace(/\/+$/, '')
  if (!f) return '/'
  const i = f.lastIndexOf('/')
  return i <= 0 ? '/' : f.slice(0, i) + '/'
}

type EditorState = {
  path: string
  name: string
  mime: string
  editable: boolean
  text: string
  bytes: number
  dirty: boolean
  loading: boolean
  saving: boolean
}

type PromptState = {
  title: string
  placeholder: string
  value: string
  cta: string
  onSubmit: (value: string) => void
}

// A file manager for a drive you own: navigate folders, edit text source, and
// add / rename / delete files and folders. Mobile adaptation of nomad's editor
// file tree (app/userland/editor): a navigable screen rather than a sidebar.
export default function FileExplorer ({ visible, drive, backend, onClose, onHistory, openPath }: Props) {
  const t = useTheme()
  const s = useMemo(() => makeStyles(t), [t])

  const [cwd, setCwd] = useState('/')
  // The folders you came through, oldest first: back returns to them before it closes the explorer.
  const [trail, setTrail] = useState<string[]>([])
  const [entries, setEntries] = useState<DirEntry[]>([])
  const [writable, setWritable] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [prompt, setPrompt] = useState<PromptState | null>(null)
  const [actionFor, setActionFor] = useState<DirEntry | null>(null)
  const lastActionFor = useRef<DirEntry | null>(null)
  const [busy, setBusy] = useState(false)
  // Adding picked files: "2 of 5" while they go in, and the sheet that picks where from.
  const [adding, setAdding] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [draft, setDraft] = useState<DraftInfo | null>(null)
  const draftRef = useRef<DraftInfo | null>(null)
  draftRef.current = draft
  const [draftOpen, setDraftOpen] = useState(false)
  const codeRef = useRef<CodeEditorHandle>(null)

  const driveKey = drive?.key
  const driveType = drive?.type
  const ns = drive?.ns

  // nomad.fs on this drive, through the backend's dispatcher: in Draft Mode, reads merge the Draft
  // and writes stage in it, as desktop's editor does.
  const fsCall = useCallback(async (method: string, path: string, args: unknown[] = []) => {
    if (!drive) throw new Error('No drive')
    const res = await backend.nomad({ api: 'fs', method, url: `hyper://${drive.key}${path}`, args })
    if (!res.ok) throw new Error(res.error || 'Unknown error')
    return res.value
  }, [backend, drive])

  const loadDraft = useCallback(async (): Promise<DraftInfo | null> => {
    if (!drive || drive.type !== 'autobase') { setDraft(null); return null }
    try {
      const v: any = (await fsCall('draftStatus', '/')) || {}
      const info = { mode: !!v.mode, changes: Array.isArray(v.changes) ? v.changes.length : 0, live: Array.isArray(v.live) ? v.live : [] }
      setDraft(info)
      return info
    } catch {
      setDraft(null)
      return null
    }
  }, [drive, fsCall])

  const load = useCallback(
    // quiet: a pull to refresh, which keeps the list up while it reads.
    async (path: string, quiet = false) => {
      if (!drive) return
      if (!quiet) setLoading(true)
      setError(null)
      const res = await backend.fsList(drive.type, drive.key, drive.ns, path)
      if (!res.ok) {
        setError(res.message || 'Could not read this folder')
        setEntries([])
      } else {
        let list = res.entries || []
        // In Draft Mode the folder shows the Draft's files too (new ones, and not deleted ones).
        if (draftRef.current?.mode) {
          try {
            const names: any = await fsCall('readdir', path, [{ includeStats: true, draft: true }])
            if (Array.isArray(names)) {
              list = names.map((n: any) => ({
                name: String(n.name),
                path: joinPath(path, String(n.name)),
                isDir: (Number(n.stat?.mode) & 0o170000) === 0o040000
              })).sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
            }
          } catch {}
        }
        setEntries(list.filter((e) => e.name !== PLACEHOLDER))
        setWritable(!!res.writable)
      }
      setLoading(false)
    },
    [backend, drive, fsCall]
  )

  // Reset to the root and clear transient UI whenever a new drive opens; with openPath, go to its
  // folder and open it.
  const openFileRef = useRef<(entry: DirEntry) => void>(() => {})
  useEffect(() => {
    if (!visible || !driveKey) return
    setCwd(openPath ? folderOf(openPath) : '/')
    setTrail([])
    setEditor(null)
    setPrompt(null)
    setActionFor(null)
    setDraftOpen(false)
    loadDraft().then(() => {
      if (openPath) openFileRef.current({ name: openPath.slice(openPath.lastIndexOf('/') + 1), path: openPath, isDir: false })
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, driveKey, openPath])

  // (Re)list whenever the current folder changes, or Draft Mode turns on or off.
  useEffect(() => {
    if (!visible || !driveKey) return
    load(cwd)
  }, [visible, driveKey, cwd, load, draft?.mode])

  const refresh = useCallback(() => load(cwd), [load, cwd])
  const refreshControl = useRefreshControl(() => load(cwd, true))

  // Go to a folder (a row, "..", a breadcrumb); back returns to the one you were in.
  const goTo = useCallback((path: string) => {
    if (path === cwd) return
    setTrail((prev) => [...prev, cwd])
    setCwd(path)
  }, [cwd])

  const back = useCallback(() => {
    if (!trail.length) return onClose()
    setCwd(trail[trail.length - 1])
    setTrail(trail.slice(0, -1))
  }, [trail, onClose])

  // --- file open / edit ---------------------------------------------------
  const openFile = useCallback(
    async (entry: DirEntry) => {
      if (!drive) return
      const editable = isEditable(undefined, entry.path)
      setEditor({ path: entry.path, name: entry.name, mime: '', editable, text: '', bytes: 0, dirty: false, loading: true, saving: false })
      let res: { ok: boolean, base64?: string, mime?: string, message?: string }
      if (draftRef.current?.mode) {
        try {
          const v = await fsCall('readFile', entry.path, [{ encoding: 'base64', draft: true }])
          res = { ok: true, base64: typeof v === 'string' ? v : '' }
        } catch (err: any) {
          res = { ok: false, message: err?.message }
        }
      } else {
        res = await backend.fsRead(drive.type, drive.key, drive.ns, entry.path)
      }
      if (!res.ok) {
        setEditor(null)
        Alert.alert('Could not open file', res.message || 'Unknown error')
        return
      }
      const b64 = res.base64 || ''
      const buf = b4a.from(b64, 'base64')
      const reallyEditable = isEditable(res.mime, entry.path)
      setEditor({
        path: entry.path,
        name: entry.name,
        mime: res.mime || '',
        editable: reallyEditable,
        text: reallyEditable ? b4a.toString(buf) : '',
        bytes: buf.length,
        dirty: false,
        loading: false,
        saving: false
      })
    },
    [backend, drive, fsCall]
  )
  openFileRef.current = openFile

  // A write: staged in the Draft while Draft Mode is on (unless the path saves live), else live.
  const writeText = useCallback(async (path: string, text: string): Promise<{ ok: boolean, message?: string, staged?: boolean }> => {
    if (!drive) return { ok: false }
    const base64 = b4a.toString(b4a.from(text), 'base64')
    if (draftRef.current?.mode) {
      try {
        await fsCall('writeFile', path, [base64, { encoding: 'base64' }])
        return { ok: true, staged: !skipsDraft(path, draftRef.current.live) }
      } catch (err: any) {
        return { ok: false, message: err?.message }
      }
    }
    return backend.fsWrite(drive.type, drive.key, drive.ns, path, base64)
  }, [backend, drive, fsCall])

  const writeEditor = useCallback(async () => {
    if (!drive || !editor) return
    setEditor((e) => (e ? { ...e, saving: true } : e))
    const text = editor.text
    const res = await writeText(editor.path, text)
    if (!res.ok) {
      setEditor((e) => (e ? { ...e, saving: false } : e))
      Alert.alert('Save failed', res.message || 'Unknown error')
      return
    }
    codeRef.current?.saved(text)
    setEditor((e) => (e ? { ...e, saving: false, dirty: e.text !== text } : e))
    if (res.staged) { toast('Saved to the Draft'); loadDraft() }
  }, [drive, editor, writeText, loadDraft])

  // Guard JSON files before writing. /index.json is the drive manifest (the
  // nomad.dev schema): saving broken JSON there can make the drive unreadable,
  // so confirm before overwriting with anything that won't parse.
  const saveFile = useCallback(() => {
    if (!drive || !editor || !editor.editable) return
    if (/\.json$/i.test(editor.path)) {
      try {
        JSON.parse(editor.text)
      } catch {
        Alert.alert(
          'Invalid JSON',
          editor.name === 'index.json'
            ? 'This is the drive manifest. Saving invalid JSON may make the drive unreadable.'
            : `${editor.name} isn’t valid JSON.`,
          [
            { text: 'Keep editing', style: 'cancel' },
            { text: 'Save anyway', style: 'destructive', onPress: () => { writeEditor() } }
          ]
        )
        return
      }
    }
    writeEditor()
  }, [drive, editor, writeEditor])

  const closeEditor = useCallback(() => {
    if (editor?.dirty) {
      Alert.alert('Discard changes?', `${editor.name} has unsaved changes.`, [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => { setEditor(null); refresh() } }
      ])
      return
    }
    setEditor(null)
    refresh()
  }, [editor, refresh])

  // --- create / rename / delete ------------------------------------------
  const promptNewFile = useCallback(() => {
    setPrompt({
      title: 'New file',
      placeholder: 'name.txt',
      value: '',
      cta: 'Create',
      onSubmit: async (raw) => {
        const name = raw.trim()
        if (!name || !drive) return
        setBusy(true)
        const path = joinPath(cwd, name)
        const res = await writeText(path, '')
        setBusy(false)
        if (!res.ok) return Alert.alert('Could not create file', res.message || 'Unknown error')
        if (res.staged) loadDraft()
        await refresh()
        openFile({ name, path, isDir: false })
      }
    })
  }, [drive, cwd, refresh, openFile, writeText, loadDraft])

  const promptNewFolder = useCallback(() => {
    setPrompt({
      title: 'New folder',
      placeholder: 'folder',
      value: '',
      cta: 'Create',
      onSubmit: async (raw) => {
        const name = raw.trim().replace(/\/+$/, '')
        if (!name || !drive) return
        setBusy(true)
        const res = await backend.fsMkdir(drive.type, drive.key, drive.ns, joinPath(cwd, name))
        setBusy(false)
        if (!res.ok) return Alert.alert('Could not create folder', res.message || 'Unknown error')
        refresh()
      }
    })
  }, [backend, drive, cwd, refresh])

  const promptRename = useCallback(
    (entry: DirEntry) => {
      setActionFor(null)
      if (draftRef.current?.mode) {
        Alert.alert('Turn off Draft Mode to rename', 'A rename goes straight to the drive, so it waits until Draft Mode is off.')
        return
      }
      setPrompt({
        title: `Rename ${entry.isDir ? 'folder' : 'file'}`,
        placeholder: 'new name',
        value: entry.name,
        cta: 'Rename',
        onSubmit: async (raw) => {
          const name = raw.trim().replace(/\/+$/, '')
          if (!name || name === entry.name || !drive) return
          setBusy(true)
          const from = entry.isDir ? ensureSlash(entry.path) : entry.path
          const to = entry.isDir ? ensureSlash(joinPath(cwd, name)) : joinPath(cwd, name)
          const res = await backend.fsRename(drive.type, drive.key, drive.ns, from, to, entry.isDir)
          setBusy(false)
          if (!res.ok) return Alert.alert('Rename failed', res.message || 'Unknown error')
          // If the open file was the one renamed, follow it.
          if (editor && !entry.isDir && editor.path === entry.path) {
            setEditor((e) => (e ? { ...e, path: joinPath(cwd, name), name } : e))
          }
          refresh()
        }
      })
    },
    [backend, drive, cwd, editor, refresh]
  )

  const confirmDelete = useCallback(
    (entry: DirEntry) => {
      setActionFor(null)
      Alert.alert(
        `Delete ${entry.name}?`,
        entry.isDir ? 'This removes the folder and everything inside it.' : 'This cannot be undone.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              if (!drive) return
              if (draftRef.current?.mode && entry.isDir) {
                Alert.alert('Turn off Draft Mode to delete folders', 'Only files can be removed in the Draft.')
                return
              }
              setBusy(true)
              const path = entry.isDir ? ensureSlash(entry.path) : entry.path
              let res: { ok: boolean, message?: string }
              if (draftRef.current?.mode) {
                try { await fsCall('unlink', path); res = { ok: true }; loadDraft() } catch (err: any) { res = { ok: false, message: err?.message } }
              } else {
                res = await backend.fsDelete(drive.type, drive.key, drive.ns, path, entry.isDir)
              }
              setBusy(false)
              if (!res.ok) return Alert.alert('Delete failed', res.message || 'Unknown error')
              if (editor && !entry.isDir && editor.path === entry.path) setEditor(null)
              refresh()
            }
          }
        ]
      )
    },
    [backend, drive, editor, refresh, fsCall, loadDraft]
  )

  // --- the Draft (ADR-0012) -----------------------------------------------
  const setDraftMode = useCallback(async (on: boolean) => {
    try {
      await fsCall(on ? 'beginDraft' : 'endDraft', '/')
      await loadDraft()
      toast(on ? 'Draft Mode is on: saves wait in the Draft until you publish' : 'Draft Mode is off: saves go live')
    } catch (err: any) {
      Alert.alert('Draft Mode', err?.message || 'Unknown error')
    }
  }, [fsCall, loadDraft])

  const publishDraft = useCallback(async () => {
    setBusy(true)
    try {
      await fsCall('publishDraft', '/', [{}])
      toast('Published')
    } catch (err: any) {
      Alert.alert('Couldn’t publish', err?.message || 'Unknown error')
    }
    setBusy(false)
    await loadDraft()
    refresh()
  }, [fsCall, loadDraft, refresh])

  const discardDraft = useCallback(() => {
    Alert.alert('Discard the Draft?', 'Every change waiting in the Draft goes. The published drive stays as it is.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: async () => {
          try { await fsCall('discardDraft', '/', [{}]); toast('Draft discarded') } catch (err: any) { Alert.alert('Couldn’t discard', err?.message || 'Unknown error') }
          await loadDraft()
          refresh()
        }
      }
    ])
  }, [fsCall, loadDraft, refresh])

  // --- add files from the phone -------------------------------------------
  // Photos, videos and other files go into the open folder as they are, one at a time: the backend
  // reads each from the app's cache a piece at a time (RPC_FS_WRITE `fromPath`). A name already in
  // the folder gets " (2)", so nothing is overwritten.
  const addPicked = useCallback(async (picked: PickedFile[]) => {
    if (!drive || !picked.length) return
    const taken = new Set(entries.map((e) => e.name.toLowerCase()))
    let failed = 0
    for (let i = 0; i < picked.length; i++) {
      setAdding(picked.length > 1 ? `Adding ${i + 1} of ${picked.length}…` : 'Adding…')
      const name = freeName(picked[i].name, taken)
      taken.add(name.toLowerCase())
      const res = await backend.fsWriteFrom(drive.type, drive.key, drive.ns, joinPath(cwd, name), picked[i].uri)
      if (!res.ok) failed++
    }
    setAdding(null)
    await refresh()
    if (failed) Alert.alert('Some files weren’t added', `${failed} of ${picked.length} couldn’t be added. Try them again.`)
  }, [backend, drive, cwd, entries, refresh])

  const addFrom = useCallback((source: 'library' | 'camera' | 'files') => {
    const pick = source === 'files' ? pickFiles() : pickMedia(source)
    pick.then(addPicked).catch((err) => Alert.alert('Couldn’t add files', String(err?.message || err)))
  }, [addPicked])

  // --- breadcrumb ---------------------------------------------------------
  const crumbs = useMemo(() => {
    const segs = cwd.split('/').filter(Boolean)
    const out = [{ label: drive?.name || 'Root', path: '/' }]
    let acc = ''
    for (const seg of segs) {
      acc += '/' + seg
      out.push({ label: seg, path: acc + '/' })
    }
    return out
  }, [cwd, drive?.name])

  // The entry the row actions are for, kept after they close so the sheet keeps its rows while it
  // slides away.
  const sheetEntry = actionFor ?? lastActionFor.current
  if (actionFor) lastActionFor.current = actionFor

  if (!drive) return null

  return (
    <Modal visible={visible} animationType='slide' onRequestClose={editor ? closeEditor : back} presentationStyle='fullScreen'>
      <SafeAreaView style={s.root} edges={['top', 'bottom']}>
        {editor ? (
          <EditorScreen
            s={s}
            t={t}
            editor={editor}
            writable={writable}
            codeRef={codeRef}
            where={!draft?.mode ? null : skipsDraft(editor.path, draft.live) ? 'Saves live, skipping the Draft' : 'Saves to the Draft'}
            onBack={closeEditor}
            onChange={(text, dirty) => setEditor((e) => (e ? { ...e, text, dirty } : e))}
            onSave={saveFile}
          />
        ) : (
          <>
            <ScreenHeader
              title={drive.name}
              subtitle={`${drive.type === 'autobase' ? 'Collaborative' : 'Hyperdrive'}${writable ? '' : ' · read-only'}${draft?.mode ? ` · Draft${draft.changes ? `, ${draft.changes} unpublished` : ''}` : ''}`}
              onBack={back}
              actions={[
                ...(draft && writable ? [{ icon: 'pen-nib' as const, label: draft.mode ? 'Draft Mode is on' : 'Draft Mode', active: draft.mode, onPress: () => setDraftOpen(true) }] : []),
                ...(onHistory && drive.type === 'autobase' ? [{ icon: 'history' as const, label: 'Version history', onPress: () => onHistory() }] : [])
              ]}
            />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.crumbBar} contentContainerStyle={s.crumbContent}>
              {crumbs.map((c, i) => (
                <View key={c.path} style={s.crumbWrap}>
                  {i > 0 && <Text style={s.crumbSep}>/</Text>}
                  <TouchableOpacity onPress={() => goTo(c.path)} disabled={c.path === cwd} hitSlop={6}>
                    <Text numberOfLines={1} style={[s.crumb, c.path === cwd && s.crumbActive]}>{c.label}</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>

            {writable && (
              <View style={s.toolbar}>
                <Pressable style={s.toolBtn} onPress={promptNewFile} disabled={busy} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
                  <Icon name='file-alt' size={13} color={t.trustText} />
                  <Text style={s.toolBtnText}>New file</Text>
                </Pressable>
                <Pressable style={s.toolBtn} onPress={promptNewFolder} disabled={busy} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
                  <Icon name='folder-plus' size={13} color={t.trustText} />
                  <Text style={s.toolBtnText}>New folder</Text>
                </Pressable>
                <Pressable style={s.toolBtn} onPress={() => setAddOpen(true)} disabled={busy || !!adding} android_ripple={{ color: t.ripple }} accessibilityRole='button'>
                  <Icon name='plus' size={13} color={t.trustText} />
                  <Text style={s.toolBtnText}>Add files</Text>
                </Pressable>
              </View>
            )}
            {adding ? (
              <View style={s.addingBar}>
                <ActivityIndicator size='small' color={t.accent} />
                <Text style={s.addingText}>{adding}</Text>
              </View>
            ) : null}

            {loading ? (
              <View style={s.center}><ActivityIndicator color={t.accent} /></View>
            ) : error ? (
              <View style={s.center}><Text style={s.errText}>{error}</Text></View>
            ) : (
              <FlatList
                data={entries}
                keyExtractor={(e) => e.path}
                refreshControl={refreshControl}
                ListHeaderComponent={
                  cwd !== '/' ? (
                    <Pressable style={s.entry} onPress={() => goTo(parentOf(cwd))} android_ripple={{ color: t.ripple }} accessibilityLabel='Up one folder'>
                      <Icon name='level-up-alt' size={15} color={t.accent} style={s.entryIcon} />
                      <Text style={s.entryName}>..</Text>
                    </Pressable>
                  ) : null
                }
                ListEmptyComponent={<Text style={s.empty}>Empty folder</Text>}
                renderItem={({ item }) => (
                  <Pressable
                    style={s.entry}
                    android_ripple={{ color: t.ripple }}
                    onPress={() => (item.isDir ? goTo(ensureSlash(item.path)) : openFile(item))}
                    onLongPress={() => writable && setActionFor(item)}
                  >
                    <Icon name={item.isDir ? 'folder' : 'file'} regular={!item.isDir} size={15} color={item.isDir ? t.accent : t.textMuted} style={s.entryIcon} />
                    <Text numberOfLines={1} style={s.entryName}>{item.name}{item.isDir ? '/' : ''}</Text>
                    {writable && (
                      <IconButton icon='ellipsis-v' label={`More for ${item.name}`} size={15} onPress={() => setActionFor(item)} style={s.entryMore} />
                    )}
                  </Pressable>
                )}
              />
            )}
          </>
        )}

        {/* row actions */}
        <ActionSheet
          visible={!!actionFor}
          onClose={() => setActionFor(null)}
          title={sheetEntry ? `${sheetEntry.name}${sheetEntry.isDir ? '/' : ''}` : ''}
          groups={sheetEntry ? [[
            { label: 'Version history', icon: 'history', hidden: sheetEntry.isDir || !onHistory || drive.type !== 'autobase', onPress: () => onHistory!(sheetEntry.path) },
            { label: 'Rename', icon: 'pen', onPress: () => promptRename(sheetEntry) },
            { label: 'Delete', icon: 'trash-alt', destructive: true, onPress: () => confirmDelete(sheetEntry) }
          ]] : []}
        />

        <ActionSheet
          visible={addOpen}
          onClose={() => setAddOpen(false)}
          title='Add files'
          subtitle={`To ${cwd === '/' ? drive.name : cwd}`}
          groups={[[
            { label: 'Photos and videos', icon: 'images', onPress: () => addFrom('library') },
            { label: 'Take a photo', icon: 'camera', onPress: () => addFrom('camera') },
            { label: 'Files', icon: 'file-upload', onPress: () => addFrom('files') }
          ]]}
        />

        <ActionSheet
          visible={draftOpen}
          onClose={() => setDraftOpen(false)}
          title={draft?.mode ? 'Draft Mode is on' : 'Draft Mode is off'}
          subtitle={draft?.mode
            ? `Saves wait in the Draft until you publish.${draft.changes ? ` ${draft.changes} unpublished ${draft.changes === 1 ? 'change' : 'changes'}.` : ''}`
            : 'Saves go live. Turn it on to change files without anyone seeing until you publish.'}
          groups={draft ? [[
            { label: draft.mode ? 'Turn off Draft Mode' : 'Turn on Draft Mode', icon: 'pen-nib', onPress: () => setDraftMode(!draft.mode) },
            { label: `Publish ${draft.changes} ${draft.changes === 1 ? 'change' : 'changes'}`, icon: 'upload', hidden: !draft.changes, onPress: publishDraft },
            { label: 'Discard the Draft', icon: 'trash-alt', destructive: true, hidden: !draft.changes, onPress: discardDraft }
          ]] : []}
        />

        {/* text-input prompt (new / rename) */}
        {prompt && (
          <Overlay onDismiss={() => setPrompt(null)} s={s}>
            <PromptBody key={prompt.title + prompt.value} s={s} t={t} prompt={prompt} onDone={() => setPrompt(null)} />
          </Overlay>
        )}
      </SafeAreaView>
      <ToastHost />
    </Modal>
  )
}

function EditorScreen ({
  s,
  t,
  editor,
  writable,
  codeRef,
  where,
  onBack,
  onChange,
  onSave
}: {
  s: Styles
  t: Theme
  editor: EditorState
  writable: boolean
  codeRef: React.RefObject<CodeEditorHandle | null>
  where: string | null
  onBack: () => void
  onChange: (text: string, dirty: boolean) => void
  onSave: () => void
}) {
  return (
    <View style={s.root}>
      <ScreenHeader
        title={`${editor.name}${editor.dirty ? ' •' : ''}`}
        subtitle={where || editor.path}
        onBack={onBack}
        backLabel='Back to files'
        right={writable && editor.editable ? (
          <Pressable
            onPress={onSave}
            disabled={editor.saving || !editor.dirty}
            style={[s.saveBtn, !editor.dirty && s.saveBtnOff]}
            android_ripple={{ color: t.ripple }}
            accessibilityRole='button'
          >
            {editor.saving ? <ActivityIndicator size='small' color={t.onAccent} /> : <Text style={s.saveText}>Save</Text>}
          </Pressable>
        ) : undefined}
      />

      {editor.loading ? (
        <View style={s.center}><ActivityIndicator color={t.accent} /></View>
      ) : editor.editable ? (
        <CodeEditor ref={codeRef} path={editor.path} text={editor.text} readOnly={!writable} onChange={onChange} onSave={onSave} />
      ) : (
        <View style={s.center}>
          <Icon name='file' regular size={30} color={t.textMuted} />
          <Text style={s.binTitle}>Can’t edit this file here</Text>
          <Text style={s.binSub}>{editor.mime || 'binary'} · {formatBytes(editor.bytes)}</Text>
        </View>
      )}
    </View>
  )
}

function PromptBody ({ s, t, prompt, onDone }: { s: Styles; t: Theme; prompt: PromptState; onDone: () => void }) {
  const [value, setValue] = useState(prompt.value)
  return (
    <>
      <Text style={s.sheetTitle}>{prompt.title}</Text>
      <TextInput
        style={s.promptInput}
        value={value}
        onChangeText={setValue}
        placeholder={prompt.placeholder}
        placeholderTextColor={t.textMuted}
        autoFocus
        autoCapitalize='none'
        autoCorrect={false}
        spellCheck={false}
        onSubmitEditing={() => { prompt.onSubmit(value); onDone() }}
      />
      <View style={s.promptRow}>
        <TouchableOpacity style={s.promptCancel} onPress={onDone}>
          <Text style={s.promptCancelText}>Cancel</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.promptOk} onPress={() => { prompt.onSubmit(value); onDone() }}>
          <Text style={s.promptOkText}>{prompt.cta}</Text>
        </TouchableOpacity>
      </View>
    </>
  )
}

function Overlay ({ children, onDismiss, s }: { children: ReactNode; onDismiss: () => void; s: Styles }) {
  return (
    // A dialog in the top part of the screen: this page is a Modal, which never hears the keyboard
    // on Android (see AiPanel), so a field lower down would end up under it.
    <View style={s.overlay}>
      <TouchableOpacity style={s.overlayBackdrop} activeOpacity={1} onPress={onDismiss} />
      <View style={s.sheet}>{children}</View>
    </View>
  )
}

function formatBytes (n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

type Styles = ReturnType<typeof makeStyles>

function makeStyles (t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    saveBtn: { minHeight: 36, minWidth: 72, marginRight: 8, paddingHorizontal: 16, borderRadius: 999, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    saveBtnOff: { opacity: 0.4 },
    saveText: { color: t.onAccent, fontSize: 14, fontWeight: '600' },
    crumbBar: { maxHeight: 40, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
    crumbContent: { alignItems: 'center', paddingHorizontal: 14, gap: 2 },
    crumbWrap: { flexDirection: 'row', alignItems: 'center' },
    crumbSep: { color: t.textMuted, fontSize: 13, marginHorizontal: 6 },
    crumb: { color: t.accent, fontSize: 13, maxWidth: 160 },
    crumbActive: { color: t.text, fontWeight: '700' },
    toolbar: { flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
    toolBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, backgroundColor: t.trustBg, borderRadius: radius.pill, paddingHorizontal: 14, overflow: 'hidden' },
    toolBtnText: { color: t.trustText, fontSize: 13, fontWeight: '600' },
    addingBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
    addingText: { color: t.textDim, fontSize: 13 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    errText: { color: t.danger, fontSize: 14, textAlign: 'center' },
    empty: { color: t.textMuted, fontSize: 13, textAlign: 'center', marginTop: 40 },
    entry: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingLeft: 16, paddingRight: 4, gap: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
    entryIcon: { width: 18, textAlign: 'center' },
    entryName: { color: t.text, fontSize: 15, flex: 1 },
    entryMore: { width: 44 },
    code: { flex: 1, color: t.text, backgroundColor: t.surface, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 13, lineHeight: 19, padding: 16 },
    binTitle: { color: t.text, fontSize: 16, fontWeight: '600', marginTop: 12 },
    binSub: { color: t.textMuted, fontSize: 13, marginTop: 6 },
    overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-start', paddingTop: 96, paddingHorizontal: 24 },
    overlayBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: t.backdrop },
    sheet: { backgroundColor: t.surface, borderRadius: radius.lg + 6, padding: 20, gap: 4 },
    sheetTitle: { color: t.text, fontSize: 17, fontWeight: '600', marginBottom: 12 },
    promptInput: { height: 48, color: t.text, fontSize: 15, backgroundColor: t.bg, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, paddingHorizontal: 12, marginBottom: 12 },
    promptRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    promptCancel: { paddingHorizontal: 16, minHeight: 40, justifyContent: 'center' },
    promptCancelText: { color: t.textDim, fontSize: 15, fontWeight: '500' },
    promptOk: { backgroundColor: t.accent, borderRadius: radius.pill, paddingHorizontal: 20, minHeight: 40, justifyContent: 'center' },
    promptOkText: { color: t.onAccent, fontSize: 15, fontWeight: '600' }
  })
}

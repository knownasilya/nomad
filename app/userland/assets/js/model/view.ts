// A 3D model in Assets (shared/assets.mjs kind 'model'): glTF (.glb, or .gltf with its buffers
// inside), OBJ, STL, PLY, FBX and 3MF, drawn with three.js. Desktop's nomad://assets loads it as
// js/model.build.js (scripts/build.js) when a model is opened or needs a thumbnail; the phone's
// viewer page carries it as text and imports it for `kind=model` (phone-viewer.js,
// scripts/build-doc-viewer.mjs).
//
// showModel draws one you can turn (drag), zoom (wheel or pinch) and move (right-drag or two
// fingers), with Spin and Reset view. modelThumb draws one still, from the front and a little above,
// for the grid. Nothing reaches the network: a file the model names beside it (a .gltf's .bin, an
// FBX's textures) is never fetched, and a model that can't do without one says so.

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js'
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

// What the viewer opens, by extension (shared/assets.mjs MODEL_EXT).
export const FORMATS = ['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx', '3mf']

// A model that can't be shown, in words for the person looking at it.
export class ModelError extends Error {
  name = 'ModelError'
}

export interface ModelInfo {
  triangles: number
  points: number
  parts: number
  animations: number
  // Files the model names beside it that weren't there (textures, mostly).
  missing: string[]
}

export interface LoadedModel {
  object: THREE.Object3D
  animations: THREE.AnimationClip[]
  info: ModelInfo
}

const extOf = (name: string) => (/\.([a-z0-9]{1,8})$/i.exec(name || '')?.[1] || '').toLowerCase()

function bufferOf(data: Uint8Array): ArrayBuffer {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}

// Every file a loader asks for that isn't inside the model (a data: or blob: URL) is noted and
// answered with nothing, so the page never asks the network (or the drive) for it.
function sealedManager(missing: string[]) {
  const manager = new THREE.LoadingManager()
  manager.setURLModifier((url) => {
    if (/^(data|blob):/i.test(url)) return url
    const name = decodeURIComponent(String(url).split(/[?#]/)[0].split(/[\\/]/).pop() || url)
    if (name && !missing.includes(name)) missing.push(name)
    return 'data:application/octet-stream;base64,'
  })
  return manager
}

// A model with no colors of its own (STL, most PLY, an OBJ without its .mtl) is a mid gray, which
// reads on the dark viewer and on a thumbnail's light backdrop.
const GRAY = 0x8f99a6
const plain = () => new THREE.MeshStandardMaterial({ color: GRAY, roughness: 0.5, metalness: 0.1 })

// A geometry on its own (STL, PLY): a mesh, or a cloud of points when it has no faces.
function fromGeometry(geometry: THREE.BufferGeometry, faces: boolean): THREE.Object3D {
  const colors = geometry.hasAttribute('color')
  if (!faces) {
    const size = (geometry.boundingSphere || (geometry.computeBoundingSphere(), geometry.boundingSphere)).radius / 400
    return new THREE.Points(geometry, new THREE.PointsMaterial({ size: size || 0.01, vertexColors: colors, color: colors ? 0xffffff : GRAY }))
  }
  if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals()
  const material = plain()
  if (colors) {
    material.vertexColors = true
    material.color.set(0xffffff)
  }
  return new THREE.Mesh(geometry, material)
}

/** The model in a file, ready to draw. Throws a ModelError that says why when it can't be. */
export async function loadModel(data: Uint8Array, name: string): Promise<LoadedModel> {
  const ext = extOf(name)
  const missing: string[] = []
  const manager = sealedManager(missing)
  let object: THREE.Object3D
  let animations: THREE.AnimationClip[] = []
  // A model made Z-up (3D printing: STL, 3MF) stands up the way three.js looks at it, Y-up.
  let zUp = false
  try {
    if (ext === 'glb' || ext === 'gltf') {
      const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder)
      const gltf = await loader.parseAsync(ext === 'gltf' ? new TextDecoder().decode(data) : bufferOf(data), '')
      object = gltf.scene || gltf.scenes?.[0]
      animations = gltf.animations || []
    } else if (ext === 'obj') {
      object = new OBJLoader(manager).parse(new TextDecoder().decode(data))
      // Its colors would be in an .mtl beside it, which is never read: OBJLoader's own white, shiny
      // material gives way to the gray (vertex colors stay).
      object.traverse((o: any) => {
        if (o.isMesh && ![].concat(o.material || []).some((m: any) => m.vertexColors)) o.material = plain()
      })
    } else if (ext === 'stl') {
      const geometry = new STLLoader(manager).parse(bufferOf(data))
      object = fromGeometry(geometry, true)
      zUp = true
    } else if (ext === 'ply') {
      const geometry = new PLYLoader(manager).parse(bufferOf(data))
      object = fromGeometry(geometry, !!geometry.index)
    } else if (ext === 'fbx') {
      object = new FBXLoader(manager).parse(bufferOf(data), '')
      animations = (object as THREE.Group).animations || []
    } else if (ext === '3mf') {
      object = new ThreeMFLoader(manager).parse(bufferOf(data))
      zUp = true
    } else {
      throw new ModelError(`The viewer doesn’t open .${ext || '?'} files`)
    }
  } catch (err) {
    if (err instanceof ModelError) throw err
    const why = String((err as Error)?.message || err)
    if (/draco/i.test(why)) throw new ModelError('This model is compressed with Draco, which the viewer can’t open yet')
    if (/ktx2|basis/i.test(why)) throw new ModelError('This model’s textures are KTX2, which the viewer can’t open yet')
    if (missing.length) throw new ModelError(`This model needs ${listOf(missing)}, kept beside it. Save it as one .glb file to see it here`)
    throw new ModelError(`This model couldn’t be read (${why})`)
  }
  if (!object) throw new ModelError('There’s nothing to draw in this model')
  if (zUp) {
    const up = new THREE.Group()
    object.rotation.x = -Math.PI / 2
    up.add(object)
    object = up
  }
  const info: ModelInfo = { triangles: 0, points: 0, parts: 0, animations: animations.length, missing }
  object.traverse((o: any) => {
    const g: THREE.BufferGeometry | undefined = o.geometry
    if (!g?.attributes?.position) return
    if (o.isMesh) {
      info.parts++
      info.triangles += Math.floor((g.index ? g.index.count : g.attributes.position.count) / 3)
    } else if (o.isPoints) {
      info.parts++
      info.points += g.attributes.position.count
    } else if (o.isLine) info.parts++
  })
  if (!info.parts || new THREE.Box3().setFromObject(object).isEmpty()) throw new ModelError('There’s nothing to draw in this model')
  return { object, animations, info }
}

function listOf(names: string[]) {
  const shown = names.slice(0, 3).join(', ')
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown
}

/** "12,480 triangles · 3 parts · 1 animation", and what it couldn't find. */
export function describeModel(info: ModelInfo): string {
  const n = (x: number, one: string, many = one + 's') => `${x.toLocaleString('en-US')} ${x === 1 ? one : many}`
  return [
    info.triangles ? n(info.triangles, 'triangle') : '',
    info.points ? n(info.points, 'point') : '',
    info.parts > 1 ? n(info.parts, 'part') : '',
    info.animations ? n(info.animations, 'animation') : '',
    info.missing.length ? `${listOf(info.missing)} not found beside it` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

// A stage
// =

interface Stage {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  model: THREE.Group
  height: number
  radius: number
  dispose(): void
}

function makeRenderer(canvas: HTMLCanvasElement, keep = false) {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: keep })
  } catch {
    throw new ModelError('This device can’t draw 3D here (no WebGL)')
  }
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.NeutralToneMapping
  return renderer
}

// The model on its floor (y = 0), centered, lit by a soft room and a key light.
function makeStage(loaded: LoadedModel, renderer: THREE.WebGLRenderer, aspect: number): Stage {
  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const env = pmrem.fromScene(room, 0.04).texture
  scene.environment = env
  scene.environmentIntensity = 0.9
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.1))
  const key = new THREE.DirectionalLight(0xffffff, 1.6)
  key.position.set(3, 5, 4)
  scene.add(key)

  const model = new THREE.Group()
  model.add(loaded.object)
  const box = new THREE.Box3().setFromObject(loaded.object, true)
  const center = box.getCenter(new THREE.Vector3())
  loaded.object.position.sub(new THREE.Vector3(center.x, box.min.y, center.z))
  scene.add(model)
  const size = box.getSize(new THREE.Vector3())
  const radius = Math.max(size.length() / 2, 1e-6)

  const camera = new THREE.PerspectiveCamera(35, aspect, radius / 100, radius * 100)
  const stage: Stage = {
    renderer,
    scene,
    camera,
    model,
    height: size.y,
    radius,
    dispose() {
      scene.traverse((o: any) => {
        o.geometry?.dispose?.()
        for (const m of [].concat(o.material || [])) {
          for (const v of Object.values(m)) if ((v as any)?.isTexture) (v as THREE.Texture).dispose()
          m.dispose?.()
        }
      })
      env.dispose()
      room.dispose?.()
      pmrem.dispose()
    },
  }
  frame(stage)
  return stage
}

// The camera where the whole model fits, from the front, a little right and above.
function frame(stage: Stage, target?: THREE.Vector3) {
  const { camera, radius } = stage
  const half = (camera.fov * Math.PI) / 360
  const across = Math.atan(Math.tan(half) * camera.aspect)
  const dist = (radius / Math.sin(Math.min(half, across))) * 1.08
  const center = new THREE.Vector3(0, stage.height / 2, 0)
  camera.position.copy(center).addScaledVector(new THREE.Vector3(0.75, 0.55, 1).normalize(), dist)
  camera.near = dist / 200
  camera.far = dist * 50
  camera.lookAt(center)
  camera.updateProjectionMatrix()
  target?.copy(center)
}

// The floor's grid, faint, a little wider than the model.
function floor(stage: Stage) {
  const raw = stage.radius * 3
  const step = Math.pow(10, Math.floor(Math.log10(raw / 10)))
  const size = Math.ceil(raw / step) * step
  const grid = new THREE.GridHelper(size, Math.round(size / step), 0xffffff, 0xffffff)
  const mats = [].concat(grid.material as any)
  for (const m of mats) {
    m.transparent = true
    m.opacity = 0.09
    m.depthWrite = false
  }
  return grid
}

// The viewer
// =

export interface ModelView {
  info: ModelInfo
  reset(): void
  setSpin(on: boolean): void
  destroy(): void
}

export interface ShowOptions {
  // 'icons' (desktop: icon buttons with tooltips) or 'labels' (the phone: icon and word).
  buttons?: 'icons' | 'labels'
  // Called once the first frame is on screen.
  onShown?: () => void
}

const ICONS = {
  spin: '<path d="M12 4a8 8 0 1 0 7.75 6H17.7A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35A7.96 7.96 0 0 0 12 4z"/>',
  reset: '<path d="M5 9V5h4V3H3v6h2zm14 0h2V3h-6v2h4v4zM5 15H3v6h6v-2H5v-4zm14 4h-4v2h6v-6h-2v4zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/>',
}

let styled = false
function addStyles() {
  if (styled) return
  styled = true
  const css = `
.mv { position: relative; width: 100%; height: 100%; min-height: 240px; overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none;
  background: radial-gradient(ellipse at 50% 40%, #2a2d36 0%, #17181d 60%, #0e0f12 100%); color: #fff; font: 12px/1.4 -apple-system, BlinkMacSystemFont, system-ui, Roboto, 'Segoe UI', sans-serif; }
.mv canvas { display: block; width: 100%; height: 100%; outline: 0; cursor: grab; }
.mv canvas:active { cursor: grabbing; }
.mv-tools { position: absolute; top: 10px; right: 10px; display: flex; gap: 6px; }
.mv-tools button { display: inline-flex; align-items: center; gap: 6px; height: 32px; min-width: 32px; padding: 0 8px; border: 0; border-radius: 16px;
  background: rgba(0, 0, 0, 0.45); color: rgba(255, 255, 255, 0.85); font: inherit; font-size: 13px; cursor: pointer; justify-content: center; }
.mv-tools button:hover { background: rgba(0, 0, 0, 0.65); color: #fff; }
.mv-tools button:focus-visible { outline: 2px solid rgba(255, 255, 255, 0.7); outline-offset: 1px; }
.mv-tools button[aria-pressed='true'] { background: rgba(255, 255, 255, 0.88); color: #111; }
.mv-labels .mv-tools button { height: 36px; padding: 0 12px 0 10px; border-radius: 18px; }
.mv-tools svg { width: 16px; height: 16px; fill: currentColor; flex: none; }
.mv-info { position: absolute; left: 12px; bottom: 10px; right: 12px; color: rgba(255, 255, 255, 0.6); pointer-events: none; text-shadow: 0 1px 2px rgba(0,0,0,0.6); }
.mv-hint { position: absolute; left: 50%; bottom: 34px; transform: translateX(-50%); padding: 5px 12px; border-radius: 14px; background: rgba(0, 0, 0, 0.5);
  color: rgba(255, 255, 255, 0.85); white-space: nowrap; pointer-events: none; transition: opacity 0.4s; }
.mv-hint.gone { opacity: 0; }
`
  const style = document.createElement('style')
  style.textContent = css
  document.head.appendChild(style)
}

function button(label: string, icon: string, withLabel: boolean, onClick: () => void) {
  const b = document.createElement('button')
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`
  if (withLabel) b.append(label === 'Reset view' ? 'Reset' : label)
  b.addEventListener('click', onClick)
  return b
}

/** Draws the model in `node` (which it fills), turning slowly until it's touched. */
export async function showModel(node: HTMLElement, data: Uint8Array, name: string, opts: ShowOptions = {}): Promise<ModelView> {
  addStyles()
  const loaded = await loadModel(data, name)
  const box = document.createElement('div')
  box.className = 'mv' + (opts.buttons === 'labels' ? ' mv-labels' : '')
  const canvas = document.createElement('canvas')
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', `3D model ${name}`)
  canvas.tabIndex = 0
  box.append(canvas)
  node.replaceChildren(box)

  const renderer = makeRenderer(canvas)
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  const w0 = box.clientWidth || 800
  const h0 = box.clientHeight || 600
  renderer.setSize(w0, h0, false)
  const stage = makeStage(loaded, renderer, w0 / h0)
  stage.scene.add(floor(stage))
  const { scene, camera } = stage

  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.autoRotateSpeed = 1.2
  controls.minDistance = stage.radius / 20
  controls.maxDistance = stage.radius * 20
  frame(stage, controls.target)
  controls.update()
  const still = matchMedia?.('(prefers-reduced-motion: reduce)').matches
  controls.autoRotate = !still

  const mixer = loaded.animations.length ? new THREE.AnimationMixer(loaded.object) : null
  for (const clip of loaded.animations) mixer!.clipAction(clip).play()
  const timer = new THREE.Timer()

  let dirty = true
  controls.addEventListener('change', () => (dirty = true))

  // Spin and Reset view, and what the model is.
  const labels = opts.buttons === 'labels'
  const spin = button('Spin', ICONS.spin, labels, () => setSpin(!controls.autoRotate))
  const reset = button('Reset view', ICONS.reset, labels, () => {
    frame(stage, controls.target)
    controls.update()
    dirty = true
  })
  const tools = document.createElement('div')
  tools.className = 'mv-tools'
  tools.append(spin, reset)
  const info = document.createElement('div')
  info.className = 'mv-info'
  info.textContent = describeModel(loaded.info)
  const touch = matchMedia?.('(pointer: coarse)').matches
  const hint = document.createElement('div')
  hint.className = 'mv-hint'
  hint.textContent = touch ? 'Drag to turn · Pinch to zoom · Two fingers to move' : 'Drag to turn · Scroll to zoom · Right-drag to move'
  box.append(tools, info, hint)

  function setSpin(on: boolean) {
    controls.autoRotate = on
    spin.setAttribute('aria-pressed', String(on))
    spin.title = on ? 'Stop spinning' : 'Spin'
    spin.setAttribute('aria-label', spin.title)
    dirty = true
  }
  setSpin(controls.autoRotate)
  // The first touch stops the spin and the hint.
  controls.addEventListener('start', () => {
    if (controls.autoRotate) setSpin(false)
    hint.classList.add('gone')
  })
  const hintTimer = setTimeout(() => hint.classList.add('gone'), 6000)

  const resize = new ResizeObserver(() => {
    const w = box.clientWidth
    const h = box.clientHeight
    if (!w || !h) return
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    dirty = true
  })
  resize.observe(box)

  let lost = false
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    lost = true
    info.textContent = 'The 3D view stopped (this device took its graphics back). Open the file again to see it.'
  })

  let raf = 0
  let shown = false
  const tick = () => {
    raf = requestAnimationFrame(tick)
    // Kept while the viewer shows another file (desktop's previewCache): it waits, off the page.
    if (lost || !box.isConnected) return
    controls.update()
    if (mixer) {
      timer.update()
      mixer.update(timer.getDelta())
      dirty = true
    }
    if (!dirty) return
    dirty = false
    renderer.render(scene, camera)
    if (!shown) {
      shown = true
      opts.onShown?.()
    }
  }
  tick()

  return {
    info: loaded.info,
    reset: () => reset.click(),
    setSpin,
    destroy() {
      cancelAnimationFrame(raf)
      clearTimeout(hintTimer)
      resize.disconnect()
      controls.dispose()
      mixer?.stopAllAction()
      stage.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}

// Thumbnails
// =

/** The model drawn still on a light backdrop, `side` pixels square, as a JPEG Blob. */
export async function modelThumb(data: Uint8Array, name: string, { side = 480, quality = 0.75 } = {}): Promise<Blob> {
  const loaded = await loadModel(data, name)
  const canvas = document.createElement('canvas')
  canvas.width = side
  canvas.height = side
  const renderer = makeRenderer(canvas, true)
  renderer.setPixelRatio(1)
  renderer.setSize(side, side, false)
  renderer.setClearColor(0x000000, 0)
  const stage = makeStage(loaded, renderer, 1)
  try {
    // The first frame of an animated model, posed.
    if (loaded.animations.length) {
      const mixer = new THREE.AnimationMixer(loaded.object)
      for (const clip of loaded.animations) mixer.clipAction(clip).play()
      mixer.update(0)
    }
    // On a gradient, like the viewer's backdrop but light, so it reads on either scheme's grid.
    const out = document.createElement('canvas')
    out.width = side
    out.height = side
    const ctx = out.getContext('2d')!
    const g = ctx.createRadialGradient(side / 2, side * 0.4, side * 0.05, side / 2, side / 2, side * 0.75)
    g.addColorStop(0, '#f7f8fa')
    g.addColorStop(1, '#d9dde3')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, side, side)
    renderer.render(stage.scene, stage.camera)
    ctx.drawImage(canvas, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/jpeg', quality))
    if (!blob) throw new ModelError('The thumbnail couldn’t be drawn')
    return blob
  } finally {
    stage.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
}

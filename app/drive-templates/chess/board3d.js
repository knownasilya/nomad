// The board in 3D: wood, a lamp, and pieces that stand on it (their shapes are in /pieces3d.js). app.js
// says what is where; this draws it, moves pieces to their new squares, and says what was pointed at.
// Nothing is drawn while nothing changes.
import { WebGLRenderer, Scene, PerspectiveCamera, Color, Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, MeshBasicMaterial, CanvasTexture, SRGBColorSpace, RepeatWrapping, PlaneGeometry, BoxGeometry, CircleGeometry, RingGeometry, Shape, Path, ShapeGeometry, ExtrudeGeometry, SpotLight, DirectionalLight, PMREMGenerator, Raycaster, Vector2, Vector3, Plane, ACESFilmicToneMapping, PCFShadowMap } from '/three.js'
import { makePieces } from '/pieces3d.js'

const dark = matchMedia('(prefers-color-scheme: dark)')
const still = matchMedia('(prefers-reduced-motion: reduce)')

// --- Wood ---

const hash = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n) }
const dice = Float32Array.from({ length: 65536 }, (_, i) => hash(i & 255, i >> 8))
const roll = (x, y) => dice[(x & 255) + ((y & 255) << 8)]
function noise (x, y) {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v)
  return (roll(i, j) * (1 - a) + roll(i + 1, j) * a) * (1 - b) + (roll(i, j + 1) * (1 - a) + roll(i + 1, j + 1) * a) * b
}
const rgb = (hex) => [hex >> 16, hex >> 8 & 255, hex & 255]
// A plank seen from above, its grain running down: wide rings, fine fibres and short dark pores.
function wood (w, h, pale, deep, { rings = 7, pores = 0.5, seed = 0 } = {}) {
  const c = canvas(w, h), g = c.getContext('2d'), img = g.createImageData(w, h), a = rgb(pale), b = rgb(deep)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / 512, v = y / 512
    const bend = noise(u * 2.2 + seed, v * 0.7) * 1.5 + noise(u * 5 + seed, v * 1.6) * 0.35
    const ring = (u * rings + bend * 2.2) % 1
    const fibre = noise(u * 190 + seed, v * 5), pore = noise(u * 300 + seed, v * 16)
    let t = Math.pow(ring, 2.2) * 0.62 + fibre * 0.3 + noise(u * 1.3 + 9 + seed, v * 0.9) * 0.28 - 0.1
    if (pore > 0.8) t += (pore - 0.8) * 2 * pores
    t = Math.min(1, Math.max(0, t))
    const o = (y * w + x) * 4
    for (let k = 0; k < 3; k++) img.data[o + k] = a[k] + (b[k] - a[k]) * t
    img.data[o + 3] = 255
  }
  g.putImageData(img, 0, 0)
  return c
}
function canvas (w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c }

const FRAME = 0.62 // how far the board goes past its squares
function boardTop () {
  const S = 2048, c = canvas(S, S), g = c.getContext('2d')
  const unit = S / (8 + FRAME * 2), edge = FRAME * unit
  const maple = wood(512, 512, 0xefd2a0, 0xc99a5d, { rings: 6, pores: 0.25 }), walnut = wood(512, 512, 0x8a5433, 0x4b2817, { rings: 8, seed: 3 })
  const rim = wood(512, 1024, 0x5d3420, 0x30180e, { rings: 6, seed: 7 })
  // The frame: four pieces with their grain along them, cut at the corners.
  for (let i = 0; i < 4; i++) {
    g.save()
    g.translate(S / 2, S / 2); g.rotate(i * Math.PI / 2); g.translate(-S / 2, -S / 2)
    g.beginPath(); g.moveTo(0, 0); g.lineTo(edge, edge); g.lineTo(edge, S - edge); g.lineTo(0, S); g.clip()
    g.drawImage(rim, i * 90, 0, 128, 1024, 0, 0, edge, S)
    g.restore()
  }
  g.strokeStyle = 'rgb(20 8 4 / .5)'; g.lineWidth = 2
  for (const [x, y] of [[0, 0], [S, 0], [0, S], [S, S]]) { g.beginPath(); g.moveTo(x, y); g.lineTo(x ? S - edge : edge, y ? S - edge : edge); g.stroke() }
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const x = edge + f * unit, y = edge + r * unit, pale = (r + f) % 2 === 0
    g.save()
    g.translate(x + unit / 2, y + unit / 2)
    if (hash(f, r) > 0.5) g.rotate(Math.PI)
    g.drawImage(pale ? maple : walnut, hash(f + 1, r) * 300, hash(f, r + 5) * 300, 210, 210, -unit / 2, -unit / 2, unit, unit)
    g.fillStyle = `rgb(${hash(r, f * 3) > 0.5 ? '255 235 200' : '40 15 5'} / ${0.02 + hash(r * 5, f) * 0.06})`
    g.fillRect(-unit / 2, -unit / 2, unit, unit)
    g.restore()
  }
  g.strokeStyle = 'rgb(35 14 6 / .55)'; g.lineWidth = 2
  for (let i = 0; i <= 8; i++) { const p = edge + i * unit; g.beginPath(); g.moveTo(edge, p); g.lineTo(S - edge, p); g.moveTo(p, edge); g.lineTo(p, S - edge); g.stroke() }
  g.strokeStyle = '#d9ab62'; g.lineWidth = 7; g.strokeRect(edge - 11, edge - 11, S - edge * 2 + 22, S - edge * 2 + 22)
  g.fillStyle = '#e6bd7c'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `600 ${unit * 0.27}px Georgia, "Times New Roman", serif`
  const put = (t, x, y, turned) => { g.save(); g.translate(x, y); if (turned) g.rotate(Math.PI); g.fillText(t, 0, 0); g.restore() }
  for (let i = 0; i < 8; i++) {
    const p = edge + (i + 0.5) * unit, q = edge * 0.44
    put('abcdefgh'[i], p, S - q); put('abcdefgh'[i], p, q, true)
    put(String(8 - i), q, p); put(String(8 - i), S - q, p, true)
  }
  return c
}
function tableTop (night) {
  const S = 2048, c = canvas(S, S), g = c.getContext('2d'), n = 20, w = S / n
  const plank = night ? wood(512, 1024, 0x4a3026, 0x22130f, { rings: 4, seed: 11 }) : wood(512, 1024, 0xd9bd98, 0xb08c62, { rings: 4, seed: 11, pores: 0.3 })
  for (let i = 0; i < n; i++) {
    let y = -hash(i, 1) * 900
    for (let k = 0; y < S; k++) {
      const len = 420 + hash(i, k + 2) * 420
      g.drawImage(plank, hash(i * 3, k) * 330, hash(k, i * 3) * 300, 180, 720, i * w, y, w, len)
      g.fillStyle = `rgb(${hash(k, i) > 0.5 ? '255 240 220' : '20 8 4'} / ${hash(i, k) * 0.09})`; g.fillRect(i * w, y, w, len)
      y += len
      g.fillStyle = 'rgb(15 6 3 / .6)'; g.fillRect(i * w, y - 2, w, 3)
    }
    g.fillStyle = 'rgb(15 6 3 / .6)'; g.fillRect(i * w - 1, 0, 2, S)
  }
  // It fades into the page around it.
  const fade = g.createRadialGradient(S / 2, S / 2, S * 0.24, S / 2, S / 2, S * 0.5)
  for (let i = 0; i <= 8; i++) { const t = i / 8; fade.addColorStop(t, `rgb(0 0 0 / ${1 - t * t * (3 - 2 * t)})`) }
  g.globalCompositeOperation = 'destination-in'; g.fillStyle = fade; g.fillRect(0, 0, S, S)
  return c
}

// --- The scene ---

const at = (s) => [(s & 7) - 3.5, 3.5 - (s >> 4)]
const LIFT = 0.26
const FULL = [0, 8, 2, 2, 2, 1, 1]

// `on`: { tap(square), can(square), drop(from, to), fail() }. `frame` is the element the board must fit in.
export function createBoard (frame, on) {
  const el = document.createElement('canvas')
  el.className = 'stage'
  el.setAttribute('aria-hidden', 'true')
  const gl = new WebGLRenderer({ canvas: el, antialias: true, alpha: true, powerPreference: 'high-performance' })
  gl.toneMapping = ACESFilmicToneMapping
  gl.shadowMap.enabled = true
  gl.shadowMap.type = PCFShadowMap
  const scene = new Scene()
  const camera = new PerspectiveCamera(28, 1, 0.5, 80)
  const gone = new AbortController()
  const listen = (target, type, f, o) => target.addEventListener(type, f, { ...o, signal: gone.signal })

  const texture = (c, colour = true) => { const t = new CanvasTexture(c); if (colour) t.colorSpace = SRGBColorSpace; t.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy()); return t }

  const table = new Mesh(new PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new MeshStandardMaterial({ roughness: 0.62, transparent: true }))
  table.position.y = -0.404
  table.receiveShadow = true
  const top = texture(boardTop())
  const half = 4 + FRAME
  const face = new Mesh(new PlaneGeometry(half * 2, half * 2).rotateX(-Math.PI / 2), new MeshPhysicalMaterial({ map: top, roughness: 0.55, clearcoat: 0.28, clearcoatRoughness: 0.34, bumpMap: top, bumpScale: 0.6 }))
  face.receiveShadow = true
  const rim = texture(wood(256, 256, 0x54301d, 0x2b150c, { seed: 5 }))
  rim.wrapS = rim.wrapT = RepeatWrapping
  const slab = new Shape().moveTo(-half, -half).lineTo(half, -half).lineTo(half, half).lineTo(-half, half)
  const body = new Mesh(new ExtrudeGeometry(slab, { depth: 0.3, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 4 }).rotateX(-Math.PI / 2).translate(0, -0.352, 0), new MeshPhysicalMaterial({ map: rim, roughness: 0.4, clearcoat: 0.5, clearcoatRoughness: 0.25 }))
  body.castShadow = body.receiveShadow = true
  scene.add(table, body, face)

  const shapes = makePieces()
  const grainW = texture(wood(256, 256, 0xf7e3bd, 0xdcb880, { rings: 3, pores: 0.15, seed: 2 })), grainB = texture(wood(256, 256, 0x3a241b, 0x160c09, { rings: 3, seed: 4 }))
  for (const t of [grainW, grainB]) t.wrapS = t.wrapT = RepeatWrapping
  const white = new MeshPhysicalMaterial({ map: grainW, roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.18 })
  const black = new MeshPhysicalMaterial({ map: grainB, roughness: 0.34, clearcoat: 0.85, clearcoatRoughness: 0.14 })

  // The lamp hangs to the left of whoever is playing. It turns with the board.
  const lamps = new Group()
  const lamp = new SpotLight(0xffffff, 1, 40, 0.5, 0.75, 1.4)
  lamp.position.set(-7.5, 11, -3.5)
  lamp.castShadow = true
  lamp.shadow.mapSize.set(2048, 2048)
  lamp.shadow.radius = 3
  lamp.shadow.bias = -0.0004
  lamp.shadow.normalBias = 0.02
  lamp.shadow.camera.near = 4
  lamp.shadow.camera.far = 26
  const fill = new DirectionalLight(0xffffff, 0.3)
  fill.position.set(6, 6, 8)
  lamps.add(lamp, lamp.target, fill)
  scene.add(lamps)

  // What the varnish reflects: a dim room with a window and two lamps.
  function room (night) {
    const s = new Scene(), box = (w, h, d, x, y, z, c, k) => { const m = new Mesh(new BoxGeometry(w, h, d), new MeshBasicMaterial({ color: new Color(c).multiplyScalar(k) })); m.position.set(x, y, z); s.add(m) }
    s.background = new Color(night ? 0x17100f : 0x8a8078)
    box(30, 0.2, 30, 0, -4, 0, night ? 0x1c110c : 0x8f7355, 1)
    box(7, 5, 0.2, -6, 6, -11, night ? 0xffc98f : 0xf3f8ff, night ? 5 : 9)
    box(0.2, 4, 7, -12, 5, 2, night ? 0xffb877 : 0xffffff, night ? 1.3 : 2.2)
    box(5, 0.2, 5, 3, 12, 2, night ? 0xffdcb4 : 0xffffff, night ? 5 : 6)
    box(0.2, 3, 4, 12, 4, -4, 0xffe2c0, night ? 1.5 : 3)
    const p = new PMREMGenerator(gl), t = p.fromScene(s, 0.02).texture
    p.dispose()
    return t
  }
  function dress () {
    const night = dark.matches
    table.material.map?.dispose(); scene.environment?.dispose()
    table.material.map = texture(tableTop(night))
    table.material.needsUpdate = true
    scene.environment = room(night)
    scene.environmentIntensity = night ? 0.68 : 0.62
    lamp.color.set(night ? 0xffd2a0 : 0xfff1dd)
    lamp.intensity = night ? 150 : 165
    fill.color.set(night ? 0xa9b8ff : 0xffffff)
    fill.intensity = night ? 0.25 : 0.5
    gl.toneMappingExposure = night ? 1.0 : 1.05
    wake()
  }
  listen(dark, 'change', dress)

  // --- Marks on the squares ---

  const marks = new Group()
  scene.add(marks)
  const flat = (g, color, opacity) => ({ g: g.rotateX(-Math.PI / 2), m: new MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false }) })
  const hollow = (out, inn) => { const s = new Shape().moveTo(-out, -out).lineTo(out, -out).lineTo(out, out).lineTo(-out, out); s.holes.push(new Path().moveTo(-inn, -inn).lineTo(-inn, inn).lineTo(inn, inn).lineTo(inn, -inn)); return new ShapeGeometry(s) }
  const MARKS = {
    last: flat(new PlaneGeometry(0.985, 0.985), 0xffc94a, 0.34),
    picked: flat(new PlaneGeometry(0.985, 0.985), 0xffc94a, 0.62),
    check: flat(new CircleGeometry(0.49, 40), 0xff2a1e, 0.72),
    dot: flat(new CircleGeometry(0.15, 32), 0xffd257, 0.95),
    edge: flat(new RingGeometry(0.15, 0.185, 32), 0x3a1a08, 0.8),
    take: flat(new RingGeometry(0.4, 0.475, 48), 0xffd257, 0.95),
    near: flat(hollow(0.5, 0.465), 0xffffff, 1),
    focus: flat(hollow(0.47, 0.4), 0x2f7bff, 1)
  }
  function mark (kind, s, y) {
    const { g, m } = MARKS[kind], [x, z] = at(s), o = new Mesh(g, m)
    o.position.set(x, y, z)
    marks.add(o)
  }

  // --- Pieces: each keeps its own mesh from square to square, and to the table when it is taken ---

  const men = [] // { mesh, p, s (a square, or -1 on the table), slot }
  const moves = new Map()
  function make (p) {
    const mesh = new Mesh(shapes[Math.abs(p)], p > 0 ? white : black)
    mesh.castShadow = mesh.receiveShadow = true
    // Knights look half to the side, so their shape is seen.
    mesh.rotation.y = Math.abs(p) === 2 ? (p > 0 ? 2.45 : -0.7) : (p > 0 ? 0 : Math.PI)
    scene.add(mesh)
    const man = { mesh, p, s: -2, slot: -1 }
    mesh.man = man
    men.push(man)
    return man
  }
  const room2 = () => view.w / view.h > 1.15
  function rest (man) {
    if (man.s >= 0) { const [x, z] = at(man.s); return [x, man.s === state.picked && !drag ? LIFT : 0, z, 1] }
    // White's taken pieces stand on Black's right, and the other way round.
    const side = man.p > 0 ? -1 : 1, col = man.slot >> 3, row = man.slot & 7
    return [side * (5.25 + col * 0.72), -0.404, side * (3.7 - row * 0.78), room2() ? 0.9 : 0]
  }
  function send (man, fast) {
    const goal = rest(man), m = man.mesh, from = [m.position.x, m.position.y, m.position.z, m.scale.x]
    const old = moves.get(man)
    if (old && old.goal.every((v, i) => v === goal[i])) return
    if (goal.every((v, i) => Math.abs(v - from[i]) < 1e-4)) { moves.delete(man); return }
    const far = Math.hypot(goal[0] - from[0], goal[2] - from[2])
    if (fast || still.matches) { set(m, goal); moves.delete(man) } else moves.set(man, { from, goal, t: 0, ms: far < 0.01 ? 140 : 260 + Math.min(260, far * 45), arc: far < 0.01 ? 0 : man.s < 0 || Math.abs(man.p) === 2 ? 1.5 : 0.22 })
    wake()
  }
  const set = (m, [x, y, z, k]) => { m.position.set(x, y, z); m.scale.setScalar(Math.max(k, 0.0001)); m.visible = k > 0.01 }

  let state = { board: [], picked: null }
  let first = true
  function draw (next) {
    state = next
    const want = new Map()
    for (let s = 0; s < 128; s++) if (!(s & 0x88) && next.board[s]) want.set(s, next.board[s])
    const spare = []
    for (const man of men) if (man.s >= 0 && want.get(man.s) === man.p) want.delete(man.s); else spare.push(man)
    for (const [s, p] of want) {
      const [x, z] = at(s), fits = spare.filter(m => m.p === p)
      const d = (m) => m.s < 0 ? 99 : Math.hypot(m.mesh.position.x - x, m.mesh.position.z - z)
      const man = fits.sort((a, b) => d(a) - d(b))[0]
      if (man) { spare.splice(spare.indexOf(man), 1); man.s = s; man.slot = -1 } else {
        const fresh = make(p)
        fresh.s = s
        set(fresh.mesh, [x, 0, z, 1])
      }
    }
    for (const man of spare) {
      if (man.s === -1) continue
      // A pawn that became something else leaves the board; it was not taken, but it goes the same way.
      const used = men.filter(m => m.s === -1 && m.p * man.p > 0).map(m => m.slot)
      man.s = -1
      for (man.slot = 0; used.includes(man.slot);) man.slot++
    }
    // What is off the board stands beside it, also in a game that was carried on.
    for (const side of [1, -1]) {
      const on = (p) => [...next.board].filter((v, i) => !(i & 0x88) && v === p * side).length
      const gained = [2, 3, 4, 5].reduce((n, p) => n + Math.max(0, on(p) - FULL[p]), 0)
      for (let p = 1; p < 6; p++) {
        let n = Math.max(0, FULL[p] - on(p) - (p === 1 ? gained : 0))
        for (const m of men.filter(m => m.s === -1 && m.p === p * side)) if (n) n--; else { scene.remove(m.mesh); moves.delete(m); men.splice(men.indexOf(m), 1) }
        while (n-- > 0) {
          const m = make(p * side), used = men.filter(o => o !== m && o.s === -1 && o.p * side > 0).map(o => o.slot)
          m.s = -1
          for (m.slot = 0; used.includes(m.slot);) m.slot++
          set(m.mesh, rest(m))
        }
      }
    }
    for (const man of men) send(man, first || man === dropped)
    dropped = null
    first = false

    marks.clear()
    for (const s of next.last) if (s >= 0) mark('last', s, 0.004)
    if (next.picked != null) mark('picked', next.picked, 0.005)
    if (next.check >= 0) mark('check', next.check, 0.006)
    for (const s of next.goes) if (next.board[s]) mark('take', s, 0.008); else { mark('edge', s, 0.008); mark('dot', s, 0.008) }
    if (next.focus != null) { mark('focus', next.focus, 0.01); mark('near', next.focus, 0.01) }
    wake()
  }

  // --- Where it is seen from ---

  const view = { w: 1, h: 1, yaw: 0, tilt: 0, zoom: 1, side: 0, goal: 0, r: null }
  const BASE = 0.87 // how far above the board the eye is, in radians
  function look () {
    const yaw = view.side + view.yaw, up = Math.min(1.5, Math.max(0.5, BASE + view.tilt + (room2() ? 0 : 0.16)))
    const dir = new Vector3(Math.sin(yaw) * Math.cos(up), Math.sin(up), Math.cos(yaw) * Math.cos(up))
    const r = view.r, wide = room2() ? 5.9 : half + 0.05
    const points = []
    for (const x of [-1, 1]) for (const z of [-1, 1]) points.push(new Vector3(x * half, -0.4, z * half), new Vector3(x * 3.9, 1.3, z * 3.9), new Vector3(x * wide, -0.4, z * 3.9))
    camera.aspect = innerWidth / innerHeight
    const bounds = (d) => {
      camera.clearViewOffset()
      camera.position.copy(dir).multiplyScalar(d)
      camera.lookAt(0, 0, 0)
      camera.updateProjectionMatrix(); camera.updateMatrixWorld()
      let a = 1e9, b = -1e9, c = 1e9, e = -1e9
      for (const p of points) { const v = p.clone().project(camera), x = (v.x + 1) / 2 * innerWidth, y = (1 - v.y) / 2 * innerHeight; a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); e = Math.max(e, y) }
      return [a, c, b, e]
    }
    let lo = 8, hi = 70
    for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2, [a, c, b, e] = bounds(mid); if (b - a > r.width || e - c > r.height) lo = mid; else hi = mid }
    const [a, c, b, e] = bounds(hi / view.zoom)
    camera.setViewOffset(innerWidth, innerHeight, (a + b) / 2 - (r.left + r.width / 2), (c + e) / 2 - (r.top + r.height / 2), innerWidth, innerHeight)
    camera.updateMatrixWorld()
    lamps.rotation.y = view.side
  }
  // Where each square is on the screen, in the frame: app.js lays its buttons there.
  function spots () {
    const r = view.r, out = new Map()
    for (let s = 0; s < 128; s++) {
      if (s & 0x88) continue
      const [x, z] = at(s), xs = [], ys = []
      for (const [i, j] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) { const v = new Vector3(x + i, 0, z + j).project(camera); xs.push((v.x + 1) / 2 * innerWidth); ys.push((1 - v.y) / 2 * innerHeight) }
      const l = Math.min(...xs), t = Math.min(...ys)
      out.set(s, [l - r.left, t - r.top, Math.max(...xs) - l, Math.max(...ys) - t])
    }
    return out
  }
  function size () {
    const b = frame.getBoundingClientRect()
    view.r = { left: b.left + scrollX, top: b.top + scrollY, width: b.width, height: b.height }
    view.w = b.width; view.h = b.height
    gl.setPixelRatio(Math.min(devicePixelRatio, sharp))
    gl.setSize(innerWidth, innerHeight)
    look()
    for (const man of men) if (man.s === -1) send(man, true)
    on.placed(spots())
    wake()
  }
  let sharp = 2
  const sizes = new ResizeObserver(size)
  sizes.observe(frame)
  listen(window, 'resize', size)

  // --- Drawing ---

  let frameId = 0, before = 0, slow = 0, running = false
  function wake () { frameId ||= requestAnimationFrame(paint) }
  function paint (now) {
    frameId = 0
    const gap = now - before, dt = running ? Math.min(gap, 400) : 16
    before = now
    // A weak graphics chip gets fewer pixels.
    if (running && gap > 45 && ++slow > 12 && sharp > 1) { sharp = sharp > 1.5 ? 1.5 : 1; slow = 0; size() }
    for (const [man, m] of moves) {
      m.t = Math.min(1, m.t + dt / m.ms)
      const k = m.t < 0.5 ? 4 * m.t ** 3 : 1 - Math.pow(-2 * m.t + 2, 3) / 2
      const p = m.from.map((v, i) => v + (m.goal[i] - v) * k)
      p[1] += Math.sin(Math.PI * k) * m.arc
      set(man.mesh, p)
      if (m.t === 1) moves.delete(man)
    }
    if (view.side !== view.goal) {
      const d = view.goal - view.side, step = Math.max(0.02, Math.abs(d) * 0.14) * dt / 16
      view.side = Math.abs(d) <= step || still.matches ? view.goal : view.side + Math.sign(d) * step
      look()
      if (view.side === view.goal) on.placed(spots())
    }
    gl.render(scene, camera)
    running = moves.size > 0 || view.side !== view.goal
    if (running) wake()
  }

  // --- Pointing ---

  const ray = new Raycaster(), ground = new Plane(new Vector3(0, 1, 0), 0)
  const aim = (e) => { const r = el.getBoundingClientRect(); ray.setFromCamera(new Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera) }
  function under (e, pieces = true) {
    aim(e)
    if (pieces) {
      const hit = ray.intersectObjects(men.filter(m => m.s >= 0).map(m => m.mesh), false)[0]
      if (hit) return hit.object.man.s
    }
    const p = ray.ray.intersectPlane(ground, new Vector3())
    const f = p && Math.floor(p.x + 4), r = p && Math.floor(4 - p.z)
    return p && f >= 0 && f < 8 && r >= 0 && r < 8 ? r * 16 + f : null
  }
  let drag = null, dropped = null, turning = null
  listen(el, 'pointerdown', e => {
    if (e.button || drag || turning) return
    const s = under(e)
    el.setPointerCapture(e.pointerId)
    const man = s != null && on.can(s) && men.find(m => m.s === s)
    if (man) drag = { man, s, x: e.clientX, y: e.clientY, on: false }
    else turning = { s, x: e.clientX, y: e.clientY, yaw: view.yaw, tilt: view.tilt, on: false }
  })
  listen(el, 'pointermove', e => {
    if (drag) {
      if (!drag.on) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return
        drag.on = true
        on.lift(drag.s)
      }
      aim(e)
      const p = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -0.35), new Vector3())
      if (p) { moves.delete(drag.man); set(drag.man.mesh, [Math.max(-5.5, Math.min(5.5, p.x)), 0.35, Math.max(-5.5, Math.min(5.5, p.z)), 1]); wake() }
      el.style.cursor = 'grabbing'
    } else if (turning) {
      const dx = e.clientX - turning.x, dy = e.clientY - turning.y
      if (!turning.on && Math.hypot(dx, dy) < 6) return
      turning.on = true
      view.yaw = Math.max(-0.75, Math.min(0.75, turning.yaw - dx * 0.005))
      view.tilt = Math.max(-0.42, Math.min(0.56, turning.tilt + dy * 0.004))
      look()
      el.style.cursor = 'grabbing'
      wake()
    } else if (e.pointerType === 'mouse') {
      const s = under(e)
      el.style.cursor = s != null && (on.can(s) || state.goes?.includes(s)) ? 'pointer' : 'default'
    }
  })
  const end = (e) => {
    const d = drag, t = turning
    drag = turning = null
    el.style.cursor = 'default'
    if (t?.on) return on.placed(spots())
    const tap = e.type === 'pointerup'
    if (t) { if (tap && t.s != null) on.tap(t.s); return }
    if (!d) return
    if (!d.on) { if (tap) on.tap(d.s); return }
    const s = tap ? under(e, false) : null
    dropped = s != null && s !== d.s ? d.man : null
    if (s == null || !on.drop(d.s, s)) { dropped = null; send(d.man) }
  }
  listen(el, 'pointerup', end)
  listen(el, 'pointercancel', end)
  listen(el, 'wheel', e => { e.preventDefault(); view.zoom = Math.max(0.7, Math.min(1.6, view.zoom * Math.exp(-e.deltaY * 0.001))); look(); on.placed(spots()); wake() }, { passive: false })
  listen(el, 'dblclick', e => { if (under(e) == null) { view.yaw = view.tilt = 0; view.zoom = 1; size() } })
  listen(el, 'webglcontextlost', e => { e.preventDefault(); on.fail() })

  document.body.prepend(el)
  dress()
  size()
  return {
    draw,
    turn (flipped, fast) { view.goal = flipped ? Math.PI : 0; if (fast) view.side = view.goal; if (view.side === view.goal) { look(); on.placed(spots()) } wake() },
    remove () {
      gone.abort(); sizes.disconnect(); cancelAnimationFrame(frameId)
      scene.traverse(o => { o.geometry?.dispose(); for (const k of ['map', 'bumpMap']) o.material?.[k]?.dispose(); o.material?.dispose?.() })
      gl.dispose(); gl.forceContextLoss(); el.remove()
    }
  }
}

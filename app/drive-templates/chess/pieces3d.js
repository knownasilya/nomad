// The chess pieces as 3D shapes, made from numbers: a square of the board is 1 wide. Most are turned on a
// lathe from a profile of [radius, height] points. The knight and the bishop's head are carved: a formula
// says how far any point is from the surface, and carve() finds the surface.
import { Vector2, Vector3, CatmullRomCurve3, LatheGeometry, BufferGeometry, Float32BufferAttribute, Shape, ExtrudeGeometry, SphereGeometry, mergeGeometries } from '/three.js'

const AROUND = 48

// Each part is one smooth stretch of the profile; where two parts meet there is a crisp edge.
function turn (parts) {
  return parts.map(pts => {
    const line = pts.length < 3
      ? pts.map(p => new Vector2(...p))
      : new CatmullRomCurve3(pts.map(([r, y]) => new Vector3(r, y, 0)), false, 'centripetal').getPoints(pts.length * 5).map(v => new Vector2(Math.max(0, v.x), v.y))
    return new LatheGeometry(line, AROUND)
  })
}
const foot = (s, top) => [
  [[0, 0], [0.36 * s, 0]],
  [[0.36 * s, 0], [0.375 * s, 0.025], [0.378 * s, 0.07], [0.365 * s, 0.105]],
  [[0.365 * s, 0.105], [0.325 * s, 0.115]],
  [[0.325 * s, 0.115], [0.338 * s, 0.145], [0.325 * s, 0.185], [0.285 * s, 0.205]],
  [[0.285 * s, 0.205], [top, 0.225]]
]
const ring = (r, y, out = 0.05, h = 0.05) => [[[r, y], [r + out, y + 0.008]], [[r + out, y + 0.008], [r + out + 0.014, y + h / 2], [r + out, y + h - 0.008]], [[r + out, y + h - 0.008], [r * 0.9, y + h]]]
const ball = (r, y) => new SphereGeometry(r, 28, 20).translate(0, y, 0)

// Every part must carry the same attributes to be joined.
function join (list) {
  return mergeGeometries(list.map(g => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k); return n }))
}

// The surface where `f` is 0, inside the box lo..hi, in cells of `step` (surface nets).
function carve (f, lo, hi, step) {
  const n = lo.map((v, i) => Math.ceil((hi[i] - v) / step) + 1)
  const [nx, ny, nz] = n
  const field = new Float32Array(nx * ny * nz)
  const at = (i, j, k) => i + nx * (j + ny * k)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const col = f(lo[0] + i * step, lo[1] + j * step)
    for (let k = 0; k < nz; k++) field[at(i, j, k)] = col(lo[2] + k * step)
  }
  const pos = [], nor = [], uv = [], id = new Int32Array(field.length).fill(-1), faces = []
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const c = []
    let inside = 0
    for (let b = 0; b < 8; b++) { const v = field[at(i + (b & 1), j + (b >> 1 & 1), k + (b >> 2))]; c.push(v); if (v < 0) inside++ }
    if (!inside || inside === 8) continue
    let x = 0, y = 0, z = 0, m = 0
    for (let b = 0; b < 8; b++) for (const e of [1, 2, 4]) {
      if (b & e || (c[b] < 0) === (c[b | e] < 0)) continue
      const t = c[b] / (c[b] - c[b | e])
      x += (b & 1) + (e === 1 ? t : 0); y += (b >> 1 & 1) + (e === 2 ? t : 0); z += (b >> 2) + (e === 4 ? t : 0); m++
    }
    x = lo[0] + (i + x / m) * step; y = lo[1] + (j + y / m) * step; z = lo[2] + (k + z / m) * step
    id[at(i, j, k)] = pos.length / 3
    pos.push(x, y, z)
    const h = step * 0.6, mid = f(x, y)
    const g = [f(x + h, y)(z) - f(x - h, y)(z), f(x, y + h)(z) - f(x, y - h)(z), mid(z + h) - mid(z - h)]
    const l = Math.hypot(...g) || 1
    nor.push(g[0] / l, g[1] / l, g[2] / l)
    uv.push(x + z * 0.5, y)
  }
  const quad = (a, b, c, d, flip) => flip ? faces.push(a, c, b, a, d, c) : faces.push(a, b, c, a, c, d)
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = field[at(i, j, k)] < 0
    if (s !== field[at(i + 1, j, k)] < 0) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j, k)], id[at(i, j - 1, k)], !s)
    if (s !== field[at(i, j + 1, k)] < 0) quad(id[at(i - 1, j, k - 1)], id[at(i - 1, j, k)], id[at(i, j, k)], id[at(i, j, k - 1)], !s)
    if (s !== field[at(i, j, k + 1)] < 0) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i, j, k)], id[at(i - 1, j, k)], !s)
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3))
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  g.setIndex(faces)
  return g
}
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const ease = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }

function knightHead () {
  // The outline from the side, nose to the right. The ear is left sharp, the rest is smoothed.
  const back = [[0.25, 0.1], [-0.25, 0.1], [-0.262, 0.2], [-0.285, 0.34], [-0.285, 0.5], [-0.25, 0.68], [-0.185, 0.85], [-0.1, 0.98], [-0.02, 1.06]]
  const front = [[0.085, 1.045], [0.13, 0.985], [0.19, 0.9], [0.27, 0.79], [0.345, 0.7], [0.375, 0.64], [0.36, 0.575], [0.315, 0.545], [0.255, 0.56], [0.2, 0.6], [0.14, 0.625], [0.085, 0.595], [0.09, 0.5], [0.14, 0.4], [0.2, 0.31], [0.245, 0.2], [0.25, 0.1]]
  const smooth = (pts, n) => new CatmullRomCurve3(pts.map(([x, y]) => new Vector3(x, y, 0)), false, 'centripetal').getPoints(n).map(v => [v.x, v.y])
  const edge = [...smooth(back.slice(1), 26), [0.03, 1.19], ...smooth(front, 44)]
  const outline = (x, y) => {
    let d = 1e9, inside = false
    for (let i = 0, j = edge.length - 1; i < edge.length; j = i++) {
      const [ax, ay] = edge[i], [bx, by] = edge[j]
      const ex = bx - ax, ey = by - ay, t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1))
      d = Math.min(d, Math.hypot(x - ax - ex * t, y - ay - ey * t))
      if ((ay > y) !== (by > y) && x < ex * (y - ay) / ey + ax) inside = !inside
    }
    return inside ? -d : d
  }
  const spine = (x, y) => { let d = 1e9; for (let i = 0; i < 27; i++) d = Math.min(d, Math.hypot(x - edge[i][0], y - edge[i][1])); return d }
  const seg = (x, y, ax, ay, bx, by) => { const ex = bx - ax, ey = by - ay, t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)); return Math.hypot(x - ax - ex * t, y - ay - ey * t) }
  return carve((x, y) => {
    const flat = outline(x, y)
    // How thick it is: wide at the foot and the cheek, narrow at the nose and the ears.
    let half = 0.215 - 0.1 * ease(0.25, 0.85, y) - 0.05 * ease(0.16, 0.36, x) * ease(0.5, 0.6, y) - 0.035 * ease(1.0, 1.15, y)
    half += 0.03 * (1 - ease(0.05, 0.13, Math.hypot(x - 0.1, y - 0.73)))
    const mane = spine(x, y), hair = (1 - ease(0.085, 0.105, mane)) * ease(0.28, 0.4, y) * (1 - ease(1.0, 1.08, y))
    half += hair * (0.014 + 0.011 * Math.sin((y * 1.0 - x * 1.5) * 62))
    half -= 0.022 * (1 - ease(0.008, 0.024, seg(x, y, 0.4, 0.618, 0.25, 0.645))) // the mouth
    half -= 0.03 * (1 - ease(0.008, 0.026, Math.hypot(x - 0.325, y - 0.685))) // the nostril
    half -= 0.02 * (1 - ease(0.012, 0.03, Math.abs(Math.hypot(x - 0.135, y - 0.885) - 0.034))) // around the eye
    half += 0.012 * (1 - ease(0.012, 0.028, Math.hypot(x - 0.135, y - 0.885)))
    half -= 0.014 * (1 - ease(0.006, 0.03, seg(x, y, 0.2, 0.84, 0.28, 0.74))) // the cheekbone
    const round = 0.07
    return (z) => {
      const a = flat + round, b = Math.abs(z) - half + round
      const body = Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - round
      const ears = Math.max(Math.abs(z) - 0.022, 1.07 - y) // the gap between the ears
      return Math.max(body, -ears)
    }
  }, [-0.36, 0.14, -0.27], [0.44, 1.24, 0.27], 0.0135)
}
function mitre () {
  const s = 0.72, c = 0.694 // the slant of the cut
  return carve((x, y) => z => {
    const r = Math.hypot(x, z)
    const t = clamp((y - 0.93) / 0.34)
    const wide = 0.157 * Math.sqrt(Math.max(0, 1 - Math.pow((y - 1.0) / (y > 1 ? 0.285 : 0.14), 2))) * (1 - 0.16 * t)
    const body = (r - wide) * 0.72
    const cut = Math.max(Math.abs((x - 0.05) * s + (y - 1.1) * -c) - 0.014, -(x - 0.035))
    return Math.max(body, -cut)
  }, [-0.22, 0.84, -0.22], [0.22, 1.31, 0.22], 0.0125)
}

export function makePieces () {
  const pawn = join([...turn([...foot(0.84, 0.2),
    [[0.2, 0.225], [0.145, 0.3], [0.112, 0.42], [0.1, 0.54]], ...ring(0.1, 0.54, 0.06, 0.045)]), ball(0.158, 0.715)])

  const rook = (() => {
    const g = turn([...foot(0.94, 0.25),
      [[0.25, 0.225], [0.205, 0.32], [0.185, 0.46], [0.18, 0.62], [0.195, 0.72]], ...ring(0.195, 0.72, 0.035, 0.04),
      [[0.2, 0.76], [0.215, 0.785], [0.248, 0.81]], [[0.248, 0.81], [0.252, 0.91]], [[0.252, 0.91], [0.17, 0.91]], [[0.17, 0.91], [0.165, 0.86]], [[0.165, 0.86], [0, 0.85]]])
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3, w = 0.39, s = new Shape()
      s.absarc(0, 0, 0.246, a - w, a + w, false)
      s.absarc(0, 0, 0.176, a + w, a - w, true)
      g.push(new ExtrudeGeometry(s, { depth: 0.085, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2, curveSegments: 10 }).rotateX(-Math.PI / 2).translate(0, 0.9, 0))
    }
    return join(g)
  })()

  const knight = join([...turn([...foot(0.95, 0.27), [[0.27, 0.225], [0, 0.235]]]), knightHead()])

  const bishop = join([...turn([...foot(0.92, 0.21),
    [[0.21, 0.225], [0.15, 0.32], [0.115, 0.48], [0.1, 0.68], [0.098, 0.76]], ...ring(0.098, 0.75, 0.075, 0.045), ...ring(0.09, 0.8, 0.035, 0.04),
    [[0.085, 0.84], [0.1, 0.875]]]), mitre(), ball(0.045, 1.305)])

  const queen = (() => {
    const g = turn([...foot(1, 0.235),
      [[0.235, 0.225], [0.17, 0.34], [0.125, 0.54], [0.108, 0.78], [0.112, 0.92]], ...ring(0.11, 0.9, 0.085, 0.045), ...ring(0.105, 0.95, 0.04, 0.04), [[0.1, 0.99], [0.118, 1.01]]])
    const crown = turn([[[0.118, 1.01], [0.135, 1.09], [0.172, 1.19], [0.225, 1.275]], [[0.225, 1.275], [0.195, 1.275]], [[0.195, 1.275], [0.15, 1.235], [0.1, 1.245], [0.05, 1.285], [0, 1.295]]])
    for (const c of crown) {
      const p = c.attributes.position
      for (let i = 0; i < p.count; i++) {
        const r = Math.hypot(p.getX(i), p.getZ(i)), y = p.getY(i)
        const k = ease(1.17, 1.275, y) * ease(0.15, 0.2, r)
        p.setY(i, y - 0.055 * k * Math.pow(Math.abs(Math.sin(Math.atan2(p.getZ(i), p.getX(i)) * 4)), 3))
      }
      c.computeVertexNormals()
    }
    return join([...g, ...crown, ball(0.06, 1.335)])
  })()

  const king = (() => {
    const g = turn([...foot(1.02, 0.245),
      [[0.245, 0.225], [0.185, 0.34], [0.14, 0.56], [0.125, 0.82], [0.128, 0.97]], ...ring(0.125, 0.95, 0.09, 0.05), ...ring(0.12, 1.005, 0.045, 0.045), [[0.115, 1.05], [0.13, 1.07]],
      [[0.13, 1.07], [0.145, 1.15], [0.18, 1.26], [0.205, 1.33]], [[0.205, 1.33], [0.19, 1.352]], [[0.19, 1.352], [0.14, 1.385], [0.06, 1.41], [0, 1.415]]])
    const s = new Shape(), a = 0.026, b = 0.07
    s.setFromPoints([[-a, 0], [a, 0], [a + 0.006, 0.07], [b, 0.062], [b, 0.118], [a + 0.006, 0.11], [a + 0.012, 0.185], [-a - 0.012, 0.185], [-a - 0.006, 0.11], [-b, 0.118], [-b, 0.062], [-a - 0.006, 0.07]].map(p => new Vector2(...p)))
    g.push(new ExtrudeGeometry(s, { depth: 0.036, bevelSize: 0.01, bevelThickness: 0.012, bevelSegments: 3 }).translate(0, 1.4, -0.018))
    return join(g)
  })()
  return [null, pawn, knight, bishop, rook, queen, king]
}

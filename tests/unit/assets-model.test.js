// The 3D model viewer's loading rules (app/userland/assets/js/model/view.ts): which files it opens,
// what it says about a model, and what it says when it can't show one. Drawing needs WebGL, which
// these tests don't have; the parsers run in Node.
import { describe, it, expect } from 'vitest'
import * as as from '../../shared/assets.mjs'
import { FORMATS, loadModel, describeModel, ModelError } from '../../app/userland/assets/js/model/view.ts'

const bytes = (s) => new TextEncoder().encode(s)

// three's FileLoader reports progress on a data: URL with ProgressEvent, which Node doesn't have.
globalThis.ProgressEvent ??= class ProgressEvent extends Event {
  constructor(type, init = {}) {
    super(type)
    Object.assign(this, { lengthComputable: false, loaded: 0, total: 0, ...init })
  }
}

const STL = `solid wedge
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 10 0 0
vertex 0 10 0
endloop
endfacet
facet normal 0 0 -1
outer loop
vertex 0 0 5
vertex 0 10 5
vertex 10 0 5
endloop
endfacet
endsolid wedge
`

const OBJ = `o box
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
f 1 2 3
f 1 3 4
`

describe('3D models in Assets', () => {
  it('opens every format the rules call a model', () => {
    expect([...as.MODEL_EXT].sort()).toEqual([...FORMATS].sort())
    for (const ext of FORMATS) expect(as.kindOf(as.mimeOf('x.' + ext), 'x.' + ext), ext).toBe('model')
  })

  it('reads an STL, standing a Z-up model up', async () => {
    const m = await loadModel(bytes(STL), 'wedge.stl')
    expect(m.info).toMatchObject({ triangles: 2, parts: 1, animations: 0, missing: [] })
    // Wrapped in a group, turned from Z-up to Y-up.
    expect(m.object.children[0].rotation.x).toBeCloseTo(-Math.PI / 2)
  })

  it('reads an OBJ, in gray when its colors would be in an .mtl', async () => {
    const m = await loadModel(bytes(`mtllib box.mtl\nusemtl red\n${OBJ}`), 'box.obj')
    expect(m.info.triangles).toBe(2)
    let mesh = null
    m.object.traverse((o) => { if (o.isMesh) mesh = o })
    expect(mesh.material.type).toBe('MeshStandardMaterial')
  })

  it('reads a glTF with its buffer inside', async () => {
    const buf = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const uri = 'data:application/octet-stream;base64,' + Buffer.from(buf.buffer).toString('base64')
    const gltf = { asset: { version: '2.0' }, buffers: [{ uri, byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', max: [1, 1, 0], min: [0, 0, 0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0 }
    const m = await loadModel(bytes(JSON.stringify(gltf)), 'tri.gltf')
    expect(m.info).toMatchObject({ triangles: 1, parts: 1 })
  })

  it('never fetches a file kept beside the model, and says which one it needs', async () => {
    const gltf = { asset: { version: '2.0' }, buffers: [{ uri: 'scene.bin', byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', max: [1, 1, 0], min: [0, 0, 0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0 }
    const err = await loadModel(bytes(JSON.stringify(gltf)), 'scene.gltf').catch((e) => e)
    expect(err).toBeInstanceOf(ModelError)
    expect(err.name).toBe('ModelError')
    expect(err.message).toContain('scene.bin')
  })

  it('says so for a file it can’t read or that draws nothing', async () => {
    await expect(loadModel(bytes('hello'), 'notes.txt')).rejects.toThrow(/doesn’t open \.txt/)
    await expect(loadModel(bytes('o empty\n'), 'empty.obj')).rejects.toThrow(/nothing to draw/)
  })

  it('describes a model in a line', () => {
    expect(describeModel({ triangles: 12480, points: 0, parts: 3, animations: 1, missing: [] })).toBe('12,480 triangles · 3 parts · 1 animation')
    expect(describeModel({ triangles: 1, points: 0, parts: 1, animations: 0, missing: ['a.png', 'b.png'] })).toBe('1 triangle · a.png, b.png not found beside it')
    expect(describeModel({ triangles: 0, points: 5000, parts: 1, animations: 0, missing: [] })).toBe('5,000 points')
  })
})

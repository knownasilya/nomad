// Every nomad.* a page can call is in the editor's types (app/userland/editor/js/types/nomad-dts.js),
// and every method the types promise is really there. The page surface is built the way the webview
// preload builds it (app/bg/web-apis/fg/*.ts) over a stand-in RPC, so a method added to a manifest
// or to the fg wrappers fails here until the types (and the AI's guide, below) have it.
// The AI's guide (API_REFERENCE in app/bg/ai/api-reference.mjs) must name every one too, so the
// built-in assistant and the code editor never fall behind the API (CLAUDE.md, "Keeping the
// built-in AI prompt in sync with docs").
import { describe, it, expect, beforeAll } from 'vitest';
import ts from 'typescript';
import { NOMAD_DTS } from '../../app/userland/editor/js/types/nomad-dts.js';
import { API_REFERENCE } from '../../app/bg/ai/api-reference.mjs';

// a stand-in for pauls-electron-rpc: every manifest method exists; streams are inert
const fakeStream = () => ({ on() {}, write() {}, close() {}, destroy() {} });
const rpc = {
  importAPI(_name, manifest) {
    const api = {};
    for (const [k, kind] of Object.entries(manifest)) {
      api[k] = kind === 'readable' || kind === 'duplex' ? fakeStream : () => Promise.resolve(null);
    }
    return api;
  },
};

// the members an object answers to, own and inherited (EventTarget's methods live on a prototype)
function membersOf(obj) {
  const out = new Set();
  for (let o = obj; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) if (k !== 'constructor') out.add(k);
  }
  return out;
}

// interface name -> member names, following `extends` inside the Nomad namespace (EventTarget
// stands for the DOM's)
function dtsInterfaces() {
  const sf = ts.createSourceFile('nomad.d.ts', NOMAD_DTS, ts.ScriptTarget.Latest, true);
  const decls = {};
  const visit = (n, ns) => {
    if (ts.isModuleDeclaration(n)) return n.body && ts.forEachChild(n.body, (c) => visit(c, n.name.text));
    if (ts.isInterfaceDeclaration(n) && ns === 'Nomad') decls[n.name.text] = n;
    ts.forEachChild(n, (c) => visit(c, ns));
  };
  visit(sf, '');
  const members = (name, opts = {}) => {
    if (name === 'EventTarget') return new Set(['addEventListener', 'removeEventListener', 'dispatchEvent']);
    const d = decls[name];
    if (!d) throw new Error(`no interface Nomad.${name} in nomad-dts.js`);
    const out = new Set(d.members.filter((m) => m.name && !(opts.required && m.questionToken)).map((m) => m.name.getText()));
    for (const h of d.heritageClauses || []) for (const t of h.types) for (const m of members(t.expression.getText(), opts)) out.add(m);
    return out;
  };
  return members;
}

let surface;
let members;
beforeAll(async () => {
  globalThis.location = { protocol: 'hyper:', href: 'hyper://abc/', hostname: 'abc' };
  globalThis.window = { location: globalThis.location };
  const fs = await import('../../app/bg/web-apis/fg/fs.ts');
  const external = await import('../../app/bg/web-apis/fg/external.ts');
  const experimental = await import('../../app/bg/web-apis/fg/experimental.ts');
  const nomad = { fs: fs.setup(rpc), ...external.setup(rpc), parseUrl() {}, page: null };
  surface = {
    Root: new Set(Object.keys(nomad).concat('browser')), // browser: nomad:// pages only (internal APIs)
    Fs: membersOf(nomad.fs),
    FsDrive: membersOf(nomad.fs.drive('hyper://abc/')),
    Ai: membersOf(nomad.ai),
    Shell: membersOf(nomad.shell),
    Panes: membersOf(nomad.panes),
    Peersockets: membersOf(nomad.peersockets),
    Input: membersOf(nomad.input),
    Objects: membersOf(nomad.objects),
    NomadObject: membersOf(nomad.objects.get('counter')),
    Contacts: membersOf(nomad.contacts),
    SessionApi: membersOf(nomad.session),
    Markdown: membersOf(nomad.markdown),
    Schemas: membersOf(nomad.schemas),
    Capabilities: membersOf(nomad.capabilities),
    Terminal: membersOf(nomad.terminal),
    Experimental: membersOf(experimental.setup(rpc)), // the \`experimental\` global
  };
  members = dtsInterfaces();
});

// EventTarget plumbing every event object has; the types declare the listener methods where a
// page uses them
const PLUMBING = new Set(['dispatchEvent']);

describe('the editor’s nomad.* types match what a page gets', () => {
  it('declares every method a page can call', () => {
    const missing = [];
    for (const [iface, real] of Object.entries(surface)) {
      const declared = members(iface);
      for (const m of real) if (!declared.has(m) && !PLUMBING.has(m) && !m.startsWith('_')) missing.push(`Nomad.${iface}.${m}`);
    }
    expect(missing).toEqual([]);
  });
  // a member marked optional (\`?\`) may be missing: shell's import and export dialogs are there on
  // nomad:// pages only
  it('declares nothing a page doesn’t get', () => {
    const extra = [];
    for (const [iface, real] of Object.entries(surface)) {
      for (const m of members(iface, { required: true })) if (!real.has(m)) extra.push(`Nomad.${iface}.${m}`);
    }
    expect(extra).toEqual([]);
  });
});

describe('the AI’s guide names every nomad.* method', () => {
  const NS = { Fs: 'fs', FsDrive: 'fs', Ai: 'ai', Shell: 'shell', Panes: 'panes', Peersockets: 'peersockets', Objects: 'objects', Contacts: 'contacts', SessionApi: 'session', Markdown: 'markdown', Schemas: 'schemas', Capabilities: 'capabilities', Terminal: 'terminal', Experimental: null };
  it('has each of them', () => {
    const missing = [];
    for (const [iface, ns] of Object.entries(NS)) {
      for (const m of surface[iface]) {
        if (iface === 'FsDrive' && surface.Fs.has(m)) continue; // the url-first one already counts
        if (m === 'url') continue; // the scoped handle's address, a property
        if (PLUMBING.has(m) || m.startsWith('_') || m === 'addEventListener' || m === 'removeEventListener') continue;
        const full = ns ? `nomad\\.${ns}\\.${m}` : `experimental\\.${m}`;
        if (!new RegExp(`${full}\\b`).test(API_REFERENCE) && !new RegExp(`\\.${m}\\(`).test(API_REFERENCE)) missing.push(ns ? `nomad.${ns}.${m}` : `experimental.${m}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

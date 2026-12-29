/*
WebMCP (webview preload, isolated world).

Injects the @mcp-b/webmcp-polyfill (the W3C @w3c/webmcp-polyfill plus declarative form tools)
into the page's MAIN world so page scripts get a real `document.modelContext.registerTool(...)`,
then bridges the tools the page registers to the AI agent loop in bg/ai.ts. The May 27, 2026
WebMCP draft moved `modelContext` from Navigator to Document; pages written before that still
reach the same object through `navigator.modelContext` (NAVIGATOR_FALLBACK below).

  main world (polyfill + shim)  ──register({listTools,executeTool})──►  this module (isolated)
                                                                          │ publishTools()  ─► bg
                                       ◄── openInvokeStream() frames ─────┤
                                          resolveInvocation()  ───────────┘ ─► bg

Same technique as ./prompt.js: expose a small object to the main world via contextBridge, then
`webFrame.executeJavaScript` a bootstrap that wires the page-facing surface to it. v1 is
main-frame + secure-context only.

Set `localStorage['nomad-webmcp-debug'] = '1'` (in the page) for verbose console tracing.
*/

import * as rpc from 'pauls-electron-rpc';
import { contextBridge, webFrame } from 'electron';
import errors from 'beaker-error-constants';
import modelContextManifest from '../../bg/web-apis/manifests/external/model-context';
// The polyfill's standalone IIFE, inlined as text — it must run in the main world, which we
// can only reach through webFrame.executeJavaScript(<source string>).
import polyfillIifeSource from '@mcp-b/webmcp-polyfill/iife?raw';
import { makeFormWatchObserver } from './webmcp-form-watch';

const RPC_OPTS = { timeout: false, errors };
const PUBLISH_DEBOUNCE_MS = 50;

function debugOn() {
  try {
    return (
      window.localStorage &&
      window.localStorage.getItem('nomad-webmcp-debug') === '1'
    );
  } catch {
    return false;
  }
}
function log(...a) {
  if (debugOn()) console.info('[webmcp]', ...a);
}
function warn(...a) {
  console.warn('[webmcp]', ...a);
}

function isEligible() {
  const proto = window.location.protocol;
  const okScheme =
    proto === 'nomad:' ||
    proto === 'hyper:' ||
    proto === 'https:' ||
    (proto === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname));
  if (!okScheme) return false;
  if (!window.isSecureContext) return false;
  if (window.top !== window) return false; // main frame only (v1)
  return true;
}

export function setupModelContext() {
  if (!isEligible()) return;
  log('preload init', window.location.href);

  const mc = rpc.importAPI('model-context', modelContextManifest, RPC_OPTS);

  let host = null; // { listTools(), executeTool(name, argsJson) } — proxied from the main world
  let invokeStream = null;
  let publishTimer = null;

  function publishNow() {
    if (!host) return;
    Promise.resolve()
      .then(() => host.listTools())
      .then((list) => {
        const tools = Array.isArray(list) ? list : [];
        log(
          'publishing',
          tools.length,
          'tool(s):',
          tools.map((t) => t && t.name).join(', '),
        );
        return mc.publishTools(tools);
      })
      .catch((err) => warn('publish failed', err));
  }

  function schedulePublish() {
    clearTimeout(publishTimer);
    publishTimer = setTimeout(publishNow, PUBLISH_DEBOUNCE_MS);
  }

  async function onInvokeFrame(frame) {
    if (!Array.isArray(frame) || frame[0] !== 'invoke') return;
    const { callId, name, argsJson } = frame[1] || {};
    log('invoke', name, argsJson);
    try {
      if (!host) throw new Error('no page tool host');
      const result = await host.executeTool(name, argsJson);
      mc.resolveInvocation({ callId, ok: true, result: toPlain(result) }).catch(
        () => {},
      );
    } catch (err) {
      warn('invoke failed', name, err);
      mc.resolveInvocation({
        callId,
        ok: false,
        error: String((err && err.message) || err),
      }).catch(() => {});
    }
  }

  contextBridge.exposeInMainWorld('__nomadWebmcpBridge', {
    // Called once from the bootstrap after the polyfill installs.
    register(api) {
      host = api;
      if (!invokeStream) {
        invokeStream = mc.openInvokeStream();
        invokeStream.on('data', onInvokeFrame);
      }
      log('bridge registered');
      publishNow();
    },
    // Called by the bootstrap on every `toolchange`.
    notifyChange() {
      log('toolchange');
      schedulePublish();
    },
    // Called by the bootstrap with a one-time snapshot of what it found in the main world.
    report(status) {
      log('main-world status', status);
    },
  });

  // No manual teardown on unload: pauls-electron-rpc auto-closes every stream for a
  // webContents on did-navigate / destroyed. Closing it ourselves on `pagehide` races that
  // cleanup and throws inside the RPC layer (streamRequestClose on an already-deleted map).

  webFrame
    .executeJavaScript(
      polyfillSource() + '\n;' + NAVIGATOR_FALLBACK + MAIN_WORLD_BOOTSTRAP,
    )
    .catch((err) => warn('main-world injection failed', err));
}

// The polyfill, with its MutationObserver swapped for one that reads the page far less often
// (webmcp-form-watch.ts). Only the polyfill's own code sees it; the page keeps the real one.
function polyfillSource() {
  return `(function (MutationObserver) {${polyfillIifeSource}\n})((${makeFormWatchObserver.toString()})(window));`;
}

// The old draft put the context on `navigator.modelContext`; the current one has it only on
// `document.modelContext`, and the polyfill no longer installs the old getter. Keep pages written
// for the old draft working: `navigator.modelContext` is the same object, with no console
// warning (it logs once under `nomad-webmcp-debug`). Never shadows a native one.
const NAVIGATOR_FALLBACK = `
(function () {
  try {
    if (!document.modelContext || 'modelContext' in navigator) return;
    var noted = false;
    Object.defineProperty(Navigator.prototype, 'modelContext', {
      configurable: true,
      enumerable: true,
      get: function () {
        if (!noted) {
          noted = true;
          try {
            if (localStorage.getItem('nomad-webmcp-debug') === '1') {
              console.info('[webmcp] navigator.modelContext is the old name; use document.modelContext');
            }
          } catch (e) {}
        }
        return document.modelContext;
      }
    });
  } catch (e) {}
})();
`;

// Best-effort structured-clone guard before the result crosses RPC (contextBridge already
// cloned it once on the way in from the main world).
function toPlain(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

// Runs in the MAIN world, right after the polyfill IIFE. Wires `document.modelContext` to
// `window.__nomadWebmcpBridge`. `navigator.modelContextTesting` (Chromium's removed preview
// API, which the polyfill no longer installs) is used only when a native context lacks
// getTools/executeTool.
const MAIN_WORLD_BOOTSTRAP = `
(function () {
  try {
    var bridge = window.__nomadWebmcpBridge;
    if (!bridge) return;

    var core = document.modelContext || null;
    var testing = navigator.modelContextTesting || null;
    var coreGetTools = !!(core && typeof core.getTools === 'function');
    var coreExecuteTool = !!(core && typeof core.executeTool === 'function');

    var status = {
      polyfillGlobal: typeof window.ModelContext !== 'undefined',
      hasCore: !!core,
      coreGetTools: coreGetTools,
      coreExecuteTool: coreExecuteTool,
      navigatorFallback: !!core && navigator.modelContext === core,
      hasTesting: !!testing,
      secureContext: window.isSecureContext
    };
    try { bridge.report(status); } catch (e) {}

    var useCore = coreGetTools && coreExecuteTool;
    if (!useCore && !(testing && typeof testing.listTools === 'function')) {
      // still expose the inspector so a dev can see WHY it's inert
      try {
        window.__nomadWebmcp = { status: status, tools: function () { return Promise.resolve([]); } };
      } catch (e) {}
      return;
    }

    var notify = function () { try { bridge.notifyChange(); } catch (e) {} };
    if (core && typeof core.addEventListener === 'function') {
      core.addEventListener('toolchange', notify);
    }
    if (!useCore) {
      if (typeof testing.addEventListener === 'function') testing.addEventListener('toolchange', notify);
      else testing.ontoolchange = notify;
    }

    // executeTool() rejects with a bare DOMException ('OperationError') when a tool's callback
    // throws, which tells the model nothing. Keep the callback's own message per tool name so the
    // bridge can pass it on.
    var lastError = {};
    if (useCore) {
      try {
        var proto = Object.getPrototypeOf(core);
        var register = proto.registerTool;
        if (typeof register === 'function' && !register.__nomadWrapped) {
          var wrapped = function (tool) {
            var args = Array.prototype.slice.call(arguments);
            if (tool && typeof tool === 'object' && typeof tool.execute === 'function') {
              var run = tool.execute;
              var name = tool.name;
              args[0] = Object.assign({}, tool, {
                execute: function () {
                  try {
                    return Promise.resolve(run.apply(tool, arguments)).catch(function (err) {
                      lastError[name] = String((err && err.message) || err);
                      throw err;
                    });
                  } catch (err) {
                    lastError[name] = String((err && err.message) || err);
                    throw err;
                  }
                }
              });
            }
            return register.apply(this, args);
          };
          wrapped.__nomadWrapped = true;
          Object.defineProperty(proto, 'registerTool', {
            configurable: true, enumerable: true, writable: true, value: wrapped
          });
        }
      } catch (e) {}
    }

    // Normalise a tool's inputSchema to a clean, cloneable plain object (it may come as a JSON
    // string). Round-tripping through JSON also strips the page realm's prototype so
    // contextBridge can clone it.
    var cloneSchema = function (s) {
      if (typeof s === 'string') {
        try { s = JSON.parse(s); } catch (e) { return null; }
      }
      if (!s || typeof s !== 'object') return null;
      try { return JSON.parse(JSON.stringify(s)); } catch (e) { return null; }
    };

    // getTools() also returns same-origin tools from other frames that load the polyfill
    // themselves; the bridge is main frame only, so keep this window's own.
    var ownTools = function () {
      return Promise.resolve(core.getTools()).then(function (list) {
        return (list || []).filter(function (t) {
          return t && (t.source == null || t.source === window);
        });
      });
    };

    var host = {
      listTools: function () {
        var p = useCore ? ownTools() : Promise.resolve(testing.listTools());
        return p.then(function (list) {
          return (list || []).map(function (t) {
            return {
              name: t && t.name,
              description: (t && t.description) || '',
              inputSchema: cloneSchema(t && t.inputSchema)
            };
          });
        });
      },
      executeTool: function (name, argsJson) {
        if (!useCore) {
          if (typeof testing.executeTool !== 'function') {
            return Promise.reject(new Error('this page has no executable modelContext'));
          }
          return Promise.resolve(testing.executeTool(name, argsJson, {}));
        }
        var input = {};
        try { input = JSON.parse(argsJson || '{}') || {}; } catch (e) { input = {}; }
        return ownTools().then(function (list) {
          var tool = list.find(function (t) { return t.name === name; });
          if (!tool) throw new Error('unknown tool: ' + name);
          delete lastError[name];
          return core.executeTool(tool, input).catch(function (err) {
            var msg = lastError[name];
            delete lastError[name];
            throw new Error(msg || String((err && (err.message || err.name)) || err));
          });
        });
      }
    };

    bridge.register(host);
    notify();

    // Debug inspector — see nomad.dev/src/content/docs/docs/api/developers/webmcp.md
    try {
      window.__nomadWebmcp = {
        status: status,
        tools: function () { return host.listTools(); },
        call: function (name, args) {
          return host.executeTool(name, JSON.stringify(args || {}));
        }
      };
    } catch (e) {}
  } catch (e) {
    console.error('[webmcp] bootstrap failed', e);
  }
})();
undefined;
`;

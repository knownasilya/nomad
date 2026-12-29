import { app, BrowserWindow, powerSaveBlocker, powerMonitor, webContents as allWebContents } from 'electron';
import EventEmitter from 'events';
import emitStream from 'emit-stream';
import http from 'http';
import https from 'https';
import b4a from 'b4a';
import { URL } from 'url';
import * as logLib from '../../logger';
import * as settingsDb from '../../dbs/settings';
import * as sitedata from '../../dbs/sitedata';
import * as permissions from '../../ui/permissions';
import { parseDriveUrl } from '../../../lib/urls';
import * as tabManager from '../../ui/tabs/manager';
import * as wcTrust from '../../wc-trust';
import fsAPI, { writeStagesInDraft } from './fs';
import * as modelContext from './model-context';
import { pageToolResultToText } from './webmcp-schema';
import * as daemon from '../../hyper/daemon';
import * as aiBridge from '../../hyper/ai-bridge';
import * as names from '../../hyper/names';
import * as vaultApps from './vault-apps';
import * as hyperDrives from '../../hyper/drives';
import * as driveSearch from '../../hyper/drive-search';
import * as driveHistory from '../../hyper/drive-history';
import { isVaultTool, runVaultTool } from './ai-vault';
import { SUGGEST_TOOLS, runSuggestTool } from '../../ai/suggest-tools';
import * as aiMemory from '../../ai/memory';
import * as driveAi from '../../ai/drive-ai';
import * as aiSkills from '../../ai/skills';
import * as aiPackages from '../../ai/packages';
import * as pageAccess from '../../ui/page-access';
import * as jobsStore from '../../ai/jobs';
import { accessorOf } from '../../../lib/page-access';
import {
  createAwakeController,
  readLinuxAcState,
  setCurrent as setCurrentAwake,
  REASON_PROVIDER,
} from '../../ai/awake';
import {
  STANDING_PROMPT,
  PERSONAL_PROMPT,
  personaLine,
  DRAFT_PROMPT,
  PAGE_CONTROL_PROMPT,
  JOB_PROMPT,
} from '../../ai/api-reference.mjs';
import { genuiPrompt } from '../../../lib/genui/library.mjs';
import { askOncePerTurn, jobPermitFor } from '../../ai/vault-tools.mjs';
import { autoModeFor, autoPermit, cleanDoing, whileDoing, withDoing, type Activity } from '../../ai/auto-mode';
import { skippedJobCard } from '../../ai/job-card-skip';
import { toolSummary } from '../../ai/tool-summary.mjs';
import { readOnlyLine } from '../../../lib/command-prefix';
import { readOffset, partText } from '../../ai/text-part.mjs';
import { createScratch, readPageText, runScratchTool, scratchFor, SCRATCH_TOOLS } from '../../ai/scratch.mjs';
import * as secretStore from '../../ai/secret-store';
import * as sendGrants from '../../ai/send-grants';
import { describeInject, hostAllowed, packageMayUse, permissionFor, redact, redactResult, secretForModel } from '../../ai/secrets.mjs';
import { createEgressGuard, hostsIn, requestPreview, sendPermission, userText } from '../../ai/egress.mjs';
import { runHttpRequest, nodeTransport } from '../../ai/http-request.mjs';
import { ASSETS_PERM, assetRequest, nameForUrl, sizeCheck } from '../../ai/save-asset.mjs';
import { programError, buildPage as buildGenUiPage } from '../../ai/genui-page.js';
import * as assetsBg from './assets';
import { MAX_AI_BYTES as assetsMaxBytes } from '../../../../shared/assets.mjs';
import { isSpaceKey } from '../../../../shared/vault-apps.mjs';
import {
  jobWork,
  promptWithResult,
  writeCaps,
  writesInDraft,
  describePostTo,
} from '../../../../shared/jobs.mjs';
import { readJobSource } from './job-source';
import { completionStreamError } from '../../ai/stream-error.mjs';
import { normalizeChatMessages } from '../../ai/chat-messages.mjs';
import { hasImageParts, withoutImages } from '../../../lib/ai-images';
import {
  assertCallAllowed,
  buildCatalog,
  MODEL_TOOLS,
  needsListedDrives,
  search as searchCatalog,
  visibleCapabilities,
  withListedDrives,
} from '../../ai/search-execute.mjs';
import { searchListedDrives } from '../../ai/listed-drives.mjs';
import { executeInUtilityProcess } from '../../ai/execute-host.mjs';
import { importsOf } from '../../../../shared/ai-packages.mjs';
import {
  callAgentHost,
  focusedPane,
  isAgentHostApp,
  notifyAgentHostOfWrite,
  resolveActiveDrive,
} from '../../ai/active-tab.mjs';
import { closeTurn, openTurn } from '../../ai/localhost-mcp.mjs';
import { startLocalhostMcp } from '../../ai/localhost-mcp-host.mjs';
import * as aiMade from '../../ai/ai-made';
import { cleanOrigin } from '../../../../shared/ai-origin.mjs';
import { isSessionId } from '../../../../shared/ai-chats.mjs';
import { streamAgent } from '../../ai/agent-cli.mjs';
import { newToolCallId, trackToolCall } from '../../ai/tool-events.mjs';
import { createTextToolCallFilter, resolveTextToolCall } from '../../ai/text-tool-calls';
import { withAssetsHint } from '../../ai/asset-tools';
import {
  createLoopGuard,
  createModuleGuard,
  repeatNote,
  withNote,
  stoppedMessage,
  refusedMessage,
  MAX_ROUNDS,
  ROUNDS_NOTE,
} from '../../ai/loop-guard.mjs';
import {
  addSteerMessages,
  deliverSteer,
  runStep,
  SKIPPED_FOR_STEER,
  withSteer,
} from '../../ai/steering.mjs';
import { pickToolDrive, remoteStage, stageRules, tabSnapshot } from '../../ai/stages.mjs';
import { openTabGroup, openTabUrl } from '../../ai/open-tab.mjs';
import { CREATE_DRIVE_PERM, createdDrive, newDriveOptions } from '../../ai/create-drive.mjs';
import { DRIVE_TEMPLATES } from '../../../lib/drive-templates';
import { PERMS, getPermId } from '../../../lib/permissions';
import { keepSite, keepingPermit, siteLabel } from '../../ai/keep-grants.mjs';
import { isPageAction } from '../../ai/page-control.mjs';
import * as machines from '../../machines';
import { driveMount, plainText } from '../../machines/rules';
import { growRequest, shortOf } from '../../machines/resources';
import {
  LINUX_GROW_PERM,
  LINUX_RUN_PERM,
  growPromptOpts,
  growResultText,
  linuxGrowTurn,
  shortHint,
  createChatGrants,
  createOutputBuffer,
  linuxPromptOpts,
  linuxCommandPrefixes,
  linuxGrantOf,
  linuxGrantScope,
  linuxTurn,
  linuxPromptText,
  LINUX_OFF_PROMPT,
  linuxResultText,
  linuxRunArgs,
  pickLinuxMachine,
  type LinuxMachineInfo,
  mountUrl,
  runsWithoutAsking,
} from '../../ai/linux-run';
import {
  MAX_BASE64_READ,
  binaryFileText,
  driveWriteArgs,
  isText,
  priorContent,
  settleStagedRun,
} from '../../ai/drive-write';
import * as pageControl from '../../ui/page-control';
import { createJobPage } from '../../ai/job-page';
import * as jobChat from '../../ai/job-chat';
import * as homeLayout from '../../ui/home-layout';
import * as personas from '../../ui/personas';
import { senderSpaceId } from './machines';
import { HOME_LINK } from '../../../../shared/item-links.mjs';
import {
  getActiveRuntime,
  listRuntimeCatalog,
  modelsForRuntime,
  getRuntimeById,
  testCliRuntime,
} from '../../ai/active-runtime.mjs';

// The model is offered search and execute (MODEL_TOOLS). Drive, page, and guide
// capabilities stay behind search. Gates (write / vision / renderer) live in
// visibleCapabilities so the catalog and execute agree.

export default {
  async testConnection(baseUrl) {
    if (baseUrl === 'claude' || baseUrl === 'cursor') return testCliRuntime(baseUrl);
    const url = (baseUrl || 'http://localhost:11434/v1').replace(/\/$/, '') + '/models';
    const token = await settingsDb.get('ai_access_token');
    try {
      const data: any = await fetchJson(url, token);
      return { ok: true, models: data.data?.length ?? 0 };
    } catch (err) {
      let error = err.message || 'Could not connect';
      // 401/403 is ambiguous from the message alone — say plainly whether an access token was
      // actually sent, so "I set a token but still get 401" is diagnosable from this UI alone.
      if (/\b(401|403)\b/.test(error)) {
        error += token
          ? ' — an access token was sent but rejected; double-check it.'
          : ' — no access token is set for this runtime (on the AI page, nomad://ai/setup); this server may require one.';
      }
      return { ok: false, error };
    }
  },

  // Detected local apps (Claude, Cursor, a running Ollama or LM Studio) plus the named
  // OpenAI-compatible servers. `active` is the one chat will use.
  async listRuntimes() {
    return listRuntimeCatalog();
  },

  // Models for the active runtime, plus the configured default so a picker can label it.
  async listModels() {
    const { runtime, model } = await getActiveRuntime();
    const current = model || null;
    if (!runtime || runtime.available === false) return { models: [], current };
    try {
      const { models, labels } = await modelsOf(runtime);
      return labels ? { models, current, labels } : { models, current };
    } catch (err) {
      const fallback = runtime.kind === 'openai' ? 'Could not reach the AI server' : 'Could not list models';
      return { models: [], current, error: err.message || fallback };
    }
  },

  // Whether `model` is a reasoning and/or vision (image-input) model, so the chat UI can decide
  // whether to show a reasoning-effort control and whether to offer the screenshotCurrentPage
  // tool. Ollama's `/api/show` lists `capabilities` (includes "thinking"/"vision"); for any other
  // server (or on error) we can't tell — report reasoning:true (show the control anyway, harmless
  // if wrong) but vision:false (never silently send an image a model can't use).
  async modelInfo(model) {
    if (!model) return { reasoning: true, vision: false, probed: false };
    const { runtime } = await getActiveRuntime();
    return probeModel(runtime, model);
  },

  // What a turn can reach. `builtin` is the two tools the model is offered (search, execute).
  // `capabilities` is what search can find, with the same write/vision gates execute enforces.
  // Page tools are listed for the panel only — this never triggers the `webmcpTools` prompt.
  async listTools(opts: any = {}) {
    const allowWrite = opts.allowWrite !== false;
    const builtin = MODEL_TOOLS.map((t) => ({
      name: t.function.name,
      description: t.function.description || '',
    }));
    const capabilities = visibleCapabilities({ allowWrite, allowVision: opts.allowVision }).map(
      (c) => ({
        name: c.name,
        description: c.description,
      })
    );

    const wcId = this.sender?.id;
    const descriptors = wcId ? modelContext.getPageToolsForWc(wcId) : [];
    const origin = wcId ? modelContext.getPageToolsOrigin(wcId) : null;
    let granted = null;
    if (origin) {
      try {
        const v: any = await sitedata.getPermission(this.sender.getURL(), 'webmcpTools:' + origin);
        granted = v === 1 || v === 0 ? v : null;
      } catch {
        /* no row */
      }
    }
    const page = descriptors.map((t) => ({ name: t.name, description: t.description || '' }));
    return { builtin, capabilities, page, pageOrigin: origin, pageGranted: granted };
  },

  // opts (optional):
  //   driveUrl   — resolve tools + AI Config against this Drive instead of the sender's URL. The
  //                shell AI sidebar passes this for nomad://editor/nomad://explorer tabs (their
  //                own sender is the app, not the Drive) — see ai-shell.ts's resolveActiveDrive.
  //   allowWrite — when false, search hides writeDriveFile and execute refuses it.
  //   usePageTools   — let search list this page's WebMCP tools (document.modelContext).
  //                    Defaults to true when no driveUrl is set, false otherwise. Local path only.
  //   ownerId    — reserved for Personas. Accepted and not stored.
  //   pageToolsWcId  — override the webContents whose page tools are used (a trusted nomad://
  //                    caller aiming at a tab other than its own sender). Defaults to the sender.
  //   model      — override the resolved model for this turn (from the chat UI's picker).
  //   think      — when false, ask the runtime to skip reasoning; when true (default) the
  //                model's reasoning stream is forwarded as `reasoning` events.
  //   effort     — 'low' | 'medium' | 'high'; sent as reasoning_effort when think !== false.
  // A page's turn is the page stage, whatever opts it passes: never personal, so no names, no
  // other Drive, no Notes or Reader, and no tab but its own (ADR-0018, ADR-0019, ADR-0021). Only the
  // user's own AI is personal: the shell AI sidebar (ai-shell.ts), the phone's AI panel over the
  // Bridge, and the loopback MCP (callLocalTool).
  chat(messages, opts) {
    const sender = this.sender;
    return createChatStream((emitter, signal) =>
      routeChat(messages, sender, emitter, {
        ...opts,
        stage: 'page',
        currentTab: null,
        steering: null,
        signal,
      })
    );
  },
};

// Shared RPC-readable-stream wiring for a chat turn: an EventEmitter (chunk/tool/reasoning/error
// events), wrapped as a pauls-electron-rpc 'readable' stream, with local cancellation (closing the
// stream aborts the in-flight turn — the remote Bridge path forwards this as a CANCEL frame).
// `runTurn(emitter, signal)` does the actual work (routeChat, typically) — used by both this
// module's own chat() and the shell AI sidebar's (ai-shell.ts), which layers its own host-app
// hooks around the same emitter before calling routeChat.
// What Ollama's `/api/show` says about `model` on an OpenAI-compatible runtime (see modelInfo).
async function probeModel(runtime, model) {
  if (!model || !runtime || runtime.kind !== 'openai')
    return { reasoning: true, vision: false, probed: false };
  const token = runtime.accessToken;
  const root = runtime.baseUrl.replace(/\/v1\/?$/, '').replace(/\/$/, '');
  try {
    const data: any = await postJson(root + '/api/show', { model }, token);
    const caps = Array.isArray(data.capabilities) ? data.capabilities : [];
    return {
      reasoning: caps.includes('thinking'),
      vision: caps.includes('vision'),
      probed: true,
    };
  } catch {
    return { reasoning: true, vision: false, probed: false };
  }
}

// Whether the model answering the user's own AI can see the pictures they attach. Claude and
// Cursor read them (agent-cli.mjs). Otherwise: the turn said so (the sidebar's Vision switch), the
// user switched Vision on for the model in the AI Sidebar (the phone's turns ask this computer's
// model), or Ollama says it has vision. `isDefault`: the turn uses the default model, whose switch
// the sidebar keeps under ''.
export async function modelSeesImages(runtime, model, { allowVision = false, isDefault = false } = {}) {
  if (!runtime) return false;
  if (runtime.kind === 'claude' || runtime.kind === 'cursor') return true;
  if (allowVision === true) return true;
  const prefs: any = await settingsDb.get('ai_sidebar_prefs').catch(() => null);
  const vision = prefs?.vision || {};
  if (vision[model] === true || (isDefault && vision[''] === true)) return true;
  return (await probeModel(runtime, model)).vision === true;
}

export function createChatStream(runTurn) {
  const emitter = new EventEmitter();
  emitter.on('error', () => {}); // prevent unhandled-error throw
  const stream = emitStream(emitter);
  const controller = new AbortController();
  stream.on('close', () => controller.abort());

  Promise.resolve()
    .then(() => runTurn(emitter, controller.signal))
    .then(() => {
      stream.end();
    })
    .catch((err) => {
      console.error('[ai] chat error:', err);
      emitter.emit('error', { message: err.message });
      stream.end();
    });

  return stream;
}

// Route one turn: local-first, remote-fallback (ADR-0013 §4). If THIS Device can reach its own
// AI Runtime, run the loop locally. Otherwise forward to an online AI Provider over the Bridge —
// a Client (mobile) always lands here; a desktop whose Runtime is down transparently borrows
// another's. If neither is available, the Bridge throws NoAiProviderError, which surfaces as a
// distinct "No AI Device is online" error rather than a hang.
async function routeChat(messages, sender, emitter, opts) {
  if (await aiBridge.localRuntimeReachable()) {
    // WebMCP page tools need a reachable renderer, so they resolve only on the local path.
    const usePageTools = opts.usePageTools ?? !opts.driveUrl;
    // Only a trusted nomad:// UI may aim page tools at another tab's webContents (a future
    // browser-chrome panel). An ordinary page is pinned to its own sender so it can't reach
    // across origins into another tab's registered tools.
    const requestedWcId =
      opts.pageToolsWcId && wcTrust.isWcTrusted(sender) ? opts.pageToolsWcId : null;
    const pageToolsWcId = usePageTools ? requestedWcId || sender.id || null : null;
    return runChat(messages, sender, emitter, { ...opts, usePageTools, pageToolsWcId });
  }
  const rules = stageRules(opts.stage);
  const tab = rules.tab && opts.currentTab ? await opts.currentTab() : null;
  await aiBridge.requestRemoteChat({
    messages,
    opts: {
      driveUrl: opts.driveUrl,
      allowWrite: opts.allowWrite,
      // The other Device's runtime answers; this window draws the UI, so the prompt for it goes too.
      context: opts.genUi
        ? [genuiPrompt(), opts.context].filter(Boolean).join('\n\n---\n\n')
        : opts.context,
      model: opts.model,
      think: opts.think,
      effort: opts.effort,
      tools: opts.tools,
      maxTokens: opts.maxTokens,
      personal: rules.personal,
      // The Reader's Space is this tab's: the Provider has no tab to ask.
      space: rules.personal ? await vaultApps.spaceKey({ sender }).catch(() => null) : null,
      // The tab the user is on, for the Provider's currentTab (ADR-0021).
      tab: tab ? tabSnapshot(tab) : null,
      // An earlier turn of this chat read the user's private data (ADR-0037).
      privateData: opts.privateData === true,
      // Auto mode (ADR-0055): only for the user's own assistant. The Provider checks the stage too.
      auto: autoModeFor(opts),
    },
    signal: opts.signal,
    onChunk: (text) => emitter.emit('chunk', { text }),
    onTool: (event) => emitter.emit('tool', event),
    onReasoning: (text) => emitter.emit('reasoning', { text }),
    // The human is on THIS (Client) Device, so the relayed modifyDrive prompt is shown here.
    onPrompt: (permission, request, doing) =>
      permissions.requestPermission(permission, sender, {
        ...(request ? { request } : {}),
        ...(doing ? { doing } : {}),
      }),
    // The user steers the turn from this window; the Provider's loop reads it (steering.mjs).
    steering: opts.steering || null,
    onSteered: (event) => emitter.emit('steer', event),
  });
  emitter.emit('done', {});
}

// The models a runtime offers: a CLI's own list, or an OpenAI-compatible server's /models.
async function modelsOf(runtime): Promise<{ models: string[]; labels?: Record<string, string> }> {
  if (runtime.kind !== 'openai') {
    const { models, labels } = await modelsForRuntime(runtime);
    return { models, labels };
  }
  const data: any = await fetchJson(runtime.baseUrl.replace(/\/$/, '') + '/models', runtime.accessToken);
  const models = (data.data || [])
    .map((m) => m.id)
    .filter((id) => typeof id === 'string')
    .sort();
  return { models };
}

// Every runtime this computer can answer with, and its models, for the phone's AI panel to pick
// from (the Bridge's RUNTIMES frame, #312). A runtime that doesn't answer in a few seconds is left
// with no models; the phone shows it as not reachable.
export async function runtimeChoices() {
  const catalog = await listRuntimeCatalog();
  const { detected, servers } = await getActiveRuntime();
  const byId = new Map([...detected, ...servers].map((r: any) => [r.id, r]));
  const within = (p, ms) =>
    Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);
  const runtimes = await Promise.all(
    catalog.runtimes.map(async (r) => {
      const runtime: any = byId.get(r.id);
      let models: string[] = [];
      let labels: Record<string, string> = {};
      if (runtime && r.available) {
        try {
          const got: any = await within(modelsOf(runtime), 5000);
          models = got.models.slice(0, 100);
          labels = got.labels || {};
        } catch {}
      }
      return { id: r.id, name: r.name, kind: r.kind, available: r.available && models.length > 0, models, labels, model: r.model || '' };
    })
  );
  return { active: catalog.active, model: catalog.model || '', runtimes };
}
aiBridge.setRuntimeChoices(runtimeChoices);

// Serve side of the Bridge: run a full turn on behalf of a remote Client. Registered once, at
// module load. The loop + tools are the SAME runChat used locally; only the plumbing differs —
// a synthetic sender carries the Client's driveUrl, events are forwarded as frames, and the
// modifyDrive prompt is relayed to the Client via requestPermission (ADR-0013 §1, §6).
aiBridge.setServeChat(
  async ({
    messages,
    opts,
    signal,
    requestPermission,
    sendChunk,
    sendTool,
    sendReasoning,
    steering,
    sendSteered,
  }) => {
    const driveUrl = opts?.driveUrl;
    // The phone's AI panel is the phone stage; anything else from a remote Device is a page
    // (ADR-0021). Only the phone stage gets the phone's tab.
    const stage = remoteStage(opts?.personal);
    const tab = stageRules(stage).tab ? tabSnapshot(opts?.tab) : null;
    const sender = makeRemoteSender(driveUrl || tab?.url);
    // The site a yes the phone keeps is for, as desktop keeps one for its tab's site.
    const keptFor = keepSite(sender.getURL());

    // Draft actions delegated from the Client (the phone often can't write a Provider-owned Drive, so
    // publish runs HERE where the Drive is writable — ADR-0010/0012). These reuse the request path with
    // no chat: run the fs op and finish (the Bridge sends DONE/ERROR).
    if (opts?.publishDraft && driveUrl) {
      await fsAPI.publishDraft.call({ sender }, driveUrl, {});
      return;
    }
    if (opts?.discardDraft && driveUrl) {
      await fsAPI.discardDraft.call({ sender }, driveUrl, {});
      return;
    }

    const emitter = new EventEmitter();
    emitter.on('error', () => {});
    emitter.on('chunk', (e) => sendChunk(e.text));
    emitter.on('tool', (e) => sendTool(e));
    emitter.on('reasoning', (e) => sendReasoning(e.text));
    emitter.on('steer', (e) => sendSteered?.(e));
    // Remote AI edits stage into the Drive's Vault-hosted Draft (ADR-0012) so the phone user can
    // review + publish, rather than writing the live Drive directly.
    await runChat(messages, sender, emitter, {
      ...opts,
      // The Client is one of the user's Devices (the Bridge admits only Vault Writers), and it
      // sets personal only for the user's own AI, never for a page's nomad.ai.chat(). `space` is
      // its Reader's Space.
      stage,
      // The phone's tab when the user sent the message. The Provider can't see a phone WebView,
      // so this is all currentTab knows. Whether the Provider can write the drive is unknown.
      currentTab: tab
        ? async () => ({
            sender,
            url: tab.url,
            title: tab.title,
            drive: tab.url.startsWith('hyper://') ? { url: tab.url, writable: null } : null,
          })
        : null,
      space: isSpaceKey(opts?.space) ? opts.space : null,
      signal,
      // A yes kept for the site (sitedata, as desktop's Allow keeps one) answers without asking,
      // and the phone's prompt offers to keep its yes the same way (keep-grants.mjs).
      requestPermission: keepingPermit(requestPermission, {
        site: keptFor,
        label: keptFor ? siteLabel(keptFor, tab?.title) : '',
        persists: (permission) => PERMS[getPermId(permission)]?.persist === 'allow',
        get: (site, permission) => sitedata.getPermission(site, permission),
        set: (site, permission) => sitedata.setPermission(site, permission, 1),
      }),
      draft: true,
      remote: true, // no reachable renderer here — disables WebMCP page tools
      // The Client's user steers this turn (STEER frames); never anything from opts.
      steering: steering || null,
      // The Provider makes the turn's egress guard; a frame can only say the chat read private data.
      egress: null,
      privateData: opts?.privateData === true,
      // The phone panel's saved chat, in its Space's Root Drive (the sidebar's files): what the AI
      // makes links back to it (ADR-0047). Never an origin from the frame itself.
      origin:
        stage === 'phone' && isSessionId(opts?.chat)
          ? { chat: opts.chat, space: isSpaceKey(opts?.space) ? opts.space : undefined }
          : null,
    });
  }
);

// Keep-awake (ADR-0013 §7 amendment). This module is the AI composition root, so it owns the ONE
// awake controller and injects it into the Bridge — the same pattern as setServeChat, and it keeps
// the `electron` import out of the controller so it stays unit-testable.
//
// Deferred to daemon-ready, NOT module load: `powerMonitor` throws if touched before app-ready, and
// the settings DB syncAwakeHold reads is initialised later in the same main.js ready handler. The
// daemon signal is after both, and is the point from which a Provider can be reached anyway.
let awake = null;

function initAwake() {
  if (awake) return;
  awake = createAwakeController({
    powerSaveBlocker,
    powerMonitor,
    onWillQuit: (fn) => {
      app.on('will-quit', fn);
    },
    readAcState: () => readLinuxAcState(),
    logger: logLib.get().child({ category: 'ai', subcategory: 'awake' }),
  });
  awake.setup();
  setCurrentAwake(awake); // lets bg/browser.ts read status without an import cycle
  aiBridge.setAwake(awake);
  settingsDb.on('set:ai_share_provider', () => syncAwakeHold());
  settingsDb.on('set:ai_keep_awake', () => syncAwakeHold());
  syncAwakeHold();

  // A suspend we failed to prevent (lid close, explicit Sleep) drops every swarm connection. On
  // wake, re-scan: ensureInstalled() re-attaches to live connections and openOnConn no-ops for
  // peers we already know, so this is safe to call repeatedly. It does not fix a stale socket —
  // secret-stream's own keepalive times those out — but it shortens the window after a sleep we
  // could not block.
  powerMonitor.on('resume', () => {
    try {
      aiBridge.install();
    } catch {}
  });
}

// The standing hold needs BOTH opt-ins: sharing (there is someone to stay awake FOR) and keep-awake
// (the user accepted that this machine stops sleeping). Re-evaluated whenever either one changes.
async function syncAwakeHold() {
  if (!awake) return;
  const [sharing, keepAwake] = await Promise.all([
    settingsDb.get('ai_share_provider'),
    settingsDb.get('ai_keep_awake'),
  ]);
  if (sharing && keepAwake) awake.start(REASON_PROVIDER);
  else awake.stop(REASON_PROVIDER);
}

// Bring the Bridge's swarm listener up so a Provider receives HELLO even if it never runs a chat
// itself. Install as soon as the swarm EXISTS (not a connection — openOnConn fires per connection):
// if the hyper stack is already up when this module loads, install now; otherwise wait for 'ready'.
// This avoids a premature no-op attempt at module load (which happens before daemon.setup()).
if (daemon.getSwarm()) {
  aiBridge.install();
  initAwake();
} else {
  daemon.on('ready', () => {
    aiBridge.install();
    initAwake();
  });
}

// A stand-in `sender` for a remote turn. runChat/executeTool only need getURL() (drive scoping +
// AI Config resolution); findTab() returns undefined for it, so config resolves Drive-level then
// the Provider's global default — the Client has no model of its own (ADR-0013 §4). Write consent
// does NOT depend on this object: it is relayed to the Client via the requestPermission override.
function makeRemoteSender(driveUrl) {
  const url = driveUrl || 'hyper://unknown/';
  return { getURL: () => url, getURLOrigin: () => url };
}

// The AI Bridge (app/bg/hyper/ai-bridge.ts) drives a remote turn by calling this directly with
// a synthetic `sender` (whose getURL() returns the Client's driveUrl) and an `opts` carrying a
// `signal` (fired by a CANCEL frame / channel close) and a `requestPermission` override (which
// relays the modifyDrive consent prompt back to the Client). Events land on `emitter`
// (chunk/tool/done/error) which the Bridge serializes into frames. Kept as a named export so
// the loop + tool machinery lives in exactly one place.
export { runChat };

// The shell-chrome AI sidebar (bg/web-apis/bg/ai-shell.ts) drives a turn against the browser's
// ACTIVE TAB rather than the sender of the RPC call (always the shell window itself), so it needs
// the local-first/remote-fallback routing `chat()` uses internally, with an explicit `sender` (the
// active tab's own webContents) standing in for "the page this call is about".
export { routeChat };

// One run of an AI Job (ADR-0030; app/bg/ai/jobs.js runs it), on this Device only, never another
// Device's over the Bridge. The user's own AI with no tab and nobody watching: it reads the Notes
// and Reader of the Job's Space, drives and the web, and asks no permission. It changes only what
// the Job was given (`writes`: drives, Notes, Reader); jobPermitFor grants exactly that, and the
// catalog offers only those write capabilities. `notify` gets what the Job sends with notify.
//
// A Job from a drive (`source`) runs its job.js first, in the execute sandbox with the same
// capabilities, then gives the AI its result with the prompt (job.md and the Job's own); with no
// prompt, the module's result is the answer and no AI runs. A live source reads its files now; a
// copied one runs its copy, and this looks whether the drive has a newer version.
//
// Resolves { output, sourceHash, changes }: the answer the AI gave after its last tool call, the
// hash of the copied source's drive as it is now (null when unknown), and what the run changed.
// `changes` is the list each change the run makes goes into, so a run that fails partway still
// records what it changed.
//
// The run has a page of its own (job-page.js, ADR-0038): hidden, or with `watch` (the user's
// window, for Run with me) a tab the user watches, where each site the Job reaches asks them and
// `onGrant` saves their yes on the Job. `needs` gets what a run with nobody watching wanted and
// wasn't given. `chat.id` gets the id of the run's chat in the AI Sidebar, when someone watched it
// (job-chat.js), and `onWatch(watching)` is called when someone starts watching it there, or the
// last one stops. `outcome.stopped` says whether the user stopped it: from the Jobs page (`signal`
// aborts with 'stopped'), the run's chat in the sidebar, or the Stop bar on its page.
export async function runJobTurn(
  job,
  {
    signal,
    notify,
    trigger = 'manual',
    lastRun = null,
    changes: into = [],
    needs = [],
    watch = null,
    onGrant = async (_writes) => {},
    chat: chatOut = { id: null },
    outcome = { stopped: false },
    onWatch = (_watching: boolean) => {},
  }
) {
  const newer =
    job.source && !job.source.live
      ? readJobSource(job.source.url).then(
          (r) => r.hash,
          () => null
        )
      : Promise.resolve(null);
  const files = job.source?.live ? await readJobSource(job.source.url) : null;
  const work = jobWork(job, files);
  if (work.prompt && !(await aiBridge.localRuntimeReachable())) {
    throw new Error('The AI runtime on this computer isn’t reachable. Check the AI page (nomad://ai/setup).');
  }
  const space = isSpaceKey(job.space) ? job.space : null;
  const grants = jobGrants(job);
  const { emitter, changes } = jobEmitter(into);
  // Nobody is watching a Job, so once it has read private data it reaches only the hosts its
  // prompt names and the hosts of the secrets it may use (ADR-0037). One guard for job.js and the
  // turn: what the module read comes to the turn with its result.
  const egress = await jobEgress(job, work);
  // The run's own page. Stop on a watched page's bar ends the run.
  const stop = new AbortController();
  signal?.addEventListener?.('abort', () => stop.abort());
  const watchWin = watch && !watch.isDestroyed?.() ? watch : null;
  const jobPage = createJobPage({
    job,
    watchWin,
    space,
    egress,
    stopTurn: () => stop.abort(),
    onGrant,
    needs,
  });
  // The run is a chat the user can watch in the AI Sidebar (job-chat.js): at once with Run with
  // me, or later from My Library → Jobs. The sidebar's Stop ends the run. While someone watches,
  // the Job's time limit is held off (`onWatch`, jobs.js).
  const chat = await jobChat
    .open({ job, prompt: work.prompt, emitter, stop: () => stop.abort(), page: jobPage, watchWin, onWatch })
    .catch((err) => {
      console.warn('[ai] Could not open a Job’s chat', job.id, err?.message);
      return null;
    });
  // The Jobs page's Stop: the chat says it was stopped, as the sidebar's Stop does.
  const markStopped = () => {
    if (signal?.reason === 'stopped' && chat) jobChat.stop(chat.sessionId);
  };
  if (signal?.aborted) markStopped();
  else signal?.addEventListener?.('abort', markStopped);
  let result = null;
  let failure = null;
  try {
    // What the run makes links back to the Job, and to its chat when someone watched (ADR-0047).
    const origin = cleanOrigin({ stage: 'job', job: job.id, chat: chat?.sessionId, space: space || undefined });
    result = await runJobWork(job, { work, trigger, lastRun, notify, signal: stop.signal, space, grants, emitter, changes, egress, jobPage, newer, origin });
    return result;
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    // Stopped by the user, not by the Job's time limit (jobs.js aborts that with 'timeout').
    outcome.stopped = stop.signal.aborted && signal?.reason !== 'timeout';
    jobPage.end();
    // The chat someone watched, for the run's record.
    chatOut.id =
      (await chat
        ?.end({ error: failure ? failure.message || String(failure) : null, output: result?.output || '' })
        .catch(() => null)) || null;
  }
}

async function runJobWork(job, { work, trigger, lastRun, notify, signal, space, grants, emitter, changes, egress, jobPage, newer, origin = null }) {
  let result = null;
  // One scratch space for the run: what job.js saves, the turn after it can read (scratch.mjs).
  const scratch = createScratch();
  if (work.module) {
    result = await runJobModule(work.module, {
      jobId: job.id,
      jobTitle: job.title,
      params: {
        job: { id: job.id, title: job.title, trigger },
        prompt: job.prompt || null,
        lastRun: lastRun
          ? { finishedAt: lastRun.finishedAt, status: lastRun.status, output: lastRun.output }
          : null,
      },
      space,
      notify,
      signal,
      grants,
      emitter,
      egress,
      jobPage,
      scratch,
      origin,
    });
    if (!work.prompt) return { output: moduleOutput(result), sourceHash: await newer, changes };
  }

  let answer = '';
  let all = '';
  emitter.on('chunk', (e) => {
    answer += e?.text || '';
    all += e?.text || '';
  });
  // Text before a tool call is the model thinking aloud; the answer is what comes after the last one.
  emitter.on('tool', (e) => {
    if (e?.phase === 'start') answer = '';
  });
  const content = work.module ? promptWithResult(work.prompt, result) : work.prompt;
  await runChat([{ role: 'user', content }], makeRemoteSender('nomad://jobs/'), emitter, {
    stage: 'job',
    // No renderer and no tab: the page tools, openTab and the page readers stay out of the catalog.
    remote: true,
    allowWrite: grants.allowWrite,
    draft: grants.draft,
    space,
    requestPermission: grants.permit,
    context: jobContext(job),
    job: { id: job.id, title: job.title, notify, extra: grants.extra },
    jobPage,
    egress,
    scratch,
    signal,
    origin,
  });
  return { output: answer.trim() || all.trim(), sourceHash: await newer, changes };
}

// A Job's egress guard: the hosts its prompt names (job.md for a Job from a drive) and the hosts of
// the secrets the user lets it use. Never the module's result, which can hold anything a page said.
async function jobEgress(job, work) {
  const usable = await usableSecrets({ job });
  const secretHosts = (await secretStore.list().catch(() => []))
    .filter((s) => usable(s))
    .flatMap((s) => s.hosts || []);
  // The sites the user let the Job open are theirs to choose too (ADR-0038).
  const pageHosts = (job.writes?.pages || []).map((p) =>
    p.site.startsWith('hyper://') ? p.site.slice(8) : p.site.replace(/:\d+$/, '')
  );
  return createEgressGuard({
    interactive: false,
    trustedHosts: [...hostsIn(work.prompt || job.prompt || ''), ...secretHosts, ...pageHosts],
    // A site the user allowed for 3 months is theirs for a Job too.
    granted: sendGrants.covers,
  });
}

// What a Job's writes turn on for its turn: writeDriveFile (allowWrite) for a drive grant, the Note
// and Reader write capabilities (extra), whether a drive's writes stage in its Draft, and the
// permission check that says yes to exactly those.
function jobGrants(job) {
  const writes = job.writes || null;
  return {
    // A drive the Job makes (newDrives) is one it may write.
    allowWrite: !!writes?.drives?.length || !!writes?.newDrives,
    extra: writeCaps(writes),
    draft: writes?.drives?.some((d) => d.draft) ? (base) => writesInDraft(writes, base) : false,
    permit: jobPermitFor(writes),
  };
}

// An emitter for a Job's turn that keeps what it changed: each file written, and each Note or
// Reader change that finished.
const RECORDED_WRITES = new Set(['writeNote', 'followFeed', 'unfollowFeed', 'markPostsRead', 'setJobCard', 'saveAsset', 'updateAsset']);
function jobEmitter(changes = []) {
  const emitter = new EventEmitter();
  const started = new Map();
  emitter.on('error', () => {});
  emitter.on('tool', (e) => {
    if (e?.phase === 'write') changes.push({ drive: e.drive, path: e.path, draft: !!e.draft });
    else if (e?.phase === 'drive' && e.drive) {
      const title = String(e.title || '');
      changes.push({ tool: 'createDrive', summary: `Made the drive “${title || e.drive}”`, drive: e.drive, title });
    } else if (e?.phase === 'start' && RECORDED_WRITES.has(e.name)) started.set(e.id, e.summary);
    else if (e?.phase === 'end' && started.has(e.id)) {
      if (!e.error) changes.push({ tool: e.name, summary: started.get(e.id) || e.name });
      started.delete(e.id);
    }
  });
  return { emitter, changes };
}

// A Job's job.js, run like the AI's execute code with the job turn's capabilities: no tab, no page
// tools, notify, and the writes the Job was given. Resolves what main() returned (text, or JSON for
// anything else).
async function runJobModule(code, { jobId, jobTitle = '', params, space, notify, signal, grants, emitter, egress, jobPage, scratch, origin = null }) {
  const sender = makeRemoteSender('nomad://jobs/');
  const catalog = buildCatalog({
    allowWrite: grants.allowWrite,
    remote: true,
    pageTools: null,
    personal: true,
    tab: false,
    job: { extra: grants.extra, pages: !!jobPage },
    secrets: true,
    names: names.list(space).filter((r) => !r.hidden),
    scratch: true,
    // job.js may import the user's packages (ADR-0058).
    packages: aiPackages.list(),
  });
  const opts = {
    driveUrl: null,
    currentTab: null,
    emitter,
    requestPermission: askOncePerTurn(grants.permit),
    draft: grants.draft,
    remote: true,
    space,
    signal,
    catalog,
    job: { id: jobId, title: jobTitle, notify },
    jobPage,
    egress,
    scratch,
    // What job.js makes links back to the Job (ADR-0047).
    origin,
    // The Job's page, used by job.js, for the site menu (ui/page-access.ts).
    pageAccess: openAccessTurn(origin, null),
    jobModule: true,
  };
  // job.js loops on its own only so long (loop-guard.mjs).
  const packages = packageSources(code, catalog);
  try {
    return await guardedModule(signal, (moduleGuard, runSignal) =>
      executeInUtilityProcess({
        code,
        params,
        packages,
        signal: runSignal,
        invoke: async (call) => {
          // A job.js that draws the Job's card after the user took it off goes on (job-card-skip.ts).
          const skip = skippedJobCard(call.target, catalog, opts.job);
          if (skip) return skip;
          let value;
          try {
            // A refused call counts too: code that loops on one never stops by itself.
            assertCallAllowed(call.target, call.name, catalog);
            if (call.target === 'page') throw new Error('page tools are not available in a Job');
            // `package`: a call a package's own code made (search-execute.mjs createRuntime).
            value = await trackToolCall(emitter, { name: call.target, args: call.args }, () =>
              executeTool(call.target, call.args || {}, sender, { ...opts, viaPackage: call.package || null })
            );
          } catch (err) {
            moduleGuard.check(call.target, call.args, err);
            throw err;
          }
          moduleGuard.check(call.target, call.args, value);
          // A screenshot's image can't go anywhere from here; its text can.
          return value && typeof value === 'object' && 'imageDataUrl' in value ? value.text : value;
        },
      })
    );
  } finally {
    opts.pageAccess.end();
  }
}

// Runs a module (execute's, or a Job's job.js) that its guard can end: once the guard trips, the
// module is killed, even one that catches the error and carries on, and the guard's error is what
// the call fails with.
async function guardedModule(signal, run) {
  const runStop = new AbortController();
  const guard = createModuleGuard({ onTrip: () => runStop.abort() });
  const onAbort = () => runStop.abort();
  if (signal?.aborted) runStop.abort();
  else signal?.addEventListener?.('abort', onAbort);
  try {
    return await run(guard, runStop.signal);
  } catch (err) {
    if (guard.tripped && !signal?.aborted) throw guard.tripped;
    throw err;
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
  }
}

// A module's result as a run's answer: text as it is, JSON in a code block.
function moduleOutput(result) {
  const text = typeof result === 'string' ? result.trim() : JSON.stringify(result ?? '', null, 2);
  return /^[[{]/.test(text) ? '```json\n' + text + '\n```' : text;
}

// What a Job's turn is told about the Job: its notification rule, and what it may change.
function jobContext(job) {
  const rule =
    job.notify === 'never'
      ? 'This Job sends no notifications, so don’t call notify.'
      : job.notify === 'auto'
        ? 'Call notify only when the result is something the Job’s prompt asks to hear about. Otherwise just answer: no notification is sent.'
        : 'When you finish, the user is notified with the start of your answer. Call notify only to say something more specific.';
  const w = job.writes;
  const drives = (w?.drives || []).map(
    (d) =>
      `${d.url}${d.draft ? ' (your writes stage in its Draft for the user to publish)' : ' (your writes go live)'}`
  );
  const may = [
    ...(w?.notes ? ['the user’s Notes (writeNote)'] : []),
    ...(w?.reader ? ['their Reader (followFeed, unfollowFeed, markPostsRead)'] : []),
    ...(w?.newDrives ? ['new drives (createDrive), and the files in the drives it makes (writeDriveFile, live)'] : []),
    ...(w?.home ? ['its own card on the user’s home page (setJobCard, the whole card each time; guide:dashboard)'] : []),
    ...(w?.assets ? ['the files in the user’s Assets: save new ones (saveAsset) and change, rename, move or tag them (updateAsset); never remove one'] : []),
    ...(drives.length ? [`these drives with writeDriveFile, naming the drive: ${drives.join(', ')}`] : []),
  ];
  const change = may.length
    ? `This Job may change ${may.join('; ')}. Change only what its prompt asks for, and say in your answer what you changed. Nothing else can be changed.`
    : 'This Job changes nothing: it can only read.';
  // Where its answer goes besides the Job's history (shared/jobs.mjs postTo): a chat, so it reads
  // as a message there.
  const posts = describePostTo(job.postTo);
  const where = posts
    ? ` ${posts.replace(/^Posts/, 'Your answer is posted')}${job.postTo?.channel ? ', where the people in that Space read it' : ''}: write it as a message for them.`
    : '';
  return `The Job: “${job.title}”. ${rule} ${change}${where}`;
}

// One plain completion for Nomad's own background work (hyper/auto-names.js): no tools, no
// standing prompt, no reasoning asked for. This Device's runtime only: it never borrows another
// Device's AI over the Bridge. Resolves the reply text, or null when no runtime is reachable here.
export async function completeText(messages, { maxTokens = 400, timeoutMs = 60e3 } = {}) {
  if (!(await aiBridge.localRuntimeReachable())) return null;
  const { runtime, model } = await getActiveRuntime();
  if (!runtime || runtime.available === false || !model) return null;
  const emitter = new EventEmitter();
  emitter.on('error', () => {});
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { textContent }: any =
      runtime.kind === 'claude' || runtime.kind === 'cursor'
        ? await streamAgent({ ...runtime, model }, messages, emitter, controller.signal)
        : await streamCompletion(runtime.baseUrl, model, messages, null, emitter, controller.signal, {
            think: false,
            token: runtime.accessToken,
            maxTokens,
          });
    return textContent || '';
  } finally {
    clearTimeout(timer);
  }
}

// =
// Internal helpers
// =

// The sources of the user's packages an execute module (or job.js) imports, keyed by specifier
// (shared/ai-packages.mjs collectSources). Only a turn whose catalog has the package domain (the
// user's own AI) may import one; a page's own chat can't reach the user's code.
function packageSources(code, catalog) {
  if (!importsOf(code).length) return {};
  if (catalog?.packages == null) throw new Error("the user's packages can't be imported here");
  return aiPackages.sourcesFor(code);
}

// The Persona the turn's Space uses, as the UI shows it, or null.
async function turnPersona(sender, opts: any = {}) {
  try {
    const key = await turnSpaceKey(sender, opts);
    return key ? personas.viewForSpaceKey(key) : null;
  } catch {
    return null;
  }
}

// The Space a turn's names come from: the one another Device sent, or the caller's own.
async function turnSpaceKey(sender, opts: any = {}) {
  if (opts.remote) return isSpaceKey(opts.space) ? opts.space : null;
  return vaultApps.spaceKey({ sender }).catch(() => null);
}

// The chat a turn is in, for what it makes or changes (shared/ai-origin.mjs, ADR-0047): the AI
// Sidebar's session (ai-shell.ts passes it as `origin`), a Job (runJobWork), or just that it was the
// phone's AI panel, whose chats aren't saved. A page's own nomad.ai.chat() is not the user's AI.
// A turn's use of pages, for the location bar's site menu (ui/page-access.ts). The menu's Stop on a
// Job stops its whole run, as the Jobs page's Stop does.
function openAccessTurn(origin: any, stop: (() => void) | null) {
  const who = accessorOf(origin);
  if (who?.kind === 'job') return pageAccess.openTurn(who, () => jobsStore.stop(who.job));
  return pageAccess.openTurn(who, stop);
}

function turnOrigin(opts: any, personal: boolean) {
  if (!personal) return null;
  if (opts.stage === 'sidebar' || opts.stage === 'job') {
    return cleanOrigin({ ...(opts.origin || {}), stage: opts.stage, at: undefined });
  }
  // The phone's panel names its chat when it saves one (ADR-0047); an older phone doesn't.
  if (opts.stage === 'phone') return cleanOrigin({ ...(opts.origin || {}), stage: 'phone', job: undefined, at: undefined });
  if (opts.stage === 'outside') return cleanOrigin({ stage: 'outside' });
  return null;
}

async function runChat(messages, sender, emitter, opts: any = {}) {
  let chatMessages = normalizeChatMessages(messages);
  // The turn's stage decides what it may do (ADR-0021). The user's own assistant (the AI Sidebar,
  // the phone's AI panel) has no Drive of its own: each tool call looks up the user's current tab
  // instead. A page's turn keeps its own Drive.
  const rules = stageRules(opts.stage);
  const personal = rules.personal;
  const currentTab = rules.tab ? opts.currentTab || null : null;
  // One of the user's AI Jobs (runJobTurn): reads only, and may notify the user's phone.
  const job = opts.stage === 'job' ? opts.job || {} : null;
  const driveUrl = currentTab ? null : opts.driveUrl || null;
  const allowWrite = opts.allowWrite !== false; // default true
  // Independent lookups — run concurrently rather than paying the sum of their latencies on
  // every single chat turn.
  // A turn that would run Linux commands if the user's machine were on (linux-run.ts linuxTurn).
  const linuxTurnHere = linuxTurn({
    stage: opts.stage,
    terminal: typeof opts.terminalRun === 'function',
    linuxPrompt: opts.linuxPrompt === true,
  });
  // A turn that may ask to make the machine bigger (linux-run.ts linuxGrowTurn): those, and the
  // drive terminal's.
  const linuxGrowHere = linuxGrowTurn({
    stage: opts.stage,
    terminal: typeof opts.terminalRun === 'function',
    linuxPrompt: opts.linuxPrompt === true,
    linuxGrowPrompt: opts.linuxGrowPrompt === true,
  });
  const [resolved, active, memoryOn, linux] = await Promise.all([
    // A Drive's AI Config is for that Drive's own app, so the user's assistant skips it.
    resolveAiConfig(sender, driveUrl, { drive: !currentTab }),
    getActiveRuntime(),
    // What the user's assistant remembers about them (ADR-0032): a personal turn only.
    personal ? aiMemory.isEnabled() : false,
    // The user's Linux machine (ADR-0050 amendment 1): the sidebar, the loopback MCP, and a phone
    // that can show its prompt (linux-run.ts linuxTurn).
    linuxTurnHere || linuxGrowHere ? linuxState(sender) : null,
  ]);
  const systemPrompt = resolved.systemPrompt;
  let runtime = active.runtime;
  // Model is a user preference, never a Drive's to set — the chat UI's picker (opts.model, e.g.
  // the AI sidebar's per-site choice) wins over the global default setting.
  let model = opts.model || active.model;
  // The phone's AI panel can pick another of this computer's runtimes than the AI page's (#312).
  // Only that stage: a page's own opts never choose a runtime.
  if (opts.stage === 'phone' && typeof opts.runtimeId === 'string' && opts.runtimeId) {
    const chosen = await getRuntimeById(opts.runtimeId);
    const picked: any = chosen.runtime;
    if (!picked || picked.available === false) {
      throw new Error(
        `${picked?.name || 'That AI runtime'} isn't available on this computer now. Pick another runtime in the AI panel's menu.`
      );
    }
    if (picked.id !== runtime?.id) {
      runtime = picked;
      model = opts.model || chosen.model || (await modelsOf(runtime).catch(() => ({ models: [] }))).models[0] || '';
    }
  }

  // A drive's own pages run on the runtime and model the user picked for that drive in site
  // info (#299). Only a page turn: the user's assistant keeps its own choice on any tab.
  if (opts.stage === 'page' && driveUrl) {
    const pick = await driveAi.getPick(driveUrl).catch(() => null);
    if (pick) {
      const chosen = await getRuntimeById(pick.runtime);
      const picked: any = chosen.runtime;
      if (!picked || picked.available === false) {
        throw new Error(
          `${picked?.name || 'The AI runtime picked for this drive'} isn't available on this computer now. Pick another in site info's AI tab.`
        );
      }
      const changed = picked.id !== runtime?.id;
      runtime = picked;
      if (pick.model) model = pick.model;
      else if (changed) model = chosen.model || (await modelsOf(runtime).catch(() => ({ models: [] }))).models[0] || '';
    }
  }

  if (!runtime || runtime.available === false) {
    throw new Error(
      runtime?.available === false
        ? `${runtime.name} is not available on this computer. Choose another runtime on the AI page (nomad://ai/setup).`
        : 'No AI runtime configured. Choose one on the AI page (nomad://ai/setup).'
    );
  }
  if (!model) {
    throw new Error(
      'No AI model configured. Set a default model on the AI page (nomad://ai/setup), or pick one in the AI sidebar.'
    );
  }
  // Pictures the user attached (the AI Sidebar, the phone's AI panel) go to a model that can see
  // them. For one that can't, each becomes a line that says so: the model tells the user, rather
  // than the server refusing the turn. A page's own nomad.ai.chat() sends what it sends.
  if (
    (opts.stage === 'sidebar' || opts.stage === 'phone') &&
    hasImageParts(chatMessages) &&
    !(await modelSeesImages(runtime, model, { allowVision: opts.allowVision, isDefault: !opts.model }))
  ) {
    chatMessages = withoutImages(chatMessages);
  }

  // The model is offered search and execute. Write, vision, and renderer gates are applied
  // inside the catalog so a read-only Drive or a text-only model never sees the capability,
  // and a remote Bridge turn never sees tools that need this Device's renderer.
  const pageListed =
    opts.remote || opts.usePageTools === false
      ? null
      : await resolvePageTools(opts, sender, emitter);
  const catalog = buildCatalog({
    allowWrite,
    allowVision: opts.allowVision,
    remote: opts.remote,
    pageTools: pageListed,
    // The user's own AI (see chat()): their names, Notes, Reader and other Drives.
    personal,
    tab: !!currentTab,
    // A Job's turn: its write grants add those capabilities (ADR-0030).
    job: job ? { extra: job.extra || [], pages: !!opts.jobPage } : false,
    // The user's saved secrets, by name (ADR-0033): the sidebar, the phone and Jobs, never a page.
    secrets: rules.secrets,
    // remember and forget, while AI memory is on (ADR-0032).
    memory: memoryOn,
    // The skills the user turned on (ADR-0034): search's skill domain.
    skills: personal ? aiSkills.enabledList() : null,
    // The user's packages (ADR-0058): search's package domain, and imports in execute.
    packages: personal ? aiPackages.list() : null,
    // The user's own names, and those of the Space the turn is in (ADR-0029).
    names: personal ? names.list(await turnSpaceKey(sender, opts)).filter((r) => !r.hidden) : null,
    // saveScratch, readScratch, …: every chat turn has a scratch space (scratch.mjs).
    scratch: true,
    // Asked from the drive terminal (ai-shell.ts): runTerminalCommand runs its commands there.
    terminal: typeof opts.terminalRun === 'function',
    // runLinux, while the user's Linux machine is on.
    linux: !!linux && linuxTurnHere,
    // growLinuxMachine, the same, and in the drive terminal.
    linuxGrow: !!linux && linuxGrowHere,
    // updateAsset and deleteAsset: everywhere but a phone too old to show their prompts, which
    // would show them as a drive edit (mobile/lib/aiPrompts.ts, `assetsPrompt`).
    assetsChange: opts.stage !== 'phone' || opts.assetsPrompt === true,
    // suggestJob and suggestSecret: the AI Sidebar draws their cards (genUi says it's the sidebar).
    suggest: !!opts.genUi && !job,
    ownerId: opts.ownerId,
  });
  // What the AI saves to use again in this chat: the store the caller passes (a Job's run), the
  // sidebar chat's (`scratchScope`), else one for this turn alone.
  const scratch = opts.scratch || (opts.scratchScope ? scratchFor(String(opts.scratchScope)) : createScratch());
  // What the assistant is doing now, in the model's words (an execute call's `doing`): every prompt
  // it raises says so (auto-mode.ts withDoing).
  const activity: Activity = { doing: '' };
  // Auto mode (ADR-0055): the sidebar or the phone asked for it, so what stays on the user's Devices
  // is allowed without asking, unless they said no to it for good on this site. What could carry
  // their data off them still asks.
  const basePermit = opts.requestPermission || permissions.requestPermission;
  const turnPermit = autoModeFor(opts)
    ? autoPermit(basePermit, {
        denied: async (permission, who) =>
          (await sitedata.getPermission(who.getURL(), permission).catch(() => undefined)) === 0,
      })
    : basePermit;
  // One answer per Notes, Reader or drive-edit permission per turn (vault-tools.mjs askOncePerTurn).
  const requestPermission = askOncePerTurn(withDoing(turnPermit, activity));
  // Once the user's own AI holds their private data, a request to a host they didn't name asks
  // them first (egress.mjs, ADR-0037). A Job brings its own guard, shared with its job.js and
  // limited to the hosts its prompt names. The sidebar and the phone say whether an earlier turn
  // of the chat read private data (`privateData`), and the user's messages name the hosts the AI
  // may reach without asking. A message steered in mid-turn names more.
  const egress =
    (typeof opts.egress?.check === 'function' ? opts.egress : null) ||
    (opts.stage === 'sidebar' || opts.stage === 'phone'
      ? createEgressGuard({
          privateData: opts.privateData === true,
          trustedHosts: hostsIn(userText(chatMessages)),
          interactive: true,
          // Sites the user allowed for 3 months send without asking (send-grants.js).
          granted: sendGrants.covers,
          // The chat remembers it on this answer, and says so on its next turn.
          onPrivate: () => emitter.emit('tool', { phase: 'private' }),
        })
      : null);
  if (egress) emitter.on('steer', (e) => egress.trust(hostsIn((e?.texts || []).join('\n'))));
  // tools:false is a plain completion: no search/execute, and no standing prompt telling the
  // model to call them. A local runtime that injects its own tool contract (MTPLX) otherwise
  // spends the free memory on that contract before it writes a single token.
  // Claude and Cursor run as local CLIs. Claude still reaches search/execute through
  // Nomad's loopback MCP; Cursor answers in ask mode and does not get that tool prompt.
  const cli = runtime.kind === 'claude' || runtime.kind === 'cursor';
  const offerTools = opts.tools !== false && runtime.kind !== 'cursor';
  const tools = offerTools && !cli ? MODEL_TOOLS : null;
  // The AI Sidebar can click and type on the page in the user's tab (ADR-0028). The catalog says
  // whether this turn can: not a page's own turn, the phone, or another program on this machine.
  // A Job uses its own page instead (ADR-0038): no session on the user's tab.
  const canControlPage = !job && catalog.capabilities.some((c) => isPageAction(c.name));

  // opts.context (from the AI Sidebar or the phone) says what the user is looking at. The
  // standing prompt no longer inlines the whole API reference — search loads a guide when the
  // turn needs it. Put context last so it's the most immediate instruction.
  const systemContent = [
    systemPrompt,
    offerTools ? STANDING_PROMPT : '',
    offerTools && personal && !job ? PERSONAL_PROMPT : '',
    // Who the user is in this Space (#40): its Persona, read here, never asked of a page.
    personal ? personaLine(await turnPersona(sender, opts)) : '',
    offerTools && job ? JOB_PROMPT : '',
    // Every memory, with the ids forget takes (ADR-0032).
    memoryOn ? aiMemory.memoryPromptText({ canSave: offerTools && !job }) : '',
    // The user's skills by name and description; the model opens one with search (ADR-0034).
    offerTools && personal ? aiSkills.promptText() : '',
    offerTools && canControlPage ? PAGE_CONTROL_PROMPT : '',
    offerTools && linux && hasCapability(catalog, 'runLinux')
      ? linuxPromptText(linux.machines, hasCapability(catalog, 'growLinuxMachine'))
      : '',
    // The machine is off: the model can say where to turn it on, rather than that it has no shell.
    offerTools && personal && !job && linuxTurnHere && !linux ? LINUX_OFF_PROMPT : '',
    // A remote turn's writes stage into a Draft. Without this the model reads back the published
    // file, doubts its own edit and tells the user the phone can't edit.
    offerTools && opts.draft && !job ? DRAFT_PROMPT : '',
    // The AI Sidebar draws OpenUI Lang fenced in an answer (ADR-0027).
    opts.genUi ? genuiPrompt() : '',
    opts.context,
  ]
    .filter(Boolean)
    .join('\n\n---\n\n');
  const fullMessages = [{ role: 'system', content: systemContent }, ...chatMessages];

  let msgHistory = fullMessages;
  // The turn's own stop: the caller's signal (the sidebar's Stop, a closed stream), or the Stop on
  // the page the AI is controlling.
  const turnStop = new AbortController();
  if (opts.signal?.aborted) turnStop.abort();
  opts.signal?.addEventListener?.('abort', () => turnStop.abort());
  const signal = turnStop.signal;
  // One page-control session a turn: it pins the tab the AI acts in and takes its cursor off the
  // page when the turn ends.
  const pageSession = canControlPage
    ? pageControl.createSession({
        requestPermission,
        stopTurn: () => turnStop.abort(),
        chat: opts.pageChat || null,
      })
    : null;

  // Every tool call of this turn runs with these: the loop below, and a CLI's calls through the
  // loopback MCP, which finds them by the turn's token (ADR-0021).
  const toolOpts = {
    driveUrl,
    currentTab,
    emitter,
    requestPermission,
    draft: opts.draft,
    pageToolsWcId: opts.pageToolsWcId,
    remote: opts.remote,
    // Another Device's Reader Space; a local turn uses the tab's.
    space: opts.remote ? opts.space : null,
    signal,
    catalog,
    pageSession,
    job,
    // A Job's own page (job-page.js, ADR-0038).
    jobPage: job ? opts.jobPage || null : null,
    // Where a request may go once the turn holds private data (egress.mjs).
    egress,
    // The chat's scratch space (scratch.mjs).
    scratch,
    // The chat this turn is in: what it makes or changes links back to it (ADR-0047).
    origin: turnOrigin(opts, personal),
    // Messages the user sends while this turn runs (steering.mjs). A CLI's loopback MCP calls
    // carry them on their results.
    steering: opts.steering || null,
    // The drive terminal the turn was asked from (ai-shell.ts terminalRun).
    terminalRun: typeof opts.terminalRun === 'function' ? opts.terminalRun : null,
    // The sidebar chat a "for the rest of this chat" yes to Linux commands is kept for.
    // The phone panel's saved chat stands in for it there.
    linuxChat:
      typeof opts.pageChat === 'string' && opts.pageChat
        ? opts.pageChat
        : opts.stage === 'phone' && isSessionId(opts.chat)
          ? `phone:${opts.chat}`
          : null,
    // Counts calls that give the same result again, so a turn going round in circles ends
    // (loop-guard.mjs). A CLI's loopback MCP calls count too.
    loopGuard: createLoopGuard(),
    // What the assistant is doing now, for its prompts (set by each execute call).
    activity,
    // The pages this turn reads or acts on, for the location bar's site menu (ui/page-access.ts).
    pageAccess: null as pageAccess.AccessTurn | null,
  };
  toolOpts.pageAccess = openAccessTurn(toolOpts.origin, () => turnStop.abort());
  const loopGuard = toolOpts.loopGuard;
  const steering = toolOpts.steering;
  const mcpTurn = cli && mcpPort ? openTurn({ sender, toolOpts }) : null;

  // Tool loop — repeats when model calls tools. A cancel (signal.abort, from a local stream
  // close or a remote CANCEL frame) stops future work but never undoes a Checkpoint the turn
  // already wrote — the revert UI covers that (ADR-0013 §5c).
  // Model calls so far, and whether the model was told to stop calling tools and answer: after a
  // call that kept giving the same result, or MAX_ROUNDS calls (loop-guard.mjs). Told that, a model
  // that still calls tools ends the turn with an error.
  let rounds = 0;
  let finishing = false;
  try {
    while (true) {
      if (signal?.aborted) break;
      // The user steered: their message goes in before the next model call.
      addSteerMessages(msgHistory, deliverSteer(steering, emitter));
      if (!finishing && ++rounds > MAX_ROUNDS) {
        loopGuard.stop('rounds');
        msgHistory.push({ role: 'user', content: ROUNDS_NOTE });
        finishing = true;
      }
      // A message the user sends now stops this call (steering.mjs runStep): what the model wrote
      // so far stays, and the loop reads the message before the next call.
      const step: any = await runStep(steering, signal, emitter, (stepSignal) =>
        cli
          ? streamAgent({ ...runtime, model }, msgHistory, emitter, stepSignal, {
              mcpUrl: mcpTurn ? `http://127.0.0.1:${mcpPort}/mcp` : null,
              mcpTurn,
            })
          : streamCompletion(runtime.baseUrl, model, msgHistory, tools, emitter, stepSignal, {
              think: opts.think,
              effort: opts.effort,
              token: runtime.accessToken,
              maxTokens: opts.maxTokens,
              // A call the model wrote as text, which its runtime didn't turn into one
              // (text-tool-calls.ts): runs when the turn offers it, and leaves the answer.
              textCall: (call) => resolveTextToolCall(call, catalog),
            })
      );
      if (step.interrupted) {
        if (step.textContent) msgHistory.push({ role: 'assistant', content: step.textContent });
        continue;
      }
      const { finishReason, toolCalls, textContent } = step;

      if (finishReason !== 'tool_calls' || toolCalls.length === 0) {
        // The model is done, unless the user sent something it hasn't read yet. Then its answer
        // so far stays in the history and it gets one more step with their message.
        const late = signal?.aborted ? [] : deliverSteer(steering, emitter, { final: true });
        if (!late.length) break;
        msgHistory.push({ role: 'assistant', content: textContent || '' });
        addSteerMessages(msgHistory, late);
        continue;
      }
      // Told to answer, it called tools again: the turn ends here.
      if (finishing) throw new Error(stoppedMessage(loopGuard.stopped));

      // Append assistant turn (with tool calls) to history. Use '' rather than null for content:
      // some local runtimes' chat templates do `content | trim`, which throws on null (None).
      msgHistory.push({
        role: 'assistant',
        content: textContent || '',
        tool_calls: toolCalls,
      });

      // Execute each tool and append results
      for (const tc of toolCalls) {
        if (signal?.aborted) break;
        // The user sent a message now: the tools still to run wait for the model to read it.
        if (steering?.urgent) {
          msgHistory.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.function.name,
            content: SKIPPED_FOR_STEER,
          });
          continue;
        }
        // The turn was stopped by an earlier call of this round: the rest don't run.
        if (finishing) {
          msgHistory.push({ role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: refusedMessage() });
          continue;
        }
        let result;
        let args: any = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}');
        } catch {
          /* keep {} */
        }
        // Live activity for the sidebar — shows what the agent is doing while the
        // user waits (before/instead of streamed prose). A capability `execute` calls names
        // this call as its parent.
        const toolCallId = tc.id || newToolCallId();
        try {
          result = await trackToolCall(
            emitter,
            { id: toolCallId, name: tc.function.name, args },
            () => executeTool(tc.function.name, args, sender, { ...toolOpts, toolCallId })
          );
        } catch (err) {
          console.error(`[ai] tool "${tc.function.name}" failed:`, err);
          result = `Error: ${err.message}`;
        }
        // The same call with the same result again: the model is told, and past STOP_AT it answers.
        const seen = loopGuard.top(toolCallId, tc.function.name, args, result);
        if (seen.verdict !== 'ok') {
          console.warn(`[ai] ${tc.function.name} repeated ${seen.repeats}x (${seen.name}): ${seen.verdict}`);
          result = withNote(result, repeatNote(seen));
          if (seen.verdict === 'stop') finishing = true;
        }
        // Include the function `name` on the tool result: it's part of the original OpenAI
        // function-calling spec and some runtimes' templates reference it when rendering the result.
        const isImageResult = result && typeof result === 'object' && result.imageDataUrl;
        msgHistory.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.function.name,
          content: isImageResult ? result.text : result,
        });
        if (isImageResult) {
          // Most OpenAI-compatible servers don't support image content on a `tool`-role message
          // itself, so the image rides in as a follow-up `user` message instead — the standard,
          // broadly-supported way to send multimodal content.
          msgHistory.push({
            role: 'user',
            content: [
              { type: 'text', text: 'Here is the screenshot you requested:' },
              { type: 'image_url', image_url: { url: result.imageDataUrl } },
            ],
          });
        }
      }
    }
  } catch (err) {
    // A cancel surfaces as an AbortError from the in-flight streamCompletion; swallow it and
    // fall through to a clean 'done'. Any other error propagates to chat()'s catch → 'error'.
    if (!isAbort(err) && !signal?.aborted) throw err;
  } finally {
    if (mcpTurn) closeTurn(mcpTurn);
    steering?.close();
    pageSession?.end();
    toolOpts.pageAccess?.end();
  }

  emitter.emit('done', { aborted: !!signal?.aborted });
}

// Resolves a Drive's/Space's system prompt (persona/instructions) ONLY. Model selection is
// deliberately NOT something a Drive or Space can dictate — it's a user preference (the global
// ai_default_model setting, or the AI sidebar's own choice), so an untrusted Drive can't silently
// steer which model runs its instructions. See runChat's model resolution below. `drive: false`
// skips the Drive's own AI Config: it is for that Drive's app, not for the user's assistant, which
// can read any tab (ADR-0021). The Space default still applies.
async function resolveAiConfig(sender, driveUrl = null, { drive = true } = {}) {
  // A caller editing a Drive it isn't itself (e.g. a remote-turn synthetic sender) passes the
  // target Drive's URL explicitly; otherwise fall back to the sender's own URL — the normal case,
  // where `sender` already IS the page/tab whose Drive this is (a content page's own
  // nomad.ai.chat() call, or the shell AI sidebar's sender, which is always the active tab).
  const senderUrl = driveUrl || sender.getURL();
  const ctx = { sender };

  // 1. Drive's /index.json
  if (drive && senderUrl.startsWith('hyper://')) {
    try {
      const base = driveBaseUrl(senderUrl);
      const indexStr = await readTextOrNull(ctx, fullDriveUrl(base, '/index.json'));
      if (indexStr) {
        const index = JSON.parse(indexStr);
        if (index.ai) {
          // A string `ai` value points at another Drive's AI Config (its /ai/system.md).
          const aiBase = typeof index.ai === 'string' ? driveBaseUrl(index.ai) : base;
          const systemPrompt = await readTextOrNull(ctx, fullDriveUrl(aiBase, '/ai/system.md'));
          return { systemPrompt };
        }
      }
    } catch {
      // fall through
    }
  }

  // 2. Space default
  const tab = tabManager.findTab(sender);
  const spaceId = tab?.spaceId;
  if (spaceId) {
    const spaceDefault = await settingsDb.getForSpace(spaceId, 'ai_space_default');
    if (spaceDefault) {
      try {
        const aiBase = driveBaseUrl(spaceDefault);
        const systemPrompt = await readTextOrNull(ctx, fullDriveUrl(aiBase, '/ai/system.md'));
        return { systemPrompt };
      } catch {
        // fall through
      }
    }
  }

  // 3. No Drive/Space system prompt — bare inference.
  return { systemPrompt: null };
}

// Every tool result and error, on every turn, has the user's secret values taken out (ADR-0033), so
// a page, a file or a response that holds one never shows it to the model or the chat. `execute`
// calls back in here for each capability, so its inner results are cleaned too.
// A call that read the user's private data turns the turn's egress guard on (ADR-0037).
async function executeTool(name, args, sender, opts: any = {}) {
  try {
    const result = await executeToolInner(name, args, sender, opts);
    opts.egress?.noteCall(name);
    return redactResult(result, secretStore.knownValues());
  } catch (err) {
    if (err && typeof err.message === 'string') err.message = redact(err.message, secretStore.knownValues());
    throw err;
  }
}

async function executeToolInner(name, args, sender, opts: any = {}) {
  const {
    driveUrl = null,
    currentTab = null,
    emitter = null,
    requestPermission = null,
    draft = false,
    pageToolsWcId = null,
    remote = false,
    space = null,
    signal = null,
    catalog = null,
    pageSession = null,
    job = null,
    egress = null,
    jobPage = null,
    scratch = null,
    origin = null,
    terminalRun = null,
    linuxChat = null,
    pageAccess: access = null,
  } = opts;
  // The page in a tab this call used, for the site menu (ui/page-access.ts): who did it comes from
  // the turn; a package's own code or a Job's job.js and the model's words for what it was doing
  // come with the call.
  const touch = (wc, did, tool = null) =>
    access?.note(wc, did, {
      tool,
      viaPackage: opts.viaPackage || null,
      jobModule: !!opts.jobModule,
      doing: opts.activity?.doing || null,
    });
  // WebMCP page tool — round-trip to the renderer that registered it. Access was already
  // consented per-origin in resolvePageTools(); running it can only do what page JS can do.
  // `remote` is re-checked here (not just where the tool LIST is built in resolvePageTools) as
  // defense in depth: page tools must never run for a remote Bridge turn, since pageToolsWcId on
  // that path would be a bare number deserialized off the wire from a peer Device, naming a tab
  // that peer has no business reaching into.
  if (name.startsWith('page_')) {
    if (remote || !pageToolsWcId) throw new Error('Page tools are not available in this context');
    modelContext.trace('page tool call', { name, args });
    touch(allWebContents.fromId(pageToolsWcId), 'tool', name.slice(5));
    const res = await modelContext.invokePageTool(pageToolsWcId, name.slice(5), args, { signal });
    modelContext.trace('page tool result', { name, result: res });
    return pageToolResultToText(res);
  }

  // Consent gate for writes. Locally this is the app's permission prompt; on the Bridge the
  // Provider passes an override that relays the prompt back to the Client (ADR-0013 §6).
  const permit = requestPermission || permissions.requestPermission;
  // The user's own assistant is not tied to a tab (ADR-0021): each call looks up the tab the user
  // is on now. That tab is the sender, so its site gets any permission prompt (ADR-0019 §4) and
  // readCurrentPage reads it.
  const tab = currentTab ? await currentTab() : null;
  if (tab?.sender) sender = tab.sender;
  const ctx = { sender };
  // Names resolve in the Space of the user's tab, or the Space another Device sent.
  const nameSpace = isSpaceKey(space) ? space : await vaultApps.spaceKey(ctx).catch(() => null);
  // The drive a drive tool works on: `drive` (one of the user's names, hyper://<name>/, or a
  // hyper:// URL; hyper/names.ts), else the turn's own Drive, or the drive in the user's current
  // tab. `url` names the drive the write permission is asked for. Only a personal turn
  // (catalog.personal) may name another Drive; a page's own nomad.ai.chat() stays on its Drive.
  const driveFor = (drive, write = false) => {
    const picked = pickToolDrive({
      drive,
      write,
      personal: !!catalog?.personal,
      hasTab: !!currentTab,
      own: currentTab ? tab?.drive?.url || null : driveUrl || sender.getURL(),
      resolve: withAssetsHint((input) => names.resolveDrive(input, nameSpace)),
    });
    return { ...picked, base: driveBaseUrl(picked.url) };
  };
  // Whether a write to this drive stages in its Draft (ADR-0012) instead of going live: always on a
  // remote turn (`draft`), and on any turn while the drive's own Draft Mode is on (the AI Sidebar
  // turns it on). The drive tools then read the Draft too, so the AI reads back what it wrote. A
  // Job's `draft` is per drive (a function of the drive's base URL), as its grants say.
  const draftFor = (base) => (typeof draft === 'function' ? !!draft(base) : !!draft);
  // The user's yes to a request to `host` on this turn, after the turn read private data. Asked on
  // the tab's site, and on the phone over the Bridge (`aiSendData:<host>`). The prompt shows the
  // request that asks (`request`: its URL, method, headers, body); the yes covers the host. Its
  // "Allow for 3 months" box answers 'similar', which keeps the host in send-grants.js.
  const askToSend = (request: Record<string, any>) => async (host: string) => {
    const answer = await permit(sendPermission(host), sender, {
      host,
      request: requestPreview(request),
      // On the phone the AI page is the computer's.
      similar: `Allow ${host} for 3 months, in every chat (AI page → Sites${remote ? ' on your computer' : ''})`,
    });
    if (answer === 'similar') await sendGrants.grant(host).catch(() => {});
    return !!answer;
  };
  const stagesInDraft = (base) =>
    writeStagesInDraft(ctx, base, draftFor(base) ? { draft: true } : {}).catch(() => false);
  const readOpts = (staged) => (staged ? { draft: true } : {});

  // A Job or a secret the AI suggests as a card in the sidebar (suggest-tools.ts): nothing is
  // saved, so nothing asks. The user's click makes it.
  if (SUGGEST_TOOLS.has(name)) {
    if (!hasCapability(catalog, name)) throw new Error(`${name} is not available here`);
    return runSuggestTool(name, args || {}, { space: nameSpace, emitter });
  }

  // The user's Notes and Reader (ai-vault.ts): a personal turn only, each after its permission.
  if (isVaultTool(name)) {
    if (!catalog?.personal) throw new Error(`${name} is not available here`);
    if (name === 'highlightText') touch(ctx.sender, 'highlight');
    return runVaultTool(name, args || {}, {
      ctx,
      space,
      permit,
      scratch,
      origin,
      checkSend: (url) => egress?.check(url, { ask: askToSend({ kind: 'fetch', url }) }),
    });
  }

  // The chat's scratch space (scratch.mjs): what the AI saved to use again later in this chat.
  if (SCRATCH_TOOLS.has(name)) {
    if (!hasCapability(catalog, name)) throw new Error(`${name} is not available here`);
    return runScratchTool(name, args || {}, { store: scratch, egress });
  }

  // A Job's own page (ADR-0038): it opens, reads, clicks and types there, on the sites the user let
  // it use. Never the user's tab.
  if (job && (name === 'openPage' || name === 'readCurrentPage' || isPageAction(name))) {
    if (!jobPage || !hasCapability(catalog, name)) throw new Error(`${name} is not available here`);
    if (name === 'openPage') {
      const read = await jobPage.open(args?.url, scratch);
      touch(jobPage.webContents, 'open');
      return read;
    }
    touch(jobPage.webContents, name === 'readCurrentPage' || name === 'snapshotPage' ? 'read' : 'control');
    if (name === 'readCurrentPage') return jobPage.read(readOffset(args), scratch);
    return jobPage.run(name, args || {}, { emitter, id: opts.toolCallId });
  }

  // Clicking and typing on the page in the user's tab (ADR-0028): the AI Sidebar's turn only. The
  // catalog leaves these out everywhere else; checked again here.
  if (isPageAction(name)) {
    if (!pageSession || !catalog?.personal || remote || !currentTab) {
      throw new Error(`${name} is not available here`);
    }
    // Noted once it went through: a refused click (another tab, the user's no) used nothing.
    const done = await pageSession.run(name, args || {}, { tab, emitter, id: opts.toolCallId });
    touch(tab?.sender, name === 'snapshotPage' ? 'read' : 'control');
    return done;
  }

  switch (name) {
    case 'search': {
      if (!catalog) throw new Error('search is not available in this context');
      // Listed drives depend on the query, so they're fetched from the search crawler per call
      // (chat turns and the localhost MCP both land here). [] when the crawler is off.
      const driveQuery = needsListedDrives(args);
      const searched =
        driveQuery == null
          ? catalog
          : withListedDrives(catalog, await searchListedDrives(driveQuery));
      return JSON.stringify(searchCatalog(args, searched), null, 2);
    }
    case 'execute': {
      if (!catalog) throw new Error('execute is not available in this context');
      if (typeof args?.code !== 'string') throw new Error('execute requires code');
      if (args.params != null && (typeof args.params !== 'object' || Array.isArray(args.params))) {
        throw new Error('params must be an object');
      }
      let imageDataUrl = null;
      // A module that loops on its own (the same call, the same result) is ended (loop-guard.mjs);
      // the turn's guard also counts what it called, across this turn's executes.
      const loopParent = opts.loopParent || opts.toolCallId;
      // Any prompt this module's calls raise says what it is for: the model's `doing`, else what
      // the code calls ("Running code to fetch a web page").
      const doing = cleanDoing(args.doing) || toolSummary('execute', { code: args.code });
      // The package files it imports, read here: the module's process has no Vault (ADR-0058).
      const packages = packageSources(args.code, catalog);
      const value = await whileDoing(opts.activity, doing, () => guardedModule(signal, (moduleGuard, runSignal) =>
        executeInUtilityProcess({
          code: args.code,
          params: args.params,
          packages,
          signal: runSignal,
          invoke: async (call) => {
            const toolName = call.target === 'page' ? 'page_' + call.name : call.target;
            const innerId = newToolCallId();
            // A Job's run that draws its card after the user took it off goes on (job-card-skip.ts).
            const skip = skippedJobCard(call.target, catalog, job);
            if (skip) return skip;
            let inner;
            try {
              // A refused call counts too: code that loops on one never stops by itself.
              assertCallAllowed(call.target, call.name, catalog);
              inner = await trackToolCall(
                emitter,
                { id: innerId, parentId: opts.toolCallId, name: toolName, args: call.args },
                () =>
                  executeTool(toolName, call.args || {}, sender, {
                    ...opts,
                    toolCallId: innerId,
                    loopParent: null,
                    // A call a package's own code made (search-execute.mjs createRuntime).
                    viaPackage: call.package || null,
                  })
              );
            } catch (err) {
              opts.loopGuard?.inner(loopParent, toolName, call.args, err);
              moduleGuard.check(toolName, call.args, err);
              throw err;
            }
            opts.loopGuard?.inner(loopParent, toolName, call.args, inner);
            moduleGuard.check(toolName, call.args, inner);
            if (inner && typeof inner === 'object' && inner.imageDataUrl)
              imageDataUrl = inner.imageDataUrl;
            return inner;
          },
        })
      ));
      if (imageDataUrl) {
        const text =
          typeof value === 'string'
            ? value
            : value && value.text
              ? value.text
              : JSON.stringify(value);
        return { text: text || 'Screenshot captured (attached).', imageDataUrl };
      }
      return typeof value === 'string' ? value : JSON.stringify(value);
    }
    case 'readDriveFile': {
      const { base } = driveFor(args.drive);
      // Route through nomad.fs (fsAPI) so BOTH drive backends work — the raw
      // per-writer Hyperdrive read hangs on an Autobase collaborative drive.
      const bytes = await readBytesOrNull(ctx, fullDriveUrl(base, args.path), readOpts(await stagesInDraft(base)));
      if (bytes === null) throw new Error(`File not found: ${args.path}`);
      // The bytes as base64, for an execute module (a .wasm it runs, a picture it reads).
      if (args.base64) {
        if (bytes.length > MAX_BASE64_READ) {
          throw new Error(`${args.path} is ${bytes.length} bytes; base64 reads stop at ${MAX_BASE64_READ}`);
        }
        return b4a.toString(bytes, 'base64');
      }
      // A picture or other binary file is said to be there, not shown as garbled text.
      if (!isText(bytes)) return binaryFileText(String(args.path), bytes.length);
      return b4a.toString(bytes, 'utf8');
    }
    case 'listDriveFiles': {
      const { base } = driveFor(args.drive);
      const entries = await fsAPI.list.call(
        ctx,
        fullDriveUrl(base, args.path || '/'),
        readOpts(await stagesInDraft(base))
      );
      return JSON.stringify((entries || []).map((e) => e.key ?? e.name ?? e));
    }
    // Inside the user's own drives (drive-search.js): every word, in any order. The Space is the
    // tab's (or the one the phone sent), as for names.
    case 'searchDrives': {
      if (!hasCapability(catalog, 'searchDrives')) throw new Error('searchDrives is not available here');
      const query = String(args?.query || '').trim();
      if (!query) throw new Error('Pass `query`: the words to find');
      const limit = Math.min(Math.max(Number(args?.limit) || 20, 1), 50);
      const driveKeys = args?.drive ? [await hyperDrives.fromURLToKey(driveFor(args.drive).base, true)] : null;
      const res = await driveSearch.search(query, {
        spaceId: await driveSearch.spaceIdForKey(nameSpace),
        driveKeys,
        limit,
      });
      const out: Record<string, any> = {
        results: res.results.map((r) => ({
          drive: r.driveTitle,
          path: r.path,
          url: r.url,
          title: r.title,
          snippet: r.snippet,
          changed: r.mtime ? new Date(r.mtime).toISOString() : null,
        })),
        searched: res.searched,
      };
      if (res.partial) out.note = 'Some files were not on this device yet and were left out.';
      if (res.skipped) out.skipped = `${res.skipped} older drive(s) can't be searched.`;
      return JSON.stringify(out, null, 2);
    }
    // A drive's changes (drive-history.js). Read-only: the user restores on nomad://versions.
    case 'driveHistory': {
      if (!hasCapability(catalog, 'driveHistory')) throw new Error('driveHistory is not available here');
      const { base } = driveFor(args?.drive);
      const key = await hyperDrives.fromURLToKey(base, true);
      const path = typeof args?.path === 'string' && args.path ? (args.path.startsWith('/') ? args.path : '/' + args.path) : null;
      const limit = Math.min(Math.max(Number(args?.limit) || 30, 1), 100);
      const res = await driveHistory.history(key, { path, limit });
      if (!res) throw new Error('This drive has no version history (it was made before collaborative drives)');
      const versionsUrl =
        `nomad://versions/?drive=${encodeURIComponent(`hyper://${key}/`)}` + (path ? `&path=${encodeURIComponent(path)}` : '');
      return JSON.stringify(
        {
          drive: res.title || `hyper://${key}/`,
          changes: res.rows.map((r) => ({
            path: r.path,
            kind: r.kind,
            at: r.at ? new Date(r.at).toISOString() : null,
            ...(r.approx ? { approx: true } : {}),
            ...(r.kind !== 'deleted' ? { size: r.size } : {}),
          })),
          more: res.before != null,
          versionsUrl,
          note: 'Link versionsUrl for the user to see old versions and restore a file or the whole drive. You can\'t restore.',
        },
        null,
        2
      );
    }
    case 'fetchUrl': {
      const urlp = new URL(args.url);
      if (urlp.protocol !== 'http:' && urlp.protocol !== 'https:') {
        throw new Error('Only http and https URLs are supported');
      }
      await egress?.check(urlp.href, { ask: askToSend({ kind: 'fetch', url: urlp.href }) });
      return fetchText(args.url);
    }
    case 'listSecrets': {
      if (!hasCapability(catalog, 'listSecrets')) throw new Error('Secrets are not available here');
      const usable = await usableSecrets({ job });
      // In a Job, a secret the Job may not use may still be usable through a package's own code.
      const viaPackages = (s) =>
        job ? (s.packages || []).filter((g) => g.hash === aiPackages.hashOf(g.name)).map((g) => g.name) : [];
      const list = (await secretStore.list()).map((s) => secretForModel(s, usable(s), usable(s) ? [] : viaPackages(s)));
      return JSON.stringify(
        list.length
          ? list
          : { secrets: [], note: 'The user has no secrets yet. They add one in My Library → Secrets.' },
        null,
        2
      );
    }
    case 'httpRequest': {
      if (!hasCapability(catalog, 'httpRequest')) throw new Error('httpRequest is not available here');
      const usable = await usableSecrets({ job, viaPackage: opts.viaPackage });
      // The secrets this request names, as its prompts show them: where each goes and its hosts.
      const named = [...(Array.isArray(args?.secrets) ? args.secrets : []), ...(args?.secret ? [args.secret] : [])];
      const recs = await Promise.all(named.map((n) => secretStore.get(String(n)).catch(() => null)));
      const secretDetails = recs
        .filter(Boolean)
        .map((r) => ({ name: r.name, hosts: r.hosts || [], sentAs: describeInject(r.inject) }));
      const preview = { ...args, kind: 'request', secretDetails, via: opts.viaPackage || undefined };
      // A secret this turn may use: a Job's grant, or (the sidebar, the phone) the user's yes, asked
      // once a turn per secret and naming the host. Checked before any value is read.
      const mayUse = async (secretName, host) => {
        const rec = await secretStore.get(secretName);
        if (!rec) {
          throw new Error(
            `No secret called ${secretName}. listSecrets lists them; the user adds one in My Library → Secrets.`
          );
        }
        if (!usable(rec)) {
          throw new Error(
            job
              ? opts.viaPackage
                ? `Neither this Job nor the package ${opts.viaPackage} may use ${secretName}. The user allows it in My Library → Secrets.`
                : `This Job may not use ${secretName}. The user allows it in My Library → Secrets, for the Job or for a package that uses it.`
              : `${secretName} is only for Jobs. The user can change that in My Library → Secrets.`
          );
        }
        // A yes covers the secret's own hosts for the rest of the turn, so the prompt names them all,
        // and shows the request that asks.
        const prompt = {
          secret: secretName,
          host: rec.hosts.join(', ') || host,
          request: requestPreview(preview),
          ...(opts.viaPackage ? { package: opts.viaPackage } : {}),
        };
        if (!job && !(await permit(permissionFor(secretName), sender, prompt))) {
          throw new Error(`The user didn't allow ${secretName} on this turn`);
        }
      };
      // In a Job, a request that changes something on a site (not GET or HEAD) goes only with one of
      // the Job's secrets, so a Job can't post the user's data to any site a page names.
      const method = String(args?.method || 'GET').toUpperCase();
      if (job && method !== 'GET' && method !== 'HEAD' && !(args?.secrets?.length || args?.secret)) {
        throw new Error(
          `A Job sends ${method} requests only with one of its secrets. The user allows one in My Library → Secrets.`
        );
      }
      // After a private read, a host the user didn't name asks first, unless a secret this request
      // names covers it: the user chose that secret's hosts. A Job can't ask, so it is refused.
      if (egress && args?.url) {
        const secretHosts = recs.filter((r) => r && usable(r)).flatMap((r) => r.hosts || []);
        await egress.check(String(args.url), { ask: askToSend(preview), secretHosts });
      }
      const res = await runHttpRequest(args || {}, {
        resolveSecrets: async (wanted, host) => {
          for (const n of wanted) await mayUse(n, host);
          return secretStore.resolve(wanted);
        },
        saveSecret: async (secretName, value, host) => {
          await mayUse(secretName, host);
          const rec = await secretStore.get(secretName);
          if (!hostAllowed(host, rec.hosts)) {
            throw new Error(`${secretName} can only take a value from ${rec.hosts.join(', ')}`);
          }
          await secretStore.setValue(secretName, value, job ? 'job' : 'ai');
        },
        allSecrets: () => secretStore.knownValues(),
        signal,
      });
      return JSON.stringify(res, null, 2);
    }
    case 'writeDriveFile': {
      const drive = driveFor(args.drive, true);
      const base = drive.base;
      // Text `content`, or `base64` bytes for a picture, model or any other binary file (drive-write.ts).
      const file = driveWriteArgs(args);
      const cleanPath = file.path;
      const target = fullDriveUrl(base, cleanPath);
      const driveKey = parseDriveUrl(drive.url).hostname;
      const allowed = await permit('modifyDrive:' + driveKey, sender);
      if (!allowed) throw new Error('Write permission denied');
      // Capture the file's pre-write content (or null if it didn't exist) BEFORE
      // overwriting, so the editor can build a per-turn undo Checkpoint. This is
      // the only place that still knows the prior state. A staged write's prior
      // state is the Draft's, which may already hold an earlier edit.
      const staged = await stagesInDraft(base);
      const prior = priorContent(await readBytesOrNull(ctx, target, readOpts(staged)));
      // `draft:true` (remote AI edits) stages into the Drive's Vault-hosted Draft instead of writing
      // the live Drive, so the change is reviewable/publishable (ADR-0012). So does a write while
      // the Drive's own Draft Mode is on.
      // `approvedDrive`: the yes above is the consent for this write (fs-write-guard.ts).
      await fsAPI.writeFile.call(
        { ...ctx, approvedDrive: driveKey },
        target,
        file.binary ? b4a.from(file.data as Uint8Array) : file.data,
        { ...(file.binary ? { encoding: 'binary' } : {}), ...(draftFor(base) ? { draft: true } : {}) }
      );
      // The 'write' event makes an undo Checkpoint, and tells an editor that shows this drive to
      // reload. It names the drive: the user's own AI can write to any of the user's drives.
      if (emitter) {
        emitter.emit('tool', {
          phase: 'write',
          name: 'writeDriveFile',
          drive: base,
          path: cleanPath,
          priorContent: prior,
          draft: staged,
        });
      }
      // The drive keeps which chat wrote the file (ADR-0047).
      if (origin) aiMade.noteDrive(drive.url, origin, { path: cleanPath });
      const where = drive.current ? cleanPath : target;
      // The full URL too, so the answer can link the file (shared/item-links.mjs).
      if (staged) {
        return (
          `Staged ${where} in the drive's Draft. It is not live yet: the user previews the Draft, ` +
          `then publishes or discards it. Reading the file now returns this version. Link: ${target}`
        );
      }
      return `File written successfully to ${where}. Link: ${target}`;
    }
    case 'runLinux': {
      // A shell line in the user's Linux machine (ADR-0050 amendment 1). The catalog offers it only
      // to the turns linuxTurn names, while the machine is on; checked again here. A phone's turn
      // stages its writes in a Draft, so it reads drives only (below).
      if (!catalog?.personal || job || !hasCapability(catalog, 'runLinux')) {
        throw new Error('runLinux is not available here');
      }
      const run = linuxRunArgs(args);
      // A line that only reads (ls, cat, grep, git status, …; command-prefix.ts readOnlyLine) runs
      // without asking, with its drive mounted read-only: it can't change the drive, run another
      // program or reach the network, and the AI reads the user's drives without asking anyway
      // (ADR-0055 §5).
      const readsOnly = readOnlyLine(run.command);
      if (readsOnly) run.write = false;
      const state = await linuxState(sender);
      if (!state) throw new Error('The Linux machine is off. The user turns it on in Settings → Experimental.');
      // The machine it names, or the default one (ADR-0050 amendment 7). The prompt names it when the
      // user has more than one.
      const target = pickLinuxMachine(state.machines, run.machine);
      const shownMachine = state.machines.length > 1 ? target.name : '';
      // The drive the command works in, if any: read-only unless `write`, and only with the user's yes
      // to write that drive.
      let mount: { url: string; cwd: string; key: string; writable: boolean; draft: boolean; title: string } | null =
        null;
      if (run.drive) {
        const drive = driveFor(run.drive, run.write);
        const cwd = mountUrl(drive.base, run.folder);
        const place = driveMount(cwd);
        if ('error' in place) throw new Error(place.error);
        const info: any = await fsAPI.getInfo.call(ctx, drive.base).catch(() => null);
        if (run.write && !info?.writable) {
          throw new Error(`The user can't write to ${drive.base}, so a command can only read it.`);
        }
        // A drive whose changes stage in its Draft (a phone's turn, or the drive's Draft Mode) is
        // mounted as the Draft: the command reads it, and what it writes, any kind of file, stages.
        mount = {
          url: drive.base,
          cwd,
          key: place.key,
          writable: run.write,
          draft: await stagesInDraft(drive.base),
          title: info?.title || drive.base,
        };
      }
      // Every command asks, with the line shown, unless the user allowed, for the rest of this chat,
      // commands like it (the same programs and subcommands, with the same drive access) or every
      // Linux command. Not even then when the machine has internet and the chat read private data.
      const holdsPrivate = !!egress?.holdsPrivate;
      const prefixes = linuxCommandPrefixes(run.command);
      const scope = linuxGrantScope({
        machine: target.id,
        drive: mount?.url,
        write: !!mount?.writable,
        draft: !!mount?.draft,
      });
      if (
        !readsOnly &&
        !runsWithoutAsking({
          chatAllowed: linuxGrants.has(linuxChat),
          commandsAllowed: linuxGrants.covers(linuxChat, scope, prefixes),
          net: target.net,
          holdsPrivate,
        })
      ) {
        const answer = await permit(
          `${LINUX_RUN_PERM}:${++linuxAsks}`,
          sender,
          linuxPromptOpts({
            command: run.command,
            machine: shownMachine,
            drive: mount?.title || '',
            write: !!mount?.writable,
            net: target.net,
            holdsPrivate,
            chat: linuxChat,
            prefixes,
          })
        );
        if (!answer) throw new Error(`The user didn't allow running \`${run.command.slice(0, 200)}\`. Don't run it again; say what you wanted it for.`);
        const grant = linuxGrantOf(answer, prefixes);
        if (grant === 'all') linuxGrants.allow(linuxChat);
        else if (grant === 'commands') linuxGrants.allowCommands(linuxChat, scope, prefixes);
      }
      if (mount?.writable) {
        const allowed = await permit('modifyDrive:' + mount.key, sender);
        if (!allowed) throw new Error('Write permission denied');
      }
      // The machine reaches the drive through the fs facade, as the asking tab would, and writes only
      // with the yes above (fs-write-guard.ts).
      const driveCtx = mount?.writable ? { ...ctx, approvedDrive: mount.key } : ctx;
      const api: any = {};
      for (const fn of ['stat', 'readdir', 'readFile', 'writeFile', 'unlink', 'rmdir', 'rename']) {
        api[fn] = (...a: any[]) => (fsAPI as any)[fn].call(driveCtx, ...a);
      }
      const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
      const output = createOutputBuffer();
      // The paths a staged run changes, each with its bytes before (drive-fs.ts).
      const touched = new Map<string, Uint8Array | null>();
      // What a staged run left in the Draft: a 'write' event per file, as writeDriveFile sends, so the
      // Draft banner and the undo Checkpoint have it. A temporary file made and removed is dropped.
      const reportStaged = async (): Promise<string[]> => {
        if (!mount?.writable || !mount.draft || !touched.size) return [];
        const changes = [];
        for (const [path, prior] of touched) {
          const fileUrl = fullDriveUrl(mount.url, path.split('/').map(encodeURIComponent).join('/'));
          const exists = !!(await fsAPI.stat.call(driveCtx, fileUrl, { draft: true }).catch(() => null));
          const published =
            exists || !!(await fsAPI.stat.call(driveCtx, fileUrl, { draft: false }).catch(() => null));
          changes.push({ path, prior, exists, published });
        }
        const settled = settleStagedRun(changes);
        if (settled.discard.length) {
          await fsAPI.discardDraft.call(driveCtx, mount.url, { paths: settled.discard }).catch(() => {});
        }
        for (const w of settled.written) {
          emitter?.emit('tool', {
            phase: 'write',
            name: 'runLinux',
            drive: mount.url,
            path: w.path,
            priorContent: w.priorContent,
            draft: true,
          });
        }
        return settled.written.map((w) => w.path);
      };
      let result: Awaited<ReturnType<typeof machines.run>>;
      try {
        result = await machines.run({
          command: run.command,
          machine: target.id,
          cwd: mount ? mount.cwd : undefined,
          api: mount ? api : undefined,
          writable: !!mount?.writable,
          draft: !!mount?.draft,
          onChange: mount?.writable && mount.draft ? (path, prior) => touched.set(path, prior) : undefined,
          signal,
          timeoutMs: run.timeoutMs,
          onData(stream, data) {
            output.add(plainText(decoders[stream].decode(data, { stream: true })));
          },
        });
      } catch (err) {
        // What it staged before it failed is still in the Draft.
        await reportStaged().catch(() => {});
        throw err;
      }
      // A run that could change the drive links back to this chat (ADR-0047).
      if (mount?.writable && origin) aiMade.noteDrive(mount.url, origin, {});
      const staged = await reportStaged();
      const text = output.text();
      // A machine too small for the work says so, and how to get more (ADR-0050 amendment 4).
      const hint = shortHint(
        shortOf(text, result),
        target.resources,
        hasCapability(catalog, 'growLinuxMachine'),
        shownMachine
      );
      return (
        (shownMachine ? `Ran on the machine ${target.name}. ` : '') +
        linuxResultText({
          output: text,
          result,
          timeoutMs: run.timeoutMs,
          mounted: mount
            ? { where: result.where || mount.cwd, writable: mount.writable, url: mount.url, draft: mount.draft, staged }
            : null,
        }) + (hint ? `\n${hint}` : '')
      );
    }
    case 'growLinuxMachine': {
      // More memory, processors or disk for the user's Linux machine (ADR-0050 amendment 4), after
      // their yes each time. The terminal's turn has it too, for its `linux` lines.
      if (!catalog?.personal || job || !hasCapability(catalog, 'growLinuxMachine')) {
        throw new Error('growLinuxMachine is not available here');
      }
      const state = await linuxState(sender);
      if (!state) throw new Error('The Linux machine is off. The user turns it on in Settings → Experimental.');
      const target = pickLinuxMachine(state.machines, typeof args?.machine === 'string' ? args.machine : null);
      const shownMachine = state.machines.length > 1 ? target.name : '';
      const req = growRequest(args, target.resources, target.limits);
      const allowed = await permit(`${LINUX_GROW_PERM}:${++linuxAsks}`, sender, growPromptOpts(req, shownMachine));
      if (!allowed) {
        throw new Error(
          "The user didn't let the machine grow. Don't ask again for this; say what the work needed, or find a smaller way."
        );
      }
      await machines.resize(target.id, req.next);
      const after = await machines.status().catch(() => null);
      const busy = !!after?.machines?.find((m) => m.id === target.id)?.running;
      return growResultText(req, { busy, machine: shownMachine });
    }
    case 'createDrive': {
      // A new drive, as the Create Drive dialog makes one (fg/modals/create-drive.js): the user's
      // own AI only, after the user's yes (once a turn), or a Job's `newDrives` grant.
      if (!catalog?.personal || !hasCapability(catalog, 'createDrive')) {
        throw new Error('createDrive is not available here');
      }
      const driveOpts = newDriveOptions(args);
      const allowed = await permit(CREATE_DRIVE_PERM, sender, { title: driveOpts.title });
      if (!allowed) throw new Error("The user didn't allow making a drive");
      const url = await fsAPI.createDrive.call(ctx, { ...driveOpts, prompt: false });
      const base = driveBaseUrl(url);
      // The new drive is the user's and empty: the turn writes it without another prompt.
      (permit as any).allow?.('modifyDrive:' + parseDriveUrl(url).hostname);
      const collaborative =
        driveOpts.collaborative ??
        !!DRIVE_TEMPLATES.find((t) => t.id === driveOpts.template)?.collaborative;
      const made = createdDrive(url, driveOpts, { collaborative, draft: draftFor(base) });
      // The new drive links back to the chat that made it (ADR-0047).
      if (origin) aiMade.noteDrive(url, origin, { made: true });
      // A Job keeps the drive it made with the run (jobEmitter).
      emitter?.emit('tool', { phase: 'drive', name: 'createDrive', drive: made.url, title: made.title });
      return JSON.stringify(made, null, 2);
    }
    case 'saveAsset': {
      // A file into the user's Assets in the turn's Space (ADR-0044): the user's own AI only, after
      // their yes (once a turn). The prompt says when the Space is shared, since everyone in it sees it.
      if (!catalog?.personal || !hasCapability(catalog, 'saveAsset')) {
        throw new Error('saveAsset is not available here');
      }
      const req = assetRequest(args || {});
      // A page from components: a program that draws nothing is sent back before anyone is asked.
      if (req.from === 'openui') {
        const err = programError(req.source);
        if (err) throw new Error(err);
      }
      const assetSpace = isSpaceKey(space) ? space : await vaultApps.spaceKey(ctx);
      const place = await assetsBg.placeFor(assetSpace);
      if (!place.writable) throw new Error('The user can only view this Space, so its Assets can’t be added to');
      const allowed = await permit(ASSETS_PERM, sender, { shared: place.shared, space: vaultApps.spaceNameOf(assetSpace) });
      if (!allowed) throw new Error("The user didn't allow saving to Assets");
      let { name, mime, bytes } = req as any;
      let sourceUrl = '';
      if (req.from === 'openui') {
        bytes = b4a.from(await buildGenUiPage({ title: req.title, source: req.source }));
        sizeCheck(bytes.length);
      } else if (req.from === 'url') {
        const urlp = new URL(req.url);
        if (urlp.protocol === 'hyper:') {
          const v = await fsAPI.readFile.call(ctx, urlp.href, { encoding: 'binary' });
          if (v == null) throw new Error(`File not found: ${urlp.href}`);
          bytes = typeof v === 'string' ? b4a.from(v, 'binary') : b4a.from(v);
          name = nameForUrl(urlp.href, '', req.name);
        } else {
          let res = null;
          let at = urlp;
          // Follow a few redirects, each host checked like fetchUrl's.
          for (let hops = 0; hops < 5; hops++) {
            await egress?.check(at.href, { ask: askToSend({ kind: 'fetch', url: at.href }) });
            res = await nodeTransport({ url: at, method: 'GET', headers: {}, body: null, allowPrivate: false, signal, timeoutMs: 30000, maxBytes: assetsMaxBytes + 1 });
            const loc = res.status >= 300 && res.status < 400 ? res.headers?.location : null;
            if (!loc) break;
            at = new URL(String(loc), at);
            if (at.protocol !== 'http:' && at.protocol !== 'https:') throw new Error('That URL redirects somewhere that isn’t a web page');
          }
          if (!res || res.status < 200 || res.status >= 300) throw new Error(`${at.href} answered ${res?.status || 'nothing'}`);
          bytes = res.body;
          const type = String(res.headers?.['content-type'] || '');
          name = nameForUrl(at.href, type, req.name);
          mime = req.mime || type;
          sourceUrl = urlp.href;
        }
        sizeCheck(bytes.length);
      }
      const saved = await assetsBg.saveForAi(assetSpace, { name, mime, bytes, caption: req.caption, sourceUrl, origin });
      return JSON.stringify(saved, null, 2);
    }
    case 'notify': {
      // A Job's turn only (ADR-0030). jobs.js saves it with the run, and the phone shows it.
      if (!job) throw new Error('notify is only for Jobs');
      if (typeof args?.body !== 'string' || !args.body.trim()) throw new Error('notify needs `body`');
      job.notify?.({ title: args.title, body: args.body });
      return 'The user will get this notification when the Job finishes.';
    }
    case 'setJobCard': {
      // A Job with the `home` grant only (ADR-0048 amendment): its one card, in the Job's Space.
      if (!job?.id || !hasCapability(catalog, name)) throw new Error('setJobCard is only for a Job the user let keep a card on the home page');
      const cardSpace = isSpaceKey(space) ? space : null;
      if (args?.remove === true) {
        const gone = await homeLayout.removeJobCard(cardSpace, job.id);
        return gone ? `Took the card “${gone.title}” off the home page` : 'This Job has no card on the home page';
      }
      if (typeof args?.openui !== 'string' || !args.openui.trim()) throw new Error('setJobCard needs `openui`: the whole card');
      const card = await homeLayout.setJobCard(
        cardSpace,
        { id: job.id, title: job.title },
        { source: args.openui, title: typeof args.title === 'string' ? args.title : undefined, wide: args.wide === true },
        origin
      );
      return JSON.stringify({ id: card.id, title: card.title, ...(card.wide ? { wide: true } : {}), url: HOME_LINK });
    }
    case 'runTerminalCommand': {
      if (!terminalRun || !catalog?.capabilities?.some((c) => c.name === 'runTerminalCommand')) {
        throw new Error('runTerminalCommand is only available in the drive terminal');
      }
      const command = typeof args?.command === 'string' ? args.command.trim() : '';
      if (!command) throw new Error('runTerminalCommand needs a command');
      if (command.length > 4000) throw new Error('That command is too long');
      return await terminalRun(command, signal);
    }
    case 'currentTab': {
      if (!currentTab) throw new Error('currentTab is not available here');
      return JSON.stringify({
        url: tab?.url || null,
        title: tab?.title || null,
        drive: tab?.drive?.url || null,
        // null: unknown (the phone's tab, from the Provider).
        writable: tab?.drive ? tab.drive.writable : false,
        // Writes to this drive stage in its Draft (always, for the phone's tab).
        draft: tab?.drive ? await stagesInDraft(driveBaseUrl(tab.drive.url)) : false,
      });
    }
    case 'readCurrentPage': {
      // `sender` is the relevant webContents in every caller (the tab itself for a content page's
      // own nomad.ai.chat(), or for the shell AI sidebar the tab the user is on when this call
      // runs — see currentTab above) — so this just reads whatever page it has loaded.
      // A remote Bridge turn's catalog omits this capability. If a module calls it anyway,
      // there is no renderer on the synthetic sender.
      if (typeof sender.executeJavaScript !== 'function') {
        throw new Error(
          'Reading the rendered page is not available here — the page is open on another device. ' +
            'Use readDriveFile/listDriveFiles for a Drive, or ask the user to paste what you need.'
        );
      }
      touch(sender, 'read');
      // A long page is read in parts (text-part.mjs): the note after each part says how to read on.
      // The whole text is saved in the chat's scratch space, and later parts come from it.
      const { part, saved } = await readPageText(scratch, {
        url: sender.getURL?.() || '',
        offset: readOffset(args),
        source: 'readCurrentPage',
        load: async () => {
          let text;
          try {
            text = await sender.executeJavaScript(
              'document.body ? document.body.innerText : document.documentElement.outerHTML'
            );
          } catch (err) {
            throw new Error(`Could not read this page's content: ${err.message}`);
          }
          return typeof text === 'string' ? text : '';
        },
      });
      if (!part.text.trim() && !part.offset) return '(This page has no readable text content.)';
      return partText(part, 'readCurrentPage', '', saved);
    }
    case 'screenshotCurrentPage': {
      // Only reached when the catalog includes this capability, which requires the caller to
      // have confirmed via modelInfo that the model accepts images. Returns { text, imageDataUrl },
      // a shape the tool loop turns into a follow-up multimodal user message — most OpenAI-
      // compatible servers don't support image content on a `tool`-role message itself.
      if (typeof sender.capturePage !== 'function') {
        throw new Error('Screenshots are not available for this request');
      }
      touch(sender, 'screenshot');
      let dataUrl;
      let size;
      try {
        let image = await sender.capturePage();
        const { width } = image.getSize();
        const MAX_WIDTH = 1280;
        if (width > MAX_WIDTH) image = image.resize({ width: MAX_WIDTH });
        size = image.getSize();
        dataUrl = image.toDataURL();
      } catch (err) {
        throw new Error(`Could not capture this page: ${err.message}`);
      }
      // clickAt's x and y are pixels in this picture.
      if (pageSession) await pageControl.noteScreenshot(sender, size);
      // The model only ever gets a text description back from a tool call — it has no way to
      // "show" the image itself. Emit it separately so the chat UI can render it for the human,
      // the same way writeDriveFile's 'write' event drives the file-checkpoint UI above.
      if (emitter) {
        emitter.emit('tool', {
          phase: 'screenshot',
          name: 'screenshotCurrentPage',
          imageDataUrl: dataUrl,
        });
      }
      const text = pageSession
        ? `Screenshot captured (attached). It is ${size.width}×${size.height} pixels; clickAt takes x and y in them.`
        : 'Screenshot captured (attached).';
      return { text, imageDataUrl: dataUrl };
    }
    case 'openTab': {
      // The user's own AI only, and only on this Device: a phone turn's tab is on the phone, and
      // the catalog leaves openTab out there (renderer gate). Checked again here.
      if (!catalog?.personal || remote) throw new Error('openTab is not available here');
      const url = openTabUrl(args.url);
      // Opening a page sends its URL to the site. hyper://<one of the user's names>/ is theirs.
      if (url && egress) {
        const host = new URL(url).hostname.toLowerCase();
        const own =
          url.startsWith('hyper://') && names.list(nameSpace).some((r) => String(r.name).toLowerCase() === host);
        await egress.check(url, { ask: askToSend({ kind: 'tab', url }), trusted: own });
      }
      const groupName = openTabGroup(args.group);
      // Next to the tab the user is on, in its window; the focused window when that tab is gone.
      const win =
        tabManager.findContainingWindow(sender) ||
        BrowserWindow.getFocusedWindow() ||
        BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
      if (!win) throw new Error('No Nomad window is open');
      const tabOpts = { setActive: args.background !== true, adjacentActive: true };
      const group = groupName ? tabManager.findOrCreateTabGroup(win, groupName) : null;
      const opened = group
        ? tabManager.createInGroup(win, group.id, url, tabOpts)
        : tabManager.create(win, url, tabOpts);
      const pane = opened?.primaryPane;
      if (!pane) throw new Error('Could not open a tab');
      // A tab the AI opened can be the one it clicks and types in next.
      pageSession?.noteOpened(pane.webContents);
      await waitForLoad(pane.webContents, signal);
      return JSON.stringify({ url: pane.url || url, title: pane.title || null, group: group?.name || null });
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// Wait for a new tab's page to finish loading, for at most 15 seconds. openTab returns either way.
function waitForLoad(wc, signal) {
  if (!wc || wc.isDestroyed?.() || !wc.isLoading?.()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wc.removeListener('did-stop-loading', done);
      signal?.removeEventListener?.('abort', done);
      resolve();
    };
    const timer = setTimeout(done, 15_000);
    wc.on('did-stop-loading', done);
    signal?.addEventListener?.('abort', done);
  });
}

// Resolve the current page's WebMCP tools after a one-time per-origin permission prompt.
// Returns the descriptors search lists. [] when the page has none or the user declines.
// The caller passes null instead on a remote turn, so the page domain stays hidden.
async function resolvePageTools(opts, sender, emitter) {
  if (!opts.usePageTools || !opts.pageToolsWcId || opts.remote) {
    modelContext.trace('resolvePageTools skipped', {
      usePageTools: !!opts.usePageTools,
      wc: opts.pageToolsWcId || null,
      remote: !!opts.remote,
    });
    return [];
  }
  const descriptors = modelContext.getPageToolsForWc(opts.pageToolsWcId);
  modelContext.trace('resolvePageTools', {
    wc: opts.pageToolsWcId,
    found: descriptors.map((t) => t.name),
  });
  if (!descriptors.length) return [];

  const origin = modelContext.getPageToolsOrigin(opts.pageToolsWcId) || 'unknown';
  const permit = opts.requestPermission || permissions.requestPermission;
  let allowed = false;
  try {
    allowed = await permit('webmcpTools:' + origin, sender);
  } catch {
    allowed = false;
  }
  modelContext.trace('webmcpTools permission', { origin, allowed });
  if (!allowed) {
    emitter?.emit('tool', {
      phase: 'note',
      name: 'webmcp',
      summary: 'This page offers tools to the assistant, but access was not granted.',
    });
    return [];
  }

  return descriptors;
}

// Human-readable one-liner describing a tool call, shown live in the sidebar.
// A drive's origin (scheme + key), without any path. `nomad.fs` is URL-first, so
// tool/config reads build a full `hyper://<key>/<path>` and let fsAPI dispatch to
// the right backend (single-writer Hyperdrive vs multi-writer Autobase).
function driveBaseUrl(url) {
  return `hyper://${parseDriveUrl(url).hostname}`;
}

function fullDriveUrl(base, path) {
  if (!path) path = '/';
  return base + (path.startsWith('/') ? path : '/' + path);
}

// A file's bytes, or null when there is none.
async function readBytesOrNull(ctx, url, opts = {}): Promise<Uint8Array | null> {
  try {
    const v = await fsAPI.readFile.call(ctx, url, { ...opts, encoding: 'binary' });
    if (v === null || v === undefined) return null;
    return typeof v === 'string' ? b4a.from(v, 'utf8') : b4a.from(v);
  } catch {
    return null;
  }
}

// Read a Drive file as text via fsAPI (backend-agnostic, with a built-in read
// timeout). Returns null on a missing file or any read failure.
async function readTextOrNull(ctx, url, opts = {}) {
  try {
    const v = await fsAPI.readFile.call(ctx, url, { ...opts, encoding: 'utf8' });
    if (v === null || v === undefined) return null;
    return typeof v === 'string' ? v : b4a.toString(v);
  } catch {
    return null;
  }
}

// The user's Linux machines (bg/machines), when they are on: each one's name, size and whether it
// reaches the internet. The default is the one the asking tab's Space picked, else the computer's
// (ADR-0050 amendment 7).
async function linuxState(sender?: any): Promise<{ machines: LinuxMachineInfo[] } | null> {
  const spaceId = senderSpaceId(sender) ?? null;
  const st = await machines.status({ spaceId }).catch(() => null);
  if (!st || !st.enabled || !st.machines?.length) return null;
  const dflt = st.spaceDefaultId || st.defaultId;
  return {
    machines: st.machines.map((m) => ({
      id: m.id,
      name: m.name,
      isDefault: m.id === dflt,
      net: !!m.net,
      resources: m.resources,
      limits: m.limits,
    })),
  };
}

// Sidebar chats whose user allowed Linux commands for the rest of the chat (linux-run.ts), and a
// number for each ask, so no two share an answer.
const linuxGrants = createChatGrants();
let linuxAsks = 0;

function hasCapability(catalog, name) {
  return !!catalog?.capabilities?.some((c) => c.name === name);
}

// Which secrets this turn may use (ADR-0033): a Job, the ones the user let it use on this computer;
// the sidebar and the phone, the ones the user didn't keep for Jobs only (and each asks first).
// `viaPackage`: the call came from that package's own code, so in a Job a secret the user let the
// package use (for the code it has now, packageMayUse) counts too (ADR-0058 amendment).
async function usableSecrets({ job, viaPackage = null }: { job?: any; viaPackage?: string | null }) {
  if (job) {
    const granted = new Set(job.id ? await secretStore.jobGrants(job.id) : []);
    const hash = viaPackage ? aiPackages.hashOf(viaPackage) : null;
    return (s) => granted.has(s.name) || (!!viaPackage && packageMayUse(s, viaPackage, hash));
  }
  return (s) => !!s.chat;
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const urlp = new URL(url);
    const proto = urlp.protocol === 'https:' ? https : http;
    proto
      .get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => resolve(data));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

// `token` (optional): the ai_access_token setting, sent as `Authorization: Bearer <token>` —
// only ever aimed at the configured AI runtime (never at arbitrary URLs; see fetchText above).
function fetchJson(url, token?) {
  return new Promise((resolve, reject) => {
    const urlp = new URL(url);
    const proto = urlp.protocol === 'https:' ? https : http;
    proto
      .get(url, { headers: aiBridge.authHeaders(token) }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Server returned ${res.statusCode}`));
        }
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            reject(new Error('Invalid JSON response'));
          }
        });
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

// POST a JSON body and parse a JSON response. Used to probe Ollama's `/api/show` for a model's
// `capabilities` (reveals whether it's a reasoning model).
function postJson(url, payload, token?) {
  return new Promise((resolve, reject) => {
    const urlp = new URL(url);
    const body = JSON.stringify(payload);
    const proto = urlp.protocol === 'https:' ? https : http;
    const req = proto.request(
      {
        hostname: urlp.hostname,
        port: urlp.port || (urlp.protocol === 'https:' ? 443 : 80),
        path: urlp.pathname + urlp.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...aiBridge.authHeaders(token),
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Server returned ${res.statusCode}`));
        }
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            reject(new Error('Invalid JSON response'));
          }
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function streamCompletion(baseUrl, model, messages, tools, emitter, signal?, opts: any = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const endpoint = baseUrl.replace(/\/$/, '') + '/chat/completions';
    const urlp = new URL(endpoint);

    // `think:false` asks the runtime to skip its reasoning phase. `think` is Ollama's flag;
    // `chat_template_kwargs.enable_thinking` covers the llama.cpp / vLLM Qwen path. Only sent
    // on an explicit false, so the default body is byte-for-byte unchanged. Local runtimes
    // ignore unknown fields; a strict OpenAI endpoint could 400 (acceptable — local-AI only).
    const noThink = opts.think === false;
    // `reasoning_effort` is the OpenAI-standard knob (also honoured by Ollama / llama.cpp for
    // reasoning models); only sent when thinking is on and the UI picked a level.
    const effort = ['low', 'medium', 'high'].includes(opts.effort) ? opts.effort : null;
    const maxTokens = completionMaxTokens(opts.maxTokens);
    const body = JSON.stringify({
      model,
      messages,
      // Omit `tools` entirely when this turn is a plain completion. Sending `tools: null`
      // makes some servers 400.
      ...(Array.isArray(tools) && tools.length ? { tools } : {}),
      stream: true,
      // `enable_thinking` is the field MTPLX's chat schema actually reads for Qwen.
      // `think` and `chat_template_kwargs` cover Ollama and llama.cpp. All three are
      // sent only when the caller asked to skip reasoning.
      ...(noThink
        ? { think: false, enable_thinking: false, chat_template_kwargs: { enable_thinking: false } }
        : {}),
      ...(!noThink && effort ? { reasoning_effort: effort } : {}),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
    });

    const proto = urlp.protocol === 'https:' ? https : http;
    const req = proto.request(
      {
        hostname: urlp.hostname,
        port: urlp.port || (urlp.protocol === 'https:' ? 443 : 80),
        path: urlp.pathname + urlp.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...aiBridge.authHeaders(opts.token),
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          // Capture the runtime's error body — LM Studio/Ollama return a JSON/text reason (bad
          // model name, template/tool error, etc.) that is far more useful than a bare status code.
          let errBody = '';
          res.on('data', (chunk) => {
            errBody += chunk.toString();
          });
          res.on('end', () =>
            settle(reject, runtimeError(res.statusCode, errBody, tools, !!opts.token))
          );
          res.on('error', () =>
            settle(reject, runtimeError(res.statusCode, errBody, tools, !!opts.token))
          );
          return;
        }

        let buffer = '';
        const toolCallAccum = {};
        let finishReason = null;
        let textContent = '';
        // Tool calls written into the answer as text come out of it as it streams.
        const textCalls =
          Array.isArray(tools) && tools.length && typeof opts.textCall === 'function'
            ? createTextToolCallFilter(opts.textCall)
            : null;
        const addText = (text) => {
          if (!text) return;
          textContent += text;
          emitter.emit('chunk', { text });
        };

        res.on('data', (chunk) => {
          buffer += chunk.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop(); // keep incomplete line

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const data = line.slice(6).trim();
            if (data === '[DONE]') continue;

            let parsed;
            try {
              parsed = JSON.parse(data);
            } catch {
              continue;
            }

            // HTTP 200 can still be a refusal. MTPLX reports out-of-memory as
            // finish_reason "error" plus a top-level error object, then ends the stream.
            const streamErr = completionStreamError(parsed);
            if (streamErr) {
              settle(reject, new Error(streamErr));
              try {
                res.destroy();
              } catch {}
              return;
            }

            const choice = parsed.choices?.[0];
            if (!choice) continue;
            if (choice.finish_reason) finishReason = choice.finish_reason;

            const delta = choice.delta;
            if (!delta) continue;

            // Reasoning tokens arrive on a side channel (`reasoning_content` for Ollama/DeepSeek,
            // `reasoning` for others). Forward them as `reasoning` events — never into textContent,
            // which is the visible answer and the tool-loop's assistant message.
            // Ollama's native field is `thinking`; OpenAI-compat servers use `reasoning` or
            // `reasoning_content`. A thinking model with `think:false` often emits none of these
            // and also leaves `content` empty.
            const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
            if (typeof reasoning === 'string' && reasoning) {
              emitter.emit('reasoning', { text: reasoning });
            }

            if (delta.content) addText(textCalls ? textCalls.push(delta.content) : delta.content);

            if (delta.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index;
                if (!toolCallAccum[idx]) {
                  toolCallAccum[idx] = {
                    id: '',
                    type: 'function',
                    function: { name: '', arguments: '' },
                  };
                }
                if (tc.id) toolCallAccum[idx].id += tc.id;
                if (tc.function?.name) toolCallAccum[idx].function.name += tc.function.name;
                if (tc.function?.arguments)
                  toolCallAccum[idx].function.arguments += tc.function.arguments;
              }
            }
          }
        });

        res.on('end', () => {
          const toolCalls: any[] = Object.values(toolCallAccum);
          if (textCalls) {
            addText(textCalls.end());
            for (const call of textCalls.calls) {
              toolCalls.push({ id: newToolCallId(), type: 'function', function: call });
            }
            if (textCalls.calls.length) {
              console.warn(`[ai] ${textCalls.calls.length} tool call(s) came as text; running them`);
              finishReason = 'tool_calls';
            }
          }
          settle(resolve, { finishReason, toolCalls, textContent });
        });
        res.on('error', (err) => settle(reject, err));
      }
    );

    // Cancellation: destroy the in-flight request so we stop burning inference the moment the
    // consumer (local stream close, or a remote CANCEL frame) aborts. Idempotent via `settled`.
    let settled = false;
    const onAbort = () => {
      try {
        req.destroy();
      } catch {}
      settle(reject, abortError());
    };
    function settle(fn, arg) {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(arg);
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => settle(reject, err));
    req.write(body);
    req.end();
  });
}

// A cancel is a normal, expected stop — not a failure. runChat swallows it and ends the stream
// cleanly rather than emitting an 'error', so the Client sees a graceful halt.
function completionMaxTokens(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.floor(n), 8192);
}

function abortError() {
  const err: any = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

function isAbort(err) {
  return err && (err.name === 'AbortError' || err.message === 'aborted');
}

// Build a human, actionable error from a non-200 AI Runtime response. Pulls the runtime's own
// message out of its JSON/text body, and — when a tool-enabled request fails on a template/role
// error (the classic "this model can't do function-calling" symptom) — adds a concrete next step.
// `hasToken`: whether ai_access_token was set for this request, so a 401/403 says plainly whether
// a token was sent at all rather than leaving that to guesswork (mirrors testConnection's hint).
function runtimeError(status, body, tools, hasToken) {
  let detail = '';
  try {
    const j = JSON.parse(body);
    detail =
      (j && j.error && (j.error.message || (typeof j.error === 'string' ? j.error : ''))) ||
      (j && j.message) ||
      '';
  } catch {
    /* not JSON */
  }
  if (!detail)
    detail = String(body || '')
      .trim()
      .slice(0, 300);

  let msg = `AI Runtime error ${status}` + (detail ? `: ${detail}` : '');
  if (status === 401 || status === 403) {
    msg += hasToken
      ? ' — the access token was sent but rejected; check it on the AI page (nomad://ai/setup).'
      : ' — no access token is set for this runtime (on the AI page, nomad://ai/setup); it may require one.';
  }
  // NOT a bare \brole\b — a plain "messages.N.role" enum-validation error (e.g. an invalid role
  // slipping into history) matches that and wrongly blames tool support instead of the real bug.
  const toolRelated = /tool|function[-_ ]?call|template|jinja/i.test(detail);
  if (tools && tools.length && (toolRelated || status >= 500)) {
    msg +=
      ' — the selected model likely does not support tool-calling. Load a tool-capable model ' +
      '(e.g. Qwen2.5-Instruct, Llama 3.1-Instruct) for reads/writes that use the Drive tools.';
  }
  return new Error(msg);
}

// One search or execute for a program on this machine. The catalog is the focused
// window's active tab, and writes still go through the permission prompt.
// `turn` is set when the call comes from a CLI chat turn (ADR-0021): the call then runs with that
// turn's sender and tool options (its drive, catalog, prompts, tool events and Stop). Without it,
// the caller is another program on this machine, the user's own AI on the focused tab.
export async function callLocalTool(name, args, turn = null) {
  if (name !== 'search' && name !== 'execute') throw new Error(`Unknown tool: ${name}`);
  if (turn) {
    // A CLI runs its own loop, so a message the user sent mid-turn rides on this result. It also
    // decides itself when to stop, so a turn that went round in circles refuses further calls.
    const guard = turn.toolOpts.loopGuard;
    if (guard?.stopped) throw new Error(refusedMessage());
    const loopParent = newToolCallId();
    let result;
    try {
      result = await executeTool(name, args || {}, turn.sender, { ...turn.toolOpts, loopParent });
    } catch (err) {
      guard?.top(loopParent, name, args, `Error: ${err?.message || err}`);
      throw err;
    }
    const seen = guard ? guard.top(loopParent, name, args, result) : null;
    if (seen && seen.verdict !== 'ok') result = withNote(result, repeatNote(seen));
    return withSteer(result, turn.toolOpts.steering, turn.toolOpts.emitter);
  }
  const pane = focusedPane();
  const sender = pane?.webContents;
  if (!sender || (typeof sender.isDestroyed === 'function' && sender.isDestroyed())) {
    throw new Error('No active tab');
  }
  const drive = await resolveActiveDrive(pane);
  if (name === 'execute' && isAgentHostApp(pane.url)) {
    const ok = await callAgentHost(
      pane,
      'window.__nomadAiHost && window.__nomadAiHost.prepareForAgentRun ? window.__nomadAiHost.prepareForAgentRun() : true'
    );
    if (ok === false) throw new Error('Save your changes before running the assistant.');
  }
  const emitter = new EventEmitter();
  emitter.on('tool', (event) => {
    if (event?.phase === 'write') notifyAgentHostOfWrite(pane, event.drive, event.path);
  });
  const pageListed = await resolvePageTools(
    { usePageTools: true, pageToolsWcId: sender.id },
    sender,
    emitter
  );
  const catalog = buildCatalog({
    allowWrite: drive.url ? drive.writable : true,
    allowVision: true,
    remote: false,
    pageTools: pageListed,
    // A program on this machine driving the user's browser is the user's own AI (loopback only).
    personal: true,
    memory: await aiMemory.isEnabled(),
    // runLinux and growLinuxMachine, while the user's Linux machine is on (ADR-0050 amendments 1, 4).
    ...((await linuxState(sender)) ? { linux: true, linuxGrow: true } : {}),
    skills: aiSkills.enabledList(),
    packages: aiPackages.list(),
    names: names.list(await vaultApps.spaceKey({ sender }).catch(() => null)).filter((r) => !r.hidden),
  });
  // The tab's site menu says another program used the page (ui/page-access.ts).
  const access = openAccessTurn({ stage: 'outside' }, null);
  try {
    return await executeTool(name, args || {}, sender, {
      driveUrl: drive.url || undefined,
      emitter,
      pageToolsWcId: sender.id,
      catalog,
      // What it makes says another program did it (ADR-0047).
      origin: { stage: 'outside' },
      pageAccess: access,
      // execute's `doing`, for the site menu's line under the program.
      activity: { doing: '' },
    });
  } finally {
    access.end();
  }
}

// The port the loopback MCP listens on, once it does. A CLI turn sends its calls here; with no
// listener (NOMAD_MCP=0, or the port was taken) the CLI gets no Nomad tools.
let mcpPort = null;

function bootLocalhostMcp() {
  if (process.env.NOMAD_MCP === '0') return;
  const fromEnv = Number(process.env.NOMAD_MCP_PORT);
  const server = startLocalhostMcp({
    port: Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : undefined,
    callTool: (name, args, turn) => callLocalTool(name, args, turn),
  });
  server.on('listening', () => {
    const addr = server.address();
    mcpPort = addr && typeof addr === 'object' ? addr.port : null;
  });
}

if (app.isReady()) bootLocalhostMcp();
else app.whenReady().then(bootLocalhostMcp);

// Secret values are read in at start, so tool output is redacted from the first turn (ADR-0033).
app.whenReady().then(() => secretStore.load().catch(() => {}));

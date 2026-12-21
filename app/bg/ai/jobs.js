// AI Jobs (ADR-0030): prompts the user's AI runs by itself, on a schedule or by hand, whose result can
// notify the user's phone. Jobs and their runs are Vault records (shared/jobs.mjs), so the phone lists
// them and notifies when a new run says to. This module keeps them in memory, as ui/mods.ts does,
// runs the ones this Device owns when they're due, and saves each run.
//
// - A Job runs on its schedule only on the Device it names (`device`), so two desktops never both
//   run it. Any Device with an AI Runtime runs one by hand (runNow: My Library, the AI, or the
//   phone over the AI Bridge).
// - One run at a time. A run is a turn on the `job` stage (ai.ts runJobTurn): the user's own AI,
//   reading only, with nobody to ask. With nobody watching it, it is stopped after the Job's time
//   limit (shared/jobs.mjs timeLimitOf, 30 minutes unless the Job says otherwise). While someone
//   watches it in the AI Sidebar (job-chat.js), it has no limit: they stop it. When the last one
//   stops watching, the limit starts again from then.
// - A run can open web pages on the sites the Job was given (ADR-0038). Run with me (`watch`) runs
//   it in a tab the user watches, asks them for the sites it needs, and saves each yes on the Job.
// - A Job from someone else's drive runs its copy. When a run sees a newer version in the drive,
//   the Job notes it (`source.changed`) and My Library offers it; nothing changes until the user
//   takes it.
// - A time missed while the computer slept runs once when it wakes (shared/jobs.mjs dueAt).
// - Each Job keeps its newest KEEP_HISTORY runs as its history, the newest KEEP_RUNS with their
//   whole answer (shared/jobs.mjs afterRun). The user can clear it (clearRuns).
//
// - A Job can post each run where the user said (`postTo`: one of their AI chats, a channel of a
//   shared Space's chat; job-posts.ts). It posts once the run is saved (shared/jobs.mjs postsRun).
//
// The turn itself is passed in by setup() ({ runTurn }), as auto-names takes completeText, so this
// module doesn't import ai.ts (which imports this one through ai-vault.ts). So is `postRun`.

import { powerMonitor } from 'electron';
import { EventEmitter } from 'events';
import b4a from 'b4a';
import * as vault from '../hyper/vault';
import * as spaceLibrary from '../hyper/space-library';
import * as logLib from '../logger';
import * as jl from '../../../shared/jobs.mjs';
import * as secretStore from './secret-store';
import * as homeLayout from '../ui/home-layout';

const logger = logLib.get().child({ category: 'ai', subcategory: 'jobs' });

const TICK_MS = 30_000;

// Emits 'changed' when a Job or a run changes, here or on another Device, and when a run starts.
export const events = new EventEmitter();

let runTurn = null;
/** @type {null | ((job: any, run: any, prevRun: any) => Promise<any>)} */
let postRun = null;
let jobs = new Map(); // id -> record
let runs = new Map(); // jobId -> runs, newest first
let watchedBase = null;
let refreshTimer = null;
/** @type {Promise<any>} */
let writes = Promise.resolve(); // Job edits, one at a time, each on the latest record
const queue = []; // { id, trigger }
const running = new Map(); // jobId -> AbortController
// When this Device last started each Job, so a run it couldn't save (a Vault it can't write yet)
// isn't started again on every tick.
const attempted = new Map(); // jobId -> ISO time
let draining = false;

/** @param {{ runTurn: (job: any, opts: { signal: AbortSignal, notify: (n: any) => void, trigger: string, lastRun: any, changes: any[], needs: any[], watch: any, onGrant: (writes: any) => Promise<any>, chat: { id: string | null }, outcome: { stopped: boolean }, onWatch: (watching: boolean) => void }) => Promise<{ output: string, sourceHash?: string | null }>, postRun?: (job: any, run: any, prevRun: any) => Promise<any> }} opts */
export function setup(opts) {
  runTurn = opts.runTurn;
  postRun = opts.postRun || null;
  refresh();
  vault.events.on('changed', () => refresh());
  setInterval(tick, TICK_MS).unref?.();
  // A laptop that slept through a Job's time runs it when it wakes.
  try {
    powerMonitor.on('resume', () => setTimeout(tick, 5000));
  } catch {}
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 300);
}

export async function refresh() {
  let sess = null;
  try {
    sess = await vault.getVault();
  } catch {
    return;
  }
  if (sess && sess.base !== watchedBase) {
    if (watchedBase) watchedBase.removeListener('update', scheduleRefresh);
    watchedBase = sess.base;
    watchedBase.on('update', scheduleRefresh);
  }
  if (!sess) return;
  const [jobRecs, runRecs, requests] = await Promise.all([
    vault.listAppRecords(jl.JOBS_PREFIX),
    vault.listAppRecords(jl.RUNS_PREFIX),
    vault.listAppRecords(jl.REQUESTS_PREFIX),
  ]);
  const nextJobs = new Map(jobRecs.filter(jl.isJob).map((j) => [j.id, j]));
  const nextRuns = new Map();
  for (const r of jl.sortRuns(runRecs)) {
    if (!nextRuns.has(r.jobId)) nextRuns.set(r.jobId, []);
    nextRuns.get(r.jobId).push(r);
  }
  const stamp = (m, f) => [...m].map(([k, v]) => k + ':' + f(v)).join();
  const same =
    stamp(nextJobs, (j) => j.updatedAt) === stamp(jobs, (j) => j.updatedAt) &&
    stamp(nextRuns, (r) => r.length + r[0].id) === stamp(runs, (r) => r.length + r[0].id);
  jobs = nextJobs;
  runs = nextRuns;
  if (!same) events.emit('changed');
  takeRequests(requests.filter(jl.isRequest));
  tick();
}

// "Run it now" from another Device (the phone's Jobs screen): this Device runs the Jobs it owns,
// and deletes the request so it runs once.
const handled = new Set(); // jobId + requestedAt, until the delete lands
async function takeRequests(requests) {
  if (!requests.length || !runTurn) return;
  const key = await ownKey().catch(() => null);
  for (const req of requests) {
    const job = jobs.get(req.jobId);
    if (!job || job.device !== key) continue; // its own Device runs it
    const mark = req.jobId + ' ' + req.requestedAt;
    if (handled.has(mark)) continue;
    handled.add(mark);
    try {
      await vault.delAppRecord(jl.requestPath(req.jobId));
    } catch (err) {
      logger.warn('Could not take a Job request', { id: req.jobId, error: err?.message });
      continue;
    }
    enqueue(job.id, 'manual');
  }
}

// This Device's key in the Vault, or null without one.
async function ownKey() {
  const sess = await vault.getVault();
  return sess?.base?.local?.key ? b4a.toString(sess.base.local.key, 'hex') : null;
}

// Data
// =

// Every Job, A to Z, with its newest run, when it next runs, and whether it is running here now
// or waiting here to run (`queued`: another Job's run is going on).
export function list() {
  return jl.jobsWithRuns([...jobs.values()], [...runs.values()].flat()).map((j) => ({
    ...j,
    running: running.has(j.id),
    queued: !running.has(j.id) && queue.some((q) => q.id === j.id),
  }));
}

export function get(id) {
  return jobs.get(id) || null;
}

// A Job's runs, newest first.
export function runsOf(id) {
  return runs.get(id) || [];
}

// Every Job's runs, from all of the user's Devices: what bg/ui/desktop-notifications.js notifies of.
export function allRuns() {
  return [...runs.values()].flat();
}

export { ownKey };

// Save a Job: a new one (no id) or changes to one. Fields left out keep their values. A new Job
// runs on this Device and reads the Reader of `space`; `runHere` moves a Job's schedule to this
// Device.
// `source` is what job-source.ts read from a drive (shared/jobs.mjs makeSource), null to drop it.
// `writes` is what the Job may change (shared/jobs.mjs normalizeWrites), null for nothing.
// `postTo` is where its runs are posted (shared/jobs.mjs normalizePostTo), null for nowhere.
/** @param {{ id?: string, title?: string, prompt?: string, source?: any, writes?: any, postTo?: any, schedule?: any, notify?: string, audience?: string, timeLimit?: number | null, enabled?: boolean, space?: string, runHere?: boolean }} fields */
export function save(fields) {
  const run = writes.then(async () => {
    const { runHere, ...rest } = fields;
    const prev = rest.id ? jobs.get(rest.id) : null;
    if (rest.id && !prev) throw new Error('No Job with that id');
    await vault.ensureVault();
    const device = !prev || runHere ? await ownKey() : undefined;
    const rec = jl.makeJob({ ...rest, id: prev?.id || jl.newJobId(), device }, prev);
    await vault.putAppRecord(jl.jobPath(rec.id), rec);
    jobs.set(rec.id, rec);
    // A Job that may no longer keep a card on the home page takes it off (ADR-0048 amendment).
    if (prev?.writes?.home && !rec.writes?.home) await dropCard(prev);
    events.emit('changed');
    return rec;
  });
  writes = run.catch(() => {});
  return run;
}

// Delete a Job and its runs. A run in progress is stopped.
export function remove(id) {
  const run = writes.then(async () => {
    running.get(id)?.abort('deleted');
    for (const r of runsOf(id)) await vault.delAppRecord(jl.runPath(id, r.id)).catch(() => {});
    if (await vault.readAppRecord(jl.requestPath(id)).catch(() => null)) {
      await vault.delAppRecord(jl.requestPath(id)).catch(() => {});
    }
    await vault.delAppRecord(jl.jobPath(id));
    // The secrets this Job could use on this computer (ADR-0033) stop being its.
    await secretStore.dropJob(id).catch(() => {});
    // Its card on the home page too, if it kept one.
    if (jobs.get(id)) await dropCard(jobs.get(id));
    jobs.delete(id);
    runs.delete(id);
    events.emit('changed');
  });
  writes = run.catch(() => {});
  return run;
}

// A Job's card on the home page of its Space, taken off. Never fails the edit that asked.
async function dropCard(job) {
  await homeLayout.removeJobCard(job.space || null, job.id).catch((err) => {
    logger.warn('Could not take a Job’s card off the home page', { id: job.id, error: err?.message });
  });
}

// Clear a Job's history: delete every saved run, on every Device. The Job notes when its last run
// was, so its schedule doesn't run it again early (shared/jobs.mjs clearHistory).
export function clearRuns(id) {
  const run = writes.then(async () => {
    const job = jobs.get(id);
    if (!job) throw new Error('No Job with that id');
    // Every saved run, not only the ones this Device has seen yet.
    const saved = await vault.listAppRecords(jl.runsPrefix(id)).catch(() => []);
    const { job: rec, remove } = jl.clearHistory(job, [...saved, ...runsOf(id)]);
    const seen = new Set();
    for (const r of remove) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      await vault.delAppRecord(jl.runPath(id, r.id)).catch(() => {});
    }
    await vault.putAppRecord(jl.jobPath(id), rec);
    jobs.set(id, rec);
    runs.delete(id);
    events.emit('changed');
    return seen.size;
  });
  writes = run.catch(() => {});
  return run;
}

// Running
// =

// Run a Job now, on this Device, after any run already going. Resolves once it is queued.
// `watch` is the user's window for Run with me (ADR-0038): the run's page opens in a tab there, and
// each site it reaches asks the user, whose yes is saved on the Job.
export function runNow(id, { watch = null } = {}) {
  if (!jobs.has(id)) throw new Error('No Job with that id');
  if (watch && running.has(id)) throw new Error('This Job is running now. Try again when it’s done.');
  enqueue(id, 'manual', watch);
}

// Stop a Job's run (the Jobs page's Stop): the one going on now ends, its chat says it was stopped
// and its record says so (not a failure). A run still waiting in line is dropped. false when
// neither.
export function stop(id) {
  const controller = running.get(id);
  if (controller) {
    if (!controller.signal.aborted) controller.abort('stopped');
    return true;
  }
  const i = queue.findIndex((q) => q.id === id);
  if (i < 0) return false;
  queue.splice(i, 1);
  events.emit('changed');
  return true;
}

// The user let a Job use another site, or another click, on a run they watched (ADR-0038): save
// its writes with that grant, on the latest record.
export function grantPages(id, nextWrites) {
  const run = writes.then(async () => {
    const prev = jobs.get(id);
    if (!prev) return null;
    // Only the page grants change: anything else the record says now stays.
    const merged = jl.normalizeWrites({ ...prev.writes, pages: nextWrites?.pages || [] });
    const rec = jl.makeJob({ writes: merged }, prev);
    await vault.putAppRecord(jl.jobPath(id), rec);
    jobs.set(id, rec);
    events.emit('changed');
    return rec;
  });
  writes = run.catch(() => {});
  return run;
}

async function tick() {
  if (!runTurn || !jobs.size) return;
  let key;
  try {
    key = await ownKey();
  } catch {
    return;
  }
  if (!key) return;
  const now = new Date();
  for (const job of jobs.values()) {
    if (job.device !== key) continue;
    const last = [runsOf(job.id)[0]?.startedAt, attempted.get(job.id)].filter(Boolean).sort().pop();
    if (jl.isDue(job, last, now)) enqueue(job.id, 'schedule');
  }
}

function enqueue(id, trigger, watch = null) {
  if (running.has(id)) return;
  const queued = queue.find((q) => q.id === id);
  if (queued) {
    // Run with me on a Job already waiting: that run is the one the user watches.
    if (watch) queued.watch = watch;
    return;
  }
  queue.push({ id, trigger, watch });
  events.emit('changed');
  drain();
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const { id, trigger, watch } = queue.shift();
      const job = jobs.get(id);
      if (job) await runOne(job, trigger, watch);
    }
  } finally {
    draining = false;
  }
}

async function runOne(job, trigger, watch = null) {
  const controller = new AbortController();
  // The time limit runs while nobody watches. Someone watching (Run with me opens its chat at once)
  // holds it off; when the last one goes, it counts from then.
  const limitMs = jl.timeLimitOf(job) * 60_000;
  let timer = null;
  let ended = false;
  const arm = () => {
    clearTimeout(timer);
    timer = ended || controller.signal.aborted ? null : setTimeout(() => controller.abort('timeout'), limitMs);
  };
  const onWatch = (watching) => {
    if (ended) return;
    if (watching) {
      clearTimeout(timer);
      timer = null;
    } else if (!timer) arm();
  };
  arm();
  running.set(job.id, controller);
  events.emit('changed');
  const startedAt = new Date();
  attempted.set(job.id, startedAt.toISOString());
  // The Job's runs before this one: the newest says whether the last run failed too.
  const prevRun = runsOf(job.id)[0] || null;
  let notified = null;
  let output = '';
  let error = null;
  const changes = [];
  const needs = [];
  const chat = { id: null }; // the run's chat in the AI Sidebar, when someone watched it
  const outcome = { stopped: false }; // the user stopped it from its chat or its page
  logger.info('Running a Job', { id: job.id, trigger, watched: !!watch });
  try {
    if (!runTurn) throw new Error('The AI isn’t ready yet');
    const res = await runTurn(job, {
      signal: controller.signal,
      notify: (n) => {
        notified = jl.makeNotification(n, job.title);
      },
      trigger,
      lastRun: prevRun,
      changes,
      needs,
      watch,
      onGrant: (w) => grantPages(job.id, w),
      chat,
      outcome,
      onWatch,
    });
    output = res?.output || '';
    if (res?.sourceHash) noteSourceChange(job.id, res.sourceHash);
  } catch (err) {
    error = err?.message || String(err);
  } finally {
    ended = true;
    clearTimeout(timer);
    running.delete(job.id);
  }
  const reason = controller.signal.aborted ? controller.signal.reason : null;
  // Stopped by the user, here or in its chat or page: not a failure, whatever the turn threw as it
  // ended.
  const stopped = reason === 'stopped' || (outcome.stopped && reason !== 'timeout');
  if (stopped) error = null;
  else if (reason === 'timeout') {
    error = `The Job ran longer than its time limit (${jl.describeTimeLimit(jl.timeLimitOf(job))}) with nobody watching, so it was stopped. Give it more time in My Library → Jobs, or watch it run (Run with me), which has no limit.`;
  }
  // Deleted while it ran: nothing to save.
  if (!jobs.has(job.id)) return;
  const status = error ? 'error' : 'ok';
  const run = jl.makeRun({
    id: jl.newRunId(startedAt),
    job,
    device: await ownKey().catch(() => null),
    trigger,
    startedAt,
    finishedAt: new Date(),
    status,
    output,
    error,
    notification: jl.finalNotification(job, { status, output, error, notified, prevRun, stopped }),
    changes,
    needs,
    chat: chat.id,
    stopped,
  });
  if (error) logger.warn('A Job failed', { id: job.id, error });
  try {
    await vault.putAppRecord(jl.runPath(job.id, run.id), run);
    const { keep, trim, prune } = jl.afterRun([run, ...runsOf(job.id)]);
    for (const old of prune) await vault.delAppRecord(jl.runPath(job.id, old.id)).catch(() => {});
    for (const r of trim) await vault.putAppRecord(jl.runPath(job.id, r.id), r).catch(() => {});
    runs.set(job.id, keep);
  } catch (err) {
    logger.warn('Could not save a Job’s run', { id: job.id, error: err?.message });
  }
  // Where the user told the Job to post (an AI chat, a Space's channel). The Job as it is now, so
  // a place the user took away while it ran gets nothing.
  if (postRun && jobs.get(job.id)?.postTo) {
    await postRun(jobs.get(job.id), run, prevRun).catch((err) =>
      logger.warn('Could not post a Job’s run', { id: job.id, error: err?.message })
    );
  }
  // A Job that notifies its shared Space tells everyone in it, too.
  const shared = jl.spaceNotification(job, run);
  if (shared) {
    spaceLibrary
      .postNotice(job.space, { title: shared.title, body: shared.body, jobId: job.id })
      .catch((err) => logger.warn('Could not notify the Space', { id: job.id, error: err?.message }));
  }
  events.emit('changed');
}

// Someone else's drive has a newer version of a Job's source than its copy: note it on the Job, once.
function noteSourceChange(id, hash) {
  writes = writes
    .then(async () => {
      const job = jobs.get(id);
      const source = jl.noteSourceChange(job?.source, hash);
      if (!source) return;
      const rec = { ...job, source, updatedAt: new Date().toISOString() };
      await vault.putAppRecord(jl.jobPath(id), rec);
      jobs.set(id, rec);
      events.emit('changed');
    })
    .catch((err) => logger.warn('Could not note a Job’s newer source', { id, error: err?.message }));
}

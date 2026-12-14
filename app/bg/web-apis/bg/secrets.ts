//
// Internal web API: nomad.secrets — My Library → Secrets (ADR-0033). Available only to nomad://
// pages, and its writes only to nomad://library. A value goes in through save() and never comes back
// out: the AI's httpRequest (ai.ts) and the drive terminal's `http` command (request(), below) are
// the only readers, and both send it in the main process and take it back out of what returns.

import { EventEmitter } from 'events';
import * as secretStore from '../../ai/secret-store';
import * as jobs from '../../ai/jobs';
import * as aiPackages from '../../ai/packages';
import { packageGrantState } from '../../ai/secrets.mjs';
import { packageSecrets } from '../../../../shared/ai-packages.mjs';
import { runHttpRequest } from '../../ai/http-request.mjs';

function assertLibrary(ctx) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!/^nomad:\/\/library\//.test(url)) throw new Error('Only My Library can change secrets');
}

function assertTerminal(ctx) {
  const url = ctx?.sender?.getURL?.() || '';
  if (!/^nomad:\/\/webterm\//.test(url)) throw new Error('Only the drive terminal sends requests with secrets');
}

// The packages a secret is used in (ADR-0058 amendment), for its card and editor.
function packageUse(secret: any) {
  const granted = new Set((secret.packages || []).map((g: any) => g.name));
  return aiPackages
    .list()
    .map((p: any) => ({ p, uses: packageSecrets(p).includes(secret.name) }))
    .filter(({ p, uses }) => uses || granted.has(p.name))
    .map(({ p, uses }) => ({
      name: p.name,
      description: p.description,
      uses,
      jobs: packageGrantState(secret, p.name, aiPackages.codeHash(p)),
    }));
}

export default {
  async getStatus() {
    return secretStore.encryptionStatus();
  },

  async list() {
    return {
      // Each secret with `inPackages`: the packages whose code names it, and any the user let use it
      // whose code no longer does, each with `uses` and its Job grant (allowed, changed, or null).
      secrets: (await secretStore.list()).map((s: any) => ({ ...s, inPackages: packageUse(s) })),
      jobs: jobs.list().map((j) => ({ id: j.id, title: j.title })),
    };
  },

  async save(fields) {
    assertLibrary(this);
    const f = fields || {};
    return secretStore.save({
      name: f.name,
      create: !!f.create,
      ...(f.note !== undefined ? { note: f.note } : {}),
      ...(f.hosts !== undefined ? { hosts: f.hosts } : {}),
      ...(f.inject !== undefined ? { inject: f.inject } : {}),
      ...(f.chat !== undefined ? { chat: f.chat } : {}),
      ...(typeof f.value === 'string' ? { value: f.value } : {}),
    });
  },

  async remove(name) {
    assertLibrary(this);
    await secretStore.remove(String(name || ''));
  },

  async setJobGrant(name, jobId, allowed) {
    assertLibrary(this);
    if (!jobs.get(jobId)) throw new Error('No Job with that id');
    await secretStore.setJobGrant(String(name || ''), jobId, !!allowed);
  },

  // Let a package's own code use the secret in Jobs, for the code it has now; or stop it.
  async setPackageGrant(name, pkg, allowed) {
    assertLibrary(this);
    const p = aiPackages.get(String(pkg || ''));
    if (!p) throw new Error('No package with that name');
    await secretStore.setPackageGrant(String(name || ''), p.name, allowed ? aiPackages.codeHash(p) : null);
  },

  // The drive terminal's `http` command (app/lib/terminal-tools.ts): one request the user typed, with
  // the secrets it names added where each is set to go, only to that secret's hosts, and every
  // value taken back out of the response. Same rules as the AI's httpRequest (loopback never, the
  // user's own network only with a secret for that host), without saveToSecret.
  async request(args) {
    assertTerminal(this);
    const a = args && typeof args === 'object' ? args : {};
    return runHttpRequest(
      {
        method: a.method,
        url: a.url,
        headers: a.headers,
        secrets: a.secrets,
        ...(a.body != null ? { body: a.body } : {}),
        ...(a.json !== undefined ? { json: a.json } : {}),
        ...(a.form != null ? { form: a.form } : {}),
      },
      {
        resolveSecrets: (names) => secretStore.resolve(names),
        allSecrets: () => secretStore.knownValues(),
      }
    );
  },

  watch() {
    const emitter: any = new EventEmitter();
    const changed = () => emitter.emit('changed', {});
    secretStore.events.on('changed', changed);
    jobs.events.on('changed', changed);
    aiPackages.events.on('changed', changed);
    emitter.close = () => {
      secretStore.events.removeListener('changed', changed);
      jobs.events.removeListener('changed', changed);
      aiPackages.events.removeListener('changed', changed);
    };
    return emitter;
  },
};

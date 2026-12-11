// `http [METHOD] URL [ITEM…]`: one HTTP request, in HTTPie's syntax (app/lib/terminal-tools.ts has the
// rules). `--secret NAME` adds a saved secret (My Library → Secrets, ADR-0033): the main process
// puts its value where the user set it to go, only on its hosts, and takes every value back out of
// the response (nomad.secrets.request). This page never holds one.

import { html } from 'nomad://app-stdlib/vendor/lit-element/lit-element.js';
import {
  httpCommand,
  requestLines,
  responseLines,
  responseBody,
  linesText,
  jsonTokens,
  isJsonResponse,
} from '../lib/terminal-tools.build.js';

// A test seam: `nomad` is frozen in the page.
export const HttpAPI = { api: () => nomad.secrets };

const SECRETS = 'nomad://library/secrets';

function bodyLine(text, json) {
  if (!json) return text;
  return jsonTokens(text).map((t) => (t.t === 'space' || t.t === 'punct' ? t.v : html`<span class="j-${t.t}">${t.v}</span>`));
}

function renderLines(lines, { json = false } = {}) {
  return html`<pre class="http-out">${lines.map((l, i) => {
    const nl = i < lines.length - 1 ? '\n' : '';
    switch (l.kind) {
      case 'request':
        return html`<span class="h-request">${l.text}</span>${nl}`;
      case 'status':
        return html`<span class=${l.ok ? 'h-status' : 'h-status bad'}>${l.text}</span>${nl}`;
      case 'header':
        return html`<span class="h-name">${l.name}</span>: <span class="h-value">${l.value}</span>${nl}`;
      case 'note':
        return html`<span class="faint">${l.text}</span>${nl}`;
      case 'body':
        return html`${bodyLine(l.text, json)}${nl}`;
      default:
        return nl;
    }
  })}</pre>`;
}

export async function http(opts = {}, rest = '') {
  const line = String(rest || '').trim();
  if (!line || line === '--help') {
    const err = new Error('Which address? http [METHOD] {url} [items…]');
    err.tip = html`<a class="link" data-run="help http">help http</a> shows how to write a request`;
    throw err;
  }
  const { request, print, offline } = httpCommand(line);

  const sent = requestLines(request, print.replace(/[hb]/g, ''));
  if (offline) {
    return { toText: () => linesText(sent), toHTML: () => renderLines(sent, { json: request.json !== undefined }) };
  }

  let res;
  try {
    res = await HttpAPI.api().request(request);
  } catch (e) {
    const msg = String((e && e.message) || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
    // An address without a scheme is https://; a server that only speaks http answers garbage.
    if (/WRONG_VERSION_NUMBER|EPROTO|ERR_SSL/i.test(msg) && request.url && request.url.startsWith('https://') && !/https:\/\//i.test(line)) {
      const host = new URL(request.url).host;
      const err = new Error(`${host} didn't answer over https`);
      err.tip = html`If it only speaks http, write
        <a class="link" data-fill=${'http ' + line.replace(host, 'http://' + host)}>http://${host}</a>. A secret sent there isn't encrypted.`;
      throw err;
    }
    const err = new Error(msg);
    if (/secret/i.test(msg)) err.tip = html`Your secrets are in <a class="link" href=${SECRETS} target="_blank">My Library → Secrets</a>`;
    throw err;
  }
  const got = responseLines(res, print.replace(/[HB]/g, ''));
  const all = [...sent, ...got];
  const json = isJsonResponse(res);
  return {
    // For the AI and the screen: what's shown. Written to a file (`> out.json`): the body alone, as
    // HTTPie does when its output isn't a terminal.
    toText: () => linesText(all),
    toFile: () => responseBody(res),
    toHTML: () => html`${sent.length ? renderLines(sent, { json: request.json !== undefined }) : ''}${renderLines(got, { json })}`,
  };
}

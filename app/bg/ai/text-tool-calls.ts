// Tool calls a model wrote as text.
//
// A local model is offered search and execute as real tools (MODEL_TOOLS), and its runtime is
// meant to turn the call the model writes into `tool_calls` on the stream. Some don't: a Qwen
// model on a runtime whose parser misses its format streams the call as plain text, and the user
// saw it in the answer (Dec 2026):
//
//   <tool_call>
//   <function=listDriveFiles>
//   <parameter=path>
//   /
//   </parameter>
//   </function>
//   </tool_call>
//
// This reads those calls out of the answer as it streams: Qwen's XML form, and the Hermes JSON form
// (`<tool_call>{"name": …, "arguments": {…}}</tool_call>`). A call to search or execute runs as
// itself; a call to a capability the turn has (the model called listDriveFiles as if it were a
// tool) runs as the execute module that calls it, so it passes the same checks and prompts. A call
// to anything else stays in the answer as the model wrote it: nothing runs that the turn didn't
// offer.

import { capabilityCode, MODEL_TOOLS } from './search-execute.mjs';

/** One call as the model wrote it. XML values are strings; JSON ones arrive parsed. */
export type TextCall = { name: string; args: Record<string, unknown> };

/** A call to run, as the stream's tool_calls carry it. */
export type ResolvedCall = { name: string; arguments: string };

/** What the turn offers: its capabilities, with their input schemas. */
export type TextToolCatalog = { capabilities: { name: string; inputSchema?: any }[] };

type Resolve = (call: TextCall) => ResolvedCall | null;

const OPENERS = ['<tool_call>', '<function='];
const CLOSER: Record<string, string> = { '<tool_call>': '</tool_call>', '<function=': '</function>' };
// A block that never closes is the model's text after all, past this many characters.
const MAX_BLOCK = 200_000;

// `functions.listDriveFiles` and `nomad.listDriveFiles` name the same thing.
function bareName(name: string): string {
  return name.trim().replace(/^(?:functions|nomad)\./, '');
}

// A value with the one newline the format puts on each side of it taken off.
function trimValue(value: string): string {
  return value.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
}

// <function=NAME> <parameter=KEY> VALUE </parameter> … </function>
function parseXmlCall(block: string): TextCall | null {
  const fn = /<function=([^>\s]+)\s*>([\s\S]*?)(?:<\/function>|$)/.exec(block);
  if (!fn) return null;
  const args: Record<string, unknown> = {};
  const param = /<parameter=([^>\s]+)\s*>([\s\S]*?)(?:<\/parameter>|(?=<parameter=)|(?=<\/function>)|$)/g;
  let m: RegExpExecArray | null;
  while ((m = param.exec(fn[2]))) args[m[1]] = trimValue(m[2]);
  return { name: bareName(fn[1]), args };
}

// {"name": …, "arguments": {…}} (or "parameters"; arguments may be a JSON string).
function parseJsonCall(text: string): TextCall | null {
  let value: any;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fn = value.function && typeof value.function === 'object' ? value.function : value;
  if (typeof fn.name !== 'string' || !fn.name.trim()) return null;
  let args = fn.arguments ?? fn.parameters ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args || '{}');
    } catch {
      return null;
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  return { name: bareName(fn.name), args };
}

/** The calls in one block (`<tool_call>…</tool_call>` or `<function=…>…</function>`), or null. */
export function parseTextToolCall(block: string): TextCall | null {
  const inner = block
    .replace(/^\s*<tool_call>/, '')
    .replace(/<\/tool_call>\s*$/, '')
    .trim();
  if (inner.startsWith('<function=')) return parseXmlCall(inner);
  // Some models fence the JSON.
  const json = inner.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
  return parseJsonCall(json);
}

// An XML value for a field whose schema says it is a string stays a string ("2024" is a drive
// name, not a number). Anything else is read as JSON when it is JSON.
function coerce(value: unknown, schema: any): unknown {
  if (typeof value !== 'string') return value;
  const types = new Set<string>(
    [schema?.type, ...(Array.isArray(schema?.anyOf) ? schema.anyOf.map((s: any) => s?.type) : [])].filter(Boolean)
  );
  if (types.size === 1 && types.has('string')) return value;
  const text = value.trim();
  if (types.has('string') && !/^[[{]/.test(text)) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

function coerceArgs(args: Record<string, unknown>, schema: any): Record<string, unknown> {
  const props = schema?.properties || {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) out[key] = coerce(value, props[key]);
  return out;
}

const MODEL_SCHEMAS: Record<string, any> = Object.fromEntries(
  MODEL_TOOLS.map((t: any) => [t.function.name, t.function.parameters])
);

/**
 * The call to run for a call the model wrote as text, or null when the turn doesn't offer it.
 * search and execute run as they are; a capability of the turn runs as an execute module.
 */
export function resolveTextToolCall(call: TextCall, catalog: TextToolCatalog): ResolvedCall | null {
  const name = call.name;
  if (MODEL_SCHEMAS[name]) {
    const args = coerceArgs(call.args, MODEL_SCHEMAS[name]);
    if (name === 'execute' && typeof args.code !== 'string') return null;
    return { name, arguments: JSON.stringify(args) };
  }
  const cap = catalog.capabilities.find((c) => c.name === name);
  if (!cap) return null;
  return {
    name: 'execute',
    arguments: JSON.stringify({ code: capabilityCode(name), params: coerceArgs(call.args, cap.inputSchema) }),
  };
}

// The longest end of `text` that could be the start of an opener, held back until the next chunk.
function heldTail(text: string): number {
  const lt = text.lastIndexOf('<');
  if (lt < 0) return 0;
  const tail = text.slice(lt);
  return OPENERS.some((o) => o.startsWith(tail) || tail.startsWith(o)) ? text.length - lt : 0;
}

function firstOpener(text: string): { at: number; opener: string } | null {
  let best: { at: number; opener: string } | null = null;
  for (const opener of OPENERS) {
    const at = text.indexOf(opener);
    if (at >= 0 && (!best || at < best.at)) best = { at, opener };
  }
  return best;
}

function fenceOpen(text: string): boolean {
  return ((text.match(/```/g) || []).length & 1) === 1;
}

/**
 * Filters a streamed answer: `push` gives the text to show for each chunk, holding back what may
 * be a call; `end` gives the rest. `calls` are the calls taken out, in order. A block that isn't a
 * call to something the turn offers is shown as written. Text inside a ``` fence is never a call:
 * a model showing the format to the user means it as text.
 */
export function createTextToolCallFilter(resolve: Resolve) {
  let pending = '';
  let shown = '';
  let opener: string | null = null;
  // After a bare <function=…> call: a </tool_call> the model put after it goes with it.
  let afterBare = false;
  const calls: ResolvedCall[] = [];

  const show = (text: string) => {
    shown += text;
    return text;
  };

  // A whole block: taken out when it is a call the turn offers, else shown.
  const settleBlock = (block: string): string => {
    const parsed = parseTextToolCall(block);
    const resolved = parsed ? resolve(parsed) : null;
    if (!resolved) return show(block);
    calls.push(resolved);
    return '';
  };

  const drain = (final: boolean): string => {
    let out = '';
    while (pending) {
      if (opener) {
        const closer = CLOSER[opener];
        const end = pending.indexOf(closer);
        if (end >= 0) {
          const block = pending.slice(0, end + closer.length);
          pending = pending.slice(end + closer.length);
          const taken = calls.length;
          out += settleBlock(block);
          afterBare = opener === '<function=' && calls.length > taken;
          opener = null;
          continue;
        }
        // Qwen's form without the wrapper may be closed by </tool_call> alone, or not at all when
        // the model stops there: the answer's end closes it.
        if (final) {
          const block = pending;
          pending = '';
          opener = null;
          out += settleBlock(block);
          continue;
        }
        if (pending.length > MAX_BLOCK) {
          out += show(pending);
          pending = '';
          opener = null;
        }
        return out;
      }
      if (afterBare) {
        const stray = /^\s*<\/tool_call>/.exec(pending);
        if (stray) {
          pending = pending.slice(stray[0].length);
          afterBare = false;
          continue;
        }
        if (!final && '</tool_call>'.startsWith(pending.trim())) return out;
        afterBare = false;
      }
      const found = firstOpener(pending);
      if (found && !fenceOpen(shown + pending.slice(0, found.at))) {
        out += show(pending.slice(0, found.at));
        pending = pending.slice(found.at);
        opener = found.opener;
        continue;
      }
      if (found) {
        // In a code fence: shown as it is.
        const upTo = found.at + found.opener.length;
        out += show(pending.slice(0, upTo));
        pending = pending.slice(upTo);
        continue;
      }
      const hold = final ? 0 : heldTail(pending);
      out += show(pending.slice(0, pending.length - hold));
      pending = pending.slice(pending.length - hold);
      return out;
    }
    return out;
  };

  return {
    push(text: string): string {
      pending += text;
      return drain(false);
    },
    end(): string {
      return drain(true);
    },
    calls,
  };
}

/** The whole answer at once: the text to keep and the calls taken out of it. */
export function extractTextToolCalls(text: string, resolve: Resolve): { text: string; calls: ResolvedCall[] } {
  const filter = createTextToolCallFilter(resolve);
  const kept = filter.push(text) + filter.end();
  return { text: kept, calls: filter.calls };
}

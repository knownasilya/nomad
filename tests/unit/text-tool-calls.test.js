// Tool calls a model wrote into its answer as text (Dec 2026: a Qwen model's
// <tool_call><function=listDriveFiles>… showed in the sidebar instead of running).

import { describe, it, expect } from 'vitest';
import {
  createTextToolCallFilter,
  extractTextToolCalls,
  parseTextToolCall,
  resolveTextToolCall,
} from '../../app/bg/ai/text-tool-calls';
import { capabilityCode, visibleCapabilities } from '../../app/bg/ai/search-execute.mjs';

const catalog = { capabilities: visibleCapabilities({ personal: true, tab: true }) };
const resolve = (call) => resolveTextToolCall(call, catalog);

const SEEN =
  "I'll look at the drive's current budget items and find the budget.json from Assets.<tool_call>\n" +
  '<function=listDriveFiles>\n<parameter=path>\n/\n</parameter>\n<parameter=drive>\nbudget\n</parameter>\n' +
  '</function>\n</tool_call>';

// Feeds the text in chunks of `size` and gathers what the filter shows.
function streamed(text, size) {
  const filter = createTextToolCallFilter(resolve);
  let shown = '';
  for (let i = 0; i < text.length; i += size) shown += filter.push(text.slice(i, i + size));
  shown += filter.end();
  return { shown, calls: filter.calls };
}

describe('parseTextToolCall', () => {
  it('reads the Qwen XML form', () => {
    expect(parseTextToolCall(SEEN.slice(SEEN.indexOf('<tool_call>')))).toEqual({
      name: 'listDriveFiles',
      args: { path: '/', drive: 'budget' },
    });
  });

  it('reads the Hermes JSON form, with arguments as an object or a string', () => {
    expect(parseTextToolCall('<tool_call>\n{"name": "search", "arguments": {"query": "notes"}}\n</tool_call>')).toEqual({
      name: 'search',
      args: { query: 'notes' },
    });
    expect(
      parseTextToolCall('<tool_call>{"name":"functions.search","arguments":"{\\"domain\\":\\"name\\"}"}</tool_call>')
    ).toEqual({ name: 'search', args: { domain: 'name' } });
  });

  it('gives null for a block that is not a call', () => {
    expect(parseTextToolCall('<tool_call>I would list the files</tool_call>')).toBe(null);
    expect(parseTextToolCall('<tool_call>{"arguments": {}}</tool_call>')).toBe(null);
  });
});

describe('resolveTextToolCall', () => {
  it('runs a capability of the turn as the execute module that calls it', () => {
    const call = resolve({ name: 'listDriveFiles', args: { path: '/', drive: 'budget' } });
    expect(call.name).toBe('execute');
    expect(JSON.parse(call.arguments)).toEqual({
      code: capabilityCode('listDriveFiles'),
      params: { path: '/', drive: 'budget' },
    });
  });

  it('keeps a string field a string and reads JSON for the rest', () => {
    const named = resolve({ name: 'listDriveFiles', args: { path: '/', drive: '2024' } });
    expect(JSON.parse(named.arguments).params.drive).toBe('2024');
    const exec = resolve({
      name: 'execute',
      args: { code: "import { nomad } from 'nomad:runtime'\n", params: '{"n": 2}' },
    });
    expect(JSON.parse(exec.arguments).params).toEqual({ n: 2 });
    const search = resolve({ name: 'search', args: { entity: '["capability:listNotes"]' } });
    expect(JSON.parse(search.arguments).entity).toEqual(['capability:listNotes']);
    const one = resolve({ name: 'search', args: { entity: 'capability:listNotes' } });
    expect(JSON.parse(one.arguments).entity).toBe('capability:listNotes');
  });

  it('runs nothing the turn does not offer', () => {
    expect(resolve({ name: 'deleteEverything', args: {} })).toBe(null);
    expect(resolveTextToolCall({ name: 'writeDriveFile', args: { path: '/a' } }, { capabilities: [] })).toBe(null);
    expect(resolve({ name: 'execute', args: {} })).toBe(null);
  });
});

describe('the streamed answer', () => {
  it('takes the call out and keeps the words around it, whatever the chunk size', () => {
    for (const size of [1, 2, 3, 7, 16, 1000]) {
      const { shown, calls } = streamed(SEEN + '\n\nThen I will add the items.', size);
      expect(shown).toBe("I'll look at the drive's current budget items and find the budget.json from Assets.\n\nThen I will add the items.");
      expect(calls).toHaveLength(1);
      expect(calls[0].name).toBe('execute');
    }
  });

  it('takes a call with no closing tag at the end of the answer', () => {
    const { text, calls } = extractTextToolCalls(
      'Listing.\n<tool_call>\n<function=listDriveFiles>\n<parameter=path>\n/src\n</parameter>\n</function>',
      resolve
    );
    expect(text).toBe('Listing.\n');
    expect(JSON.parse(calls[0].arguments).params).toEqual({ path: '/src' });
  });

  it('takes a bare <function=…> call and the </tool_call> after it', () => {
    const { text, calls } = extractTextToolCalls(
      'A<function=search>\n<parameter=query>\nweather\n</parameter>\n</function>\n</tool_call>B',
      resolve
    );
    expect(text).toBe('AB');
    expect(calls).toEqual([{ name: 'search', arguments: JSON.stringify({ query: 'weather' }) }]);
  });

  it('takes several calls in order', () => {
    const { calls } = extractTextToolCalls(
      '<tool_call>{"name":"search","arguments":{"query":"a"}}</tool_call>\n' +
        '<tool_call>{"name":"listNotes","arguments":{}}</tool_call>',
      resolve
    );
    expect(calls.map((c) => c.name)).toEqual(['search', 'execute']);
  });

  it('shows a call to something the turn does not offer as written', () => {
    const block = '<tool_call>\n<function=rm_rf>\n<parameter=path>\n/\n</parameter>\n</function>\n</tool_call>';
    for (const size of [1, 5, 1000]) {
      const { shown, calls } = streamed(`Before ${block} after`, size);
      expect(shown).toBe(`Before ${block} after`);
      expect(calls).toEqual([]);
    }
  });

  it('leaves a call shown in a code fence alone', () => {
    const text = 'The format is:\n```\n<tool_call>{"name":"search","arguments":{}}</tool_call>\n```\nDone.';
    for (const size of [1, 4, 1000]) {
      const { shown, calls } = streamed(text, size);
      expect(shown).toBe(text);
      expect(calls).toEqual([]);
    }
  });

  it('passes ordinary text and HTML through untouched', () => {
    const text = 'Use <b>bold</b>, a < b, and <tool> or <function> tags; x<';
    for (const size of [1, 3, 1000]) expect(streamed(text, size)).toEqual({ shown: text, calls: [] });
  });
});

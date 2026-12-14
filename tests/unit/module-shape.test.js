// The shape of an execute module, and the near misses the compiler accepts. A model that wrote
// `async function main(params)` with no `export default` (Dec 2026) got "module must
// default-export a function" and had to guess at the fix; now it runs, and every shape error
// shows the module it wants.

import { describe, it, expect } from 'vitest';
import { compileModule, runModule, MODEL_TOOLS } from '../../app/bg/ai/search-execute.mjs';
import { MODULE_EXAMPLE } from '../../app/bg/ai/module-shape';
import { STANDING_PROMPT } from '../../app/bg/ai/api-reference.mjs';
import { assetRequest } from '../../app/bg/ai/save-asset.mjs';

const none = async () => null;
const lines = (...l) => l.join('\n');

describe('execute module shape', () => {
  it('runs the example the prompt and the tool give', async () => {
    const value = await runModule(MODULE_EXAMPLE, {}, async () => JSON.stringify({ notes: [{ id: 1 }, { id: 2 }] }));
    expect(value).toBe('2');
  });

  it('shows the example in the execute tool and the standing prompt', () => {
    const execute = MODEL_TOOLS.find((t) => t.function.name === 'execute');
    expect(execute.function.description).toContain(MODULE_EXAMPLE);
    expect(STANDING_PROMPT).toContain(MODULE_EXAMPLE);
  });

  it('runs a top-level main with no export default', async () => {
    const code = lines(
      "import { nomad } from 'nomad:runtime'",
      'const PLAN = 445',
      'async function main(params) {',
      '  return { left: PLAN - params.spent }',
      '}'
    );
    expect(JSON.parse(await runModule(code, { spent: 9.68 }, none))).toEqual({ left: 435.32 });
  });

  it('runs `export async function main`, `const main` and `export { main as default }`', async () => {
    const named = "import { nomad } from 'nomad:runtime'\nexport async function main({ n }) { return n + 1 }";
    expect(await runModule(named, { n: 1 }, none)).toBe('2');
    const arrow = "import { nomad } from 'nomad:runtime'\nconst main = async () => 'ok'";
    expect(await runModule(arrow, {}, none)).toBe('ok');
    const as = "import { nomad } from 'nomad:runtime'\nasync function main() { return 3 }\nexport { main as default }";
    expect(await runModule(as, {}, none)).toBe('3');
  });

  it('allows comments above the import, and a module that leaves the import out', async () => {
    const commented = lines(
      '// Budget for December',
      '',
      '/* saves the summary */',
      "import { nomad } from 'nomad:runtime'",
      'export default async function main() { return 1 }'
    );
    expect(await runModule(commented, {}, none)).toBe('1');
    expect(await runModule('export default async function main() { return 2 }', {}, none)).toBe('2');
  });

  it('says what to write when there is no entry', () => {
    const code = "import { nomad } from 'nomad:runtime'\nasync function run() { return 1 }";
    let message = '';
    try {
      compileModule(code)({});
    } catch (err) {
      message = err.message;
    }
    expect(message).toMatch(/default-export its main function/);
    expect(message).toContain(MODULE_EXAMPLE);
  });

  it('refuses a main that is not a function, with the example', () => {
    const code = "import { nomad } from 'nomad:runtime'\nconst main = 42";
    expect(() => compileModule(code)({})).toThrow(/must be a function[\s\S]*export default async function main/);
  });

  it('still refuses other imports and exported helpers, with the example', () => {
    expect(() => compileModule("import fs from 'fs'\nexport default async function main() {}")).toThrow(
      /nomad:runtime[\s\S]*export default async function main\(params\)/
    );
    expect(() =>
      compileModule("import { nomad } from 'nomad:runtime'\nexport { a, b }\nexport default async function main() {}")
    ).toThrow(/only the default export is used/);
  });

  it('saves text to Assets from a module', async () => {
    const code = lines(
      "import { nomad } from 'nomad:runtime'",
      'async function main({ spent }) {',
      "  const text = '# December budget\\n\\nSavings: spent ' + spent + '\\n'",
      "  return await nomad.saveAsset({ name: 'budget-december.md', text })",
      '}'
    );
    let asked;
    const value = await runModule(code, { spent: 9.68 }, async (call) => {
      asked = call;
      const req = assetRequest(call.args);
      return JSON.stringify({ id: 'a1', name: req.name, kind: 'markdown', url: 'nomad://assets/?id=a1', size: req.bytes.length });
    });
    expect(asked.target).toBe('saveAsset');
    expect(asked.args).toEqual({ name: 'budget-december.md', text: '# December budget\n\nSavings: spent 9.68\n' });
    expect(JSON.parse(value)).toMatchObject({ name: 'budget-december.md', url: 'nomad://assets/?id=a1', size: 39 });
  });
});

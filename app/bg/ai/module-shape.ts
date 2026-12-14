// The shape of an execute module (and of a Job's job.js), said the same way in the execute tool's
// description, the standing prompt and every error the compiler gives, so a model that gets the
// shape wrong is shown what to write instead of guessing.
//
// search-execute.mjs compileModule does the compiling; this is only the forgiving part: which
// near misses it accepts as they are, and the words for the rest. No imports: the execute worker's
// bundle carries it.

export const MODULE_EXAMPLE = [
  "import { nomad } from 'nomad:runtime'",
  '',
  'export default async function main(params) {',
  '  const { notes } = await nomad.listNotes({})',
  '  return notes.length',
  '}',
].join('\n')

/** An error about the module's shape, with the example under it. */
export function shapeError(problem: string): Error {
  return new Error(`${problem}. An execute module looks like this:\n\n${MODULE_EXAMPLE}`)
}

// `export { main as default }` is a default export by name.
const EXPORT_AS_DEFAULT = /(^|\n)([ \t]*)export\s*\{\s*([A-Za-z_$][\w$]*)\s+as\s+default\s*,?\s*\}\s*;?/g

export function normalizeExports(body: string): string {
  return body.replace(EXPORT_AS_DEFAULT, '$1$2export default $3')
}

// With no default export, the entry is the module's own `main`: `async function main(params)`,
// `function main`, or `const main = …`. The compiler returns it only if it is a function once the
// module has run, so a `main` that isn't one gets the shape error.
const MAIN_DECL = /(^|\n)[ \t]*(?:(?:async\s+)?function\s*\*?\s*main\s*\(|(?:const|let|var)\s+main\s*=)/

export function declaresMain(body: string): boolean {
  return MAIN_DECL.test(body)
}

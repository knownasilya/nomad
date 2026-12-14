# The user's AI keeps code in packages and imports it by name

**Status: Accepted.** 2026-12-14. Finishes issue #40.

Issue #40 listed the follow-ons to `search` and `execute` (#39). Most have landed since, each in its
own way: the loopback MCP (`app/bg/ai/localhost-mcp.mjs`), memories (ADR-0032), secrets (ADR-0033),
Jobs (ADR-0030) and Personas with page Sessions (ADR-0031). Two were left: **packages**, modules the
AI saves and later code imports, and **the sidebar knowing the Persona**. #40 also asked that memories,
secrets, packages and Jobs wait for Personas to have a home. They didn't: memories, skills and Jobs
became the user's own Vault records, and secrets stayed on one computer. Packages follow memories and
skills.

## Decision

1. **A package is a Vault record.** `/.vault/ai-packages/<name>.json`
   `{ type: 'nomad/ai-package', name, description, files: { <file>: source }, by, createdAt, updatedAt }`
   (`shared/ai-packages.mjs`). `name` is lowercase words joined by hyphens, one per user. A package has up to
   20 files of up to 32,000 characters each, and the user has up to 200 packages. They belong to the user,
   not a Space or a Persona, so every Space and linked Device has them. #40 had them on a private drive;
   the Vault gives one set across Spaces (the user's `hyper://private/` is per Space) with no new sync,
   the way skills work. `app/bg/ai/packages.ts` keeps them in memory.
2. **Code imports them by name.** Below `import { nomad } from 'nomad:runtime'`, an execute module (or a
   Job's `job.js`) may write `import { a, b as c } from 'nomad:@me/<name>/<file>'`. `nomad:@me/<name>` is
   the package's `index` file. A package file is a module like execute's with named exports instead of a
   default one. It may import `nomad:runtime` and other package files, nothing else. `ai.ts` reads the
   sources a module reaches, its imports' imports included, up to 20 files (`collectSources`), and
   sends them with the module to the utility process. There `compileModule` runs each file once, the
   first time it is imported, in the module's own vm context with the same `nomad` object. An import
   cycle fails. So a package can do only what the turn can do: every call it makes passes the turn's
   catalog, gates and prompts, and its process has no Vault.
3. **Only the user's own AI.** The catalog's `packages` is set on a personal turn only: the sidebar, the
   phone, Jobs and the loopback MCP. A page's own `nomad.ai.chat()` has no package domain, and its
   module can't import one (`packageSources` refuses).
4. **search finds them.** A new `package` domain: `{ domain: 'package' }` lists them, and
   `{ entity: 'package:<name>' }` gives each file's import line, exports, summary (its first comment) and
   code. Packages aren't listed in the system prompt, unlike skills. `PERSONAL_PROMPT` says they exist,
   and `guide:packages` explains them.
5. **The AI saves them, behind a permission.** `savePackage({ name, description, file, code })` and
   `deletePackage({ name, file? })` are personal capabilities, not in `JOB_CAPS`. Both ask `packagesWrite`
   once a turn (`vault-tools.mjs`). It is kept like `memoryWrite`, and it is not in auto mode's
   `AUTO_ALLOWS`: a package is code that later chats run, so a page shouldn't be able to slip one in
   without a yes. A file that doesn't compile is refused with the parser's words. `makePackage` checks
   the head and exports, and `packages.ts` parses the JavaScript with `vm.Script`. The phone shows the
   prompt from `VAULT_PROMPTS`.
6. **The user manages them on the AI page.** `nomad://ai/packages` lists and searches them, shows each
   file's code and import line, adds and edits packages and files, and deletes them (internal
   `nomad.vault.listPackages` / `savePackage` / `deletePackage`). `by` says whether the assistant or the
   user saved one last.
7. **The sidebar knows the Persona.** Every personal turn gets one line naming who the user is in the
   turn's Space (`personaLine`): their Persona's profile name and private label, read from
   `bg/ui/personas.ts` `viewForSpaceKey`. Nothing calls `requestLogin`, and a page never sees it.

## Not done, on purpose

- **Prompt sessions per Persona.** Since ADR-0021, chats aren't kept per origin, so there is no
  origin-keyed store left to split.
- **Public packages.** #40 suggested forking a public drive of packages. A Job already runs code from
  a drive (`source`, with review of someone else's copy). Importing packages from a drive can come later
  on the same pattern.
- **Package state.** A package keeps nothing between runs. Code that needs state writes a drive file or
  a Note, which the user can see.

## Amendment 1: packages use secrets (2026-12-14)

Ilya: "Packages should be able to use secrets", then "we should be able to see which packages a secret
is used in".

1. **A package's code already could.** It runs with the turn's `nomad`, so
   `nomad.httpRequest({ url, secrets: ['GITHUB_TOKEN'] })` in a package works in a chat as it does in
   the module: each secret asks once a turn (ADR-0033). In a Job it was limited to the secrets ticked
   for that Job, which meant ticking every Job that imports the package.
2. **Every call says which package made it.** Each package gets its own `nomad`
   (`createRuntime(invoke, name)` in `search-execute.mjs`), and every call it makes carries
   `package: <name>` beside the arguments. The tag is added by the runtime outside the sandbox, so the
   module's own code can't set it; writing `package` into the arguments does nothing.
3. **A secret can let a package use it in Jobs.** My Library → Secrets lists, on each secret, the
   packages that use it (their code names it) with a tick: "let any Job that runs it send this secret
   through that package's code". The grant lives on the secret, on this computer only, like the Job
   grants (`packages: [{ name, hash }]` in `secret-store.js`). In a Job, `httpRequest` from that
   package's code may use the secret even when the Job itself may not (`usableSecrets` in `ai.ts`).
   In a chat nothing changes: it still asks, and the prompt names the package.
4. **The grant is for the code the user allowed.** `hash` is the package's code when ticked
   (`packages.ts` `codeHash`). A save the user makes on the AI page on this computer moves the grant to
   the new code; any other change (the AI's `savePackage`, a change from another Device) leaves it
   lapsed until the user ticks it again. The Secrets page and the AI page say so, and the AI's
   `savePackage` result tells the model.
5. **Which secrets a package uses** is read from its code: literal `secrets: ['NAME']` and
   `secret: 'NAME'` (`secretsIn`, `packageSecrets` in `shared/ai-packages.mjs`). A name built at run
   time isn't seen; the list is for the user to see and allow, the check is still per call. The AI page
   shows them on each package, with whether the secret is saved and whether Jobs may use it there,
   and search's `package:<name>` gives `secrets`.

Limits: the package and the module share one sandbox, so a module can still change what a package's
code sends (its arguments, shared built-ins). A grant means "Jobs may send this secret through this
package". The secret still goes only to its own hosts, and a Job still sends a POST only with a secret.

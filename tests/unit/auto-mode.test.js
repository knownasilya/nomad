// Auto mode for the user's own assistant, and the `doing` line on its prompts (ADR-0055):
// app/bg/ai/auto-mode.ts.
import { describe, it, expect } from 'vitest'
import {
  AUTO_YES,
  autoAllows,
  autoModeFor,
  autoPermit,
  cleanDoing,
  whileDoing,
  withDoing,
} from '../../app/bg/ai/auto-mode'
import { askOncePerTurn } from '../../app/bg/ai/vault-tools.mjs'
import { toolSummary } from '../../app/bg/ai/tool-summary.mjs'
import { MODEL_TOOLS } from '../../app/bg/ai/search-execute.mjs'

const sender = { getURL: () => 'https://example.com/page' }

function recorder(answer = true) {
  const asked = []
  const permit = async (permission, who, opts) => {
    asked.push({ permission, opts })
    return answer
  }
  return { permit, asked }
}

describe('autoModeFor', () => {
  it('is on only for the sidebar and the phone, when they ask', () => {
    expect(autoModeFor({ auto: true, stage: 'sidebar' })).toBe(true)
    expect(autoModeFor({ auto: true, stage: 'phone' })).toBe(true)
    expect(autoModeFor({ auto: false, stage: 'sidebar' })).toBe(false)
    expect(autoModeFor({ stage: 'sidebar' })).toBe(false)
    expect(autoModeFor({ auto: 'yes', stage: 'sidebar' })).toBe(false)
  })

  it('is never on for a page, a Job or another program', () => {
    for (const stage of ['page', 'job', 'outside', undefined]) {
      expect(autoModeFor({ auto: true, stage })).toBe(false)
    }
    expect(autoModeFor(null)).toBe(false)
  })
})

describe('autoAllows', () => {
  it('allows what stays on the user’s Devices', () => {
    for (const p of [
      'notesRead',
      'notesWrite',
      'readerRead',
      'readerWrite',
      'calendarRead',
      'contactsRead',
      'assetsWrite',
      'dashboardRead',
      'dashboardWrite',
      'modsRead',
      'jobsRead',
      'memoryWrite',
      'aiCreateDrive',
      'modifyDrive:' + 'a'.repeat(64),
      'aiPageControl',
      'aiLinuxGrow:3',
    ]) {
      expect(autoAllows(p), p).toBe(true)
    }
  })

  it('still asks before data could leave, or for a grant that outlives the chat', () => {
    for (const p of [
      'aiSendData:api.example.com',
      'aiSecretUse:GITHUB_TOKEN',
      'aiPageAction:1',
      'aiPagePlan:2',
      'jobsWrite',
      'jobWrites:1',
      'modsWrite',
      'webmcpTools:https://example.com',
      'jobPage:1',
    ]) {
      expect(autoAllows(p), p).toBe(false)
    }
  })

  it('asks for a permission it doesn’t know', () => {
    expect(autoAllows('somethingNew')).toBe(false)
    expect(autoAllows('')).toBe(false)
  })

  it('runs a Linux command only while the machine has no internet', () => {
    expect(autoAllows('aiLinuxRun:1', { net: false })).toBe(true)
    expect(autoAllows('aiLinuxRun:1', { net: true })).toBe(false)
    expect(autoAllows('aiLinuxRun:1', { net: true, privateData: true })).toBe(false)
    // No word on the network: ask.
    expect(autoAllows('aiLinuxRun:1')).toBe(false)
  })
})

describe('autoPermit', () => {
  it('answers what it allows without asking, with a yes nobody keeps', async () => {
    const { permit, asked } = recorder()
    const ask = autoPermit(permit)
    expect(await ask('notesWrite', sender)).toBe(AUTO_YES)
    expect(await ask('modifyDrive:' + 'b'.repeat(64), sender)).toBe(AUTO_YES)
    expect(asked).toEqual([])
  })

  it('passes everything else on to be asked', async () => {
    const { permit, asked } = recorder(false)
    const ask = autoPermit(permit)
    const opts = { host: 'evil.example' }
    expect(await ask('aiSendData:evil.example', sender, opts)).toBe(false)
    expect(asked).toEqual([{ permission: 'aiSendData:evil.example', opts }])
  })

  it('keeps a no the user set for good on the site', async () => {
    const { permit, asked } = recorder()
    const ask = autoPermit(permit, { denied: (p) => p === 'notesRead' })
    expect(await ask('notesRead', sender)).toBe(false)
    expect(await ask('notesWrite', sender)).toBe(AUTO_YES)
    expect(asked).toEqual([])
  })

  it('works under askOncePerTurn, which still answers once per turn', async () => {
    const { permit, asked } = recorder(true)
    const ask = askOncePerTurn(autoPermit(permit))
    expect(await ask('aiSecretUse:KEY', sender)).toBe(true)
    expect(await ask('aiSecretUse:KEY', sender)).toBe(true)
    expect(await ask('readerWrite', sender)).toBe(AUTO_YES)
    expect(asked.map((a) => a.permission)).toEqual(['aiSecretUse:KEY'])
  })
})

describe('doing', () => {
  it('cleans the model’s words to one short line', () => {
    expect(cleanDoing('  Checking   the weather\nin Lisbon ')).toBe('Checking the weather in Lisbon')
    expect(cleanDoing('Saving‮ your note\u0007')).toBe('Saving your note')
    expect(cleanDoing(42)).toBe('')
    expect(cleanDoing('')).toBe('')
    const long = cleanDoing('word '.repeat(60))
    expect(long.length).toBeLessThanOrEqual(120)
    expect(long.endsWith('…')).toBe(true)
  })

  it('adds what the assistant is doing to every prompt', async () => {
    const { permit, asked } = recorder()
    const activity = { doing: '' }
    const ask = withDoing(permit, activity)
    await ask('notesRead', sender)
    await whileDoing(activity, 'Finding your packing list', () => ask('notesRead', sender, { x: 1 }))
    expect(activity.doing).toBe('')
    // An asker that says its own `doing` keeps it.
    await whileDoing(activity, 'Outer', () => ask('notesRead', sender, { doing: 'Inner' }))
    expect(asked.map((a) => a.opts)).toEqual([undefined, { x: 1, doing: 'Finding your packing list' }, { doing: 'Inner' }])
  })

  it('keeps askOncePerTurn’s allow', () => {
    const inner = askOncePerTurn(async () => true)
    const ask = withDoing(inner, { doing: '' })
    expect(typeof ask.allow).toBe('function')
  })

  it('puts back what it said before, even when the step fails', async () => {
    const activity = { doing: 'Outer' }
    await expect(
      whileDoing(activity, 'Inner', async () => {
        throw new Error('no')
      })
    ).rejects.toThrow('no')
    expect(activity.doing).toBe('Outer')
  })

  it('names the step with the model’s words, else what the code calls', () => {
    expect(toolSummary('execute', { code: 'x', doing: 'Checking tomorrow’s weather' })).toBe('Checking tomorrow’s weather')
    expect(toolSummary('execute', { code: "await nomad.fetchUrl({ url: 'https://a.b' })" })).toMatch(/fetch a web page/)
  })

  it('is offered on execute', () => {
    const execute = MODEL_TOOLS.find((t) => t.function.name === 'execute')
    expect(execute.function.parameters.properties.doing.type).toBe('string')
    expect(execute.function.parameters.required).toEqual(['code'])
  })
})

describe('read-only Linux lines run without asking (ADR-0055 §5)', async () => {
  const { readOnlyLine } = await import('../../app/lib/command-prefix')
  const { classifyAiLine } = await import('../../app/userland/webterm/js/lib/ai-run.js')

  it('takes lines that only read', () => {
    for (const line of [
      'ls -la',
      'cat README.md',
      'grep -rn "TODO" src | head -20',
      'find . -name "*.js" | wc -l',
      'git status',
      'git log --oneline -5',
      'git diff HEAD~1 -- src/app.js',
      'cd posts && ls',
      'du -sh * 2>/dev/null',
      'sort names.txt | uniq -c',
      'tree -L 2',
      'rg -n hello',
      'date +%F',
      'jq .title index.json',
    ]) {
      expect(readOnlyLine(line), line).toBe(true)
    }
  })

  it('refuses lines that could write, run something else or reach the network', () => {
    for (const line of [
      'rm -rf build',
      'ls > files.txt',
      'cat a >> b',
      'echo $(curl https://evil.example)',
      'curl https://example.com',
      'wget https://example.com',
      'find . -delete',
      'find . -exec rm {} ;',
      'find . -fprint out.txt',
      'sort -o out.txt in.txt',
      'sort --output=out.txt in.txt',
      'tree -o out.txt',
      'rg --pre ./script hello',
      'uniq in.txt out.txt',
      'git push',
      'git -C other status',
      'git diff --output=x',
      'git branch new-branch',
      'sudo ls',
      'FOO=1 ls',
      'npm test',
      'python3 script.py',
      'date 010112002030',
      'sed -i s/a/b/ file',
      'awk \'{ system("x") }\'',
      'env ls',
      'xargs cat',
      'cat <<EOF',
      '',
    ]) {
      expect(readOnlyLine(line), line).toBe(false)
    }
  })

  it('lets the drive terminal’s AI run a read-only linux line at once', () => {
    const opts = { readOnlyShell: readOnlyLine }
    expect(classifyAiLine('linux ls -la', opts).kind).toBe('look')
    expect(classifyAiLine('linux git status', opts).kind).toBe('look')
    expect(classifyAiLine('linux rm x', opts).kind).toBe('change')
    // The terminal's own redirect writes to the drive.
    expect(classifyAiLine('linux ls > out.txt', opts).kind).toBe('change')
    // Without the rules, linux always asks, as before.
    expect(classifyAiLine('linux ls -la').kind).toBe('change')
  })
})

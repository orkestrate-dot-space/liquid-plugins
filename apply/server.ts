// The command `apply`: takes in what someone changed in their copy of an app (or a patch file), or with --dry-run only shows it.
// This is Liquid's own, and yours to change: edit it, then `liquid load -g -m "why"`. `liquid apply --original` is always the one it came with.
import { stopped } from 'liquid'
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

interface Typed {
  app: string
  words?: string[]
  who?: string
  command?: string
  liquid?: string
  cwd?: string
  data_root?: string
  env?: Record<string, string>
  stdin?: string
}

const HELP = `apply: merge changes from someone else's copy of this app, or from a patch file.

  liquid apply LINK [WHICH] [-m WHY]   merge changes from a Git link (branch, commit, or refs/pull/N/head)
  liquid apply FILE [-m WHY]           merge a patch file (use - to read from standard input)
  liquid apply ... --dry-run           only show the changes without applying them`

export async function apply(typed: Typed): Promise<string> {
  const words = [...(typed.words ?? [])]
  if (words.includes('--help') || words.includes('-h')) return HELP

  const look = takeFlag(words, '--dry-run')
  const why = takeOption(words, '-m') ?? takeOption(words, '--why')
  const me = typed.command || 'liquid'

  if (!words.length) {
    throw new Error(`say what: ${me} apply LINK, the Git link of a changed copy, or ${me} apply FILE, a change that someone sent you`)
  }
  if (!typed.app) {
    throw new Error(`you are not in a Liquid app folder. Run this inside an app, or pass --app FOLDER`)
  }

  const what = words[0]!
  const which = words[1]
  const who = typed.who ?? 'someone'
  const cwd = typed.cwd || process.cwd()

  // Patch from stdin (`-`) or a local file.
  const asFile = what !== '-' ? resolve(cwd, what) : undefined
  if (what === '-' || (asFile && isFile(asFile))) {
    const content = what === '-' ? (typed.stdin ?? '') : readFileSync(asFile!, 'utf8')
    if (look) return content
    if (!content.includes('diff --git ')) {
      throw new Error(`${what === '-' ? 'what was piped in' : what} holds no change as Git writes it. \`show N --patch\` makes one, and so does \`git diff\``)
    }
    const headers = content.split('diff --git ')[0] ?? ''
    const head = (prefix: string) =>
      headers.split('\n').find((l) => l.startsWith(prefix))?.slice(prefix.length).trim() || undefined
    let subject = head('Subject: ') ?? 'a change that someone sent'
    if (subject.startsWith('[PATCH')) {
      const idx = subject.indexOf('] ')
      if (idx >= 0) subject = subject.slice(idx + 2)
    }
    const from = head('From: ')
    const autoWhy = from ? `${subject} (by ${from.split(' <')[0]})` : subject

    const part = mkdtempSync(join(tmpdir(), 'liquid-apply-'))
    try {
      const patchFile = join(part, 'change.patch')
      writeFileSync(patchFile, content)
      stopped().throwIfAborted()
      return await liquid(typed, '--app', typed.app, 'merge', '--patch', patchFile, '--who', who, '-m', why ?? autoWhy)
    } finally {
      rmSync(part, { recursive: true, force: true, maxRetries: 5 })
    }
  }

  // Git link of another copy of this app.
  const link = whole(what, cwd)
  const part = mkdtempSync(join(tmpdir(), 'liquid-apply-'))
  try {
    const theirs = join(part, 'theirs')
    const base = join(part, 'base')
    await liquid(typed, 'get', link, theirs)

    const there = (ref: string) =>
      git(typed, theirs, 'rev-parse', '--verify', '-q', `${ref}^{commit}`).catch(() => '')

    let head = ''
    if (!which) {
      head = await there('HEAD')
      if (!head) throw new Error(`${link} is empty`)
    } else if (which.startsWith('-')) {
      throw new Error(`${which} is no commit or branch`)
    } else {
      head = (await there(`origin/${which}`)) || (await there(which))
      if (!head) {
        await git(typed, theirs, 'fetch', '-q', 'origin', which).catch(() => {
          throw new Error(`${link} has no commit or branch ${which}. A pull request on GitHub is refs/pull/NUMBER/head`)
        })
        head = await there('FETCH_HEAD')
        if (!head) throw new Error('Git got nothing')
      }
    }

    const one = Boolean(which && which.length >= 7 && head.startsWith(which.toLowerCase()))
    let from = ''
    if (one) {
      from = await there(`${head}^`)
      if (!from) throw new Error('that is the very first commit, so there is nothing to compare it with')
    } else {
      const settings = readJson(join(typed.app, 'liquid.json'))
      let mine = ''
      if (typeof settings.from === 'string') {
        const sp = settings.from.lastIndexOf(' ')
        if (sp >= 0) {
          const l = settings.from.slice(0, sp)
          const c = settings.from.slice(sp + 1)
          mine = (await there(c)) || (await git(typed, theirs, 'fetch', '-q', l, c).then(() => there(c)).catch(() => ''))
        }
      } else if (existsSync(join(typed.app, '.git'))) {
        mine = await git(typed, theirs, 'fetch', '-q', typed.app, 'HEAD').then(() => there('FETCH_HEAD')).catch(() => '')
      }
      if (mine) {
        from = await git(typed, theirs, 'merge-base', mine, head).catch(() => '')
      }
      if (!from) {
        throw new Error(`${link} and this app have no commit in common, so what was changed there cannot be told. Say which commit to take: apply ${link} COMMIT`)
      }
    }

    const news = await whatIsNew(typed, theirs, from, head)
    if (from === head) return `${link} has no changes since the two copies parted.`
    if (look) {
      const diff = await git(typed, theirs, 'diff', '--no-color', from, head)
      return `Changed there:\n${news.join('\n')}\n\n${diff}\nNone of it has run here. A plugin can do anything you can on this computer, so take in only what you have read and trust.`
    }

    cpSync(theirs, base, { recursive: true })
    for (const [dir, commit] of [[theirs, head], [base, from]] as const) {
      await git(typed, dir, 'checkout', '-q', '--detach', commit)
      rmSync(join(dir, '.git'), { recursive: true, force: true })
      rmSync(join(dir, '.liquid'), { recursive: true, force: true })
      if (!existsSync(join(dir, 'liquid.json'))) {
        throw new Error(`${link} is not a copy of this app: there is no liquid.json at its top. For a change to one plugin, make a file of it with Git, and apply that`)
      }
    }

    // Where their copy came from is not part of what they changed.
    const bf = join(base, 'liquid.json')
    const tf = join(theirs, 'liquid.json')
    const b = readJson(bf)
    const t = readJson(tf)
    if (b.from !== t.from) {
      if (b.from == null) delete t.from
      else t.from = b.from
      if (JSON.stringify(b) === JSON.stringify(t)) copyFileSync(bf, tf)
      else writeFileSync(tf, `${JSON.stringify(t, null, 2)}\n`)
    }

    const shown = `Changed there:\n${news.join('\n')}`
    const first = (news[0] ?? '').trim().split('\n')[0] ?? 'what is new'
    const autoWhy = `${news.length > 1 ? 'changes' : first}, from ${withoutPassword(link)} ${head.slice(0, 12)}`
    stopped().throwIfAborted()
    try {
      const res = await liquid(typed, '--app', typed.app, 'merge', base, theirs, '--who', who, '-m', why ?? autoWhy)
      return `${shown}\n${res}`
    } catch (e) {
      throw new Error(`${shown}\n${(e as Error).message}`)
    }
  } finally {
    rmSync(part, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function whatIsNew(typed: Typed, repository: string, from: string, to: string): Promise<string[]> {
  const log = await git(typed, repository, 'log', '--no-merges', '--format=%x00%s%n%b', '-50', `${from}..${to}`).catch(() => '')
  let long = 0
  return log
    .split('\0')
    .map((m) =>
      m
        .split('\n')
        .map((l) => l.trimEnd())
        .filter((l) => l.trim() && !/^(co-authored-by|signed-off-by):/i.test(l)),
    )
    .filter((m) => m.length)
    .map((m) => {
      long += m.join('').length
      return (long < 6000 ? m : m.slice(0, 1)).map((l, i) => (i ? '      ' : '  ') + l).join('\n')
    })
}

function isFile(p: string): boolean {
  try { return statSync(p).isFile() } catch { return false }
}

function versioned(link: string): [string, string | undefined] {
  const last = Math.max(link.lastIndexOf('/'), link.lastIndexOf('\\'))
  const tail = last >= 0 ? link.slice(last + 1) : link
  const at = tail.lastIndexOf('@')
  if (at > 0 && at < tail.length - 1 && !tail.slice(at + 1).includes(':') && !existsSync(link)) {
    return [link.slice(0, last + 1 + at), tail.slice(at + 1)]
  }
  return [link, undefined]
}

function whole(link: string, cwd: string): string {
  if (existsSync(resolve(cwd, link))) return resolve(cwd, link)
  const trimmed = link.length > 1 ? link.replace(/\/+$/, '') : link
  const [noVer] = versioned(trimmed)
  const slash = noVer.indexOf('/')
  if (slash > 0 && !noVer.includes('://') && !noVer.includes('\\')) {
    const who = noVer.slice(0, slash)
    const rest = noVer.slice(slash + 1)
    if (/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(who) && !who.includes('.') && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(rest)) {
      return `https://github.com/${trimmed}`
    }
    if (who.includes('.') && !who.startsWith('.') && !trimmed.includes(':')) {
      return `https://${trimmed}`
    }
  }
  return trimmed
}

function withoutPassword(link: string): string {
  if (!link.includes('://')) return link
  const idx = link.indexOf('://')
  const proto = link.slice(0, idx)
  const rest = link.slice(idx + 3)
  const slash = rest.indexOf('/')
  const host = slash >= 0 ? rest.slice(0, slash) : rest
  const path = slash >= 0 ? rest.slice(slash + 1) : ''
  const cleanHost = host.includes('@') ? host.slice(host.lastIndexOf('@') + 1) : host
  return `${proto}://${cleanHost}/${path}`
}

function takeFlag(words: string[], name: string): boolean {
  const idx = words.indexOf(name)
  if (idx < 0) return false
  words.splice(idx, 1)
  return true
}

function takeOption(words: string[], name: string): string | undefined {
  const idx = words.indexOf(name)
  if (idx < 0) return undefined
  if (idx + 1 >= words.length) throw new Error(`${name} needs a value`)
  const val = words[idx + 1]
  words.splice(idx, 2)
  return val
}

function readJson(file: string): Record<string, any> { return JSON.parse(readFileSync(file, 'utf8')) }
const git = (typed: Typed, folder: string, ...args: string[]) => run(typed, folder, ['git', ...args])
const liquid = (typed: Typed, ...args: string[]) => run(typed, tmpdir(), [typed.liquid ?? 'liquid', ...args])

async function run(typed: Typed, cwd: string, command: string[]): Promise<string> {
  const p = Bun.spawn(command, {
    cwd,
    env: { ...process.env, ...typed.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: stopped(),
  })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code) throw new Error(err.trim() || `${command.slice(0, 2).join(' ')} failed`)
  return out.trim()
}

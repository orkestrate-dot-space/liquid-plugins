// The command `run`: try an app from its Git link without installing it, or run a tool of an installed app.
// This is Liquid's own, and yours to change: edit it, then `liquid load -g -m "why"`. `liquid run --original` is always the one it came with.
import { stopped } from 'liquid'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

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

const HELP = `run: run an app or one of its tools.

  liquid run LINK [TOOL] [ARGS...]   try an app from its Git link without installing it (ephemeral data)
  liquid run NAME [TOOL] [ARGS...]   call a tool of an installed app, or list its tools
  liquid run . [TOOL] [ARGS...]      call a tool of the app in this folder`

export async function run(typed: Typed): Promise<string> {
  const words = [...(typed.words ?? [])]
  if (!words.length || words[0] === '--help' || words[0] === '-h') return HELP

  const target = words[0]!
  const tool = words[1]
  const rest = words.slice(2)

  // Try an app from a Git link / remote repo / local non-installed folder ephemerally.
  if (isLink(target, typed.cwd) && !isInstalledFolder(typed, target)) {
    return runEphemeral(typed, target, tool, rest)
  }

  // Otherwise resolve an installed app by name or `.` (or current folder).
  const folder = resolveApp(typed, target)
  if (tool) {
    return liquid(typed, '--app', folder, 'call', tool, ...rest)
  }
  return liquid(typed, '--app', folder, 'tools')
}

async function runEphemeral(typed: Typed, rawLink: string, tool: string | undefined, args: string[]): Promise<string> {
  const part = mkdtempSync(join(tmpdir(), 'liquid-run-'))
  const appDir = join(part, 'app')
  const dataDir = join(part, 'data')
  const link = whole(rawLink, typed.cwd)
  const ephEnv = { LIQUID_DATA: dataDir }
  const localDir = resolve(typed.cwd || process.cwd(), rawLink)
  const isLocalNonGit = existsSync(localDir) && existsSync(join(localDir, 'liquid.json')) && !existsSync(join(localDir, '.git'))

  try {
    if (isLocalNonGit) {
      cpSync(localDir, appDir, {
        recursive: true,
        filter: (src) => !src.endsWith('/.liquid') && !src.includes('/.liquid/') && !src.endsWith('/node_modules'),
      })
    } else {
      await liquid(typed, 'get', link, appDir)
    }
    stopped().throwIfAborted()

    if (!existsSync(join(appDir, 'liquid.json'))) {
      if (isPluginDir(appDir)) {
        throw new Error(`${link} is a plugin, not an app.\nTo add it to an app: liquid add APP ${rawLink}\nTo add it to Liquid itself: liquid add -g ${rawLink}`)
      }
      throw new Error(`${link} is not a Liquid app: there is no liquid.json at its top`)
    }

    if (tool) {
      return await liquid(typed, '--app', appDir, 'call', tool, ...args, undefined, ephEnv)
    }

    const tools = await liquid(typed, '--app', appDir, 'tools', undefined, ephEnv)
    return `${tools}\n\n(Tried without installing. To install: liquid install ${rawLink})`
  } finally {
    await liquid(typed, '--app', appDir, 'stop', undefined, ephEnv).catch(() => {})
    rmSync(part, { recursive: true, force: true, maxRetries: 5 })
  }
}

function isPluginDir(dir: string): boolean {
  try {
    return readdirSync(dir).some((e) => e.startsWith('server.') || e === 'plugin.json' || e === 'language.json' || e === 'package.blood')
  } catch {
    return false
  }
}

function resolveApp(typed: Typed, target: string): string {
  const cwd = typed.cwd || process.cwd()
  if (target === '.') {
    const found = findApp(cwd)
    if (!found) throw new Error(`you are not in a Liquid app folder. Give an app name or Git link: liquid run LINK [TOOL] [ARGS...]`)
    return found
  }

  const root = dataRoot(typed)
  const globalDir = safeReal(join(root, 'apps', 'liquid'))
  const matches = knownApps(root)
    .map((a) => String(a.about.folder ?? ''))
    .filter((f) => f && existsSync(join(f, 'liquid.json')) && safeReal(f) !== globalDir)

  const byName = knownApps(root)
    .filter((a) => a.about.name === target)
    .map((a) => String(a.about.folder ?? ''))
    .filter((f) => f && existsSync(join(f, 'liquid.json')) && safeReal(f) !== globalDir)
  const unique = [...new Set(byName)].sort()

  if (unique.length === 1) return unique[0]!
  if (unique.length > 1) {
    const hints = unique.map((f) => `  liquid --app ${quoted(f)} tools`)
    throw new Error(`there are ${unique.length} apps called ${target}. Say the folder of the one you mean:\n${hints.join('\n')}`)
  }

  // Allow running by a local path that is already a Liquid app folder.
  const asPath = resolve(cwd, target)
  const asReal = safeReal(asPath)
  if (existsSync(join(asPath, 'liquid.json')) && matches.some((m) => safeReal(m) === asReal)) {
    return asReal
  }

  throw new Error(`there is no app ${target}. \`liquid list\` shows installed apps, or pass a Git link: liquid run ann/notes`)
}

function isInstalledFolder(typed: Typed, target: string): boolean {
  const cwd = typed.cwd || process.cwd()
  const asPath = resolve(cwd, target)
  if (!existsSync(join(asPath, 'liquid.json'))) return false
  const root = dataRoot(typed)
  const targetReal = safeReal(asPath)
  return knownApps(root).some((a) => safeReal(String(a.about.folder ?? '')) === targetReal)
}

function isLink(s: string, cwd?: string): boolean {
  if (s === '.') return false
  if (s.includes('/') || s.includes(':') || s.includes('\\')) return true
  const resolved = resolve(cwd || process.cwd(), s)
  return existsSync(resolved) && existsSync(join(resolved, 'liquid.json'))
}

function knownApps(root: string): Array<{ data: string; about: Record<string, any> }> {
  if (!existsSync(root)) return []
  const out: Array<{ data: string; about: Record<string, any> }> = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'apps') continue
    const data = join(root, entry.name)
    const aboutFile = join(data, 'app.json')
    if (!existsSync(aboutFile)) continue
    try {
      const about = JSON.parse(readFileSync(aboutFile, 'utf8'))
      out.push({ data, about })
    } catch { /* skip */ }
  }
  return out
}

function findApp(start: string): string | undefined {
  let dir = safeReal(start)
  while (true) {
    if (existsSync(join(dir, 'liquid.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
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

function whole(link: string, cwd?: string): string {
  const base = cwd || process.cwd()
  if (existsSync(resolve(base, link))) return resolve(base, link)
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

function dataRoot(typed: Typed): string {
  if (typed.data_root) return typed.data_root
  const ld = env(typed, 'LIQUID_DATA')
  if (ld) return ld
  const xdg = env(typed, 'XDG_DATA_HOME')
  const home = env(typed, 'HOME') || homedir()
  return join(xdg || join(home, '.local', 'share'), 'liquid')
}

function env(typed: Typed, key: string): string | undefined { return typed.env?.[key] ?? process.env[key] }
function safeReal(p: string): string { try { return realpathSync(p) } catch { return isAbsolute(p) ? p : resolve(p) } }
function quoted(s: string): string { return /^[A-Za-z0-9_./:@=+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'` }

async function liquid(typed: Typed, ...raw: Array<string | undefined | Record<string, string>>): Promise<string> {
  const extraEnv = raw.length && typeof raw[raw.length - 1] === 'object' ? (raw.pop() as Record<string, string>) : undefined
  const args = raw.filter((a): a is string => typeof a === 'string')
  const p = Bun.spawn([typed.liquid ?? 'liquid', ...args], {
    cwd: tmpdir(),
    env: { ...process.env, ...typed.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...extraEnv },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: stopped(),
  })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code) throw new Error(err.trim() || `liquid ${args[0] ?? ''} failed`)
  return out.trim()
}

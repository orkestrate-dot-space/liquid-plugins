// The command `install`: gets an app from its Git link into Liquid's apps folder, starts it, and puts its command on PATH.
// Or, inside an app's folder, registers and starts that copy where it is.
// This is Liquid's own, and yours to change: edit it, then `liquid load -g -m "why"`. `liquid install --original` is always the one it came with.
import { stopped } from 'liquid'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

const HELP = `install: get an app from its Git link, or register the app in this folder.

  liquid install LINK [--as NAME]   fetch an app from Git, start it, and link its command.
                                    ann/notes is github.com/ann/notes, and ann/notes@1.2.0 is tag v1.2.0 or 1.2.0
  liquid install [--as NAME]        use the app in this folder by its name (for one you cloned with Git)
  liquid install . [--as NAME]      same as above`

export async function install(typed: Typed): Promise<string> {
  const words = [...(typed.words ?? [])]
  if (words.includes('--help') || words.includes('-h')) return HELP

  const called = takeOption(words, '--as')
  const unknownFlag = words.find((w) => w.startsWith('-'))
  if (unknownFlag) throw new Error(`unknown option ${unknownFlag}.\nTry: liquid install --help`)
  const target = words[0]
  if (words.length > 1) throw new Error(`install takes one link or folder, and optional --as NAME.\nTry: liquid install --help`)

  if (!target || target === '.') {
    const cwd = typed.cwd || process.cwd()
    const folder = findApp(cwd)
    if (!folder) throw new Error(`say which app: liquid install LINK, the link of its Git repository. In the folder of an app that you have, \`liquid install\` is enough`)
    return installHere(typed, folder, called)
  }

  return installFromLink(typed, target, called)
}

async function installHere(typed: Typed, folder: string, called?: string): Promise<string> {
  const root = dataRoot(typed)
  const globalDir = safeReal(join(root, 'apps', 'liquid'))
  if (safeReal(folder) === globalDir) {
    throw new Error(`this folder holds the plugins of Liquid itself, and is no app to install`)
  }
  if (called) callIt(folder, called)
  const settings = readJson(join(folder, 'liquid.json'))
  const name = String(settings.name ?? '')
  if (!name) throw new Error(`liquid.json in ${folder} has no "name"`)
  const note = scriptPath(folder, name) ? undefined : writeScript(folder, name)
  stopped().throwIfAborted()
  await liquid(typed, '--app', folder, 'start')
  const origin = !settings.from && existsSync(join(folder, '.git'))
    ? await git(typed, folder, 'remote', 'get-url', 'origin').then(withoutPassword).catch(() => '')
    : ''
  const more = origin ? `\nIt is a Git clone of ${origin}. To get what is new: \`git pull\` there, then load it.` : ''
  const msg = installedMsg(typed, folder, name, more)
  return note ? `${msg}\n${note}` : msg
}

async function installFromLink(typed: Typed, rawLink: string, called?: string): Promise<string> {
  const root = dataRoot(typed)
  const appsDir = join(root, 'apps')
  mkdirSync(appsDir, { recursive: true })
  const part = join(appsDir, `.getting-${process.pid}-${Date.now()}`)
  const link = whole(rawLink, typed.cwd)

  try {
    await liquid(typed, 'get', link, part)
    stopped().throwIfAborted()

    if (!existsSync(join(part, 'liquid.json'))) {
      if (isPluginDir(part)) {
        throw new Error(`${link} is a plugin, not an app.\nTo put it in an app: liquid add APP ${rawLink}\nTo put it in Liquid itself, for every app: liquid add -g ${rawLink}`)
      }
      throw new Error(`${link} is not a Liquid app: there is no liquid.json at its top`)
    }

    const cleanFrom = withoutPassword(versioned(link)[0], typed.cwd)
    if (called) callIt(part, called)
    const settings = readJson(join(part, 'liquid.json'))
    const name = String(settings.name ?? '')
    if (!name) throw new Error(`liquid.json in ${link} has no "name"`)
    if (name === 'liquid') {
      throw new Error(`${link} is an app called liquid, and that is what holds the plugins of this computer. Its maker has to give it another name`)
    }

    rmSync(join(part, '.liquid', 'id'), { force: true })
    const to = join(appsDir, name)
    if (existsSync(to)) {
      let existing: Record<string, any> = {}
      try { existing = readJson(join(to, 'liquid.json')) } catch { /* not a valid liquid.json */ }
      const existingFrom = typeof existing.from === 'string' ? existing.from.replace(/\s+\S+$/, '') : undefined
      const norm = (l: string) => l.replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase()
      if (existingFrom && norm(existingFrom) !== norm(cleanFrom)) {
        throw new Error(`you have another app called ${name} already, from ${existingFrom}. To have this one too, give it a name of its own: liquid install ${rawLink} --as NAME`)
      }
      throw new Error(`${name} is installed already, in ${to}. It may have changes of yours, so nothing was replaced. \`${name} update\` gets what is new and keeps them`)
    }

    const commit = await git(typed, part, 'rev-parse', 'HEAD')
    settings.from = `${cleanFrom} ${commit}`
    writeFileSync(join(part, 'liquid.json'), `${JSON.stringify(settings, null, 2)}\n`)
    if (!scriptPath(part, name)) writeScript(part, name)
    renameSync(part, to)
    const folder = safeReal(to)

    const existingData = findDataForApp(root, folder)
    const known = Boolean(existingData && existsSync(join(existingData, 'liquid.db')))
    try {
      if (known) {
        await liquid(typed, '--app', folder, 'load', '--who', 'install', '-m', `installed again from ${link}`)
      } else {
        await liquid(typed, '--app', folder, 'start')
      }
    } catch (e) {
      await liquid(typed, '--app', folder, 'stop').catch(() => {})
      const createdData = findDataForApp(root, folder) ?? existingData
      rmSync(folder, { recursive: true, force: true })
      if (!known && createdData) rmSync(createdData, { recursive: true, force: true })
      throw new Error(`${name} was not installed, because it does not start: ${(e as Error).message}`)
    }

    const more = known ? '\nIt was here before, and what it kept is still there.' : ''
    return installedMsg(typed, folder, name, more)
  } finally {
    rmSync(part, { recursive: true, force: true, maxRetries: 5 })
  }
}

function installedMsg(typed: Typed, folder: string, name: string, more: string): string {
  const script = scriptPath(folder, name)
  const liquidBin = typed.liquid ?? 'liquid'
  const full = script ? quoted(script) : `${quoted(liquidBin)} --app ${quoted(folder)}`
  let how: string
  if (!script) {
    how = `Use it with: ${full} help\n(it has no command of its own)`
  } else {
    const err = linkCommand(typed, name, script)
    how = err ? `Use it with: ${full} help\n(${err})` : `Use it by its name: ${name} help`
  }
  return `Installed ${name}. ${how}\nIts source is in ${folder}, yours to change.${more}\n\n${connecting(name, full)}`
}

function connecting(name: string, command: string): string {
  return `Agents use ${name} through MCP. To add it to yours:
  Claude Code   claude mcp add --scope user ${name} -- ${command} mcp
  Codex         codex mcp add ${name} -- ${command} mcp
  OpenCode      opencode mcp add --global ${name} -- ${command} mcp
Any other: a local (stdio) MCP server with the command \`${command} mcp\`. An agent that is running sees it after a restart.
An agent with a shell can also just type the command.`
}

function linkCommand(typed: Typed, name: string, script: string): string | undefined {
  const home = env(typed, 'HOME') || homedir()
  if (!home) return 'HOME is not set'
  const bin = join(home, '.local', 'bin')
  const to = join(bin, scriptName(name))
  try {
    if (lstatSync(to).isSymbolicLink() && readlinkSync(to) === script) return undefined
    return `there is a command ${name} already, so this one was not added`
  } catch {
    // does not exist yet
  }
  if (onPath(typed, name)) return `there is a command ${name} already, so this one was not added`
  mkdirSync(bin, { recursive: true })
  symlinkSync(script, to)
  if (onPath(typed, name)) return undefined
  return `${bin} is not on your PATH. Once it is, \`${name}\` is enough`
}

function writeScript(folder: string, name: string): string | undefined {
  if (name === 'liquid') return `An app named liquid gets no command of its own: it would hide Liquid's.`
  const f = join(folder, scriptName(name))
  if (existsSync(f)) return `${scriptName(name)} is there already, so the app has no command of its own; use \`liquid\`.`
  if (process.platform === 'win32') {
    writeFileSync(f, `@echo off\r\nif defined LIQUID (set "liquid=%LIQUID%") else (set "liquid=liquid")\r\n"%liquid%" --as ${name} --app "%~dp0." %*\r\n`)
  } else {
    writeFileSync(f, `#!/bin/sh
# The command of the app ${name}. It can be linked into a folder on your PATH.
here=$(dirname -- "$(readlink -f -- "$0")")
liquid=\${LIQUID:-$(command -v liquid || echo "$HOME/.local/bin/liquid")}
command -v "$liquid" >/dev/null 2>&1 || { echo "${name} runs on Liquid, which was not found." >&2; exit 127; }
exec "$liquid" --as ${name} --app "$here" "$@"
`)
    chmodSync(f, 0o755)
  }
  return undefined
}

function callIt(folder: string, name: string): void {
  const f = join(folder, 'liquid.json')
  const settings = readJson(f)
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) {
    throw new Error(`the app cannot be called "${name}": use lowercase letters, digits, - and _, starting with a letter`)
  }
  settings.name = name
  writeFileSync(f, `${JSON.stringify(settings, null, 2)}\n`)
}

function findDataForApp(root: string, folder: string): string | undefined {
  if (!existsSync(root)) return undefined
  const target = safeReal(folder)
  try {
    const idFile = join(folder, '.liquid', 'id')
    if (existsSync(idFile)) {
      const id = readFileSync(idFile, 'utf8').split('\n')[0]?.trim()
      if (id && existsSync(join(root, id))) return join(root, id)
    }
  } catch { /* ignore */ }
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'apps') continue
      const data = join(root, entry.name)
      const aboutFile = join(data, 'app.json')
      if (!existsSync(aboutFile)) continue
      try {
        const about = JSON.parse(readFileSync(aboutFile, 'utf8'))
        if (typeof about.folder === 'string' && safeReal(about.folder) === target) return data
      } catch { /* skip unreadable */ }
    }
  } catch { /* ignore */ }
  return undefined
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

function isPluginDir(dir: string): boolean {
  try {
    return readdirSync(dir).some((e) => e.startsWith('server.') || e === 'plugin.json' || e === 'language.json' || e === 'package.blood')
  } catch {
    return false
  }
}

function scriptName(name: string): string { return process.platform === 'win32' ? `${name}.cmd` : name }
function scriptPath(folder: string, name: string): string | undefined {
  const p = join(folder, scriptName(name))
  return existsSync(p) ? p : undefined
}

function onPath(typed: Typed, cmd: string): boolean {
  const pathEnv = env(typed, 'PATH') || ''
  const sep = process.platform === 'win32' ? ';' : ':'
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue
    if (existsSync(join(dir, scriptName(cmd)))) return true
  }
  return false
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

function withoutPassword(link: string, cwd?: string): string {
  if (!link.includes('://')) {
    const resolved = cwd ? resolve(cwd, link) : resolve(link)
    return existsSync(resolved) ? safeReal(resolved) : link
  }
  const idx = link.indexOf('://')
  const proto = link.slice(0, idx)
  const rest = link.slice(idx + 3)
  const slash = rest.indexOf('/')
  const host = slash >= 0 ? rest.slice(0, slash) : rest
  const path = slash >= 0 ? rest.slice(slash + 1) : ''
  const cleanHost = host.includes('@') ? host.slice(host.lastIndexOf('@') + 1) : host
  return `${proto}://${cleanHost}/${path}`
}

function takeOption(words: string[], name: string): string | undefined {
  const idx = words.indexOf(name)
  if (idx < 0) return undefined
  if (idx + 1 >= words.length) throw new Error(`${name} needs a value`)
  const val = words[idx + 1]
  words.splice(idx, 2)
  return val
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
function readJson(file: string): Record<string, any> { return JSON.parse(readFileSync(file, 'utf8')) }
function quoted(s: string): string { return /^[A-Za-z0-9_./:@=+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'` }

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

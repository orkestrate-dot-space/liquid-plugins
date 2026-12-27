// The command `list`: shows your apps and global plugins, or the plugins of one app.
// This is Liquid's own, and yours to change: edit it, then `liquid load -g -m "why"`. `liquid list --original` is always the one it came with.
import { stopped } from 'liquid'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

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

const BUILTIN_COMMANDS = new Set(['update', 'install', 'uninstall', 'run', 'remove', 'list', 'apply'])

const HELP = `list: show your apps and global plugins, or the plugins of one app.

  liquid list       your apps, and the plugins you have for every app
  liquid list -g    the plugins in Liquid itself
  <app> list        the plugins of that app and where each came from`

export async function list(typed: Typed): Promise<string> {
  const words = typed.words ?? []
  if (words.includes('--help') || words.includes('-h')) return HELP

  // App-scoped: list plugins in this app and where each came from.
  if (typed.app) {
    return listedPlugins(typed.app).join('\n')
  }

  // Global: list every app in data_root (none is started).
  const root = dataRoot(typed)
  const globalDir = safeReal(join(root, 'apps', 'liquid'))
  const apps: Array<{ name: string; version: string; running: boolean; folder: string }> = []

  if (existsSync(root)) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'apps') continue
      const data = join(root, entry.name)
      const aboutFile = join(data, 'app.json')
      if (!existsSync(aboutFile)) continue
      let about: Record<string, any>
      try { about = JSON.parse(readFileSync(aboutFile, 'utf8')) } catch { continue }
      if (typeof about.version !== 'number') continue
      const folder = String(about.folder ?? '')
      if (!folder || safeReal(folder) === globalDir) continue
      const running = await isRunning(typed, folder, data)
      if (!running && !existsSync(join(folder, 'liquid.json'))) continue
      apps.push({ name: String(about.name ?? ''), version: String(about.version), running, folder })
    }
  }

  apps.sort((a, b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder))
  const wide = Math.max(4, ...apps.map((a) => a.name.length))
  const row = (name: string, version: string, status: string, folder: string) =>
    `${name.padEnd(wide)}  ${version.padStart(7)}  ${status.padEnd(7)}  ${folder}`

  const out: string[] = []
  if (!apps.length) out.push('No apps yet.')
  else out.push(row('NAME', 'VERSION', 'STATUS', 'FOLDER'))
  for (const a of apps) out.push(row(a.name, a.version, a.running ? 'running' : 'stopped', a.folder))

  const mine = listedPlugins(join(root, 'apps', 'liquid')).filter((l) => !BUILTIN_COMMANDS.has(l.split(/\s+/)[0] ?? ''))
  if (mine.length) {
    out.push(`\nFor every app (\`liquid add NAME\` puts one in an app):\n${mine.map((l) => `  ${l}`).join('\n')}\n`)
  }
  out.push(`(Listed from ${root}; apps run with LIQUID_DATA elsewhere are not seen.)`)
  return out.join('\n')
}

function listedPlugins(app: string): string[] {
  const dir = join(app, 'plugins')
  if (!existsSync(dir)) return []
  const names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  const wide = Math.max(0, ...names.map((n) => n.length))
  return names.map((p) => {
    let about: Record<string, any> = {}
    try { about = JSON.parse(readFileSync(join(dir, p, 'plugin.json'), 'utf8')) } catch { /* ignore */ }
    const from = typeof about.from === 'string' ? about.from : ''
    const space = from.lastIndexOf(' ')
    const tail = space >= 0 ? `  ${from.slice(0, space)} ${from.slice(space + 1, space + 9)}` : ''
    return `${p.padEnd(wide)}${tail}`.trimEnd()
  })
}

async function isRunning(typed: Typed, folder: string, data: string): Promise<boolean> {
  if (process.platform !== 'win32') {
    const sock = join(data, 'sock')
    if (sock.length < 100 && !existsSync(sock)) return false
  }
  const p = Bun.spawn([typed.liquid ?? 'liquid', '--app', folder, 'status'], {
    cwd: tmpdir(),
    env: { ...process.env, ...typed.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: stopped(),
  })
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited])
  return code === 0 && !out.includes('is not running')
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

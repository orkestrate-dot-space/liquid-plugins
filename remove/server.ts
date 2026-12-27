// The command `remove`: removes an app and all its data after listing what would be deleted.
// This is Liquid's own, and yours to change: edit it, then `liquid load -g -m "why"`. `liquid remove --original` is always the one it came with.
import { stopped } from 'liquid'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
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

const HELP = `remove: remove an app and all its data.

  liquid remove NAME           list what would be deleted (nothing is removed yet)
  liquid remove NAME --yes     delete the app and all its data (short: -y)
  <app> remove                 remove that app (lists first; add --yes to delete)
  <app> remove PLUGIN          explains how to remove one plugin from the app`

export async function remove(typed: Typed): Promise<string> {
  const words = [...(typed.words ?? [])]
  if (words.includes('--help') || words.includes('-h')) return HELP

  const hasYes = takeFlag(words, '--yes')
  const hasY = takeFlag(words, '-y')
  const sure = hasYes || hasY
  const first = words[0]

  // App-scoped: `notes remove` removes the app; `notes remove PLUGIN` explains how to delete the plugin folder.
  if (typed.app) {
    const me = typed.command || 'liquid'
    if (first) {
      const pluginDir = join(typed.app, 'plugins', first)
      if (!existsSync(pluginDir)) {
        throw new Error(`${me} has no plugin ${first}. \`${me} remove\` without a name removes ${me} itself`)
      }
      throw new Error(`To take the plugin ${first} out of ${me}, remove the folder ${pluginDir}, then: ${me} load -m "why"\n(\`${me} remove\` without a name removes ${me} itself.)`)
    }
    return removeApp(typed, typed.app, sure, `${me} remove`)
  }

  // Global: `liquid remove NAME|FOLDER [--yes]`
  if (!first) throw new Error(`say which app: liquid remove NAME`)
  return removeApp(typed, first, sure, `liquid remove ${quoted(first)}`)
}

async function removeApp(typed: Typed, which: string, sure: boolean, again: string): Promise<string> {
  const root = dataRoot(typed)
  const named = knownApps(root)
  const cwd = typed.cwd || process.cwd()
  const folderReal = existsSync(resolve(cwd, which)) ? safeReal(resolve(cwd, which)) : undefined

  let found = named.filter((a) => a.about.name === which)
  if (!found.length || which.includes('/') || which === '.') {
    found = named.filter((a) => folderReal && safeReal(String(a.about.folder ?? '')) === folderReal)
  }

  if (!found.length) {
    throw new Error(`there is no app ${which}. \`liquid list\` shows every app`)
  }
  if (found.length > 1) {
    const lines = found.map((a) => `  liquid remove ${quoted(String(a.about.folder ?? ''))}`)
    throw new Error(`there are ${found.length} apps called ${which}. Say the folder of the one you mean:\n${lines.join('\n')}`)
  }

  const { data, about } = found[0]!
  const name = String(about.name ?? which)
  const folder = String(about.folder ?? '')
  const appsDir = safeReal(join(root, 'apps'))
  const installed = folder !== '' && safeReal(join(folder, '..')) === appsDir && existsSync(join(folder, 'liquid.json'))
  const link = findBinLink(typed, name, folder)

  const goes: string[] = [
    `  ${data}  all that its plugins saved, and its ${about.version ?? 0} versions`,
  ]
  if (installed) goes.push(`  ${folder}  its source, with your changes`)
  if (link) goes.push(`  ${link}  the link to its command`)
  const stays = installed || !folder || !existsSync(folder) ? '' : `\nIts source in ${folder} stays.`

  if (!sure) {
    throw new Error(`This removes ${name} from this computer, and cannot be undone:\n${goes.join('\n')}${stays}\nNothing is removed yet. To do it: ${again} --yes`)
  }

  stopped().throwIfAborted()
  if (folder && existsSync(join(folder, 'liquid.json'))) {
    await liquid(typed, '--app', folder, 'stop').catch(() => {})
  }
  if (link) unlinkSync(link)
  if (installed) rmSync(folder, { recursive: true, force: true })
  else if (folder && existsSync(folder)) rmSync(join(folder, '.liquid', 'id'), { force: true })
  rmSync(data, { recursive: true, force: true })

  return `Removed ${name}:\n${goes.join('\n')}${stays}\nAn agent that was told of it still has it in its own settings.`
}

function findBinLink(typed: Typed, name: string, folder: string): string | undefined {
  if (!folder) return undefined
  const home = env(typed, 'HOME') || homedir()
  if (!home) return undefined
  const script = join(folder, process.platform === 'win32' ? `${name}.cmd` : name)
  const link = join(home, '.local', 'bin', process.platform === 'win32' ? `${name}.cmd` : name)
  try {
    if (lstatSync(link).isSymbolicLink()) {
      const target = readlinkSync(link)
      if (target === script || safeReal(target) === safeReal(script)) return link
    }
  } catch { /* not present */ }
  return undefined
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

function takeFlag(words: string[], name: string): boolean {
  const idx = words.indexOf(name)
  if (idx < 0) return false
  words.splice(idx, 1)
  return true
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

// The command `update`: gets what the maker of an app has changed, and puts it together with what was changed here.
// This is Liquid's own, and yours to change: edit it, then `liquid load -g -m "why"`. `update --original` is always the one it came with.
import { stopped } from 'liquid'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** What is known of the command that was typed. */
interface Typed {
  /** The folder of the app. */
  app: string
  /** What was typed after `update`. */
  words?: string[]
  /** Who typed it, for the list of versions. */
  who?: string
  /** What to type before a command for this app, such as `openswarm`. */
  command?: string
  /** Where Liquid is, and what it and Git need to know from whoever typed this. */
  liquid?: string
  env?: Record<string, string>
}

/** Gets the latest release from the maker of the app, or of one of its plugins, and keeps your own changes.
 * Uses the newest semver release tag when the repo has release tags; otherwise tracks HEAD.
 * Flags: --dry-run (preview only), --head (track HEAD even when release tags exist). */
export async function update(typed: Typed): Promise<string> {
  const words = typed.words ?? []
  const look = words.includes('--dry-run')
  const useHead = words.includes('--head')
  const [plugin, ...more] = words.filter((w) => w !== '--dry-run' && w !== '--head')
  if (more.length || plugin?.startsWith('-')) throw new Error(`update takes the name of one plugin, or none, --dry-run, and --head`)
  const { name, from } = read(join(typed.app, 'liquid.json'))
  // The app itself when it came from someone, and otherwise every plugin that did.
  const all = plugin ? [plugin] : from ? [undefined] : plugins(typed.app).filter((p) => about(typed.app, p).from)
  if (!all.length) throw new Error(`${name} did not come from someone else, and neither did any of its plugins, so there is nothing to update from${await cloned(typed)}`)
  const said: string[] = []
  for (const p of all) try { said.push(await one(typed, p, look, useHead)) } catch (e) { throw new Error([...said, (e as Error).message].join('\n')) }
  return said.join('\n')
}

/** Updates the app, or one plugin of it, and says what happened. */
async function one(typed: Typed, plugin: string | undefined, look: boolean, useHead: boolean): Promise<string> {
  if (plugin && !plugins(typed.app).includes(plugin)) throw new Error(`there is no plugin ${plugin}`)
  const is = plugin ? { ...about(typed.app, plugin), name: plugin } : read(join(typed.app, 'liquid.json'))
  // The link of the maker's repository, and the commit that this was made from.
  const [, link, commit] = /^(.*) (\S+)$/.exec(is.from ?? '') ?? []
  if (!link || !commit) throw new Error(`${is.name} does not say where it came from, so there is nothing to update it from. ${plugin ? 'Its plugin.json' : 'Its liquid.json'} says that in "from": the link and the commit it was made from`)

  const part = mkdtempSync(join(tmpdir(), 'liquid-update-'))
  try {
    const [theirs, base] = [join(part, 'theirs'), join(part, 'base')]
    await liquid(typed, 'get', link, theirs)
    const head = await git(typed, theirs, 'rev-parse', 'HEAD')
    // Respect explicit pinned refs in `from` (e.g. repo#v1.0.0) and --head.
    const pinned = /#[^/]+$/.test(link)
    const release = useHead || pinned ? null : await latestReleaseTag(typed, theirs)
    const newest = release ? release.commit : head
    const untaggedAhead = Boolean(release && release.commit !== head)
    const headCmd = `${typed.command ?? 'liquid'} update${plugin ? ` ${plugin}` : ''} --head`

    if (newest === commit) {
      if (!release) return `${is.name} has nothing new.`
      if (untaggedAhead) return `${is.name} has nothing new (at ${release.tag}; newer untagged commits exist — to take them: ${headCmd}).`
      return `${is.name} has nothing new (at ${release.tag}).`
    }
    if (release && await isAncestor(typed, theirs, newest, commit)) {
      return `${is.name} is already ahead of the latest release (${release.tag}). To take newer untagged commits: ${headCmd}`
    }

    // Check out the chosen release tag so merge uses its tree rather than HEAD.
    if (release && newest !== head) {
      await git(typed, theirs, 'checkout', '-q', '--detach', newest)
    }

    // Theirs as it was when it came here: what they changed since is the difference.
    cpSync(theirs, base, { recursive: true })
    const back = () => git(typed, base, 'checkout', '-q', commit)
    await back().catch(() => git(typed, base, 'fetch', '-q', 'origin', commit).then(back)).catch(() => {
      throw new Error(`${link} no longer has the version that ${is.name} was made from (${commit}), so what is new cannot be told. Compare the two yourself`)
    })
    const news = await what_is_new(typed, base, commit, newest)
    const heading = release ? `Updating ${is.name} to ${release.tag}.\n` : ''
    const shown = heading + (news.length ? `New in ${is.name}:\n${news.join('\n')}\n` : '')
    const note = untaggedAhead ? `\nNewer untagged commits exist on HEAD. To take them instead: ${headCmd}` : ''
    if (look) return `${shown}\n${await git(typed, base, 'diff', '--no-color', commit, newest)}${note}\nNothing has changed here.`

    stopped().throwIfAborted()
    // Liquid puts the two together with what is here, tries the result, and only then makes it live.
    const merge = ['--app', typed.app, 'merge', base, theirs, '--from', `${link} ${newest}`, '--who', typed.who ?? 'someone', '-m', in_short(news)]
    try { return shown + await liquid(typed, ...merge, ...plugin ? ['--plugin', plugin] : []) + note } catch (e) { throw new Error(shown + (e as Error).message) }
  } finally { rmSync(part, { recursive: true, force: true, maxRetries: 5 }) }
}

/** Parses stable semver release tags (v1.2.3 or 1.2.3), ignoring prereleases. */
function parseRelease(tag: string): [number, number, number, number] | null {
  const m = /^(v?)(\d+)\.(\d+)\.(\d+)$/.exec(tag)
  if (!m) return null
  // Prefer `v`-prefixed tags deterministically when both v1.0.0 and 1.0.0 exist.
  return [Number(m[2]), Number(m[3]), Number(m[4]), m[1] ? 1 : 0]
}

/** Finds the newest stable semver release tag and resolves it to its commit SHA (works for annotated and lightweight tags). */
async function latestReleaseTag(typed: Typed, repo: string): Promise<{ tag: string; commit: string } | null> {
  const raw = await git(typed, repo, 'tag', '--list')
  if (!raw) return null
  const tags = raw
    .split('\n')
    .map((t) => t.trim())
    .map((tag) => ({ tag, v: parseRelease(tag) }))
    .filter((x): x is { tag: string; v: [number, number, number, number] } => x.v !== null)
    .sort((a, b) => {
      for (let i = 0; i < 4; i++) {
        if (b.v[i]! !== a.v[i]!) return b.v[i]! - a.v[i]!
      }
      return 0
    })
  const best = tags[0]
  if (!best) return null
  const commit = await git(typed, repo, 'rev-parse', '--verify', `${best.tag}^{commit}`)
  return { tag: best.tag, commit }
}

/** Returns true if commit `older` is an ancestor of `newer`. */
async function isAncestor(typed: Typed, repo: string, older: string, newer: string): Promise<boolean> {
  const p = Bun.spawn(['git', 'merge-base', '--is-ancestor', older, newer], {
    cwd: repo,
    env: { ...process.env, ...typed.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    signal: stopped(),
  })
  return (await p.exited) === 0
}

/** What the maker says of each change between two commits: the whole message, and only its first line when that gets long. */
async function what_is_new(typed: Typed, repository: string, from: string, to: string): Promise<string[]> {
  const log = await git(typed, repository, 'log', '--no-merges', '--format=%x00%s%n%b', '-50', `${from}..${to}`)
  let long = 0
  return log.split('\0').map((m) => m.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^(co-authored-by|signed-off-by):/i.test(l))).filter((m) => m.length).map((m) => {
    long += m.join('').length
    return (long < 6000 ? m : m.slice(0, 1)).map((l, i) => (i ? '      ' : '  ') + l).join('\n')
  })
}
/** The newest of those as one line, for the list of versions and for a conflict. */
function in_short(news: string[]): string {
  const first = (news[0] ?? 'what is new').trim().split('\n')[0]!.slice(0, 100)
  return news.length > 1 ? `${first} (and ${news.length - 1} more)` : first
}

/** Said when an app is a clone that someone works in, and so has no `from`. */
async function cloned(typed: Typed): Promise<string> {
  const link = existsSync(join(typed.app, '.git')) && await git(typed, typed.app, 'remote', 'get-url', 'origin').catch(() => '')
  return link ? `. Its folder is a Git clone of ${link.replace(/\/\/[^/@]*@/, '//')}. To get what is new: \`git pull\` in ${typed.app}, then: ${typed.command ?? 'liquid'} load -m "why"` : ''
}

const read = (file: string): Record<string, any> => JSON.parse(readFileSync(file, 'utf8'))
const plugins = (app: string): string[] => existsSync(join(app, 'plugins')) ? readdirSync(join(app, 'plugins'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []
const about = (app: string, plugin: string): Record<string, any> => { try { return read(join(app, 'plugins', plugin, 'plugin.json')) } catch { return {} } }

const git = (typed: Typed, folder: string, ...args: string[]) => run(typed, folder, ['git', ...args])
const liquid = (typed: Typed, ...args: string[]) => run(typed, tmpdir(), [typed.liquid ?? 'liquid', ...args])
/** Runs a program and gives what it says. Nobody is there to answer a question, so it cannot ask one. */
async function run(typed: Typed, cwd: string, command: string[]): Promise<string> {
  const p = Bun.spawn(command, { cwd, env: { ...process.env, ...typed.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', signal: stopped() })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code) throw new Error(err.trim() || `${command.slice(0, 2).join(' ')} failed`)
  return out.trim()
}

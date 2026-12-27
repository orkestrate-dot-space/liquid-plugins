// Keeps every version of the app's source, in place of Liquid's own history: a folder for each.
import { folder } from 'liquid'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const at = (n: number): string => join(folder(), String(n))

/** The versions it has, each with who made it and why. */
export const list = () => (existsSync(folder()) ? readdirSync(folder()) : []).filter((n) => /^\d+$/.test(n)).map((n) => JSON.parse(readFileSync(join(at(+n), 'about.json'), 'utf8'))).sort((a, b) => a.n - b.n)

/** Keeps a version. Its files are in `from`, which is gone after this returns. */
export function save({ n, who, why, at: when, folder: from }: { n: number, who: string, why: string, at: string, folder: string }) {
  const part = `${at(n)}.part`
  rmSync(part, { recursive: true, force: true })
  mkdirSync(part, { recursive: true })
  cpSync(from, join(part, 'files'), { recursive: true, verbatimSymlinks: true })
  writeFileSync(join(part, 'about.json'), JSON.stringify({ n, who, why, at: when }))
  rmSync(at(n), { recursive: true, force: true })
  renameSync(part, at(n))
}

/** Puts the files of a version in an empty folder. */
export const read = ({ n, folder: to }: { n: number, folder: string }) => { cpSync(join(at(n), 'files'), to, { recursive: true, verbatimSymlinks: true }) }

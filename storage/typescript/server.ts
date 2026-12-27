// Keeps what the plugins save, in place of Liquid's own storage: one readable JSON file for each state.
import { folder } from 'liquid'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { join } from 'node:path'

interface Entry { key: string, value: unknown, /** 1 when it is new, and one more with every write. */ rev: number }

const open = new Map<string, Map<string, Entry>>()
/** `notes/log` is the state `log` of the plugin `notes`. */
const file = (state: string): string => join(folder(), `${encodeURIComponent(state)}.json`)
function entries(state: string): Map<string, Entry> {
  let all = open.get(state)
  if (!all) open.set(state, all = new Map(existsSync(file(state)) ? JSON.parse(readFileSync(file(state), 'utf8')).map((e: Entry) => [e.key, e]) : []))
  return all
}
/** On disk, or not at all: a crash in the middle leaves the file as it was. */
function save(state: string): void {
  mkdirSync(folder(), { recursive: true })
  const part = `${file(state)}.part`
  const f = openSync(part, 'w')
  writeSync(f, '[\n' + [...entries(state).values()].map((e) => JSON.stringify(e)).join(',\n') + '\n]\n')
  fsyncSync(f)
  closeSync(f)
  renameSync(part, file(state))
}

/** One entry, or null. */
export const read = ({ state, key }: { state: string, key: string }) => entries(state).get(key) ?? null

/** Every entry of a state. */
export const list = ({ state }: { state: string }) => [...entries(state).values()]

/** Keeps a value, or removes it. What it returns does not matter; when it returns, the value is safe. */
export function write({ state, key, value, remove }: { state: string, key: string, value?: any, remove?: boolean }) {
  const all = entries(state)
  const was = all.get(key)
  if (remove) all.delete(key)
  else all.set(key, { key, value, rev: (was?.rev ?? 0) + 1 })
  try { save(state) } catch (e) { open.delete(state); throw e }
}

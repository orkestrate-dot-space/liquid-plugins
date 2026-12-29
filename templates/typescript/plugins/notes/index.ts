import { state } from 'liquid'

const notes = state<string>('notes')

/** Save a note under a key. */
export async function save({ key, text }: { key: string, text: string }): Promise<string> {
  await notes.set(key, text)
  return `Saved ${key}.`
}

/** Get a saved note by key. @readonly */
export async function get({ key }: { key: string }): Promise<string | null> {
  return (await notes.get(key)) ?? null
}

/** List all saved notes. @readonly */
export async function list(): Promise<{ key: string, value: string }[]> {
  return await notes.all()
}

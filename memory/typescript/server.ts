// Keeps things word for word and never rewrites them. The agent that asks decides what matters, when it needs it.
import { caller, state } from 'liquid'

interface Entry { text: string, /** Who kept it. */ from: string }
const log = state<Entry>('log')

/** Keeps something for later, word for word: what happened, what was decided and why, what somebody said. */
export async function remember({ text }: { text: string }) {
  // Keys begin with the time, so the log stays in order.
  const key = `${new Date().toISOString().slice(0, -1)}-${crypto.randomUUID().slice(0, 8)}`
  await log.set(key, { text, from: caller() })
  return `Kept as ${key}.`
}

/** Finds what was kept, best match first. Any of the words will do, so give several; "quoted words" stay together. @readonly */
export async function search({ text, limit = 10 }: { text: string, limit?: number }) {
  return show(await log.search(text, limit))
}

/** What was kept just before and after an entry that search found. @readonly */
export async function around({ key, count = 5 }: { key: string, count?: number }) {
  const [before, after] = await Promise.all([log.all({ to: key, limit: count + 1, last: true }), log.all({ from: key, limit: count + 1 })])
  return show([...before.filter((e) => e.key !== key), ...after])
}

/** The last things that were kept, oldest first. @readonly */
export async function recent({ limit = 10 }: { limit?: number }) {
  return show(await log.all({ limit, last: true }))
}

const show = (found: { key: string, value: Entry }[]): string =>
  found.map((e) => `[${e.key}] ${e.value.from}: ${e.value.text}`).join('\n') || 'Nothing found.'

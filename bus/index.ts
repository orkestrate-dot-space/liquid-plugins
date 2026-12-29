// Cordis-style scoped pub/sub plugin for Liquid.
// Subscriptions are automatically cleaned up when a plugin exits, crashes, or swaps (liquid.plugin.ended).
import * as liquid from 'liquid'
import { call, caller, inspect, state } from 'liquid'
import { randomUUID } from 'node:crypto'

export interface Subscription {
  id: string
  topic: string
  plugin: string
  instance?: string
  /** The running program that made it, if a plugin did. */
  by?: string
  tool: string
  once?: boolean
  createdAt: number
}

const subs = state<Subscription>('bus')
const ended = new Set<string>()
/** Not in the TypeScript builder of 0.2.0, which an app may still have. Then it works, and cleans up nothing. */
const callerInstance = (): string | undefined => liquid.callerInstance?.()

/** Removes what these programs subscribed to. */
async function forget(gone: (by: string) => boolean, rows: { key: string, value: Subscription }[]): Promise<number> {
  const theirs = rows.filter(({ value }) => value.by && gone(value.by))
  for (const { key } of theirs) await subs.remove(key)
  return theirs.length
}

/** Nobody says so when a program ends while Liquid or this plugin is not running. */
export async function start(): Promise<void> {
  const rows = await subs.all()      // before asking what runs, so that whoever made one of these is on the list, or gone
  const runs = new Set((await inspect()).programs.filter((p) => p.running).map((p) => p.instanceId))
  await forget((by) => !runs.has(by), rows)
}

/** Match exact topic, single-segment wildcard (*), or multi-segment wildcard (**). */
function topicMatches(pattern: string, topic: string): boolean {
  if (pattern === '*' || pattern === '**' || pattern === topic) return true
  const pat = pattern.split('.')
  const seg = topic.split('.')
  let i = 0
  let j = 0
  while (i < pat.length && j < seg.length) {
    if (pat[i] === '**') {
      if (i === pat.length - 1) return true
      for (let k = j; k <= seg.length; k++) {
        if (topicMatches(pat.slice(i + 1).join('.'), seg.slice(k).join('.'))) return true
      }
      return false
    }
    if (pat[i] !== '*' && pat[i] !== seg[j]) return false
    i += 1
    j += 1
  }
  while (i < pat.length && pat[i] === '**') i += 1
  return i === pat.length && j === seg.length
}

/** Subscribe a plugin tool to a topic (exact or wildcard like "swarm.*" / "swarm.**"). */
export async function subscribe(input: {
  topic: string
  tool: string
  plugin?: string
  instance?: string
  once?: boolean
}): Promise<Subscription> {
  if (!input.topic || !input.tool) {
    throw new Error('bus.subscribe requires topic and tool')
  }
  const plugin = input.plugin ?? caller()
  const by = callerInstance()
  if (by && ended.has(by)) throw new Error('the plugin that subscribes has ended')
  const id = `sub_${randomUUID().replace(/-/g, '').slice(0, 12)}`
  const record: Subscription = {
    id,
    topic: input.topic,
    plugin,
    ...(input.instance ? { instance: input.instance } : {}),
    ...(by ? { by } : {}),
    tool: input.tool,
    ...(input.once ? { once: true } : {}),
    createdAt: Date.now(),
  }
  await subs.set(id, record)
  return record
}

/** Unsubscribe by subscription id, or by any combination of topic / plugin / tool. */
export async function unsubscribe(input: {
  id?: string
  topic?: string
  plugin?: string
  tool?: string
}): Promise<{ removed: number }> {
  if (input.id) {
    const existing = await subs.get(input.id)
    if (!existing) return { removed: 0 }
    await subs.remove(input.id)
    return { removed: 1 }
  }
  if (!input.topic && !input.plugin && !input.tool) {
    throw new Error('bus.unsubscribe requires id, or at least one of topic, plugin, or tool')
  }
  const rows = await subs.all()
  let removed = 0
  for (const { key, value } of rows) {
    if (input.topic && value.topic !== input.topic) continue
    if (input.plugin && value.plugin !== input.plugin) continue
    if (input.tool && value.tool !== input.tool) continue
    await subs.remove(key)
    removed += 1
  }
  return { removed }
}

/**
 * Publish an event to all matching subscribers.
 * By default fans out concurrently without blocking on slow subscribers' order.
 * Pass `sync: true` to await subscribers sequentially.
 */
export async function publish(input: {
  topic: string
  payload?: unknown
  sync?: boolean
}): Promise<{ topic: string, matched: number, delivered: number, failed: { id: string, tool: string, error: string }[], removedOnce: number }> {
  if (!input.topic) throw new Error('bus.publish requires topic')
  const rows = await subs.all()
  const matches = rows.map((r) => r.value).filter((s) => topicMatches(s.topic, input.topic))
  const failed: { id: string, tool: string, error: string }[] = []
  let delivered = 0
  let removedOnce = 0

  const deliver = async (sub: Subscription): Promise<void> => {
    try {
      await call(sub.tool, {
        topic: input.topic,
        payload: input.payload ?? null,
        subscriptionId: sub.id,
      })
      delivered += 1
    } catch (e) {
      failed.push({ id: sub.id, tool: sub.tool, error: e instanceof Error ? e.message : String(e) })
    }
    if (sub.once) {
      await subs.remove(sub.id)
      removedOnce += 1
    }
  }

  if (input.sync) {
    for (const sub of matches) await deliver(sub)
  } else {
    await Promise.allSettled(matches.map(deliver))
  }

  return { topic: input.topic, matched: matches.length, delivered, failed, removedOnce }
}

/** List active topic patterns and their subscriber counts. @readonly */
export async function topics(input: {
  prefix?: string
} = {}): Promise<{ topics: { topic: string, count: number, subscribers: { id: string, plugin: string, tool: string, once?: boolean }[] }[] }> {
  const rows = await subs.all()
  const grouped = new Map<string, { id: string, plugin: string, tool: string, once?: boolean }[]>()
  for (const { value } of rows) {
    if (input.prefix && !value.topic.startsWith(input.prefix)) continue
    const list = grouped.get(value.topic) ?? []
    list.push({ id: value.id, plugin: value.plugin, tool: value.tool, ...(value.once ? { once: true } : {}) })
    grouped.set(value.topic, list)
  }
  const out = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([topic, subscribers]) => ({ topic, count: subscribers.length, subscribers }))
  return { topics: out }
}

/** Removes the subscriptions of a program that ended. A new version of the same plugin keeps its own. */
export async function on({ hook, value }: { hook: string, value: any }): Promise<any> {
  if (hook !== 'liquid.plugin.ended') return value
  ended.add(value.instanceId)
  return { ...value, busSubscriptionsRemoved: await forget((by) => by === value.instanceId, await subs.all()) }
}

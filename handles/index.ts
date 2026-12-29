// Pure plugin for cross-process live object handles (0 core LOC).
// Owners mint lease-tracked refs; callers call <owner>.__handle_call directly (2 hops).
// Core's liquid.plugin.ended hook automatically cleans up handles when an owner or holder ends.
import * as liquid from 'liquid'
import { call, caller, inspect, state } from 'liquid'
import { randomUUID } from 'node:crypto'

export interface HandleRef {
  $handle: string
  owner: string
  instance: string
  type: string
  methods: string[]
  shm?: string
}

interface HolderLease {
  holder?: string
  /** The running program that holds it, if a plugin does. */
  by?: string
  instance?: string
  count: number
  expiresAt?: number
}

interface LeaseRecord {
  ref: HandleRef
  /** By holder, and by running program when a plugin holds it. */
  holders: Record<string, HolderLease>
  /** The running program that minted it, if a plugin did. */
  by?: string
  createdAt: number
  ttlMs?: number
}

const leases = state<LeaseRecord>('handles')
const ended = new Set<string>()
/** Not in the TypeScript builder of 0.2.0, which an app may still have. Then it works, and cleans up nothing. */
const callerInstance = (): string | undefined => liquid.callerInstance?.()

const seat = (holder: string, by?: string): string => by ? `${holder} ${by}` : holder
const holderOf = ([key, h]: [string, HolderLease]): string => h.holder ?? key

function calledBy(): string | undefined {
  const by = callerInstance()
  if (by && ended.has(by)) throw new Error('the plugin that called has ended')
  return by
}

function nowMs(): number {
  return Date.now()
}

function isExpired(lease: LeaseRecord, now: number): boolean {
  const entries = Object.values(lease.holders)
  if (entries.length === 0) return true
  return entries.every((h) => h.expiresAt !== undefined && h.expiresAt <= now)
}

function pruneHolders(lease: LeaseRecord, now: number): { active: Record<string, HolderLease>, pruned: number } {
  const active: Record<string, HolderLease> = {}
  let pruned = 0
  for (const [holder, entry] of Object.entries(lease.holders)) {
    if (entry.count <= 0 || (entry.expiresAt !== undefined && entry.expiresAt <= now)) {
      pruned += 1
    } else {
      active[holder] = entry
    }
  }
  return { active, pruned }
}

function totalRefcount(holders: Record<string, HolderLease>): number {
  let sum = 0
  for (const h of Object.values(holders)) sum += h.count
  return sum
}

/** What each holder has, whichever of its programs has it. */
function byHolder(active: Record<string, HolderLease>): Record<string, HolderLease> {
  const out: Record<string, HolderLease> = {}
  for (const e of Object.entries(active)) {
    const { holder: _, by: __, ...h } = e[1]
    const was = out[holderOf(e)]
    out[holderOf(e)] = was ? { ...was, ...h, count: was.count + h.count } : h
  }
  return out
}

async function notifyOwnerDrop(ref: HandleRef, reason: string): Promise<void> {
  try {
    await call(`${ref.owner}.__handle_drop`, {
      handle: ref.$handle,
      instance: ref.instance,
      reason,
    })
  } catch {
    // Owner may already be gone or may not implement __handle_drop.
  }
}

/** Mint a new handle ref with initial refcount 1 assigned to `holder` (defaults to the caller). */
export async function mint(input: {
  owner: string
  instance: string
  type: string
  methods: string[]
  holder?: string
  holderInstance?: string
  shm?: string
  ttlMs?: number
  id?: string
}): Promise<{ ref: HandleRef, holder: string, refcount: number }> {
  if (!input.owner || !input.instance || !input.type) {
    throw new Error('handles.mint requires owner, instance, and type')
  }
  const id = input.id ?? `h_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const ref: HandleRef = {
    $handle: id,
    owner: input.owner,
    instance: input.instance,
    type: input.type,
    methods: Array.isArray(input.methods) ? input.methods : [],
    ...(input.shm ? { shm: input.shm } : {}),
  }
  const holder = input.holder ?? caller()
  const by = calledBy()
  const now = nowMs()
  const ttlMs = typeof input.ttlMs === 'number' && input.ttlMs > 0 ? input.ttlMs : undefined
  const record: LeaseRecord = {
    ref,
    holders: {
      [seat(holder, by)]: {
        holder,
        ...(by ? { by } : {}),
        ...(input.holderInstance ? { instance: input.holderInstance } : {}),
        count: 1,
        ...(ttlMs ? { expiresAt: now + ttlMs } : {}),
      },
    },
    ...(by ? { by } : {}),
    createdAt: now,
    ...(ttlMs ? { ttlMs } : {}),
  }
  await leases.set(id, record)
  return { ref, holder, refcount: 1 }
}

/** Retain an existing handle ref for a holder, incrementing its refcount. */
export async function retain(input: {
  handle: string
  holder?: string
  holderInstance?: string
  ttlMs?: number
}): Promise<{ ref: HandleRef, holder: string, refcount: number }> {
  if (!input.handle) throw new Error('handles.retain requires handle')
  const holder = input.holder ?? caller()
  const by = calledBy()
  const now = nowMs()
  let result: { ref: HandleRef, refcount: number } | undefined

  await leases.update(input.handle, (current) => {
    if (!current || isExpired(current, now)) {
      throw new Error(`handle ${input.handle} is unknown or expired`)
    }
    const { active } = pruneHolders(current, now)
    const mine = seat(holder, by)
    const prev = active[mine]
    const ttlMs = typeof input.ttlMs === 'number' && input.ttlMs > 0 ? input.ttlMs : current.ttlMs
    active[mine] = {
      holder,
      ...(by ? { by } : {}),
      instance: input.holderInstance ?? prev?.instance,
      count: (prev?.count ?? 0) + 1,
      ...(ttlMs ? { expiresAt: now + ttlMs } : {}),
    }
    const updated: LeaseRecord = { ...current, holders: active }
    result = { ref: current.ref, refcount: totalRefcount(active) }
    return updated
  })

  if (!result) throw new Error(`handle ${input.handle} is unknown`)
  return { ref: result.ref, holder, refcount: result.refcount }
}

/**
 * Release one (or all, if `all: true`) leases held by `holder` on a handle. A plugin lets go of its own first, and of
 * another program's only when it names the holder.
 */
export async function release(input: {
  handle: string
  holder?: string
  all?: boolean
}): Promise<{ handle: string, holder: string, released: boolean, remaining: number, dropped: boolean }> {
  if (!input.handle) throw new Error('handles.release requires handle')
  const holder = input.holder ?? caller()
  const by = callerInstance()
  const now = nowMs()
  const existing = await leases.get(input.handle)
  if (!existing) {
    return { handle: input.handle, holder, released: false, remaining: 0, dropped: false }
  }

  let released = false
  let dropped = false
  let remaining = 0
  let droppedRef: HandleRef | undefined

  const updated = await leases.update(input.handle, (current) => {
    if (!current) return existing
    const { active } = pruneHolders(current, now)
    const mine = seat(holder, by)
    const theirs = by && !input.holder ? [] : Object.entries(active).filter((e) => holderOf(e) === holder).map(([key]) => key)
    const keys = [...new Set([...(active[mine] ? [mine] : []), ...theirs])]
    released = keys.length > 0
    for (const key of input.all ? keys : keys.slice(0, 1)) {
      const entry = active[key]!
      if (input.all || entry.count <= 1) {
        delete active[key]
      } else {
        active[key] = { ...entry, count: entry.count - 1 }
      }
    }
    remaining = totalRefcount(active)
    if (remaining === 0) {
      dropped = true
      droppedRef = current.ref
    }
    return { ...current, holders: active }
  })

  if (dropped || isExpired(updated, now)) {
    await leases.remove(input.handle)
    if (droppedRef) void notifyOwnerDrop(droppedRef, 'refcount-zero')
  }

  return { handle: input.handle, holder, released, remaining, dropped }
}

/** List active non-expired handles, optionally filtered by owner, holder, or type. @readonly */
export async function list(input: {
  owner?: string
  holder?: string
  type?: string
} = {}): Promise<{ handles: { ref: HandleRef, refcount: number, holders: Record<string, HolderLease>, createdAt: number }[] }> {
  const now = nowMs()
  const rows = await leases.all()
  const out: { ref: HandleRef, refcount: number, holders: Record<string, HolderLease>, createdAt: number }[] = []

  for (const { key, value } of rows) {
    if (isExpired(value, now)) {
      await leases.remove(key)
      continue
    }
    const { active } = pruneHolders(value, now)
    const refcount = totalRefcount(active)
    if (refcount === 0) {
      await leases.remove(key)
      continue
    }
    if (input.owner && value.ref.owner !== input.owner) continue
    if (input.type && value.ref.type !== input.type) continue
    const holders = byHolder(active)
    if (input.holder && !holders[input.holder]) continue
    out.push({ ref: value.ref, refcount, holders, createdAt: value.createdAt })
  }
  return { handles: out }
}

/** Deletes the handles that these programs minted, and lets go of the ones they held. */
async function forget(gone: (by: string) => boolean, rows: { key: string, value: LeaseRecord }[], reason: string): Promise<{ removedOwned: number, releasedHeld: number }> {
  let removedOwned = 0
  let releasedHeld = 0
  for (const { key, value } of rows) {
    if (value.by && gone(value.by)) {
      await leases.remove(key)
      removedOwned += 1
      continue
    }
    if (!Object.values(value.holders).some((h) => h.by && gone(h.by))) continue
    const left = await leases.update(key, (now) => ({ ...(now ?? value), holders: Object.fromEntries(Object.entries(now?.holders ?? {}).filter(([, h]) => !h.by || !gone(h.by))) }))
    releasedHeld += 1
    if (totalRefcount(left.holders) > 0) continue
    await leases.remove(key)
    void notifyOwnerDrop(value.ref, reason)
  }
  return { removedOwned, releasedHeld }
}

/** Nobody says so when a program ends while Liquid or this plugin is not running. */
export async function start(): Promise<void> {
  const rows = await leases.all()      // before asking what runs, so that whoever made one of these is on the list, or gone
  const runs = new Set((await inspect()).programs.filter((p) => p.running).map((p) => p.instanceId))
  await forget((by) => !runs.has(by), rows, 'holder-ended')
}

/** Cleans up after a program that ended. A new version of the same plugin keeps what it has itself. */
export async function on({ hook, value }: { hook: string, value: any }): Promise<any> {
  if (hook !== 'liquid.plugin.ended') return value
  ended.add(value.instanceId)
  return { ...value, handlesCleaned: await forget((by) => by === value.instanceId, await leases.all(), `holder-ended:${value.plugin}`) }
}
